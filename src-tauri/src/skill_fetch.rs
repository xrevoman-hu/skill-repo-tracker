//! A source archive belongs to the current operation only. A registered backup
//! can supply the same bytes but cannot advance a skill's verified scan.
use super::*;
use skill_export_tree::{read_archive, SkillTree};

const MAX_ARCHIVE: u64 = 128 * 1024 * 1024;

fn stale() -> AppError {
    AppError::new(
        "skill_update_target_changed",
        "仓库、账号或已检测版本发生变化，请刷新后重试。",
    )
}

pub(super) fn require_active(repo: &RepoRecord, english: bool) -> Result<(), AppError> {
    if repo.check_status == "archived" {
        return Err(AppError::new(
            "repository_archived",
            if english {
                format!(
                    "{} ({}) is archived. Select the skill from the new branch.",
                    repo.name, repo.ref_name
                )
            } else {
                format!(
                    "{} 的旧分支 {} 已归档，请从新分支重新选择技能。",
                    repo.name, repo.ref_name
                )
            },
        ));
    }
    Ok(())
}

pub(super) fn register_evidence(
    conn: &Connection,
    manifest: &serde_json::Value,
) -> Result<(), AppError> {
    let Some(items) = manifest["items"].as_array() else {
        return Ok(());
    };
    for item in items {
        let (Some(id), Some(epoch), Some(sha), Some(digest), Some(path), Some(bytes), Some(branch)) = (
            item["repo_id"].as_str(),
            item["account_epoch"].as_i64(),
            item["resolved_sha"].as_str(),
            item["sha256"].as_str(),
            item["zip_path"].as_str(),
            item["size_bytes"].as_i64(),
            item["ref"].as_str(),
        ) else {
            continue;
        };
        if conn.execute("INSERT OR REPLACE INTO skill_archive_evidence(repo_id,account_epoch,ref_name,sha,path,size_bytes,digest)
          SELECT id,account_epoch,ref_name,?4,?5,?6,?7 FROM repositories
          WHERE id=?1 AND account_epoch=?2 AND ref_name=?3 AND binding_invalid=0 AND backup_path=?5 AND last_backup_sha=?4",
          params![id,epoch,branch,sha,path,bytes,digest])?!=1{return Err(stale())}
    }
    Ok(())
}

fn trusted_backup(
    db: &Connection,
    repo: &RepoRecord,
    sha: &str,
) -> Result<Option<Vec<u8>>, AppError> {
    let evidence=db.query_row("SELECT e.path,e.size_bytes,e.digest FROM skill_archive_evidence e
      JOIN repositories r ON r.id=e.repo_id AND e.ref_name=r.ref_name AND e.account_epoch=r.account_epoch
      WHERE r.id=?1 AND e.sha=?2 AND r.binding_invalid=0",params![repo.id,sha],
      |r|Ok((r.get::<_,String>(0)?,r.get::<_,u64>(1)?,r.get::<_,String>(2)?))
    ).optional()?;
    let Some((path, size, digest)) = evidence else {
        return Ok(None);
    };
    let Some(root) = get_setting(db, "backup_root")? else {
        return Ok(None);
    };
    let file = PathBuf::from(path);
    let root = expand_tilde(&root);
    if file.parent().and_then(Path::parent) != Some(&root) || size > MAX_ARCHIVE {
        return Ok(None);
    }
    let Some(parent) = file.parent() else {
        return Err(stale());
    };
    if !file.try_exists()? {
        return Ok(None);
    }
    backup_fs::identity_from_path(&root)?;
    let identity = backup_fs::identity_from_path(parent)?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let input = options.open(&file)?;
    if !input.metadata()?.is_file() || input.metadata()?.len() != size {
        return Err(stale());
    }
    let mut data = Vec::new();
    input.take(MAX_ARCHIVE + 1).read_to_end(&mut data)?;
    if data.len() as u64 != size
        || sha256_hex(&data) != digest
        || identity != backup_fs::identity_from_path(parent)?
    {
        return Err(AppError::new(
            "skill_backup_changed",
            "源码备份已变化，请重新核实备份。",
        ));
    }
    Ok(Some(data))
}

fn check_zip(bytes: &[u8]) -> Result<(), AppError> {
    if bytes.len() as u64 > MAX_ARCHIVE {
        return Err(stale());
    }
    let count = skill_export_tree::archive_count(bytes)?;
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    if zip.len() != count || zip.has_overlapping_files()? || zip.len() > 20_000 {
        return Err(stale());
    }
    let mut expanded = 0u64;
    for index in 0..zip.len() {
        let file = zip.by_index(index)?;
        expanded = expanded.saturating_add(file.size());
        if file.size() > 64 * 1024 * 1024
            || expanded > 512 * 1024 * 1024
            || file.enclosed_name().is_none()
        {
            return Err(AppError::new(
                "skill_archive_limit",
                "源码包过大或含不安全路径。",
            ));
        }
    }
    Ok(())
}

pub(super) fn binding_epoch(db: &Connection, repo: &RepoRecord) -> Result<i64, AppError> {
    db.query_row(
        "SELECT account_epoch FROM repositories WHERE id=?1 AND github_account_id IS ?2
         AND binding_invalid=0 AND ref_name=?3 AND remote_sha=?4 AND source_type='github'
         AND created_at=?5 AND owner=?6 AND repo=?7 AND check_status!='archived'",
        params![
            repo.id,
            repo.github_account_id,
            repo.ref_name,
            repo.remote_sha,
            repo.created_at,
            repo.owner,
            repo.repo
        ],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(stale)
}

pub(super) fn check_binding(
    db: &Connection,
    repo: &RepoRecord,
    epoch: i64,
) -> Result<(), AppError> {
    if binding_epoch(db, repo)? != epoch {
        return Err(stale());
    }
    Ok(())
}

pub(super) struct RemoteFiles {
    pub(super) trees: HashMap<String, SkillTree>,
    pub(super) sha: String,
    pub(super) notice: Option<String>,
}

pub(super) async fn fetch(
    state: &AppState,
    repo: &RepoRecord,
    items: &[SkillRecord],
    pinned: bool,
    english: bool,
) -> Result<RemoteFiles, AppError> {
    require_active(repo, english)?;
    let (epoch, verified, when, need) = {
        let db = state.db.lock().expect("db mutex poisoned");
        let (epoch, verified, when) = db.query_row(
            "SELECT account_epoch,verified_sha,verified_at FROM repositories WHERE id=?1",
            [&repo.id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )?;
        check_binding(&db, repo, repo.account_epoch)?;
        let mut need = pinned;
        for skill in items {
            let fresh:bool=db.query_row("SELECT scan_sha IS ?2 AND scan_digest IS NOT NULL AND accepted_digest IS scan_digest AND library_digest IS NOT NULL FROM skills WHERE id=?1",params![skill.id,verified],|r|r.get(0))?;
            need |= !skill.installed || (!fresh && skill.status != "source-unavailable");
        }
        (epoch, verified, when, need)
    };
    let auth = state.github_auth_for_repo(repo);
    auth.usable()?;
    if auth.account_id != repo.github_account_id {
        return Err(stale());
    }
    let mut notice = None;
    let remote = if pinned {
        if verified.as_ref().is_some_and(|s| s != &repo.remote_sha) {
            return Err(stale());
        }
        None
    } else {
        match fetch_remote_info(
            state.adapters.github.as_ref(),
            &repo.owner,
            &repo.repo,
            &repo.ref_name,
            auth.token(),
            auth.label(),
        )
        .await
        {
            Ok(value) if repo_id(&value.owner, &value.repo, &value.resolved_ref) == repo.id => {
                Some(value)
            }
            Ok(_) => return Err(stale()),
            Err(e)
                if e.code == "github_network"
                    && verified.as_deref() == Some(&repo.remote_sha)
                    && items
                        .iter()
                        .all(|s| s.installed && s.status == "installed-latest") =>
            {
                notice = Some(if english {
                    format!(
                        "Could not reach {}. Last verified at {}. Use the local copy?",
                        repo.name,
                        when.as_deref().unwrap_or("an unknown time")
                    )
                } else {
                    format!(
                        "{} 未能联网，最后核实于 {}。确认使用本机版本？",
                        repo.name,
                        when.as_deref().unwrap_or("未知")
                    )
                });
                None
            }
            Err(error) => return Err(error),
        }
    };
    let sha = remote
        .as_ref()
        .map(|x| x.sha.clone())
        .unwrap_or_else(|| repo.remote_sha.clone());
    let rescan = !pinned && verified.as_ref() != Some(&sha);
    let mut trees = HashMap::new();
    if (need || rescan) && notice.is_none() {
        let backup = {
            let db = state.db.lock().expect("db mutex poisoned");
            check_binding(&db, repo, epoch)?;
            trusted_backup(&db, repo, &sha)?
        };
        let bytes = match backup {
            Some(bytes) => bytes,
            None => {
                let transport = adapters::SkillArchiveTransport(
                    state.adapters.github.as_ref(),
                    MAX_ARCHIVE as usize,
                );
                download_zip(
                    &transport,
                    &repo.owner,
                    &repo.repo,
                    &sha,
                    auth.token(),
                    auth.label(),
                )
                .await?
            }
        };
        check_zip(&bytes)?;
        let mut total = 0;
        let mut entries = 0;
        let scans = if rescan {
            Some(scan_skills_from_zip(&bytes, &repo.name)?)
        } else {
            None
        };
        for skill in items {
            if scans
                .as_ref()
                .map_or(skill.status == "source-unavailable", |list| {
                    !list.iter().any(|s| s.path == skill.path)
                })
            {
                continue;
            }
            let tree = read_archive(&bytes, &skill.path)?;
            total += tree.byte_len();
            entries += tree.len();
            skill_export_tree::check_total(total, entries)?;
            if !rescan
                && !skill_hashes_from_zip(&bytes, &skill.path)?
                    .matches_stored_digest(skill.remote_hash.as_deref())
            {
                return Err(AppError::with_details(
                    "skill_remote_hash_mismatch",
                    "下载的 Skill 内容与检测记录不一致，未修改本地文件。",
                    format!(
                        "expected {}",
                        skill.remote_hash.as_deref().unwrap_or("unknown")
                    ),
                ));
            }
            trees.insert(skill.id.clone(), tree);
        }
        let db = state.db.lock().expect("db mutex poisoned");
        check_binding(&db, repo, epoch)?;
        let tx = db.unchecked_transaction()?;
        if let (Some(scans), Some(remote)) = (scans, remote.as_ref()) {
            let plugins = scan_plugins_from_zip(&bytes, &repo.name, &scans)?;
            save_repository_with_plugins(
                &tx,
                remote,
                &scans,
                &plugins,
                repo.github_account_id.as_deref(),
                &readme_search_from_zip(&bytes),
            )?;
        }
        for (id, tree) in &trees {
            if tx.execute("UPDATE skills SET scan_sha=?2,scan_digest=?3 WHERE id=?1 AND (scan_sha IS NULL OR scan_sha=?2) AND (scan_digest IS NULL OR scan_digest=?3)",params![id,sha,tree.digest()])?!=1{return Err(stale())}
        }
        tx.commit()?;
    }
    if notice.is_none() && !pinned {
        let db = state.db.lock().expect("db mutex poisoned");
        if db.execute("UPDATE repositories SET verified_at=?2 WHERE id=?1 AND verified_sha=?3 AND account_epoch=?4
            AND binding_invalid=0 AND check_status<>'archived' AND remote_sha=?3",params![repo.id,utc_now(),sha,epoch])?!=1{return Err(stale())}
        if repo.github_account_id.is_some() {
            notice = Some(if english {
                format!("{} was accessed with a linked account. The exported files will be unencrypted.", repo.name)
            } else {
                format!("{} 使用绑定账号读取，导出的文件为明文。", repo.name)
            });
        }
    }
    Ok(RemoteFiles { trees, sha, notice })
}
