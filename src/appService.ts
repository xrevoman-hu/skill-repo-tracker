import type { SkillDistribution } from "./skillDistribution";
import { DemoSkillDistribution } from "./demoSkillDistribution";
import { api } from "./api";
import type {
  AppMetadata,
  AppSettings,
  AppUpdateCheck,
  GitHubAccount,
  GitHubRepository,
  SavedSettings,
  SyncTarget,
  UiPlugin,
  UiRepository,
  UiSkill,
  UiTask,
  UpdateSettingsRequest,
} from "./api";
import { isRepositoryBackupEligible, repositoryBackupCandidates } from "./repositoryBackup";
import { DemoPromptTransport } from "./demoPromptTransport";
import { DemoCredentialTransport } from "./demoCredentialTransport";
import type { CredentialTransport } from "./credentialTypes";
import type { DeepSeekService } from "./deepseek";
import type { WorkspaceSession } from "./workspaceAgent";
import {
  demoCheckLog,
  initialGithubAccounts,
  initialGithubRepositories,
  initialPlugins,
  initialRepos,
  initialSkills,
  initialTasks,
} from "./demoFixtures";

export type WorkspaceSnapshot = {
  repositories: UiRepository[];
  skills: UiSkill[];
  plugins: UiPlugin[];
  tasks: UiTask[];
};

export type BackupRequest = WorkspaceSnapshot & {
  mode: string;
  repositoryIds: string[];
  backupRoot: string;
};

export type BackupResult = Pick<WorkspaceSnapshot, "repositories" | "tasks">;

export type AppBootstrapSnapshot = {
  workspace: WorkspaceSnapshot;
  settings: AppSettings | null;
  githubAccounts: GitHubAccount[];
  githubRepositories: GitHubRepository[];
  appMetadata: AppMetadata | null;
};

export type AddRepositoryRequest = {
  url: string;
  refName: string;
  note: string;
};

export type RepositoryMutationResult = {
  workspace: WorkspaceSnapshot;
  repositoryId: string;
};

export type GithubCatalogSnapshot = {
  accounts: GitHubAccount[];
  repositories: GitHubRepository[];
};

export type PromptTransport = Pick<
  typeof api,
  | "listPrompts"
  | "getPromptDetail"
  | "createPrompt"
  | "updatePrompt"
  | "deletePrompt"
  | "setPromptPinned"
  | "reorderPrompt"
  | "listPromptTags"
  | "createPromptTag"
  | "renamePromptTag"
  | "mergePromptTags"
  | "deletePromptTag"
  | "exportPromptMarkdown"
  | "exportPromptsZip"
  | "previewPromptsZipImport"
  | "importPromptsZip"
>;

export interface AppService {
  readonly runtime: "tauri" | "demo";
  readonly skillDistribution?: SkillDistribution;
  readonly workspaceSession?: WorkspaceSession;
  readonly deepSeek?: DeepSeekService;
  readonly promptTransport: PromptTransport;
  readonly credentialTransport: CredentialTransport;
  bootstrap(): Promise<AppBootstrapSnapshot>;
  refreshWorkspace(current: WorkspaceSnapshot): Promise<WorkspaceSnapshot>;
  checkRepositories(current: WorkspaceSnapshot): Promise<WorkspaceSnapshot>;
  scanRepositoryContents(repoId: string, current: WorkspaceSnapshot): Promise<WorkspaceSnapshot>;
  switchRepositoryBranch(repoId: string, expectedRef: string, targetRef: string, current: WorkspaceSnapshot): Promise<WorkspaceSnapshot>;
  backupRepositories(request: BackupRequest): Promise<BackupResult>;
  updateRepositoryBackupEnabled(repoId: string, backupEnabled: boolean, current: WorkspaceSnapshot): Promise<UiRepository>;
  retryTask(taskId: string, current: WorkspaceSnapshot): Promise<WorkspaceSnapshot>;
  addRepository(
    request: AddRepositoryRequest,
    current: WorkspaceSnapshot,
  ): Promise<RepositoryMutationResult>;
  readSettings?(): Promise<AppSettings>;
  updateSettings(settings: UpdateSettingsRequest, expected: SavedSettings): Promise<AppSettings>;
  refreshGithubCatalog(
    accountId: string | undefined,
    current: GithubCatalogSnapshot,
  ): Promise<GithubCatalogSnapshot>;
  chooseLocalRepository(): Promise<string | null>;
  openBackupFolder(repositoryId?: string): Promise<void>;
  checkForUpdates(currentVersion: string): Promise<AppUpdateCheck>;
}

type TauriTransport = Pick<
  typeof api,
  | "checkRepositories"
  | "scanRepositoryContents"
  | "switchRepositoryBranch"
  | "backupRepositories"
  | "updateRepositoryBackupEnabled"
  | "retryTask"
  | "addRepository"
  | "updateSettings"
  | "refreshGithubRepositories"
  | "pickDirectory"
  | "listRepositories"
  | "listSkills"
  | "listPlugins"
  | "listTasks"
  | "getSettings"
  | "listGithubAccounts"
  | "listGithubRepositoryCatalog"
  | "getAppMetadata"
  | "checkAppUpdate"
  | "openBackupFolder"
> & Partial<Pick<typeof api, "workspaceSession"> & DeepSeekService>;

export class TauriAppService implements AppService {
  readonly runtime = "tauri" as const;
  readonly skillDistribution: SkillDistribution = api;
  readonly workspaceSession?: WorkspaceSession;
  readonly deepSeek?: DeepSeekService;
  readonly promptTransport: PromptTransport = api;
  readonly credentialTransport: CredentialTransport = { request: api.credentialRequest, onBlur: api.onCredentialBlur };

  constructor(private readonly transport: TauriTransport = api) {
    this.workspaceSession = transport.workspaceSession;
    const { deepSeekSettings, deepSeekNotes, applyNoteChanges } = transport;
    if (deepSeekSettings && deepSeekNotes && applyNoteChanges) {
      this.deepSeek = { deepSeekSettings, deepSeekNotes, applyNoteChanges };
    }
  }

  async bootstrap(): Promise<AppBootstrapSnapshot> {
    const [workspace, settings, githubAccounts, githubRepositories, appMetadata] = await Promise.all([
      this.refreshWorkspace(),
      this.transport.getSettings(),
      this.transport.listGithubAccounts(),
      this.transport.listGithubRepositoryCatalog(),
      this.transport.getAppMetadata(),
    ]);
    return { workspace, settings, githubAccounts, githubRepositories, appMetadata };
  }

  refreshWorkspace(_current?: WorkspaceSnapshot) {
    return this.withRepositoryResults(this.transport.listRepositories());
  }

  async checkRepositories(_current: WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
    return this.withRepositoryResults(await this.transport.checkRepositories());
  }

  async scanRepositoryContents(repoId: string, _current: WorkspaceSnapshot) {
    return this.withRepositoryResults(await this.transport.scanRepositoryContents(repoId));
  }

  async switchRepositoryBranch(repoId: string, expectedRef: string, targetRef: string, _current: WorkspaceSnapshot) {
    return this.withRepositoryResults(await this.transport.switchRepositoryBranch(repoId, expectedRef, targetRef));
  }

  private async withRepositoryResults(rows: UiRepository[] | Promise<UiRepository[]>): Promise<WorkspaceSnapshot> {
    const [repositories, skills, plugins, tasks] = await Promise.all([
      rows,
      this.transport.listSkills(),
      this.transport.listPlugins(),
      this.transport.listTasks(),
    ]);
    return { repositories, skills, plugins, tasks };
  }

  async backupRepositories(request: BackupRequest): Promise<BackupResult> {
    const tasks = request.mode === "selected"
      ? await this.transport.backupRepositories(request.mode, request.repositoryIds)
      : await this.transport.backupRepositories(request.mode);
    const repositories = await this.transport.listRepositories();
    return { repositories, tasks };
  }

  async updateRepositoryBackupEnabled(repoId: string, backupEnabled: boolean, _current: WorkspaceSnapshot) {
    return this.transport.updateRepositoryBackupEnabled(repoId, backupEnabled);
  }

  async retryTask(taskId: string, _current: WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
    await this.transport.retryTask(taskId);
    return this.refreshWorkspace();
  }

  async addRepository(
    request: AddRepositoryRequest,
    current: WorkspaceSnapshot,
  ): Promise<RepositoryMutationResult> {
    const workspace = await this.withRepositoryResults(await this.transport.addRepository(request));
    const { repositories } = workspace;
    const previousIds = new Set(current.repositories.map((repository) => repository.id));
    const requestedName = normalizeRepositoryName(request.url).toLocaleLowerCase("en-US");
    const requestedMatches = repositories.filter((repository) => (
      normalizeRepositoryName(repository.name).toLocaleLowerCase("en-US") === requestedName
      && repository.checkStatus !== "archived" && repository.ref === (request.refName || repository.branch)
    ));
    const newRepositories = repositories.filter((repository) => !previousIds.has(repository.id));
    const repositoryId = requestedMatches.length === 1
      ? requestedMatches[0].id
      : newRepositories.length === 1
        ? newRepositories[0].id
        : "";
    return { workspace, repositoryId };
  }

  readSettings() {
    return this.transport.getSettings();
  }

  async updateSettings(settings: UpdateSettingsRequest, expected: SavedSettings): Promise<AppSettings> {
    const {
      backupRoot,
      skillLibraryRoot,
      skillsRoot,
      defaultSyncTargets,
      syncBackupKeep,
      autoCheckInterval,
      autoCheckEnabled,
      autoBackupEnabled,
    } = settings;
    return this.transport.updateSettings({
      backupRoot,
      skillLibraryRoot,
      skillsRoot,
      defaultSyncTargets,
      syncBackupKeep,
      autoCheckInterval,
      autoCheckEnabled,
      autoBackupEnabled,
    }, expected);
  }

  async refreshGithubCatalog(
    accountId: string | undefined,
    current: GithubCatalogSnapshot,
  ): Promise<GithubCatalogSnapshot> {
    const refreshed = await this.transport.refreshGithubRepositories(accountId);
    const repositories = accountId
      ? [...current.repositories.filter((repository) => repository.accountId !== accountId), ...refreshed]
      : refreshed;
    return { accounts: await this.transport.listGithubAccounts(), repositories };
  }

  chooseLocalRepository() {
    return this.transport.pickDirectory();
  }

  async openBackupFolder(repositoryId?: string) {
    await this.transport.openBackupFolder(repositoryId);
  }

  async checkForUpdates(_currentVersion: string) {
    return this.transport.checkAppUpdate();
  }
}

export type DemoMode = "default" | "empty-plugins" | "retry-race" | "github-rate-limit";

type DemoAppServiceOptions = {
  mode?: DemoMode;
  now?: () => Date;
};

export class DemoAppService implements AppService {
  readonly runtime = "demo" as const;
  readonly skillDistribution = new DemoSkillDistribution(initialSkills);
  readonly promptTransport: PromptTransport;
  readonly credentialTransport: CredentialTransport = new DemoCredentialTransport();
  private readonly mode: DemoMode;
  private readonly now: () => Date;
  private settings: AppSettings = demoSettings();
  private githubRefreshAttempts = 0;
  private readonly backupPreferences = new Map<string, boolean>();
  private persistedWorkspace: WorkspaceSnapshot | null = null;
  private pendingLateRetry: (() => void) | null = null;

  constructor(options: DemoAppServiceOptions = {}) {
    this.mode = options.mode ?? "default";
    this.now = options.now ?? createDeterministicDemoClock();
    this.promptTransport = new DemoPromptTransport(this.now);
  }

  async bootstrap(): Promise<AppBootstrapSnapshot> {
    return clone({
      workspace: this.persistedWorkspace ? await this.refreshWorkspace(this.persistedWorkspace) : {
        repositories: this.applyBackupPreferences(initialRepos),
        skills: initialSkills,
        plugins: this.mode === "empty-plugins" ? [] : initialPlugins,
        tasks: this.mode === "retry-race" ? [demoRetryableTask(), ...initialTasks] : initialTasks,
      },
      settings: this.settings,
      githubAccounts: initialGithubAccounts,
      githubRepositories: initialGithubRepositories,
      appMetadata: null,
    });
  }

  async refreshWorkspace(current: WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
    const persisted = this.persistedWorkspace ?? current;
    return clone({ ...persisted, repositories: this.applyBackupPreferences(persisted.repositories) });
  }

  private rememberWorkspace(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
    this.persistedWorkspace = clone({ ...snapshot, tasks: snapshot.tasks.filter((task) => !task.optimistic) });
    return clone(this.persistedWorkspace);
  }

  async checkRepositories(current: WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
    const checkedAt = this.now().toISOString();
    let repositories = this.applyBackupPreferences(current.repositories).map((repo) =>
      repo.sourceType !== "github" || repo.checkStatus === "archived" ? repo : {
        ...repo,
        lastChecked: checkedAt,
        checkStatus: repo.checkStatus === "failed" ? "failed" : "success",
      });
    const changes: string[] = [];
    // Only this fixture models a confirmed loss of a previously followed default.
    const old = repositories.find(repo => repo.id === "hello" && repo.ref === "master" && repo.checkStatus === "success");
    if (old) {
      const switched = this.trackBranch(repositories, old, "main");
      if (switched) {
        repositories = switched;
        changes.push(`${old.name} · ${old.ref} → main`);
      } else {
        old.checkStatus = "failed";
        old.checkError = "已跟踪 main。";
      }
    }
    const checked = repositories.filter(repo => repo.sourceType === "github" && repo.checkStatus !== "archived");
    const failed = checked.filter(repo => repo.checkStatus === "failed");
    const succeeded = checked.length - failed.length;
    const task = demoTask(this.now(), {
      kind: "Check remote state",
      target: "All repositories",
      progress: `${checked.length} / ${checked.length}`,
      status: failed.length ? (succeeded ? "partial-success" : "failed") : "success",
      summary: `${succeeded} success, ${failed.length} failed`,
      log: [...demoCheckLog, ...changes,
        ...failed.map(repo => `${repo.name}@${repo.ref} · ${repo.checkError || "check failed"}`)],
    });
    return this.rememberWorkspace({ ...current, repositories, tasks: [task, ...current.tasks] });
  }

  async scanRepositoryContents(repoId: string, current: WorkspaceSnapshot) {
    const source = current.repositories.find(repo => repo.id === repoId);
    if (!source || source.sourceType !== "github" || source.checkStatus === "archived") {
      throw new Error("Repository is not active.");
    }
    if (source.checkStatus === "failed") throw new Error(source.checkError || "Source unavailable.");
    const repositories = this.applyBackupPreferences(current.repositories).map(repo => repo.id === repoId
      ? { ...repo, type: repo.skills ? "skill repo" : "generic repo", scanPending: false, lastChecked: this.now().toISOString() }
      : repo);
    const task = demoTask(this.now(), {
      kind: "Scan repository", target: `${source.name}@${source.ref}`,
      summary: "repository contents scanned", log: [source.remoteSha],
    });
    return this.rememberWorkspace({ ...current, repositories, tasks: [task, ...current.tasks] });
  }

  async switchRepositoryBranch(repoId: string, expectedRef: string, targetRef: string, current: WorkspaceSnapshot) {
    const rows = this.applyBackupPreferences(current.repositories);
    const old = rows.find(repo => repo.id === repoId);
    const repositories = old && old.sourceType === "github" && old.checkStatus === "failed"
      && old.ref === expectedRef && old.suggestedRef === targetRef && targetRef
      && this.trackBranch(rows, old, targetRef);
    if (!old || !repositories) throw new Error("Branch change is no longer available.");
    const task = demoTask(this.now(), {
      kind: "Switch repository branch", target: old.name,
      summary: `${expectedRef} → ${targetRef}`, log: [old.id, repositories[0].id],
    });
    return this.rememberWorkspace({ ...current, repositories, tasks: [task, ...current.tasks] });
  }

  private trackBranch(rows: UiRepository[], old: UiRepository, targetRef: string) {
    if (rows.some(repo => repo.name.toLowerCase() === old.name.toLowerCase() && repo.ref === targetRef)) return;
    const now = this.now().toISOString();
    const next: UiRepository = {
      id: `demo:${old.name}@${targetRef}`, name: old.name, ref: targetRef, branch: targetRef, sourceType: "github",
      url: old.url, note: old.note, type: "unknown", skills: 0, remoteSha: "9ac12ef", lastChecked: now,
      addedAt: now, checkStatus: "success", scanPending: true, backupEnabled: old.backupEnabled,
      lastBackupSha: "none", backupStatus: "never-backed-up", snapshotTime: "Never",
    };
    this.backupPreferences.set(old.id, false);
    return [next, ...rows.map(repo => repo.id === old.id
      ? { ...old, backupEnabled: false, checkStatus: "archived", suggestedRef: null, checkError: null, scanPending: false }
      : repo)];
  }

  async backupRepositories(request: BackupRequest): Promise<BackupResult> {
    const currentRepositories = this.applyBackupPreferences(request.repositories);
    const targets = repositoryBackupCandidates(currentRepositories, request.mode, request.repositoryIds);
    const successfulIds = new Set(targets.filter(isRepositoryBackupEligible).map(repo => repo.id));
    if (!successfulIds.size) return clone({ repositories: currentRepositories, tasks: request.tasks });
    const repositories = currentRepositories.map((repository) => successfulIds.has(repository.id)
      ? {
          ...repository,
          backupStatus: "backed-up-latest",
          lastBackupSha: repository.remoteSha,
          snapshotTime: this.now().toISOString(),
        }
      : repository);
    const failedCount = targets.length - successfulIds.size;
    const task = demoTask(this.now(), {
      kind: "Backup repositories",
      target: request.mode === "selected" ? "Selected repositories" : "Updated repositories",
      progress: `${successfulIds.size} / ${targets.length}`,
      status: failedCount ? "partial-success" : "success",
      summary: `${successfulIds.size} success, ${failedCount} skipped`,
      log: [
        "refresh remote state before backup",
        `create ${request.backupRoot}`,
        "download ZIP files to .partial paths",
        "compute sha256 for successful ZIP files",
        "write manifest.json",
        "update last_backup_sha for successful repositories",
      ],
    });
    const tasks = [task, ...request.tasks];
    this.rememberWorkspace({ repositories, skills: request.skills, plugins: request.plugins, tasks });
    return clone({ repositories, tasks });
  }

  private applyBackupPreferences(repositories: UiRepository[]): UiRepository[] {
    return repositories.map((repository) => ({
      ...repository,
      backupEnabled: this.backupPreferences.get(repository.id) ?? repository.backupEnabled,
    }));
  }

  async updateRepositoryBackupEnabled(repoId: string, backupEnabled: boolean, current: WorkspaceSnapshot) {
    const repository = current.repositories.find((item) => item.id === repoId);
    if (!repository || repository.sourceType !== "github" || repository.checkStatus === "archived") {
      throw new Error("Repository does not support remote backups.");
    }
    this.backupPreferences.set(repoId, backupEnabled);
    return clone({ ...repository, backupEnabled });
  }

  async retryTask(taskId: string, current: WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
    const task = current.tasks.find((candidate) => candidate.id === taskId);
    if (!task?.retryable) return clone(current);
    current = { ...current, repositories: this.applyBackupPreferences(current.repositories) };
    if (task.kind === "Backup repositories") {
      const target = current.repositories.find((repository) => repository.id === task.target || repository.name === task.target);
      if (target ? !isRepositoryBackupEligible(target) : !current.repositories.some(isRepositoryBackupEligible)) return clone(current);
    }
    const completeRetry = () => {
      const persisted = this.persistedWorkspace ?? current;
      const latest = this.applyBackupPreferences(persisted.repositories);
      const target = latest.find((repository) => repository.id === task.target || repository.name === task.target);
      if (task.kind === "Backup repositories" && (target ? !isRepositoryBackupEligible(target) : !latest.some(isRepositoryBackupEligible))) {
        return clone({ ...current, repositories: this.applyBackupPreferences(current.repositories) });
      }
      const completed = demoSuccessfulRetry(this.now(), task);
      // retry-race deliberately emits an obsolete response after a newer add;
      // it is not a committed task record and must not enter refresh results.
      if (this.mode !== "retry-race") {
        this.rememberWorkspace({ ...persisted, tasks: [completed, ...persisted.tasks.filter((item) => item.id !== taskId)] });
      }
      return clone({ ...current, tasks: [completed, ...current.tasks.filter((item) => item.id !== taskId)] });
    };
    if (this.mode === "retry-race") {
      return new Promise((resolve) => { this.pendingLateRetry = () => resolve(completeRetry()); });
    }
    return completeRetry();
  }

  addRepository(
    request: AddRepositoryRequest,
    current: WorkspaceSnapshot,
  ): Promise<RepositoryMutationResult> {
    const name = normalizeRepositoryName(request.url);
    const ref = request.refName || "main";
    if (!name || current.repositories.some((repository) => (
      repository.name === name && repository.ref === ref
    ))) {
      return Promise.reject(new Error("Repository already exists."));
    }
    const isSkillRepo = name.includes("skill") || name.includes("spec");
    const nameParts = name.split("/");
    const repositoryId = `demo:${name}@${ref}`;
    const repository: UiRepository = {
      id: repositoryId,
      name,
      type: isSkillRepo ? "skill repo" : "generic repo",
      ref,
      skills: isSkillRepo ? 1 : 0,
      remoteSha: isSkillRepo ? "9ac12ef" : "3d20a9f",
      backupEnabled: true,
      lastBackupSha: "none",
      lastChecked: this.now().toISOString(),
      backupStatus: "never-backed-up",
      checkStatus: "success",
      url: `https://github.com/${name}`,
      branch: ref,
      backupPath: `~/SkillRepoBackups/${name}`,
      snapshotTime: "Never",
      recognizedSkills: isSkillRepo
        ? [{ name: nameParts[nameParts.length - 1] || name, version: "v0.1.0" }]
        : [],
      sourceType: "github",
      note: request.note,
    };
    const task = demoTask(this.now(), {
      kind: "Scan repository",
      target: name,
      summary: isSkillRepo ? "1 Skill recognized" : "generic repo, 0 Skills",
      log: [
        `normalize ${name}`,
        "fetch remote HEAD SHA",
        isSkillRepo ? "found SKILL.md" : "no SKILL.md found; keep as generic repo",
      ],
    });
    const result = clone({
      repositoryId,
      workspace: {
        ...current,
        repositories: [repository, ...current.repositories],
        tasks: [task, ...current.tasks],
      },
    });
    this.rememberWorkspace(result.workspace);
    const releaseLateRetry = this.pendingLateRetry;
    this.pendingLateRetry = null;
    if (!releaseLateRetry) return Promise.resolve(result);
    return new Promise((resolve) => {
      resolve(result);
      Promise.resolve().then(releaseLateRetry);
    });
  }

  async updateSettings(settings: UpdateSettingsRequest, _expected?: SavedSettings): Promise<AppSettings> {
    const normalizedBackupRoot = normalizeDirectory(settings.backupRoot);
    const normalizedSkillLibraryRoot = normalizeDirectory(settings.skillLibraryRoot);
    this.settings = {
      ...this.settings,
      ...clone(settings),
      backupRoot: normalizedBackupRoot,
      skillLibraryRoot: normalizedSkillLibraryRoot,
      skillsRoot: settings.skillsRoot ? normalizeDirectory(settings.skillsRoot) : settings.skillsRoot,
    };
    return clone(this.settings);
  }

  async refreshGithubCatalog(
    _accountId: string | undefined,
    current: GithubCatalogSnapshot,
  ): Promise<GithubCatalogSnapshot> {
    this.githubRefreshAttempts += 1;
    if (this.mode === "github-rate-limit" && this.githubRefreshAttempts === 1) {
      throw {
        code: "github_secondary_rate_limited",
        message: "GitHub request was rate limited.",
        details: "status=429 reset_at=2026-09-03T12:00:00Z",
      };
    }
    return clone(current);
  }

  async chooseLocalRepository() {
    return null;
  }

  async openBackupFolder(_repositoryId?: string) {}

  async checkForUpdates(currentVersion: string): Promise<AppUpdateCheck> {
    return {
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
    };
  }
}

function demoTask(now: Date, task: Pick<UiTask, "kind" | "target" | "summary" | "log"> & Partial<Pick<UiTask, "progress" | "status">>): UiTask {
  return {
    id: `${task.kind.toLowerCase().replaceAll(" ", "-")}-${now.getTime()}`,
    progress: "1 / 1", status: "success", retryable: false, ...task,
  };
}

export const fallbackSyncTargets: SyncTarget[] = [
  { id: "antigravity", label: "Antigravity App / IDE", path: "~/.gemini/config/skills", exists: false },
  { id: "opencode", label: "OpenCode", path: "~/.config/opencode/skills", exists: false },
  { id: "openclaw", label: "OpenClaw", path: "~/.openclaw/skills", exists: false },
  { id: "hermes", label: "Hermes", path: "~/.hermes/skills", exists: false },
];

function demoSettings(): AppSettings {
  return {
    backupRoot: "~/SkillRepoBackups",
    skillLibraryRoot: "~/SkillRepoTracker/skills",
    defaultSyncTargets: [],
    availableSyncTargets: [],
    syncBackupKeep: 5,
    autoCheckInterval: 60,
    autoCheckEnabled: false,
    autoBackupEnabled: false,
    githubTokenConfigured: false,
    githubTokenStatus: "not_configured",
    githubTokenLastVerified: null,
  };
}

function demoRetryableTask(): UiTask {
  return {
    id: "demo-retry-failed",
    kind: "Backup repositories",
    target: "example-org/content-skill-kit",
    progress: "0 / 1",
    status: "failed",
    summary: "network failed before manifest write",
    retryable: true,
    log: ["network failed", "temporary directory removed", "last_backup_sha unchanged"],
  };
}

function demoSuccessfulRetry(now: Date, task: UiTask): UiTask {
  return demoTask(now, {
    kind: task.kind,
    target: task.target,
    summary: "retry completed",
    log: [...task.log, "retry completed without publishing stale state"],
  });
}

function normalizeRepositoryName(value: string) {
  return value
    .trim()
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, "")
    .replace(/^github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
}

function normalizeDirectory(value: string) {
  const trimmed = value.trim();
  return trimmed.length > 1 ? trimmed.replace(/\/+$/g, "") : trimmed;
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => clone(entry)) as T;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    const clonedEntries = entries.map(([key, entry]) => [key, clone(entry)]);
    return Object.fromEntries(clonedEntries) as T;
  }
  return value;
}

function createDeterministicDemoClock(): () => Date {
  const epoch = Date.parse("2026-06-30T10:00:00.000Z");
  let tick = 0;
  return () => new Date(epoch + tick++);
}
