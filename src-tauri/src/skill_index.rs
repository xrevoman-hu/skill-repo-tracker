use super::*;

// Read a consistent SQLite snapshot (including WAL pages) before the first v3 upgrade.
pub(super) fn snapshot_before_upgrade(db: &Connection, path: &Path) -> Result<(), AppError> {
    database::preflight_core_schema(db)?;
    prompts::preflight_prompt_schema(db)?;
    let present: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='skills')",
        [],
        |r| r.get(0),
    )?;
    if !present {
        return Ok(());
    }
    let old: bool = db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM pragma_table_info('skills') WHERE name='instance_id')",
        [],
        |r| r.get(0),
    )?;
    if !old {
        return Ok(());
    }
    let snapshot = path.with_file_name(format!(
        "{}.sqlite",
        unique_operation_id("before-skill-projects")
    ));
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&snapshot)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    db.backup(rusqlite::MAIN_DB, &snapshot, rusqlite::backup::NO_PROGRESS)?;
    // An online backup of a WAL database can inherit WAL mode. Finalize the
    // standalone snapshot before re-opening it read-only for integrity checks.
    let standalone = rusqlite::Connection::open(&snapshot)?;
    standalone.execute_batch("PRAGMA journal_mode=DELETE;")?;
    drop(standalone);
    let copy = rusqlite::Connection::open_with_flags(
        &snapshot,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let status: String = copy.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
    if status != "ok" {
        return Err(AppError::new(
            "migration_backup_failed",
            "升级前的数据库快照未通过核验。",
        ));
    }
    file.sync_all()?;
    Ok(())
}

pub(super) fn check_scan(
    conn: &Connection,
    repo_id: &str,
    scans: &[SkillScan],
) -> Result<(), AppError> {
    let mut ids = HashSet::new();
    for scan in scans {
        let id = skill_id(repo_id, &scan.path);
        if !ids.insert(id.clone())
            || conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM skills WHERE id=?1 AND (repo_id<>?2 OR path<>?3))",
                params![id, repo_id, scan.path],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(AppError::with_details(
                "skill_source_collision",
                "技能来源路径冲突，请核对仓库。",
                &scan.path,
            ));
        }
    }
    Ok(())
}

pub(super) fn directory_identity(path: &Path) -> Result<String, AppError> {
    Ok(format!("{:?}", backup_fs::identity_from_path(path)?))
}

pub(super) fn protect_repository(conn: &Connection, id: &str) -> Result<(), AppError> {
    let mut stmt = conn.prepare("SELECT id,installed,deleted_path FROM skills WHERE repo_id=?1")?;
    let mut rows = stmt.query([id])?;
    while let Some(row) = rows.next()? {
        let key: String = row.get(0)?;
        skill_links::ensure_unlinked(conn, Some(&key))?;
        if row.get::<_, bool>(1)?
            || row.get::<_, Option<String>>(2)?.is_some()
            || conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM skill_sync_records WHERE skill_id=?1)",
                [&key],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(AppError::new(
                "repository_in_use",
                "仓库仍有已入库、已发布或待恢复的技能，请先处理这些项目。",
            ));
        }
    }
    Ok(())
}

pub(super) fn check_roots(
    conn: &Connection,
    library: &Path,
    backup: &Path,
) -> Result<(), AppError> {
    let home = skill_links::home_dir()?;
    let mut roots = vec![
        library.to_path_buf(),
        backup.to_path_buf(),
        sync_backup_root(&home),
        skill_links::conversion_root(&home),
    ];
    roots.extend(sync_target_specs(&home).map(|s| s.path));
    let mut normalized: Vec<PathBuf> = Vec::new();
    for root in &roots {
        if !root.is_absolute()
            || root
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err(AppError::new(
                "skill_root_invalid",
                "请指定有效的绝对目录。",
            ));
        }
        let mut absolute = root.clone();
        for base in root.ancestors() {
            if let Ok(path) = base.canonicalize() {
                absolute = path.join(root.strip_prefix(base).unwrap_or(Path::new("")));
                break;
            }
        }
        if normalized
            .iter()
            .take(2)
            .any(|p| absolute.starts_with(p) || p.starts_with(&absolute))
        {
            return Err(AppError::new(
                "skill_root_conflict",
                "主库、备份与工具目录不能相同或相互包含。",
            ));
        }
        normalized.push(absolute);
    }
    if let Some(current) = get_setting(conn, "skill_library_root")? {
        if expand_tilde(&current) != library {
            skill_links::ensure_unlinked(conn, None)?;
            if conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM skills WHERE installed=1 OR deleted_path IS NOT NULL)",
                [],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(AppError::new(
                    "library_in_use",
                    "请先处理已入库或可恢复的技能，再切换主库。",
                ));
            }
        }
    }
    Ok(())
}

pub(super) fn move_library_tree(source: &Path, dest: &Path) -> Result<(), AppError> {
    use skill_links_fs::Dir;
    let invalid = || {
        AppError::new(
            "skill_move_conflict",
            "目标已存在或原件发生变化，未覆盖文件。",
        )
    };
    let source_dir = Dir::open_root(source.parent().ok_or_else(invalid)?)?;
    let target = Dir::prepare(dest.parent().ok_or_else(invalid)?)?;
    let from = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(invalid)?;
    let to = dest
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(invalid)?;
    let identity = source_dir.entry(from)?.ok_or_else(invalid)?;
    if !identity.directory || target.entry(to)?.is_some() {
        return Err(invalid());
    }
    let tree = skill_export_tree::read_directory(source)?;
    if source_dir.entry(from)?.as_ref() != Some(&identity) {
        return Err(invalid());
    }
    match source_dir.move_to(from, &target, to) {
        Ok(()) => Ok(()),
        Err(error) => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if fs::metadata(source)?.dev() == fs::metadata(&target.path)?.dev() {
                    return Err(error);
                }
                let staging = unique_operation_id("skill-transfer");
                let staging_dir = target.make(&staging)?;
                tree.write_to(&staging_dir.path)?;
                if skill_export_tree::read_directory(&staging_dir.path)?.digest() != tree.digest()
                    || source_dir.entry(from)?.as_ref() != Some(&identity)
                    || skill_export_tree::read_directory(source)?.digest() != tree.digest()
                {
                    return Err(invalid());
                }
                target.move_to(&staging, &target, to)?;
                if source_dir.entry(from)?.as_ref() != Some(&identity) {
                    return Err(invalid());
                }
                fs::remove_dir_all(source)?;
                Ok(())
            }
            #[cfg(not(unix))]
            {
                Err(error)
            }
        }
    }
}

pub(super) async fn conflict_revision(
    state: &AppState,
    repo: &RepoRecord,
) -> Result<String, AppError> {
    skill_fetch::require_active(repo, false)?;
    // Local trees are read and compared under the mutation lock in both commands.
    if repo.source_type == "local" {
        return Ok(repo.remote_sha.clone());
    }
    if repo.source_type != "github" {
        return Err(AppError::new(
            "skill_source_changed",
            "请重新检查技能来源。",
        ));
    }
    let auth = state.github_auth_for_repo(repo);
    auth.usable()?;
    let remote = fetch_remote_info(
        state.adapters.github.as_ref(),
        &repo.owner,
        &repo.repo,
        &repo.ref_name,
        auth.token(),
        auth.label(),
    )
    .await?;
    if repo_id(&remote.owner, &remote.repo, &remote.resolved_ref) != repo.id {
        return Err(AppError::new(
            "skill_source_changed",
            "请重新检查技能来源。",
        ));
    }
    Ok(remote.sha)
}

// These moves are within a registered staging area and its original filesystem.
// An unexpected destination (even an empty directory) must never be replaced.
pub(super) fn move_registered(from: &Path, to: &Path) -> Result<(), AppError> {
    use skill_links_fs::{changed, Dir};
    let source = Dir::open_root(from.parent().ok_or_else(changed)?)?;
    let target = Dir::open_root(to.parent().ok_or_else(changed)?)?;
    let a = from
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(changed)?;
    let b = to
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(changed)?;
    if !source.entry(a)?.is_some_and(|item| item.directory) {
        return Err(changed());
    }
    source.move_to(a, &target, b)
}

// Early releases could index the same physical library entry a second time
// on a local scan. A shadow row must never grant a second write permission.
pub(super) fn check_scan_aliases(db: &Connection, source: &Path, id: &str) -> Result<(), AppError> {
    let mut rows = db.prepare(
        "SELECT id FROM skills WHERE id<>?1 AND installed=1 AND source_type='installed_local'
         AND install_path=?2",
    )?;
    for row in rows.query_map(params![id, path_string(source)], |r| r.get::<_, String>(0))? {
        let alias = row?;
        skill_links::ensure_unlinked(db, Some(&alias))?;
        if db.query_row(
            "SELECT EXISTS(SELECT 1 FROM skill_sync_records WHERE skill_id=?1)",
            [alias],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(AppError::new(
                "skill_destination_conflict",
                "同一主库目录仍有旧版发布记录，请先整理。",
            ));
        }
    }
    Ok(())
}

pub(super) fn finish_move(
    db: &Connection,
    from: &Path,
    to: &Path,
    digest: &str,
    persist: impl FnOnce(&Connection) -> Result<usize, AppError>,
) -> Result<(), AppError> {
    let identity = directory_identity(to)?;
    let unchanged = || -> Result<bool, AppError> {
        Ok(directory_identity(to)? == identity
            && skill_export_tree::read_directory(to)?.digest() == digest)
    };
    let saved = (|| -> Result<(), AppError> {
        let tx = db.unchecked_transaction()?;
        if persist(&tx)? != 1 || !unchanged()? {
            return Err(skill_links_fs::changed());
        }
        tx.commit()?;
        Ok(())
    })();
    if let Err(error) = saved {
        if unchanged().unwrap_or(false) && move_library_tree(to, from).is_ok() {
            return Err(error);
        }
        return Err(AppError::with_details(
            "skill_replace_recovery_required",
            "文件已移动，登记或还原未完成，请核对两个目录。",
            format!("{} -> {} ({})", from.display(), to.display(), error.code),
        ));
    }
    Ok(())
}

// Historic library preferences can themselves point at a former copy target.
// Exclude those paths and aliases from the legacy temporary-file scanner.
pub(super) fn allow_cleanup(home: &Path, path: &Path) -> bool {
    fn key(path: &Path) -> PathBuf {
        PathBuf::from(skill_export_tree::name_key(&path.to_string_lossy()))
    }
    let location = key(path);
    let resolved = path.canonicalize().ok().map(|p| key(&p));
    sync_target_specs(home)
        .filter(|target| !is_active_target(target.id))
        .all(|target| {
            let reserved = key(&target.path);
            if location.starts_with(&reserved) || reserved.starts_with(&location) {
                return false;
            }
            match (&resolved, target.path.canonicalize()) {
                (Some(actual), Ok(real)) => {
                    let real = key(&real);
                    !actual.starts_with(&real) && !real.starts_with(actual)
                }
                _ => true,
            }
        })
}
