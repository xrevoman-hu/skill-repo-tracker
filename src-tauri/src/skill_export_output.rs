//! Keep the selected directory open. No WebView path is accepted and an existing
//! destination is never overwritten, even if created after the native dialog.
use crate::{
    backup_fs,
    skill_export_tree::{check_total, name_key, open_regular, validate_name, SkillTree},
    AppError,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File, Metadata},
    io::{Read, Seek, Write},
    os::unix::fs::MetadataExt,
    path::PathBuf,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

fn invalid() -> AppError {
    AppError::new(
        "skill_export_target_invalid",
        "导出位置已变化或不安全，请在技能、工具和备份目录之外选择新文件。",
    )
}

fn exists() -> AppError {
    AppError::new("skill_export_target_exists", "文件已存在，请另选名称。")
}

fn mismatch() -> AppError {
    AppError::new("skill_export_mismatch", "压缩包回读不一致，未发布文件。")
}

fn identity(metadata: &Metadata) -> (u64, u64) {
    (metadata.dev(), metadata.ino())
}

fn file_stamp(file: &File) -> Result<(u64, i64, i64), AppError> {
    let metadata = file.metadata()?;
    Ok((metadata.len(), metadata.mtime(), metadata.mtime_nsec()))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct StageRecord {
    parent: (u64, u64),
    name: String,
    file: (u64, u64),
    digest: Option<String>,
}

pub(crate) struct Destination {
    dir: File,
    parent: PathBuf,
    identity: (u64, u64),
    name: String,
}

impl Destination {
    pub(crate) fn capture(mut path: PathBuf) -> Result<Self, AppError> {
        if !path.is_absolute() {
            return Err(invalid());
        }
        if path.extension().is_none() {
            path.set_extension("zip");
        }
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
        {
            return Err(invalid());
        }
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or_else(invalid)?;
        if name.starts_with('.') || name.chars().any(char::is_control) || name.contains([':', '\\'])
        {
            return Err(invalid());
        }
        let parent = fs::canonicalize(path.parent().ok_or_else(invalid)?)?;
        let dir = backup_fs::open_directory_path(&parent)?;
        Ok(Self {
            identity: identity(&dir.metadata()?),
            dir,
            parent,
            name: name.to_owned(),
        })
    }

    pub(crate) fn path(&self) -> PathBuf {
        self.parent.join(&self.name)
    }

    fn verify_parent(&self) -> Result<(), AppError> {
        if fs::canonicalize(&self.parent)? != self.parent
            || identity(&fs::symlink_metadata(&self.parent)?) != self.identity
        {
            return Err(invalid());
        }
        Ok(())
    }

    pub(crate) fn protect(&self, protected: &[PathBuf]) -> Result<(), AppError> {
        self.verify_parent()?;
        let ancestors = self
            .parent
            .ancestors()
            .map(|path| fs::symlink_metadata(path).map(|metadata| identity(&metadata)))
            .collect::<Result<HashSet<_>, _>>()?;
        for root in protected {
            if self.parent.starts_with(root) {
                return Err(invalid());
            }
            match fs::metadata(root) {
                Ok(meta) if ancestors.contains(&identity(&meta)) => return Err(invalid()),
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => return Err(err.into()),
                _ => {}
            }
        }
        Ok(())
    }

    pub(crate) fn check_available(&self) -> Result<(), AppError> {
        self.verify_parent()?;
        if backup_fs::entry_exists_at(&self.dir, &self.name)? {
            return Err(exists());
        }
        Ok(())
    }

    /// Reconcile only after a fresh native selection matches the recorded parent
    /// and basename. A finished ZIP is never removed, even without a receipt.
    pub(crate) fn reconcile(&self, conn: &Connection) -> Result<(), AppError> {
        self.verify_parent()?;
        let mut query = conn.prepare(
            "SELECT op_id,staging FROM skill_export_receipts
             WHERE state IN ('interrupted','unverified','failed','cancelled') AND staging IS NOT NULL"
        )?;
        let rows = query
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (id, encoded) in rows {
            let record: StageRecord = serde_json::from_str(&encoded).map_err(|_| invalid())?;
            if record.parent != self.identity || self.name != record.name {
                continue;
            }
            let temp = temporary_name(&id)?;
            if backup_fs::entry_exists_at(&self.dir, &self.name)? {
                let mut file = open_regular(&self.dir, &self.name)?;
                if record.file != identity(&file.metadata()?)
                    || record.digest != Some(digest(&mut file)?)
                {
                    return Err(exists());
                }
                self.dir.sync_all()?;
                conn.execute(
                    "UPDATE skill_export_receipts SET state='recovered',staging=NULL
                              WHERE op_id=?1",
                    [&id],
                )?;
                return Err(AppError::new(
                    "skill_export_recovered",
                    "上次导出的 ZIP 已核实存在，无需重复导出。",
                ));
            }
            if backup_fs::entry_exists_at(&self.dir, &temp)? {
                let mut file = open_regular(&self.dir, &temp)?;
                if record.file != identity(&file.metadata()?)
                    || record.digest.is_none()
                    || record.digest != Some(digest(&mut file)?)
                {
                    return Err(AppError::new(
                        "skill_export_recovery_required",
                        "暂存文件无法确认，请保留现场，核对后另选名称。",
                    ));
                }
                backup_fs::unlink_at(&self.dir, &temp, 0)?;
            }
            conn.execute(
                "UPDATE skill_export_receipts SET staging=NULL WHERE op_id=?1",
                [&id],
            )?;
        }
        Ok(())
    }

    pub(crate) fn create<'a>(
        &'a self,
        conn: &Connection,
        op_id: &str,
    ) -> Result<Stage<'a>, AppError> {
        self.check_available()?;
        let temp = temporary_name(op_id)?;
        let file = backup_fs::open_new_file_at(&self.dir, &temp)?;
        let stage = Stage {
            destination: self,
            temp,
            record: StageRecord {
                parent: self.identity,
                name: self.name.clone(),
                file: identity(&file.metadata()?),
                digest: None,
            },
            file,
            stamp: None,
            published: false,
        };
        stage.record(conn, op_id)?;
        Ok(stage)
    }
}

fn temporary_name(id: &str) -> Result<String, AppError> {
    if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    Ok(format!(".srt-skill-{id}.tmp"))
}

fn digest(file: &mut File) -> Result<String, AppError> {
    file.rewind()?;
    let mut hash = Sha256::new();
    let limit = 600 * 1024 * 1024;
    let size = std::io::copy(&mut file.take(limit + 1), &mut hash)?;
    if size > limit {
        return Err(mismatch());
    }
    Ok(hex::encode(hash.finalize()))
}

pub(crate) struct Stage<'a> {
    destination: &'a Destination,
    temp: String,
    record: StageRecord,
    file: File,
    stamp: Option<(u64, i64, i64)>,
    published: bool,
}

impl Stage<'_> {
    pub(crate) fn record(&self, conn: &Connection, op_id: &str) -> Result<(), AppError> {
        let record = serde_json::to_string(&self.record).map_err(|_| invalid())?;
        if conn.execute(
            "UPDATE skill_export_receipts SET staging=?1 WHERE op_id=?2 AND state='active'",
            params![record, op_id],
        )? != 1
        {
            return Err(invalid());
        }
        Ok(())
    }

    fn reopen(&self) -> Result<File, AppError> {
        let file = open_regular(&self.destination.dir, &self.temp)?;
        if identity(&file.metadata()?) != self.record.file {
            return Err(invalid());
        }
        Ok(file)
    }

    pub(crate) fn write(
        &mut self,
        package: &Package<'_>,
        check: impl Fn() -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        // Keep the original creation descriptor pinned through publication or cleanup.
        // A replacement cannot recycle its inode if the directory entry is unlinked.
        if self.stamp.is_some() {
            return Err(invalid());
        }
        let mut file = self.file.try_clone()?;
        let mut writer = ZipWriter::new(&mut file);
        for (name, content, permissions) in &package.entries {
            check()?;
            let opts = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .unix_permissions(*permissions);
            if let Some(bytes) = content {
                writer.start_file(name, opts)?;
                for chunk in bytes.chunks(1024 * 1024) {
                    check()?;
                    writer.write_all(chunk)?;
                }
            } else {
                writer.add_directory(name, opts)?;
            }
        }
        writer.finish()?;
        file.sync_all()?;
        let stamp = file_stamp(&file)?;
        drop(file);
        let mut file = self.reopen()?;
        verify(&mut file, package, check)?;
        self.record.digest = Some(digest(&mut file)?);
        if file_stamp(&file)? != stamp {
            return Err(mismatch());
        }
        self.stamp = Some(stamp);
        Ok(())
    }

    /// false means the file was published, but the directory sync or post-check
    /// failed. The caller must keep the journal and never re-run automatically.
    pub(crate) fn publish(mut self) -> Result<bool, AppError> {
        let target = self.destination;
        target.check_available()?;
        let mut file = self.reopen()?;
        if Some(file_stamp(&file)?) != self.stamp || self.record.digest != Some(digest(&mut file)?)
        {
            return Err(mismatch());
        }
        publish_exclusive(&target.dir, &self.temp, &target.name)?;
        self.published = true;
        let confirmed = target.dir.sync_all().is_ok()
            && target.verify_parent().is_ok()
            && open_regular(&target.dir, &target.name)
                .and_then(|file| Ok(identity(&file.metadata()?)))
                .is_ok_and(|id| id == self.record.file);
        Ok(confirmed)
    }
}

#[cfg(target_os = "macos")]
fn publish_exclusive(directory: &File, from: &str, to: &str) -> Result<(), AppError> {
    backup_fs::rename_at(directory, from, to)?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn publish_exclusive(directory: &File, from: &str, to: &str) -> Result<(), AppError> {
    use std::{ffi::CString, os::unix::io::AsRawFd};
    let src = CString::new(from).map_err(|_| invalid())?;
    let dst = CString::new(to).map_err(|_| invalid())?;
    let fd = directory.as_raw_fd();
    // SAFETY: both names are NUL terminated, directory remains open. A link
    // cannot replace an existing entry on systems without RENAME_EXCL.
    if unsafe { libc::linkat(fd, src.as_ptr(), fd, dst.as_ptr(), 0) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let _ = backup_fs::unlink_at(directory, from, 0);
    Ok(())
}

impl Drop for Stage<'_> {
    fn drop(&mut self) {
        if !self.published && self.reopen().is_ok() {
            let _ = backup_fs::unlink_at(&self.destination.dir, &self.temp, 0);
        }
    }
}

type ArchiveEntry<'a> = (String, Option<&'a [u8]>, u32);

pub(crate) struct Package<'a> {
    entries: Vec<ArchiveEntry<'a>>,
}

impl<'a> Package<'a> {
    pub(crate) fn build(
        items: impl Iterator<Item = (&'a str, &'a SkillTree)>,
    ) -> Result<Self, AppError> {
        let mut names = HashSet::new();
        let mut entries: Vec<ArchiveEntry<'a>> = vec![("skills/".into(), None, 0o755)];
        let mut bytes = 0;
        for (name, tree) in items {
            validate_name(name)?;
            if !names.insert(name_key(name)) {
                return Err(AppError::new(
                    "skill_export_name_conflict",
                    format!("同名技能「{name}」无法合并，请在清单中仅保留一个来源。"),
                ));
            }
            bytes += tree.byte_len();
            check_total(bytes, entries.len() + tree.len() + 1)?;
            entries.push((format!("skills/{name}/"), None, 0o755));
            for (relative, entry) in &tree.entries {
                let suffix = if entry.bytes.is_none() { "/" } else { "" };
                entries.push((
                    format!("skills/{name}/{relative}{suffix}"),
                    entry.bytes.as_deref(),
                    entry.mode(),
                ));
            }
        }
        if names.is_empty() {
            return Err(invalid());
        }
        Ok(Self { entries })
    }
}

fn verify(
    file: &mut File,
    package: &Package<'_>,
    check: impl Fn() -> Result<(), AppError>,
) -> Result<(), AppError> {
    let mut archive = ZipArchive::new(file)?;
    if archive.len() != package.entries.len() || archive.has_overlapping_files()? {
        return Err(mismatch());
    }
    let mut buffer = [0u8; 32 * 1024];
    for (index, (name, bytes, permissions)) in package.entries.iter().enumerate() {
        check()?;
        let mut item = archive.by_index(index)?;
        if item.name()?.as_ref() != name
            || item.is_symlink()
            || item.is_dir() != bytes.is_none()
            || item.size() != bytes.unwrap_or_default().len() as u64
            || item.unix_mode().map(|mode| mode & 0o777) != Some(*permissions)
        {
            return Err(mismatch());
        }
        for chunk in bytes.unwrap_or_default().chunks(buffer.len()) {
            let actual = &mut buffer[..chunk.len()];
            item.read_exact(actual)?;
            if actual != chunk {
                return Err(mismatch());
            }
        }
        if item.read(&mut buffer)? != 0 {
            return Err(mismatch());
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "skill_export_output_tests.rs"]
mod skill_export_output_tests;
