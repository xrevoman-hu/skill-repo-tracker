//! Only the explicit library actions below may turn source files into an installation.
use super::*;
use skill_export_tree::{read_directory, SkillTree};
use skill_index::directory_identity;
use skill_links_fs::Dir;

pub(crate) struct PendingUpdate {
    sha: String,
    prior: String,
}
pub(crate) struct ExportSource {
    pub(crate) skill_id: String,
    pub(crate) name: String,
    pub(crate) tree: SkillTree,
    pub(crate) path: Option<PathBuf>,
    pub(crate) update: Option<PendingUpdate>,
    pub(crate) confirm: Option<String>,
    stamp: String,
    local_origin: Option<PathBuf>,
}

fn changed() -> AppError {
    AppError::new(
        "skill_source_changed",
        "技能来源或本机文件已变化，请重新检查后再操作。",
    )
}

fn required(db: &Connection, id: &str) -> Result<SkillRecord, AppError> {
    load_skill_record(db, id)?.ok_or_else(|| AppError::new("skill_not_found", "Skill 不存在。"))
}

fn stamp(db: &Connection, id: &str) -> Result<String, AppError> {
    db.query_row(
        "SELECT json_array(s.instance_id,s.source_rev,s.repo_id,s.path,s.ref_name,r.account_epoch,r.verified_sha,r.binding_invalid,r.source_identity,r.local_path,r.remote_sha)
         FROM skills s JOIN repositories r ON r.id=s.repo_id WHERE s.id=?1 AND s.deleted_at IS NULL AND r.check_status<>'archived'",
        [id], |r|r.get(0)).optional()?.ok_or_else(changed)
}

// A fetch can itself rescan and advance the head. Recheck the resulting SHA and
// the original binding under the same lock as the operation using those bytes.
fn check_fetched_source(db: &Connection, repo: &RepoRecord, sha: &str) -> Result<(), AppError> {
    let current = load_repository(db, &repo.id)?.ok_or_else(changed)?;
    if current.created_at != repo.created_at
        || current.github_account_id != repo.github_account_id
        || current.ref_name != repo.ref_name
        || current.owner != repo.owner
        || current.repo != repo.repo
        || current.remote_sha != sha
        || current
            .verified_sha
            .as_deref()
            .is_some_and(|verified| verified != sha)
    {
        return Err(changed());
    }
    skill_fetch::check_binding(db, &current, repo.account_epoch)
}

pub(crate) fn library_path(db: &Connection, skill: &SkillRecord) -> Result<PathBuf, AppError> {
    let root = skill_links::library_root(db)?;
    skill_export_tree::validate_name(&skill.name)?;
    let path = skill
        .install_path
        .as_deref()
        .map(expand_tilde)
        .ok_or_else(changed)?;
    if !skill.installed || path != root.join(&skill.name) || Dir::open_root(&root).is_err() {
        return Err(changed());
    }
    let manifest = fs::symlink_metadata(path.join("SKILL.md"))?;
    if !manifest.is_file() {
        return Err(changed());
    }
    let (identity,other):(Option<String>,bool)=db.query_row(
        "SELECT library_identity,EXISTS(SELECT 1 FROM skills WHERE installed=1 AND id<>?1 AND install_path=?2 AND source_type<>'installed_local')
         FROM skills WHERE id=?1",params![skill.id,path_string(&path)],|r|Ok((r.get(0)?,r.get(1)?)))?;
    let now = directory_identity(&path)?;
    if other || identity.as_ref().is_some_and(|s| s != &now) {
        return Err(changed());
    }
    Ok(path)
}

fn local_tree(db: &Connection, skill: &SkillRecord) -> Result<(PathBuf, SkillTree), AppError> {
    let (root,identity,path):(String,Option<String>,String)=db.query_row(
        "SELECT r.local_path,r.source_identity,s.local_path FROM repositories r JOIN skills s ON s.repo_id=r.id
         WHERE s.id=?1 AND s.source_type='local_repo' AND r.source_type='local'",[&skill.id],
        |row|Ok((row.get(0)?,row.get(1)?,row.get(2)?)))?;
    let root = PathBuf::from(root);
    if identity.as_ref() != Some(&directory_identity(&root)?) {
        return Err(AppError::new(
            "local_source_unverified",
            "本地来源尚未核实或目录已更换，请重新扫描仓库。",
        ));
    }
    let path = PathBuf::from(path);
    let expected = if skill.path == "." {
        root.clone()
    } else {
        root.join(&skill.path)
    };
    if !path.starts_with(&root) || path != expected || path.canonicalize()? != path {
        return Err(changed());
    }
    Dir::open_root(&path)?;
    let tree = read_directory(&path)?;
    Ok((path, tree))
}

fn link_evidence(db: &Connection, id: &str) -> Result<(String, String), AppError> {
    let home = skill_links::home_dir()?;
    let mut evidence = Vec::new();
    let mut labels = Vec::new();
    for target in skill_links::TARGETS {
        let status = skill_links::snapshot(db, &home, id, target)?.out;
        if status.state == "linked" {
            labels.push(if target == "codex" {
                "Codex"
            } else {
                "Claude Code"
            })
        }
        if matches!(status.state.as_str(), "recovery" | "broken") {
            return Err(changed());
        }
        evidence.push(status.observed);
    }
    Ok((evidence.join("/"), labels.join("、")))
}

pub(crate) async fn prepare_export_sources(
    state: &AppState,
    skill_ids: &[String],
    english: bool,
) -> Result<Vec<ExportSource>, AppError> {
    let mut groups: Vec<(RepoRecord, Vec<SkillRecord>)> = Vec::new();
    let mut instances = HashMap::new();
    {
        let db = state.db.lock().expect("db mutex poisoned");
        for id in skill_ids {
            let skill = required(&db, id)?;
            instances.insert(
                id.clone(),
                db.query_row("SELECT instance_id FROM skills WHERE id=?1", [id], |r| {
                    r.get::<_, String>(0)
                })?,
            );
            if let Some(group) = groups.iter_mut().find(|(r, _)| r.id == skill.repo_id) {
                group.1.push(skill)
            } else {
                groups.push((
                    load_repository(&db, &skill.repo_id)?.ok_or_else(changed)?,
                    vec![skill],
                ))
            }
        }
    }
    let mut prepared = Vec::new();
    let mut bytes = 0;
    let mut count = 0;
    for (repo, skills) in groups {
        let mut remote = if repo.source_type == "github" {
            Some(skill_fetch::fetch(state, &repo, &skills, false, english).await?)
        } else {
            None
        };
        let _guard = state.filesystem_lock.acquire()?;
        let db = state.db.lock().expect("db mutex poisoned");
        if let Some(files) = &remote {
            check_fetched_source(&db, &repo, &files.sha)?;
        }
        for old in skills {
            let skill = required(&db, &old.id)?;
            let id = &skill.id;
            let (instance,installed,accepted,removed):(String,Option<String>,Option<String>,bool)=db.query_row(
                "SELECT instance_id,library_digest,accepted_digest,removed_from_library FROM skills WHERE id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
            if instances.get(id) != Some(&instance)
                || old.installed != skill.installed
                || old.path != skill.path
                || old.name != skill.name
            {
                return Err(changed());
            }
            let mut notes = Vec::new();
            if removed {
                notes.push(if english {
                    "This skill was removed from the library. Export will use the original repository."
                } else {
                    "已从主库移除，本次将从原仓库取文件。"
                }.to_owned())
            }
            let mut origin = None;
            let mut target = repo.remote_sha.clone();
            let upstream = if let Some(files) = remote.as_mut() {
                if let Some(note) = files.notice.as_ref() {
                    notes.push(note.clone())
                }
                target.clone_from(&files.sha);
                files.trees.remove(id)
            } else if skill.source_type == "local_repo" && skill.status != "source-unavailable" {
                let (base, tree) = local_tree(&db, &skill)?;
                origin = Some(base);
                Some(tree)
            } else {
                None
            };
            let mut update = None;
            let (path, tree) = if skill.installed {
                let path = library_path(&db, &skill)?;
                let local = read_directory(&path)?;
                let digest = local.digest();
                let modified = installed.as_ref().map_or_else(
                    || skill.installed_hash.as_ref() != Some(&local.canonical_hash()),
                    |old| old != &digest,
                );
                if modified {
                    notes.push(
                        if english {
                            "Local changes will be included in the ZIP."
                        } else {
                            "本机文件有改动，将导出本机内容。"
                        }
                        .to_owned(),
                    );
                }
                if skill.status == "source-unavailable" {
                    notes.push(
                        if english {
                            "This skill was removed upstream. Export will use the library copy."
                        } else {
                            "上游已移除，使用主库版本。"
                        }
                        .to_owned(),
                    )
                }
                let next = match upstream {
                    Some(tree)
                        if tree.digest() != digest
                            && accepted.as_ref() != Some(&tree.digest())
                            && !(skill.status == "installed-customized"
                                && skill.handled_remote_hash.as_ref()
                                    == Some(&tree.canonical_hash())
                                && accepted.is_none()) =>
                    {
                        if modified
                            || matches!(
                                skill.status.as_str(),
                                "installed-customized" | "update-conflict" | "local-modified"
                            )
                        {
                            return Err(AppError::with_details(
                                "skill_update_conflict",
                                "本机与来源均有变化，请先在全部技能中处理差异。",
                                &skill.name,
                            ));
                        }
                        let (links, labels) = link_evidence(&db, id)?;
                        let versions:String=db.query_row("SELECT coalesce(local_version,'?') || ' → ' || remote_version FROM skills WHERE id=?1",[id],|r|r.get(0))?;
                        notes.push(if english {
                            let tools = if labels.is_empty() { "none" } else { &labels };
                            format!("Update the library to {versions} ({target:.12}). Linked tools include {tools}.")
                        } else {
                            let tools = if labels.is_empty() { "无" } else { &labels };
                            format!("更新主库 {versions} ({target:.12})。已链接工具：{tools}")
                        });
                        update = Some(PendingUpdate {
                            sha: target,
                            prior: format!("{digest}/{links}"),
                        });
                        tree
                    }
                    _ => {
                        origin = None;
                        local
                    }
                };
                (Some(path), next)
            } else {
                (origin.clone(), upstream.ok_or_else(changed)?)
            };
            bytes += tree.byte_len();
            count += tree.len();
            skill_export_tree::check_total(bytes, count)?;
            prepared.push(ExportSource {
                stamp: stamp(&db, id)?,
                skill_id: skill.id,
                name: skill.name,
                tree,
                path,
                update,
                confirm: (!notes.is_empty()).then(|| notes.join(" ")),
                local_origin: origin,
            });
        }
    }
    Ok(prepared)
}

pub(crate) fn verify_export_source(db: &Connection, source: &ExportSource) -> Result<(), AppError> {
    let id = &source.skill_id;
    if source.stamp != stamp(db, id)? {
        return Err(changed());
    }
    let skill = required(db, id)?;
    if let Some(origin) = &source.local_origin {
        let (current, tree) = local_tree(db, &skill)?;
        if current != *origin || tree.digest() != source.tree.digest() {
            return Err(changed());
        }
    }
    if skill.installed {
        let path = library_path(db, &skill)?;
        if source.path.as_ref() != Some(&path) {
            return Err(changed());
        }
        let digest = read_directory(&path)?.digest();
        if let Some(update) = &source.update {
            if format!("{digest}/{}", link_evidence(db, id)?.0) != update.prior {
                return Err(changed());
            }
        } else if digest != source.tree.digest() {
            return Err(changed());
        }
    }
    Ok(())
}

pub(crate) fn apply_export_update(
    state: &AppState,
    db: &Connection,
    source: &mut ExportSource,
) -> Result<(), AppError> {
    verify_export_source(db, source)?;
    let skill = required(db, &source.skill_id)?;
    let update = source.update.as_ref().ok_or_else(changed)?;
    let result = store_tree(state, db, &skill, &source.tree, &update.sha)?;
    source.tree = read_directory(&result)?;
    source.path = Some(result);
    source.local_origin = None;
    source.update = None;
    source.stamp = stamp(db, &source.skill_id)?;
    Ok(())
}

fn store_tree(
    state: &AppState,
    db: &Connection,
    skill: &SkillRecord,
    tree: &SkillTree,
    sha: &str,
) -> Result<PathBuf, AppError> {
    skill_export_tree::validate_name(&skill.name)?;
    let settings = settings_from_db(db, false)?;
    let root = expand_tilde(&settings.skill_library_root);
    skill_index::check_roots(db, &root, &expand_tilde(&settings.backup_root))?;
    let parent = Dir::prepare(&root)?;
    let destination = root.join(&skill.name);
    let existing = parent.entry(&skill.name)?;
    if skill.installed {
        if library_path(db, skill)? != destination {
            return Err(changed());
        }
    } else if existing.is_some()
        || db.query_row(
            "SELECT EXISTS(SELECT 1 FROM skills WHERE id<>?1 AND installed=1 AND install_path=?2)",
            params![skill.id, path_string(&destination)],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err(AppError::new(
            "skill_destination_conflict",
            "主库已存在同名文件或登记，请先处理冲突。",
        ));
    }
    let hash = tree.canonical_hash();
    let digest = tree.digest();
    let mut guard = TempArtifactGuard::create(
        state.temp_registry.clone(),
        &root,
        &destination,
        &skill.name,
        TempArtifactKind::Install,
    )?;
    let payload = guard.payload_path();
    fs::create_dir(&payload)?;
    tree.write_to(&payload)?;
    if read_directory(&payload)?.digest() != digest {
        return Err(changed());
    }
    guard.mark_ready()?;
    if parent.entry(&skill.name)? != existing {
        return Err(changed());
    }
    if skill.installed {
        let local = read_directory(&destination)?;
        let prior: Option<String> = db.query_row(
            "SELECT library_digest FROM skills WHERE id=?1",
            [&skill.id],
            |r| r.get(0),
        )?;
        if prior.is_some_and(|v| v != local.digest())
            || skill.installed_hash.as_ref() != Some(&local.canonical_hash())
        {
            return Err(changed());
        }
    }
    let replacement =
        begin_registered_temp_replacement(guard, &destination, &hash, Some(&existing))?;
    let version = extract_markdown_field(&String::from_utf8_lossy(tree.skill_md()), "version");
    commit_replacement_after_database(replacement, || {
        let tx = db.unchecked_transaction()?;
        if read_directory(&destination)?.digest() != digest {
            return Err(changed());
        }
        if tx.execute("UPDATE skills SET installed=1,status='installed-latest',local_version=COALESCE(?8,remote_version),
                installed_hash=?2,remote_hash=?2,updated_at=?3,install_path=?4,handled_remote_sha=?5,handled_remote_hash=?2,
                library_digest=?6,accepted_digest=?6,library_identity=?7,removed_from_library=0,deleted_at=NULL,deleted_path=NULL
                WHERE id=?1 AND deleted_at IS NULL AND installed=?9",
                params![skill.id,hash,utc_now(),path_string(&destination),sha,digest,directory_identity(&destination)?,version,skill.installed])?!=1{return Err(changed())}
        tx.commit()?;
        Ok(())
    })?;
    Ok(destination)
}

pub(super) async fn store(
    state: &AppState,
    id: &str,
    mode: SkillActionMode,
) -> Result<SkillActionOutcome, AppError> {
    let (skill, repo, instance) = {
        let db = state.db.lock().expect("db mutex poisoned");
        let skill = required(&db, id)?;
        validate_skill_action_mode(&skill, mode)?;
        let repo = load_repository(&db, &skill.repo_id)?.ok_or_else(changed)?;
        let instance: String =
            db.query_row("SELECT instance_id FROM skills WHERE id=?1", [id], |r| {
                r.get(0)
            })?;
        (skill, repo, instance)
    };
    let mut local_origin = None;
    let (tree, sha) = if repo.source_type == "github" {
        let mut files = skill_fetch::fetch(
            state,
            &repo,
            std::slice::from_ref(&skill),
            mode == SkillActionMode::Update,
            false,
        )
        .await?;
        (files.trees.remove(id).ok_or_else(changed)?, files.sha)
    } else {
        let db = state.db.lock().expect("db mutex poisoned");
        let (path, tree) = local_tree(&db, &skill)?;
        local_origin = Some(path);
        (tree, repo.remote_sha.clone())
    };
    let _guard = state.filesystem_lock.acquire()?;
    let db = state.db.lock().expect("db mutex poisoned");
    let current = required(&db, id)?;
    validate_skill_action_mode(&current, mode)?;
    if repo.source_type == "github" {
        check_fetched_source(&db, &repo, &sha)?;
    }
    if current.name!=skill.name || !db.query_row("SELECT EXISTS(SELECT 1 FROM skills s JOIN repositories r ON s.repo_id=r.id WHERE s.id=?1 AND instance_id=?2 AND r.remote_sha=?3 AND r.binding_invalid=0)",params![id,instance,sha],|r|r.get::<_,bool>(0))?{return Err(changed())}
    if let Some(origin) = local_origin {
        let (path, actual) = local_tree(&db, &current)?;
        if path != origin || actual.digest() != tree.digest() {
            return Err(changed());
        }
    }
    if current.installed {
        let local = read_directory(&library_path(&db, &current)?)?;
        let hash = local.canonical_hash();
        match classify_skill_update_preflight(&current, &sha, &hash) {
            SkillUpdatePreflight::Conflict => {
                let conflict = persist_skill_update_conflict(&db, &current, &repo, &hash)?;
                return Ok(SkillActionOutcome::Conflict {
                    skills: load_ui_skills(&db)?,
                    conflict: Box::new(conflict),
                });
            }
            SkillUpdatePreflight::AlreadyHandled
                if tree.digest() == local.digest() || current.status == "installed-customized" =>
            {
                return Ok(SkillActionOutcome::Updated {
                    skills: load_ui_skills(&db)?,
                })
            }
            _ => {}
        }
    }
    let destination = store_tree(state, &db, &current, &tree, &sha)?;
    insert_task(
        &db,
        TaskWrite {
            id: &unique_operation_id("skill-store"),
            kind: if current.installed {
                "Update Skill"
            } else {
                "Install Skill"
            },
            target: &current.name,
            progress: "1 / 1",
            status: "success",
            summary: "Skill saved in library",
            backup_dir: None,
            log: &[
                format!("replace local files at {}", path_string(&destination)),
                "record installed_skill_hash".into(),
            ],
        },
    )?;
    Ok(SkillActionOutcome::Updated {
        skills: load_ui_skills(&db)?,
    })
}

pub(super) fn matches_conflict_source(
    db: &Connection,
    skill: &SkillRecord,
    expected: &RepoRecord,
) -> Result<bool, AppError> {
    let current = load_repository(db, &skill.repo_id)?.ok_or_else(changed)?;
    if current.id != expected.id
        || current.source_type != expected.source_type
        || current.github_account_id != expected.github_account_id
        || current.ref_name != expected.ref_name
    {
        return Ok(false);
    }
    if current.source_type == "github" {
        return Ok(current.check_status != "archived"
            && current.created_at == expected.created_at
            && current.account_epoch == expected.account_epoch
            && current.remote_sha == expected.remote_sha
            && current.verified_sha.as_deref() == Some(&current.remote_sha)
            && current.verified_sha == expected.verified_sha);
    }
    let (_, tree) = local_tree(db, skill)?;
    Ok(skill.remote_hash.as_ref() == Some(&tree.canonical_hash()))
}
