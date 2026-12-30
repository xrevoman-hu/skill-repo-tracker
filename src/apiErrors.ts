// Register related backend codes together without repeating the namespace on every entry.
function errorGroup(prefix: string, entries: Record<string, string>) {
  return Object.fromEntries(Object.entries(entries).map(([key, text]) => [prefix + key, text]));
}

const migrationPackage = (detail: string) => `The migration package ${detail}`;
const promptZip = (detail: string) => `The prompt ZIP ${detail}`;

const ENGLISH_API_ERRORS: Record<string, string> = {
  settings_conflict: "Saved settings have changed. Reload app data and review the latest settings before retrying.",
  skill_folder_conflict: "The folder or catalog changed. Reload before editing.",
  skill_folder_name_invalid: "Use a valid folder name without path separators.",
  skill_folder_name_exists: "Choose another folder name.",
  skill_folder_invalid_members: "Review the selected skills.",
  skill_link_changed: "The target changed. Check it again.",
  skill_link_busy: "Another link operation is running.",
  skill_link_in_use: "Unlink the skill before making this change.",
  skill_not_installed: "Store this skill in the library first.",
  skill_conversion_protected: "Protected copy. Preview again.",
  skill_export_unavailable: "Check the destination and library before retrying.",
  filesystem_error: "A filesystem operation failed.",
  sqlite_error: "A SQLite database operation failed.",
  temp_artifact_error: "A temporary file operation failed.",
  zip_error: "The ZIP archive could not be read.",
  ...errorGroup("prompt_", {
    content_required: "Prompt content is required.",
    content_too_large: "Prompt content must not exceed 5 MiB (5,242,880 UTF-8 bytes).",
    export_destination_invalid: "The export destination is invalid.",
    export_dialog_failed: "The export save dialog could not be opened.",
    export_empty_selection: "Select at least one prompt before exporting.",
    export_flush_failed: "The exported ZIP could not be fully written.",
    export_path_failed: "The selected export path could not be resolved.",
    export_yaml_failed: "The prompt metadata could not be encoded for Markdown export.",
    fts_integrity_failed: "The prompt search index failed its integrity check.",
    id_conflict: "A prompt with this ID already exists.",
    id_invalid: "The prompt ID contains unsupported characters.",
    not_found: "This prompt no longer exists.",
    page_invalid: "The page number must start at 1.",
    page_size_invalid: "Page size must be 30, 50, or 100.",
    revision_conflict: "This prompt changed in another operation. Reload it and try again.",
    schema_incompatible: "The existing prompt database schema is incompatible. The migration was rolled back.",
    schema_integrity_failed: "The prompt database failed its integrity check.",
    search_cancelled: "This search was replaced by a newer query.",
    search_failed: "Prompt search failed.",
    search_timeout: "Search exceeded one second and was cancelled. Narrow the query and try again.",
    selection_drift: "The prompt library changed during export. Review the selection and try again.",
    tag_already_exists: "A tag with this name already exists.",
    tag_merge_required: "A tag with this name already exists. Confirm that you want to merge them.",
    tag_merge_same: "A tag cannot be merged into itself.",
    tag_name_required: "Tag name is required.",
    tag_name_too_long: "Tag name must not exceed 50 characters.",
    tag_not_found: "The selected tag no longer exists.",
    title_required: "Prompt title is required.",
    title_too_long: "Prompt title must not exceed 200 characters.",
    too_many_tags: "A prompt can have at most 20 tags.",
  }),
  ...errorGroup("prompt_reorder_", {
    drift: "The prompt library changed while reordering. Refresh and try again.",
    invalid_request: "The requested prompt position is invalid. Try moving it again.",
    invalid_neighbors: "The selected prompt position is no longer valid. Try dragging again.",
    neighbor_not_found: "A neighbouring prompt no longer exists. Refresh and try again.",
    pinned_boundary: "Pinned and unpinned prompts cannot be reordered across groups.",
  }),
  ...errorGroup("prompt_zip_", {
    path_unsafe: "An unsafe ZIP entry path was blocked.",
    bom_forbidden: "Prompt ZIP files must be UTF-8 without a byte-order mark.",
    database_failed: promptZip("could not be imported into the local database."),
    dialog_failed: promptZip("file picker could not be opened."),
    duplicate_entry: promptZip("contains a duplicate archive path."),
    duplicate_prompt: promptZip("contains a duplicate prompt ID."),
    entry_hash_mismatch: "A prompt ZIP entry failed its SHA-256 integrity check.",
    extra_entry: promptZip("contains a file that is not listed in its manifest."),
    file_changed: "The selected prompt ZIP changed after preview. Preview it again.",
    frontmatter_invalid: "A prompt Markdown file contains invalid or unsupported front matter.",
    fts_integrity_failed: "The prompt search index failed its integrity check after import.",
    import_request_invalid: promptZip("import request is incomplete. Preview the package again."),
    io_failed: promptZip("could not be read or written."),
    legacy_unsupported: "This manifest-less prompt ZIP is from an older export and cannot be imported.",
    library_changed: "The prompt library changed after preview. Preview the ZIP again.",
    manifest_invalid: promptZip("manifest is missing or invalid."),
    metadata_too_large: promptZip("contains too much retained metadata."),
    path_failed: "The selected prompt ZIP path could not be resolved.",
    schema_unsupported: "This prompt ZIP schema version is not supported.",
    size_limit_exceeded: promptZip("exceeds the supported size limits."),
    total_size_overflow: promptZip("content total is invalid."),
    too_many_tags: promptZip("contains too many unique tags."),
    utf8_invalid: "A prompt ZIP entry is not valid UTF-8.",
  }),
  ...errorGroup("migration_", {
    export_failed: migrationPackage("could not be exported."),
    import_fingerprint_invalid: migrationPackage("fingerprint is missing or invalid. Preview the package again."),
    import_path_invalid: migrationPackage("path is invalid."),
    package_changed_since_preview: migrationPackage("changed after preview. Preview it again before importing."),
    package_file_too_large: migrationPackage("file exceeds the supported size limit."),
    package_invalid: migrationPackage("is invalid."),
    preflight_failed: migrationPackage("could not be validated before import."),
    schema_unsupported: "This migration package version is not supported.",
    v1_json_invalid: "The legacy v1 migration package contains invalid JSON.",
    v1_schema_unsupported: "This legacy v1 migration package version is not supported.",
    v1_too_large: "The legacy v1 migration package exceeds the supported size limit.",
  }),
  ...errorGroup("prompt_migration_", {
    archive_size_overflow: "The migration archive size is invalid.",
    archive_too_large: "The migration archive exceeds the supported size limit.",
    atomic_replace_failed: migrationPackage("could not be finalized atomically."),
    body_summary_mismatch: "Prompt body totals do not match the migration manifest.",
    conflict_drift: "Prompt conflicts changed after preview. Preview the package again.",
    dangling_link: migrationPackage("contains a tag link to a missing prompt or tag."),
    duplicate_id_exhausted: "A unique ID could not be generated for an imported copy.",
    duplicate_link: migrationPackage("contains a duplicate prompt-tag link."),
    duplicate_prompt: migrationPackage("contains a duplicate prompt ID."),
    duplicate_tag: migrationPackage("contains a duplicate tag ID."),
    entry_digest_mismatch: "A migration entry failed its SHA-256 integrity check.",
    entry_too_large: "A migration entry exceeds the supported size limit.",
    format_unknown: "The selected file is not a supported migration package.",
    fts_integrity_failed: "The imported prompt search index failed its integrity check.",
    id_invalid: migrationPackage("contains an invalid public ID."),
    io_failed: migrationPackage("could not be read or written."),
    json_invalid: migrationPackage("contains invalid JSON."),
    jsonl_invalid: migrationPackage("contains an invalid JSONL record."),
    jsonl_record_too_large: "A migration JSONL record exceeds the supported size limit.",
    manifest_invalid: "The migration manifest is invalid.",
    meta_missing: "The prompt library metadata row is missing.",
    order_count_overflow: migrationPackage("contains too many prompt ordering records."),
    parent_missing: migrationPackage("destination folder is missing."),
    path_invalid: migrationPackage("contains an unsafe or invalid path."),
    preflight_drift: "Migration validation changed before import. Preview the package again.",
    prompt_content_invalid: migrationPackage("contains invalid prompt content."),
    prompt_content_too_large: "A prompt in the migration package exceeds 5 MiB.",
    prompt_excerpt_mismatch: "A prompt excerpt does not match its content.",
    prompt_hash_mismatch: "A prompt failed its SHA-256 integrity check.",
    prompt_title_invalid: migrationPackage("contains an invalid prompt title."),
    prompt_title_not_normalized: "A prompt title is not Unicode NFC normalized.",
    record_limit_overflow: migrationPackage("contains too many records."),
    reference_drift: "Migration references changed after preview. Preview the package again.",
    revision_invalid: migrationPackage("contains an invalid prompt revision."),
    schema_unsupported: "This prompt migration schema version is not supported.",
    sensitive_field: "A prohibited sensitive field was found in the migration package.",
    sensitive_policy_missing: migrationPackage("is missing its sensitive-data policy."),
    tag_id_conflict: "An imported tag ID conflicts with a different local tag.",
    tag_invalid: migrationPackage("contains an invalid tag."),
    tag_not_normalized: "A tag name is not Unicode NFC normalized.",
    timestamp_invalid: migrationPackage("contains an invalid timestamp."),
    too_many_links: migrationPackage("contains too many prompt-tag links."),
    too_many_prompts: migrationPackage("contains too many prompts."),
    too_many_prompt_tags: "A prompt in the migration package has more than 20 tags.",
    too_many_records: migrationPackage("contains too many records."),
    too_many_tags: migrationPackage("contains too many tags."),
    total_body_too_large: "The total prompt content in the migration package exceeds the supported limit.",
    total_size_overflow: "The total prompt content size is invalid.",
    zip_duplicate_entry: "The migration ZIP contains a duplicate entry.",
    zip_entry_missing: "A required migration ZIP entry is missing.",
    zip_invalid: "The migration ZIP is invalid or damaged.",
    zip_path_invalid: "The migration ZIP contains an unsafe path.",
    database_failed: "The migration database operation failed.",
  }),
};

function errorStringField(error: unknown, field: "code" | "details" | "message") {
  if (!error || typeof error !== "object" || !(field in error)) return "";
  const value = (error as Record<string, unknown>)[field];
  return typeof value === "string" ? value : "";
}

export function localizedApiErrorMessage(
  error: unknown,
  language: "zh" | "en",
  fallback: string,
) {
  const code = errorStringField(error, "code");
  const original = error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : errorStringField(error, "message");
  const message = language === "en" && code && ENGLISH_API_ERRORS[code]
    ? ENGLISH_API_ERRORS[code]
    : original || fallback;
  const details = errorStringField(error, "details");
  return details && !message.includes(details) ? `${message} (${details})` : message;
}
