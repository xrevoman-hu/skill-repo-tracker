import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { DemoAppService } from "./appService";

async function fixture() {
  const service = new DemoAppService();
  const base = await service.bootstrap();
  const current = { ...base.workspace.repositories[0], id: "first", name: "example/current", scanPending: true };
  const failed = {
    ...current, id: "old", name: "example/changed", ref: "master", checkStatus: "failed", suggestedRef: "main",
    checkError: "找不到分支 master", scanPending: false, backupStatus: "backed-up-latest",
  };
  const workspace = { ...base.workspace, repositories: [current, failed], tasks: [] };
  vi.spyOn(service, "bootstrap").mockResolvedValue({ ...base, workspace });
  return { service, workspace, current, failed };
}

function expectRetainedIndex() {
  const skillSection = screen.getByRole("heading", { name: "已识别技能 (3)" }).closest("section")!;
  const pluginSection = screen.getByRole("heading", { name: "已识别插件 (2)" }).closest("section")!;
  expect(within(skillSection).getByText("content-skill-core")).toBeInTheDocument();
  expect(within(pluginSection).getByText("content-skill-core")).toBeInTheDocument();
}

describe("repository checks and independent scans", () => {
  beforeEach(() => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    window.history.replaceState(null, "", "/?lang=zh&tab=repositories");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("leaves Ref blank for default tracking and displays the resolved branch", async () => {
    const user = userEvent.setup();
    const { service } = await fixture();
    const add = vi.spyOn(service, "addRepository");
    render(<App appService={service} />);
    await screen.findByRole("row", { name: /example\/current/ });
    await user.click(screen.getByRole("button", { name: "添加仓库" }));
    const form = within(screen.getByRole("dialog"));
    expect(form.getByRole("textbox", { name: "Ref" })).toHaveValue("");
    await user.type(form.getByRole("textbox", { name: "仓库 URL 或 owner/repo" }), "example/new");
    await user.click(form.getByRole("button", { name: "添加并扫描" }));
    expect(add.mock.calls[0][0].refName).toBe("");
    expect(await screen.findByRole("row", { name: /example\/new.*main/ })).toHaveAttribute("aria-selected", "true");
  });

  it("counts and submits only eligible IDs even if a failed repository still has a matching backup", async () => {
    const user = userEvent.setup();
    const { service, failed } = await fixture();
    const backup = vi.spyOn(service, "backupRepositories");
    render(<App appService={service} />);
    const row = await screen.findByRole("row", { name: /example\/changed/ });
    expect(row).toHaveTextContent(failed.checkError);
    expect(within(row).getByRole("button", { name: /^备份:/ })).toBeDisabled();
    await user.click(within(row).getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "备份选中（1）" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("检测失败将跳过").parentElement).toHaveTextContent("1");
    await user.click(dialog.getByRole("button", { name: "确认备份" }));
    expect(backup.mock.calls[0][0].repositoryIds).toEqual(["first"]);
    await user.click(screen.getByRole("button", { name: "检测失败" }));
    expect(screen.queryByRole("row", { name: /example\/current/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("row", { name: /example\/changed/ }));
    expect(screen.getAllByText(failed.checkError)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "立即备份" })).toBeDisabled();
  });

  it("keeps the user's newer selection and dialog when a check automatically archives the original branch", async () => {
    const user = userEvent.setup();
    const service = new DemoAppService();
    const base = await service.bootstrap();
    const repositories = base.workspace.repositories.filter(repo => ["hello", "missing"].includes(repo.id));
    vi.spyOn(service, "bootstrap").mockResolvedValue({ ...base, workspace: { ...base.workspace, repositories } });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const check = service.checkRepositories.bind(service);
    vi.spyOn(service, "checkRepositories").mockImplementationOnce(async current => {
      await pending;
      return check(current);
    });
    const manual = vi.spyOn(service, "switchRepositoryBranch");
    const scan = vi.spyOn(service, "scanRepositoryContents");
    render(<App appService={service} />);
    const old = await screen.findByRole("row", { name: /hello-world.*master/ });
    await user.click(within(old).getByRole("checkbox"));
    await user.click(old);
    await user.click(screen.getByRole("button", { name: "检测全部" }));
    await user.click(screen.getByRole("row", { name: /missing-skill/ }));
    await user.click(screen.getByRole("button", { name: "添加仓库" }));
    await act(async () => release());
    expect(screen.getByRole("dialog", { name: "添加仓库" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "example-org/missing-skill" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("已自动切换 1 个仓库");
    expect(manual).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(old).toHaveTextContent("历史记录");
    expect(within(old).getByRole("checkbox")).not.toBeChecked();
    const next = screen.getByRole("row", { name: /hello-world.*main/ });
    expect(next).toHaveTextContent("待扫描");
    expect(within(next).getByRole("checkbox")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "备份选中（0）" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "检测失败" }));
    expect(screen.queryByRole("row", { name: /hello-world/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "切换跟踪分支" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "检测全部" }));
    expect(screen.getByRole("status")).not.toHaveTextContent("已自动切换");
  });

  it("requires confirmation for a manual switch, keeps the old history and opens the independently tracked target", async () => {
    const user = userEvent.setup();
    const { service } = await fixture();
    const change = vi.spyOn(service, "switchRepositoryBranch");
    render(<App appService={service} />);
    await screen.findByRole("row", { name: /example\/changed/ });
    await user.click(screen.getByRole("button", { name: "检测失败" }));
    await user.click(screen.getByRole("row", { name: /example\/changed/ }));
    await user.click(screen.getByRole("button", { name: "切换跟踪分支" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/master.*main/);
    expect(dialog).toHaveTextContent(/备份.*技能关联/);
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(change).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "切换跟踪分支" }));
    await user.click(screen.getByRole("button", { name: "确认切换" }));
    expect(change).toHaveBeenCalledWith("old", "master", "main", expect.anything());
    const historical = await screen.findByRole("row", { name: /example\/changed.*master/ });
    expect(historical).toHaveTextContent("历史记录");
    expect(within(historical).getByRole("checkbox")).toBeDisabled();
    const target = screen.getByRole("row", { name: /example\/changed.*main/ });
    expect(target).toHaveAttribute("aria-selected", "true");
    expect(target).toHaveTextContent("待扫描");
    expect(screen.getByRole("checkbox", { name: "允许备份" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "扫描内容" }));
    await waitFor(() => expect(target).not.toHaveTextContent("待扫描"));
    await user.click(historical);
    expect(screen.queryByRole("button", { name: "扫描内容" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "允许备份" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开备份目录" })).toBeEnabled();
    expectRetainedIndex();
  });

  it("does not rescan on check, double-submit a pending scan or move focus on a late response", async () => {
    const user = userEvent.setup();
    const { service } = await fixture();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const execute = service.scanRepositoryContents.bind(service);
    const scan = vi.spyOn(service, "scanRepositoryContents").mockImplementationOnce(async (...args) => {
      await pending;
      return execute(...args);
    });
    const check = vi.spyOn(service, "checkRepositories");
    render(<App appService={service} />);
    await user.click(await screen.findByRole("row", { name: /example\/current/ }));
    await user.click(screen.getByRole("button", { name: "检测全部" }));
    expect(scan).not.toHaveBeenCalled();
    expectRetainedIndex();
    expect(screen.getByText("待扫描")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "扫描内容" }));
    expect(screen.getByRole("button", { name: "扫描中…" })).toBeDisabled();
    await user.click(screen.getByRole("row", { name: /example\/changed/ }));
    expect(screen.getByRole("button", { name: "扫描内容" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "检测全部" }));
    expect(check).toHaveBeenCalledOnce();
    await act(async () => release());
    expect(scan).toHaveBeenCalledOnce();
    expect(screen.queryByText("待扫描")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "example/changed" })).toBeInTheDocument();
  });

  it("keeps a pending index on invalid success and reads committed diagnostics after a failed scan", async () => {
    const user = userEvent.setup();
    const { service, workspace, current } = await fixture();
    const scan = vi.spyOn(service, "scanRepositoryContents")
      .mockResolvedValueOnce(workspace)
      .mockRejectedValueOnce(new Error("ZIP unavailable"));
    const refresh = vi.spyOn(service, "refreshWorkspace");
    render(<App appService={service} />);
    await user.click(await screen.findByRole("row", { name: /example\/current/ }));
    await user.click(screen.getByRole("button", { name: "扫描内容" }));
    expect(screen.getByRole("status")).toHaveTextContent("未能确认仓库处理结果");
    expect(screen.getByText("待扫描")).toBeInTheDocument();
    const saved = { ...current, checkStatus: "failed", checkError: "远端分支读取失败" };
    refresh.mockResolvedValueOnce({ ...workspace, repositories: [saved] });
    await user.click(screen.getByRole("button", { name: "扫描内容" }));
    expect(screen.getByRole("status")).toHaveTextContent("ZIP unavailable");
    expect(screen.getAllByText(saved.checkError)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "扫描内容" })).toBeEnabled();
    expect(scan).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("publishes a late branch change without replacing the new inspector or unrelated dialog", async () => {
    const user = userEvent.setup();
    const { service } = await fixture();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const execute = service.switchRepositoryBranch.bind(service);
    vi.spyOn(service, "switchRepositoryBranch").mockImplementationOnce(async (...args) => {
      await pending;
      return execute(...args);
    });
    render(<App appService={service} />);
    await user.click(await screen.findByRole("row", { name: /example\/changed/ }));
    await user.click(screen.getByRole("button", { name: "切换跟踪分支" }));
    await user.click(screen.getByRole("button", { name: "确认切换" }));
    await user.click(screen.getByRole("row", { name: /example\/current/ }));
    await user.click(screen.getByRole("button", { name: "添加仓库" }));
    await act(async () => release());
    expect(screen.getByRole("dialog", { name: "添加仓库" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "example/current" })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /example\/changed.*master/ })).toHaveTextContent("历史记录");
  });

  it("opens the skill's original repository ID in both source actions after a switch", async () => {
    const user = userEvent.setup();
    const { service, workspace, failed } = await fixture();
    const base = await service.bootstrap();
    const changed = await service.switchRepositoryBranch(failed.id, failed.ref, "main", workspace);
    const skill = { ...workspace.skills[0], name: "historical-index", repo: failed.name, repoId: failed.id, ref: failed.ref };
    vi.mocked(service.bootstrap).mockResolvedValue({ ...base, workspace: { ...changed, skills: [skill] } });
    window.history.replaceState(null, "", "/?lang=zh&tab=skills");
    render(<App appService={service} />);
    await user.click(await screen.findByRole("button", { name: "来源: historical-index" }));
    const original = () => screen.getByRole("row", { name: /example\/changed.*master/ });
    expect(original()).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("button", { name: "技能" }));
    await user.click(screen.getByRole("row", { name: /historical-index/ }));
    await user.click(screen.getByRole("button", { name: "来源" }));
    expect(original()).toHaveAttribute("aria-selected", "true");
  });

  it("retains a successful SHA, last index and backup access after a ZIP download timeout", async () => {
    const user = userEvent.setup();
    const { service, workspace, current } = await fixture();
    vi.spyOn(service, "scanRepositoryContents").mockRejectedValueOnce(new Error("ZIP 下载超时"));
    const checked = { ...current, remoteSha: "new-sha", scanPending: true };
    vi.spyOn(service, "refreshWorkspace").mockResolvedValue({ ...workspace, repositories: [checked] });
    render(<App appService={service} />);
    await user.click(await screen.findByRole("row", { name: /example\/current/ }));
    await user.click(screen.getByRole("button", { name: "扫描内容" }));
    expect(screen.getByRole("status")).toHaveTextContent("ZIP 下载超时");
    const row = screen.getByRole("row", { name: /example\/current/ });
    expect(row).toHaveTextContent("new-sha");
    expect(row).toHaveTextContent("待扫描");
    expect(row).toHaveTextContent("成功");
    expectRetainedIndex();
    expect(screen.getByRole("button", { name: "立即备份" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "扫描内容" })).toBeEnabled();
  });
});
