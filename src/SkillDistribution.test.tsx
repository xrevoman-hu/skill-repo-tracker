import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { DemoAppService } from "./appService";
import { SkillConversion } from "./SkillLinks";
import { SkillProjects } from "./SkillProjects";
import { initialSkills } from "./demoFixtures";
import type { ExportResult, SkillFolder, SkillLink } from "./skillDistribution";

const scene = "scene-director-skill";
const content = "content-skill-core";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const checkbox = (name: string) => screen.getByRole("checkbox", { name });
const dialog = () => within(screen.getByRole("dialog"));
const project = (id: string): SkillFolder => ({
  id, name: "Folder " + id, revision: 1, members: [
    { skillId: "scene", name: scene, repoName: "demo/scene", missing: false },
  ],
});
const completed: ExportResult = {
  status: "completed", path: "/project/skills.zip", count: 1, message: "", updated: ["content-skill-core"],
};

async function renderSkill(app: DemoAppService, name: string) {
  const snapshot = await app.bootstrap();
  snapshot.workspace.skills = snapshot.workspace.skills.filter(item => item.name === name);
  vi.spyOn(app, "bootstrap").mockResolvedValue(snapshot);
  render(<App appService={app} />);
  const title = await screen.findByText(name, { selector: "strong" });
  return within(title.closest("tr")!);
}

describe("skill distribution", () => {
  beforeEach(() => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    window.history.replaceState(null, "", "/?tab=skills&lang=zh");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("leaves an uninstalled skill untouched when the link confirmation is dismissed", async () => {
    const user = userEvent.setup();
    const app = new DemoAppService();
    const set = vi.spyOn(app.skillDistribution, "setSkillLink");
    const row = await renderSkill(app, scene);
    const codex = row.getByRole("checkbox", { name: "Codex · " + scene });
    await waitFor(() => expect(codex).toBeEnabled());
    await user.click(codex);
    expect(dialog().getByText(/创建用户级软链接/)).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(set).not.toHaveBeenCalled();
    expect(codex).not.toBeChecked();
    expect(screen.queryByRole("heading", { name: scene })).not.toBeInTheDocument();
    expect(row.getByRole("button", { name: "存入主库: " + scene })).toBeEnabled();
  });

  it("stores once, links independently and shares the actual state with the inspector", async () => {
    const user = userEvent.setup();
    const app = new DemoAppService();
    const set = vi.spyOn(app.skillDistribution, "setSkillLink");
    const row = await renderSkill(app, scene);
    const codex = row.getByRole("checkbox", { name: "Codex · " + scene });
    await waitFor(() => expect(codex).toBeEnabled());
    await user.click(codex);
    await user.click(dialog().getByRole("button", { name: "存入主库并链接到 Codex" }));
    await waitFor(() => expect(codex).toBeChecked());
    const claude = row.getByRole("checkbox", { name: "Claude Code · " + scene });
    expect(claude).not.toBeChecked();
    await user.click(claude);
    expect(claude).toBeChecked();
    await user.click(codex);
    expect(codex).not.toBeChecked();
    expect(claude).toBeChecked();
    expect(row.getByRole("button", { name: "已是最新: " + scene })).toBeDisabled();
    expect(set.mock.calls.map(([request]) => [request.skillId, request.target, request.linked])).toEqual([
      ["scene", "codex", true], ["scene", "claude", true], ["scene", "codex", false],
    ]);
    await user.click(screen.getByText(scene, { selector: "strong" }));
    const inspector = within(document.querySelector<HTMLElement>(".skill-inspector")!);
    expect(inspector.getByRole("checkbox", { name: "Claude Code · " + scene })).toBeChecked();
  });

  it("checks the physical state again even after a successful response", async () => {
    const user = userEvent.setup();
    const app = new DemoAppService();
    vi.spyOn(app.skillDistribution, "setSkillLink").mockResolvedValue({
      skillId: "content-core", target: "codex", state: "linked", observed: "stale", reason: "",
    });
    const row = await renderSkill(app, content);
    const target = row.getByLabelText("Codex · " + content);
    await waitFor(() => expect(target).toBeEnabled());
    await user.click(target);
    expect(await screen.findByRole("status")).toHaveTextContent("未通过复核");
    expect(target).not.toBeChecked();
  });

  it("requires fresh link evidence and only offers explicit cleanup of broken managed links", async () => {
    const user = userEvent.setup();
    const app = new DemoAppService();
    const service = app.skillDistribution;
    const list = service.listSkillLinks.bind(service);
    let broken = true;
    vi.spyOn(service, "listSkillLinks").mockRejectedValueOnce(new Error("offline")).mockImplementation(async ids =>
      (await list(ids)).map<SkillLink>(row => row.skillId !== "content-core" ? row
        : row.target === "claude" ? { ...row, state: "external", reason: "User owned" }
          : { ...row, state: broken ? "broken" : "conflict" }));
    const set = vi.spyOn(service, "setSkillLink").mockImplementation(async input => {
      broken = false;
      return { ...input, state: "conflict", reason: "Repair library" };
    });
    const row = await renderSkill(app, content);
    await user.click(await screen.findByText("重新检查链接", { selector: "button" }));
    expect(await screen.findByTitle("User owned")).toHaveTextContent("外部链接");
    expect(row.queryByRole("checkbox", { name: "Claude Code · " + content })).toBeNull();
    await user.click(row.getByRole("button", { name: /Codex · 已断开 · 清理/ }));
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ skillId: "content-core", linked: false, target: "codex" }));
    expect(await screen.findByText("Codex · 已占用")).toBeInTheDocument();
  });

  it("leaves a stored skill in the library after a failed link and allows a link-only retry", async () => {
    const user = userEvent.setup();
    const app = new DemoAppService();
    vi.spyOn(app.skillDistribution, "setSkillLink").mockRejectedValueOnce(new Error("occupied"));
    const row = await renderSkill(app, scene);
    const target = row.getByLabelText("Codex · " + scene);
    await waitFor(() => expect(target).toBeEnabled());
    await user.click(target);
    await user.click(dialog().getByRole("button", { name: "存入主库并链接到 Codex" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已存入主库，链接失败"));
    expect(target).not.toBeChecked();
    await user.click(target);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(target).toBeChecked());
  });

  it("requires separate confirmation of ownership and withdrawal from legacy tools", async () => {
    const user = userEvent.setup();
    const app = new DemoAppService();
    const apply = vi.spyOn(app.skillDistribution, "applySkillConversion");
    const close = vi.fn();
    render(<SkillConversion service={app.skillDistribution} zh={true} refresh={vi.fn()} onClose={close} />);
    expect(await screen.findByRole("checkbox", { name: "转为链接" })).toBeDisabled();
    expect(button(/确认处理/)).toBeDisabled();
    await user.click(checkbox("确认归属"));
    await user.click(checkbox("转为链接"));
    expect(screen.getByText(/收回 1/)).toBeInTheDocument();
    await user.click(button("稍后处理"));
    expect(close).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
  });

  it("refreshes the affected tool after explicit legacy conversion and rechecks the preview", async () => {
    const user = userEvent.setup();
    const app = new DemoAppService();
    const apply = vi.spyOn(app.skillDistribution, "applySkillConversion");
    const row = await renderSkill(app, "spec-writer-skill");
    await user.click(screen.getByText("整理旧版副本", { selector: "button" }));
    const panel = dialog();
    await user.click(await panel.findByRole("checkbox", { name: "确认归属" }));
    await user.click(panel.getByRole("button", { name: /确认处理/ }));
    expect(await panel.findByText(/已完成 1/)).toBeInTheDocument();
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({
      choices: [{ skillId: "prd", target: "claude", linked: true, confirmed: true }],
    }));
    await user.click(panel.getByRole("button", { name: "重新预览" }));
    expect(await panel.findByText("没有需要整理的旧版副本。")).toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "稍后处理" }));
    expect(row.getByRole("checkbox", { name: "Claude Code · spec-writer-skill" })).toBeChecked();
  });

  it("does not submit protected copies or reuse failed conversion previews", async () => {
    const user = userEvent.setup();
    const { skillDistribution: service } = new DemoAppService();
    const base = { name: "Review", reason: "", eligible: true, target: "codex" as const };
    const preview = vi.spyOn(service, "previewSkillConversion")
      .mockRejectedValueOnce(new Error("locked"))
      .mockResolvedValue({
        previewId: "current", backupRoot: "Backup",
        items: [
          { ...base, skillId: "a", action: "recover" },
          { ...base, skillId: "b", action: "restore" },
          { ...base, skillId: "c", eligible: false, reason: "Protected copy" },
        ],
      });
    const apply = vi.spyOn(service, "applySkillConversion").mockRejectedValueOnce(new Error("stale preview"));
    const refresh = vi.fn();
    render(<SkillConversion service={service} zh={false} refresh={refresh} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("locked");
    await user.click(button("Preview again"));
    expect(await screen.findByText("Protected copy")).toBeInTheDocument();
    expect(screen.queryByText("Use link")).not.toBeInTheDocument();
    await user.click(checkbox("Restore from backup"));
    expect(checkbox("Resume interrupted operation")).not.toBeChecked();
    await user.click(button("Apply choices (1)"));
    expect(await screen.findByRole("alert")).toHaveTextContent("stale preview");
    expect(apply.mock.calls[0][0].choices.map(choice => choice.skillId)).toEqual(["b"]);
    expect(refresh).toHaveBeenCalledOnce();
    await user.click(button("Preview again"));
    expect(await screen.findByRole("button", { name: "Apply choices (0)" })).toBeDisabled();
    expect(checkbox("Restore from backup")).not.toBeChecked();
    expect(preview).toHaveBeenCalledTimes(3);
  });

  it("selects across searches without inheriting the list filter, preserves saved notes and never installs for export", async () => {
    const user = userEvent.setup();
    const app = new DemoAppService();
    const base = await app.bootstrap();
    base.workspace.skills.find(item => item.id === "scene")!.note = "测试	长备注";
    vi.spyOn(app, "bootstrap").mockResolvedValue(base);
    const exportFolder = vi.spyOn(app.skillDistribution, "exportSkillFolder");
    const store = vi.spyOn(app.skillDistribution, "setSkillLink");
    render(<App appService={app} />);
    const search = screen.getByPlaceholderText("搜索 Skill 名称...");
    fireEvent.change(search, { target: { value: content } });
    await user.click(button("项目文件夹"));
    await screen.findByText("还没有项目文件夹");
    await user.click(button("新建文件夹"));
    await user.type(dialog().getByRole("textbox"), "前端{Enter}");
    await user.click(await screen.findByRole("button", { name: "选择技能" }));
    const find = dialog().getByRole("searchbox");
    await user.type(find, "长备注");
    expect(dialog().getByText(/example-org\/scene-director-skill/)).toBeInTheDocument();
    await user.click(dialog().getByRole("checkbox", { name: /scene-director-skill/ }));
    fireEvent.change(find, { target: { value: "content-skill-kit" } });
    await user.click(dialog().getByRole("checkbox", { name: /content-skill-core/ }));
    expect(dialog().getByText("已选 2 项")).toBeInTheDocument();
    await user.click(button("保存"));
    expect(exportFolder).not.toHaveBeenCalled();
    await user.click(button("选择技能"));
    await user.click(dialog().getByRole("checkbox", { name: /scene-director-skill/ }));
    await user.keyboard("{Escape}");
    expect(button("选择技能")).toHaveFocus();
    await user.click(button("导出 ZIP"));
    expect(await screen.findByText(/skills\/scene-director-skill\//)).toHaveTextContent("skills/content-skill-core/");
    expect(exportFolder).toHaveBeenCalledOnce();
    expect(store).not.toHaveBeenCalled();
    await user.click(button("全部技能"));
    const restored = screen.getByPlaceholderText("搜索 Skill 名称...");
    expect(restored).toHaveValue(content);
    await user.clear(restored);
    expect(button("存入主库: " + scene)).toBeEnabled();
    await user.click(button("项目文件夹"));
    expect(await screen.findByRole("button", { name: "移除 " + content })).toBeEnabled();
  }, 15000);

  it("removes members, validates names and deletes only the project", async () => {
    const user = userEvent.setup();
    const { skillDistribution: service } = new DemoAppService();
    const [folder] = await service.saveSkillFolder({ opId: "create", action: "create", name: "前端" });
    await service.saveSkillFolder({
      action: "replaceMembers", opId: "add", folderId: folder.id, expectedRevision: folder.revision,
      skillIds: ["content-core", "scene"],
    });
    render(<SkillProjects service={service} language="zh" skills={initialSkills} onRefresh={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "移除 " + content }));
    expect(screen.queryByText(content)).toBeNull();
    expect(screen.getByText(scene)).toBeInTheDocument();
    await user.click(button("重命名"));
    const name = dialog().getByRole("textbox");
    await user.clear(name);
    await user.type(name, "新名称");
    await user.click(button("保存"));
    expect(await screen.findByRole("heading", { name: "新名称" })).toBeInTheDocument();
    await user.click(button("新建文件夹"));
    await user.type(dialog().getByRole("textbox"), "新名称");
    expect(button("创建")).toBeDisabled();
    await user.click(button("取消"));
    await user.click(button("删除文件夹"));
    await user.click(button("确认删除"));
    expect(await screen.findByText("还没有项目文件夹")).toBeInTheDocument();
  });

  it("paginates 31 folders, follows new folders and keeps a neighbour selected on deletion", async () => {
    const user = userEvent.setup();
    const { skillDistribution: service } = new DemoAppService();
    for (let i = 1; i <= 30; i++) {
      await service.saveSkillFolder({ opId: "create" + i, action: "create", name: "项目" + i });
    }
    render(<SkillProjects service={service} language="zh" skills={initialSkills} onRefresh={vi.fn()} />);
    const pages = await screen.findByRole("combobox", { name: "文件夹页码" });
    const list = within(screen.getByRole("group", { name: "文件夹" }));
    expect(list.getAllByRole("button")).toHaveLength(10);
    expect(button("上一页")).toBeDisabled();
    await user.click(button("下一页"));
    expect(screen.getByRole("heading", { name: "项目11" })).toBeVisible();
    await user.click(button("新建文件夹"));
    await user.type(dialog().getByRole("textbox"), "项目31");
    await user.click(button("创建"));
    expect(pages).toHaveValue("4");
    expect(list.getAllByRole("button")).toHaveLength(1);
    expect(button("下一页")).toBeDisabled();
    await user.click(button("删除文件夹"));
    await user.click(button("确认删除"));
    expect(pages).toHaveValue("3");
    expect(screen.getByRole("heading", { name: "项目30" })).toBeVisible();
    await user.selectOptions(pages, "1");
    await user.click(button("删除文件夹"));
    await user.click(button("确认删除"));
    expect(screen.getByRole("heading", { name: "项目2" })).toBeVisible();
    expect(list.getAllByRole("button")).toHaveLength(10);
  });

  it("keeps late results bound to the exporting folder and reports partial library changes", async () => {
    const user = userEvent.setup();
    const { skillDistribution: service } = new DemoAppService();
    const refresh = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(service, "listSkillFolders").mockResolvedValue([
      project("A"), ...Array.from({ length: 9 }, (_, i) => project(String(i))), project("B"),
    ]);
    let finish!: (result: ExportResult) => void;
    vi.spyOn(service, "exportSkillFolder").mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<SkillProjects service={service} language="en" skills={initialSkills} onRefresh={refresh} />);
    await user.click(await screen.findByRole("button", { name: "Export ZIP" }));
    expect(button("Select skills")).toBeDisabled();
    await user.click(button("Next page"));
    expect(button(/Folder B/)).toHaveAttribute("aria-pressed", "true");
    expect(button("Export ZIP")).toBeEnabled();
    await act(async () => finish({ ...completed, status: "failed", message: "disk full", path: null }));
    expect(screen.queryByText("disk full")).toBeNull();
    await user.click(button("Previous page"));
    expect(button(/Folder A/)).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("disk full")).toBeInTheDocument();
    expect(screen.getByText(/Library updated/)).toHaveTextContent(content);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("requires a status check after lost responses, never replays an export and supports cancellation", async () => {
    const user = userEvent.setup();
    const { skillDistribution: service } = new DemoAppService();
    vi.spyOn(service, "listSkillFolders").mockRejectedValueOnce(new Error("busy")).mockResolvedValue([project("A")]);
    const exportFolder = vi.spyOn(service, "exportSkillFolder").mockRejectedValue(new Error("connection lost"));
    const status = vi.spyOn(service, "skillOperationStatus")
      .mockResolvedValueOnce({ ...completed, status: "running" })
      .mockResolvedValueOnce({ ...completed, status: "cancelled", updated: [] })
      .mockResolvedValueOnce(completed)
      .mockRejectedValueOnce(new Error("offline"));
    render(<SkillProjects service={service} language="en" skills={initialSkills} onRefresh={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Reload" }));
    await user.click(await screen.findByRole("button", { name: "Export ZIP" }));
    await user.click(await screen.findByRole("button", { name: "Cancel export" }));
    const opId = exportFolder.mock.calls[0][0].opId;
    expect(exportFolder.mock.calls[0][0].language).toBe("en");
    expect(status.mock.calls).toEqual([[opId, false], [opId, true]]);
    expect(await screen.findByText("Export cancelled")).toBeInTheDocument();
    await user.click(button("Export ZIP"));
    expect(await screen.findByText("/project/skills.zip")).toBeInTheDocument();
    await user.click(button("Export ZIP"));
    expect(await screen.findByText(/Check the destination/)).toBeInTheDocument();
    expect(exportFolder).toHaveBeenCalledTimes(3);
  });

  it("keeps missing members visible without silently rebinding to a re-tracked skill", async () => {
    const user = userEvent.setup();
    const { skillDistribution: service } = new DemoAppService();
    const item = project("A");
    item.catalogRevision = "before";
    item.members = [{ ...item.members[0], missing: true, skillId: "missing:old" }];
    vi.spyOn(service, "listSkillFolders").mockResolvedValue([item]);
    const save = vi.spyOn(service, "saveSkillFolder").mockRejectedValueOnce(new Error("stale"));
    render(<SkillProjects service={service} language="en" skills={initialSkills} onRefresh={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Export ZIP" })).toBeDisabled();
    await user.click(button("Select skills"));
    const matches = dialog().getAllByRole("checkbox", { name: /scene-director-skill/ });
    expect(matches).toHaveLength(2);
    expect(matches[0]).not.toBeChecked();
    expect(matches[1]).toBeChecked();
    await user.click(matches[0]);
    await user.click(button("Save"));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      skillIds: ["missing:old", "scene"], catalogRevision: "before",
    }));
    expect(dialog().getByRole("alert")).toHaveTextContent("stale");
    await user.click(button("Discard edits and reload"));
    expect(await screen.findByRole("button", { name: "Export ZIP" })).toBeDisabled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
