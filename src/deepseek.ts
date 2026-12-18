export type NoteMode = "single" | "batch";
export type DeepSeekConfig = {
  notePrompt: string;
  model: "deepseek-flash" | "deepseek-v4-pro";
  thinking: boolean;
  reasoningEffort: "low" | "high" | "max";
  maxInputTokens: number;
  maxOutputTokens: number;
};

export type DeepSeekPreferences = { config: DeepSeekConfig; keyConfigured: boolean };
export type DeepSeekRequest =
  | { action: "get" | "clearKey" }
  | { action: "save" | "test"; config: DeepSeekConfig; apiKey?: string };

export type NoteIdentity =
  | { target: "githubRepository"; accountId: string; fullName: string }
  | { target: "repository" | "skill"; id: string };
export type NoteChange = NoteIdentity & { expectedNote: string; note: string };
export type NoteResult = { updated: number; unchanged: number };

export interface DeepSeekService {
  deepSeekSettings(request: DeepSeekRequest): Promise<DeepSeekPreferences>;
  deepSeekNotes(items: NoteIdentity[], mode: NoteMode): Promise<{ notes: string[] }>;
  applyNoteChanges(changes: NoteChange[], mode: NoteMode): Promise<NoteResult>;
}

export const defaultConfig: DeepSeekConfig = {
  notePrompt: "用一句简短的中文说明它能帮用户完成什么任务，再按用途和领域添加中文标签。优先写具体功能，避免宣传语和重复名称。",
  model: "deepseek-flash", thinking: true, reasoningEffort: "high",
  maxInputTokens: 1_000_000, maxOutputTokens: 384_000,
};

// Never echo an exception message, payload, or backend detail into the dialog.
const errors = new Map<string, [string, string]>([
  ["deepseek_config_invalid", ["请检查模型、思考模式和用量限制。", "Check model, thinking and token limits."]],
  ["deepseek_key_invalid", ["请检查 API 密钥格式。", "Check the API key format."]],
  ["deepseek_key_required", ["请先在设置中保存 DeepSeek 密钥。", "Save your DeepSeek key in Settings first."]],
  ["deepseek_keychain", ["无法访问系统钥匙串，请检查授权。", "Check Keychain access."]],
  ["deepseek_storage", ["无法读写本机配置。", "Local settings are unavailable."]],
  ["deepseek_compensation", ["配置保存和恢复未完成，请重新检查密钥和设置。", "Recovery incomplete. Recheck the key and settings."]],
  ["deepseek_busy", ["已有请求在运行，请稍后重试。", "Another request is running. Try later."]],
  ["deepseek_note_exists", ["所选项目已有备注。本批未发送，请刷新后重新选择。", "One or more items already have notes. This batch was not sent. Refresh before retrying."]],
  ["deepseek_target_invalid", ["项目已变化或不可用，请检查选择。", "An item changed or is unavailable. Check the selection."]],
  ["deepseek_input_limit", ["超出输入限制，请减少勾选项或提高输入上限。", "Reduce the selection or raise the input limit."]],
  ["deepseek_invalid_response", ["回复不完整或格式异常，请检查输出上限。", "Invalid or incomplete response. Check the output limit."]],
  ["deepseek_auth", ["认证失败，请检查密钥。", "Authentication failed. Check the API key."]],
  ["deepseek_balance", ["DeepSeek 账户余额不足。", "Insufficient DeepSeek balance."]],
  ["deepseek_rate_limited", ["请求过于频繁，请稍后重试。", "Rate limit reached. Try later."]],
  ["deepseek_timeout", ["请求超时，可能已计费。请先核对用量。", "Request timed out. Check usage before retrying."]],
  ["deepseek_network", ["无法确认请求结果，请检查网络和用量。", "Request status unknown. Check network and usage."]],
  ["deepseek_rejected", ["DeepSeek 拒绝了请求，请检查模型与参数。", "Request rejected. Check model and parameters."]],
  ["note_conflict", ["原备注已变化，本批未写入。请保留草稿并核对最新备注。", "Notes changed. This batch was not saved. Check the latest notes."]],
]);

export function deepSeekError(error: unknown, zh: boolean) {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  const message = typeof code === "string" && errors.get(code);
  return message ? message[zh ? 0 : 1] : zh ? "操作未完成，请检查配置与所选项目。" : "Operation failed. Check settings and selected items.";
}
