import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceAgentSettings } from "./WorkspaceAgentSettings";
import { DemoCredentialTransport } from "./demoCredentialTransport";
import type { WorkspaceSession } from "./workspaceAgent";

function setup(session = vi.fn<WorkspaceSession>().mockResolvedValue({ enabled: false }), demo = false) {
  const access = {
    session,
    refresh: vi.fn(async (active: () => boolean) => { expect(active()).toBe(true); }),
    copyText: vi.fn(async (_text: string) => {}),
  };
  const transport = new DemoCredentialTransport();
  const request = vi.spyOn(transport, "request");
  render(<WorkspaceAgentSettings access={access} transport={transport} language="zh" demo={demo} />);
  return { ...access, request, user: userEvent.setup() };
}

describe("workspace Agent settings", () => {
  it("never contacts an injected desktop transport in the web demo", () => {
    const { session } = setup(undefined, true);
    expect(screen.getByText(/浏览器演示不会启用工作区访问/)).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toEqual([screen.getByRole("button", { name: "接入说明" })]);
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

  it("uses the shared two-scope guide on demand and never changes workspace access", async () => {
    const { user, session, request, copyText } = setup();
    await screen.findByText("已关闭");
    expect(request).not.toHaveBeenCalled();
    const open = screen.getByRole("button", { name: "接入说明" });
    await user.click(open);
    const dialog = screen.getByRole("dialog", { name: "Agent 接入说明" });
    expect(within(dialog).getAllByRole("radio")).toHaveLength(2);
    expect(within(dialog).getByRole("radio", { name: "仅接入凭据库" })).toBeChecked();
    await user.selectOptions(within(dialog).getByRole("combobox"), "claude_code");
    await user.click(within(dialog).getByRole("radio", { name: "同时接入全部能力" }));
    expect(request).toHaveBeenLastCalledWith({ action: "agent_guide", client: "claude_code", scope: "all" });
    expect(within(dialog).getByRole("button", { name: "复制说明给 Agent" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(open).toHaveFocus();
    await user.click(open);
    expect(request).toHaveBeenLastCalledWith({ action: "agent_guide", client: "codex", scope: "vault" });
    expect(screen.getByRole("radio", { name: "仅接入凭据库" })).toBeChecked();
    expect(session.mock.calls).toEqual([[{ action: "status" }]]);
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
