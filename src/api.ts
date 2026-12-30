import type {
  ConversionPreview, ConversionRequest, ConversionResult, ExportResult,
  FolderChange, FolderExport, SetSkillLink, SkillFolder, SkillLink,
} from "./skillDistribution";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CredentialRequest, CredentialResults } from "./credentialTypes";
import type { DeepSeekRequest, DeepSeekPreferences, NoteIdentity, NoteChange, NoteResult, NoteMode } from "./deepseek";
import type { WorkspaceAgentRequest, WorkspaceAgentResult } from "./workspaceAgent";

type ApiError = {
  code: string;
  message: string;
  details?: string;
};

type ApiResponse<T> = {
  ok: boolean;
  data?: T;
  error?: ApiError;
};

export { localizedApiErrorMessage } from "./apiErrors";

export type GitHubAccount = {
  id: string;
  login: string;
  displayName: string;
  avatarUrl?: string | null;
  status: string;
  scopes: string;
  lastVerified?: string | null;
};

export type GitHubRepository = {
  accountId: string;
  accountLogin: string;
  owner: string;
  repo: string;
  fullName: string;
  htmlUrl: string;
  description: string;
  visibility: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  defaultBranch: string;
  language: string;
  stargazersCount: number;
  starred: boolean;
  trackedRepoId?: string | null;
  starredAt?: string | null;
  pushedAt?: string | null;
  updatedAt?: string | null;
  lastRefreshed?: string | null;
  permissions: string;
  readmeSearchText?: string;
  note: string;
};

export type RecognizedSkill = {
  id?: string;
  name: string;
  path?: string;
  version: string;
};

export type RecognizedPlugin = {
  id: string;
  name: string;
  kind: string;
  installCommand: string;
  skillCount: number;
};

export type UiRepository = {
  id: string;
  name: string;
  type: string;
  ref: string;
  skills: number;
  remoteSha: string;
  lastBackupSha: string;
  lastChecked?: string;
  backupStatus: string;
  backupEnabled: boolean;
  checkStatus: string;
  checkError?: string | null;
  suggestedRef?: string | null;
  scanPending?: boolean;
  url?: string;
  branch?: string;
  backupPath?: string;
  snapshotTime?: string;
  recognizedSkills?: RecognizedSkill[];
  recognizedPlugins?: RecognizedPlugin[];
  sourceType?: string;
  localPath?: string | null;
  addedAt?: string;
  readmeSearchText?: string;
  note?: string;
};

export type PluginSkillSummary = {
  id: string;
  name: string;
  path: string;
  version: string;
  status: string;
};

export type SkillPluginReference = {
  id: string;
  name: string;
  kind: string;
  installCommand: string;
};

export type UiPlugin = {
  id: string;
  repoId: string;
  repoName: string;
  name: string;
  description: string;
  kind: string;
  installCommand: string;
  updateCommand?: string | null;
  sourcePath: string;
  sourceExcerpt: string;
  status: string;
  skillCount: number;
  detectedSha: string;
  createdAt: string;
  updatedAt: string;
  linkedSkills?: PluginSkillSummary[];
  note: string;
};

export type PluginDetail = UiPlugin & {
  linkedSkills: PluginSkillSummary[];
};

export type MigrationPackageSummary = {
  path?: string | null;
  cancelled: boolean;
  githubAccounts: number;
  githubRepositories: number;
  repositories: number;
  skills: number;
  plugins: number;
  userNotes: number;
  prompts?: number;
  tags?: number;
  totalBytes?: number;
  message: string;
};

export type PromptTagMode = "all" | "any";
export type PromptSort = "manual" | "updatedDesc";
export type PromptPageSize = 30 | 50 | 100;

export type PromptTag = {
  id: string;
  name: string;
  promptCount: number;
  createdAt: string;
  updatedAt: string;
};

export type PromptSummary = {
  id: string;
  title: string;
  excerpt: string;
  tags: PromptTag[];
  pinned: boolean;
  contentBytes: number;
  createdAt: string;
  updatedAt: string;
  revision: number;
};

export type PromptDetail = PromptSummary & {
  content: string;
};

export type PromptListFilter = {
  query: string;
  tagIds: string[];
  tagMode: PromptTagMode;
  sort: PromptSort;
};

export type PromptListRequest = PromptListFilter & {
  page: number;
  pageSize: PromptPageSize;
};

export type PromptPage = {
  items: PromptSummary[];
  total: number;
  page: number;
  pageSize: PromptPageSize;
  totalPages: number;
  libraryRevision: number;
};

export type PromptSelection =
  | { mode: "explicit"; ids: string[] }
  | {
      mode: "filter";
      filter: PromptListFilter;
      excludedIds: string[];
      expectedLibraryRevision: number;
    };

export type CreatePromptRequest = {
  title: string;
  content: string;
  tagIds: string[];
  pinned?: boolean;
};

export type UpdatePromptRequest = {
  id: string;
  title: string;
  content: string;
  tagIds: string[];
  pinned?: boolean;
  expectedRevision: number;
};

export type ReorderPromptRequest = {
  id: string;
  previousId: string | null;
  nextId: string | null;
  boundary?: "first" | "last";
  expectedRevision: number;
  expectedLibraryRevision: number;
};

export type ReorderPromptResult = {
  libraryRevision: number;
};

export type PromptExportSummary = {
  path?: string | null;
  cancelled: boolean;
  count: number;
  bytes: number;
  message: string;
};

export type PromptMigrationPreview = {
  path?: string | null;
  cancelled: boolean;
  format: "v1" | "v2";
  packageSha256?: string | null;
  packageSizeBytes: number;
  prompts: number;
  tags: number;
  totalBytes: number;
  conflicts: Array<{
    id: string;
    title: string;
    kind: "same" | "different";
  }>;
  differentConflictCount: number;
  hasDifferentConflicts: boolean;
  valid: boolean;
  message: string;
};

export type PromptMigrationConflictStrategy = "keep-local" | "overwrite" | "duplicate";

export type PromptZipConflictStrategy = PromptMigrationConflictStrategy;

export type PromptZipImportConflict = {
  id: string;
  importedTitle: string;
  localTitle: string;
};

export type PromptZipImportPreview = {
  path?: string | null;
  fileName?: string | null;
  cancelled: boolean;
  sha256?: string | null;
  sizeBytes: number;
  expectedLibraryRevision: number;
  prompts: number;
  totalContentBytes: number;
  newPrompts: number;
  identicalPrompts: number;
  conflictingPrompts: number;
  tagsToCreate: number;
  tagsToReuse: number;
  conflicts: PromptZipImportConflict[];
  valid: boolean;
  message: string;
};

export type PromptZipImportRequest = {
  path: string;
  sha256: string;
  sizeBytes: number;
  expectedLibraryRevision: number;
  conflictStrategy: PromptZipConflictStrategy;
};

export type PromptZipImportResult = {
  inserted: number;
  skippedSame: number;
  keptLocal: number;
  overwritten: number;
  duplicated: number;
  createdTags: number;
  reusedTags: number;
  libraryRevision: number;
  message: string;
};

export type UiTask = {
  id: string;
  kind: string;
  target: string;
  progress: string;
  status: string;
  summary: string;
  retryable: boolean;
  retryReason?: string | null;
  log: string[];
  optimistic?: boolean;
};

export type UiSkill = {
  id: string;
  repoId: string;
  name: string;
  description: string;
  repo: string;
  path: string;
  ref: string;
  localVersion: string;
  remoteVersion: string;
  remoteHash?: string | null;
  handledRemoteSha?: string | null;
  handledRemoteHash?: string | null;
  status: string;
  installed: boolean;
  createdAt?: string;
  updatedAt: string;
  sourceType?: string;
  localPath?: string | null;
  installPath?: string | null;
  deletedPath?: string | null;
  syncTargetsMode?: string;
  syncTargets?: string[];
  resolvedSyncTargets?: string[];
  publishedTargets?: string[];
  canRestore?: boolean;
  canDelete?: boolean;
  searchText?: string;
  note?: string;
  plugins?: SkillPluginReference[];
};

export type SkillDetail = {
  id: string;
  name: string;
  description: string;
  repo: string;
  path: string;
  ref: string;
  localVersion: string;
  remoteVersion: string;
  status: string;
  sourceType?: string;
  localPath?: string | null;
  installPath?: string | null;
  syncTargetsMode?: string;
  syncTargets?: string[];
  resolvedSyncTargets?: string[];
  publishedTargets?: string[];
  plugins: SkillPluginReference[];
  skillMd: string;
  filePath?: string | null;
  note?: string;
};

export type SkillUpdateVerificationState =
  | "pending"
  | "stale"
  | "unchanged"
  | "customized"
  | "latest";

export type SkillUpdateConflict = {
  id: string;
  skillId: string;
  taskId: string;
  status: string;
  localHash: string;
  installedHash?: string | null;
  remoteSha: string;
  remoteHash: string;
  verificationState: SkillUpdateVerificationState;
  verifiedLocalHash?: string | null;
  createdAt: string;
  updatedAt: string;
  verifiedAt?: string | null;
  resolvedAt?: string | null;
};

export type SkillActionOutcome =
  | { kind: "updated"; skills: UiSkill[] }
  | { kind: "conflict"; skills: UiSkill[]; conflict: SkillUpdateConflict };

export type AppMetadata = {
  name: string;
  version: string;
  projectGithubUrl: string;
  openSource: boolean;
};

export type AppUpdateCheck = {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
};

export type SyncTarget = {
  id: string;
  label: string;
  path: string;
  exists?: boolean;
};

export type AppSettings = {
  backupRoot: string;
  skillLibraryRoot: string;
  skillsRoot?: string;
  defaultSyncTargets: string[];
  availableSyncTargets: SyncTarget[];
  syncBackupKeep: number;
  autoCheckInterval: number;
  autoCheckEnabled: boolean;
  autoBackupEnabled: boolean;
  githubTokenConfigured: boolean;
  githubTokenStatus: string;
  githubTokenLastVerified?: string | null;
};

export type DirectoryValidation = {
  writable: boolean;
  message: string;
  path?: string;
};

export type UpdateItemNoteResult = {
  entityKey: string;
  note: string;
};

export type RepositoryReadme = {
  sourcePath?: string | null;
  readme: string;
};

export type GithubPreview = {
  title: string;
  url: string;
  defaultBranch: string;
  resolvedRef: string;
  sha: string;
  readme: string | null;
  readmeSource?: string | null;
  readmeError?: string | null;
};

export type SystemBrowser = {
  id: string;
  name: string;
};

export type SavedSettings = Pick<
  AppSettings,
  "backupRoot" | "skillLibraryRoot" | "defaultSyncTargets" | "syncBackupKeep"
  | "autoCheckInterval" | "autoCheckEnabled" | "autoBackupEnabled"
>;
export type UpdateSettingsRequest = SavedSettings & { skillsRoot?: string };

export const isDesktopRuntime = () => typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);

async function command<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isDesktopRuntime()) {
    throw new Error("Tauri backend is not available in browser preview.");
  }
  const response = await invoke<ApiResponse<T>>(name, args);
  if (!response.ok) {
    const error = new Error(response.error?.message || "Command failed");
    Object.assign(error, { code: response.error?.code, details: response.error?.details });
    throw error;
  }
  return response.data as T;
}

export const api = {
  deepSeekSettings: (request: DeepSeekRequest) => command<DeepSeekPreferences>("deepseek_settings", { request }),
  deepSeekNotes: (items: NoteIdentity[], mode: NoteMode) => command<{ notes: string[] }>("deepseek_notes", { request: { items, mode } }),
  applyNoteChanges: (changes: NoteChange[], mode: NoteMode) => command<NoteResult>("apply_note_changes", { request: { changes, mode } }),
  workspaceSession: (request: WorkspaceAgentRequest) =>
    command<WorkspaceAgentResult>("agent_session", request),
  onCredentialBlur: (handler: () => void) =>
    listen("tauri://blur", handler, { target: { kind: "Window", label: "main" } }),
  credentialRequest: <R extends CredentialRequest>(request: R) =>
    command<CredentialResults[R["action"]]>("credential_request", { request }),
  listRepositories: () => command<UiRepository[]>("list_repositories"),
  listSkills: () => command<UiSkill[]>("list_skills"),
  listSkillFolders: () => command<SkillFolder[]>("list_skill_folders"),
  saveSkillFolder: (request: FolderChange) => command<SkillFolder[]>("save_skill_folder", { request }),
  exportSkillFolder: (request: FolderExport) => command<ExportResult>("export_skill_folder", { request }),
  skillOperationStatus: (opId: string, cancel: boolean) =>
    command<ExportResult>("skill_operation_status", { request: { opId, cancel } }),
  listSkillLinks: (skillIds: string[]) => command<SkillLink[]>("list_skill_links", { request: { skillIds } }),
  setSkillLink: (request: SetSkillLink) => command<SkillLink>("set_skill_link", { request }),
  previewSkillConversion: () => command<ConversionPreview>("preview_skill_conversion"),
  applySkillConversion: (request: ConversionRequest) => command<ConversionResult>("apply_skill_conversion", { request }),
  listPlugins: () => command<UiPlugin[]>("list_plugins"),
  updateItemNote: (request: {
    target: string; expectedNote: string;
    id?: string;
    accountId?: string;
    fullName?: string;
    note: string;
  }) => command<UpdateItemNoteResult>("update_item_note", { request }),
  getSkillDetail: (skillId: string) =>
    command<SkillDetail>("get_skill_detail", { request: { skillId } }),
  getPluginDetail: (pluginId: string) => command<PluginDetail>("get_plugin_detail", { request: { pluginId } }),
  getRepositoryReadme: (repoId: string) =>
    command<RepositoryReadme>("get_repository_readme", { request: { repoId } }),
  getGithubPreview: (url: string) => command<GithubPreview>("get_github_preview", { request: { url } }),
  listTasks: () => command<UiTask[]>("list_tasks"),
  getAppMetadata: () => command<AppMetadata>("get_app_metadata"),
  checkAppUpdate: () => command<AppUpdateCheck>("check_app_update"),
  getSettings: () => command<AppSettings>("get_settings"),
  pickDirectory: (defaultPath?: string) => command<string | null>("pick_directory", { defaultPath }),
  validateDirectory: (kind: string, path: string) =>
    command<DirectoryValidation>("validate_directory", { request: { kind, path } }),
  updateSettings: (request: UpdateSettingsRequest, expected: SavedSettings) =>
    command<AppSettings>("update_settings", { request, expected }),
  addRepository: (request: { url: string; refName: string; note?: string }) =>
    command<UiRepository[]>("add_repository", { request }),
  addLocalRepository: (path: string) =>
    command<UiRepository[]>("add_local_repository", { request: { path } }),
  checkRepositories: (repoIds?: string[]) =>
    command<UiRepository[]>("check_repositories", { request: { repoIds } }),
  scanRepositoryContents: (repoId: string) =>
    command<UiRepository[]>("scan_repository_contents", { request: { repoId } }),
  switchRepositoryBranch: (repoId: string, expectedRef: string, targetRef: string) =>
    command<UiRepository[]>("switch_repository_branch", { request: { repoId, expectedRef, targetRef } }),
  updateRepositoryBackupEnabled: (repoId: string, backupEnabled: boolean) =>
    command<UiRepository>("update_repository_backup_enabled", { request: { repoId, backupEnabled } }),
  backupRepositories: (mode: string, repoIds?: string[]) =>
    command<UiTask[]>("backup_repositories", { request: { mode, repoIds } }),
  scanLocalSkills: (root?: string) =>
    command<UiSkill[]>("scan_local_skills", { request: { root } }),
  installSkill: (skillId: string) =>
    command<SkillActionOutcome>("install_skill", { request: { skillId } }),
  updateSkill: (skillId: string) =>
    command<SkillActionOutcome>("update_skill", { request: { skillId } }),
  getSkillUpdateConflict: (skillId: string) =>
    command<SkillUpdateConflict>("get_skill_update_conflict", { request: { skillId } }),
  verifySkillUpdateConflict: (conflictId: string) =>
    command<SkillUpdateConflict>("verify_skill_update_conflict", { request: { conflictId } }),
  confirmSkillUpdateConflict: (conflictId: string) =>
    command<SkillActionOutcome>("confirm_skill_update_conflict", { request: { conflictId } }),
  openSkillFolder: (skillId: string) =>
    command<void>("open_skill_folder", { request: { skillId } }),
  deleteSkill: (skillId: string) =>
    command<UiSkill[]>("delete_skill", { request: { skillId, mode: "backup_then_remove" } }),
  restoreSkill: (skillId: string) =>
    command<UiSkill[]>("restore_skill", { request: { skillId } }),
  syncInstalledSkills: (expected: SavedSettings) => command<UiSkill[]>("sync_installed_skills", { expected }),
  updateSkillSyncTargets: (skillId: string, mode: string, targets: string[]) =>
    command<UiSkill[]>("update_skill_sync_targets", { request: { skillId, mode, targets } }),
  retryTask: (taskId: string) => command<UiTask[]>("retry_task", { request: { taskId } }),
  cancelTask: (taskId: string) => command<UiTask[]>("cancel_task", { request: { taskId } }),
  copyTaskSummary: (taskId: string) => command<string>("copy_task_summary", { request: { taskId } }),
  removeRepository: (id: string) => command<UiRepository[]>("remove_repository", { id }),
  listGithubAccounts: () => command<GitHubAccount[]>("list_github_accounts"),
  saveGithubAccountToken: (token: string) =>
    command<GitHubAccount[]>("save_github_account_token", { request: { token } }),
  deleteGithubAccount: (accountId: string) =>
    command<GitHubAccount[]>("delete_github_account", { request: { accountId } }),
  validateGithubAccount: (accountId: string) =>
    command<GitHubAccount[]>("validate_github_account", { request: { accountId } }),
  refreshGithubRepositories: (accountId?: string) =>
    command<GitHubRepository[]>("refresh_github_repositories", { request: { accountId } }),
  listGithubRepositoryCatalog: (accountId?: string) =>
    command<GitHubRepository[]>("list_github_repository_catalog", { request: { accountId } }),
  setGithubStar: (accountId: string, owner: string, repo: string, starred: boolean) =>
    command<GitHubRepository[]>("set_github_star", { request: { accountId, owner, repo, starred } }),
  addRepositoryFromGithub: (accountId: string, owner: string, repo: string, refName?: string) =>
    command<UiRepository[]>("add_repository_from_github", { request: { accountId, owner, repo, refName } }),
  setGithubToken: (token: string) => command<unknown>("set_github_token", { request: { token } }),
  clearGithubToken: () => command<unknown>("clear_github_token"),
  validateGithubToken: () => command<unknown>("validate_github_token"),
  listBackupHistory: () => command<unknown[]>("list_backup_history"),
  listPrompts: (request: PromptListRequest) =>
    command<PromptPage>("list_prompts", { request }),
  getPromptDetail: (id: string) =>
    command<PromptDetail>("get_prompt_detail", { request: { id } }),
  createPrompt: (request: CreatePromptRequest) =>
    command<PromptDetail>("create_prompt", { request }),
  updatePrompt: (request: UpdatePromptRequest) =>
    command<PromptDetail>("update_prompt", { request }),
  deletePrompt: (id: string, expectedRevision: number) =>
    command<void>("delete_prompt", { request: { id, expectedRevision } }),
  setPromptPinned: (id: string, pinned: boolean, expectedRevision: number) =>
    command<PromptSummary>("set_prompt_pinned", {
      request: { id, pinned, expectedRevision },
    }),
  reorderPrompt: (request: ReorderPromptRequest) =>
    command<ReorderPromptResult>("reorder_prompt", { request }),
  listPromptTags: () => command<PromptTag[]>("list_prompt_tags"),
  createPromptTag: (name: string) =>
    command<PromptTag>("create_prompt_tag", { request: { name } }),
  renamePromptTag: (tagId: string, name: string) =>
    command<PromptTag>("rename_prompt_tag", { request: { tagId, name } }),
  mergePromptTags: (sourceTagId: string, targetTagId: string) =>
    command<PromptTag>("merge_prompt_tags", { request: { sourceTagId, targetTagId } }),
  deletePromptTag: (tagId: string) =>
    command<void>("delete_prompt_tag", { request: { tagId } }),
  exportPromptMarkdown: (id: string) =>
    command<PromptExportSummary>("export_prompt_markdown", { request: { id } }),
  exportPromptsZip: (selection: PromptSelection) =>
    command<PromptExportSummary>("export_prompts_zip", { request: { selection } }),
  previewPromptsZipImport: () =>
    command<PromptZipImportPreview>("preview_prompts_zip_import"),
  importPromptsZip: (request: PromptZipImportRequest) =>
    command<PromptZipImportResult>("import_prompts_zip", { request }),
  previewPromptMigrationPackage: () =>
    command<PromptMigrationPreview>("preview_prompt_migration_package"),
  exportMigrationPackage: (includePrompts = false) =>
    command<MigrationPackageSummary>("export_migration_package", {
      request: { includePrompts },
    }),
  importMigrationPackage: (
    path: string,
    conflictStrategy: PromptMigrationConflictStrategy,
    expectedPackageSha256: string,
    expectedPackageSizeBytes: number,
  ) => command<MigrationPackageSummary>("import_migration_package", {
    request: {
      path,
      conflictStrategy,
      expectedPackageSha256,
      expectedPackageSizeBytes,
    },
  }),
  openBackupFolder: (repositoryId?: string) =>
    command<string>("open_backup_folder", { request: { repositoryId } }),
  openUrl: (url: string, mode = "embedded", browserId?: string) =>
    command<string>("open_url", { request: { url, mode, browserId } }),
  openExternalUrl: (url: string) =>
    command<string>("open_external_url", { request: { url } }),
  listSystemBrowsers: () => command<SystemBrowser[]>("list_system_browsers"),
};
