type RepositoryBackupState = {
  id: string;
  sourceType?: string;
  backupEnabled: boolean;
  backupStatus: string;
  checkStatus?: string;
};

export function repositoryCheckFailed(repository: RepositoryBackupState): boolean {
  return repository.checkStatus !== "archived"
    && (repository.checkStatus === "failed" || repository.backupStatus === "check-failed");
}

/** Selection is independent: watching-only repositories remain selectable. */
export function isRepositoryBackupEligible(repository: RepositoryBackupState): boolean {
  return repository.sourceType === "github" && repository.backupEnabled
    && repository.checkStatus !== "archived" && !repositoryCheckFailed(repository);
}

export function needsRepositoryBackup(repository: RepositoryBackupState): boolean {
  return isRepositoryBackupEligible(repository)
    && ["updated-not-backed-up", "never-backed-up"].includes(repository.backupStatus);
}

/** Confirmation also accounts for failed checks, without submitting those IDs. */
export function repositoryBackupCandidates<T extends RepositoryBackupState>(
  repositories: T[],
  mode: string,
  repositoryIds: string[],
): T[] {
  const selectedIds = new Set(repositoryIds);
  return repositories.filter((repository) =>
    repository.sourceType === "github" && repository.backupEnabled && repository.checkStatus !== "archived"
    && (mode === "selected"
      ? selectedIds.has(repository.id)
      : mode === "all" || repositoryCheckFailed(repository) || needsRepositoryBackup(repository)));
}

export function repositoryBackupTargets<T extends RepositoryBackupState>(
  repositories: T[],
  mode: string,
  repositoryIds: string[],
): T[] {
  return repositoryBackupCandidates(repositories, mode, repositoryIds).filter(isRepositoryBackupEligible);
}

export function repositoryCounts(repositories: (RepositoryBackupState & { type: string })[]) {
  return {
    total: repositories.length,
    skill: repositories.filter((repo) => repo.type === "skill repo").length,
    generic: repositories.filter((repo) => repo.type === "generic repo").length,
    unknown: repositories.filter((repo) => repo.type === "unknown").length,
    backed: repositories.filter((repo) => isRepositoryBackupEligible(repo) && repo.backupStatus === "backed-up-latest").length,
    excluded: repositories.filter((repo) => !repo.backupEnabled && repo.checkStatus !== "archived").length,
    updated: repositories.filter((repo) => isRepositoryBackupEligible(repo) && repo.backupStatus === "updated-not-backed-up").length,
    failed: repositories.filter(repositoryCheckFailed).length,
  };
}
