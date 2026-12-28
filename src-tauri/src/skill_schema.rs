use crate::AppError;
use rusqlite::Connection;

const LINKS: &str = r#"
CREATE TABLE IF NOT EXISTS managed_skill_links(
 skill_id TEXT NOT NULL, target_id TEXT NOT NULL CHECK(target_id IN ('codex','claude')),
 revision INTEGER NOT NULL, record TEXT NOT NULL,
 PRIMARY KEY(skill_id,target_id)
);
CREATE TABLE IF NOT EXISTS skill_link_operations(
 id TEXT PRIMARY KEY, skill_id TEXT NOT NULL, target_id TEXT NOT NULL,
 request_hash TEXT NOT NULL, state TEXT NOT NULL, record TEXT NOT NULL, cleanup_evidence TEXT
);
CREATE INDEX IF NOT EXISTS skill_link_ops_by_skill ON skill_link_operations(skill_id,target_id,state);
CREATE UNIQUE INDEX IF NOT EXISTS skill_link_one_pending ON skill_link_operations(skill_id,target_id)
 WHERE state NOT IN ('complete','rolled-back');
CREATE TABLE IF NOT EXISTS skill_conversion_receipts(
 id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, report TEXT
);
"#;
pub(crate) const PROJECTS: &str = "
    CREATE TABLE skill_folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        revision INTEGER NOT NULL CHECK (revision > 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE skill_folder_items (
        folder_id TEXT NOT NULL REFERENCES skill_folders(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        instance_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        repo_id TEXT NOT NULL,
        path TEXT NOT NULL,
        ref_name TEXT NOT NULL,
        name TEXT NOT NULL,
        repo_name TEXT NOT NULL,
        PRIMARY KEY(folder_id,instance_id),
        UNIQUE(folder_id,position)
    );
    CREATE TABLE skill_folder_receipts (
        op_id TEXT PRIMARY KEY,
        request_digest TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        revision INTEGER,
        created_at TEXT NOT NULL
    );
    CREATE TABLE skill_export_receipts (
        op_id TEXT PRIMARY KEY,
        folder_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        state TEXT NOT NULL,
        result TEXT,
        staging TEXT,
        created_at TEXT NOT NULL
    );
";

// The scan commit is distinct from repositories.remote_sha, which a backup can advance.
// Never derive a fresh local authorization from a migration-package path.
pub(super) fn migrate_distribution(db: &Connection) -> Result<(), AppError> {
    db.execute_batch(
        "ALTER TABLE skills ADD COLUMN instance_id TEXT;
         UPDATE skills SET instance_id=lower(hex(randomblob(16)));
         CREATE UNIQUE INDEX skill_instance_id ON skills(instance_id);
         ALTER TABLE skills ADD COLUMN source_rev INTEGER NOT NULL DEFAULT 1;
         ALTER TABLE skills ADD COLUMN scan_sha TEXT;
         ALTER TABLE skills ADD COLUMN scan_digest TEXT;
         ALTER TABLE skills ADD COLUMN accepted_digest TEXT;
         ALTER TABLE skills ADD COLUMN library_digest TEXT;
         ALTER TABLE skills ADD COLUMN library_identity TEXT;
         ALTER TABLE skills ADD COLUMN removed_from_library INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE repositories ADD COLUMN verified_sha TEXT;
         ALTER TABLE repositories ADD COLUMN verified_at TEXT;
         ALTER TABLE repositories ADD COLUMN source_identity TEXT;
         ALTER TABLE repositories ADD COLUMN account_epoch INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE repositories ADD COLUMN binding_invalid INTEGER NOT NULL DEFAULT 0;
         CREATE TRIGGER assign_skill_instance AFTER INSERT ON skills WHEN NEW.instance_id IS NULL
            BEGIN UPDATE skills SET instance_id=lower(hex(randomblob(16))) WHERE id=NEW.id; END;
         CREATE TRIGGER skill_source_revision AFTER UPDATE OF
           remote_hash, name, path, ref_name, local_path, install_path, status, installed,
           deleted_at, scan_sha, scan_digest, library_digest, library_identity ON skills
           WHEN NEW.name IS NOT OLD.name OR NEW.path IS NOT OLD.path OR NEW.ref_name IS NOT OLD.ref_name
             OR NEW.remote_hash IS NOT OLD.remote_hash OR NEW.scan_sha IS NOT OLD.scan_sha
             OR NEW.scan_digest IS NOT OLD.scan_digest OR NEW.installed IS NOT OLD.installed
             OR NEW.library_digest IS NOT OLD.library_digest OR NEW.library_identity IS NOT OLD.library_identity
             OR NEW.status IS NOT OLD.status OR NEW.local_path IS NOT OLD.local_path
             OR NEW.install_path IS NOT OLD.install_path OR NEW.deleted_at IS NOT OLD.deleted_at
           BEGIN UPDATE skills SET source_rev=source_rev+1 WHERE id=NEW.id; END;
         CREATE TRIGGER skill_binding_changed AFTER UPDATE OF github_account_id ON repositories
           WHEN OLD.github_account_id IS NOT NEW.github_account_id
           BEGIN UPDATE repositories SET account_epoch=account_epoch+1, verified_sha=NULL,verified_at=NULL,
                  binding_invalid=(NEW.github_account_id IS NULL) WHERE id=NEW.id;
             UPDATE skills SET scan_sha=NULL,scan_digest=NULL WHERE repo_id=NEW.id;
           END;
         CREATE TABLE skill_archive_evidence(
            repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
            account_epoch INTEGER NOT NULL, ref_name TEXT NOT NULL, sha TEXT NOT NULL,
            path TEXT NOT NULL, size_bytes INTEGER NOT NULL, digest TEXT NOT NULL,
            PRIMARY KEY(repo_id,account_epoch,ref_name,sha));"
    )?;
    db.execute_batch(PROJECTS)?;
    // Reusing a repository/path id must invalidate an open editor, even when
    // the row was removed and re-created between two renders.
    db.execute_batch(
        "CREATE INDEX skill_folder_instances ON skill_folder_items(instance_id);
         CREATE TRIGGER skill_folder_member_deleted AFTER DELETE ON skills
         BEGIN
           UPDATE skill_folders SET revision=revision+1 WHERE id IN
             (SELECT folder_id FROM skill_folder_items WHERE instance_id=OLD.instance_id);
         END;
         CREATE TRIGGER skill_folder_member_changed AFTER UPDATE OF
           instance_id,source_type,repo_id,path,ref_name,deleted_at ON skills
         WHEN OLD.instance_id IS NOT NULL AND
           (OLD.instance_id IS NOT NEW.instance_id OR OLD.source_type IS NOT NEW.source_type
            OR OLD.repo_id IS NOT NEW.repo_id OR OLD.path IS NOT NEW.path
            OR OLD.ref_name IS NOT NEW.ref_name OR OLD.deleted_at IS NOT NEW.deleted_at)
         BEGIN
           UPDATE skill_folders SET revision=revision+1 WHERE id IN
             (SELECT folder_id FROM skill_folder_items WHERE instance_id=OLD.instance_id);
         END;",
    )?;
    db.execute_batch(LINKS)?;
    Ok(())
}

// A recorded migration is not proof that its tables survived a restore.
// Never regenerate identities here: a missing project source is allowed,
// but attaching that project to a replacement skill would change its meaning.
pub(super) fn validate_distribution(db: &Connection) -> Result<(), AppError> {
    let incomplete = |object: &str| {
        AppError::with_details(
            "skill_schema_incomplete",
            "技能数据库结构或实例标识不完整，已停止升级。请保留当前数据库并核对可恢复的完整备份。",
            object,
        )
    };
    // Check required columns without reading any content or assuming column order.
    let mut primary_key = db.prepare(
        "SELECT coalesce(group_concat(name, ',' ORDER BY pk), '') = ?2
         FROM pragma_table_info(?1, 'main') WHERE pk > 0",
    )?;
    for (table, key, columns) in [
        ("skills", "id", "instance_id,source_rev,scan_sha,scan_digest,accepted_digest,library_digest,library_identity,removed_from_library"),
        ("repositories", "id", "backup_enabled,verified_sha,verified_at,source_identity,account_epoch,binding_invalid"),
        ("skill_archive_evidence", "repo_id,account_epoch,ref_name,sha", "path,size_bytes,digest"),
        ("skill_folders", "id", "name,name_key,revision,created_at,updated_at"),
        ("skill_folder_items", "folder_id,instance_id", "position,source_type,repo_id,path,ref_name,name,repo_name"),
        ("skill_folder_receipts", "op_id", "request_digest,folder_id,revision,created_at"),
        ("skill_export_receipts", "op_id", "folder_id,revision,state,result,staging,created_at"),
        ("managed_skill_links", "skill_id,target_id", "revision,record"),
        ("skill_link_operations", "id", "skill_id,target_id,request_hash,state,record,cleanup_evidence"),
        ("skill_conversion_receipts", "id", "request_hash,report"),
    ] {
        let matches: bool = primary_key.query_row([table, key], |row| row.get(0))?;
        if !matches || db.prepare(&format!("SELECT {columns} FROM main.{table} LIMIT 0")).is_err() {
            return Err(incomplete(table));
        }
    }
    let mut index = db.prepare(
        "SELECT EXISTS(SELECT 1 FROM pragma_index_list(?1, 'main')
                       WHERE name=?2 AND [unique]=?3 AND partial=?4)
            AND (SELECT group_concat(coalesce(name,''), ',' ORDER BY seqno)
                 FROM pragma_index_info(?2, 'main'))=?5",
    )?;
    for spec in [
        ("skills", "skill_instance_id", true, false, "instance_id"),
        (
            "skill_folder_items",
            "skill_folder_instances",
            false,
            false,
            "instance_id",
        ),
        (
            "skill_link_operations",
            "skill_link_ops_by_skill",
            false,
            false,
            "skill_id,target_id,state",
        ),
        (
            "skill_link_operations",
            "skill_link_one_pending",
            true,
            true,
            "skill_id,target_id",
        ),
    ] {
        if !index.query_row(spec, |row| row.get::<_, bool>(0))? {
            return Err(incomplete(spec.1));
        }
    }
    let mut trigger = db.prepare(
        "SELECT EXISTS(SELECT 1 FROM main.sqlite_schema
                       WHERE type='trigger' AND tbl_name=?1 AND name=?2)",
    )?;
    for (table, name) in [
        ("skills", "assign_skill_instance"),
        ("skills", "skill_source_revision"),
        ("skills", "skill_folder_member_deleted"),
        ("skills", "skill_folder_member_changed"),
        ("repositories", "skill_binding_changed"),
    ] {
        if !trigger.query_row([table, name], |row| row.get::<_, bool>(0))? {
            return Err(incomplete(name));
        }
    }
    // The verified non-partial unique index enforces uniqueness, but allows NULL.
    let invalid: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM main.skills
                       WHERE typeof(instance_id)<>'text' OR trim(instance_id)='')",
        [],
        |row| row.get(0),
    )?;
    if invalid {
        return Err(incomplete("skills.instance_id"));
    }
    Ok(())
}
