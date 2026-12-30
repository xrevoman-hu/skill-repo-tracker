import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { GithubPreview } from "./api";

const invoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("governed Tauri API boundary", () => {
  beforeEach(() => {
    invoke.mockReset();
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    invoke.mockResolvedValue({ ok: true, data: "/private/backups" });
  });

  it("opens backup locations by stable repository identity, never a frontend path", async () => {
    const { api } = await import("./api");

    await api.openBackupFolder("repo-42");
    await api.openBackupFolder();

    expect(invoke).toHaveBeenNthCalledWith(1, "open_backup_folder", {
      request: { repositoryId: "repo-42" },
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "open_backup_folder", {
      request: { repositoryId: undefined },
    });
  });

  it("updates repository backup permission using an explicit stable-id boolean request", async () => {
    const { api } = await import("./api");
    await api.updateRepositoryBackupEnabled("repo-42", false);
    expect(invoke).toHaveBeenCalledWith("update_repository_backup_enabled", {
      request: { repoId: "repo-42", backupEnabled: false },
    });
  });

  it("scans one repository or switches only the confirmed ref pair", async () => {
    const { api } = await import("./api");
    await api.scanRepositoryContents("repo-42");
    await api.switchRepositoryBranch("repo-42", "master", "main");
    expect(invoke.mock.calls).toEqual([
      ["scan_repository_contents", { request: { repoId: "repo-42" } }],
      ["switch_repository_branch", { request: { repoId: "repo-42", expectedRef: "master", targetRef: "main" } }],
    ]);
  });

  it("does not expose the removed persistent schedule writer", async () => {
    const { api } = await import("./api");
    expect("configureSchedule" in api).toBe(false);
  });

  it("matches the nullable README field returned by the Rust preview contract", () => {
    expectTypeOf<GithubPreview["readme"]>().toEqualTypeOf<string | null>();
    const response = {
      title: "Example",
      url: "https://github.com/example/repo",
      defaultBranch: "main",
      resolvedRef: "main",
      sha: "abc",
      readme: null,
    } satisfies GithubPreview;

    expect(response.readme).toBeNull();
  });

  it("keeps settings, checks, backups, and retries inside typed request envelopes", async () => {
    const { api } = await import("./api");
    const settings = {
      backupRoot: "/backups",
      skillLibraryRoot: "/skills",
      skillsRoot: "/skills",
      defaultSyncTargets: ["codex"],
      syncBackupKeep: 5,
      autoCheckInterval: 60,
      autoCheckEnabled: true,
      autoBackupEnabled: false,
    };
    const { skillsRoot: _alias, ...expected } = settings;

    await api.updateSettings(settings, expected);
    await api.checkRepositories(["repo-1"]);
    await api.backupRepositories("selected", ["repo-1"]);
    await api.retryTask("task-1");

    expect(invoke).toHaveBeenNthCalledWith(1, "update_settings", { request: settings, expected });
    expect(invoke).toHaveBeenNthCalledWith(2, "check_repositories", {
      request: { repoIds: ["repo-1"] },
    });
    expect(invoke).toHaveBeenNthCalledWith(3, "backup_repositories", {
      request: { mode: "selected", repoIds: ["repo-1"] },
    });
    expect(invoke).toHaveBeenNthCalledWith(4, "retry_task", {
      request: { taskId: "task-1" },
    });
    expect(JSON.stringify(invoke.mock.calls)).not.toMatch(/concurrency|retryCount|cleanupKeep/);
  });
});

describe("skill distribution API", () => {
  it("passes only typed choices and identifiers across the desktop boundary", async () => {
    invoke.mockReset();
    invoke.mockResolvedValue({ ok: true, data: [] });
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    const { api } = await import("./api");
    const exportRequest = { folderId: "one", expectedRevision: 2, opId: "op" };
    const set = { opId: "set", target: "claude" as const, skillId: "a", observed: "obs", linked: true };
    const save = { ...exportRequest, action: "replaceMembers" as const, skillIds: ["a", "b"] };
    const migrate = {
      opId: "apply", previewId: "preview",
      choices: [{ skillId: "a", target: "codex" as const, linked: false, confirmed: true }],
    };
    await api.listSkillFolders();
    await api.saveSkillFolder(save);
    await api.exportSkillFolder(exportRequest);
    await api.skillOperationStatus("op", true);
    await api.listSkillLinks(["a", "b"]);
    await api.setSkillLink(set);
    await api.previewSkillConversion();
    await api.applySkillConversion(migrate);
    expect(invoke.mock.calls).toEqual([
      ["list_skill_folders", {}],
      ["save_skill_folder", { request: save }],
      ["export_skill_folder", { request: exportRequest }],
      ["skill_operation_status", { request: { opId: "op", cancel: true } }],
      ["list_skill_links", { request: { skillIds: ["a", "b"] } }],
      ["set_skill_link", { request: set }],
      ["preview_skill_conversion", {}],
      ["apply_skill_conversion", { request: migrate }],
    ]);
  });
});
