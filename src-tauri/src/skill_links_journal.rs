//! A per-endpoint journal bridges SQLite and filesystem mutations. An
//! interrupted operation either reverses its uncommitted move or finishes
//! cleaning its own verified staging directory. Unknown objects stay put.
use crate::{
    skill_links::{conversion_root, decode, json, legacy, snapshot, Key, Legacy, Snapshot},
    skill_links_fs::{changed, clear_tree, copy_tree, manifest, Dir, Identity},
    unique_operation_id, AppError,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Backup {
    pub(crate) payload: PathBuf,
    pub(crate) digest: String,
    pub(crate) legacy: Legacy,
    pub(crate) parent_id: String,
}

impl Backup {
    pub(crate) fn check(&self, home: &Path, key: &Key) -> Result<(), AppError> {
        let parent = Dir::open_root(self.payload.parent().ok_or_else(changed)?)?;
        if !self.payload.starts_with(conversion_root(home))
            || self.payload.file_name().and_then(|v| v.to_str()) != Some("payload")
            || parent.id != self.parent_id
            || self.legacy.parent != key.root
            || self.legacy.path != key.root.join(&key.name)
            || manifest(&self.payload)? != self.digest
        {
            return Err(changed());
        }
        parent.verify_note(&json(&(key, self))?)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Saved {
    pub(crate) key: Key,
    pub(crate) parent_id: Option<String>,
    pub(crate) link: Option<Identity>,
    pub(crate) restore: Option<Backup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) enum Action {
    Link,
    Unlink,
    Convert { backup: Backup, linked: bool },
    Restore(Backup),
}

impl Action {
    fn backup(&self) -> Option<&Backup> {
        match self {
            Self::Convert { backup, .. } | Self::Restore(backup) => Some(backup),
            _ => None,
        }
    }
    fn create_link(&self) -> bool {
        matches!(self, Self::Link | Self::Convert { linked: true, .. })
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Operation {
    id: String,
    key: Key,
    revision: i64,
    action: Action,
    old: Option<Identity>,
    parent: String,
    stage: String,
    stage_id: Option<String>,
    new: Option<Identity>,
}

pub(crate) fn read_saved(
    db: &Connection,
    id: &str,
    target: &str,
) -> Result<(i64, Option<Saved>), AppError> {
    let current: Option<(i64, String)> = db
        .query_row(
            "SELECT revision,record FROM managed_skill_links WHERE skill_id=?1 AND target_id=?2",
            params![id, target],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(match current {
        Some((rev, body)) => (rev, Some(decode(&body)?)),
        None => (0, None),
    })
}

pub(crate) fn pending(db: &Connection, id: &str, target: &str) -> Result<Option<String>, AppError> {
    Ok(db
        .query_row(
            "SELECT id FROM skill_link_operations WHERE skill_id=?1 AND target_id=?2
         AND state NOT IN ('complete','rolled-back')",
            params![id, target],
            |r| r.get(0),
        )
        .optional()?)
}

pub(crate) fn replayed(db: &Connection, id: &str, hash: &str) -> Result<bool, AppError> {
    let found: Option<(String, String)> = db
        .query_row(
            "SELECT request_hash,state FROM skill_link_operations WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match found {
        Some((old, status)) if old == hash && status == "complete" => Ok(true),
        None => Ok(false),
        _ => Err(changed()),
    }
}

impl Operation {
    fn stage_name(&self) -> Result<&str, AppError> {
        if !self.stage.starts_with(".srt-link-") || self.stage.contains(['/', '\\']) {
            return Err(changed());
        }
        Ok(&self.stage)
    }

    fn log(&self, db: &Connection, state: &str) -> Result<(), AppError> {
        if db.execute(
            "UPDATE skill_link_operations SET state=?2,record=?3,
                cleanup_evidence=CASE WHEN ?2 IN ('complete','rolled-back') THEN NULL ELSE cleanup_evidence END
              WHERE id=?1",
            params![self.id, state, json(self)?],
        )? != 1
        {
            return Err(changed());
        }
        Ok(())
    }

    fn init_stage(&mut self, db: &Connection, root: &Dir) -> Result<Dir, AppError> {
        let stage = root.make(self.stage_name()?)?;
        self.stage_id = Some(stage.id.clone());
        self.log(db, "prepared")?;
        if self.action.create_link() {
            stage.create_link("new", &self.key.source)?;
            self.new = stage.entry("new")?;
            if !self
                .new
                .as_ref()
                .is_some_and(|it| it.points_to(&self.key.source))
            {
                return Err(changed());
            }
        } else if let Action::Restore(backup) = &self.action {
            copy_tree(&backup.payload, &stage, "new", &backup.digest)?;
            self.new = stage.entry("new")?;
            if !self.new.as_ref().is_some_and(|it| it.directory) {
                return Err(changed());
            }
        }
        self.log(db, "ready")?;
        Ok(stage)
    }

    fn replace(&self, db: &Connection, root: &Dir, stage: &Dir) -> Result<(), AppError> {
        if root.entry(&self.key.name)? != self.old {
            return Err(changed());
        }
        if let Action::Convert { backup, .. } = &self.action {
            if manifest(&self.key.source)? != backup.digest
                || manifest(&self.key.root.join(&self.key.name))? != backup.digest
            {
                return Err(changed());
            }
        }
        if self.old.is_some() {
            root.move_to(&self.key.name, stage, "old")?;
            if stage.entry("old")? != self.old {
                return Err(changed());
            }
            if let Action::Convert { backup, .. } = &self.action {
                if manifest(&stage.path.join("old"))? != backup.digest {
                    return Err(changed());
                }
            }
            self.log(db, "displaced")?;
        }
        if self.new.is_some() {
            if stage.entry("new")? != self.new {
                return Err(changed());
            }
            stage.move_to("new", root, &self.key.name)?;
        }
        if root.entry(&self.key.name)? != self.new {
            return Err(changed());
        }
        self.log(db, "published")
    }

    fn commit(&self, db: &Connection, root: &Dir) -> Result<(), AppError> {
        let tx = db.unchecked_transaction()?;
        let key = &self.key;
        if read_saved(&tx, &key.skill_id, &key.target)?.0 != self.revision
            || root.entry(&key.name)? != self.new
        {
            return Err(changed());
        }
        let old = legacy(&tx, &key.skill_id, &key.target)?;
        let mut saved = Saved {
            key: key.clone(),
            parent_id: Some(self.parent.clone()),
            link: self.new.as_ref().filter(|e| e.target.is_some()).cloned(),
            restore: None,
        };
        match &self.action {
            Action::Convert { backup, .. } => {
                if old.as_ref() != Some(&backup.legacy) {
                    return Err(changed());
                }
                if tx.execute(
                    "DELETE FROM skill_sync_records WHERE skill_id=?1 AND target_id=?2",
                    params![key.skill_id, key.target],
                )? != 1
                {
                    return Err(changed());
                }
                saved.restore = Some(backup.clone());
            }
            Action::Restore(backup) => {
                let record = &backup.legacy;
                if manifest(&root.path.join(&key.name))? != backup.digest
                    || record.parent != key.root
                    || record.path != key.root.join(&key.name)
                {
                    return Err(changed());
                }
                tx.execute("INSERT INTO skill_sync_records(skill_id,target_id,target_path,skill_path,content_hash,synced_at)
                            VALUES(?1,?2,?3,?4,?5,?6)",
                    params![key.skill_id,key.target,record.parent.to_str(),record.path.to_str(),record.hash,record.synced_at])?;
            }
            _ => {
                if old.is_some() {
                    return Err(changed());
                }
            }
        }
        tx.execute("INSERT INTO managed_skill_links(skill_id,target_id,revision,record) VALUES(?1,?2,?3,?4)
            ON CONFLICT(skill_id,target_id) DO UPDATE SET revision=excluded.revision, record=excluded.record",
            params![key.skill_id,key.target,self.revision+1,json(&saved)?])?;
        self.log(&tx, "committed")?;
        if root.entry(&key.name)? != self.new {
            return Err(changed());
        }
        tx.commit()?;
        Ok(())
    }

    fn clean(
        &self,
        db: &Connection,
        home: &Path,
        stage: &Dir,
        name: &str,
        expected: &Identity,
    ) -> Result<(), AppError> {
        if expected.target.is_some() {
            stage.clear_link(name, expected)
        } else {
            let backup = self.action.backup().ok_or_else(changed)?;
            backup.check(home, &self.key)?;
            clear_tree(
                stage,
                name,
                expected,
                &backup.digest,
                |complete, entries| {
                    let saved: Option<String> = db.query_row(
                        "SELECT cleanup_evidence FROM skill_link_operations WHERE id=?1",
                        [&self.id],
                        |r| r.get(0),
                    )?;
                    if let Some(encoded)=saved{
                    let prior:Vec<String>=decode(&encoded)?;
                    if !prior.starts_with(entries){return Err(changed());}
                }else if !complete || db.execute(
                    "UPDATE skill_link_operations SET cleanup_evidence=?2 WHERE id=?1 AND cleanup_evidence IS NULL",
                    params![self.id,json(&entries)?],
                )?!=1{
                    return Err(changed());
                }
                    Ok(())
                },
            )
        }
    }

    fn rollback(
        &self,
        db: &Connection,
        home: &Path,
        root: &Dir,
        stage: &Dir,
    ) -> Result<(), AppError> {
        let entry = root.entry(&self.key.name)?;
        if entry.is_some() && entry == self.new {
            root.move_to(&self.key.name, stage, "new")?;
        }
        if stage.entry("old")?.is_some() {
            if stage.entry("old")? != self.old || root.entry(&self.key.name)?.is_some() {
                return Err(changed());
            }
            stage.move_to("old", root, &self.key.name)?;
        }
        if root.entry(&self.key.name)? != self.old {
            return Err(changed());
        }
        if let Some(staged) = stage.entry("new")? {
            if Some(&staged) != self.new.as_ref() {
                return Err(changed());
            }
            self.clean(db, home, stage, "new", &staged)?;
        }
        Ok(())
    }

    fn settle(&self, db: &Connection, home: &Path, committed: bool) -> Result<(), AppError> {
        let root = Dir::open_root(&self.key.root)?;
        if root.id != self.parent {
            return Err(changed());
        }
        let name = self.stage_name()?;
        let expected = if committed { &self.new } else { &self.old };
        if let Some(staged) = root.entry(name)? {
            if self.stage_id.as_ref() != Some(&staged.id) {
                return Err(changed());
            }
            let stage = Dir::open_root(&root.path.join(name))?;
            if stage.id != staged.id {
                return Err(changed());
            }
            if committed {
                if root.entry(&self.key.name)? != self.new {
                    return Err(changed());
                }
                if let Some(old) = stage.entry("old")? {
                    if Some(&old) != self.old.as_ref() {
                        return Err(changed());
                    }
                    self.clean(db, home, &stage, "old", &old)?;
                }
            } else {
                self.rollback(db, home, &root, &stage)?;
            }
            root.clear_empty(name, &stage.id)?;
        }
        if root.entry(&self.key.name)?.as_ref() != expected.as_ref() {
            return Err(changed());
        }
        self.log(db, if committed { "complete" } else { "rolled-back" })
    }
}

pub(crate) fn recover(
    db: &Connection,
    home: &Path,
    snap: &Snapshot,
    id: &str,
) -> Result<(), AppError> {
    crate::skill_links::check_write_roots(db, home)?;
    let (state, raw): (String, String) = db.query_row(
        "SELECT state,record FROM skill_link_operations WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let op: Operation = decode(&raw)?;
    if op.key != snap.key
        || op.id != id
        || pending(db, &snap.key.skill_id, &snap.key.target)?.as_deref() != Some(id)
    {
        return Err(changed());
    }
    let committed = state == "committed";
    if snap.revision != op.revision + i64::from(committed) {
        return Err(changed());
    }
    op.settle(db, home, committed)
}

pub(crate) fn run(
    db: &Connection,
    home: &Path,
    snap: &Snapshot,
    action: Action,
    id: &str,
    hash: &str,
) -> Result<(), AppError> {
    crate::skill_links::check_write_roots(db, home)?;
    let key = &snap.key;
    if let Some(backup) = action.backup() {
        backup.check(home, key)?;
    }
    let now = snapshot(db, home, &key.skill_id, &key.target)?;
    if now.out.observed != snap.out.observed || now.out.state != snap.out.state {
        return Err(changed());
    }
    let root = Dir::prepare(&key.root)?;
    if snap.root_id.as_ref().is_some_and(|x| *x != root.id) || root.entry(&key.name)? != snap.entry
    {
        return Err(changed());
    }
    let mut op = Operation {
        id: id.into(),
        key: key.clone(),
        revision: snap.revision,
        action,
        old: snap.entry.clone(),
        parent: root.id.clone(),
        stage: unique_operation_id(".srt-link"),
        stage_id: None,
        new: None,
    };
    db.execute(
        "INSERT INTO skill_link_operations(id,skill_id,target_id,request_hash,state,record)
       VALUES(?1,?2,?3,?4,'reserved',?5)",
        params![op.id, key.skill_id, key.target, hash, json(&op)?],
    )?;
    let result = (|| {
        let stage = op.init_stage(db, &root)?;
        let verify_source = || {
            if snapshot(db, home, &key.skill_id, &key.target)?.source_fingerprint
                != snap.source_fingerprint
            {
                return Err(changed());
            }
            Ok(())
        };
        verify_source()?;
        op.replace(db, &root, &stage)?;
        verify_source()?;
        op.commit(db, &root)
    })();
    if let Err(error) = result {
        // A database error could coincide with a successful commit. Read its
        // durable state before deciding which direction is safe.
        let state: String = db.query_row(
            "SELECT state FROM skill_link_operations WHERE id=?1",
            [id],
            |r| r.get(0),
        )?;
        op.settle(db, home, state == "committed")?;
        return Err(error);
    }
    op.settle(db, home, true)
}
