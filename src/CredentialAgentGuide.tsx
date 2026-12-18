import { useEffect, useId, useRef, useState } from "react";
import { Button, Modal } from "./UiPrimitives";
import { credentialError } from "./credentialTypes";
import type { AgentGuideScope, CredentialAgentClient, CredentialResults, CredentialTransport } from "./credentialTypes";

const CLIENTS: [CredentialAgentClient, string][] = [["codex", "Codex"], ["claude_code", "Claude Code"], ["workbuddy", "WorkBuddy"], ["deepseek_harness", "DeepSeek Harness"], ["generic", "通用 MCP / Generic MCP"]];
type Guide = CredentialResults["agent_guide"];

function unavailableReason(reason: string | null, language: string) {
  const zh = language === "zh";
  if (reason === "demo_native_only") return zh
    ? "浏览器演示不能复制可执行配置，请在桌面版中生成接入说明。"
    : "Open the desktop app to generate a working configuration. The browser demo cannot copy one.";
  if (reason) return credentialError({ code: reason }, language);
  return zh ? "接入尚未就绪，暂不能复制配置。" : "The connection is not ready; configuration cannot be copied yet.";
}

export function CredentialAgentGuide({ transport, language, copyText, onClose }: {
  transport: CredentialTransport; language: string; copyText: (text: string) => Promise<void>; onClose: () => void;
}) {
  const zh = language === "zh";
  const scopeName = useId();
  const [client, setClient] = useState<CredentialAgentClient>("codex");
  const [scope, setScope] = useState<AgentGuideScope>("vault");
  const [guide, setGuide] = useState<Guide | null>(null);
  const [pending, setPending] = useState(true);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  // The selection changes before its effect runs. Never show or copy the last
  // response for a different selection, even for one paint.
  const loading = pending || !!guide && (guide.client !== client || guide.scope !== scope);
  const showPreview = guide?.ready ?? loading;

  async function requestGuide() {
    const result = await transport.request({ action: "agent_guide", client, scope });
    if (result.client !== client || result.scope !== scope ||
        (result.ready && (result.serverName !== "skill_repo_tracker" || !result.text.trim() || result.reason ||
          (scope === "vault" ? !result.vaultId : result.vaultId !== null)))) {
      throw new Error("invalid_agent_guide");
    }
    return result;
  }

  useEffect(() => {
    const token = ++generation.current;
    setPending(true); setCopying(false); setError(""); setMessage("");
    void requestGuide().then((result) => {
      if (token === generation.current) setGuide(result);
    }).catch((failure: unknown) => {
      if (token === generation.current) {
        setGuide(null);
        setError(credentialError(failure, language));
      }
    }).finally(() => { if (token === generation.current) setPending(false); });
    return () => { generation.current += 1; };
  }, [transport, client, scope, language]);

  async function copy() {
    if (!guide?.ready || loading || copying) return;
    const token = generation.current;
    setCopying(true); setError(""); setMessage("");
    let checked = false;
    try {
      // Recheck the exact selection and vault identity without changing either authorization.
      const current = await requestGuide();
      if (token !== generation.current) return;
      checked = true;
      setGuide(current);
      if (!current.ready) return;
      if (current.vaultId !== guide.vaultId) {
        setError(zh ? "凭据库已切换。请在凭据页确认当前库后再复制。" : "The vault changed. Check the current vault in Credentials before copying.");
        return;
      }
      if (current.text !== guide.text) {
        setError(zh ? "接入信息已变化，请核对新说明后再复制。" : "Connection details changed. Review the new guide before copying.");
        return;
      }
      await copyText(current.text);
      if (token === generation.current) setMessage(zh
        ? "已复制接入说明。请在客户端完成配置并验证连接。"
        : "The selected guide was copied. Complete setup and verify the connection in your client.");
    } catch (failure) {
      if (token !== generation.current) return;
      if (!checked) setGuide(null);
      setError(checked ? (zh ? "未能复制接入说明，请重试。" : "Could not copy the connection guide. Retry.") : credentialError(failure, language));
    } finally {
      if (token === generation.current) setCopying(false);
    }
  }

  return <div className="credential-guide">
    <Modal title={zh ? "Agent 接入说明" : "Agent connection guide"} closeLabel={zh ? "关闭" : "Close"} onClose={onClose}
      footer={<>
        <Button onClick={onClose}>{zh ? "关闭" : "Close"}</Button>
        <Button variant="primary" disabled={loading || !guide?.ready} pending={copying} onClick={() => void copy()}>
          {zh ? "复制说明给 Agent" : "Copy guide for Agent"}
        </Button>
      </>}>
      <label className="credential-field">
        <span>Agent</span>
        <select data-autofocus disabled={copying} value={client} onChange={(event) => setClient(event.target.value as CredentialAgentClient)}>
          {CLIENTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <fieldset className="credential-guide-scope">
        <legend>{zh ? "接入范围" : "Connection scope"}</legend>
        <label>
          <input type="radio" name={scopeName} value="vault" disabled={copying} checked={scope === "vault"} onChange={() => setScope("vault")} />
          {zh ? "仅接入凭据库" : "Credential vault only"}
        </label>
        <label>
          <input type="radio" name={scopeName} value="all" disabled={copying} checked={scope === "all"} onChange={() => setScope("all")} />
          {zh ? "同时接入全部能力" : "All capabilities"}
        </label>
      </fieldset>
      <p className="credential-hint">{scope === "vault"
        ? (zh ? "一个 MCP 服务提供 4 个凭据工具。使用前需开启凭据共享并解锁。"
          : "One MCP server provides 4 vault tools. Enable sharing and unlock the vault to use them.")
        : (zh ? "一个 MCP 服务提供 68 个工具。凭据库和工作区分别授权，锁库后仍可使用已授权的工作区。"
          : "One MCP server provides 68 tools. Authorize each area separately. The workspace can stay active while the vault is locked.")}</p>
      {loading ? <p className={showPreview ? "credential-guide-text" : undefined} role="status">
        {zh ? "正在生成说明…" : "Generating guide…"}
      </p> : guide && (
        guide.ready
          ? <pre tabIndex={0} role="region" aria-label={zh ? "接入说明预览" : "Guide preview"} className="credential-guide-text">{guide.text}</pre>
          : <p className="credential-error" role="status">{unavailableReason(guide.reason, language)}</p>
      )}
      {!loading && message && <p role="status">{message}</p>}
      {!loading && error && <p className="credential-error" role="alert">{error}</p>}
      {showPreview && (loading || !message) && <p className="credential-hint">{zh
        ? "说明不含主密码和访问码。复制不会更改配置或授权。"
        : "The guide excludes passwords and access codes. Copying changes no settings or permissions."}</p>}
    </Modal>
  </div>;
}
