import type { GitHubRepository, UiRepository } from "./api";
import type {
  AppService,
  BackupRequest,
  BackupResult,
  WorkspaceSnapshot,
} from "./appService";
import type { CoordinatedTaskResult, TaskCoordinator } from "./taskCoordinator";

export type WorkspaceController = {
  replaceSnapshot(snapshot: WorkspaceSnapshot): void;
  snapshot(): WorkspaceSnapshot;
  runWorkspaceTask<T extends WorkspaceSnapshot>(
    operation: (current: WorkspaceSnapshot) => Promise<T>,
  ): Promise<CoordinatedTaskResult<T>>;
  checkRepositories(): Promise<CoordinatedTaskResult<WorkspaceSnapshot>>;
  backupRepositories(
    request: Omit<BackupRequest, keyof WorkspaceSnapshot>,
  ): Promise<CoordinatedTaskResult<BackupResult>>;
  retryTask(taskId: string): Promise<CoordinatedTaskResult<WorkspaceSnapshot>>;
  invalidate(refreshPersistedState?: boolean): void;
  isBusy(): boolean;
};

export function createWorkspaceController(options: {
  service: Pick<AppService, "checkRepositories" | "backupRepositories" | "retryTask" | "refreshWorkspace">;
  coordinator: TaskCoordinator;
  initial: WorkspaceSnapshot;
  publish: (snapshot: WorkspaceSnapshot) => void | Promise<void>;
}): WorkspaceController {
  let current = options.initial;
  let refreshNeeded = false;

  const persistedTasksMatch = (snapshot: WorkspaceSnapshot) => {
    const currentTasks = current.tasks.filter((task) => !task.optimistic);
    const nextTasks = snapshot.tasks.filter((task) => !task.optimistic);
    return currentTasks.length === nextTasks.length
      && currentTasks.every((task, index) => task === nextTasks[index]);
  };

  const hasChangedSnapshot = (snapshot: WorkspaceSnapshot) => (
    snapshot.repositories !== current.repositories
    || snapshot.skills !== current.skills
    || snapshot.plugins !== current.plugins
    || !persistedTasksMatch(snapshot)
  );

  async function publishSnapshot(snapshot: WorkspaceSnapshot) {
    current = snapshot;
    await options.publish(snapshot);
  }

  async function run<T>(operation: () => Promise<T>, publish: (result: T) => Promise<void>): Promise<CoordinatedTaskResult<T>> {
    const result = await options.coordinator.run(operation, publish);
    if (result.status !== "failed" && (result.status !== "superseded" || !refreshNeeded)) return result;
    // Failed commands may already have saved diagnostics. Read committed state
    // in a fresh generation, preserving the original failure if this read fails.
    let refresh: CoordinatedTaskResult<WorkspaceSnapshot>;
    do {
      refreshNeeded = false;
      refresh = await options.coordinator.run(() => options.service.refreshWorkspace(current), publishSnapshot);
    } while (refresh.status === "superseded" && refreshNeeded);
    if (refresh.status === "superseded") return refresh;
    if (result.status === "failed") return result;
    return refresh.status === "failed" ? refresh : result;
  }

  return {
    replaceSnapshot(snapshot) {
      // App reconstructs the snapshot wrapper on every render. Only changed
      // domain references mean state advanced outside this controller. The
      // same references are the controller's own publish feeding back through
      // React. UI-only optimistic task overlays also must not supersede the
      // persisted operation that will replace them when it settles.
      if (options.coordinator.isBusy() && hasChangedSnapshot(snapshot)) {
        refreshNeeded = true;
        options.coordinator.invalidate();
      }
      current = snapshot;
    },
    snapshot() {
      return current;
    },
    runWorkspaceTask<T extends WorkspaceSnapshot>(operation: (current: WorkspaceSnapshot) => Promise<T>) {
      return run(() => operation(current), publishSnapshot);
    },
    checkRepositories() {
      return run(() => options.service.checkRepositories(current), publishSnapshot);
    },
    backupRepositories(request) {
      return run(
        () => options.service.backupRepositories({ ...current, ...request }),
        async (next) => {
          current = { ...current, ...next };
          await options.publish(current);
        },
      );
    },
    retryTask(taskId) {
      return run(
        () => options.service.retryTask(taskId, current),
        async (next) => {
          current = next;
          await options.publish(next);
        },
      );
    },
    invalidate(refreshPersistedState = false) {
      // Unmount invalidation suppresses further reads; persisted mutations opt in.
      refreshNeeded = refreshPersistedState;
      options.coordinator.invalidate();
    },
    isBusy() {
      return options.coordinator.isBusy();
    },
  };
}

export function archivedIds(rows: UiRepository[]) {
  return new Set(rows.filter(row => row.checkStatus === "archived").map(row => row.id));
}

// A cached GitHub catalog must not offer to untrack a branch that became history.
export function activeCatalog(catalog: GitHubRepository[], rows: UiRepository[]) {
  const archived = archivedIds(rows);
  if (!archived.size) return catalog;
  const defaults = new Map(rows.filter(row => row.sourceType === "github" && row.ref === row.branch && !archived.has(row.id))
    .map(row => [row.name.toLowerCase(), row]));
  return catalog.map(item => {
    if (!item.trackedRepoId || !archived.has(item.trackedRepoId)) return item;
    const next = defaults.get(item.fullName.toLowerCase());
    return { ...item, trackedRepoId: next?.id, defaultBranch: next?.ref ?? item.defaultBranch };
  });
}

// Verify the requested transition before publishing a success or changing the selected repository.
export async function applyRepositoryAction(
  service: Pick<AppService, "switchRepositoryBranch" | "scanRepositoryContents">,
  current: WorkspaceSnapshot,
  repo: UiRepository,
  targetRef: string | undefined,
  invalidResult: string,
) {
  const next = targetRef
    ? await service.switchRepositoryBranch(repo.id, repo.ref, targetRef, current)
    : await service.scanRepositoryContents(repo.id, current);
  const source = next.repositories.find(item => item.id === repo.id);
  const target = targetRef ? next.repositories.find(item =>
    item.name.toLowerCase() === repo.name.toLowerCase() && item.ref === targetRef && item.id !== repo.id) : source;
  if (!target || target.checkStatus !== "success" || (targetRef ? source?.checkStatus !== "archived" : target.scanPending)) {
    throw new Error(target?.checkError || invalidResult);
  }
  return { ...next, targetId: target.id };
}
