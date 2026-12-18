//! Settings shown to the operator and the transaction that commits their edits.
use crate::{
    expand_tilde, get_setting, github_auth_configured, remember_skill_library_roots,
    serialize_sync_targets, set_setting,
    settings_directories::{cleanup_created_settings_directories, CreatedSettingsDirectory},
    settings_from_db, AppError, AppSettings, UpdateSettingsRequest,
};
use rusqlite::Transaction;
use serde::Deserialize;

// Only writable preferences participate. The skillsRoot alias, current filesystem
// availability and GitHub verification metadata do not represent user changes.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SavedSettings {
    backup_root: String,
    skill_library_root: String,
    default_sync_targets: Vec<String>,
    sync_backup_keep: i64,
    auto_check_interval: i64,
    auto_check_enabled: bool,
    auto_backup_enabled: bool,
}

impl SavedSettings {
    pub(super) fn check(&self, current: &AppSettings) -> Result<(), AppError> {
        if self.backup_root != current.backup_root
            || self.skill_library_root != current.skill_library_root
            || self.default_sync_targets != current.default_sync_targets
            || self.sync_backup_keep != current.sync_backup_keep
            || self.auto_check_interval != current.auto_check_interval
            || self.auto_check_enabled != current.auto_check_enabled
            || self.auto_backup_enabled != current.auto_backup_enabled
        {
            return Err(AppError::new(
                "settings_conflict",
                "已保存的设置已变更。请先刷新应用数据，检查最新设置后重试。",
            ));
        }
        Ok(())
    }
}

pub(super) fn write(
    transaction: &Transaction<'_>,
    request: UpdateSettingsRequest,
) -> Result<AppSettings, AppError> {
    if let Some(value) = request.backup_root {
        set_setting(transaction, "backup_root", value)?;
    }
    let requested_library_root = request.skill_library_root.or(request.skills_root);
    if let Some(value) = requested_library_root {
        let mut roots_to_remember = get_setting(transaction, "skill_library_root")?
            .or(get_setting(transaction, "skills_root")?)
            .into_iter()
            .map(|root| expand_tilde(&root))
            .collect::<Vec<_>>();
        roots_to_remember.push(expand_tilde(&value));
        remember_skill_library_roots(transaction, &roots_to_remember)?;
        set_setting(transaction, "skill_library_root", value.clone())?;
        set_setting(transaction, "skills_root", value)?;
    }
    if let Some(value) = request.default_sync_targets {
        set_setting(
            transaction,
            "default_sync_targets",
            serialize_sync_targets(&value),
        )?;
    }
    if let Some(value) = request.sync_backup_keep {
        set_setting(transaction, "sync_backup_keep", value.clamp(1, 50))?;
    }
    if let Some(value) = request.auto_check_interval {
        set_setting(transaction, "auto_check_interval", value.clamp(15, 1440))?;
    }
    if let Some(value) = request.auto_check_enabled {
        set_setting(transaction, "auto_check_enabled", value)?;
    }
    if let Some(value) = request.auto_backup_enabled {
        set_setting(transaction, "auto_backup_enabled", value)?;
    }
    settings_from_db(transaction, github_auth_configured(transaction))
}

pub(super) fn settings_error_with_directory_cleanup(
    mut error: AppError,
    created_directories: &[CreatedSettingsDirectory],
) -> AppError {
    let cleanup_errors = cleanup_created_settings_directories(created_directories);
    if cleanup_errors.is_empty() {
        return error;
    }
    let cleanup_details = format!(
        "settings directory rollback could not remove every newly created directory: {}",
        cleanup_errors.join("; ")
    );
    error.details = Some(match error.details {
        Some(details) => format!("{details}; {cleanup_details}"),
        None => cleanup_details,
    });
    error
}
