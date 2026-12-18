import { useEffect, useRef, useState } from "react";
import { Button, Modal } from "./UiPrimitives";
import { CredentialAgentGuide } from "./CredentialAgentGuide";
import type { CredentialTransport } from "./credentialTypes";
import type { WorkspaceAgentRequest, WorkspaceSession } from "./workspaceAgent";

type Operation = WorkspaceAgentRequest["action"] | "refresh";
type Props = {
  language: string;
  demo: boolean;
  transport: CredentialTransport;
  access: {
    changed?: boolean;
    session?: WorkspaceSession;
    copyText: (text: string) => Promise<void>;
    refresh: (active: () => boolean) => Promise<void>;
  };
};

export function WorkspaceAgentSettings({ language, demo, access, transport }: Props) {
  const zh = language === "zh";
  const session = demo ? undefined : access.session;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [confirm, setConfirm] = useState<"enable" | "refresh" | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const generation = useRef(0);

  useEffect(() => {
    setEnabled(null);
    setConfirm(null);
    if (session) void run("status");
    return () => { generation.current += 1; };
  }, [session]);

  async function run(action: Operation) {
    if (!session) return;
    const token = ++generation.current;
    const active = () => generation.current === token;
    setPending(action);
    setConfirm(null);
    setError("");
    setMessage("");
    try {
      if (action === "refresh") {
        await access.refresh(active);
        if (active()) setMessage(zh ? "已重新读取应用数据。" : "App data reloaded.");
        return;
      }
      const result = await session({ action });
      if (!active()) return;
      if (typeof result?.enabled !== "boolean") throw new Error();
      setEnabled(result.enabled);
    } catch {
      if (!active()) return;
      if (action === "refresh") {
        setError(zh ? "未能刷新应用数据，请重试。" : "App data could not be reloaded. Retry.");
      } else {
        setEnabled(null);
        setError(zh
          ? "无法确认工作区访问状态。请检查是否有其他实例开启访问，再重新检查。"
          : "Access status is unknown. Check for another running instance and retry.");
      }
    } finally {
      if (active()) setPending(null);
    }
  }

  const title = zh ? "Agent 接入" : "Agent access";
  const scope = zh
    ? "开启后，同一系统用户下任何能启动本应用的本机进程都能通过本应用读写提示词和备注、安装和同步技能、操作 GitHub。敏感操作另需确认，凭据访问单独授权。"
    : "Any local process running as your OS user that can launch this app can use it to read and edit prompts and notes, install and sync Skills, and operate GitHub. Sensitive actions require confirmation. Vault access is separate.";
  const duration = zh
    ? "应用重启后默认关闭。关闭访问不会撤销已开始的操作。"
    : "Access resets to off on restart. Disabling access does not undo operations already started.";
  const reloadWarning = zh
    ? "将重新读取工作区和已保存的设置，并关闭详情。未保存的设置和备注草稿可能丢失，建议先保存。"
    : "Reloading the workspace and saved settings closes detail panels. Save any pending settings and note drafts first or you may lose them.";
  const busy = pending !== null;
  const changingAccess = pending === "enable" || pending === "disable" || pending === "status";

  return <section className="settings-section wide" aria-label={title}>
    <header className="settings-section-header">
      <h2>{title}</h2>
      <Button onClick={() => setShowGuide(true)}>{zh ? "接入说明" : "Connection guide"}</Button>
    </header>
    {showGuide && <CredentialAgentGuide transport={transport} language={language}
      copyText={access.copyText} onClose={() => setShowGuide(false)} />}
    {!session ? <p className="settings-note">{demo
      ? (zh ? "浏览器演示不会启用工作区访问，请在桌面应用中设置。" : "Use the desktop app to enable access. Browser demo access is disabled.")
      : (zh ? "当前版本无法管理工作区访问。" : "Workspace access is unavailable in this version.")}</p>
      : <div className="settings-section-body">
        {access.changed && <p className="settings-note warning" role="alert">{zh
          ? "已保存的设置有变动。定时任务按最新设置运行，当前表单保留原值。请刷新应用数据后再编辑或同步。"
          : "Saved settings changed. Schedules use the latest settings. Reload app data before editing or syncing."}</p>}
        <div className="status-card">
          <div>
            {zh ? "工作区访问" : "Workspace access"}<br />
            <strong aria-live="polite">{pending === "status" ? (zh ? "正在检查" : "Checking")
              : enabled === null ? (zh ? "状态未知" : "Unknown")
              : enabled ? (zh ? "本次运行已开启" : "On for this session") : (zh ? "已关闭" : "Off")}</strong>
          </div>
          {enabled === null && !busy && <Button onClick={() => void run("status")}>
            {zh ? "重新检查" : "Check again"}
          </Button>}
          {enabled === false
            ? <Button disabled={busy} onClick={() => setConfirm("enable")}>
                {zh ? "允许本次运行" : "Allow for this session"}
              </Button>
            : <Button disabled={changingAccess} onClick={() => void run("disable")}>
                {zh ? "关闭工作区访问" : "Disable workspace access"}
              </Button>}
        </div>
        <p className="settings-note">{zh
          ? "开启后，同一用户下的本机进程可读写工作区。重启后须重新开启。凭据库需单独授权。"
          : "Local processes under your OS account can read and edit the workspace until restart. Authorize credential access separately in Credential vault."}</p>
        <div className="settings-section-header">
          <p className="settings-note">{zh ? "Agent 修改后" : "After Agent edits"}</p>
          <Button disabled={busy} onClick={() => setConfirm("refresh")}>
            {zh ? "刷新应用数据" : "Reload app data"}
          </Button>
        </div>
        {message && <p className="settings-note" role="status">{message}</p>}
        {error && <p className="settings-note warning" role="alert">{error}</p>}
        {confirm && <Modal
          title={confirm === "enable"
            ? (zh ? "允许本机 Agent 访问工作区？" : "Allow local Agents to access the workspace?")
            : (zh ? "刷新应用数据？" : "Reload app data?")}
          closeLabel={zh ? "关闭" : "Close"}
          onClose={() => setConfirm(null)}
          footer={<>
            <Button onClick={() => setConfirm(null)}>{zh ? "取消" : "Cancel"}</Button>
            <Button variant="primary" onClick={() => void run(confirm)}>
              {confirm === "enable" ? (zh ? "确认开启" : "Enable access") : (zh ? "确认刷新" : "Reload")}
            </Button>
          </>}
        >
          {confirm === "enable" ? <><p>{scope}</p><p>{duration}</p></> : <p>{reloadWarning}</p>}
        </Modal>}
      </div>}
  </section>;
}
