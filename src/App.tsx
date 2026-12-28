import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type {
  ComponentProps,
  Dispatch,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  SetStateAction,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isDesktopRuntime, localizedApiErrorMessage } from "./api";
import type {
  AppMetadata,
  AppUpdateCheck,
  DirectoryValidation,
  GithubPreview,
  GitHubAccount,
  GitHubRepository,
  MigrationPackageSummary,
  PluginDetail,
  PluginSkillSummary,
  RepositoryReadme,
  SkillDetail,
  SkillPluginReference,
  SkillUpdateConflict,
  SystemBrowser,
  UiPlugin,
  UiRepository,
  UiSkill,
  UiTask,
} from "./api";
import { DemoAppService, TauriAppService } from "./appService";
import { useSavedSettings } from "./useSavedSettings";
import { getCopy } from "./appCopy";
import { SkillProjects } from "./SkillProjects";
import { SkillConversion, SkillLinkControls, useSkillLinks } from "./SkillLinks";
import type { LinkController } from "./SkillLinks";
import { copyTarget } from "./skillDistribution";
import type { AppService } from "./appService";
import { Button, EmptyState, Modal, Tag, statusLabel } from "./UiPrimitives";
export { Button } from "./UiPrimitives";
import { openGithub } from "./externalNavigation";
import { GitHubWorkbench } from "./GitHubWorkbench";
import { shouldIgnoreInspectorDismiss } from "./inspectorDismiss";
import { PluginInspector, PluginsView } from "./PluginsView";
import { PromptsView } from "./PromptsView";
import { AppSidebar, navItems } from "./AppSidebar";
import { CredentialsView } from "./CredentialsView";
import { CredentialSettings } from "./CredentialSettings";
import { WorkspaceAgentSettings } from "./WorkspaceAgentSettings";
import { DeepSeekNotes, DeepSeekTrigger } from "./DeepSeekNotes";
import type { NoteCandidate } from "./DeepSeekNotes";
import { DeepSeekSettings } from "./DeepSeekSettings";
import { AppearanceSettings, MigrationSettings, ScheduleSettings, SettingsSection, SettingRow } from "./PreferenceSections";
import { RepositoryBackupModal, RepositorySelectionActions } from "./RepositoryBackupControls";
import { isRepositoryBackupEligible, needsRepositoryBackup, repositoryBackupTargets } from "./repositoryBackup";
import { RepositorySelectAll } from "./RepositorySelectAll";
import type { PromptExportKind, PromptLeaveContext } from "./PromptsView";
import { createPromptLibraryApi } from "./promptLibraryAdapter";
import {
  REPOSITORY_PAGE_SIZES,
  buildRepositoryPage,
  isRepositorySelectable,
  repositorySelectionState,
  repositoryPaginationReducer,
  toggleRepositorySelection,
} from "./repositoryPagination";
import { refreshStaleSkillConflict } from "./skillConflictRefresh";
import { latestRepositoryCheck } from "./repositoryFreshness";
import {
  createForegroundSchedule,
  createTaskCoordinator,
  settleCoordinatedTask,
} from "./taskCoordinator";
import type { CoordinatedTaskResult } from "./taskCoordinator";
import { createWorkspaceController } from "./workspaceController";
import { TasksView } from "./TasksView";
import { canRetryTask, failedTaskDiagnostic, formatTaskDiagnostic, taskText, visibleTaskDiagnostics } from "./taskDiagnostics";
export { TasksView } from "./TasksView";
type RepositorySort = {
  key: "name" | "addedAt";
  direction: "asc" | "desc";
};

type Language = "zh" | "en";
type Theme = "light" | "dark";
type Density = "comfortable" | "compact";
type MigrationConflictStrategy = "keep-local" | "overwrite" | "duplicate";
type Translate = (key: string) => string;

type RepositoryModal = {
  type: "backup";
  mode?: string;
  repoIds?: string[];
};

type RepositoriesViewProps = {
  draftNotes?: () => void;
  draftBlocked?: boolean;
  repos: UiRepository[];
  selectedRepo?: UiRepository | null;
  selectedRows: string[];
  selectionState: ReturnType<typeof repositorySelectionState>;
  selectAllFiltered: (checked: boolean) => void;
  toggleRow: (repoId: string) => void;
  setSelectedRepoId: (repoId: string) => void;
  setInspectorRepoId: (repoId: string) => void;
  repoFilter: string;
  setRepoFilter: (filter: string) => void;
  repoSort: RepositorySort;
  setRepoSort: (
    next: RepositorySort | ((current: RepositorySort) => RepositorySort),
  ) => void;
  setModal: (modal: RepositoryModal) => void;
  openAddRepoModal: () => void;
  hasRepositories: boolean;
  page?: number;
  pageSize?: number;
  totalItems?: number;
  allItemsTotal?: number;
  totalPages?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  language: string;
  t: (key: string) => string;
};

type SyncTarget = import("./api").SyncTarget;

type SkillSort = {
  key: "name" | "createdAt";
  direction: "asc" | "desc";
};

type SkillModal = {
  type: "delete-skill";
  skillId?: string;
};

type AppModal =
  | { type: "ai-notes"; candidates: NoteCandidate[]; mode: "single" | "batch" }
  | RepositoryModal
  | SkillModal
  | { type: "add" }
  | { type: "github-account-token" }
  | { type: "skill-conflict"; skillId: string }
  | { type: "settings" }
  | { type: "browser-choice"; url: string; browsers: SystemBrowser[] }
  | { type: "github-preview"; url: string };

type DirectoryStatus = Record<string, DirectoryValidation>;

type NewRepositoryDraft = {
  url: string;
  ref: string;
  note: string;
};

type PreferencesProps = {
  deepSeek: ComponentProps<typeof DeepSeekSettings>["service"];
  workspace: ComponentProps<typeof WorkspaceAgentSettings>["access"];
  vault: ComponentProps<typeof CredentialSettings>;
  language: Language;
  setLanguage: Dispatch<SetStateAction<Language>>;
  theme: Theme;
  setTheme: Dispatch<SetStateAction<Theme>>;
  density: Density;
  setDensity: Dispatch<SetStateAction<Density>>;
  backupRoot: string;
  setBackupRoot: Dispatch<SetStateAction<string>>;
  skillsRoot: string;
  setSkillsRoot: Dispatch<SetStateAction<string>>;
  defaultSyncTargets: string[];
  setDefaultSyncTargets: Dispatch<SetStateAction<string[]>>;
  availableSyncTargets: SyncTarget[];
  syncBackupKeep: number;
  setSyncBackupKeep: Dispatch<SetStateAction<number>>;
  autoCheckInterval: number;
  setAutoCheckInterval: Dispatch<SetStateAction<number>>;
  autoCheckEnabled: boolean;
  setAutoCheckEnabled: Dispatch<SetStateAction<boolean>>;
  autoBackupEnabled: boolean;
  setAutoBackupEnabled: Dispatch<SetStateAction<boolean>>;
  githubTokenConfigured: boolean;
  githubTokenStatus: string;
  githubTokenLastVerified: string | null;
  nextAutoCheckAt: Date | null;
  nextAutoBackupAt: Date | null;
  directoryStatus: DirectoryStatus;
  migrationStatus: string;
  migrationIncludePrompts: boolean;
  setMigrationIncludePrompts: Dispatch<SetStateAction<boolean>>;
  migrationConflictStrategy: MigrationConflictStrategy;
  setMigrationConflictStrategy: Dispatch<SetStateAction<MigrationConflictStrategy>>;
  appMetadata: AppMetadata;
  checkForUpdates: () => Promise<AppUpdateCheck>;
  chooseDirectory: (kind: "backupRoot" | "skillsRoot") => void | Promise<void>;
  validateDirectory: (kind: string, path: string) => void | Promise<void>;
  syncInstalledSkills: () => void | Promise<void>;
  persistSettings: () => void | Promise<void>;
  showToast: (message: string) => void;
  exportMigrationPackage: () => void | Promise<void>;
  importMigrationPackage: () => void | Promise<void>;
  openGitHubWorkbench: () => void;
  desktopRuntime: boolean;
  compact?: boolean;
  isPending: (key: string) => boolean;
  t: Translate;
};

type NoteTarget = "repository" | "githubRepository" | "skill" | "plugin";
type NoteItem = UiRepository | GitHubRepository | UiSkill | UiPlugin;

type SkillsViewProps = {
  links?: LinkController;
  hidden?: boolean;
  draftNotes?: () => void;
  draftBlocked?: boolean;
  skills: UiSkill[];
  skillFilter: string;
  setSkillFilter: (filter: string) => void;
  skillSort: SkillSort;
  setSkillSort: (next: SkillSort | ((current: SkillSort) => SkillSort)) => void;
  skillRepoQuery: string;
  setSkillRepoQuery: (query: string) => void;
  handleSkillAction: (skill: UiSkill) => void | Promise<void>;
  openSkillConflict: (skill: UiSkill) => void | Promise<void>;
  openSkillDetail: (skill: UiSkill) => void | Promise<void>;
  setActiveTab: (tab: string) => void;
  setSelectedRepoId: (repoId: string) => void;
  setInspectorRepoId: (repoId: string) => void;
  setModal: (modal: SkillModal) => void;
  restoreSkill: (skillId: string) => void | Promise<void>;
  repositories: UiRepository[];
  availableSyncTargets: SyncTarget[];
  hasSkills: boolean;
  hasInspector: boolean;
  selectedSkillId: string;
  isPending: (key: string) => boolean;
  language: string;
  t: (key: string) => string;
};

type SkillInspectorProps = {
  links?: LinkController;
  singleAction?: ReactNode;
  onNoteDirty: (dirty: boolean) => void;
  skill: UiSkill;
  detail: SkillDetail | null;
  loading: boolean;
  error: string;
  onClose: () => void;
  setActiveTab: (tab: string) => void;
  setSelectedRepoId: (repoId: string) => void;
  setInspectorRepoId: (repoId: string) => void;
  repositories: UiRepository[];
  availableSyncTargets: SyncTarget[];
  defaultSyncTargets: string[];
  updateSkillSyncTargets: (
    skillId: string,
    mode: "inherit" | "custom",
    targets: string[],
  ) => void | Promise<void>;
  openSkillConflict: (skill: UiSkill) => void | Promise<void>;
  recheckSkillConflict: (skill: UiSkill) => void | Promise<void>;
  openSkillFolder: (skillId: string) => void | Promise<void>;
  isPending: (key: string) => boolean;
  openPluginDetail: (plugin: SkillPluginReference) => void;
  onSaveNote: (skill: UiSkill, note: string) => void | Promise<void>;
  language: string;
  t: (key: string) => string;
};


type RunningTaskProps = {
  tasks: UiTask[];
  setActiveTab: (tab: string) => void;
  language: string;
  t: (key: string) => string;
};

type OptimisticTaskInput = Pick<UiTask, "kind" | "target"> &
  Partial<Pick<UiTask, "progress" | "summary" | "log">>;

type DemoTaskInput = Omit<UiTask, "id">;


const APP_METADATA = {
  name: "Skill Repo Tracker",
  version: "dev",
  projectGithubUrl: "https://github.com/xrevoman-hu/skill-repo-tracker",
  openSource: true,
};

export { getCopy };

function formatCopy(template: string, values: Record<string, string | number>) {
  return Object.entries(values).reduce(
    (message, [key, value]) => message.replaceAll(`{${key}}`, String(value)),
    template,
  );
}

function errorMessage(error: unknown, fallback: string) {
  return localizedApiErrorMessage(error, "zh", fallback);
}

function errorCode(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return "";
  return typeof error.code === "string" ? error.code : "";
}

const SKILL_DESCRIPTION_ZH = {
  prd: "生成 AI 可执行产品需求文档。",
  source: "审查信源可信度与证据质量。",
  "content-core": "内容工作室核心流程 Skill。",
  scene: "生成场景设计提示词和导演说明。",
  broken: "来源仓库当前不可访问。",
};


function skillDescription(skill: Pick<UiSkill, "id" | "description">, language: string) {
  const descriptions = SKILL_DESCRIPTION_ZH as Record<string, string>;
  return language === "zh" ? descriptions[skill.id] || skill.description : skill.description;
}


function displayValue(value: unknown, language: string): string {
  if (typeof value !== "string") return value == null ? "" : String(value);
  const maps = {
    zh: {
      "Local Skills Library": "本地 Skills 库",
      "本地 Skills 库": "本地 Skills 库",
      Never: "从未",
      Unavailable: "不可用",
      none: "无",
      unknown: "未知",
      "not installed": "未安装",
      local: "本地",
      "local-only": "本地",
      installed_local: "本地已安装",
      local_repo: "本地仓库",
      github_repo: "GitHub",
    },
    en: {
      "本地 Skills 库": "Local Skills Library",
      "Local Skills Library": "Local Skills Library",
      local: "local",
      "local-only": "local",
      installed_local: "installed local",
      local_repo: "local repository",
      github_repo: "GitHub",
    },
  };
  const mapped = (maps[language === "zh" ? "zh" : "en"] as Record<string, string>)[value];
  if (mapped) return mapped;
  if (language === "zh") return value.replace(/^Jun (\d{1,2}) /, "6月$1日 ");
  return value;
}

function syncTargetSummary(targetIds: string[], targets: SyncTarget[], language: string) {
  if (!targetIds.length) return getCopy(language, "syncTargetsNone");
  return targetIds.map((id) => targets.find((target) => target.id === id)?.label || id).join(", ");
}

function displayRepoName(value: string, language = "zh") {
  if (value === "Local Skills Library" || value === "本地 Skills 库") {
    return language === "zh" ? "本地 Skills 库" : "Local Skills Library";
  }
  return value;
}

function normalizeSearch(value: unknown) {
  return String(value || "").trim().toLowerCase();
}

function fuzzyMatch(values: readonly unknown[], query: string) {
  const term = normalizeSearch(query);
  if (!term) return true;
  return values.some((value) => normalizeSearch(displayValue(value, "zh")).includes(term) || normalizeSearch(value).includes(term));
}

function compareNames(left: unknown, right: unknown) {
  return String(left || "").localeCompare(String(right || ""), "en", {
    caseFirst: "upper",
    sensitivity: "variant",
  });
}

function sortableDate(value: unknown) {
  const normalized = String(value || "").trim();
  return normalized && normalized !== "Never" && normalized !== "-" ? normalized : "";
}

function compareDates(left: unknown, right: unknown, direction: "asc" | "desc" = "asc") {
  const leftDate = sortableDate(left);
  const rightDate = sortableDate(right);
  if (!leftDate && rightDate) return 1;
  if (leftDate && !rightDate) return -1;
  const compared = leftDate.localeCompare(rightDate);
  return direction === "asc" ? compared : -compared;
}

function sortIndicator(active: boolean, direction: "asc" | "desc") {
  if (!active) return "";
  return direction === "asc" ? " ↑" : " ↓";
}

function repositoryNameSearchValues(repo: UiRepository, language = "zh") {
  return [repo.name, displayRepoName(repo.name, language)];
}

function repositoryContentSearchValues(repo: UiRepository) {
  return [repo.note, repo.readmeSearchText];
}

function skillNameSearchValues(skill: UiSkill) {
  return [skill.name];
}

function skillContentSearchValues(skill: UiSkill, sourceRepo?: UiRepository) {
  return [skill.note, skill.searchText, sourceRepo?.readmeSearchText];
}

function skillSourceRepoSearchValues(skill: UiSkill, sourceRepo?: UiRepository, language = "zh") {
  return [
    skill.repo,
    displayRepoName(skill.repo, language),
    sourceRepo?.name,
    sourceRepo ? displayRepoName(sourceRepo.name, language) : "",
  ];
}

function pluginNameSearchValues(plugin: UiPlugin) {
  return [plugin.name];
}

function pluginContentSearchValues(plugin: UiPlugin) {
  return [plugin.note, plugin.sourceExcerpt];
}

function githubRepositoryNoteKey(repo: GitHubRepository) {
  return `github:${String(repo.owner || "").toLowerCase()}/${String(repo.repo || "").toLowerCase()}`;
}

function trackedRepositoryNoteKey(repo?: UiRepository | null) {
  if (repo?.sourceType === "github" && typeof repo.name === "string" && repo.name.includes("/")) {
    return `github:${repo.name.toLowerCase()}`;
  }
  return `local:${repo?.id || ""}`;
}

function noteActionKey(
  target: string,
  item: { id?: string; accountId?: string; fullName?: string },
) {
  if (target === "githubRepository") return `note:githubRepository:${item.accountId}:${item.fullName}`;
  if (target === "repository") return `note:repository:${item.id}`;
  if (target === "skill") return `note:skill:${item.id}`;
  if (target === "plugin") return `note:plugin:${item.id}`;
  return `note:${target}`;
}

function skillRepoId(skill: UiSkill & { repositoryId?: string }) {
  return skill.repoId || skill.repositoryId || "";
}

function sourceLabel(skill: UiSkill, language = "zh") {
  if (skill.sourceType === "installed_local") return language === "zh" ? "本地" : "Local";
  if (skill.sourceType === "local_repo") return language === "zh" ? "本地仓库" : "Local repo";
  return language === "zh" ? "GitHub" : "GitHub";
}

function versionSummary(skill: UiSkill, language = "zh") {
  const localVersion = displayValue(skill.localVersion, language);
  const remoteVersion = displayValue(skill.remoteVersion, language);
  if (localVersion === remoteVersion) return localVersion;
  return `${localVersion} / ${remoteVersion}`;
}

function tokenStatusLabel(
  status: string,
  configured: boolean,
  language: string,
  t: Translate,
) {
  if (!configured || status === "not_configured") return t("tokenNotConfigured");
  const keyByStatus = {
    saved_unverified: "tokenSavedUnverified",
    verified: "tokenVerified",
    invalid: "tokenInvalid",
  };
  return t((keyByStatus as Record<string, string>)[status] || "tokenConfigured");
}

function formatNextRun(value: Date | null, language = "zh") {
  if (!value) return "";
  return new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(value);
}

function manifestShaPreview(seed?: string | null) {
  if (!seed || seed === "none" || seed === "unknown") return "unknown";
  return `${seed.padEnd(12, "0").slice(0, 12)}...${seed.padStart(8, "0").slice(-8)}`;
}

function initialParam<T extends string>(name: string, fallback: T, allowed: readonly T[]): T {
  if (typeof window === "undefined") return fallback;
  const value = new URLSearchParams(window.location.search).get(name);
  return value && allowed.includes(value as T) ? value as T : fallback;
}

function initialFreeParam(name: string, fallback = "") {
  if (typeof window === "undefined") return fallback;
  return new URLSearchParams(window.location.search).get(name) || fallback;
}

function parseRepoName(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return "example/new-repository";
  const cleaned = trimmed
    .replace(/^https?:\/\/github\.com\//, "")
    .replace(/\.git$/, "")
    .replace(/^github\.com\//, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length >= 2) return `${parts[0]}/${parts[1]}`;
  return cleaned.includes("/") ? cleaned : `example-org/${cleaned}`;
}

function latestGithubRateLimitResetFromTasks(tasks: UiTask[] = []) {
  for (const task of tasks) {
    for (const line of task.log || []) {
      const match = String(line).match(/reset_at=([^;]+)/);
      if (match?.[1]) return match[1].trim();
    }
  }
  return "";
}

function githubRateLimitHelpText(t: (key: string) => string, resetAt: string) {
  const base = t("githubRateLimitHelp");
  return resetAt ? `${base} ${t("githubRateLimitResetAt")}: ${resetAt}` : base;
}

function HelpTip({ text, label = "Help" }: { text: string; label?: string }) {
  return (
    <span aria-label={`${label}: ${text}`} className="help-tip" role="img" tabIndex={0} title={text}>
      ?
    </span>
  );
}

type AppProps = {
  appService?: AppService;
};

export function App({ appService: injectedAppService }: AppProps = {}) {
  const demoMode = initialParam(
    "demo",
    "default",
    ["default", "empty-plugins", "retry-race", "github-rate-limit"] as const,
  );
  const demoFocus = initialParam("focus", "none", ["none", "plugin-row"]);
  const initialTab = initialParam("tab", "repositories", navItems.map((item) => item.id));
  const detectedDesktopRuntime = isDesktopRuntime();
  const appService = useMemo<AppService>(
    () => injectedAppService ?? (detectedDesktopRuntime
      ? new TauriAppService()
      : new DemoAppService({ mode: demoMode })),
    [demoMode, detectedDesktopRuntime, injectedAppService],
  );
  const promptApi = useMemo(
    () => createPromptLibraryApi(appService.promptTransport),
    [appService],
  );
  const desktopRuntime = appService.runtime === "tauri";
  const [activeTab, setActiveTab] = useState(initialTab);
  const [showProjects, setShowProjects] = useState(false);
  const [showConversion, setShowConversion] = useState(false);
  const distribution = appService.skillDistribution;
  const projectsOpen = activeTab === "skills" && showProjects && Boolean(distribution);
  const [promptDirty, setPromptDirty] = useState(false);
  const [credentialDirty, setCredentialDirty] = useState(false);
  const credentialLeaveGuard = useRef<(() => Promise<boolean>) | null>(null);
  const [promptCounts, setPromptCounts] = useState({ prompts: 0, tags: 0, filtered: 0 });
  const promptLeaveGuard = useRef<((context?: PromptLeaveContext) => Promise<boolean>) | null>(null);
  const [language, setLanguage] = useState<Language>(() => initialParam("lang", "zh", ["zh", "en"] as const));
  const [theme, setTheme] = useState<Theme>(() => initialParam("theme", "light", ["light", "dark"] as const));
  const [density, setDensity] = useState<Density>(() => initialParam("density", "comfortable", ["comfortable", "compact"] as const));
  const [repositories, setRepositories] = useState<UiRepository[]>([]);
  const [skills, setSkills] = useState<UiSkill[]>([]);
  const [plugins, setPlugins] = useState<UiPlugin[]>([]);
  const [persistedTasks, setTasks] = useState<UiTask[]>([]);
  const [sessionFailures, setSessionFailures] = useState<UiTask[]>([]);
  const pendingTaskDiagnostics = useRef(new Map<string, UiTask>());
  const tasks = useMemo(() => visibleTaskDiagnostics(persistedTasks, sessionFailures), [persistedTasks, sessionFailures]);
  const [selectedRepoId, setSelectedRepoId] = useState("");
  const [inspectorRepoId, setInspectorRepoId] = useState(() => initialFreeParam("inspectorRepo"));
  const [selectedSkillId, setSelectedSkillId] = useState(() => initialFreeParam("selectedSkill"));
  const [skillDetail, setSkillDetail] = useState<SkillDetail | null>(null);
  const [skillDetailLoading, setSkillDetailLoading] = useState(false);
  const [skillDetailError, setSkillDetailError] = useState("");
  const skillDetailRequestRef = useRef("");
  const [selectedPluginId, setSelectedPluginId] = useState(() => initialFreeParam("selectedPlugin"));
  const [pluginDetail, setPluginDetail] = useState<PluginDetail | null>(null);
  const [pluginDetailLoading, setPluginDetailLoading] = useState(false);
  const [pluginDetailError, setPluginDetailError] = useState("");
  const pluginDetailRequestRef = useRef("");
  const [selectedRows, setSelectedRows] = useState<string[]>([]);
  const [repoFilter, setRepoFilter] = useState("all");
  const [repoSort, setRepoSort] = useState<RepositorySort>({ key: "name", direction: "asc" });
  const [repoPagination, dispatchRepoPagination] = useReducer(repositoryPaginationReducer, {
    page: 1,
    pageSize: 15,
  });
  const [skillFilter, setSkillFilter] = useState("all");
  const [skillSort, setSkillSort] = useState<SkillSort>({ key: "name", direction: "asc" });
  const [skillRepoQuery, setSkillRepoQuery] = useState("");
  const [taskFilter, setTaskFilter] = useState("all");
  const [pluginSort, setPluginSort] = useState<{ key: string; direction: "asc" | "desc" }>({
    key: "name",
    direction: "asc",
  });
  const [search, setSearch] = useState("");
  const [repoContentSearch, setRepoContentSearch] = useState("");
  const [skillSearch, setSkillSearch] = useState("");
  const [skillContentSearch, setSkillContentSearch] = useState("");
  const [pluginSearch, setPluginSearch] = useState(() => initialFreeParam("pluginSearch"));
  const [pluginContentSearch, setPluginContentSearch] = useState("");
  const [modal, setModal] = useState<AppModal | null>(null);
  const [activeSkillConflict, setActiveSkillConflict] = useState<SkillUpdateConflict | null>(null);
  const [skillConflictPendingAction, setSkillConflictPendingAction] = useState<
    "" | "open" | "verify" | "confirm"
  >("");
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef<number | undefined>(undefined);
  const [pendingActions, setPendingActions] = useState<Record<string, boolean>>({});
  const [noteDirty, setNoteDirty] = useState(false);
  const draftBlocked = noteDirty || Object.keys(pendingActions).some((key) => key.startsWith("note:"));
  const { editor, draft, expected, syncDirty, changed, running, applySettings, canRun } = useSavedSettings(appService);
  const { setBackupRoot, setSkillsRoot, availableSyncTargets } = editor;
  const backupRoot = running?.backupRoot ?? editor.backupRoot;
  const backupRootRef = useRef(backupRoot);
  const skillsRoot = running?.skillLibraryRoot ?? editor.skillsRoot;
  const { autoCheckInterval = 60, autoCheckEnabled, autoBackupEnabled } = running || {};
  const [directoryStatus, setDirectoryStatus] = useState<DirectoryStatus>({});
  const [githubAccounts, setGithubAccounts] = useState<GitHubAccount[]>([]);
  const [githubRepositories, setGithubRepositories] = useState<GitHubRepository[]>([]);
  const [appMetadata, setAppMetadata] = useState<AppMetadata>(APP_METADATA);
  const [activeGithubAccountId, setActiveGithubAccountId] = useState("");
  const [isAddingRepo, setIsAddingRepo] = useState(false);
  const addRepoRequestRef = useRef(0);
  const [migrationStatus, setMigrationStatus] = useState("");
  const [migrationIncludePrompts, setMigrationIncludePrompts] = useState(false);
  const [migrationConflictStrategy, setMigrationConflictStrategy] = useState<MigrationConflictStrategy>("keep-local");
  const [nextAutoCheckAt, setNextAutoCheckAt] = useState<Date | null>(null);
  const [nextAutoBackupAt, setNextAutoBackupAt] = useState<Date | null>(null);
  const [newRepo, setNewRepo] = useState<NewRepositoryDraft>({
    url: "",
    ref: "main",
    note: "",
  });
  const t: Translate = (key) => getCopy(language, key);
  const taskCoordinatorRef = useRef(createTaskCoordinator());
  const workspaceController = useMemo(
    () => createWorkspaceController({
      service: appService,
      coordinator: taskCoordinatorRef.current,
      initial: { repositories, skills, plugins, tasks: persistedTasks },
      publish: (next) => {
        setRepositories(next.repositories);
        setSkills(next.skills);
        setPlugins(next.plugins);
        setTasks(next.tasks);
      },
    }),
    [appService],
  );
  backupRootRef.current = backupRoot;
  workspaceController.replaceSnapshot({ repositories, skills, plugins, tasks: persistedTasks });
  const lastRepositoryCheck = useMemo(
    () => latestRepositoryCheck(repositories),
    [repositories],
  );
  const latestGithubRateLimitReset = useMemo(() => latestGithubRateLimitResetFromTasks(tasks), [tasks]);
  const githubRateLimitHelp = useMemo(
    () => githubRateLimitHelpText(t, latestGithubRateLimitReset),
    [language, latestGithubRateLimitReset],
  );

  function registerPromptLeaveGuard(
    guard: (context?: PromptLeaveContext) => Promise<boolean>,
  ) {
    promptLeaveGuard.current = guard;
    return () => {
      if (promptLeaveGuard.current === guard) promptLeaveGuard.current = null;
    };
  }

  function canLeaveSkillWork() {
    if (!document.querySelector('[data-skill-busy="true"]')) return true;
    showToast(language === "zh" ? "请等待技能操作完成，或先取消导出。" : "Wait for the skill operation to finish, or cancel the export.");
    return false;
  }

  function switchSkillPage(projects: boolean) {
    if (projects === showProjects || !canLeaveSkillWork()) return;
    if (draftBlocked) {
      showToast(language === "zh" ? "请先保存或放弃当前备注。" : "Save or discard the current note first.");
      return;
    }
    if (projects) closeActiveInspector();
    setShowProjects(projects);
  }

  async function switchActiveTab(nextTab: string) {
    if (nextTab === activeTab) return;
    if (activeTab === "skills" && !canLeaveSkillWork()) return;
    if (nextTab === "skills") setShowProjects(false);
    if (activeTab === "credentials" && credentialLeaveGuard.current && !await credentialLeaveGuard.current()) return;
    if (activeTab === "credentials") setCredentialDirty(false);
    if (activeTab === "prompts" && promptLeaveGuard.current) {
      const canLeave = await promptLeaveGuard.current("switch");
      if (!canLeave) return;
    }
    if (activeTab === "prompts") setPromptDirty(false);
    setActiveTab(nextTab);
  }

  function registerCredentialLeaveGuard(guard: () => Promise<boolean>) {
    credentialLeaveGuard.current = guard;
    return () => { if (credentialLeaveGuard.current === guard) credentialLeaveGuard.current = null; };
  }
  function confirmCredentialDiscard() {
    return window.confirm(language === "zh" ? "放弃未保存的凭据修改？" : "Discard unsaved credential changes?");
  }

  async function copyPromptText(content: string) {
    if (!navigator.clipboard?.writeText) {
      throw new Error(language === "zh" ? "当前环境不支持剪贴板写入。" : "Clipboard writing is unavailable.");
    }
    await navigator.clipboard.writeText(content);
  }

  async function openPromptExternal(url: string) {
    await api.openExternalUrl(url);
  }

  function confirmPromptDiscard() {
    return window.confirm(t("discardPromptChanges"));
  }

  function confirmPromptExport(kind: PromptExportKind) {
    return window.confirm(t(kind === "single"
      ? "promptExportPlaintextConfirmSingle"
      : "promptExportPlaintextConfirmBatch"));
  }

  function confirmPromptAction(action: string, details: { title: string; target?: string }) {
    const target = details.target ? ` → ${details.target}` : "";
    const verb = action === "delete-prompt"
      ? language === "zh" ? "永久删除提示词" : "Permanently delete prompt"
      : action === "delete-tag"
        ? language === "zh" ? "删除标签并解除关联" : "Delete tag and unlink it"
        : language === "zh" ? "合并标签" : "Merge tags";
    return window.confirm(`${verb}: ${details.title}${target}?`);
  }

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!promptDirty && !credentialDirty && !document.querySelector('[data-guard-close="true"], [data-skill-busy="true"]')) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (desktopRuntime) {
      void getCurrentWindow().onCloseRequested(async (event) => {
        if (!canLeaveSkillWork()) { event.preventDefault(); return; }
        if (document.querySelector('[data-guard-close="true"]') && !window.confirm(language === "zh"
          ? "AI 操作尚未完成或有未保存的修改。退出会丢失草稿，已发出的请求仍可能计费。确定退出？"
          : "AI work is pending or unsaved. Quit and discard drafts? Sent requests may still be billed.")) {
          event.preventDefault();
          return;
        }
        if (credentialDirty && credentialLeaveGuard.current && !await credentialLeaveGuard.current()) { event.preventDefault(); return; }
        if (!promptDirty) return;
        const canClose = promptLeaveGuard.current
          ? await promptLeaveGuard.current("close")
          : confirmPromptDiscard();
        if (!canClose) event.preventDefault();
      }).then((stopListening) => {
        if (disposed) stopListening();
        else unlisten = stopListening;
      });
    }

    return () => {
      disposed = true;
      window.removeEventListener("beforeunload", handleBeforeUnload);
      unlisten?.();
    };
  }, [desktopRuntime, promptDirty, credentialDirty, language]);

  function isPending(key: string) {
    return Boolean(pendingActions[key]);
  }

  function setActionPending(key: string, pending: boolean) {
    if (!pending) pendingTaskDiagnostics.current.delete(key);
    setPendingActions((items) => {
      if (pending) return { ...items, [key]: true };
      return Object.fromEntries(Object.entries(items).filter(([entryKey]) => entryKey !== key));
    });
  }

  function beginOptimisticTask(actionKey: string, task: OptimisticTaskInput) {
    setActionPending(actionKey, true);
    const id = `pending-${actionKey}-${Date.now()}`;
    const optimisticTask: UiTask = {
      id,
      kind: task.kind,
      target: task.target,
      progress: task.progress || "…",
      status: "running",
      summary: task.summary || "task started",
      retryable: false,
      log: task.log || [task.summary || "task started"],
      optimistic: true,
    };
    pendingTaskDiagnostics.current.set(actionKey, optimisticTask);
    setTasks((items) => [optimisticTask, ...items.filter((item) => item.id !== id)]);
    showToast(t("taskStarted"));
    return id;
  }

  function finishOptimisticTask(actionKey: string, taskId?: string, failure?: { error: unknown }) {
    const pending = pendingTaskDiagnostics.current.get(actionKey);
    setActionPending(actionKey, false);
    if (taskId) {
      setTasks((items) => items.filter((item) => item.id !== taskId));
    }
    if (failure && pending) {
      setSessionFailures((items) => [failedTaskDiagnostic(pending, failure.error, t("taskFailed"), t("taskSessionOnly")), ...items]);
    }
  }

  function finishWorkspaceTask<T>(
    actionKey: string, taskId: string, result: CoordinatedTaskResult<T>, onCompleted: () => void,
  ) {
    settleCoordinatedTask(result, {
      cleanup: () => finishOptimisticTask(actionKey, taskId, result.status === "failed" ? { error: result.error } : undefined),
      onCompleted,
      onFailed: (error) => showToast(errorMessage(error, t("taskFailed"))),
    });
  }

  function failOptimisticTask(actionKey: string, taskId: string | undefined, error: unknown, fallback: string) {
    finishOptimisticTask(actionKey, taskId, { error });
    showToast(localizedApiErrorMessage(error, language, t(fallback)));
  }

  function clearBootstrapState() {
    setSessionFailures([]);
    pendingTaskDiagnostics.current.clear();
    setRepositories([]);
    setSkills([]);
    setPlugins([]);
    setTasks([]);
    setGithubAccounts([]);
    setGithubRepositories([]);
    setActiveGithubAccountId("");
    setSelectedRepoId("");
    setInspectorRepoId("");
    setSelectedRows([]);
  }

  async function refreshAppState(shouldApply: () => boolean = () => true) {
    const next = await appService.bootstrap();
    if (!shouldApply()) return;
    const { repositories: nextRepos, skills: nextSkills, plugins: nextPlugins, tasks: nextTasks } = next.workspace;
    const validRepoIds = new Set(nextRepos.map((repository) => repository.id));
    setRepositories(nextRepos);
    setSkills(nextSkills);
    setPlugins(nextPlugins);
    setTasks(nextTasks);
    setGithubAccounts(next.githubAccounts);
    setGithubRepositories(next.githubRepositories);
    setAppMetadata(next.appMetadata || APP_METADATA);
    setActiveGithubAccountId((id) =>
      id && next.githubAccounts.some((account) => account.id === id)
        ? id
        : next.githubAccounts[0]?.id || "",
    );
    applySettings(next.settings);
    setSelectedRepoId((id) => (id && validRepoIds.has(id) ? id : nextRepos[0]?.id || ""));
    setSelectedRows((rows) => {
      const validRows = rows.filter((id) => validRepoIds.has(id));
      return validRows.length ? validRows : nextRepos[0] ? [nextRepos[0].id] : [];
    });
    setInspectorRepoId((id) => (validRepoIds.has(id) ? id : ""));
  }

  useEffect(() => {
    let active = true;
    void refreshAppState(() => active).catch((error: unknown) => {
      if (!active) return;
      clearBootstrapState();
      showToast(errorMessage(error, "后端状态读取失败。"));
    });
    return () => {
      active = false;
    };
  }, [appService]);

  const settingsProps: PreferencesProps = {
    deepSeek: desktopRuntime ? appService.deepSeek : undefined,
    workspace: {
      changed,
      session: desktopRuntime ? appService.workspaceSession : undefined,
      copyText: copyPromptText,
      refresh: async (active) => {
        await refreshAppState(active);
        if (active()) closeActiveInspector();
      },
    },
    vault: { transport: appService.credentialTransport, language, demo: !desktopRuntime,
      onOpenVault: () => { void switchActiveTab("credentials"); } },
    language,
    setLanguage,
    theme,
    setTheme,
    density,
    setDensity,
    ...editor,
    nextAutoCheckAt,
    nextAutoBackupAt,
    directoryStatus,
    migrationStatus,
    migrationIncludePrompts,
    setMigrationIncludePrompts,
    migrationConflictStrategy,
    setMigrationConflictStrategy,
    appMetadata,
    checkForUpdates: () => appService.checkForUpdates(appMetadata.version),
    isPending,
    desktopRuntime,
    chooseDirectory,
    validateDirectory,
    syncInstalledSkills,
    persistSettings,
    showToast,
    exportMigrationPackage,
    importMigrationPackage,
    openGitHubWorkbench: () => void switchActiveTab("github"),
    t,
  };

  const inspectorRepo = repositories.find((repo) => repo.id === inspectorRepoId);
  const selectedSkill = skills.find((skill) => skill.id === selectedSkillId);
  const selectedPlugin = plugins.find((plugin) => plugin.id === selectedPluginId);

  const counts = useMemo(() => {
    return {
      total: repositories.length,
      skill: repositories.filter((repo) => repo.type === "skill repo").length,
      generic: repositories.filter((repo) => repo.type === "generic repo").length,
      unknown: repositories.filter((repo) => repo.type === "unknown").length,
      backed: repositories.filter((repo) => repo.backupEnabled && repo.backupStatus === "backed-up-latest").length,
      excluded: repositories.filter((repo) => !repo.backupEnabled).length,
      updated: repositories.filter((repo) => repo.backupEnabled && repo.backupStatus === "updated-not-backed-up").length,
      failed: repositories.filter((repo) => repo.backupStatus === "check-failed").length,
    };
  }, [repositories]);

  const repositoryPage = useMemo(
    () =>
      buildRepositoryPage<UiRepository>(repositories, {
        page: repoPagination.page,
        pageSize: repoPagination.pageSize,
        filter: (repo) => {
          const matchesSearch = fuzzyMatch(repositoryNameSearchValues(repo, language), search);
          const matchesContentSearch = fuzzyMatch(repositoryContentSearchValues(repo), repoContentSearch);
          const matchesFilter =
            repoFilter === "all" ||
            (repoFilter === "skill" && repo.type === "skill repo") ||
            (repoFilter === "generic" && repo.type === "generic repo") ||
            (repoFilter === "updated" && repo.backupStatus === "updated-not-backed-up") ||
            (repoFilter === "failed" && repo.backupStatus === "check-failed") ||
            (repoFilter === "never" && repo.backupEnabled && repo.backupStatus === "never-backed-up") ||
            (repoFilter === "excluded" && !repo.backupEnabled);
          return matchesSearch && matchesContentSearch && matchesFilter;
        },
        compare: (left, right) => {
          if (repoSort.key === "addedAt") {
            const compared = compareDates(left.addedAt, right.addedAt, repoSort.direction);
            if (compared !== 0) return compared;
          }
          const compared = compareNames(
            displayRepoName(left.name, language),
            displayRepoName(right.name, language),
          );
          return repoSort.key === "name" && repoSort.direction === "desc" ? -compared : compared;
        },
      }),
    [repositories, language, search, repoContentSearch, repoFilter, repoSort, repoPagination],
  );
  const pagedRepos = repositoryPage.items;

  useEffect(() => {
    dispatchRepoPagination({ type: "criteria-changed" });
  }, [language, search, repoContentSearch, repoFilter, repoSort.key, repoSort.direction]);

  useEffect(() => {
    dispatchRepoPagination({ type: "items-changed", totalItems: repositoryPage.totalItems });
  }, [repositoryPage.totalItems]);

  useEffect(() => {
    const selectableIds = new Set(repositories.filter(isRepositorySelectable).map((repo) => repo.id));
    setSelectedRows((rows) => rows.filter((id) => selectableIds.has(id)));
  }, [repositories]);

  const filteredSkills = useMemo(() => {
    const visible = skills.filter((skill) => {
      const sourceRepo = repositories.find((repo) => repo.id === skillRepoId(skill));
      const matchesSearch = fuzzyMatch(skillNameSearchValues(skill), skillSearch);
      const matchesContentSearch = fuzzyMatch(
        skillContentSearchValues(skill, sourceRepo),
        skillContentSearch,
      );
      const matchesAllRepositories = fuzzyMatch([t("allRepositories"), "all", "全部仓库"], skillRepoQuery);
      const matchesRepo = matchesAllRepositories || fuzzyMatch(
        skillSourceRepoSearchValues(skill, sourceRepo, language),
        skillRepoQuery,
      );
      const visibleByFilter =
        skillFilter === "deleted"
          ? skill.status === "deleted"
          : skill.status !== "deleted" && (skillFilter === "all" || skill.status === skillFilter);
      return matchesSearch && matchesContentSearch && matchesRepo && visibleByFilter;
    });
    return [...visible].sort((left, right) => {
      if (skillSort.key === "createdAt") {
        const compared = compareDates(left.createdAt, right.createdAt, skillSort.direction);
        if (compared !== 0) return compared;
      }
      const compared = compareNames(left.name, right.name);
      return skillSort.key === "name" && skillSort.direction === "desc" ? -compared : compared;
    });
  }, [skills, repositories, language, skillSearch, skillContentSearch, skillRepoQuery, skillFilter, skillSort]);

  const links = useSkillLinks({
    skills, service: distribution, active: activeTab === "skills" && !projectsOpen,
    language, notify: showToast, store: handleSkillAction,
  });

  async function refreshAfterExport() {
    workspaceController.invalidate(true);
    const current = workspaceController.snapshot();
    const next = await appService.refreshWorkspace(current);
    if (workspaceController.snapshot().skills !== current.skills) return;
    setSkills(next.skills);
    setRepositories(next.repositories);
    setPlugins(next.plugins);
    setTasks(next.tasks);
  }

  const filteredPlugins = useMemo(() => {
    const visible = plugins.filter((plugin) =>
      fuzzyMatch(pluginNameSearchValues(plugin), pluginSearch) &&
      fuzzyMatch(pluginContentSearchValues(plugin), pluginContentSearch),
    );
    return [...visible].sort((left, right) => {
      if (pluginSort.key === "createdAt") {
        const compared = compareDates(left.createdAt, right.createdAt, pluginSort.direction);
        if (compared !== 0) return compared;
      }
      const compared = compareNames(left.name, right.name);
      return pluginSort.key === "name" && pluginSort.direction === "desc" ? -compared : compared;
    });
  }, [plugins, pluginSearch, pluginContentSearch, pluginSort]);

  const filteredTasks = tasks.filter((task) => {
    return taskFilter === "all" || task.status === taskFilter;
  });

  useEffect(() => {
    if (!selectedSkillId) return;
    if (!filteredSkills.some((skill) => skill.id === selectedSkillId)) {
      setSelectedSkillId("");
      skillDetailRequestRef.current = "";
      setSkillDetail(null);
      setSkillDetailError("");
      setSkillDetailLoading(false);
    }
  }, [filteredSkills, selectedSkillId]);

  useEffect(() => {
    if (!selectedPluginId) return;
    if (!filteredPlugins.some((plugin) => plugin.id === selectedPluginId)) {
      setSelectedPluginId("");
      pluginDetailRequestRef.current = "";
      setPluginDetail(null);
      setPluginDetailError("");
      setPluginDetailLoading(false);
    }
  }, [filteredPlugins, selectedPluginId]);

  function backupTargetRepos(
    mode = "updated",
    repoIds: string[] = [],
    sourceRepositories = repositories,
  ) {
    return repositoryBackupTargets(sourceRepositories, mode, repoIds.length ? repoIds : selectedRows);
  }

  function resetNewRepo() {
    setNewRepo({ url: "", ref: "main", note: "" });
  }

  function openAddRepoModal() {
    resetNewRepo();
    setIsAddingRepo(false);
    setModal({ type: "add" });
  }

  function closeAddRepoModal() {
    if (isAddingRepo) return;
    resetNewRepo();
    setIsAddingRepo(false);
    setModal(null);
  }

  function closeActiveInspector() {
    setInspectorRepoId("");
    setSelectedRepoId("");
    setSelectedSkillId("");
    skillDetailRequestRef.current = "";
    setSkillDetail(null);
    setSkillDetailError("");
    setSkillDetailLoading(false);
    setSelectedPluginId("");
    pluginDetailRequestRef.current = "";
    setPluginDetail(null);
    setPluginDetailError("");
    setPluginDetailLoading(false);
  }

  function toggleRow(repoId: string) {
    const repository = repositories.find((repo) => repo.id === repoId);
    if (!repository || !isRepositorySelectable(repository)) return;
    setSelectedRows((rows) =>
      rows.includes(repoId) ? rows.filter((id) => id !== repoId) : [...rows, repoId],
    );
  }

  function selectAllFiltered(checked: boolean) {
    setSelectedRows((rows) => toggleRepositorySelection(repositoryPage.filteredItems, rows, checked));
  }

  async function checkAllRepos() {
    const actionKey = "checkAllRepos";
    if (isPending(actionKey) || workspaceController.isBusy()) return;
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: "Check remote state",
      target: "All repositories",
      summary: "remote check started",
    });
    const result = await workspaceController.checkRepositories();
    finishWorkspaceTask(actionKey, optimisticTaskId, result, () => showToast(t("remoteRefreshed")));
  }

  function addTask(task: DemoTaskInput) {
    const id = `${task.kind.toLowerCase().replaceAll(" ", "-")}-${Date.now()}`;
    setTasks((items) => [{ id, ...task }, ...items]);
  }

  function showToast(message: string) {
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 3200);
  }

  async function validateDirectory(kind: string, path: string) {
    if (!desktopRuntime || !path) return;
    try {
      const validation = await api.validateDirectory(kind, path);
      setDirectoryStatus((items) => ({ ...items, [kind]: validation }));
      if (!validation.writable) {
        showToast(validation.message || t("directoryInvalid"));
      }
    } catch (error: unknown) {
      showToast(errorMessage(error, t("directoryInvalid")));
    }
  }

  async function chooseDirectory(kind: "backupRoot" | "skillsRoot") {
    if (!desktopRuntime) return;
    try {
      const currentPath = kind === "backupRoot" ? editor.backupRoot : editor.skillsRoot;
      const selected = await api.pickDirectory(currentPath);
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (!path) return;
      if (kind === "backupRoot") {
        setBackupRoot(path);
      } else if (kind === "skillsRoot") {
        setSkillsRoot(path);
      }
      await validateDirectory(kind === "skillsRoot" ? "skillLibraryRoot" : kind, path);
    } catch (error: unknown) {
      showToast(errorMessage(error, t("directoryInvalid")));
    }
  }

  async function scanLocalSkills() {
    const actionKey = "scanLocalSkills";
    if (isPending(actionKey)) return;
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: "Scan local Skills",
      target: skillsRoot,
      summary: "local Skills scan started",
      log: [`scan ${skillsRoot}`],
    });
    if (desktopRuntime) {
      try {
        const nextSkills = await api.scanLocalSkills(skillsRoot);
        const [nextRepos, nextPlugins, nextTasks] = await Promise.all([
          api.listRepositories(),
          api.listPlugins(),
          api.listTasks(),
        ]);
        setSkills(nextSkills);
        setPlugins(nextPlugins);
        setRepositories(nextRepos);
        setTasks(nextTasks);
        showToast(t("localSkillsScanned"));
      } catch (error: unknown) {
        failOptimisticTask(actionKey, optimisticTaskId, error, "directoryInvalid");
        return;
      }
      setActionPending(actionKey, false);
      return;
    }
    showToast(t("localSkillsScanned"));
    finishOptimisticTask(actionKey, optimisticTaskId);
  }

  async function syncInstalledSkills() {
    const actionKey = "syncInstalledSkills";
    if (isPending(actionKey)) return;
    if (!expected || isPending("persistSettings") || syncDirty) {
      showToast(language === "zh"
        ? "请先保存同步设置，再应用到已安装 Skills。"
        : "Save sync settings before applying them to installed Skills.");
      return;
    }
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: "Apply Skill sync settings",
      target: "Installed Skills",
      summary: "apply Skill sync settings started",
      log: ["apply Skill sync settings"],
    });
    if (desktopRuntime) {
      try {
        const nextSkills = await api.syncInstalledSkills(expected);
        const nextTasks = await api.listTasks();
        setSkills(nextSkills);
        setTasks(nextTasks);
        showToast(t("installedSkillsSynced"));
      } catch (error: unknown) {
        failOptimisticTask(actionKey, optimisticTaskId, error, "directoryInvalid");
        return;
      }
      setActionPending(actionKey, false);
      return;
    }
    showToast(t("installedSkillsSynced"));
    finishOptimisticTask(actionKey, optimisticTaskId);
  }

  async function updateSkillSyncTargets(
    skillId: string,
    mode: "inherit" | "custom",
    targets: string[],
  ) {
    const actionKey = `syncTargets:${skillId}`;
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    if (desktopRuntime) {
      try {
        const nextSkills = await api.updateSkillSyncTargets(skillId, mode, targets);
        const nextTasks = await api.listTasks();
        setSkills(nextSkills);
        setTasks(nextTasks);
        if (selectedSkillId === skillId) {
          const detail = await api.getSkillDetail(skillId);
          if (skillDetailRequestRef.current === skillId) setSkillDetail(detail);
        }
        showToast(t("syncTargetsSaved"));
      } catch (error: unknown) {
        showToast(errorMessage(error, t("directoryInvalid")));
      } finally {
        setActionPending(actionKey, false);
      }
      return;
    }
    const update = {
      syncTargetsMode: mode,
      syncTargets: targets,
      resolvedSyncTargets: mode === "custom" ? targets : running?.defaultSyncTargets || [],
    };
    setSkills(items => items.map(item => item.id === skillId ? { ...item, ...update } : item));
    setSkillDetail(item => item?.id === skillId ? { ...item, ...update } : item);
    showToast(t("syncTargetsSaved"));
    setActionPending(actionKey, false);
  }

  async function setRepositoryBackupEnabled(repo: UiRepository, enabled: boolean) {
    const actionKey = `backup-preference:${repo.id}`;
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    try {
      const saved = await appService.updateRepositoryBackupEnabled(repo.id, enabled, workspaceController.snapshot());
      workspaceController.invalidate(true);
      setRepositories((items) => items.map((item) => item.id === saved.id ? { ...item, backupEnabled: saved.backupEnabled } : item));
      showToast(t("backupPreferenceSaved"));
    } catch (error: unknown) {
      showToast(errorMessage(error, t("backupPreferenceFailed")));
    } finally {
      setActionPending(actionKey, false);
    }
  }

  const aiEnabled = desktopRuntime && !!appService.deepSeek;
  function singleNote(item: UiRepository | UiSkill) {
    return aiEnabled && <DeepSeekTrigger single language={language} blocked={draftBlocked}
      onClick={() => openAiNotes([item], "single")} />;
  }

  function openAiNotes(items: (GitHubRepository | UiRepository | UiSkill)[], mode: "single" | "batch") {
    if (draftBlocked) return;
    const privateKeys = new Set(githubRepositories.filter((repo) => repo.private).map(githubRepositoryNoteKey));
    const candidates: NoteCandidate[] = items.map((item) => {
      const base = { expectedNote: item.note || "" };
      if ("accountId" in item) {
        return { ...base, key: githubRepositoryNoteKey(item), title: item.fullName, private: item.private,
          identity: { target: "githubRepository", accountId: item.accountId, fullName: item.fullName } };
      }
      if ("remoteSha" in item) {
        const key = trackedRepositoryNoteKey(item);
        return { ...base, key, title: item.name, private: privateKeys.has(key),
          identity: { target: "repository", id: item.id } };
      }
      return { ...base, key: item.id, title: item.name, source: item.repo,
        private: privateKeys.has(`github:${item.repo.toLowerCase()}`), identity: { target: "skill", id: item.id } };
    });
    setModal({ type: "ai-notes", candidates, mode });
  }

  function applyNotes(skillsOnly: boolean, notes: Map<string, string>) {
    function update<T extends { note?: string }>(item: T, key: string) {
      const note = notes.get(key);
      return note === undefined ? item : { ...item, note };
    }
    workspaceController.invalidate(true);
    if (skillsOnly) {
      setSkills((items) => items.map((item) => update(item, item.id)));
      setSkillDetail((item) => item && update(item, item.id));
    } else {
      setRepositories((items) => items.map((item) => update(item, trackedRepositoryNoteKey(item))));
      setGithubRepositories((items) => items.map((item) => update(item, githubRepositoryNoteKey(item))));
    }
  }

  function applyNoteUpdate(
    target: NoteTarget,
    entityKey: string,
    note: string,
    id?: string,
  ) {
    if (target !== "plugin") {
      applyNotes(target === "skill", new Map([[entityKey, note]]));
      return;
    }
    setPlugins((items) => items.map((item) => (item.id === id ? { ...item, note } : item)));
    setPluginDetail((detail) => (detail && detail.id === id ? { ...detail, note } : detail));
  }

  async function saveItemNote(target: NoteTarget, item: NoteItem, note: string) {
    const actionKey = noteActionKey(target, item);
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    const githubItem = "accountId" in item ? item : null;
    const itemId = "id" in item ? item.id : undefined;
    const request =
      target === "githubRepository" && githubItem
        ? {
            target,
            accountId: githubItem.accountId,
            fullName: githubItem.fullName,
            note,
          }
        : {
            target,
            id: itemId,
            note,
          };
    try {
      const result = desktopRuntime
        ? await api.updateItemNote({ ...request, expectedNote: item.note ?? "" })
        : {
            entityKey:
              target === "githubRepository"
                ? githubItem ? githubRepositoryNoteKey(githubItem) : ""
                : target === "repository"
                  ? trackedRepositoryNoteKey("remoteSha" in item ? item : null)
                  : itemId || "",
            note,
          };
      applyNoteUpdate(target, result.entityKey, result.note, itemId);
      showToast(t("noteSaved"));
    } catch (error: unknown) {
      showToast(errorMessage(error, t("noteSaveFailed")));
    } finally {
      setActionPending(actionKey, false);
    }
  }

  function migrationSummaryText(summary: MigrationPackageSummary | null, actionLabel: string) {
    if (!summary || summary.cancelled) return summary?.message || "";
    const base = `${actionLabel}: ${summary.repositories} ${t("repositoriesTitle")}, ${summary.skills} ${t("skillsTitle")}, ${summary.plugins} ${t("pluginsTitle")}, ${summary.userNotes} ${t("notesCount")}`;
    return typeof summary.prompts === "number"
      ? `${base}, ${summary.prompts} ${t("promptItems")}, ${summary.tags || 0} ${t("promptTags")}`
      : base;
  }

  async function exportMigrationPackage() {
    const actionKey = "exportMigrationPackage";
    if (isPending(actionKey)) return;
    if (migrationIncludePrompts && !window.confirm(t("migrationPromptSecretConfirm"))) return;
    setActionPending(actionKey, true);
    try {
      const summary = await api.exportMigrationPackage(migrationIncludePrompts);
      if (summary.cancelled) {
        setMigrationStatus(t("migrationCancelled"));
        showToast(t("migrationCancelled"));
        return;
      }
      const message = migrationSummaryText(summary, t("exportData")) || summary.message;
      setMigrationStatus(message);
      showToast(t("migrationExported"));
    } catch (error: unknown) {
      showToast(localizedApiErrorMessage(error, language, t("migrationFailed")));
    } finally {
      setActionPending(actionKey, false);
    }
  }

  async function importMigrationPackage() {
    const actionKey = "importMigrationPackage";
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    try {
      const preview = await api.previewPromptMigrationPackage();
      if (preview.cancelled || !preview.path) {
        setMigrationStatus(t("migrationCancelled"));
        showToast(t("migrationCancelled"));
        return;
      }
      if (!preview.valid) {
        throw Object.assign(new Error(preview.message || t("migrationFailed")), {
          code: "migration_package_invalid",
          details: preview.message || undefined,
        });
      }
      if (!preview.packageSha256 || preview.packageSizeBytes <= 0) {
        throw Object.assign(new Error(preview.message || t("migrationFailed")), {
          code: "migration_import_fingerprint_invalid",
          details: preview.message || undefined,
        });
      }
      if (
        preview.format === "v2" &&
        preview.hasDifferentConflicts &&
        migrationConflictStrategy === "overwrite" &&
        !window.confirm(t("migrationOverwriteConfirm"))
      ) {
        return;
      }
      const summary = await api.importMigrationPackage(
        preview.path,
        migrationConflictStrategy,
        preview.packageSha256,
        preview.packageSizeBytes,
      );
      if (summary.cancelled) {
        setMigrationStatus(t("migrationCancelled"));
        showToast(t("migrationCancelled"));
        return;
      }
      await refreshAppState();
      const message = migrationSummaryText(summary, t("importData")) || summary.message;
      setMigrationStatus(message);
      showToast(t("migrationImported"));
    } catch (error: unknown) {
      showToast(localizedApiErrorMessage(error, language, t("migrationFailed")));
    } finally {
      setActionPending(actionKey, false);
    }
  }

  async function addLocalRepositoryFromPicker() {
    const actionKey = "addLocalRepository";
    if (isPending(actionKey)) return;
    let optimisticTaskId = "";
    try {
      const selected = await appService.chooseLocalRepository();
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (!path) return;
      optimisticTaskId = beginOptimisticTask(actionKey, {
        kind: "Scan local repository",
        target: path,
        summary: "local repository scan started",
        log: [`scan ${path}`],
      });
      const nextRepos = await api.addLocalRepository(path);
      const [nextSkills, nextPlugins, nextTasks] = await Promise.all([
        api.listSkills(),
        api.listPlugins(),
        api.listTasks(),
      ]);
      setRepositories(nextRepos);
      setSkills(nextSkills);
      setPlugins(nextPlugins);
      setTasks(nextTasks);
      const added = nextRepos.find((repo) => repo.localPath === path) || nextRepos[0];
      if (added) {
        setSelectedRepoId(added.id);
        setInspectorRepoId(added.id);
      }
      showToast(t("localRepositoryAdded"));
      setActionPending(actionKey, false);
    } catch (error: unknown) {
      failOptimisticTask(actionKey, optimisticTaskId, error, "directoryInvalid");
    }
  }

  async function confirmDeleteSkill() {
    if (modal?.type !== "delete-skill" || !modal.skillId) return;
    const skillId = modal.skillId;
    const actionKey = `deleteSkill:${skillId}`;
    if (isPending(actionKey)) return;
    const skill = skills.find((item) => item.id === skillId);
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: "Delete Skill",
      target: skill?.name || skillId,
      summary: "delete Skill started",
    });
    if (desktopRuntime) {
      try {
        const nextSkills = await api.deleteSkill(skillId);
        const nextTasks = await api.listTasks();
        setSkills(nextSkills);
        setTasks(nextTasks);
        setModal(null);
        showToast(t("skillDeleted"));
      } catch (error: unknown) {
        failOptimisticTask(actionKey, optimisticTaskId, error, "directoryInvalid");
        return;
      }
      setActionPending(actionKey, false);
      return;
    }
    setSkills((items) => items.filter((item) => item.id !== skillId));
    setModal(null);
    showToast(t("skillDeleted"));
    finishOptimisticTask(actionKey, optimisticTaskId);
  }

  async function restoreSkill(skillId: string) {
    const actionKey = `restoreSkill:${skillId}`;
    if (isPending(actionKey)) return;
    const skill = skills.find((item) => item.id === skillId);
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: "Restore Skill",
      target: skill?.name || skillId,
      summary: "restore Skill started",
    });
    if (desktopRuntime) {
      try {
        const nextSkills = await api.restoreSkill(skillId);
        const nextTasks = await api.listTasks();
        setSkills(nextSkills);
        setTasks(nextTasks);
        showToast(t("restoredSkill"));
      } catch (error: unknown) {
        failOptimisticTask(actionKey, optimisticTaskId, error, "directoryInvalid");
        return;
      }
      setActionPending(actionKey, false);
      return;
    }
    setSkills((items) =>
      items.map((item) =>
        item.id === skillId
          ? { ...item, status: "installed-latest", installed: true, canRestore: false, canDelete: true }
          : item,
      ),
    );
    showToast(t("restoredSkill"));
    finishOptimisticTask(actionKey, optimisticTaskId);
  }

  async function persistSettings() {
    const actionKey = "persistSettings";
    if (isPending(actionKey)) return;
    if (!expected) {
      showToast(language === "zh" ? "请先刷新应用数据，再保存设置。" : "Reload app data before saving settings.");
      return;
    }
    setActionPending(actionKey, true);
    try {
      const nextSettings = await appService.updateSettings(draft, expected);
      applySettings(nextSettings);
      showToast(t("settingsSaved"));
    } catch (error: unknown) {
      showToast(localizedApiErrorMessage(error, language, t("directoryInvalid")));
    } finally {
      setActionPending(actionKey, false);
    }
  }

  function githubRepoActionKey(repo: GitHubRepository) {
    return `${repo.accountId}:${repo.fullName}`;
  }

  async function saveGithubAccountToken(token: string) {
    const actionKey = "githubSaveToken";
    if (isPending(actionKey)) return false;
    setActionPending(actionKey, true);
    if (desktopRuntime) {
      try {
        const accounts = await api.saveGithubAccountToken(token);
        setGithubAccounts(accounts);
        setActiveGithubAccountId(accounts[0]?.id || "");
        showToast(t("tokenValidated"));
        return true;
      } catch (error: unknown) {
        showToast(errorMessage(error, t("tokenSavedButValidationFailed")));
        return false;
      } finally {
        setActionPending(actionKey, false);
      }
    }
    showToast(t("tokenValidated"));
    setActionPending(actionKey, false);
    return true;
  }

  async function refreshGithubCatalog(accountId?: string) {
    const actionKey = `githubRefresh:${accountId || "all"}`;
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    try {
      const next = await appService.refreshGithubCatalog(accountId, {
        accounts: githubAccounts,
        repositories: githubRepositories,
      });
      setGithubRepositories((items) => accountId
        ? [
            ...items.filter((repository) => repository.accountId !== accountId),
            ...next.repositories.filter((repository) => repository.accountId === accountId),
          ]
        : next.repositories);
      setGithubAccounts(next.accounts);
      showToast(t("remoteRefreshed"));
    } catch (error: unknown) {
      showToast(localizedApiErrorMessage(error, language, t("sourceUnavailableToast")));
    } finally {
      setActionPending(actionKey, false);
    }
  }

  async function validateGithubAccount(accountId: string) {
    const actionKey = `githubValidate:${accountId}`;
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    if (desktopRuntime) {
      try {
        const accounts = await api.validateGithubAccount(accountId);
        setGithubAccounts(accounts);
        showToast(t("tokenValidated"));
      } catch (error: unknown) {
        showToast(errorMessage(error, t("tokenSavedButValidationFailed")));
      } finally {
        setActionPending(actionKey, false);
      }
      return;
    }
    showToast(t("tokenValidated"));
    setActionPending(actionKey, false);
  }

  async function deleteGithubAccount(accountId: string) {
    const account = githubAccounts.find((item) => item.id === accountId);
    if (!window.confirm(`${t("deleteAccount")}: ${account?.login || accountId}?`)) return;
    if (desktopRuntime) {
      try {
        const accounts = await api.deleteGithubAccount(accountId);
        setGithubAccounts(accounts);
        setGithubRepositories((items) => items.filter((item) => item.accountId !== accountId));
        setActiveGithubAccountId(accounts[0]?.id || "");
        showToast(t("tokenCleared"));
      } catch (error: unknown) {
        showToast(errorMessage(error, t("sourceUnavailableToast")));
      }
      return;
    }
    setGithubAccounts((items) => items.filter((item) => item.id !== accountId));
    setGithubRepositories((items) => items.filter((item) => item.accountId !== accountId));
  }

  async function toggleGithubStar(repo: GitHubRepository) {
    const actionKey = `githubStar:${githubRepoActionKey(repo)}`;
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    if (desktopRuntime) {
      try {
        const repos = await api.setGithubStar(repo.accountId, repo.owner, repo.repo, !repo.starred);
        setGithubRepositories((items) => [
          ...items.filter((item) => item.accountId !== repo.accountId),
          ...repos,
        ]);
        showToast(!repo.starred ? t("star") : t("unstar"));
      } catch (error: unknown) {
        showToast(errorMessage(error, t("sourceUnavailableToast")));
      } finally {
        setActionPending(actionKey, false);
      }
      return;
    }
    setGithubRepositories((items) =>
      items.map((item) =>
        githubRepoActionKey(item) === githubRepoActionKey(repo)
          ? { ...item, starred: !item.starred }
          : item,
      ),
    );
    setActionPending(actionKey, false);
  }

  async function trackGithubRepository(repo: GitHubRepository) {
    const actionKey = `githubTrack:${githubRepoActionKey(repo)}`;
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    if (desktopRuntime) {
      try {
        const nextRepos = await api.addRepositoryFromGithub(
          repo.accountId,
          repo.owner,
          repo.repo,
          repo.defaultBranch || "main",
        );
        const [nextSkills, nextPlugins, nextTasks, nextCatalog] = await Promise.all([
          api.listSkills(),
          api.listPlugins(),
          api.listTasks(),
          api.listGithubRepositoryCatalog(repo.accountId),
        ]);
        setRepositories(nextRepos);
        setSkills(nextSkills);
        setPlugins(nextPlugins);
        setTasks(nextTasks);
        setGithubRepositories((items) => [
          ...items.filter((item) => item.accountId !== repo.accountId),
          ...nextCatalog,
        ]);
        showToast(t("repoAddedGeneric"));
      } catch (error: unknown) {
        showToast(errorMessage(error, t("repoExists")));
      } finally {
        setActionPending(actionKey, false);
      }
      return;
    }
    setGithubRepositories((items) =>
      items.map((item) =>
        githubRepoActionKey(item) === githubRepoActionKey(repo)
          ? { ...item, trackedRepoId: `github:${item.fullName}:${item.defaultBranch || "main"}` }
          : item,
      ),
    );
    setActionPending(actionKey, false);
  }

  async function untrackGithubRepository(repo: GitHubRepository) {
    if (!repo.trackedRepoId) return;
    if (!window.confirm(`${t("untrack")}: ${repo.fullName}?`)) return;
    const actionKey = `githubTrack:${githubRepoActionKey(repo)}`;
    if (isPending(actionKey)) return;
    setActionPending(actionKey, true);
    if (desktopRuntime) {
      try {
        const nextRepos = await api.removeRepository(repo.trackedRepoId);
        const [nextSkills, nextPlugins, nextTasks, nextCatalog] = await Promise.all([
          api.listSkills(),
          api.listPlugins(),
          api.listTasks(),
          api.listGithubRepositoryCatalog(repo.accountId),
        ]);
        setRepositories(nextRepos);
        setSkills(nextSkills);
        setPlugins(nextPlugins);
        setTasks(nextTasks);
        setGithubRepositories((items) => [
          ...items.filter((item) => item.accountId !== repo.accountId),
          ...nextCatalog,
        ]);
        showToast(t("settingsSaved"));
      } catch (error: unknown) {
        showToast(errorMessage(error, t("sourceUnavailableToast")));
      } finally {
        setActionPending(actionKey, false);
      }
      return;
    }
    setGithubRepositories((items) =>
      items.map((item) =>
        githubRepoActionKey(item) === githubRepoActionKey(repo)
          ? { ...item, trackedRepoId: null }
          : item,
      ),
    );
    setActionPending(actionKey, false);
  }

  async function confirmAddRepo() {
    if (!newRepo.url.trim() || isAddingRepo) return;
    const actionKey = "addRepository";
    if (isPending(actionKey)) return;
    const requestId = Date.now();
    addRepoRequestRef.current = requestId;
    setIsAddingRepo(true);
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: "Scan repository",
      target: parseRepoName(newRepo.url),
      summary: "repository scan started",
    });
    try {
      const result = await appService.addRepository({
        url: newRepo.url,
        refName: newRepo.ref || "main",
        note: newRepo.note,
      }, workspaceController.snapshot());
      workspaceController.invalidate(true);
      setRepositories(result.workspace.repositories);
      setSkills(result.workspace.skills);
      setPlugins(result.workspace.plugins);
      setTasks(result.workspace.tasks);
      if (result.repositoryId) {
        setSelectedRepoId(result.repositoryId);
        setInspectorRepoId(result.repositoryId);
        setSelectedRows([result.repositoryId]);
      }
      if (addRepoRequestRef.current === requestId) {
        setIsAddingRepo(false);
        resetNewRepo();
        setModal(null);
        showToast(t("repoAddedGeneric"));
      }
    } catch (error: unknown) {
      if (addRepoRequestRef.current === requestId) {
        failOptimisticTask(actionKey, optimisticTaskId, error, "repoExists");
        setIsAddingRepo(false);
      }
      return;
    }
    setActionPending(actionKey, false);
  }

  async function confirmBackup(mode = "updated", repoIds: string[] = []) {
    const actionKey = `backup:${mode}`;
    if (isPending(actionKey) || workspaceController.isBusy()) return;
    const current = workspaceController.snapshot();
    const targetRepos = backupTargetRepos(mode, repoIds, current.repositories);
    const targetIds = targetRepos.map((repo) => repo.id);
    if (!targetIds.length) return;
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: "Backup repositories",
      target: mode === "selected" ? "Selected repositories" : "Updated repositories",
      summary: "backup started",
    });
    const result = await workspaceController.backupRepositories({
      mode,
      repositoryIds: targetIds,
      backupRoot: backupRootRef.current,
    });
    finishWorkspaceTask(actionKey, optimisticTaskId, result, () => {
      setModal((visible) => visible?.type === "backup" ? null : visible);
      showToast(t("backupCreated"));
    });
  }

  async function openSkillConflict(skill: UiSkill) {
    if (!skill) return;
    if (desktopRuntime) {
      try {
        const conflict = await api.getSkillUpdateConflict(skill.id);
        setActiveSkillConflict(conflict);
        setModal((visible) => visible ?? { type: "skill-conflict", skillId: skill.id });
      } catch (error: unknown) {
        showToast(errorMessage(error, t("conflictLoadFailed")));
      }
      return;
    }

    const now = new Date().toISOString();
    const conflict = activeSkillConflict?.skillId === skill.id
      ? activeSkillConflict
      : {
          id: `demo-conflict-${skill.id}`,
          skillId: skill.id,
          taskId: `demo-conflict-task-${skill.id}`,
          status: "pending",
          localHash: skill.localVersion || "local-modified",
          installedHash: skill.localVersion || null,
          remoteSha: skill.remoteVersion || "remote-target",
          remoteHash: skill.remoteHash || skill.remoteVersion || "remote-target",
          verificationState: "pending" as const,
          verifiedLocalHash: null,
          createdAt: now,
          updatedAt: now,
          verifiedAt: null,
          resolvedAt: null,
        };
    setActiveSkillConflict(conflict);
    setSkills((items) =>
      items.map((item) => item.id === skill.id ? { ...item, status: "update-conflict" } : item),
    );
    setTasks((items) => {
      if (items.some((task) => task.id === conflict.taskId)) return items;
      return [
        {
          id: conflict.taskId,
          kind: "Update Skill",
          target: skill.name,
          progress: "0 / 1",
          status: "waiting-user",
          summary: "waiting for user to update local Skill",
          retryable: false,
          log: ["local changes detected", "waiting for user-managed update with Agent tools"],
        },
        ...items,
      ];
    });
    setModal((visible) => visible ?? { type: "skill-conflict", skillId: skill.id });
  }

  async function handleSkillAction(skill: UiSkill) {
    if (["installed-latest", "installed-customized"].includes(skill.status)) {
      showToast(t("noActionNeeded"));
      return false;
    }
    if (skill.status === "source-unavailable") {
      showToast(t("sourceUnavailableToast"));
      return false;
    }
    if (skill.status === "update-conflict") {
      await openSkillConflict(skill);
      return false;
    }
    const actionKey = `skillAction:${skill.id}`;
    if (isPending(actionKey)) return false;
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: skill.installed ? "Update Skill" : "Install Skill",
      target: skill.name,
      summary: skill.installed ? "Skill update started" : "Skill install started",
    });
    if (desktopRuntime) {
      try {
        const outcome = skill.installed
          ? await api.updateSkill(skill.id)
          : await api.installSkill(skill.id);
        setSkills(outcome.skills);
        const nextTasks = await api.listTasks();
        setTasks(nextTasks);
        if (outcome.kind === "conflict") {
          setActiveSkillConflict(outcome.conflict);
          setModal((visible) => visible ?? { type: "skill-conflict", skillId: skill.id });
          showToast(t("conflictDetected"));
        } else {
          setActiveSkillConflict((conflict) => conflict?.skillId === skill.id ? null : conflict);
          showToast(skill.installed ? `${skill.name} ${t("skillUpdated")}` : `${skill.name} ${t("installedSkill")}`);
        }
        setActionPending(actionKey, false);
        return outcome.kind !== "conflict" && outcome.skills.some(item => item.id === skill.id && item.installed);
      } catch (error: unknown) {
        if (errorCode(error) === "local_skill_modified") {
          finishOptimisticTask(actionKey, optimisticTaskId);
          await openSkillConflict(skill);
        } else {
          failOptimisticTask(actionKey, optimisticTaskId, error, "sourceUnavailableToast");
        }
        return false;
      }
    }
    if (!skill.installed) {
      setSkills((items) =>
        items.map((item) =>
          item.id === skill.id
            ? {
                ...item,
                installed: true,
                status: "installed-latest",
                localVersion: item.remoteVersion,
                updatedAt: "2026-06-14 10:18",
              }
            : item,
        ),
      );
      showToast(`${skill.name} ${t("installedSkill")}`);
      finishOptimisticTask(actionKey, optimisticTaskId);
      return true;
    }
    if (["local-modified", "update-conflict"].includes(skill.status)) {
      finishOptimisticTask(actionKey, optimisticTaskId);
      await openSkillConflict(skill);
      return false;
    }
    setSkills((items) =>
      items.map((item) =>
        item.id === skill.id
          ? {
              ...item,
              status: "installed-latest",
              localVersion: item.remoteVersion,
              updatedAt: "2026-06-14 10:18",
            }
          : item,
      ),
    );
    addTask({
      kind: "Update Skill",
      target: skill.name,
      progress: "1 / 1",
      status: "success",
      summary: "local Skill updated",
      retryable: false,
      log: ["download remote Skill directory", "replace local files", "record installed_skill_hash"],
    });
    showToast(`${skill.name} ${t("skillUpdated")}`);
    finishOptimisticTask(actionKey, optimisticTaskId);
    return true;
  }

  async function requestOpenSkillFolder(skillId: string) {
    try {
      if (desktopRuntime) await api.openSkillFolder(skillId);
      showToast(t("conflictOpenedFolder"));
    } catch (error: unknown) {
      showToast(errorMessage(error, t("conflictLoadFailed")));
    }
  }

  async function openActiveSkillConflictFolder() {
    if (!activeSkillConflict || skillConflictPendingAction) return;
    setSkillConflictPendingAction("open");
    await requestOpenSkillFolder(activeSkillConflict.skillId);
    setSkillConflictPendingAction("");
  }

  async function runSkillConflictVerification(
    resolveConflict: () => SkillUpdateConflict | null | Promise<SkillUpdateConflict | null>,
  ) {
    if (skillConflictPendingAction) return;
    setSkillConflictPendingAction("verify");
    try {
      const conflict = await resolveConflict();
      if (!conflict) throw new Error(t("conflictLoadFailed"));

      if (conflict.verificationState === "stale") {
        const skill = skills.find((item) => item.id === conflict.skillId);
        if (!skill) throw new Error(t("conflictLoadFailed"));

        if (desktopRuntime) {
          const refreshResult = await refreshStaleSkillConflict({
            previousConflict: conflict,
            skillId: skill.id,
            repoId: skill.repoId,
            dependencies: {
              getConflict: api.getSkillUpdateConflict,
              checkRepositories: api.checkRepositories,
              listRepositories: api.listRepositories,
              listSkills: api.listSkills,
              listTasks: api.listTasks,
            },
          });
          if (refreshResult.kind === "failed") {
            setActiveSkillConflict(refreshResult.conflict);
            showToast(errorMessage(refreshResult.error, t("conflictVerifyFailed")));
            return;
          }
          setRepositories(refreshResult.repositories);
          setSkills(refreshResult.skills);
          setTasks(refreshResult.tasks);
          setActiveSkillConflict(refreshResult.conflict);
          showToast(t("conflictTargetRefreshed"));
          return;
        }

        const now = new Date().toISOString();
        setActiveSkillConflict({
          ...conflict,
          remoteSha: skill.remoteVersion || conflict.remoteSha,
          remoteHash: skill.remoteHash || skill.remoteVersion || conflict.remoteHash,
          verificationState: "pending",
          verifiedLocalHash: null,
          verifiedAt: null,
          updatedAt: now,
        });
        showToast(t("conflictTargetRefreshed"));
        return;
      }

      const verified = desktopRuntime
        ? await api.verifySkillUpdateConflict(conflict.id)
        : {
            ...conflict,
            verificationState: "customized" as const,
            verifiedLocalHash: `${conflict.localHash}-verified`,
            verifiedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
      setActiveSkillConflict(verified);
      if (desktopRuntime) setTasks(await api.listTasks());
      if (["latest", "customized"].includes(verified.verificationState)) {
        showToast(t("conflictVerified"));
      } else if (verified.verificationState === "stale") {
        showToast(t("conflictRemoteChanged"));
      } else {
        showToast(t("conflictStillWaiting"));
      }
    } catch (error: unknown) {
      showToast(errorMessage(error, t("conflictVerifyFailed")));
    } finally {
      setSkillConflictPendingAction("");
    }
  }

  async function verifyActiveSkillConflict() {
    await runSkillConflictVerification(() => activeSkillConflict);
  }

  async function recheckSkillConflictFromInspector(skill: UiSkill) {
    await runSkillConflictVerification(async () => {
      if (activeSkillConflict?.skillId === skill.id) return activeSkillConflict;

      if (desktopRuntime) {
        const conflict = await api.getSkillUpdateConflict(skill.id);
        setActiveSkillConflict(conflict);
        return conflict;
      }

      const now = new Date().toISOString();
      const conflict: SkillUpdateConflict = {
        id: `demo-conflict-${skill.id}`,
        skillId: skill.id,
        taskId: `demo-conflict-task-${skill.id}`,
        status: "pending",
        localHash: skill.localVersion || "local-modified",
        installedHash: skill.localVersion || null,
        remoteSha: skill.remoteVersion || "remote-target",
        remoteHash: skill.remoteHash || skill.remoteVersion || "remote-target",
        verificationState: "pending",
        verifiedLocalHash: null,
        createdAt: now,
        updatedAt: now,
        verifiedAt: null,
        resolvedAt: null,
      };
      setActiveSkillConflict(conflict);
      return conflict;
    });
  }

  async function confirmActiveSkillConflict() {
    if (
      !activeSkillConflict ||
      skillConflictPendingAction ||
      !["latest", "customized"].includes(activeSkillConflict.verificationState)
    ) return;
    const confirmedState = activeSkillConflict.verificationState;
    setSkillConflictPendingAction("confirm");
    try {
      if (desktopRuntime) {
        const outcome = await api.confirmSkillUpdateConflict(activeSkillConflict.id);
        setSkills(outcome.skills);
        setTasks(await api.listTasks());
        if (outcome.kind === "conflict") {
          setActiveSkillConflict(outcome.conflict);
          showToast(
            outcome.conflict.verificationState === "stale"
              ? t("conflictRemoteChanged")
              : t("conflictStillWaiting"),
          );
          return;
        }
      } else {
        setSkills((items) => items.map((item) =>
          item.id === activeSkillConflict.skillId
            ? {
                ...item,
                status: confirmedState === "latest" ? "installed-latest" : "installed-customized",
                localVersion: confirmedState === "latest" ? item.remoteVersion : item.localVersion,
                updatedAt: new Date().toISOString(),
              }
            : item,
        ));
        setTasks((items) => items.map((task) =>
          task.id === activeSkillConflict.taskId
            ? {
                ...task,
                progress: "1 / 1",
                status: "success",
                summary: confirmedState === "latest"
                  ? "local Skill matches target version"
                  : "customized local Skill update confirmed",
                log: [...task.log, "user confirmed Agent-managed update"],
              }
            : task,
        ));
      }
      setActiveSkillConflict(null);
      setModal(null);
      showToast(
        confirmedState === "latest"
          ? t("conflictConfirmedLatest")
          : t("conflictConfirmedCustomized"),
      );
    } catch (error: unknown) {
      showToast(errorMessage(error, t("conflictConfirmFailed")));
    } finally {
      setSkillConflictPendingAction("");
    }
  }

  async function retryTask(task: UiTask) {
    const actionKey = `retryTask:${task.id}`;
    if (isPending(actionKey) || workspaceController.isBusy()) return;
    if (!canRetryTask(task)) {
      showToast(task.retryReason || t("retryRejected"));
      return;
    }
    const optimisticTaskId = beginOptimisticTask(actionKey, {
      kind: "Retry task",
      target: task.target,
      summary: "retry task started",
    });
    const result = await workspaceController.retryTask(task.id);
    finishWorkspaceTask(actionKey, optimisticTaskId, result, () => showToast(t("retryAdded")));
  }

  async function copyTaskSummary(task: UiTask) {
    try {
      const report = desktopRuntime && !task.optimistic
        ? await api.copyTaskSummary(task.id) : formatTaskDiagnostic(task);
      await copyPromptText(report);
      showToast(t("taskCopied"));
    } catch (error: unknown) {
      showToast(`${t("taskCopyFailed")} ${errorMessage(error, "")}`.trim());
    }
  }

  async function openBackupFolder(repositoryId?: string) {
    try {
      await appService.openBackupFolder(repositoryId);
      if (!desktopRuntime) showToast(t("openBackupFolder"));
    } catch (error: unknown) {
      showToast(errorMessage(error, t("sourceUnavailableToast")));
    }
  }

  async function openSkillDetail(skill: UiSkill | PluginSkillSummary) {
    if (activeTab === "plugins") {
      setSkillSearch("");
      setSkillContentSearch("");
      setSkillRepoQuery("");
      setSkillFilter("all");
      setShowProjects(false);
    }
    const requestedSkillId = skill.id;
    skillDetailRequestRef.current = requestedSkillId;
    setSelectedSkillId(skill.id);
    setSkillDetail(null);
    setSkillDetailError("");
    if (!desktopRuntime) {
      const fullSkill = "repo" in skill ? skill : skills.find((item) => item.id === skill.id);
      if (!fullSkill) {
        setSkillDetailError(t("skillDetailUnavailable"));
        return;
      }
      setSkillDetail({
        ...fullSkill,
        plugins: fullSkill.plugins || [],
        skillMd: `# ${fullSkill.name}\n\n${skillDescription(fullSkill, language) || t("noSkillMarkdown")}`,
        filePath: fullSkill.installPath || fullSkill.localPath || fullSkill.path,
      });
      return;
    }
    setSkillDetailLoading(true);
    try {
      const detail = await api.getSkillDetail(skill.id);
      if (skillDetailRequestRef.current === requestedSkillId) {
        setSkillDetail(detail);
      }
    } catch (error: unknown) {
      if (skillDetailRequestRef.current === requestedSkillId) {
        setSkillDetailError(errorMessage(error, t("skillDetailUnavailable")));
      }
    } finally {
      if (skillDetailRequestRef.current === requestedSkillId) {
        setSkillDetailLoading(false);
      }
    }
  }

  async function openPluginDetail(plugin: UiPlugin) {
    const requestedPluginId = plugin.id;
    pluginDetailRequestRef.current = requestedPluginId;
    setSelectedPluginId(plugin.id);
    setPluginDetail(null);
    setPluginDetailError("");
    if (!desktopRuntime) {
      setPluginDetail({
        ...plugin,
        linkedSkills: plugin.linkedSkills || skills
          .filter((skill) => skill.repoId === plugin.repoId)
          .map((skill) => ({
            id: skill.id,
            name: skill.name,
            path: skill.path,
            version: skill.localVersion || skill.remoteVersion,
            status: skill.status,
          })),
      });
      return;
    }
    setPluginDetailLoading(true);
    try {
      const detail = await api.getPluginDetail(plugin.id);
      if (pluginDetailRequestRef.current === requestedPluginId) {
        setPluginDetail(detail);
      }
    } catch (error: unknown) {
      if (pluginDetailRequestRef.current === requestedPluginId) {
        setPluginDetailError(errorMessage(error, t("pluginDetailUnavailable")));
      }
    } finally {
      if (pluginDetailRequestRef.current === requestedPluginId) {
        setPluginDetailLoading(false);
      }
    }
  }

  function openPluginEntry(plugin: SkillPluginReference) {
    const fullPlugin = plugins.find((item) => item.id === plugin.id);
    void switchActiveTab("plugins");
    if (fullPlugin) void openPluginDetail(fullPlugin);
  }

  async function openGithubUrl(url: string, mode = "embedded", browserId?: string) {
    if (!url) return;
    if (mode === "embedded") {
      setModal({ type: "github-preview", url });
      return;
    }
    if (desktopRuntime) {
      try {
        await api.openUrl(url, mode, browserId);
        return;
      } catch (error: unknown) {
        showToast(errorMessage(error, t("openUrlFailed")));
        return;
      }
    }
    openGithub(url);
  }

  async function chooseBrowserForUrl(url: string) {
    if (!desktopRuntime) {
      openGithub(url);
      return;
    }
    try {
      const browsers = await api.listSystemBrowsers();
      setModal((visible) => visible ?? { type: "browser-choice", url, browsers });
    } catch (error: unknown) {
      showToast(errorMessage(error, t("openUrlFailed")));
    }
  }

  async function copyUrl(url: string) {
    await navigator.clipboard?.writeText(url);
    showToast(t("urlCopied"));
  }

  async function copyInstallCommand(command: string) {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(command);
      showToast(t("installCommandCopied"));
    } catch {
      showToast(t("copyUnavailable"));
    }
  }

  async function runScheduledCheck() {
    if (await canRun("autoCheckEnabled")) await checkAllRepos();
  }

  async function runScheduledBackup() {
    if (await canRun("autoBackupEnabled")) await confirmBackup("updated");
  }

  useEffect(() => {
    if (!autoCheckEnabled) {
      setNextAutoCheckAt(null);
      return undefined;
    }
    const intervalMs = Math.max(autoCheckInterval, 15) * 60 * 1000;
    const schedule = createForegroundSchedule({
      intervalMs,
      run: runScheduledCheck,
      onNextRun: (timestamp) => setNextAutoCheckAt(timestamp === null ? null : new Date(timestamp)),
    });
    return () => schedule.stop();
  }, [autoCheckEnabled, autoCheckInterval, desktopRuntime, workspaceController]);

  useEffect(() => {
    if (!autoBackupEnabled) {
      setNextAutoBackupAt(null);
      return undefined;
    }
    const intervalMs = Math.max(autoCheckInterval, 60) * 60 * 1000;
    const schedule = createForegroundSchedule({
      intervalMs,
      run: runScheduledBackup,
      onNextRun: (timestamp) => setNextAutoBackupAt(timestamp === null ? null : new Date(timestamp)),
    });
    return () => schedule.stop();
  }, [autoBackupEnabled, autoCheckInterval, desktopRuntime, workspaceController]);

  useEffect(() => () => workspaceController.invalidate(), [workspaceController]);

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !modal) {
        closeActiveInspector();
      }
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [modal]);

  function handleWorkspaceMouseDown(event: ReactMouseEvent<HTMLElement>) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (shouldIgnoreInspectorDismiss(target)) return;
    closeActiveInspector();
  }

  return (
    <main className="app-shell" data-theme={theme} data-density={density}>
      <AppSidebar activeTab={activeTab} language={language} onNavigate={switchActiveTab} t={t} promptCounts={promptCounts} counts={counts} />

      <section
        className={`workspace ${
          activeTab === "skills" && distribution ? projectsOpen ? "skill-workspace projects-open" : "skill-workspace"
          : activeTab === "settings" || activeTab === "github" || activeTab === "prompts" || activeTab === "credentials"
            ? "settings-workspace"
            : ""
        } ${activeTab === "prompts" || activeTab === "credentials" ? "prompts-workspace" : ""}`}
        onMouseDown={
          activeTab === "repositories" || activeTab === "skills" || activeTab === "plugins"
            ? handleWorkspaceMouseDown
            : undefined
        }
      >
        {activeTab === "skills" && distribution && (
          <div className="skill-subnav" data-skill-busy={links.pending.size > 0}>
            <div className="segmented" role="group" aria-label={language === "zh" ? "技能视图" : "Skill views"}>
              <button type="button" className={!projectsOpen ? "selected" : ""} aria-pressed={!projectsOpen}
                onClick={() => switchSkillPage(false)}>{language === "zh" ? "全部技能" : "All skills"}</button>
              <button type="button" className={projectsOpen ? "selected" : ""} aria-pressed={projectsOpen}
                onClick={() => switchSkillPage(true)}>{language === "zh" ? "项目文件夹" : "Project folders"}</button>
            </div>
            {!projectsOpen && links.failed && <Button onClick={links.refresh}>
              {language === "zh" ? "重新检查链接" : "Retry link check"}
            </Button>}
            {!projectsOpen && <Button onClick={() => setShowConversion(true)} disabled={links.pending.size > 0}>
              {language === "zh" ? "整理旧版副本" : "Review legacy copies"}
            </Button>}
          </div>
        )}
        {!projectsOpen && activeTab !== "settings" && activeTab !== "github" && activeTab !== "prompts" && activeTab !== "credentials" && (
          <Toolbar
            activeTab={activeTab}
            search={search}
            setSearch={setSearch}
            repoContentSearch={repoContentSearch}
            setRepoContentSearch={setRepoContentSearch}
            skillSearch={skillSearch}
            setSkillSearch={setSkillSearch}
            skillContentSearch={skillContentSearch}
            setSkillContentSearch={setSkillContentSearch}
            pluginSearch={pluginSearch}
            setPluginSearch={setPluginSearch}
            pluginContentSearch={pluginContentSearch}
            setPluginContentSearch={setPluginContentSearch}
            checkAllRepos={checkAllRepos}
            setModal={setModal}
            openAddRepoModal={openAddRepoModal}
            selectedRows={selectedRows}
            currentRepositoryPageIds={pagedRepos.map((repository) => repository.id)}
            clearSelectedRows={() => setSelectedRows([])}
            repositories={repositories}
            skills={skills}
            plugins={plugins}
            tasks={tasks}
            scanLocalSkills={scanLocalSkills}
            addLocalRepositoryFromPicker={addLocalRepositoryFromPicker}
            isPending={isPending}
            language={language}
            githubRateLimitHelp={githubRateLimitHelp}
            t={t}
          />
        )}

        <div
          className={`content-grid ${activeTab === "prompts" || activeTab === "credentials" ? "prompt-content-grid" : ""} ${
            (activeTab === "repositories" && inspectorRepo) ||
            (activeTab === "skills" && selectedSkill) ||
            (activeTab === "plugins" && selectedPlugin)
              ? ""
              : "no-inspector"
          }`}
        >
          {activeTab === "repositories" && (
            <RepositoriesView
              draftBlocked={draftBlocked}
              draftNotes={aiEnabled ? () => openAiNotes(repositoryPage.filteredItems, "batch") : undefined}
              repos={pagedRepos}
              selectedRepo={inspectorRepo}
              selectedRows={selectedRows}
              selectionState={repositorySelectionState(repositoryPage.filteredItems, selectedRows)}
              selectAllFiltered={selectAllFiltered}
              toggleRow={toggleRow}
              setSelectedRepoId={setSelectedRepoId}
              setInspectorRepoId={setInspectorRepoId}
              repoFilter={repoFilter}
              setRepoFilter={setRepoFilter}
              repoSort={repoSort}
              setRepoSort={setRepoSort}
              setModal={setModal}
              openAddRepoModal={openAddRepoModal}
              hasRepositories={repositories.length > 0}
              page={repositoryPage.page}
              pageSize={repositoryPage.pageSize}
              totalItems={repositoryPage.totalItems}
              allItemsTotal={repositories.length}
              totalPages={repositoryPage.totalPages}
              onPageChange={(page) => dispatchRepoPagination({ type: "go-to-page", page })}
              onPageSizeChange={(pageSize) =>
                dispatchRepoPagination({ type: "page-size-changed", pageSize })
              }
              language={language}
              t={t}
            />
          )}

          {activeTab === "github" && (
            <GitHubWorkbench
              draftBlocked={draftBlocked}
              draftNotes={aiEnabled ? openAiNotes : undefined}
              aiLanguage={language}
              accounts={githubAccounts}
              repositories={githubRepositories}
              activeAccountId={activeGithubAccountId}
              setActiveAccountId={setActiveGithubAccountId}
              isPending={isPending}
              onOpenAddAccount={() => setModal({ type: "github-account-token" })}
              onRefresh={refreshGithubCatalog}
              onValidateAccount={validateGithubAccount}
              onDeleteAccount={deleteGithubAccount}
              onToggleStar={toggleGithubStar}
              onTrackRepository={trackGithubRepository}
              onUntrackRepository={untrackGithubRepository}
              onOpenUrl={openGithubUrl}
              onCopyUrl={copyUrl}
              onSaveNote={(repo, note) => saveItemNote("githubRepository", repo, note)}
              rateLimitHelpText={githubRateLimitHelp}
              t={t}
            />
          )}

          {projectsOpen && distribution && <SkillProjects service={distribution} skills={skills}
            language={language} onRefresh={refreshAfterExport} />}
          {activeTab === "skills" && (
            <SkillsView
              hidden={projectsOpen}
              links={distribution ? links : undefined}
              draftBlocked={draftBlocked}
              draftNotes={aiEnabled && skillFilter !== "deleted" ? () => openAiNotes(filteredSkills, "batch") : undefined}
              skills={filteredSkills}
              skillFilter={skillFilter}
              setSkillFilter={setSkillFilter}
              skillSort={skillSort}
              setSkillSort={setSkillSort}
              handleSkillAction={skill => { void handleSkillAction(skill); }}
              openSkillConflict={openSkillConflict}
              openSkillDetail={openSkillDetail}
              setActiveTab={switchActiveTab}
              setSelectedRepoId={setSelectedRepoId}
              setInspectorRepoId={setInspectorRepoId}
              setModal={setModal}
              restoreSkill={restoreSkill}
              repositories={repositories}
              availableSyncTargets={availableSyncTargets}
              hasSkills={skills.length > 0}
              hasInspector={Boolean(selectedSkill)}
              selectedSkillId={selectedSkillId}
              skillRepoQuery={skillRepoQuery}
              setSkillRepoQuery={setSkillRepoQuery}
              isPending={isPending}
              language={language}
              t={t}
            />
          )}

          {activeTab === "prompts" && (
            <PromptsView
              api={promptApi}
              compact={density === "compact"}
              confirmAction={confirmPromptAction}
              confirmDiscard={confirmPromptDiscard}
              confirmExport={confirmPromptExport}
              copyText={copyPromptText}
              language={language}
              onCountsChange={setPromptCounts}
              onDirtyChange={setPromptDirty}
              openExternal={openPromptExternal}
              registerLeaveGuard={registerPromptLeaveGuard}
              theme={theme}
            />
          )}

          {activeTab === "plugins" && (
            <PluginsView
              plugins={filteredPlugins}
              openPluginDetail={openPluginDetail}
              setActiveTab={switchActiveTab}
              setSelectedRepoId={setSelectedRepoId}
              setInspectorRepoId={setInspectorRepoId}
              hasPlugins={plugins.length > 0}
              hasInspector={Boolean(selectedPlugin)}
              selectedPluginId={selectedPluginId}
              focusPluginRow={demoFocus === "plugin-row"}
              pluginSort={pluginSort}
              setPluginSort={setPluginSort}
              language={language}
              t={t}
              Tag={Tag}
              EmptyState={EmptyState}
              displayRepoName={displayRepoName}
              displayValue={displayValue}
              manifestShaPreview={manifestShaPreview}
            />
          )}

          {activeTab === "credentials" && <CredentialsView transport={appService.credentialTransport} language={language} theme={theme}
            compact={density === "compact"} demo={!desktopRuntime} copyText={copyPromptText} confirmDiscard={confirmCredentialDiscard}
            onOpenSettings={() => { void switchActiveTab("settings"); }} onDirtyChange={setCredentialDirty} registerLeaveGuard={registerCredentialLeaveGuard} />}

          {activeTab === "tasks" && (
            <TasksView
              tasks={filteredTasks}
              taskFilter={taskFilter}
              setTaskFilter={setTaskFilter}
              retryTask={retryTask}
              copyTaskSummary={copyTaskSummary}
              isPending={isPending}
              hasTasks={tasks.length > 0}
              language={language}
              t={t}
            />
          )}

          {activeTab === "settings" && (
            <SettingsView {...settingsProps} />
          )}

          {activeTab === "repositories" && inspectorRepo && (
            <Inspector
              singleAction={singleNote(inspectorRepo)}
              onNoteDirty={setNoteDirty}
              key={inspectorRepo.id}
              repo={inspectorRepo}
              setActiveTab={switchActiveTab}
              setModal={setModal}
              onClose={closeActiveInspector}
              openBackupFolder={openBackupFolder}
              openGithubUrl={openGithubUrl}
              chooseBrowserForUrl={chooseBrowserForUrl}
              copyUrl={copyUrl}
              openPluginDetail={openPluginEntry}
              onSaveNote={(repo, note) => saveItemNote("repository", repo, note)}
              onSetBackupEnabled={setRepositoryBackupEnabled}
              isPending={isPending}
              language={language}
              t={t}
            />
          )}
          {activeTab === "skills" && selectedSkill && (
            <SkillInspector
              links={distribution ? links : undefined}
              singleAction={selectedSkill.status !== "deleted" && !skillDetailLoading && singleNote({
                ...selectedSkill, note: skillDetail?.note ?? selectedSkill.note,
              })}
              onNoteDirty={setNoteDirty}
              skill={selectedSkill}
              detail={skillDetail}
              loading={skillDetailLoading}
              error={skillDetailError}
              onClose={closeActiveInspector}
              setActiveTab={switchActiveTab}
              setSelectedRepoId={setSelectedRepoId}
              setInspectorRepoId={setInspectorRepoId}
              repositories={repositories}
              availableSyncTargets={availableSyncTargets}
              defaultSyncTargets={(running?.defaultSyncTargets || []).filter(copyTarget)}
              updateSkillSyncTargets={updateSkillSyncTargets}
              openSkillConflict={openSkillConflict}
              recheckSkillConflict={recheckSkillConflictFromInspector}
              openSkillFolder={requestOpenSkillFolder}
              isPending={isPending}
              openPluginDetail={openPluginEntry}
              onSaveNote={(skill, note) => saveItemNote("skill", skill, note)}
              language={language}
              t={t}
            />
          )}
          {activeTab === "plugins" && selectedPlugin && (
            <PluginInspector
              plugin={selectedPlugin}
              detail={pluginDetail}
              loading={pluginDetailLoading}
              error={pluginDetailError}
              onClose={closeActiveInspector}
              setActiveTab={switchActiveTab}
              setSelectedRepoId={setSelectedRepoId}
              setInspectorRepoId={setInspectorRepoId}
              openSkillDetail={openSkillDetail}
              copyInstallCommand={copyInstallCommand}
              onSaveNote={(plugin, note) => saveItemNote("plugin", plugin, note)}
              isPending={isPending}
              skills={skills.map((skill) => ({
                ...skill,
                version: skill.localVersion || skill.remoteVersion || "unknown",
              }))}
              repositories={repositories}
              language={language}
              t={t}
              Tag={Tag}
              Button={Button}
              Section={Section}
              Detail={Detail}
              displayRepoName={displayRepoName}
              displayValue={displayValue}
              statusLabel={statusLabel}
            />
          )}
        </div>

        {activeTab !== "settings" && activeTab !== "github" && activeTab !== "prompts" && activeTab !== "credentials" && (
          <RunningTask tasks={tasks} setActiveTab={switchActiveTab} language={language} t={t} />
        )}
      </section>

      {links.dialog}
      {showConversion && distribution && <SkillConversion service={distribution} zh={language === "zh"}
        refresh={links.refresh} onClose={() => setShowConversion(false)} />}
      <footer className="statusbar">
        <span className="system-ok" />
        <span>{t("allSystems")}</span>
        <span className="status-divider" />
        <span>{t("localBackupRoot")}</span>
        <strong>{backupRoot}</strong>
        <Button variant="flat" onClick={() => void switchActiveTab("settings")}>
          {t("change")}
        </Button>
        <span className="status-spacer" />
        {lastRepositoryCheck && (
          <>
            <span>{t("lastChecked")}: {displayValue(lastRepositoryCheck, language)}</span>
            <span className="status-divider" />
          </>
        )}
        <span>
          {autoCheckEnabled
            ? language === "zh"
              ? `${t("autoCheckForeground")} ${autoCheckInterval} 分钟`
              : `${t("autoCheckForeground")} ${autoCheckInterval} min`
            : t("autoCheckDisabled")}
        </span>
        {(nextAutoCheckAt || nextAutoBackupAt) && (
          <span>
            {t("nextRun")}: {formatNextRun(nextAutoCheckAt || nextAutoBackupAt, language)}
          </span>
        )}
      </footer>

      {modal?.type === "ai-notes" && desktopRuntime && appService.deepSeek && (
        <DeepSeekNotes mode={modal.mode} service={appService.deepSeek} language={language} candidates={modal.candidates}
          onClose={() => setModal(null)} onApplied={applyNotes} />
      )}

      {modal?.type === "add" && (
        <AddRepoModal
          newRepo={newRepo}
          setNewRepo={setNewRepo}
          onClose={closeAddRepoModal}
          onConfirm={confirmAddRepo}
          loading={isAddingRepo}
          t={t}
        />
      )}

      {modal?.type === "backup" && (
        <RepositoryBackupModal
          targetRepos={backupTargetRepos(modal.mode || "updated", modal.repoIds || [])}
          backupRoot={backupRoot}
          onClose={() => setModal(null)}
          onConfirm={() => confirmBackup(modal.mode || "updated", modal.repoIds || [])}
          mode={modal.mode || "updated"}
          pending={isPending(`backup:${modal.mode || "updated"}`)}
          language={language}
          t={t}
        />
      )}

      {modal?.type === "github-account-token" && (
        <GitHubAccountTokenModal
          onClose={() => setModal(null)}
          onSaveToken={saveGithubAccountToken}
          pending={isPending("githubSaveToken")}
          t={t}
        />
      )}

      {modal?.type === "skill-conflict" && activeSkillConflict && (
        <SkillUpdateConflictModal
          conflict={activeSkillConflict}
          skill={skills.find((item) => item.id === activeSkillConflict.skillId)}
          onClose={() => setModal(null)}
          onOpenFolder={openActiveSkillConflictFolder}
          onVerify={verifyActiveSkillConflict}
          onConfirm={confirmActiveSkillConflict}
          pendingAction={skillConflictPendingAction}
          t={t}
        />
      )}

      {modal?.type === "delete-skill" && (
        <DeleteSkillModal
          skill={skills.find((item) => item.id === modal.skillId)}
          onClose={() => setModal(null)}
          onConfirm={confirmDeleteSkill}
          isPending={isPending}
          t={t}
        />
      )}

      {modal?.type === "settings" && (
        <PreferencesModal onClose={() => setModal(null)} {...settingsProps} />
      )}

      {modal?.type === "browser-choice" && (
        <BrowserChoiceModal
          browsers={modal.browsers || []}
          url={modal.url}
          onClose={() => setModal(null)}
          onOpen={async (mode, browserId) => {
            const url = modal.url;
            setModal(null);
            await openGithubUrl(url, mode, browserId);
          }}
          onCopy={copyUrl}
          t={t}
        />
      )}

      {modal?.type === "github-preview" && (
        <GithubPreviewModal
          url={modal.url}
          onClose={() => setModal(null)}
          onCopy={copyUrl}
          onOpenExternal={openGithubUrl}
          onChooseBrowser={chooseBrowserForUrl}
          t={t}
        />
      )}

      <div aria-live="polite" aria-atomic="true" className="toast-region">
        {toast && <div className="toast" role="status">{toast}</div>}
      </div>
    </main>
  );
}


type ToolbarProps = {
  activeTab: string;
  search: string;
  setSearch: Dispatch<SetStateAction<string>>;
  repoContentSearch: string;
  setRepoContentSearch: Dispatch<SetStateAction<string>>;
  skillSearch: string;
  setSkillSearch: Dispatch<SetStateAction<string>>;
  skillContentSearch: string;
  setSkillContentSearch: Dispatch<SetStateAction<string>>;
  pluginSearch: string;
  setPluginSearch: Dispatch<SetStateAction<string>>;
  pluginContentSearch: string;
  setPluginContentSearch: Dispatch<SetStateAction<string>>;
  checkAllRepos: () => void | Promise<void>;
  setModal: Dispatch<SetStateAction<AppModal | null>>;
  openAddRepoModal: () => void;
  selectedRows: string[];
  currentRepositoryPageIds: string[];
  clearSelectedRows: () => void;
  repositories: UiRepository[];
  skills: UiSkill[];
  plugins: UiPlugin[];
  tasks: UiTask[];
  scanLocalSkills: () => void | Promise<void>;
  addLocalRepositoryFromPicker: () => void | Promise<void>;
  isPending: (key: string) => boolean;
  language: string;
  githubRateLimitHelp: string;
  t: Translate;
};

function Toolbar({
  activeTab,
  search,
  setSearch,
  repoContentSearch,
  setRepoContentSearch,
  skillSearch,
  setSkillSearch,
  skillContentSearch,
  setSkillContentSearch,
  pluginSearch,
  setPluginSearch,
  pluginContentSearch,
  setPluginContentSearch,
  checkAllRepos,
  setModal,
  openAddRepoModal,
  selectedRows,
  currentRepositoryPageIds,
  clearSelectedRows,
  repositories,
  skills,
  plugins,
  tasks,
  scanLocalSkills,
  addLocalRepositoryFromPicker,
  isPending,
  language,
  githubRateLimitHelp,
  t,
}: ToolbarProps) {
  const titleKey = navItems.find((item) => item.id === activeTab)?.labelKey || "nav.repositories";
  const needsBackup = repositories.filter(needsRepositoryBackup).length;
  const selectedRepositories = repositories.filter((repo) => selectedRows.includes(repo.id) && isRepositorySelectable(repo));
  const selectedBackupableRepositories = selectedRepositories.filter(isRepositoryBackupEligible);
  const currentRepositoryPageIdSet = new Set(currentRepositoryPageIds);
  const otherPageSelectedCount = selectedRepositories.filter(
    (repository) => !currentRepositoryPageIdSet.has(repository.id),
  ).length;
  const updatedSkills = skills.filter((skill) =>
    ["update-available", "update-conflict", "local-modified", "source-unavailable"].includes(skill.status),
  ).length;
  const detectedPlugins = plugins.filter((plugin) => plugin.status === "detected").length;
  const failedTasks = tasks.filter((task) => ["failed", "interrupted", "partial-success"].includes(task.status)).length;

  return (
    <header className="toolbar">
      {activeTab === "repositories" && (
        <div className="toolbar-group">
          <span className="control-with-help">
            <Button
              onClick={checkAllRepos}
              pending={isPending("checkAllRepos")}
              pendingLabel={t("checking")}
            >
              {t("checkAll")}
            </Button>
            <HelpTip label={t("help")} text={githubRateLimitHelp} />
          </span>
          <Button onClick={() => setModal({ type: "backup", mode: "updated" })} disabled={!needsBackup}>
            {t("backupUpdated")}
          </Button>
          <RepositorySelectionActions
            onBackup={() =>
              setModal({
                type: "backup",
                mode: "selected",
                repoIds: selectedBackupableRepositories.map((repository) => repository.id),
              })
            }
            onClear={clearSelectedRows}
            otherPageCount={otherPageSelectedCount}
            selectedCount={selectedRepositories.length}
            backupCount={selectedBackupableRepositories.length}
            t={t}
          />
          <Button variant="primary" onClick={openAddRepoModal}>
            {t("addRepository")}
          </Button>
        </div>
      )}
      {activeTab === "skills" && (
        <div className="toolbar-group">
          <span className="control-with-help">
            <Button
              onClick={checkAllRepos}
              pending={isPending("checkAllRepos")}
              pendingLabel={t("checking")}
            >
              {t("rescanSources")}
            </Button>
            <HelpTip label={t("help")} text={githubRateLimitHelp} />
          </span>
          <Button
            onClick={scanLocalSkills}
            pending={isPending("scanLocalSkills")}
            pendingLabel={t("scanning")}
          >
            {t("scanLocalSkills")}
          </Button>
          <Button
            onClick={addLocalRepositoryFromPicker}
            pending={isPending("addLocalRepository")}
            pendingLabel={t("adding")}
          >
            {t("addLocalRepository")}
          </Button>
          <Button onClick={openAddRepoModal}>{t("addRepository")}</Button>
        </div>
      )}
      {activeTab === "plugins" && (
        <div className="toolbar-group">
          <span className="control-with-help">
            <Button
              onClick={checkAllRepos}
              pending={isPending("checkAllRepos")}
              pendingLabel={t("checking")}
            >
              {t("rescanSources")}
            </Button>
            <HelpTip label={t("help")} text={githubRateLimitHelp} />
          </span>
        </div>
      )}
      {activeTab === "tasks" && (
        <div className="toolbar-group muted-toolbar">
          <span>{t("taskAudit")}</span>
        </div>
      )}
      {activeTab === "settings" && <div className="toolbar-group muted-toolbar" />}
      <div className="toolbar-meta">
        {activeTab !== "settings" && <span>{t(titleKey)}</span>}
        {activeTab === "repositories" && <span>{needsBackup} {t("needBackup")}</span>}
        {activeTab === "skills" && (
          <span>
            {isPending("scanLocalSkills") ? t("scanning") : `${updatedSkills} ${t("updateAvailable")}`}
          </span>
        )}
        {activeTab === "plugins" && <span>{detectedPlugins} {t("pluginInstallEntries")}</span>}
        {activeTab === "tasks" && <span>{failedTasks} {t("failed")}</span>}
      </div>
      {activeTab === "repositories" && (
        <div className="toolbar-searches">
          <label className="search-field">
            <span>{t("search")}</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("searchRepositoryNames")}
            />
          </label>
          <label className="search-field">
            <span>{t("search")}</span>
            <input
              value={repoContentSearch}
              onChange={(event) => setRepoContentSearch(event.target.value)}
              placeholder={t("searchNotesReadme")}
            />
          </label>
        </div>
      )}
      {activeTab === "skills" && (
        <div className="toolbar-searches">
          <label className="search-field">
            <span>{t("search")}</span>
            <input
              value={skillSearch}
              onChange={(event) => setSkillSearch(event.target.value)}
              placeholder={t("searchSkillNames")}
            />
          </label>
          <label className="search-field">
            <span>{t("search")}</span>
            <input
              value={skillContentSearch}
              onChange={(event) => setSkillContentSearch(event.target.value)}
              placeholder={t("searchSkillContent")}
            />
          </label>
        </div>
      )}
      {activeTab === "plugins" && (
        <div className="toolbar-searches">
          <label className="search-field">
            <span>{t("search")}</span>
            <input
              value={pluginSearch}
              onChange={(event) => setPluginSearch(event.target.value)}
              placeholder={t("searchPluginNames")}
            />
          </label>
          <label className="search-field">
            <span>{t("search")}</span>
            <input
              value={pluginContentSearch}
              onChange={(event) => setPluginContentSearch(event.target.value)}
              placeholder={t("searchNotesPluginExcerpt")}
            />
          </label>
        </div>
      )}
    </header>
  );
}

export function RepositoriesView({
  draftNotes,
  draftBlocked,
  repos,
  selectedRepo,
  selectedRows,
  selectionState,
  selectAllFiltered,
  toggleRow,
  setSelectedRepoId,
  setInspectorRepoId,
  repoFilter,
  setRepoFilter,
  repoSort,
  setRepoSort,
  setModal,
  openAddRepoModal,
  hasRepositories,
  page = 1,
  pageSize = 15,
  totalItems = repos.length,
  allItemsTotal = totalItems,
  totalPages = 1,
  onPageChange = () => {},
  onPageSizeChange = () => {},
  language,
  t,
}: RepositoriesViewProps) {
  const filters = [
    ["all", t("all")],
    ["skill", t("skillRepos")],
    ["generic", t("generic")],
    ["updated", t("updated")],
    ["never", t("neverBacked")],
    ["failed", t("checkFailed")],
    ["excluded", t("backupExcluded")],
  ];
  const rangeStart = totalItems === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = totalItems === 0 ? 0 : Math.min(totalItems, page * pageSize);
  const filteredSuffix = totalItems === allItemsTotal
    ? ""
    : formatCopy(t("paginationFilteredSuffix"), { total: allItemsTotal });

  function toggleSort(key: RepositorySort["key"]) {
    setRepoSort((current) => ({
      key,
      direction: current.key === key && current.direction === "asc" ? "desc" : "asc",
    }));
  }

  return (
    <section className="main-pane has-pagination">
      <div className="pane-header">
        <div>
          <div className="ds-title">
            <h1>{t("repositoriesTitle")}</h1>
            {draftNotes && <DeepSeekTrigger blocked={draftBlocked} language={language}
              empty={!repos.length} onClick={draftNotes} />}
          </div>
          <p>{t("repositoriesSubtitle")}</p>
        </div>
        <div className="segmented" role="group" aria-label={t("repositoriesTitle")}>
          {filters.map(([id, label]) => (
            <button
              aria-pressed={repoFilter === id}
              className={repoFilter === id ? "selected" : ""}
              key={id}
              onClick={() => setRepoFilter(id)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="table-frame">
        {repos.length ? (
          <table className="data-table repositories-table">
            <thead>
              <tr>
                <th className="select-cell">
                  <RepositorySelectAll
                    label={t("selectAllFilteredRepositories")}
                    state={selectionState}
                    onChange={selectAllFiltered}
                  />
                </th>
                <th>
                  <button className="table-sort-button" onClick={() => toggleSort("name")} type="button">
                    {t("repository")}{sortIndicator(repoSort.key === "name", repoSort.direction)}
                  </button>
                </th>
                <th>{t("type")}</th>
                <th>
                  <button className="table-sort-button" onClick={() => toggleSort("addedAt")} type="button">
                    {t("addedAt")}{sortIndicator(repoSort.key === "addedAt", repoSort.direction)}
                  </button>
                </th>
                <th>{t("ref")}</th>
                <th>{t("skills")}</th>
                <th>{t("remoteSha")}</th>
                <th>{t("lastBackup")}</th>
                <th>{t("checkStatusLabel")}</th>
                <th>{t("backupStatus")}</th>
                <th>{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {repos.map((repo) => {
                const repoName = displayRepoName(repo.name, language);
                const rowActive = selectedRepo?.id === repo.id;
                const rowChecked = selectedRows.includes(repo.id);
                const remoteSha = displayValue(repo.remoteSha, language);
                const lastBackupSha = displayValue(repo.lastBackupSha, language);
                return (
                  <tr
                    aria-selected={rowActive}
                    className={`${rowActive ? "active-row" : ""} ${rowChecked ? "checked-row" : ""}`.trim()}
                    data-repository-id={repo.id}
                    key={repo.id}
                    onClick={() => {
                      setSelectedRepoId(repo.id);
                      setInspectorRepoId(repo.id);
                    }}
                  >
                    <td className="select-cell" onClick={(event) => event.stopPropagation()}>
                      <input
                        aria-label={`${t("repository")}: ${repoName}`}
                        checked={rowChecked}
                        disabled={!isRepositorySelectable(repo)}
                        onChange={() => toggleRow(repo.id)}
                        type="checkbox"
                      />
                    </td>
                    <td title={repoName}>
                      <strong>{repoName}</strong>
                      {repo.note && <span className="subtext note-preview">{repo.note}</span>}
                    </td>
                    <td>
                      <Tag value={repo.type} language={language} />
                    </td>
                    <td className="mono">{repo.addedAt || "-"}</td>
                    <td>{repo.ref}</td>
                    <td>{repo.skills}</td>
                    <td className="mono" title={remoteSha}>{remoteSha}</td>
                    <td className="mono" title={lastBackupSha}>{lastBackupSha}</td>
                    <td>
                      <Tag value={repo.checkStatus || "unknown"} language={language} />
                    </td>
                    <td>
                      <Tag value={repo.backupEnabled ? repo.backupStatus : "backup-excluded"} language={language} />
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          aria-label={`${t("backup")}: ${repoName}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelectedRepoId(repo.id);
                            setModal({ type: "backup", mode: "selected", repoIds: [repo.id] });
                          }}
                          disabled={!isRepositoryBackupEligible(repo)}
                          title={`${t("backup")}: ${repoName}`}
                          type="button"
                        >
                          {t("backup")}
                        </button>
                        <button
                          aria-label={`${t("more")}: ${repoName}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelectedRepoId(repo.id);
                            setInspectorRepoId(repo.id);
                          }}
                          title={`${t("more")}: ${repoName}`}
                          type="button"
                        >
                          {t("more")}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <EmptyState
            title={hasRepositories ? t("noFilteredRepositoriesTitle") : t("firstRepositoryTitle")}
            body={hasRepositories ? t("noFilteredRepositoriesText") : t("firstRepositoryText")}
            actionLabel={t("addRepository")}
            onAction={openAddRepoModal}
          />
        )}
      </div>
      <div className="table-pagination" data-testid="repository-pagination">
        <span className="pagination-summary">
          {formatCopy(t("paginationRange"), {
            start: rangeStart,
            end: rangeEnd,
            filtered: totalItems,
          })}
          {filteredSuffix}
          <span className="pagination-page">
            {formatCopy(t("paginationPage"), { page, pages: totalPages })}
          </span>
        </span>
        <label className="page-size-control">
          <span>{t("pageSize")}</span>
          <select
            aria-label={t("pageSize")}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
            value={pageSize}
          >
            {REPOSITORY_PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <div className="pagination-actions">
          <Button
            aria-label={t("firstPage")}
            disabled={page <= 1}
            onClick={() => onPageChange(1)}
          >
            {t("firstPage")}
          </Button>
          <Button
            aria-label={t("previousPage")}
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            {t("previousPage")}
          </Button>
          <Button
            aria-label={t("nextPage")}
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            {t("nextPage")}
          </Button>
          <Button
            aria-label={t("lastPage")}
            disabled={page >= totalPages}
            onClick={() => onPageChange(totalPages)}
          >
            {t("lastPage")}
          </Button>
        </div>
      </div>
    </section>
  );
}

type InspectorProps = {
  singleAction?: ReactNode;
  onNoteDirty: (dirty: boolean) => void;
  repo: UiRepository;
  setActiveTab: (tab: string) => void | Promise<void>;
  setModal: Dispatch<SetStateAction<AppModal | null>>;
  onClose: () => void;
  openBackupFolder: (repositoryId?: string) => void | Promise<void>;
  openGithubUrl: (url: string, mode?: string, browserId?: string) => void | Promise<void>;
  chooseBrowserForUrl: (url: string) => void | Promise<void>;
  copyUrl: (url: string) => void | Promise<void>;
  openPluginDetail: (plugin: SkillPluginReference) => void;
  onSaveNote: (repo: UiRepository, note: string) => void | Promise<void>;
  onSetBackupEnabled: (repo: UiRepository, enabled: boolean) => void | Promise<void>;
  isPending: (key: string) => boolean;
  language: string;
  t: Translate;
};

function Inspector({
  onNoteDirty,
  singleAction,
  repo,
  setActiveTab,
  setModal,
  onClose,
  openBackupFolder,
  openGithubUrl,
  chooseBrowserForUrl,
  copyUrl,
  openPluginDetail,
  onSaveNote,
  onSetBackupEnabled,
  isPending,
  language,
  t,
}: InspectorProps) {
  const recognizedSkills = repo.recognizedSkills || [];
  const repoUrl = repo.url;
  const [readmeOpen, setReadmeOpen] = useState(false);
  const [readme, setReadme] = useState<RepositoryReadme | null>(null);
  const [readmeLoading, setReadmeLoading] = useState(false);
  const [readmeError, setReadmeError] = useState("");
  const [noteDraft, setNoteDraft] = useState(repo.note || "");
  const hasManifest =
    repo.lastBackupSha &&
    !["none", "unknown"].includes(repo.lastBackupSha) &&
    repo.backupPath &&
    repo.backupPath !== "Unavailable";
  const zipPath = hasManifest
    ? `${repo.backupPath}/${repo.ref}-${repo.lastBackupSha}.zip`
    : "";
  const manifestPath = hasManifest ? `${repo.backupPath}/manifest.json` : "";

  useEffect(() => {
    setReadmeOpen(false);
    setReadme(null);
    setReadmeError("");
    setNoteDraft(repo.note || "");
  }, [repo.id]);

  useEffect(() => {
    setNoteDraft(repo.note || "");
  }, [repo.note]);

  async function loadReadme() {
    setReadmeOpen(true);
    if (readme || readmeLoading) return;
    setReadmeError("");
    setReadmeLoading(true);
    try {
      const nextReadme = await api.getRepositoryReadme(repo.id);
      setReadme(nextReadme);
    } catch (error: unknown) {
      setReadmeError(errorMessage(error, t("readmeUnavailable")));
    } finally {
      setReadmeLoading(false);
    }
  }

  return (
    <aside className="inspector">
      <header className="inspector-title">
        <div>
          <h2>{displayRepoName(repo.name, language)}</h2>
          <Tag value={repo.type} language={language} />
        </div>
        <button className="icon-button" onClick={onClose} type="button" aria-label={t("close")}>
          x
        </button>
      </header>

      <Section title={t("source")}>
        <Detail label={repo.sourceType === "local" ? t("localSource") : t("sourceUrl")} value={repo.localPath || repo.url} link={repo.sourceType !== "local"} />
        <Detail label={t("defaultBranch")} value={repo.branch} />
        <Detail label={t("remoteRevision")} value={displayValue(repo.remoteSha, language)} mono />
        <div className="inline-action-row">
          <Button onClick={loadReadme}>{readmeOpen ? t("refreshReadme") : t("viewReadme")}</Button>
        </div>
        {readmeOpen && (
          <div className="markdown-preview-block">
            {readmeLoading && <p className="empty-note">{t("loading")}</p>}
            {readmeError && <p className="empty-note error-note">{readmeError}</p>}
            {readme && (
              <>
                <div className="preview-meta mono">{readme.sourcePath}</div>
                <pre>{readme.readme}</pre>
              </>
            )}
          </div>
        )}
      </Section>

      <Section title={t("backupSnapshot")}>
        {repo.sourceType === "github" && <>
          <label className="checkbox-row">
            <input type="checkbox" checked={repo.backupEnabled}
              disabled={isPending(`backup-preference:${repo.id}`)}
              onChange={(event) => onSetBackupEnabled(repo, event.target.checked)} />
            <span>{t("backupAllowed")}</span>
          </label>
          <p className="empty-note">{t("backupPreferenceHelp")}</p>
        </>}

        <Detail label={t("lastBackupSha")} value={displayValue(repo.lastBackupSha, language)} mono />
        <Detail label={t("remoteSha")} value={displayValue(repo.remoteSha, language)} mono />
        <Detail label={t("checkStatusLabel")} value={<Tag value={repo.checkStatus || "unknown"} language={language} />} />
        <Detail
          label={t("backupStatus")}
          value={<Tag value={repo.backupEnabled ? repo.backupStatus : "backup-excluded"} language={language} />}
        />
        <Detail label={t("backupPath")} value={displayValue(repo.backupPath, language)} />
        <Detail label={t("snapshotTime")} value={displayValue(repo.snapshotTime, language)} />
      </Section>

      <Section title={`${t("recognizedSkills")} (${recognizedSkills.length})`}>
        {recognizedSkills.length ? (
          <div className="skill-list-mini">
            {recognizedSkills.map((skill, index) => (
              <div className="mini-skill" key={`${repo.id}:${skill.id || skill.path || `${skill.name}:${skill.version}:${index}`}`}>
                <span className="health-dot" />
                <span>{skill.name}</span>
                <code>{skill.version}</code>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty-note">{t("noSkillsFound")}</p>
        )}
        <Button variant="wide" onClick={() => setActiveTab("skills")}>
          {t("openSkillsManager")}
        </Button>
      </Section>

      <Section title={t("note")}>
        <NoteEditor
          singleAction={singleAction}
          onDirty={onNoteDirty}
          savedNote={repo.note || ""}
          actionKey={`note:repository:${repo.id}`}
          isPending={isPending}
          note={noteDraft}
          onChange={setNoteDraft}
          onClear={() => {
            setNoteDraft("");
            onSaveNote(repo, "");
          }}
          onSave={() => onSaveNote(repo, noteDraft)}
          t={t}
        />
      </Section>

      <Section title={`${t("recognizedPlugins")} (${(repo.recognizedPlugins || []).length})`}>
        {(repo.recognizedPlugins || []).length ? (
          <div className="skill-list-mini">
            {(repo.recognizedPlugins || []).map((plugin) => (
              <button
                className="mini-skill mini-skill-button"
                key={plugin.id}
                onClick={() => openPluginDetail(plugin)}
                type="button"
              >
                <span className="health-dot" />
                <span>{plugin.name}</span>
                <code>{statusLabel(plugin.kind, language)}</code>
              </button>
            ))}
          </div>
        ) : (
          <p className="empty-note">{t("noPluginsFound")}</p>
        )}
        <Button variant="wide" onClick={() => setActiveTab("plugins")}>
          {t("openPluginsManager")}
        </Button>
      </Section>

      <Section title={t("quickActions")}>
        <div className="action-grid">
          <Button onClick={() => setModal({ type: "backup", mode: "selected", repoIds: [repo.id] })} disabled={!isRepositoryBackupEligible(repo)}>
            {t("backupNow")}
          </Button>
          <Button onClick={() => openBackupFolder(repo.id)} disabled={!hasManifest}>{t("openBackupFolder")}</Button>
          {repo.sourceType !== "local" && repoUrl && (
            <Button onClick={() => openGithubUrl(repoUrl, "embedded")}>{t("viewGithub")}</Button>
          )}
          {repo.sourceType !== "local" && repoUrl && (
            <Button onClick={() => chooseBrowserForUrl(repoUrl)}>{t("chooseBrowser")}</Button>
          )}
          <Button onClick={() => setActiveTab("skills")}>{t("openSkillsManager")}</Button>
          {repo.sourceType !== "local" && repoUrl && (
            <Button onClick={() => copyUrl(repoUrl)}>{t("copyLink")}</Button>
          )}
          <Button className="full" onClick={() => setActiveTab("tasks")}>
            {t("backupHistory")}
          </Button>
        </div>
      </Section>

      <Section title={t("backupAudit")}>
        {hasManifest ? (
          <div className="manifest-summary">
            <Detail label={t("latestManifest")} value={repo.snapshotTime} />
            <Detail label={t("zipPath")} value={zipPath} mono />
            <Detail label={t("sha256")} value={manifestShaPreview(repo.lastBackupSha)} mono />
            <Detail label={t("manifestPath")} value={manifestPath} mono />
          </div>
        ) : (
          <p className="empty-note">{t("noManifest")}</p>
        )}
      </Section>
    </aside>
  );
}

type SectionProps = {
  title: ReactNode;
  children: ReactNode;
};

function Section({ title, children }: SectionProps) {
  return (
    <section className="inspector-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

type DetailProps = {
  label: ReactNode;
  value: ReactNode;
  mono?: boolean;
  link?: boolean;
};

function Detail({ label, value, mono, link }: DetailProps) {
  return (
    <div className="detail-row">
      <span>{label}</span>
      {typeof value === "string" ? (
        <strong className={mono ? "mono" : ""}>{link ? <a href="#source">{value}</a> : value}</strong>
      ) : (
        <strong>{value}</strong>
      )}
    </div>
  );
}

type NoteEditorProps = {
  singleAction?: ReactNode;
  onDirty: (dirty: boolean) => void;
  savedNote: string;
  actionKey: string;
  isPending: (key: string) => boolean;
  note: string;
  onChange: (note: string) => void;
  onClear: () => void | Promise<void>;
  onSave: () => void | Promise<void>;
  t: Translate;
};

function NoteEditor({ actionKey, isPending, note, onChange, onClear, onSave, t, onDirty, savedNote, singleAction }: NoteEditorProps) {
  const dirty = note !== savedNote;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  const pending = isPending(actionKey);
  return (
    <div className="note-editor">
      <textarea
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("notePlaceholder")}
        value={note}
      />
      <div className="inline-action-row">
        <Button disabled={pending} onClick={onSave} variant="primary">
          {pending ? t("saving") : t("saveNote")}
        </Button>
        <Button disabled={!note || pending} onClick={onClear}>
          {t("clearNote")}
        </Button>
        {singleAction}
      </div>
    </div>
  );
}

export function SkillsView({
  links,
  hidden,
  draftNotes,
  draftBlocked,
  skills,
  skillFilter,
  setSkillFilter,
  skillSort,
  setSkillSort,
  skillRepoQuery,
  setSkillRepoQuery,
  handleSkillAction,
  openSkillConflict,
  openSkillDetail,
  setActiveTab,
  setSelectedRepoId,
  setInspectorRepoId,
  setModal,
  restoreSkill,
  repositories,
  availableSyncTargets,
  hasSkills,
  hasInspector,
  selectedSkillId,
  isPending,
  language,
  t,
}: SkillsViewProps) {
  const filters = [
    ["all", t("all")],
    ["not-installed", t("notInstalled")],
    ["installed-latest", t("latest")],
    ["installed-customized", t("installedCustomized")],
    ["update-available", t("updateAvailable")],
    ["update-conflict", t("updateConflict")],
    ["local-modified", t("localModified")],
    ["source-unavailable", t("sourceUnavailable")],
    ["deleted", t("deletedSkills")],
  ];

  function toggleSort(key: SkillSort["key"]) {
    setSkillSort((current) => ({
      key,
      direction: current.key === key && current.direction === "asc" ? "desc" : "asc",
    }));
  }

  function jumpToRepo(skill: UiSkill) {
    const repo = repositories.find((item) => displayRepoName(item.name, language) === displayRepoName(skill.repo, language));
    if (repo) {
      setSelectedRepoId(repo.id);
      setInspectorRepoId(repo.id);
    }
    setActiveTab("repositories");
  }

  function skillPrimaryAction(skill: UiSkill): {
    label: string;
    disabled: boolean;
    handler: (() => void | Promise<void>) | null;
  } {
    if (skill.status === "deleted") {
      return {
        label: t("restoreSkill"),
        disabled: !skill.canRestore,
        handler: () => restoreSkill(skill.id),
      };
    }
    if (["installed-latest", "installed-customized"].includes(skill.status)) {
      return { label: t("noActionNeeded"), disabled: true, handler: null };
    }
    if (skill.status === "update-conflict") {
      return {
        label: t("handleConflict"),
        disabled: false,
        handler: () => openSkillConflict(skill),
      };
    }
    if (skill.status === "source-unavailable") {
      return { label: t("recheckSource"), disabled: false, handler: () => jumpToRepo(skill) };
    }
    return {
      label: skill.installed ? t("update") : t("install"),
      disabled: false,
      handler: () => handleSkillAction(skill),
    };
  }

  return (
    <section hidden={hidden} className={`main-pane has-subfilter skills-main ${hasInspector ? "" : "single"}`}>
      <div className="pane-header">
        <div>
          <div className="ds-title">
            <h1>{t("skillsTitle")}</h1>
            {draftNotes && <DeepSeekTrigger blocked={draftBlocked} language={language}
              empty={!skills.length} onClick={draftNotes} />}
          </div>
          <p>{t("skillsSubtitle")}</p>
        </div>
        <div className="segmented" role="group" aria-label={t("skillsTitle")}>
          {filters.map(([id, label]) => (
            <button
              aria-pressed={skillFilter === id}
              className={skillFilter === id ? "selected" : ""}
              key={id}
              onClick={() => setSkillFilter(id)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="skill-source-filter">
        <label className="mini-search-field">
          <span>{t("sourceRepositoryFilter")}</span>
          <input
            value={skillRepoQuery}
            onChange={(event) => setSkillRepoQuery(event.target.value)}
            placeholder={t("searchRepository")}
          />
        </label>
      </div>

      <div className="table-frame">
        {skills.length ? (
          <table className="data-table skills-table">
            <thead>
              <tr>
                <th>
                  <button className="table-sort-button" onClick={() => toggleSort("name")} type="button">
                    {t("skill")}{sortIndicator(skillSort.key === "name", skillSort.direction)}
                  </button>
                </th>
                <th>{t("source")}</th>
                <th>{t("sourceRepository")}</th>
                <th>
                  <button className="table-sort-button" onClick={() => toggleSort("createdAt")} type="button">
                    {t("createdAt")}{sortIndicator(skillSort.key === "createdAt", skillSort.direction)}
                  </button>
                </th>
                <th>{t("path")}</th>
                <th>{t("version")}</th>
                <th>{t("status")}</th>
                <th>{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {skills.map((skill) => {
                const primaryAction = skillPrimaryAction(skill);
                return (
                  <tr
                    className={skill.id === selectedSkillId ? "active-row" : ""}
                    key={skill.id}
                    onClick={() => openSkillDetail(skill)}
                  >
                    <td>
                      <strong>{skill.name}</strong>
                      <span className="subtext">{skillDescription(skill, language)}</span>
                      {skill.note && <span className="subtext note-preview">{skill.note}</span>}
                      {links && <SkillLinkControls skill={skill} control={links}
                        disabled={isPending(`skillAction:${skill.id}`) || isPending(`deleteSkill:${skill.id}`)} />}
                      {skill.resolvedSyncTargets?.some(copyTarget) && <span className="subtext">
                        {t("syncTargets")}: {syncTargetSummary(skill.resolvedSyncTargets.filter(copyTarget), availableSyncTargets, language)}
                      </span>}
                    </td>
                    <td>
                      <Tag value={sourceLabel(skill, language)} tone="source-chip" language={language} />
                    </td>
                    <td className="source-repo-cell" title={displayRepoName(skill.repo, language)}>
                      {displayRepoName(skill.repo, language)}
                    </td>
                    <td className="mono">{skill.createdAt || "-"}</td>
                    <td className="mono" title={skill.path}>{skill.path}</td>
                    <td className="mono" title={versionSummary(skill, language)}>{versionSummary(skill, language)}</td>
                    <td>
                      <Tag value={skill.status} language={language} />
                    </td>
                    <td onClick={(event) => event.stopPropagation()}>
                      <div className="row-actions">
                        <button
                          aria-label={`${primaryAction.label}: ${skill.name}`}
                          disabled={
                            primaryAction.disabled || links?.pending.has(skill.id) ||
                            isPending(`skillAction:${skill.id}`) ||
                            isPending(`restoreSkill:${skill.id}`)
                          }
                          onClick={primaryAction.handler || undefined}
                          title={`${primaryAction.label}: ${skill.name}`}
                          type="button"
                        >
                          {isPending(`skillAction:${skill.id}`)
                            ? skill.installed
                              ? t("updating")
                              : t("installing")
                            : isPending(`restoreSkill:${skill.id}`)
                              ? t("restoring")
                              : primaryAction.label}
                        </button>
                        <button
                          aria-label={`${t("source")}: ${skill.name}`}
                          onClick={() => jumpToRepo(skill)}
                          title={`${t("source")}: ${skill.name}`}
                          type="button"
                        >
                          {t("source")}
                        </button>
                        {skill.canDelete && (
                          <button
                            aria-label={`${t("deleteSkill")}: ${skill.name}`}
                            disabled={links?.pending.has(skill.id) || isPending(`deleteSkill:${skill.id}`)}
                            onClick={() => setModal({ type: "delete-skill", skillId: skill.id })}
                            title={`${t("deleteSkill")}: ${skill.name}`}
                            type="button"
                          >
                            {isPending(`deleteSkill:${skill.id}`) ? t("deleting") : t("deleteSkill")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <EmptyState
            title={hasSkills ? t("noFilteredSkillsTitle") : t("firstSkillTitle")}
            body={hasSkills ? t("noFilteredSkillsText") : t("firstSkillText")}
            actionLabel={t("rescanSources")}
            onAction={() => setActiveTab("repositories")}
          />
        )}
      </div>
    </section>
  );
}

function SkillInspector({
  links,
  onNoteDirty,
  singleAction,
  skill,
  detail,
  loading,
  error,
  onClose,
  setActiveTab,
  setSelectedRepoId,
  setInspectorRepoId,
  repositories,
  availableSyncTargets,
  defaultSyncTargets,
  updateSkillSyncTargets,
  openSkillConflict,
  recheckSkillConflict,
  openSkillFolder,
  isPending,
  openPluginDetail,
  onSaveNote,
  language,
  t,
}: SkillInspectorProps) {
  const activeDetail = detail || skill;
  const syncMode = activeDetail.syncTargetsMode || "inherit";
  const customTargets = (activeDetail.syncTargets || []).filter(copyTarget);
  const resolvedTargets = syncMode === "custom" ? customTargets : defaultSyncTargets;
  const publishedTargets = (activeDetail.publishedTargets || skill.publishedTargets || []).filter(copyTarget);
  const syncPending = isPending?.(`syncTargets:${skill.id}`);
  const [noteDraft, setNoteDraft] = useState(activeDetail.note || "");

  useEffect(() => {
    setNoteDraft(activeDetail.note || "");
  }, [activeDetail.id, activeDetail.note]);
  function jumpToRepo() {
    const repo = repositories.find(
      (item) => displayRepoName(item.name, language) === displayRepoName(skill.repo, language),
    );
    if (repo) {
      setSelectedRepoId(repo.id);
      setInspectorRepoId(repo.id);
    }
    setActiveTab("repositories");
  }

  function setSyncMode(nextMode: "inherit" | "custom") {
    const nextTargets = nextMode === "custom" ? resolvedTargets : defaultSyncTargets;
    updateSkillSyncTargets(skill.id, nextMode, nextTargets);
  }

  function toggleCustomTarget(targetId: string, checked: boolean) {
    const nextTargets = checked
      ? [...customTargets, targetId]
      : customTargets.filter((id) => id !== targetId);
    updateSkillSyncTargets(skill.id, "custom", nextTargets);
  }

  return (
    <aside className="inspector skill-inspector">
      <header className="inspector-title">
        <div>
          <h2>{skill.name}</h2>
          <Tag value={skill.status} language={language} />
        </div>
        <button className="icon-button" onClick={onClose} type="button" aria-label={t("close")}>
          x
        </button>
      </header>

      {skill.status === "update-conflict" && (
        <SkillConflictNotice
          onOpen={() => openSkillConflict(skill)}
          onOpenFolder={() => openSkillFolder(skill.id)}
          onRecheck={() => recheckSkillConflict(skill)}
          skill={skill}
          t={t}
        />
      )}

      <Section title={t("skillOverview")}>
        <Detail label={t("source")} value={sourceLabel(skill, language)} />
        <Detail label={t("sourceRepository")} value={displayRepoName(skill.repo, language)} />
        <Detail label={t("path")} value={skill.path} mono />
        <Detail label={t("version")} value={versionSummary(skill, language)} mono />
        <Detail label={t("localSource")} value={displayValue(skill.installPath || skill.localPath || "unknown", language)} />
        <Detail label={t("publishedTargets")} value={syncTargetSummary(publishedTargets, availableSyncTargets, language)} />
        <div className="inline-action-row">
          <Button onClick={jumpToRepo}>{t("source")}</Button>
        </div>
      </Section>

      {links && skill.status !== "deleted" && <Section title={language === "zh" ? "工具链接" : "Tool links"}>
        <SkillLinkControls skill={skill} control={links}
          disabled={isPending(`skillAction:${skill.id}`) || isPending(`deleteSkill:${skill.id}`)} />
      </Section>}
      <Section title={t("syncTargets")}>
        <div className="segmented compact-segmented" role="group" aria-label={t("syncTargets")}>
          <button
            aria-pressed={syncMode !== "custom"}
            className={syncMode !== "custom" ? "selected" : ""}
            disabled={syncPending}
            onClick={() => setSyncMode("inherit")}
            type="button"
          >
            {t("inheritDefaults")}
          </button>
          <button
            aria-pressed={syncMode === "custom"}
            className={syncMode === "custom" ? "selected" : ""}
            disabled={syncPending}
            onClick={() => setSyncMode("custom")}
            type="button"
          >
            {t("customTargets")}
          </button>
        </div>
        <p className="detail-copy">
          {syncMode === "custom" ? t("syncTargetsCustom") : t("syncTargetsInherited")}:{" "}
          {syncTargetSummary(resolvedTargets, availableSyncTargets, language)}
        </p>
        <p className="detail-copy muted-copy">{t("skillCustomTargetsHelp")}</p>
        <div className="target-toggle-grid compact-target-grid">
          {availableSyncTargets.map((target) => {
            const checked = (syncMode === "custom" ? customTargets : defaultSyncTargets).includes(target.id);
            return (
              <label className="check-pill" key={target.id} title={target.path}>
                <input
                  checked={checked}
                  disabled={syncPending || syncMode !== "custom"}
                  onChange={(event) => toggleCustomTarget(target.id, event.target.checked)}
                  type="checkbox"
                />
                <span>{target.label}</span>
              </label>
            );
          })}
        </div>
      </Section>

      <Section title={t("description")}>
        <p className="detail-copy">{skillDescription(activeDetail, language) || t("noDescription")}</p>
      </Section>

      <Section title={t("note")}>
        <NoteEditor
          singleAction={singleAction}
          onDirty={onNoteDirty}
          savedNote={activeDetail.note || ""}
          actionKey={`note:skill:${skill.id}`}
          isPending={isPending}
          note={noteDraft}
          onChange={setNoteDraft}
          onClear={() => {
            setNoteDraft("");
            onSaveNote(skill, "");
          }}
          onSave={() => onSaveNote(skill, noteDraft)}
          t={t}
        />
      </Section>

      <Section title={`${t("pluginInstallEntries")} (${(activeDetail.plugins || []).length})`}>
        {(activeDetail.plugins || []).length ? (
          <div className="skill-list-mini">
            {(activeDetail.plugins || []).map((plugin) => (
              <button
                className="mini-skill mini-skill-button"
                key={plugin.id}
                onClick={() => openPluginDetail(plugin)}
                type="button"
              >
                <span className="health-dot" />
                <span>{plugin.name}</span>
                <code>{statusLabel(plugin.kind, language)}</code>
              </button>
            ))}
          </div>
        ) : (
          <p className="empty-note">{t("noPluginsFound")}</p>
        )}
      </Section>

      <Section title="SKILL.md">
        {loading && <p className="empty-note">{t("loading")}</p>}
        {error && <p className="empty-note error-note">{error}</p>}
        {!loading && !error && (
          <div className="markdown-preview-block">
            {detail?.filePath && <div className="preview-meta mono">{detail.filePath}</div>}
            <pre>{detail?.skillMd || t("noSkillMarkdown")}</pre>
          </div>
        )}
      </Section>
    </aside>
  );
}

type SkillConflictNoticeProps = {
  skill: { name: string };
  onOpen: () => void;
  onOpenFolder: () => void;
  onRecheck: () => void;
  t: (key: string) => string;
};

export function SkillConflictNotice({ skill, onOpen, onOpenFolder, onRecheck, t }: SkillConflictNoticeProps) {
  return (
    <section className="skill-conflict-notice" aria-label={t("conflictInspectorTitle")}>
      <strong>{t("conflictInspectorTitle")}</strong>
      <p>{skill.name}：{t("conflictDetected")}</p>
      <div className="inline-action-row">
        <Button onClick={onOpenFolder}>{t("openLocalFolder")}</Button>
        <Button onClick={onRecheck}>{t("recheckConflict")}</Button>
        <Button onClick={onOpen}>{t("handleConflict")}</Button>
      </div>
    </section>
  );
}


function SettingsView(props: PreferencesProps) {
  const { t, persistSettings, isPending } = props;
  return (
    <section className="main-pane single">
      <div className="pane-header">
        <div>
          <h1>{t("settingsTitle")}</h1>
          <p>{t("settingsSubtitle")}</p>
        </div>
        <div className="settings-actions">
          <Button
            variant="primary"
            onClick={persistSettings}
            pending={isPending("persistSettings")}
            pendingLabel={t("saving")}
          >
            {t("saveSettings")}
          </Button>
        </div>
      </div>

      <PreferencesPanel {...props} />
    </section>
  );
}

type PreferencesModalProps = PreferencesProps & {
  onClose: () => void;
};

function PreferencesModal({ onClose, ...props }: PreferencesModalProps) {
  const { t, persistSettings, isPending } = props;
  return (
    <Modal
      title={t("settings")}
      onClose={onClose}
      closeLabel={t("close")}
      footer={
        <>
          <Button onClick={onClose}>{t("close")}</Button>
          <Button
            variant="primary"
            onClick={async () => {
              await persistSettings();
              onClose();
            }}
            pending={isPending("persistSettings")}
            pendingLabel={t("saving")}
          >
            {t("saveSettings")}
          </Button>
        </>
      }
    >
      <PreferencesPanel compact {...props} />
    </Modal>
  );
}

function PreferencesPanel({
  deepSeek,
  workspace,
  vault,
  language,
  setLanguage,
  theme,
  setTheme,
  density,
  setDensity,
  backupRoot,
  setBackupRoot,
  skillsRoot,
  setSkillsRoot,
  defaultSyncTargets,
  setDefaultSyncTargets,
  availableSyncTargets,
  syncBackupKeep,
  setSyncBackupKeep,
  autoCheckInterval,
  setAutoCheckInterval,
  autoCheckEnabled,
  setAutoCheckEnabled,
  autoBackupEnabled,
  setAutoBackupEnabled,
  githubTokenConfigured,
  githubTokenStatus,
  githubTokenLastVerified,
  nextAutoCheckAt,
  nextAutoBackupAt,
  directoryStatus,
  migrationStatus,
  migrationIncludePrompts,
  setMigrationIncludePrompts,
  migrationConflictStrategy,
  setMigrationConflictStrategy,
  appMetadata,
  checkForUpdates,
  chooseDirectory,
  validateDirectory,
  syncInstalledSkills,
  showToast,
  exportMigrationPackage,
  importMigrationPackage,
  openGitHubWorkbench,
  desktopRuntime,
  compact,
  isPending,
  t,
}: PreferencesProps) {
  const directoryChecks = [directoryStatus.backupRoot, directoryStatus.skillLibraryRoot].filter((item, index) =>
    item && (!item.path || item.path === (index === 0 ? backupRoot : skillsRoot)));
  const invalid = directoryChecks.find(item => !item.writable);
  return (
    <div className={`settings-layout ${compact ? "compact-settings" : ""}`}>
      <div className="settings-main-column">
        <SettingsSection title={language === "zh" ? "目录与技能同步" : "Folders and Skill sync"} wide>
          <SettingRow
            controlId="backup-root-input"
            description={t("backupRootHelp")}
            label={t("localFolder")}
            stacked
          >
            <div className="folder-picker-row">
              <input
                id="backup-root-input"
                aria-label={t("localFolder")}
                onBlur={() => validateDirectory("backupRoot", backupRoot)}
                onChange={(event) => setBackupRoot(event.target.value)}
                title={backupRoot}
                value={backupRoot}
              />
              <button onClick={() => chooseDirectory("backupRoot")} type="button">
                {t("chooseFolder")}
              </button>
            </div>
          </SettingRow>
          <SettingRow
            controlId="skills-root-input"
            description={t("skillsRootHelp")}
            label={t("skillsRoot")}
            stacked
          >
            <div className="folder-picker-row">
              <input
                id="skills-root-input"
                aria-label={t("skillsRoot")}
                onBlur={() => validateDirectory("skillLibraryRoot", skillsRoot)}
                onChange={(event) => setSkillsRoot(event.target.value)}
                title={skillsRoot}
                value={skillsRoot}
              />
              <button onClick={() => chooseDirectory("skillsRoot")} type="button">
                {t("chooseFolder")}
              </button>
            </div>
          </SettingRow>
          <SettingRow
            description={t("defaultSyncTargetsHelp")}
            label={t("defaultSyncTargets")}
            stacked
          >
            <div className="target-toggle-grid">
              {availableSyncTargets.map((target: SyncTarget) => {
                const checked = defaultSyncTargets.includes(target.id);
                return (
                  <label className="check-pill" key={target.id} title={target.path}>
                    <input
                      checked={checked}
                      onChange={(event) => {
                        setDefaultSyncTargets((items: string[]) =>
                          event.target.checked
                            ? [...items, target.id]
                            : items.filter((id: string) => id !== target.id),
                        );
                      }}
                      type="checkbox"
                    />
                    <span>{target.label}</span>
                  </label>
                );
              })}
            </div>
            <p className="settings-note">{t("defaultSyncTargetsApplyHelp")}</p>
          </SettingRow>
          <SettingRow controlId="sync-backup-keep-input" label={t("syncBackupKeep")}>
            <div className="range-row">
              <input
                id="sync-backup-keep-input"
                max="20"
                min="1"
                onChange={(event) => setSyncBackupKeep(Number(event.target.value))}
                step="1"
                type="range"
                value={syncBackupKeep}
              />
              <strong>{syncBackupKeep}</strong>
            </div>
          </SettingRow>
          <div className="settings-actions inline-actions">
            <Button
              onClick={syncInstalledSkills}
              pending={isPending("syncInstalledSkills")}
              pendingLabel={t("syncingSkills")}
            >
              {t("syncInstalledSkills")}
            </Button>
          </div>
          {invalid ? <p className="settings-note warning">{invalid.message || t("directoryInvalid")}</p>
            : directoryChecks.length === 2 && <p className="settings-note">{t("directoryReady")}</p>}
        </SettingsSection>

        <ScheduleSettings
          autoCheckInterval={autoCheckInterval}
          setAutoCheckInterval={setAutoCheckInterval}
          autoCheckEnabled={autoCheckEnabled}
          setAutoCheckEnabled={setAutoCheckEnabled}
          autoBackupEnabled={autoBackupEnabled}
          setAutoBackupEnabled={setAutoBackupEnabled}
          nextCheck={formatNextRun(nextAutoCheckAt, language)}
          nextBackup={formatNextRun(nextAutoBackupAt, language)}
          language={language}
          t={t}
        />
        <AppearanceSettings
          theme={theme}
          setTheme={setTheme}
          density={density}
          setDensity={setDensity}
          language={language}
          setLanguage={setLanguage}
          t={t}
        />
        <CredentialSettings transport={vault.transport} language={vault.language} onOpenVault={vault.onOpenVault} demo={vault.demo} />
      </div>

      <aside className="settings-side-column">
        {!compact && <DeepSeekSettings service={deepSeek} language={language} />}
        {!compact && <WorkspaceAgentSettings access={workspace} transport={vault.transport} language={language} demo={!desktopRuntime} />}
        <SettingsSection title={t("githubAuthentication")} note={t("authP1Text")}>
          <div className="status-card compact-status">
            <span>{t("tokenStatus")}</span>
            <strong>{tokenStatusLabel(githubTokenStatus, githubTokenConfigured, language, t)}</strong>
          </div>
          <div className="status-card compact-status">
            <span>{t("lastVerified")}</span>
            <strong>{githubTokenLastVerified || t("neverVerified")}</strong>
          </div>
          <p className="settings-note">{t("githubWorkbenchSettingsText")}</p>
          <div className="row-actions settings-token-actions">
            <button onClick={openGitHubWorkbench} type="button">
              {t("openGithubWorkbench")}
            </button>
          </div>
        </SettingsSection>

        <MigrationSettings
          migrationIncludePrompts={migrationIncludePrompts}
          setMigrationIncludePrompts={setMigrationIncludePrompts}
          migrationConflictStrategy={migrationConflictStrategy}
          setMigrationConflictStrategy={setMigrationConflictStrategy}
          migrationStatus={migrationStatus}
          exportMigrationPackage={exportMigrationPackage}
          importMigrationPackage={importMigrationPackage}
          isPending={isPending}
          t={t}
        />
        <AboutPanel
          appMetadata={appMetadata}
          onCheckForUpdates={checkForUpdates}
          desktopRuntime={desktopRuntime}
          language={language}
          showToast={showToast}
          t={t}
        />
      </aside>
    </div>
  );
}

type AboutPanelProps = {
  appMetadata?: AppMetadata;
  onCheckForUpdates: () => Promise<AppUpdateCheck>;
  desktopRuntime: boolean;
  language: Language;
  showToast: (message: string) => void;
  t: Translate;
};

function AboutPanel({
  appMetadata = APP_METADATA,
  onCheckForUpdates,
  desktopRuntime,
  language,
  showToast,
  t,
}: AboutPanelProps) {
  const [checking, setChecking] = useState(false);
  const [updateStatus, setUpdateStatus] = useState("");
  const defaultUpdateStatus = appMetadata.openSource && appMetadata.projectGithubUrl
    ? t("updateCheckReady")
    : t("updateUnavailableInternalBuild");

  async function checkForUpdates() {
    if (!appMetadata.openSource || !appMetadata.projectGithubUrl) {
      setUpdateStatus(t("updateUnavailableInternalBuild"));
      showToast(t("updateUnavailableInternalBuild"));
      return;
    }

    setChecking(true);
    setUpdateStatus(t("checkingForUpdates"));
    try {
      const result = await onCheckForUpdates();
      const message = result.updateAvailable
        ? `${language === "zh" ? "发现新版本" : "New version"} v${result.latestVersion}`
        : t("updateUpToDate");
      setUpdateStatus(message);
      showToast(message);
    } catch (error: unknown) {
      setUpdateStatus(t("updateCheckFailed"));
      showToast(errorMessage(error, t("updateCheckFailed")));
    } finally {
      setChecking(false);
    }
  }

  async function openProjectGithub() {
    if (!appMetadata.openSource || !appMetadata.projectGithubUrl) {
      showToast(t("projectGithubComingSoon"));
      return;
    }
    try {
      if (desktopRuntime) {
        await api.openUrl(appMetadata.projectGithubUrl, "systemDefault");
      } else {
        openGithub(appMetadata.projectGithubUrl);
      }
    } catch (error: unknown) {
      showToast(errorMessage(error, t("openUrlFailed")));
    }
  }

  return (
    <SettingsSection title={t("aboutTitle")}>
      <div className="about-card">
        <div>
          <strong>{appMetadata.name}</strong>
          <span>{t("settingsHelp")}</span>
        </div>
        <div className="status-card compact-status">
          <span>{t("aboutVersion")}</span>
          <strong>v{appMetadata.version}</strong>
        </div>
        <p className="settings-note">{updateStatus || defaultUpdateStatus}</p>
        <div className="about-actions">
          <Button
            onClick={checkForUpdates}
            pending={checking}
            pendingLabel={t("checkingForUpdates")}
          >
            {t("checkForUpdates")}
          </Button>
          <Button
            disabled={!appMetadata.openSource || !appMetadata.projectGithubUrl}
            onClick={openProjectGithub}
          >
            {t("openProjectGithub")}
          </Button>
        </div>
        {(!appMetadata.openSource || !appMetadata.projectGithubUrl) && (
          <p className="settings-note">{t("projectGithubComingSoon")}</p>
        )}
      </div>
    </SettingsSection>
  );
}

function RunningTask({ tasks, setActiveTab, language, t }: RunningTaskProps) {
  const task = tasks.find((item) => ["waiting-user", "queued", "running"].includes(item.status));
  if (!task) return null;
  const indeterminate = task.optimistic || task.progress === "…";
  return (
    <section className="running-task">
      <div>
        <h2>{task.status === "waiting-user" ? t("waitingUserTask") : t("runningTasks")}</h2>
        <p>{taskText(task.kind, language)}: {taskText(task.summary, language)}</p>
      </div>
      <div className="progress-track">
        <span className={indeterminate ? "indeterminate" : ""} style={indeterminate ? undefined : { width: "42%" }} />
      </div>
      <strong>{task.progress}</strong>
      <Button onClick={() => setActiveTab("tasks")}>{t("details")}</Button>
    </section>
  );
}

type AddRepoModalProps = {
  newRepo: NewRepositoryDraft;
  setNewRepo: Dispatch<SetStateAction<NewRepositoryDraft>>;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  loading: boolean;
  t: Translate;
};

function AddRepoModal({ newRepo, setNewRepo, onClose, onConfirm, loading, t }: AddRepoModalProps) {
  return (
    <Modal
      title={t("addRepository")}
      onClose={onClose}
      closeLabel={t("close")}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            variant="primary"
            onClick={onConfirm}
            disabled={loading || !newRepo.url.trim()}
          >
            {loading ? t("adding") : t("addAndScan")}
          </Button>
        </>
      }
    >
      <label className="form-row">
        {t("repositoryInput")}
        <input
          autoFocus
          onChange={(event) => setNewRepo({ ...newRepo, url: event.target.value })}
          placeholder="github.com/owner/repo"
          value={newRepo.url}
        />
      </label>
      <label className="form-row">
        {t("ref")}
        <input
          onChange={(event) => setNewRepo({ ...newRepo, ref: event.target.value })}
          value={newRepo.ref}
        />
      </label>
      <label className="form-row">
        {t("note")}
        <input
          onChange={(event) => setNewRepo({ ...newRepo, note: event.target.value })}
          placeholder={t("optionalNote")}
          value={newRepo.note}
        />
      </label>
      <div className="result-box">
        <strong>{t("detectionPreview")}</strong>
        <p>{t("detectionPreviewText")}</p>
      </div>
    </Modal>
  );
}

type GitHubAccountTokenModalProps = {
  onClose: () => void;
  onSaveToken: (token: string) => boolean | Promise<boolean>;
  pending: boolean;
  t: Translate;
};

function GitHubAccountTokenModal({ onClose, onSaveToken, pending, t }: GitHubAccountTokenModalProps) {
  const [token, setToken] = useState("");

  async function submitToken() {
    const value = token.trim();
    if (!value || pending) return;
    const saved = await onSaveToken(value);
    if (saved !== false) {
      setToken("");
      onClose();
    }
  }

  return (
    <Modal
      title={t("addGithubAccountTitle")}
      onClose={onClose}
      closeLabel={t("close")}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            variant="primary"
            onClick={submitToken}
            disabled={pending || !token.trim()}
          >
            {pending ? t("saving") : t("addAccount")}
          </Button>
        </>
      }
    >
      <label className="form-row">
        {t("tokenPlaceholder")}
        <input
          autoFocus
          onChange={(event) => setToken(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submitToken();
            }
          }}
          placeholder="github_pat_..."
          type="password"
          value={token}
        />
      </label>
      <div className="result-box github-token-note">
        <strong>{t("githubAuthentication")}</strong>
        <p>{t("githubTokenSecurityNote")}</p>
      </div>
    </Modal>
  );
}


type SkillUpdateConflictModalProps = {
  skill?: {
    id: string;
    name: string;
    installPath?: string | null;
    repo?: string;
  } | null;
  conflict: SkillUpdateConflict;
  pendingAction: "" | "open" | "verify" | "confirm";
  onClose: () => void;
  onOpenFolder: () => void;
  onVerify: () => void;
  onConfirm: () => void;
  t: (key: string) => string;
};

export function SkillUpdateConflictModal({
  skill,
  conflict,
  pendingAction,
  onClose,
  onOpenFolder,
  onVerify,
  onConfirm,
  t,
}: SkillUpdateConflictModalProps) {
  const verified = ["customized", "latest"].includes(
    conflict.verificationState,
  );
  const verificationMessage = conflict.verificationState === "customized"
    ? t("conflictReadyCustomized")
    : conflict.verificationState === "latest"
      ? t("conflictReadyLatest")
      : conflict.verificationState === "unchanged"
        ? t("conflictUnchanged")
        : conflict.verificationState === "stale"
          ? t("conflictStale")
          : t("verificationPending");
  const anyPending = pendingAction !== "";

  return (
    <Modal
      title={t("localSkillConflictTitle")}
      onClose={onClose}
      closeLabel={t("close")}
      footer={
        <>
          <Button
            data-autofocus
            disabled={anyPending}
            onClick={onOpenFolder}
            pending={pendingAction === "open"}
            pendingLabel={t("openLocalFolder")}
          >
            {t("openLocalFolder")}
          </Button>
          {verified ? (
            <Button
              disabled={anyPending}
              onClick={onConfirm}
              pending={pendingAction === "confirm"}
              pendingLabel={t("validating")}
              variant="primary"
            >
              {t("confirmAgentUpdate")}
            </Button>
          ) : (
            <Button
              disabled={anyPending}
              onClick={onVerify}
              pending={pendingAction === "verify"}
              pendingLabel={t("validating")}
              variant="primary"
            >
              {t("recheckConflict")}
            </Button>
          )}
          <Button disabled={anyPending} onClick={onClose}>
            {t("handleLater")}
          </Button>
        </>
      }
    >
      <p className="modal-copy">
        <strong>{skill?.name}</strong> {t("localSkillConflictText")}
      </p>
      <div className="result-box warning skill-conflict-guidance">
        <p>{t("agentConflictGuidance")}</p>
      </div>
      <div className="result-box conflict-verification">
        <strong>{t("verificationResult")}</strong>
        <p>{verificationMessage}</p>
        {verified && <p className="conflict-quality-limit">{t("conflictQualityLimit")}</p>}
      </div>
      <div className="result-box conflict-fingerprints">
        <strong>{t("conflictHashes")}</strong>
        <dl>
          <div>
            <dt>{t("localSource")}</dt>
            <dd className="mono">{skill?.installPath || "-"}</dd>
          </div>
          <div>
            <dt>{t("sourceRepository")}</dt>
            <dd>{skill?.repo || "-"}</dd>
          </div>
          <div>
            <dt>{t("currentLocalHash")}</dt>
            <dd className="mono">{conflict.verifiedLocalHash || conflict.localHash}</dd>
          </div>
          <div>
            <dt>{t("remoteSha")}</dt>
            <dd className="mono">{conflict.remoteSha}</dd>
          </div>
          <div>
            <dt>{t("remoteHash")}</dt>
            <dd className="mono">{conflict.remoteHash}</dd>
          </div>
        </dl>
      </div>
    </Modal>
  );
}

type DeleteSkillModalProps = {
  skill?: UiSkill;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  isPending: (key: string) => boolean;
  t: Translate;
};

function DeleteSkillModal({ skill, onClose, onConfirm, isPending, t }: DeleteSkillModalProps) {
  const pending = isPending(`deleteSkill:${skill?.id}`);
  return (
    <Modal
      title={t("deleteSkillTitle")}
      onClose={onClose}
      closeLabel={t("close")}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            variant="danger"
            onClick={onConfirm}
            pending={pending}
            pendingLabel={t("deleting")}
          >
            {t("confirmDeleteSkill")}
          </Button>
        </>
      }
    >
      <p className="modal-copy">
        {skill?.name} - {t("deleteSkillText")}
      </p>
      <div className="result-box warning">
        <strong>{t("localSource")}</strong>
        <p>{skill?.installPath || skill?.localPath || skill?.path}</p>
      </div>
    </Modal>
  );
}

type GithubPreviewModalProps = {
  url: string;
  onClose: () => void;
  onCopy: (url: string) => void | Promise<void>;
  onOpenExternal: (url: string, mode?: string, browserId?: string) => void | Promise<void>;
  onChooseBrowser: (url: string) => void | Promise<void>;
  t: Translate;
};

function GithubPreviewModal({
  url,
  onClose,
  onCopy,
  onOpenExternal,
  onChooseBrowser,
  t,
}: GithubPreviewModalProps) {
  const [preview, setPreview] = useState<GithubPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    async function loadPreview() {
      setLoading(true);
      setError("");
      setPreview(null);
      if (!isDesktopRuntime()) {
        setPreview({
          title: url.replace(/^https:\/\/github\.com\//, ""),
          url,
          defaultBranch: "main",
          resolvedRef: "main",
          sha: "",
          readme: "",
          readmeError: t("githubPreviewReadmeMissing"),
        });
        setLoading(false);
        return;
      }
      try {
        const nextPreview = await api.getGithubPreview(url);
        if (active) setPreview(nextPreview);
      } catch (loadError: unknown) {
        if (active) setError(errorMessage(loadError, t("githubPreviewFailed")));
      } finally {
        if (active) setLoading(false);
      }
    }
    loadPreview();
    return () => {
      active = false;
    };
  }, [url, reloadKey]);

  return (
    <Modal
      title={t("githubPreviewTitle")}
      onClose={onClose}
      closeLabel={t("close")}
      footer={
        <>
          <Button onClick={() => onCopy(url)}>{t("copyLink")}</Button>
          <Button onClick={() => onOpenExternal(url, "systemDefault")}>{t("systemBrowser")}</Button>
          <Button onClick={() => onChooseBrowser(url)}>{t("chooseBrowser")}</Button>
        </>
      }
    >
      <div className="github-preview">
        <p className="detail-copy">{t("githubPreviewSubtitle")}</p>
        <p className="mono preview-url">{url}</p>
        {loading && (
          <div className="loading-state">
            <span className="spinner" />
            <strong>{t("githubPreviewLoading")}</strong>
          </div>
        )}
        {!loading && error && (
          <div className="result-box warning">
            <strong>{t("githubPreviewFailed")}</strong>
            <p>{error}</p>
            <Button onClick={() => setReloadKey((value) => value + 1)}>{t("retryOpen")}</Button>
          </div>
        )}
        {!loading && preview && (
          <>
            <div className="preview-summary-grid">
              <Detail label={t("repository")} value={preview.title || url} />
              <Detail label={t("defaultBranch")} value={preview.defaultBranch || "main"} />
              <Detail label={t("ref")} value={preview.resolvedRef || preview.defaultBranch || "main"} />
              <Detail label={t("remoteSha")} value={preview.sha || "unknown"} mono />
            </div>
            <div className="markdown-preview-block">
              <div className="preview-meta mono">{preview.readmeSource || "README.md"}</div>
              {preview.readme ? (
                <pre>{preview.readme}</pre>
              ) : (
                <p className="empty-note">{preview.readmeError || t("githubPreviewReadmeMissing")}</p>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

type BrowserChoiceModalProps = {
  browsers: SystemBrowser[];
  url: string;
  onClose: () => void;
  onOpen: (mode: string, browserId?: string) => void | Promise<void>;
  onCopy: (url: string) => void | Promise<void>;
  t: Translate;
};

function BrowserChoiceModal({
  browsers,
  url,
  onClose,
  onOpen,
  onCopy,
  t,
}: BrowserChoiceModalProps) {
  return (
    <Modal
      title={t("openGithub")}
      onClose={onClose}
      closeLabel={t("close")}
      footer={
        <>
          <Button onClick={() => onCopy(url)}>{t("copyLink")}</Button>
          <Button onClick={onClose}>{t("close")}</Button>
        </>
      }
    >
      <div className="browser-choice">
        <p className="mono">{url}</p>
        <div className="browser-grid">
          <Button variant="primary" onClick={() => onOpen("embedded")}>
            {t("previewInApp")}
          </Button>
          <Button onClick={() => onOpen("systemDefault")}>{t("systemBrowser")}</Button>
          {browsers.map((browser) => (
            <Button key={browser.id} onClick={() => onOpen("browserApp", browser.id)}>
              {browser.name}
            </Button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
