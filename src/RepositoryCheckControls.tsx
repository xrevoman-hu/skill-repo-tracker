import { useState } from "react";
import type { RepositoryReadme, UiRepository } from "./api";
import { Button, Detail, Modal, Section, Tag } from "./UiPrimitives";
import { repositoryCheckFailed } from "./repositoryBackup";

type Translate = (key: string) => string;

export function RepositoryCheckCell({ repo, t, language }: {
  repo: UiRepository;
  language: string;
  t: Translate;
}) {
  const error = repositoryCheckFailed(repo) && repo.checkError;
  return <td title={error || undefined}>
    <Tag value={repo.checkStatus || "unknown"} language={language} />
    {error && <span className="subtext error-note">{error}</span>}
    {repo.scanPending && repo.checkStatus !== "archived" && <span className="subtext">{t("scanPending")}</span>}
  </td>;
}

export function RepositoryBackupTag({ repo, language }: { repo: UiRepository; language: string }) {
  const value = repo.checkStatus === "archived" ? "archived"
    : !repo.backupEnabled ? "backup-excluded" : repositoryCheckFailed(repo) ? "check-failed" : repo.backupStatus;
  return <Tag value={value} language={language} />;
}

export type RepositoryActions = {
  busy: boolean;
  blockSwitch: boolean;
  change: (repo: UiRepository, targetRef?: string) => Promise<void>;
  readme: (repoId: string) => Promise<RepositoryReadme>;
  readError: (error: unknown, fallback: string) => string;
};

type SourceProps = {
  repo: UiRepository;
  sourceUrl: React.ReactNode;
  remoteSha: string;
  actions: RepositoryActions;
  isPending: (key: string) => boolean;
  language: string;
  t: Translate;
};

export function RepositorySource({ repo, sourceUrl, remoteSha, actions, isPending, language, t }: SourceProps) {
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const archived = repo.checkStatus === "archived";
  const active = repo.sourceType === "github" && !archived;
  const failed = repositoryCheckFailed(repo);
  const suggested = active && failed ? repo.suggestedRef : null;
  const switching = isPending(`switch:${repo.id}`);
  const scanning = isPending(`scan:${repo.id}`);
  return (
    <Section title={t("source")}>
      <Detail label={repo.sourceType === "local" ? t("localSource") : t("sourceUrl")} value={sourceUrl} />
      <Detail label={t("defaultBranch")} value={repo.branch} />
      {repo.sourceType === "github" && <Detail label={t("ref")} value={repo.ref} mono />}
      <Detail label={t(failed || archived ? "lastKnownSha" : "remoteRevision")} value={remoteSha} mono />
      <Detail label={t("checkStatusLabel")} value={<Tag value={repo.checkStatus || "unknown"} language={language} />} />
      {failed && <p className="empty-note error-note">{repo.checkError || t("checkFailed")}</p>}
      {archived && <p className="empty-note">{t("archivedHelp")}</p>}
      {suggested && <>
        <Button variant="primary" disabled={actions.busy || actions.blockSwitch} pending={switching}
          pendingLabel={t("switchingBranch")} onClick={() => setConfirmation(suggested)}>
          {t("switchBranch")}
        </Button>
        {confirmation === suggested && <Modal title={t("switchBranch")} closeLabel={t("close")}
          onClose={() => setConfirmation(null)} footer={<>
            <Button onClick={() => setConfirmation(null)}>{t("cancel")}</Button>
            <Button variant="primary" pending={switching} pendingLabel={t("switchingBranch")}
              disabled={actions.busy || actions.blockSwitch}
              onClick={() => {
                setConfirmation(null);
                void actions.change(repo, confirmation);
              }}>{t("confirmSwitch")}</Button>
          </>}>
          <p><strong>{repo.name}</strong></p>
          <p className="mono"><bdi>{repo.ref}</bdi> → <bdi>{confirmation}</bdi></p>
          <p>{t("switchBranchHelp")}</p>
          <p>{t(repo.backupEnabled ? "switchBackupOn" : "switchBackupOff")}</p>
        </Modal>}
      </>}
      {active && <p className="empty-note">{t(repo.scanPending ? "scanPendingHelp" : "scanContentsHelp")}</p>}
      <ReadmePreview key={`${repo.id}:${repo.remoteSha}:${repo.scanPending}:${scanning}`}
        repoId={repo.id} actions={actions} t={t}
        scanButton={active && <Button variant={repo.scanPending ? "primary" : "secondary"}
          disabled={actions.busy} pending={scanning} pendingLabel={t("scanning")}
          onClick={() => actions.change(repo)}>{t("scanContents")}</Button>} />
    </Section>
  );
}

function ReadmePreview({ repoId, actions, scanButton, t }: {
  repoId: string;
  actions: RepositoryActions;
  scanButton: React.ReactNode;
  t: Translate;
}) {
  const [readme, setReadme] = useState<RepositoryReadme | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    if (loading) return;
    setError("");
    setLoading(true);
    try {
      setReadme(await actions.readme(repoId));
    } catch (cause: unknown) {
      setError(actions.readError(cause, t("readmeUnavailable")));
    } finally {
      setLoading(false);
    }
  }
  return <>
    <div className="inline-action-row">
      {scanButton}
      <Button onClick={load} disabled={loading}>{readme || error ? t("refreshReadme") : t("viewReadme")}</Button>
    </div>
    {(loading || error || readme) && <div className="markdown-preview-block">
      {loading && <p className="empty-note">{t("loading")}</p>}
      {error && <p className="empty-note error-note">{error}</p>}
      {readme && <>
        <div className="preview-meta mono">{readme.sourcePath}</div>
        <pre>{readme.readme}</pre>
      </>}
    </div>}
  </>;
}
