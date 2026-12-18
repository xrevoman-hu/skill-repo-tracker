import { useEffect, useRef, useState } from "react";
import { Button, Modal } from "./UiPrimitives";
import { deepSeekError, defaultConfig } from "./deepseek";
import type { DeepSeekConfig, DeepSeekPreferences, DeepSeekRequest, DeepSeekService } from "./deepseek";
import "./deepseek.css";

type Props = { service?: DeepSeekService; language: string };

export function DeepSeekSettings({ service, language }: Props) {
  const zh = language === "zh";
  const [saved, setSaved] = useState<DeepSeekPreferences>();
  const [config, setConfig] = useState(defaultConfig);
  const [apiKey, setApiKey] = useState("");
  const [dialogVisible, setDialogVisible] = useState(false);
  const [pending, setPending] = useState<DeepSeekRequest["action"]>();
  const [question, setQuestion] = useState<"discard" | "clear">();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  const busy = !!pending;
  const changed = !!apiKey || (!!saved && Object.keys(config).some((key) =>
    config[key as keyof DeepSeekConfig] !== saved.config[key as keyof DeepSeekConfig]));
  const valid = (["maxInputTokens", "maxOutputTokens"] as const).every((key) =>
    Number.isInteger(config[key]) && config[key] >= 1 && config[key] <= defaultConfig[key]);
  const promptLength = Array.from(config.notePrompt).length;
  const promptValid = !!config.notePrompt.trim() && promptLength <= 2000;
  const keyValid = !apiKey || !!apiKey.trim();
  const canSubmit = !busy && valid && keyValid && promptValid;

  useEffect(() => {
    setSaved(undefined);
    setDialogVisible(false);
    setApiKey("");
    if (service) void run({ action: "get" });
    return () => { generation.current += 1; };
  }, [service]);

  function close() {
    setMessage("");
    setDialogVisible(false);
    setApiKey("");
    setQuestion(undefined);
    setError("");
  }

  function requestClose() {
    if (busy) return;
    if (question) setQuestion(undefined);
    else if (changed) setQuestion("discard");
    else close();
  }

  async function run(request: DeepSeekRequest) {
    if (!service) return;
    const token = ++generation.current;
    setPending(request.action);
    setMessage("");
    setError("");
    setQuestion(undefined);
    try {
      const result = await service.deepSeekSettings(request);
      if (token !== generation.current) return;
      if (request.action === "test") {
        setMessage(zh ? "连接成功。测试不会改动已保存的参数。" : "Connected. Testing does not save changes.");
        return;
      }
      setSaved(result);
      if (request.action === "clearKey") {
        setApiKey("");
        setMessage(zh ? "已从钥匙串移除密钥。" : "Key removed from Keychain.");
      } else {
        setConfig(result.config);
        if (request.action === "save") {
          close();
          setMessage(zh ? "DeepSeek 配置已保存。" : "DeepSeek settings saved.");
        }
      }
    } catch (failure) {
      if (token === generation.current) setError(deepSeekError(failure, zh));
    } finally {
      if (token === generation.current) setPending(undefined);
    }
  }

  function sendConfig(action: "test" | "save") {
    if (canSubmit) {
      void run(apiKey ? { action, config, apiKey: apiKey.trim() } : { action, config });
    }
  }

  function edit(change: Partial<DeepSeekConfig>) {
    setConfig({ ...config, ...change });
    setError("");
    setMessage("");
  }

  const state = !service ? (zh ? "仅桌面版可配置" : "Desktop app only")
    : !saved ? (busy ? (zh ? "正在读取…" : "Loading…") : (zh ? "状态未知" : "Unknown"))
    : saved.keyConfigured ? (zh ? "密钥已保存" : "Key saved") : (zh ? "尚未配置密钥" : "Key not set");
  const feedback = error ? <p className="ds-error" role="alert">{error}</p>
    : message ? <p className="ds-status" role="status">{message}</p> : null;

  return <section className="settings-section wide ds-settings" aria-label={zh ? "AI 备注" : "AI notes"}>
    <header className="settings-section-header">
      <div>
        <h2>{zh ? "AI 备注" : "AI notes"}</h2>
        <p className="settings-note">DeepSeek {saved ? saved.config.model === "deepseek-flash" ? "Flash" : "V4 Pro" : ""} · {state}</p>
      </div>
      {service && <Button disabled={busy} onClick={() => {
        if (!saved) { void run({ action: "get" }); return; }
        setMessage("");
        setConfig(saved.config);
        setDialogVisible(true);
      }}>{saved || busy ? (zh ? "配置 DeepSeek" : "Configure DeepSeek") : (zh ? "重新读取" : "Retry")}</Button>}
    </header>
    {!dialogVisible && feedback}
    {dialogVisible && saved && <div className="ds-dialog" data-guard-close={changed || busy}>
      <Modal title={zh ? "配置 DeepSeek API" : "Configure DeepSeek API"} onClose={requestClose}
        closeLabel={zh ? "关闭" : "Close"} footer={question ? <>
          <span className="ds-confirm" role="alert">{question === "clear"
            ? (zh ? "立即移除已保存的密钥？" : "Remove the saved key now?")
            : (zh ? "放弃尚未保存的设置？" : "Discard unsaved changes?")}</span>
          <Button onClick={() => setQuestion(undefined)}>{zh ? "取消" : "Cancel"}</Button>
          <Button variant="danger" onClick={() => question === "clear" ? void run({ action: "clearKey" }) : close()}>
            {question === "clear" ? (zh ? "确认移除" : "Remove key") : (zh ? "放弃修改" : "Discard")}
          </Button>
        </> : <>
          <Button disabled={busy} onClick={requestClose}>{zh ? "取消" : "Cancel"}</Button>
          <Button disabled={!canSubmit || (!saved.keyConfigured && !apiKey)}
            onClick={() => sendConfig("test")}>{pending === "test" ? (zh ? "测试中…" : "Testing…") : (zh ? "测试连接" : "Test connection")}</Button>
          <Button variant="primary" disabled={!canSubmit}
            onClick={() => sendConfig("save")}>{pending === "save" ? (zh ? "保存中…" : "Saving…") : (zh ? "保存配置" : "Save settings")}</Button>
        </>}>
        <div className="ds-form">
          <div className="ds-row">
            <strong>api.deepseek.com</strong>
            <span>{state}</span>
            {saved.keyConfigured && <Button disabled={busy || !!question} onClick={() => setQuestion("clear")}>
              {zh ? "移除密钥" : "Remove saved key"}
            </Button>}
          </div>
          <label className="ds-field">
            {zh ? "API 密钥" : "API key"}
            <input autoComplete="off" data-autofocus type="password" spellCheck={false}
              placeholder={saved.keyConfigured ? (zh ? "留空沿用钥匙串中的密钥" : "Leave blank to keep the saved key") : ""}
              value={apiKey} disabled={busy || !!question}
              onChange={(event) => { setApiKey(event.target.value); setMessage(""); setError(""); }} />
          </label>
          <p>{zh ? "密钥仅保存在系统钥匙串中。模型和用量限制保存在本机数据库。" :
            "The key stays in Keychain. Model and token limits are saved in the local database."}</p>
          <div className="ds-pair">
            <label className="ds-field">
              {zh ? "模型" : "Model"}
              <select disabled={busy || !!question} value={config.model}
                onChange={(event) => edit({ model: event.target.value as DeepSeekConfig["model"] })}>
                <option value="deepseek-flash">DeepSeek Flash</option>
                <option value="deepseek-v4-pro">DeepSeek V4 Pro</option>
              </select>
            </label>
            <label className="ds-check">
              <input type="checkbox" checked={config.thinking} disabled={busy || !!question}
                onChange={(event) => edit({ thinking: event.target.checked })} />
              {zh ? "思考模式" : "Thinking mode"}
            </label>
            <label className="ds-field">
              {zh ? "推理等级" : "Reasoning effort"}
              <select value={config.reasoningEffort} disabled={!config.thinking || busy || !!question}
                onChange={(event) => edit({ reasoningEffort: event.target.value as DeepSeekConfig["reasoningEffort"] })}>
                <option value="low">{zh ? "低" : "Low"}</option>
                <option value="high">{zh ? "高" : "High"}</option>
                <option value="max">{zh ? "最高" : "Max"}</option>
              </select>
            </label>
          </div>
          <div className="ds-pair">
            {(["maxInputTokens", "maxOutputTokens"] as const).map((key) =>
              <label key={key} className="ds-field">
                {key === "maxInputTokens" ? (zh ? "输入上限" : "Input limit") : (zh ? "输出上限" : "Output limit")} (tokens)
                <input value={config[key] || ""} type="number" min={1} max={defaultConfig[key]} step={1} disabled={busy || !!question}
                  onChange={(event) => edit({ [key]: Number(event.target.value) })} />
              </label>)}
          </div>
          <div className="ds-row">
            <span>{zh ? "输入最多 1M，输出最多 384K。实际按请求用量计费。" :
              "Up to 1M input and 384K output. Charges depend on actual usage."}</span>
            <Button disabled={busy || !!question} onClick={() => edit({ ...defaultConfig, notePrompt: config.notePrompt })}>
              {zh ? "恢复默认参数" : "Reset parameters"}
            </Button>
          </div>
          <details className="settings-disclosure">
            <summary tabIndex={busy || question ? -1 : 0}>{zh ? "备注写作提示词" : "Note writing prompt"}</summary>
            <div className="ds-item">
              <p>{zh ? "提示词保存在本机数据库，生成备注时会发给 DeepSeek。请勿填写密钥或隐私信息。" :
                "The prompt is saved in the local database and sent to DeepSeek when drafting notes. Do not enter secrets or personal information."}</p>
              <textarea rows={4} autoComplete="off" aria-label={zh ? "备注写作提示词" : "Note writing prompt"}
                aria-invalid={!promptValid} value={config.notePrompt} disabled={busy || !!question}
                onChange={(event) => edit({ notePrompt: event.target.value })} />
              <div className="ds-row">
                <span>{promptLength} / 2000</span>
                <Button disabled={busy || !!question} onClick={() => edit({ notePrompt: defaultConfig.notePrompt })}>
                  {zh ? "恢复默认提示词" : "Reset prompt"}
                </Button>
              </div>
              <p>{zh ? "可以调整写作重点和语气。每条备注仍需包含一句中文用途和 2 至 5 个中文标签。" :
                "Customize the focus and tone. Each note still requires one sentence in Chinese and 2–5 Chinese tags."}</p>
            </div>
          </details>
          {!promptValid && <p role="alert" className="ds-error">{zh ? "备注写作提示词不能为空或超过 2000 个字符。" :
            "Enter a nonblank note writing prompt of up to 2,000 characters."}</p>}
          <p>{zh ? "测试仅向 DeepSeek 发送一条示例请求，可能产生少量费用。" :
            "Testing sends one sample request to DeepSeek and may incur a small charge."}</p>
          {(!valid || !keyValid) && <p role="alert" className="ds-error">{zh ? "上限须为范围内的正整数，密钥不能只含空格。" :
            "Use positive integers within the limits. The key cannot be whitespace."}</p>}
          {feedback}
        </div>
      </Modal>
    </div>}
  </section>;
}
