import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceAgentSettings } from "./WorkspaceAgentSettings";
import type { WorkspaceAgentResult, WorkspaceSession } from "./workspaceAgent";

function setup(session = vi.fn<WorkspaceSession>().mockResolvedValue({ enabled: false }), demo = false) {
  const access = {
    session,
    refresh: vi.fn(async (active: () => boolean) => { expect(active()).toBe(true); }),
    copyText: vi.fn(async (_text: string) => {}),
  };
  render(<WorkspaceAgentSettings access={access} language="zh" demo={demo} />);
  return { ...access, user: userEvent.setup() };
}

describe("workspace Agent settings", () => {
  it("never contacts an injected desktop transport in the web demo", () => {
    const { session } = setup(undefined, true);
    expect(screen.getByText(/浏览器演示不会启用工作区访问/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(session).not.toHaveBeenCalled();
  });

  it("requires informed confirmation for this session and allows immediate revocation", async () => {
    const { user, session } = setup();
    const allow = await screen.findByRole("button", { name: "允许本次运行" });
    expect(session).toHaveBeenCalledWith({ action: "status" });
    await user.click(allow);
    const dialog = screen.getByRole("dialog", { name: "允许本机 Agent 访问工作区？" });
    expect(dialog).toHaveTextContent("同一系统用户下任何能启动本应用的本机进程");
    expect(dialog).toHaveTextContent("凭据访问单独授权");
    expect(dialog).toHaveTextContent("重启后默认关闭");
    expect(dialog).toHaveTextContent("不会撤销已开始的操作");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(allow).toHaveFocus();
    expect(session).toHaveBeenCalledOnce();
    session.mockResolvedValueOnce({ enabled: true });
    await user.click(allow);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认开启" }));
    expect(session).toHaveBeenLastCalledWith({ action: "enable" });
    await user.click(await screen.findByRole("button", { name: "关闭工作区访问" }));
    expect(session).toHaveBeenLastCalledWith({ action: "disable" });
    expect(await screen.findByText("已关闭")).toBeInTheDocument();
  });

  it("copies a client-specific guide without enabling access", async () => {
    const { user, session, copyText } = setup();
    await screen.findByText("已关闭");
    const connect = screen.getByText("连接 MCP 客户端");
    expect(connect.closest("details")).not.toHaveAttribute("open");
    await user.click(connect);
    await user.selectOptions(screen.getByRole("combobox", { name: "接入客户端" }), "claude_code");
    session.mockResolvedValueOnce({ enabled: false, guide: "synthetic guide" });
    await user.click(screen.getByRole("button", { name: "复制工作区接入说明" }));
    expect(session.mock.calls).toEqual([[{ action: "status" }], [{ action: "guide", client: "claude_code" }]]);
    expect(copyText).toHaveBeenCalledWith("synthetic guide");
    expect(screen.getByRole("status")).toHaveTextContent("已复制工作区接入说明");
    await user.click(screen.getByRole("button", { name: "复制工作区接入说明" }));
    expect(screen.getByRole("alert")).toHaveTextContent("未能生成或复制");
    expect(copyText).toHaveBeenCalledOnce();
  });

  it("does not let a slow guide overrule a subsequent disable", async () => {
    let finish!: (result: WorkspaceAgentResult) => void;
    const guide = new Promise<WorkspaceAgentResult>((resolve) => { finish = resolve; });
    const { user, copyText } = setup(vi.fn<WorkspaceSession>()
      .mockResolvedValueOnce({ enabled: true })
      .mockReturnValueOnce(guide)
      .mockResolvedValueOnce({ enabled: false }));
    await screen.findByText("本次运行已开启");
    await user.click(screen.getByText("连接 MCP 客户端"));
    await user.click(screen.getByRole("button", { name: "复制工作区接入说明" }));
    await user.click(screen.getByRole("button", { name: "关闭工作区访问" }));
    await act(async () => { finish({ enabled: true, guide: "obsolete" }); });
    expect(screen.getByText("已关闭")).toBeInTheDocument();
    expect(copyText).not.toHaveBeenCalled();
  });

  it("keeps failed access changes visibly unknown and allows retry without leaking host errors", async () => {
    const { user } = setup(vi.fn<WorkspaceSession>()
      .mockResolvedValueOnce({ enabled: true })
      .mockRejectedValueOnce(new Error("private host detail"))
      .mockResolvedValueOnce({ enabled: false }));
    await screen.findByText("本次运行已开启");
    await user.click(screen.getByRole("button", { name: "关闭工作区访问" }));
    expect(screen.getByText("状态未知")).toBeInTheDocument();
    expect(screen.getByRole("alert")).not.toHaveTextContent("private host detail");
    await user.click(screen.getByRole("button", { name: "重新检查" }));
    expect(screen.getByText("已关闭")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("warns before replacing draft settings and reports a failed refresh", async () => {
    const { user, refresh } = setup();
    await screen.findByText("已关闭");
    const reload = screen.getByRole("button", { name: "刷新应用数据" });
    await user.click(reload);
    expect(screen.getByRole("dialog")).toHaveTextContent("未保存的设置和备注草稿可能丢失");
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(refresh).not.toHaveBeenCalled();
    refresh.mockRejectedValueOnce(new Error());
    await user.click(reload);
    await user.click(screen.getByRole("button", { name: "确认刷新" }));
    expect(screen.getByRole("alert")).toHaveTextContent("未能刷新应用数据");
    await user.click(reload);
    await user.click(screen.getByRole("button", { name: "确认刷新" }));
    expect(screen.getByRole("status")).toHaveTextContent("已重新读取应用数据");
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
