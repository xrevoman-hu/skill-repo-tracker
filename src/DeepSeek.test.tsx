import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { api } from "./api";
import { DemoAppService, TauriAppService } from "./appService";
import { DeepSeekSettings } from "./DeepSeekSettings";
import { DeepSeekNotes } from "./DeepSeekNotes";
import type { NoteCandidate } from "./DeepSeekNotes";
import { deepSeekError, defaultConfig } from "./deepseek";
import type { DeepSeekPreferences, DeepSeekService } from "./deepseek";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: vi.fn().mockResolvedValue(() => undefined) }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const prefs: DeepSeekPreferences = { keyConfigured: true, config: defaultConfig };
const generated = "提取图文资料并归档。 #图文 #文档";
const button = (name: string) => screen.getByRole("button", { name });

function mockService() {
  return {
    deepSeekSettings: vi.fn<DeepSeekService["deepSeekSettings"]>().mockResolvedValue(prefs),
    deepSeekNotes: vi.fn<DeepSeekService["deepSeekNotes"]>().mockImplementation(async (items) => ({
      notes: items.map(() => generated),
    })),
    applyNoteChanges: vi.fn<DeepSeekService["applyNoteChanges"]>().mockImplementation(async (changes) => ({
      updated: changes.length, unchanged: 0,
    })),
  };
}

function row(id: string, overrides: Partial<NoteCandidate> = {}): NoteCandidate {
  return { key: id, title: id, expectedNote: "", identity: { target: "skill", id }, ...overrides };
}

function openNotes(candidates: NoteCandidate[], service = mockService(), mode: "single" | "batch" = "batch") {
  const onClose = vi.fn();
  const onApplied = vi.fn();
  const view = render(<DeepSeekNotes mode={mode} language="zh" service={service} candidates={candidates}
    onClose={onClose} onApplied={onApplied} />);
  return { service, onClose, onApplied, view };
}

describe("DeepSeek settings", () => {
  it("keeps focus inside the compact English dialog during a connection test", async () => {
    const service = mockService();
    render(<div className="app-shell" data-density="compact" data-theme="dark">
      <DeepSeekSettings language="en" service={service} />
    </div>);
    await screen.findByText(/Key saved/);
    const trigger = button("Configure DeepSeek");
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByLabelText("API key")).toHaveFocus();
    let done!: (value: DeepSeekPreferences) => void;
    service.deepSeekSettings.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
    fireEvent.click(button("Test connection"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(button("Testing…")).toBeDisabled();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(button("Close")).toHaveFocus();
    await act(async () => done(prefs));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger).toHaveFocus();
  });

  it("isolates the demo and never echoes adapter errors or saved keys", async () => {
    const service = mockService();
    const view = render(<DeepSeekSettings language="zh" />);
    expect(screen.getByText(/仅桌面版/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    service.deepSeekSettings.mockRejectedValueOnce(new Error("private text"));
    view.rerender(<DeepSeekSettings language="zh" service={service} />);
    await screen.findByRole("alert");
    expect(document.body.textContent).not.toContain("private text");
    fireEvent.click(button("重新读取"));
    await screen.findByText(/密钥已保存/);
    fireEvent.click(button("配置 DeepSeek"));
    expect(screen.getByLabelText("API 密钥")).toHaveValue("");
    expect(deepSeekError({ code: "deepseek_auth" }, false)).toMatch(/Authentication/);
    expect(deepSeekError("raw", false)).not.toContain("raw");
  });

  it("tests unsaved parameters without overwriting them and persists changes only on save", async () => {
    const user = userEvent.setup();
    const service = mockService();
    render(<DeepSeekSettings language="zh" service={service} />);
    await screen.findByText(/密钥已保存/);
    const trigger = button("配置 DeepSeek");
    await user.click(trigger);
    const key = screen.getByLabelText("API 密钥");
    expect(key).toHaveFocus();
    expect(screen.getByLabelText("模型")).toHaveValue("deepseek-flash");
    expect(screen.getByLabelText("思考模式")).toBeChecked();
    expect(screen.getByLabelText("推理等级")).toHaveValue("high");
    const input = screen.getByLabelText(/输入上限/);
    expect(input).toHaveValue(1000000);
    expect(screen.getByLabelText(/输出上限/)).toHaveValue(384000);
    fireEvent.change(input, { target: { value: 1000001 } });
    expect(button("保存配置")).toBeDisabled();
    await user.click(button("恢复默认参数"));
    await user.selectOptions(screen.getByLabelText("模型"), "deepseek-v4-pro");
    await user.selectOptions(screen.getByLabelText("推理等级"), "max");
    await user.click(screen.getByLabelText("思考模式"));
    expect(screen.getByLabelText("推理等级")).toBeDisabled();
    fireEvent.change(key, { target: { value: "example" } });
    await user.click(button("测试连接"));
    await screen.findByText(/连接成功/);
    const config = { ...defaultConfig, model: "deepseek-v4-pro", reasoningEffort: "max", thinking: false };
    expect(service.deepSeekSettings).toHaveBeenLastCalledWith({ action: "test", config, apiKey: "example" });
    expect(key).toHaveValue("example");
    await user.click(button("保存配置"));
    expect(service.deepSeekSettings).toHaveBeenLastCalledWith({ action: "save", config, apiKey: "example" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    expect(screen.getByLabelText("API 密钥")).toHaveValue("");
    await user.click(button("保存配置"));
    expect(service.deepSeekSettings).toHaveBeenLastCalledWith({ action: "save", config: defaultConfig });
  });

  it("protects edits on Esc and requires explicit key removal", async () => {
    const user = userEvent.setup();
    const service = mockService();
    render(<DeepSeekSettings language="zh" service={service} />);
    await screen.findByText(/密钥已保存/);
    await user.click(button("配置 DeepSeek"));
    await user.click(button("移除密钥"));
    await user.keyboard("{Escape}");
    expect(service.deepSeekSettings).toHaveBeenCalledTimes(1);
    service.deepSeekSettings.mockResolvedValueOnce({ ...prefs, keyConfigured: false });
    await user.click(button("移除密钥"));
    await user.click(button("确认移除"));
    expect(service.deepSeekSettings).toHaveBeenLastCalledWith({ action: "clearKey" });
    expect(button("测试连接")).toBeDisabled();
    await user.click(screen.getByLabelText("思考模式"));
    await user.keyboard("{Escape}");
    expect(button("放弃修改")).toBeInTheDocument();
    await user.click(button("放弃修改"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("DeepSeek note review", () => {
  it("retains edits and the original baseline across data refreshes and recovers keyboard focus", async () => {
    const { service, view, onClose, onApplied } = openNotes([row("a")]);
    await waitFor(() => expect(button("发送并生成 1 条")).toBeEnabled());
    fireEvent.click(button("发送并生成 1 条"));
    const draft = await screen.findByLabelText("新备注 a");
    fireEvent.change(draft, { target: { value: "本地编辑" } });
    view.rerender(<DeepSeekNotes mode="batch" language="en" service={service} candidates={[row("a", { expectedNote: "并发修改" })]}
      onClose={onClose} onApplied={onApplied} />);
    expect(screen.getByLabelText("New note a")).toHaveValue("本地编辑");
    draft.blur();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(button("Close")).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(button("Save 1 note")).toHaveFocus();
    fireEvent.click(button("Save 1 note"));
    await screen.findByText("All selected notes saved.");
    expect(service.applyNoteChanges).toHaveBeenCalledWith([
      { target: "skill", id: "a", expectedNote: "", note: "本地编辑" },
    ], "batch");
  });

  it("guards manual drafts and pending saves on GitHub, repositories and skills", async () => {
    const service = mockService();
    const desktop = Object.assign(new TauriAppService(), { deepSeek: service });
    const snapshot = await new DemoAppService().bootstrap();
    const skill = snapshot.workspace.skills[0];
    vi.spyOn(desktop, "bootstrap").mockResolvedValue(snapshot);
    vi.spyOn(api, "getSkillDetail").mockResolvedValue({ ...skill, plugins: [], skillMd: "" });
    vi.spyOn(api, "updateItemNote").mockImplementation(() => new Promise(() => {}));
    for (const tab of ["github", "repositories", "skills"]) {
      window.history.replaceState(null, "", "/?tab=" + tab + "&lang=zh");
      const view = render(<App appService={desktop} />);
      const title = tab === "skills" ? skill.name : "example-org/reference-cookbook";
      const field = await screen.findByText(title, { selector: "tbody strong" });
      fireEvent.click(field);
      const editor = await screen.findByPlaceholderText("记录用途、场景、安装注意事项或迁移说明。") as HTMLTextAreaElement;
      await screen.findByRole("button", { name: "AI 备注" });
      const original = editor.value;
      fireEvent.change(editor, { target: { value: "本地草稿" } });
      expect(button("AI 批量补空")).toBeDisabled();
      expect(button("AI 备注")).toBeDisabled();
      expect(screen.getByText(/请先保存备注/)).toBeInTheDocument();
      fireEvent.change(editor, { target: { value: original } });
      expect(button("AI 批量补空")).toBeEnabled();
      expect(button("AI 备注")).toBeEnabled();
      fireEvent.click(button("保存备注"));
      expect(button("AI 批量补空")).toBeDisabled();
      expect(button("AI 备注")).toBeDisabled();
      expect(screen.getByText(/请先保存备注/)).toBeInTheDocument();
      view.unmount();
    }
    expect(service.deepSeekNotes).not.toHaveBeenCalled();
    expect(api.updateItemNote).toHaveBeenCalledTimes(3);
  });

  it("only offers blank items in batch mode, including when duplicate identities disagree", async () => {
    const { service, onApplied } = openNotes([row("a"), row("a"), row("b"), row("b", { private: true }),
      row("c", { expectedNote: "旧备注" }), row("c"), row("d"), row("d", { expectedNote: "不能覆盖" })]);
    await waitFor(() => expect(button("发送并生成 1 条")).toBeEnabled());
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByText(/已跳过 2 条已有备注/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /b\s*私有/ })).not.toBeChecked();
    expect(screen.queryByText("c")).toBeNull();
    fireEvent.click(button("全选"));
    fireEvent.click(button("发送并生成 2 条"));
    const draft = await screen.findByLabelText("新备注 b");
    expect(service.deepSeekNotes).toHaveBeenCalledWith([{ target: "skill", id: "a" }, { target: "skill", id: "b" }], "batch");
    expect(service.applyNoteChanges).not.toHaveBeenCalled();
    fireEvent.change(draft, { target: { value: "  " } });
    expect(button("确认写入 2 条")).toBeDisabled();
    fireEvent.change(draft, { target: { value: "手工修改" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "a" }));
    fireEvent.click(button("确认写入 1 条"));
    await screen.findByText("本轮已保存 1 / 1 条");
    expect(service.applyNoteChanges).toHaveBeenCalledWith([
      { target: "skill", id: "b", expectedNote: "", note: "手工修改" },
    ], "batch");
    expect(onApplied).toHaveBeenCalledWith(true, new Map([["b", "手工修改"]]));
    expect(screen.getByLabelText("新备注 a")).toHaveValue(generated);
  });

  it("requires consent for a single private note, previews replacements and preserves a conflict draft", async () => {
    const { service, onApplied } = openNotes([row("p", { expectedNote: "原有内容", private: true })], mockService(), "single");
    expect(screen.getByText(/写作提示词.*优先使用 GitHub 材料/)).toBeInTheDocument();
    expect(button("发送并生成 0 条")).toBeDisabled();
    expect(screen.queryByText("全选")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(button("发送并生成 1 条")).toBeEnabled());
    expect(service.deepSeekNotes).not.toHaveBeenCalled();
    fireEvent.click(button("发送并生成 1 条"));
    const draft = await screen.findByLabelText("新备注 p");
    expect(screen.getByText("原备注 · 原有内容")).toBeInTheDocument();
    expect(service.deepSeekNotes).toHaveBeenCalledWith([{ target: "skill", id: "p" }], "single");
    expect(service.applyNoteChanges).not.toHaveBeenCalled();
    fireEvent.change(draft, { target: { value: "手工改写" } });
    service.applyNoteChanges.mockRejectedValueOnce({ code: "note_conflict", details: "private failure text" });
    fireEvent.click(button("确认写入 1 条"));
    await screen.findByRole("alert");
    expect(service.applyNoteChanges).toHaveBeenCalledWith([
      { target: "skill", id: "p", expectedNote: "原有内容", note: "手工改写" },
    ], "single");
    expect(onApplied).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("private failure text");
    expect(draft).toHaveValue("手工改写");
    expect(draft).toBeEnabled();
  });

  it("retains earlier drafts on failure, retries only missing rows and saves in bounded batches", async () => {
    const { service, onApplied } = openNotes(Array.from({ length: 41 }, (_, i) => row(String(i))));
    service.deepSeekNotes.mockResolvedValueOnce({ notes: Array(20).fill(generated) })
      .mockRejectedValueOnce({ code: "deepseek_timeout" });
    await waitFor(() => expect(button("发送并生成 41 条")).toBeEnabled());
    fireEvent.click(button("下一页"));
    expect(screen.getByText("8")).toBeInTheDocument();
    fireEvent.click(button("上一页"));
    fireEvent.click(button("发送并生成 41 条"));
    expect(await screen.findByRole("alert")).toHaveTextContent("超时");
    expect(screen.getByLabelText("新备注 0")).toHaveValue(generated);
    fireEvent.click(button("返回选择"));
    fireEvent.click(button("发送并生成 21 条"));
    await screen.findByText("本轮生成 21 / 21 条");
    expect(service.deepSeekNotes.mock.calls.map(([items]) => items.length)).toEqual([20, 20, 20, 1]);
    service.applyNoteChanges.mockResolvedValueOnce({ updated: 20, unchanged: 0 })
      .mockRejectedValueOnce({ code: "note_conflict", details: "9" });
    fireEvent.click(button("确认写入 41 条"));
    expect(await screen.findByRole("alert")).toHaveTextContent("原备注已变化");
    expect(onApplied).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("新备注 29")).toHaveFocus();
    fireEvent.click(screen.getByRole("checkbox", { name: /29\s*原备注已变化/ }));
    fireEvent.click(button("确认写入 20 条"));
    await screen.findByText("本轮已保存 20 / 20 条");
    expect(service.applyNoteChanges.mock.calls.map(([items]) => items.length)).toEqual([20, 20, 20]);
    expect(service.applyNoteChanges.mock.calls[2][0].some((item) => "id" in item && item.id === "29")).toBe(false);
    expect(screen.getByLabelText("新备注 29")).toHaveValue(generated);
  });

  it("stops after the in-flight batch and protects unsaved drafts from accidental dismissal", async () => {
    const { service, onClose } = openNotes(Array.from({ length: 21 }, (_, i) => row(String(i))));
    let finish!: (value: { notes: string[] }) => void;
    service.deepSeekNotes.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await waitFor(() => expect(button("发送并生成 21 条")).toBeEnabled());
    fireEvent.click(button("发送并生成 21 条"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button("本批后停止"));
    await act(async () => finish({ notes: Array(20).fill(generated) }));
    expect(service.deepSeekNotes).toHaveBeenCalledOnce();
    fireEvent.click(button("关闭窗口"));
    fireEvent.click(button("继续编辑"));
    expect(screen.getByLabelText("新备注 0")).toHaveValue(generated);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(button("放弃草稿"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("blocks missing keys and discards incomplete model output", async () => {
    const service = mockService();
    service.deepSeekSettings.mockResolvedValueOnce({ ...prefs, keyConfigured: false });
    const { view } = openNotes([row("x")], service);
    await screen.findByRole("alert");
    expect(button("发送并生成 1 条")).toBeDisabled();
    view.unmount();
    service.deepSeekNotes.mockResolvedValueOnce({ notes: [] });
    openNotes([row("x"), row("y", { private: true })], service);
    await waitFor(() => expect(button("发送并生成 1 条")).toBeEnabled());
    fireEvent.click(button("全选"));
    fireEvent.click(button("清空选择"));
    fireEvent.click(button("排除已知私有"));
    fireEvent.click(button("发送并生成 1 条"));
    expect(await screen.findByRole("alert")).toHaveTextContent("回复不完整");
    expect(service.applyNoteChanges).not.toHaveBeenCalled();
  });

  it("routes each tab through AppService and shares repository changes with GitHub", async () => {
    const service = mockService();
    const demo = new DemoAppService();
    const desktop = Object.assign(new TauriAppService(), { deepSeek: service, skillDistribution: demo.skillDistribution });
    const snapshot = await demo.bootstrap();
    snapshot.workspace.repositories = snapshot.workspace.repositories.filter((item) => item.id === "cookbook");
    snapshot.workspace.skills = snapshot.workspace.skills.slice(0, 1);
    vi.spyOn(desktop, "bootstrap").mockResolvedValue(snapshot);
    window.history.replaceState(null, "", "/?tab=github&lang=zh");
    render(<App appService={desktop} />);
    async function openNotesDialog(trigger: string) {
      fireEvent.click(await screen.findByText(trigger, { selector: "button" }));
      return within(await screen.findByRole("dialog"));
    }
    async function generate(notes: Awaited<ReturnType<typeof openNotesDialog>>) {
      const send = notes.getByRole("button", { name: "发送并生成 1 条" });
      await waitFor(() => expect(send).toBeEnabled());
      fireEvent.click(send);
    }
    await screen.findByText("example-org/reference-cookbook");
    const github = await openNotesDialog("AI 批量补空");
    await generate(github);
    const commit = await github.findByRole("button", { name: "确认写入 1 条" });
    fireEvent.keyDown(commit, { key: "Escape", isComposing: true });
    expect(commit).toBeInTheDocument();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    fireEvent.click(commit);
    await github.findByText(/本轮已保存/);
    expect(service.deepSeekNotes).toHaveBeenCalledWith([{
      target: "githubRepository", accountId: "github:demo", fullName: "example-org/reference-cookbook",
    }], "batch");
    fireEvent.click(github.getByRole("button", { name: "关闭窗口" }));
    const nav = within(screen.getByRole("navigation"));
    fireEvent.click(nav.getByRole("button", { name: "仓库" }));
    const repos = await openNotesDialog("AI 批量补空");
    expect(await repos.findByText(/已跳过 1 条已有备注/)).toBeInTheDocument();
    expect(screen.queryByText("全选")).toBeNull();
    fireEvent.click(repos.getByRole("button", { name: "关闭窗口" }));
    fireEvent.click(screen.getByText("example-org/reference-cookbook", { selector: "tbody strong" }));
    const single = await openNotesDialog("AI 备注");
    expect(await single.findByText("原备注 · " + generated)).toBeInTheDocument();
    await generate(single);
    await single.findByLabelText("新备注 example-org/reference-cookbook");
    expect(service.deepSeekNotes).toHaveBeenLastCalledWith([{ target: "repository", id: "cookbook" }], "single");
    fireEvent.click(single.getByRole("button", { name: "关闭窗口" }));
    fireEvent.click(single.getByRole("button", { name: "放弃草稿" }));
    fireEvent.click(nav.getByRole("button", { name: "技能" }));
    const skillNotes = await openNotesDialog("AI 批量补空");
    fireEvent.click(skillNotes.getByRole("button", { name: "全选" }));
    await generate(skillNotes);
    await skillNotes.findByRole("button", { name: "确认写入 1 条" });
    expect(service.deepSeekNotes).toHaveBeenLastCalledWith([{ target: "skill", id: snapshot.workspace.skills[0].id }], "batch");
  });
});
