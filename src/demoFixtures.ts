import type {
  GitHubAccount,
  GitHubRepository,
  UiPlugin,
  UiRepository,
  UiSkill,
  UiTask,
} from "./api";

function demoRepository(
  id: string, slug: string, remoteSha: string, minute: number, snapshot: string | null,
  seed: Partial<UiRepository> = {},
): UiRepository {
  const name = `example-org/${slug}`;
  const ref = seed.ref ?? "main";
  return {
    id, name, remoteSha, ref, branch: ref,
    lastChecked: `Jun 14 09:${minute}`,
    snapshotTime: snapshot ? `2026-06-${snapshot}` : "Never",
    backupEnabled: true,
    type: seed.skills ? "skill repo" : "generic repo",
    skills: 0,
    recognizedSkills: [],
    lastBackupSha: snapshot ? remoteSha : "none",
    backupStatus: !snapshot ? "never-backed-up" : seed.lastBackupSha ? "updated-not-backed-up" : "backed-up-latest",
    checkStatus: "success",
    url: `https://github.com/${name}`,
    backupPath: `~/SkillRepoBackups/${name}`,
    sourceType: "github",
    ...seed,
  };
}

const unavailable = {
  checkStatus: "failed", backupStatus: "check-failed", type: "unknown", backupPath: "Unavailable",
};

const contentPlugins: NonNullable<UiSkill["plugins"]> = [
  {
    id: "plugin-content-marketplace",
    name: "content-skill-kit",
    kind: "codex-marketplace",
    installCommand: "/plugin install content-skill-kit@content-skill-kit",
  },
  {
    id: "plugin-content-clawhub",
    name: "content-skill-core",
    kind: "clawhub-skill",
    installCommand: "clawhub install content-skill-core",
  },
];

export const initialRepos: UiRepository[] = [
  demoRepository("content", "content-skill-kit", "a1b2c3d", 32, "12 18:03", {
    scanPending: true,
    skills: 3,
    lastBackupSha: "7f8e9ab",
    recognizedSkills: [
      { name: "content-skill-core", version: "v1.2.0" },
      { name: "content-skill-plugins", version: "v1.1.1" },
      { name: "content-skill-utils", version: "v0.9.3" },
    ],
    recognizedPlugins: contentPlugins.map(plugin => ({ ...plugin, skillCount: 1 })),
  }),
  demoRepository("cookbook", "reference-cookbook", "e4f5g6h", 31, "14 09:05"),
  demoRepository("missing", "missing-skill", "unknown", 30, null, {
    ...unavailable,
    ref: "master",
    branch: "main",
    checkError: "找不到跟踪分支 master。GitHub 默认分支为 main。",
    suggestedRef: "main",
  }),
  demoRepository("langchain", "agent-framework", "5aa7bb1", 28, "10 12:22", {
    skills: 5,
    lastBackupSha: "1122abc",
    recognizedSkills: [
      { name: "prompt-tooling", version: "v0.8.2" },
      { name: "agent-recipes", version: "v0.4.0" },
    ],
  }),
  demoRepository("vscode", "editor-core", "0f1e2d3", 27, "14 08:11"),
  demoRepository("spec", "spec-writer-skill", "08ff12a", 24, null, {
    skills: 1,
    recognizedSkills: [{ name: "spec-writer-skill", version: "v0.2.1" }],
  }),
  demoRepository("linux", "kernel-mirror", "9abc8de", 21, "14 07:30", {
    ref: "master",
  }),
  demoRepository("anthropic", "research-cookbook", "c0ffee1", 20, "13 16:44"),
  demoRepository("flask", "web-framework-skill", "12ab34c", 19, "09 12:30", {
    skills: 1,
    lastBackupSha: "0a9b111",
    recognizedSkills: [{ name: "flask-helper", version: "v0.3.1" }],
  }),
  demoRepository("fastapi", "api-framework-skills", "89de012", 18, "14 06:18", {
    skills: 2,
    recognizedSkills: [
      { name: "api-docs-skill", version: "v1.0.0" },
      { name: "routing-helper", version: "v0.4.5" },
    ],
  }),
  demoRepository("requests", "http-client", "345f678", 17, "13 19:10"),
  demoRepository("django", "cache-maintenance-skill", "6b7c8d9", 16, "11 10:42", {
    skills: 1,
    lastBackupSha: "2255aee",
    recognizedSkills: [{ name: "redis-maintenance", version: "v0.1.8" }],
  }),
  demoRepository("postgresql", "api-stack-skills", "abcd123", 15, "14 03:11", {
    skills: 4,
    recognizedSkills: [{ name: "postgres-stack", version: "v0.7.2" }],
  }),
  demoRepository("hello", "hello-world", "1a2b3c4", 14, "10 21:00", {
    ref: "master",
  }),
  demoRepository("awesome", "curated-list", "7f8e9ab", 13, "13 14:02"),
  demoRepository("local-example", "local-skill-playground", "deaf999", 12, "07 11:58", {
    skills: 2,
    lastBackupSha: "001abba",
    recognizedSkills: [{ name: "example-skill", version: "v0.1.0" }],
  }),
  demoRepository("archived-example", "archived-skill-repo", "unknown", 11, null, {
    ...unavailable,
    checkError: "仓库已更名或转移，未覆盖原记录。",
  }),
  demoRepository("ml-notes", "ml-notes-skill", "b16b00b", 10, "14 05:46", {
    skills: 3,
    recognizedSkills: [{ name: "ml-notes-reader", version: "v2.0.0" }],
  }),
];

export const initialSkills: UiSkill[] = [
  {
    id: "prd",
    repoId: "spec",
    name: "spec-writer-skill",
    description: "Generate AI-implementable product specification documents.",
    repo: "example-org/spec-writer-skill",
    path: "skills/spec-writer-skill",
    ref: "main",
    localVersion: "08aa901",
    remoteVersion: "08ff12a",
    status: "update-conflict",
    installed: true,
    installPath: "~/SkillRepoTracker/skills/spec-writer-skill",
    updatedAt: "2026-06-10 18:20",
  },
  {
    id: "source",
    repoId: "source",
    name: "source-reviewer-skill",
    description: "Review source credibility and evidence quality.",
    repo: "example-org/source-reviewer-skill",
    path: ".",
    ref: "main",
    localVersion: "61cc2bd",
    remoteVersion: "61cc2bd",
    status: "installed-latest",
    installed: true,
    updatedAt: "2026-06-14 08:21",
  },
  {
    id: "content-core",
    repoId: "content",
    name: "content-skill-core",
    description: "Core content studio workflow Skill.",
    repo: "example-org/content-skill-kit",
    path: "skills/content-skill-core",
    ref: "main",
    localVersion: "7f8e9ab",
    remoteVersion: "a1b2c3d",
    status: "update-available",
    installed: true,
    updatedAt: "2026-06-12 09:00",
    plugins: contentPlugins,
  },
  {
    id: "scene",
    repoId: "scene",
    name: "scene-director-skill",
    description: "Stage scene design prompts and direction notes.",
    repo: "example-org/scene-director-skill",
    path: ".",
    ref: "main",
    localVersion: "not installed",
    remoteVersion: "e4f9912",
    status: "not-installed",
    installed: false,
    updatedAt: "Never",
  },
  {
    id: "broken",
    repoId: "missing",
    name: "missing-skill",
    description: "Source repository cannot be reached.",
    repo: "example-org/missing-skill",
    path: "skills/missing",
    ref: "master",
    localVersion: "2bba019",
    remoteVersion: "unknown",
    status: "source-unavailable",
    installed: true,
    updatedAt: "2026-06-01 11:34",
  },
];

export const initialPlugins: UiPlugin[] = contentPlugins.map(plugin => ({
  ...plugin,
  repoId: "content",
  repoName: "example-org/content-skill-kit",
  description: plugin.kind === "codex-marketplace"
    ? "Codex plugin marketplace entry for the content skill kit."
    : "ClawHub single-Skill install entry.",
  updateCommand: null,
  sourcePath: "README.md",
  sourceExcerpt: plugin.kind === "codex-marketplace"
    ? "/plugin marketplace add example-org/content-skill-kit\n" + plugin.installCommand
    : plugin.installCommand,
  status: "detected",
  skillCount: 1,
  detectedSha: "a1b2c3d",
  createdAt: "2026-06-14 10:18",
  updatedAt: "2026-06-14 10:18",
  note: "",
  linkedSkills: [
    {
      id: "content-core",
      name: "content-skill-core",
      path: "skills/content-skill-core",
      version: "a1b2c3d",
      status: "update-available",
    },
  ],
}));

export const demoCheckLog = ["refresh all remote refs", "preserve failed repository SHA", "recalculate backup states"];

export const initialTasks: UiTask[] = [
  {
    id: "backup-213012",
    kind: "Backup repositories",
    target: "Updated repositories",
    progress: "7 / 12",
    status: "partial-success",
    summary: "7 success, 1 failed, 4 queued",
    retryable: false,
    log: [
      "refresh remote state before backup",
      "skip example-org/missing-skill because check failed",
      "download example-org__content-skill-kit__main__a1b2c3d.zip",
      "compute sha256: 19a6...4de1",
      "write manifest.json",
      "update last_backup_sha for successful repositories",
    ],
  },
  {
    id: "check-0932",
    kind: "Check remote state",
    target: "All repositories",
    progress: "18 / 18",
    status: "partial-success",
    summary: "16 success, 2 failed",
    retryable: false,
    log: demoCheckLog,
  },
  {
    id: "skill-0831",
    kind: "Update Skill",
    target: "spec-writer-skill",
    progress: "0 / 1",
    status: "waiting-user",
    summary: "waiting for user to update local Skill",
    retryable: false,
    log: [
      "calculate installed_skill_hash",
      "local content differs from installation record",
      "waiting for user-managed update with Agent tools",
    ],
  },
  {
    id: "interrupted",
    kind: "Backup repositories",
    target: "Previous session",
    progress: "4 / 9",
    status: "interrupted",
    summary: "app closed during ZIP download",
    retryable: false,
    log: ["task interrupted before manifest write", "last_backup_sha not updated"],
  },
];

export const initialGithubAccounts: GitHubAccount[] = [
  {
    id: "github:demo",
    login: "demo-user",
    displayName: "Demo user",
    avatarUrl: null,
    status: "verified",
    scopes: "repo, user, starring",
    lastVerified: "2026-06-30 10:00",
  },
];

const exampleCatalog = [
  {
    repo: "private-skill-kit",
    description: "Private Skill source repository with installable workflows.",
    private: true, language: "TypeScript", stargazersCount: 12,
    trackedRepoId: null, pushedAt: "2026-06-29 18:00", permissions: "pull, push",
  },
  {
    repo: "reference-cookbook",
    description: "Fictional examples and guides for local demo workflows.",
    private: false, language: "MDX", stargazersCount: 72000,
    trackedRepoId: "cookbook", pushedAt: "2026-06-28 11:00", permissions: "pull",
  },
];

export const initialGithubRepositories: GitHubRepository[] = exampleCatalog.map(item => {
  const owner = "example-org";
  const fullName = `${owner}/${item.repo}`;
  return {
    ...item, owner, fullName,
    accountId: initialGithubAccounts[0].id,
    accountLogin: initialGithubAccounts[0].login,
    htmlUrl: `https://github.com/${fullName}`,
    visibility: item.private ? "private" : "public",
    fork: false, archived: false, defaultBranch: "main", starred: true,
    updatedAt: item.pushedAt, lastRefreshed: initialGithubAccounts[0].lastVerified, note: "",
  };
});
