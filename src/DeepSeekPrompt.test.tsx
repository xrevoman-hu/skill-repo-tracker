import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { DeepSeekSettings } from "./DeepSeekSettings";
import { defaultConfig } from "./deepseek";
import type { DeepSeekService } from "./deepseek";

async function openSettings(language = "zh") {
  const service = {
    deepSeekSettings: vi.fn<DeepSeekService["deepSeekSettings"]>().mockResolvedValue({
      keyConfigured: true, config: defaultConfig,
    }),
    deepSeekNotes: vi.fn<DeepSeekService["deepSeekNotes"]>(),
    applyNoteChanges: vi.fn<DeepSeekService["applyNoteChanges"]>(),
  };
  const user = userEvent.setup();
  render(<DeepSeekSettings language={language} service={service} />);
  await screen.findByText(/密钥已保存|Key saved/);
  await user.click(screen.getByRole("button", { name: /配置 DeepSeek|Configure DeepSeek/ }));
  const summary = screen.getByText(language === "zh" ? "备注写作提示词" : "Note writing prompt");
  await user.click(summary);
  const field = screen.getByRole("textbox", { name: /备注写作提示词|Note writing prompt/ });
  return { user, service, field, summary };
}

it("edits a collapsible prompt inside settings and saves it separately from parameter resets", async () => {
  const { user, service, field, summary } = await openSettings();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.getByText(/生成备注时会发给 DeepSeek/)).toBeVisible();
  expect(field).toHaveValue(defaultConfig.notePrompt);
  const notePrompt = "写出具体使用场景，标明适用人群。";
  fireEvent.change(field, { target: { value: notePrompt } });
  await user.click(screen.getByRole("button", { name: "恢复默认参数" }));
  expect(field).toHaveValue(notePrompt);
  await user.click(summary);
  expect(field).not.toBeVisible();
  expect(service.deepSeekSettings).toHaveBeenCalledTimes(1);
  const config = { ...defaultConfig, notePrompt };
  service.deepSeekSettings.mockResolvedValueOnce({ keyConfigured: true, config });
  await user.click(screen.getByRole("button", { name: "保存配置" }));
  expect(service.deepSeekSettings).toHaveBeenLastCalledWith({ action: "save", config });
  await user.click(screen.getByRole("button", { name: "配置 DeepSeek" }));
  await user.click(screen.getByText("备注写作提示词"));
  expect(screen.getByLabelText("备注写作提示词")).toHaveValue(notePrompt);
});

it("rejects whitespace and oversized prompts, counts Unicode characters and restores the default", async () => {
  const { user, service, field } = await openSettings("en");
  const save = screen.getByRole("button", { name: "Save settings" });
  const probe = screen.getByRole("button", { name: "Test connection" });
  for (const value of [" \n ", "文".repeat(2001)]) {
    fireEvent.change(field, { target: { value } });
    expect(save).toBeDisabled();
    expect(probe).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("2,000");
  }
  fireEvent.change(field, { target: { value: "𠮷".repeat(2000) } });
  expect(save).toBeEnabled();
  expect(probe).toBeEnabled();
  expect(screen.getByText("2000 / 2000")).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Model"), "deepseek-v4-pro");
  await user.click(screen.getByRole("button", { name: "Reset prompt" }));
  expect(field).toHaveValue(defaultConfig.notePrompt);
  expect(screen.getByLabelText("Model")).toHaveValue("deepseek-v4-pro");
  expect(service.deepSeekSettings).toHaveBeenCalledTimes(1);
});
