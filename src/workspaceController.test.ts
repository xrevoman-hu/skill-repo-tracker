import { describe, expect, it, vi } from "vitest";

import { createTaskCoordinator } from "./taskCoordinator";
import { activeCatalog, createWorkspaceController, type WorkspaceController } from "./workspaceController";
import { initialGithubRepositories, initialRepos } from "./demoFixtures";
import type { AppService, WorkspaceSnapshot } from "./appService";

type WorkspaceService = Pick<AppService, "checkRepositories" | "backupRepositories" | "retryTask" | "refreshWorkspace">
  & Partial<AppService>;

const empty: WorkspaceSnapshot = {
  repositories: [],
  skills: [],
  plugins: [],
  tasks: [],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

describe("workspace controller", () => {
  it("updates only archived catalog IDs and never offers the historical row for removal", () => {
    const old = { ...initialRepos[0], ref: "master", checkStatus: "archived" };
    const entry = { ...initialGithubRepositories[0], fullName: old.name.toUpperCase(), trackedRepoId: old.id };
    const rows = [old, { ...old, id: "new", ref: "main", checkStatus: "success" }];
    const other = { ...entry, trackedRepoId: "other" };
    expect(activeCatalog([entry, other], rows)).toEqual([{ ...entry, trackedRepoId: "new" }, other]);
    expect(activeCatalog([entry], [old])[0].trackedRepoId).toBeFalsy();
    expect(activeCatalog([entry], initialRepos)).toEqual([entry]);
  });

  it("feeds each scheduled run the result published by the previous run", async () => {
    const seen: number[] = [];
    const checkRepositories = vi.fn(async (current: WorkspaceSnapshot) => {
      seen.push(current.repositories.length);
      return {
        ...current,
        repositories: [
          ...current.repositories,
          {
            id: `repo-${current.repositories.length + 1}`,
            name: "example/repo",
            type: "skill repo",
            ref: "main",
            skills: 1,
            remoteSha: "abc",
            backupEnabled: true,
            lastBackupSha: "none",
            backupStatus: "never-backed-up",
            checkStatus: "success",
          },
        ],
      };
    });
    const service: WorkspaceService = {
      runtime: "demo",
      bootstrap: vi.fn(),
      refreshWorkspace: vi.fn(async (current: WorkspaceSnapshot) => current),
      checkRepositories,
      backupRepositories: vi.fn(),
      retryTask: vi.fn(),
      openBackupFolder: vi.fn(),
      checkForUpdates: vi.fn(),
    };
    const published: WorkspaceSnapshot[] = [];
    const controller = createWorkspaceController({
      service,
      coordinator: createTaskCoordinator(),
      initial: empty,
      publish: (snapshot) => { published.push(snapshot); },
    });

    await controller.checkRepositories();
    await controller.checkRepositories();

    expect(seen).toEqual([0, 1]);
    expect(published.at(-1)?.repositories).toHaveLength(2);
  });

  it("prevents a backup from overlapping an in-flight repository check", async () => {
    const pendingCheck = deferred<WorkspaceSnapshot>();
    const backupRepositories = vi.fn(async () => ({ repositories: [], tasks: [] }));
    const service: WorkspaceService = {
      runtime: "demo",
      bootstrap: vi.fn(),
      refreshWorkspace: vi.fn(async (current: WorkspaceSnapshot) => current),
      checkRepositories: vi.fn(() => pendingCheck.promise),
      backupRepositories,
      retryTask: vi.fn(),
      openBackupFolder: vi.fn(),
      checkForUpdates: vi.fn(),
    };
    const controller = createWorkspaceController({
      service,
      coordinator: createTaskCoordinator(),
      initial: empty,
      publish: vi.fn(),
    });

    const checking = controller.checkRepositories();
    await expect(controller.backupRepositories({
      mode: "updated",
      repositoryIds: [],
      backupRoot: "/backups",
    })).resolves.toEqual({ status: "skipped", reason: "busy" });
    expect(backupRepositories).not.toHaveBeenCalled();

    pendingCheck.resolve(empty);
    await expect(checking).resolves.toEqual({ status: "completed", value: empty });
  });

  it("runs task retries in the same single-flight lane as checks and backups", async () => {
    const pendingRetry = deferred<WorkspaceSnapshot>();
    const next = { ...empty, tasks: [{
      id: "retry-1",
      kind: "Backup repositories",
      target: "example/repo",
      progress: "0 / 1",
      status: "queued",
      summary: "retry queued",
      retryable: false,
      log: [],
    }] };
    const service: WorkspaceService = {
      runtime: "tauri",
      bootstrap: vi.fn(),
      refreshWorkspace: vi.fn(async (current: WorkspaceSnapshot) => current),
      checkRepositories: vi.fn(async () => empty),
      backupRepositories: vi.fn(async () => ({ repositories: [], tasks: [] })),
      retryTask: vi.fn(() => pendingRetry.promise),
      openBackupFolder: vi.fn(),
      checkForUpdates: vi.fn(),
    };
    const publish = vi.fn();
    const controller = createWorkspaceController({
      service,
      coordinator: createTaskCoordinator(),
      initial: empty,
      publish,
    });

    const retrying = controller.retryTask("task-1");
    await expect(controller.checkRepositories()).resolves.toEqual({ status: "skipped", reason: "busy" });
    await expect(controller.backupRepositories({
      mode: "updated",
      repositoryIds: [],
      backupRoot: "/backups",
    })).resolves.toEqual({ status: "skipped", reason: "busy" });

    pendingRetry.resolve(next);
    await expect(retrying).resolves.toEqual({ status: "completed", value: next });
    expect(publish).toHaveBeenCalledWith(next);
  });

  it.each([
    {
      operation: "repository check",
      start(controller: WorkspaceController) {
        return controller.checkRepositories();
      },
      resolve(
        pendingCheck: ReturnType<typeof deferred<WorkspaceSnapshot>>,
        _pendingBackup: ReturnType<typeof deferred<{ repositories: []; tasks: [] }>>,
        _pendingRetry: ReturnType<typeof deferred<WorkspaceSnapshot>>,
      ) {
        pendingCheck.resolve(empty);
      },
    },
    {
      operation: "backup",
      start(controller: WorkspaceController) {
        return controller.backupRepositories({
          mode: "updated",
          repositoryIds: [],
          backupRoot: "/backups",
        });
      },
      resolve(
        _pendingCheck: ReturnType<typeof deferred<WorkspaceSnapshot>>,
        pendingBackup: ReturnType<typeof deferred<{ repositories: []; tasks: [] }>>,
        _pendingRetry: ReturnType<typeof deferred<WorkspaceSnapshot>>,
      ) {
        pendingBackup.resolve({ repositories: [], tasks: [] });
      },
    },
    {
      operation: "task retry",
      start(controller: WorkspaceController) {
        return controller.retryTask("task-1");
      },
      resolve(
        _pendingCheck: ReturnType<typeof deferred<WorkspaceSnapshot>>,
        _pendingBackup: ReturnType<typeof deferred<{ repositories: []; tasks: [] }>>,
        pendingRetry: ReturnType<typeof deferred<WorkspaceSnapshot>>,
      ) {
        pendingRetry.resolve(empty);
      },
    },
  ])("supersedes a late $operation result when an external snapshot arrives", async ({ start, resolve }) => {
    const pendingCheck = deferred<WorkspaceSnapshot>();
    const pendingBackup = deferred<{ repositories: []; tasks: [] }>();
    const pendingRetry = deferred<WorkspaceSnapshot>();
    const service: WorkspaceService = {
      runtime: "demo",
      bootstrap: vi.fn(),
      refreshWorkspace: vi.fn(async (current: WorkspaceSnapshot) => current),
      checkRepositories: vi.fn(() => pendingCheck.promise),
      backupRepositories: vi.fn(() => pendingBackup.promise),
      retryTask: vi.fn(() => pendingRetry.promise),
      openBackupFolder: vi.fn(),
      checkForUpdates: vi.fn(),
    };
    const publish = vi.fn();
    const controller = createWorkspaceController({
      service,
      coordinator: createTaskCoordinator(),
      initial: empty,
      publish,
    });
    const newer: WorkspaceSnapshot = {
      repositories: [],
      skills: [],
      plugins: [],
      tasks: [],
    };

    const running = start(controller);
    controller.replaceSnapshot(newer);
    await expect(controller.checkRepositories()).resolves.toEqual({
      status: "skipped",
      reason: "busy",
    });
    resolve(pendingCheck, pendingBackup, pendingRetry);

    await expect(running).resolves.toEqual({ status: "superseded" });
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(newer);
    expect(service.refreshWorkspace).toHaveBeenCalledOnce();
    expect(controller.snapshot()).toBe(newer);
  });

  it("does not treat a UI-only optimistic task overlay as newer persisted state", async () => {
    const pendingCheck = deferred<WorkspaceSnapshot>();
    const service: WorkspaceService = {
      runtime: "demo",
      bootstrap: vi.fn(),
      refreshWorkspace: vi.fn(async (current: WorkspaceSnapshot) => current),
      checkRepositories: vi.fn(() => pendingCheck.promise),
      backupRepositories: vi.fn(),
      retryTask: vi.fn(),
      openBackupFolder: vi.fn(),
      checkForUpdates: vi.fn(),
    };
    const publish = vi.fn();
    const controller = createWorkspaceController({
      service,
      coordinator: createTaskCoordinator(),
      initial: empty,
      publish,
    });
    const running = controller.checkRepositories();
    controller.replaceSnapshot({
      ...empty,
      tasks: [{
        id: "pending-check",
        kind: "Check remote state",
        target: "All repositories",
        progress: "…",
        status: "running",
        summary: "check started",
        retryable: false,
        log: ["check started"],
        optimistic: true,
      }],
    });

    pendingCheck.resolve(empty);

    await expect(running).resolves.toEqual({ status: "completed", value: empty });
    expect(publish).toHaveBeenCalledWith(empty);
  });

  it("does not supersede its own published snapshot when React feeds back the same domain references", async () => {
    const next: WorkspaceSnapshot = {
      ...empty,
      repositories: [{
        id: "repo-1",
        name: "example/repo",
        type: "skill repo",
        ref: "main",
        skills: 1,
        remoteSha: "abc",
        backupEnabled: true,
        lastBackupSha: "none",
        backupStatus: "never-backed-up",
        checkStatus: "success",
      }],
    };
    const service: WorkspaceService = {
      runtime: "demo",
      bootstrap: vi.fn(),
      refreshWorkspace: vi.fn(async (current: WorkspaceSnapshot) => current),
      checkRepositories: vi.fn(async () => next),
      backupRepositories: vi.fn(),
      retryTask: vi.fn(),
      openBackupFolder: vi.fn(),
      checkForUpdates: vi.fn(),
    };
    let controller!: WorkspaceController;
    const publish = vi.fn((snapshot: WorkspaceSnapshot) => {
      controller.replaceSnapshot({ ...snapshot });
    });
    controller = createWorkspaceController({
      service,
      coordinator: createTaskCoordinator(),
      initial: empty,
      publish,
    });

    await expect(controller.checkRepositories()).resolves.toEqual({
      status: "completed",
      value: next,
    });
    expect(publish).toHaveBeenCalledOnce();
    expect(controller.snapshot()).toEqual(next);
  });

  it("refreshes again after a newer mutation supersedes the first committed-state read", async () => {
    const pendingCheck = deferred<WorkspaceSnapshot>();
    const firstRead = deferred<WorkspaceSnapshot>();
    const secondRead = deferred<WorkspaceSnapshot>();
    const committedTask = { id: "backup-b", kind: "Backup repositories", target: "B", progress: "1 / 1", status: "success", summary: "B saved", retryable: false, log: [] };
    const changed = { ...empty, tasks: [committedTask] };
    const newer = { ...changed, plugins: [] };
    const refreshWorkspace = vi.fn()
      .mockImplementationOnce(() => firstRead.promise)
      .mockImplementationOnce(() => secondRead.promise);
    const publish = vi.fn();
    const controller = createWorkspaceController({
      service: { checkRepositories: vi.fn(() => pendingCheck.promise), backupRepositories: vi.fn(), retryTask: vi.fn(), refreshWorkspace },
      coordinator: createTaskCoordinator(), initial: empty, publish,
    });
    const running = controller.checkRepositories();
    controller.replaceSnapshot(changed);
    pendingCheck.resolve(empty);
    await vi.waitFor(() => expect(refreshWorkspace).toHaveBeenCalledOnce());
    expect(controller.isBusy()).toBe(true);
    controller.replaceSnapshot(newer);
    firstRead.resolve(changed);
    await vi.waitFor(() => expect(refreshWorkspace).toHaveBeenCalledTimes(2));
    expect(publish).not.toHaveBeenCalled();
    secondRead.resolve(newer);
    await expect(running).resolves.toEqual({ status: "superseded" });
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(newer);
    expect(controller.snapshot().tasks).toEqual([committedTask]);
    expect(controller.isBusy()).toBe(false);
  });

  it("stops refresh convergence on lifecycle invalidation and releases the foreground lane", async () => {
    const pendingCheck = deferred<WorkspaceSnapshot>();
    const pendingRead = deferred<WorkspaceSnapshot>();
    const refreshWorkspace = vi.fn(() => pendingRead.promise);
    const publish = vi.fn();
    const controller = createWorkspaceController({
      service: { checkRepositories: vi.fn(() => pendingCheck.promise), backupRepositories: vi.fn(), retryTask: vi.fn(), refreshWorkspace },
      coordinator: createTaskCoordinator(), initial: empty, publish,
    });
    const running = controller.checkRepositories();
    controller.invalidate(true);
    pendingCheck.resolve(empty);
    await vi.waitFor(() => expect(refreshWorkspace).toHaveBeenCalledOnce());
    controller.invalidate();
    pendingRead.resolve(empty);
    await expect(running).resolves.toEqual({ status: "superseded" });
    expect(publish).not.toHaveBeenCalled();
    expect(refreshWorkspace).toHaveBeenCalledOnce();
    expect(controller.isBusy()).toBe(false);
  });

  it("reports refresh failures without publishing an outdated operation response", async () => {
    const pendingCheck = deferred<WorkspaceSnapshot>();
    const error = new Error("refresh unavailable");
    const publish = vi.fn();
    const controller = createWorkspaceController({
      service: { checkRepositories: vi.fn(() => pendingCheck.promise), backupRepositories: vi.fn(), retryTask: vi.fn(), refreshWorkspace: vi.fn().mockRejectedValue(error) },
      coordinator: createTaskCoordinator(), initial: empty, publish,
    });
    const running = controller.checkRepositories();
    controller.invalidate(true);
    pendingCheck.resolve(empty);
    await expect(running).resolves.toEqual({ status: "failed", error });
    expect(publish).not.toHaveBeenCalled();
    expect(controller.isBusy()).toBe(false);
  });

  it("reads persisted failure diagnostics before returning the original operation error", async () => {
    const error = new Error("download failed");
    const failure: WorkspaceSnapshot = { ...empty, tasks: [{
      id: "failed-check", kind: "Check remote state", target: "All repositories",
      progress: "0 / 1", status: "failed", summary: error.message, retryable: true,
      log: ["example/repo failed [github_timeout] details: status=504"],
    }] };
    const publish = vi.fn();
    const refreshWorkspace = vi.fn().mockResolvedValue(failure);
    const controller = createWorkspaceController({
      service: { checkRepositories: vi.fn().mockRejectedValue(error), backupRepositories: vi.fn(), retryTask: vi.fn(), refreshWorkspace },
      coordinator: createTaskCoordinator(), initial: empty, publish,
    });
    await expect(controller.checkRepositories()).resolves.toEqual({ status: "failed", error });
    expect(publish).toHaveBeenCalledWith(failure);
    expect(controller.snapshot().tasks[0].log[0]).toContain("status=504");
  });

  it("keeps the operation error when reading its persisted diagnostics also fails", async () => {
    const error = new Error("original network failure");
    const refreshWorkspace = vi.fn().mockRejectedValue(new Error("database unavailable"));
    const controller = createWorkspaceController({
      service: { checkRepositories: vi.fn().mockRejectedValue(error), backupRepositories: vi.fn(), retryTask: vi.fn(), refreshWorkspace },
      coordinator: createTaskCoordinator(), initial: empty, publish: vi.fn(),
    });
    await expect(controller.checkRepositories()).resolves.toEqual({ status: "failed", error });
    expect(refreshWorkspace).toHaveBeenCalledOnce();
    expect(controller.isBusy()).toBe(false);
  });

  it("discards a pending failure refresh after lifecycle invalidation", async () => {
    const pendingRead = deferred<WorkspaceSnapshot>();
    const refreshWorkspace = vi.fn(() => pendingRead.promise);
    const publish = vi.fn();
    const controller = createWorkspaceController({
      service: { checkRepositories: vi.fn().mockRejectedValue(new Error("network failure")), backupRepositories: vi.fn(), retryTask: vi.fn(), refreshWorkspace },
      coordinator: createTaskCoordinator(), initial: empty, publish,
    });
    const running = controller.checkRepositories();
    await vi.waitFor(() => expect(refreshWorkspace).toHaveBeenCalledOnce());
    controller.invalidate();
    pendingRead.resolve(empty);
    await expect(running).resolves.toEqual({ status: "superseded" });
    expect(publish).not.toHaveBeenCalled();
  });

});
