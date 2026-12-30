import { expect, test, type Page } from "@playwright/test";

test("构建 CSS 在不支持 color-mix 时保留真实计算背景", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.route(/^http:\/\/127\.0\.0\.1:4173\/assets\/[^/]+\.css$/, async (route) => {
    const response = await route.fetch();
    // Simulate unsupported syntax, including @supports evaluation, on the real built stylesheet.
    await route.fulfill({ response, body: (await response.text()).replaceAll("color-mix(", "unsupported-color-mix(") });
  });
  await page.goto("/?lang=zh&tab=prompts");
  const backgrounds = await page.evaluate(() => {
    const root = document.createElement("section");
    root.className = "prompts-view";
    root.dataset.theme = "light";
    const classes = ["prompt-tag", "prompt-tag", "prompt-tag", "prompt-card is-drag-placeholder", "prompt-inline-error"];
    for (const className of classes) {
      const element = document.createElement("div");
      element.className = className;
      root.append(element);
    }
    document.body.append(root);
    const result = Array.from(root.children, element => getComputedStyle(element).backgroundColor);
    root.remove();
    return result;
  });
  expect(backgrounds).toEqual([
    "rgb(234, 242, 255)", "rgb(234, 242, 255)", "rgb(234, 242, 255)",
    "rgb(234, 242, 255)", "rgb(255, 255, 255)",
  ]);
  expectNoExternalRequests();
});

async function blockExternalRequests(page: Page) {
  const externalRequests: string[] = [];
  const context = page.context();

  await context.route("**/*", async (route) => {
    const requestUrl = route.request().url();
    const url = new URL(requestUrl);
    if (url.origin === "http://127.0.0.1:4173") {
      await route.continue();
      return;
    }

    externalRequests.push(requestUrl);
    await route.abort("blockedbyclient");
  });

  await context.routeWebSocket("**/*", async (webSocket) => {
    const socketUrl = webSocket.url();
    const url = new URL(socketUrl);
    if (url.origin === "ws://127.0.0.1:4173") {
      webSocket.connectToServer();
      return;
    }
    externalRequests.push(socketUrl);
    await webSocket.close({ code: 1008, reason: "external network disabled in Demo E2E" });
  });

  return () => expect(externalRequests).toEqual([]);
}

test("失败任务可用键盘打开并复制完整诊断，复制失败不会报成功", async ({ page, context }, testInfo) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  const consoleErrors: string[] = [];
  page.on("pageerror", error => consoleErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.goto("/?lang=zh&tab=tasks&demo=retry-race");
  await expect(page).toHaveTitle("Skill Repo Tracker");
  await expect(page.getByRole("heading", { level: 1, name: "任务" })).toBeVisible();
  await page.getByRole("button", { name: "失败", exact: true }).click();
  const details = page.getByRole("button", { name: "任务详情: example-org/content-skill-kit" });
  await details.focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("aria-pressed", "true");
  const panel = page.locator("aside.log-panel");
  await expect(panel).toContainText("example-org/content-skill-kit");
  await expect(panel.locator('pre[aria-label="任务日志"]')).toHaveCSS("white-space", "pre-wrap");
  await panel.getByRole("button", { name: "复制: example-org/content-skill-kit" }).click();
  await expect(page.getByRole("status")).toContainText("任务详情和日志已复制");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  for (const text of ["demo-retry-failed", "example-org/content-skill-kit", "failed", "last_backup_sha unchanged"]) {
    expect(copied).toContain(text);
  }
  await page.screenshot({ path: testInfo.outputPath("task-failure-details.png"), fullPage: true });
  await page.setViewportSize({ width: 1120, height: 720 });
  await expect(panel).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("task-failure-details-minimum-window.png"), fullPage: true });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: () => Promise.reject(new Error("clipboard denied")),
    } });
  });
  await panel.getByRole("button", { name: "复制: example-org/content-skill-kit" }).click();
  await expect(page.getByRole("status")).toContainText("clipboard denied");
  await expect(page.getByRole("status")).not.toContainText("已复制");
  expect(consoleErrors).toEqual([]);
  expectNoExternalRequests();
});

test("DemoAppService 支撑设置与仓库只读关键流且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=settings");

  await expect(page.getByRole("heading", { level: 1, name: "设置" })).toBeVisible();
  await expect(page.getByText("自动检测间隔")).toBeVisible();
  await expect(page.getByText("元数据并发")).toHaveCount(0);
  await expect(page.getByText("失败重试次数")).toHaveCount(0);
  await expect(page.getByText("备份历史保留数量")).toHaveCount(0);
  await page.getByRole("button", { name: "检查更新" }).click();
  await expect(page.getByText("当前已是最新版本。").first()).toBeVisible();

  await page.getByRole("button", { name: "仓库", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "仓库" })).toBeVisible();
  const repositoryRow = page.locator("tbody tr").filter({
    hasText: "example-org/content-skill-kit",
  });
  await repositoryRow.click();
  await expect(page.getByRole("heading", {
    level: 2,
    name: "example-org/content-skill-kit",
  })).toBeVisible();
  await expect(page.getByText("已识别技能 (3)")).toBeVisible();
  await page.getByRole("button", { name: "打开备份目录" }).click();
  await expect(page.getByRole("heading", {
    level: 2,
    name: "example-org/content-skill-kit",
  })).toBeVisible();

  expectNoExternalRequests();
});

test("检测全部仓库会生成可审计任务，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=tasks");

  const checkRows = page.getByRole("row", { name: /检测远端状态.*全部仓库/ });
  const previousCount = await checkRows.count();
  await page.getByRole("button", { name: "仓库", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "仓库" })).toBeVisible();

  await page.getByRole("button", { name: "检测全部" }).click();
  await page.getByRole("button", { name: "任务", exact: true }).click();

  await expect(page.getByRole("heading", { level: 1, name: "任务" })).toBeVisible();
  await expect(checkRows).toHaveCount(previousCount + 1);
  const completedCheck = checkRows.first();
  await expect(completedCheck).toContainText("成功");
  await completedCheck.click();
  const taskLog = page.getByRole("heading", { level: 2, name: "任务日志" });
  await expect(taskLog).toBeVisible();
  await expect(taskLog.locator("..").locator("..")).toContainText("重新计算备份状态");
  await expect(taskLog.locator("..").locator("..")).toContainText("找不到跟踪分支 master");
  await expect(taskLog.locator("..").locator("..")).toContainText("example-org/hello-world · master → main");

  expectNoExternalRequests();
});

test("检测自动切换失效的旧默认分支，不迁移勾选、快照或扫描内容", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=repositories");
  await page.getByRole("button", { name: "清空选择" }).click();
  await page.getByPlaceholder("搜索仓库名称...").fill("hello-world");
  const history = page.getByRole("row", { name: /hello-world.*master/ });
  await history.getByRole("checkbox").check();
  await history.click();
  await page.getByRole("button", { name: "检测全部" }).click();
  await expect(page.getByRole("status")).toContainText("已自动切换 1 个仓库");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(history).toContainText("历史记录");
  await expect(history).toContainText("1a2b3c4");
  await expect(history.getByRole("checkbox")).toBeDisabled();
  await expect(history.getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByRole("button", { name: "打开备份目录" })).toBeEnabled();
  const target = page.getByRole("row", { name: /hello-world.*main/ });
  await expect(target.getByRole("checkbox")).not.toBeChecked();
  await expect(target).toContainText("待扫描");
  await expect(page.getByRole("button", { name: "备份选中（0）" })).toBeDisabled();
  await page.getByRole("button", { name: "从未备份" }).click();
  await expect(history).toHaveCount(0);
  await target.click();
  await expect(page.getByRole("checkbox", { name: "允许备份" })).toBeChecked();
  await page.getByRole("button", { name: "扫描内容" }).click();
  await expect(target).not.toContainText("待扫描");
  expectNoExternalRequests();
});

test("保留手动切换入口，确认后保留历史，显式扫描新分支，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=repositories");
  await page.getByRole("button", { name: "检测全部" }).click();
  await page.getByRole("button", { name: "检测失败" }).click();
  await page.getByPlaceholder("搜索仓库名称...").fill("missing-skill");
  const old = page.locator('tr[data-repository-id="missing"]');
  await expect(old).toContainText("找不到跟踪分支 master");
  await old.click();
  const inspector = page.locator(".inspector");
  await expect(inspector).toContainText("找不到跟踪分支 master");
  await inspector.getByRole("button", { name: "切换跟踪分支" }).click();
  const confirmation = page.getByRole("dialog", { name: "切换跟踪分支" });
  await expect(confirmation).toContainText("master → main");
  await confirmation.getByRole("button", { name: "确认切换" }).click();
  await expect(old).toContainText("历史记录");
  await expect(old.getByRole("checkbox")).toBeDisabled();
  const active = page.locator('tr[aria-selected="true"]');
  await expect(active).toContainText("待扫描");
  await page.getByRole("button", { name: "检测全部" }).click();
  await expect(active).toContainText("待扫描");
  await inspector.getByRole("button", { name: "扫描内容" }).click();
  await expect(active).not.toContainText("待扫描");
  await old.click();
  await expect(inspector.getByRole("button", { name: "扫描内容" })).toHaveCount(0);
  await expect(inspector.getByRole("button", { name: "立即备份" })).toBeDisabled();
  expectNoExternalRequests();
});

test("选择仓库并确认备份后可查看成功状态和日志，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=repositories");

  await page.getByRole("button", { name: "清空选择" }).click();
  await page.getByRole("checkbox", { name: "仓库: example-org/content-skill-kit" }).check();
  await page.getByRole("button", { name: "备份选中（1）" }).click();

  const backupDialog = page.getByRole("dialog", { name: "备份选中仓库" });
  await expect(backupDialog).toBeVisible();
  await expect(backupDialog.getByText("example-org/content-skill-kit", { exact: true })).toBeVisible();
  await backupDialog.getByRole("button", { name: "确认备份" }).click();
  await expect(backupDialog).toHaveCount(0);

  const repositoryRow = page.getByRole("row", { name: /example-org\/content-skill-kit/ });
  await expect(repositoryRow).toContainText("已备份");
  await repositoryRow.click();
  await page.getByRole("button", { name: "打开备份目录" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "example-org/content-skill-kit" })).toBeVisible();

  await page.getByRole("button", { name: "任务", exact: true }).click();
  const backupTask = page.getByRole("row", { name: /备份仓库.*选中仓库.*1 \/ 1.*成功/ }).first();
  await expect(backupTask).toBeVisible();
  await backupTask.click();
  const taskLog = page.getByRole("heading", { level: 2, name: "任务日志" });
  await expect(taskLog).toBeVisible();
  await expect(taskLog.locator("..").locator("..")).toContainText("写入 manifest.json");

  expectNoExternalRequests();
});

test("全选跨越所有仓库页并在确认后备份完整选择，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=repositories");
  await page.getByRole("button", { name: "清空选择" }).click();
  const all = page.getByRole("checkbox", { name: "全选当前筛选结果（跨所有页）" });
  await all.check();
  const backup = page.getByRole("button", { name: /备份选中（\d+）/ });
  const total = Number((await backup.innerText()).match(/（(\d+)）/)?.[1]);
  expect(total).toBeGreaterThan(15);
  await page.getByRole("button", { name: "下一页" }).click();
  const rows = page.locator("tbody input[type=checkbox]");
  expect(await rows.count()).toBeGreaterThan(0);
  for (const row of await rows.all()) await expect(row).toBeChecked();
  await rows.first().uncheck();
  await expect(all).toHaveAttribute("aria-checked", "mixed");
  await page.getByRole("button", { name: "首页" }).click();
  await expect(all).toHaveAttribute("aria-checked", "mixed");
  await all.check();
  await expect(backup).toHaveText(`备份选中（${total}）`);
  await backup.click();
  const dialog = page.getByRole("dialog", { name: "备份选中仓库" });
  await dialog.getByRole("button", { name: "确认备份" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "任务", exact: true }).click();
  await expect(page.getByRole("row", { name: new RegExp(`备份仓库.*选中仓库.* / ${total}`) }).first()).toBeVisible();
  expectNoExternalRequests();
});

test("新增远端仓库使用稳定 ID 并自动聚焦详情，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=repositories");

  await page.getByRole("button", { name: "添加仓库" }).click();
  const addDialog = page.getByRole("dialog", { name: "添加仓库" });
  await addDialog.getByRole("textbox", { name: "仓库 URL 或 owner/repo" }).fill("a11y/demo-skill");
  await addDialog.getByRole("textbox", { name: "Ref" }).fill("release");
  await addDialog.getByRole("textbox", { name: "备注" }).fill("E2E stable identity");
  await addDialog.getByRole("button", { name: "添加并扫描" }).click();
  await expect(addDialog).toHaveCount(0);

  const repositoryRow = page.getByRole("row", { name: /a11y\/demo-skill/ });
  await expect(repositoryRow).toBeVisible();
  await expect(repositoryRow).toHaveAttribute("data-repository-id", "demo:a11y/demo-skill@release");
  await expect(repositoryRow).toHaveAttribute("aria-selected", "true");
  await expect(repositoryRow).toContainText("E2E stable identity");
  await expect(page.getByRole("heading", { level: 2, name: "a11y/demo-skill" })).toBeVisible();
  await expect(page.getByRole("textbox", {
    name: "记录用途、场景、安装注意事项或迁移说明。",
  })).toHaveValue("E2E stable identity");

  expectNoExternalRequests();
});

test("Demo 中取消或不可用的本地目录选择不会生成任务，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=tasks");

  const taskRows = page.getByRole("table").getByRole("row");
  const previousCount = await taskRows.count();
  await page.getByRole("button", { name: "技能", exact: true }).click();
  await page.getByRole("button", { name: "添加本地仓库" }).click();
  await page.getByRole("button", { name: "任务", exact: true }).click();

  await expect(taskRows).toHaveCount(previousCount);
  await expect(page.getByRole("row", { name: /扫描本地仓库/ })).toHaveCount(0);

  expectNoExternalRequests();
});

test("失败任务重试被较新的仓库变更 supersede，并清理 optimistic 状态", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=tasks&demo=retry-race");

  const failedTask = page.getByRole("row", { name: /备份仓库.*example-org\/content-skill-kit.*失败/ });
  await expect(failedTask).toBeVisible();
  await failedTask.getByRole("button", { name: "重试: example-org/content-skill-kit" }).click();
  await expect(failedTask.getByRole("button", { name: "重试: example-org/content-skill-kit" })).toHaveText("重试中…");

  await page.getByRole("button", { name: "仓库", exact: true }).click();
  await page.getByRole("button", { name: "添加仓库" }).click();
  const addDialog = page.getByRole("dialog", { name: "添加仓库" });
  await addDialog.getByRole("textbox", { name: "仓库 URL 或 owner/repo" }).fill("quality/newer-repository");
  await addDialog.getByRole("button", { name: "添加并扫描" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "quality/newer-repository" })).toBeVisible();

  await page.getByRole("button", { name: "任务", exact: true }).click();
  await expect(page.getByRole("row", { name: /扫描仓库.*quality\/newer-repository.*成功/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /备份仓库.*example-org\/content-skill-kit.*失败/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "重试中…" })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /重试任务.*example-org\/content-skill-kit/ })).toHaveCount(0);

  expectNoExternalRequests();
});

test("设置最小窗口可见同步与接入入口，低频维护默认收起", async ({ page }, testInfo) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.setViewportSize({ width: 1120, height: 720 });
  for (const language of ["zh", "en"]) {
    const zh = language === "zh";
    const appearance = zh ? "" : "&theme=dark&density=compact";
    await page.goto(`/?tab=settings&lang=${language}${appearance}`);
    const save = page.getByRole("button", { name: zh ? "保存设置" : "Save Settings" });
    await expect(save).toBeInViewport();
    await expect(page.getByRole("checkbox", { name: "Antigravity App / IDE" })).toBeInViewport();
    await expect(page.getByRole("checkbox", { name: "Gemini" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: zh ? "AI 备注" : "AI notes" })).toBeInViewport();
    const workspace = page.getByRole("region", { name: zh ? "Agent 接入" : "Agent access" });
    await expect(workspace).toBeInViewport();
    const guide = workspace.getByRole("button", { name: zh ? "接入说明" : "Connection guide" });
    await expect(workspace.getByRole("button")).toHaveCount(1);
    await expect(guide).toBeInViewport();
    await guide.press("Enter");
    const dialog = page.getByRole("dialog", { name: zh ? "Agent 接入说明" : "Agent connection guide" });
    await expect(dialog.getByRole("radio")).toHaveCount(2);
    const vault = dialog.getByRole("radio", { name: zh ? "仅接入凭据库" : "Credential vault only" });
    await expect(vault).toBeChecked();
    await vault.press("ArrowRight");
    await expect(dialog.getByRole("radio", { name: zh ? "同时接入全部能力" : "All capabilities" })).toBeChecked();
    const copyGuide = dialog.getByRole("button", { name: zh ? "复制说明给 Agent" : "Copy guide for Agent" });
    await expect(copyGuide).toBeDisabled();
    await expect(copyGuide).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(guide).toBeFocused();
    const layout = page.locator(".settings-layout");
    expect(await layout.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`settings-${language}-minimum-window.png`) });

    const migration = page.getByText(zh ? "数据迁移" : "Data Migration", { exact: true });
    const exportData = page.getByRole("button", { name: zh ? "导出数据" : "Export Data" });
    await expect(exportData).toBeHidden();
    await migration.press("Enter");
    await expect(exportData).toBeVisible();
    await migration.press("Enter");
    await expect(exportData).toBeHidden();
    const maintenance = page.getByText(zh ? "密码、备份与访问码" : "Password, backups and access code", { exact: true });
    const restore = page.getByRole("button", { name: zh ? "恢复备份" : "Restore backup", exact: true });
    await expect(restore).toBeHidden();
    await maintenance.press("Space");
    await expect(restore).toBeVisible();
    await restore.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport();
    expect(await layout.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`settings-${language}-vault.png`) });
  }
  expectNoExternalRequests();
});

test("设置从默认值保存并由服务回灌，切换页面后仍保持，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=settings");

  const interval = page.getByRole("slider", { name: "自动检测间隔" });
  const backupRoot = page.getByRole("textbox", { name: "本地目录" });
  await expect(page.getByRole("button", { name: "浅色主题" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "舒适" })).toHaveAttribute("aria-pressed", "true");
  await expect(interval).toHaveValue("60");
  await expect(backupRoot).toHaveValue("~/SkillRepoBackups");
  await expect(page.getByText("元数据并发")).toHaveCount(0);
  await expect(page.getByText("失败重试次数")).toHaveCount(0);
  await expect(page.getByText("备份历史保留数量")).toHaveCount(0);
  await page.getByRole("button", { name: "检查更新" }).click();
  await expect(page.getByText("当前已是最新版本。").first()).toBeVisible();

  await page.getByRole("button", { name: "黑色主题" }).click();
  await page.getByRole("button", { name: "紧凑" }).click();
  await interval.fill("75");
  await backupRoot.fill("/tmp/demo-backups/");
  await page.getByRole("button", { name: "保存设置" }).click();

  await expect(page.getByRole("status")).toHaveText("设置已保存。");
  await expect(backupRoot).toHaveValue("/tmp/demo-backups");
  await page.getByRole("button", { name: "仓库", exact: true }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByRole("button", { name: "黑色主题" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "紧凑" })).toHaveAttribute("aria-pressed", "true");
  await expect(interval).toHaveValue("75");
  await expect(backupRoot).toHaveValue("/tmp/demo-backups");

  expectNoExternalRequests();
});

test("GitHub 429 显示 reset_at 后可确定性恢复，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=github&demo=github-rate-limit");

  await expect(page.getByRole("heading", { level: 1, name: "GitHub" })).toBeVisible();
  await page.getByRole("button", { name: "刷新 GitHub" }).click();
  await expect(page.getByRole("status")).toContainText("429");
  await expect(page.getByRole("status")).toContainText("reset_at=2026-09-03T12:00:00Z");

  await page.getByRole("button", { name: "刷新 GitHub" }).click();
  await expect(page.getByRole("status")).toContainText("远端状态已刷新");
  await expect(page.getByText("example-org/private-skill-kit", { exact: true })).toBeVisible();

  expectNoExternalRequests();
});

test("Prompt 可创建标签、搜索并完成 ZIP 批量导出导入，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=prompts");

  await expect(page.getByRole("heading", { level: 1, name: "提示词库" })).toBeVisible();
  await page.getByRole("button", { name: "新建提示词" }).click();
  const editor = page.getByRole("dialog", { name: "创建提示词" });
  await editor.getByRole("textbox", { name: "标题" }).fill("发布安全复验");
  await editor.getByRole("textbox", { name: "正文" }).fill("验证 tag、search 与 ZIP export/import 的离线闭环。");
  await editor.getByRole("textbox", { name: "新标签名称" }).fill("发布治理");
  await editor.getByRole("button", { name: "新增标签" }).click();
  await expect(editor.getByRole("checkbox", { name: "发布治理" })).toBeChecked();
  await editor.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("提示词已保存", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "关闭" }).click();
  const search = page.getByRole("searchbox", { name: "搜索提示词" });
  await search.fill("发布安全复验");
  const promptCard = page.getByRole("article", { name: "发布安全复验" });
  await expect(promptCard).toBeVisible();
  await promptCard.getByRole("checkbox", { name: "选择：发布安全复验" }).check();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "批量导出" }).click();
  await expect(page.getByText("导出任务已完成", { exact: true })).toBeVisible();

  await promptCard.click();
  const promptDrawer = page.getByRole("dialog", { name: "发布安全复验" });
  await expect(promptDrawer).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await promptDrawer.getByRole("button", { name: "删除提示词" }).click();
  await expect(page.getByText("提示词已删除", { exact: true })).toBeVisible();
  await expect(promptCard).toHaveCount(0);

  await page.getByRole("button", { name: "批量导入" }).click();
  const importDialog = page.getByRole("dialog", { name: "导入提示词 ZIP" });
  await expect(importDialog).toBeVisible();
  await expect(importDialog.getByRole("combobox", { name: "冲突处理" })).toHaveValue("duplicate");
  await importDialog.getByRole("button", { name: "导入提示词" }).click();
  await expect(importDialog.getByRole("heading", { level: 2, name: "导入完成" })).toBeVisible();
  await importDialog.locator("footer").getByRole("button", { name: "关闭" }).click();
  await search.fill("发布安全复验");
  await expect(page.getByRole("article", { name: "发布安全复验" })).toBeVisible();

  expectNoExternalRequests();
});

test("生产 bundle 在 Safari 15.0 缺少 Object.hasOwn 时仍可渲染 Markdown", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(Object, "hasOwn", {
      configurable: true,
      value: undefined,
      writable: true,
    });
  });
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=prompts");

  expect(await page.evaluate(() => typeof Object.hasOwn)).toBe("function");
  await page.getByRole("article", { name: "本地优先检查清单" }).click();
  const promptDrawer = page.getByRole("dialog", { name: "本地优先检查清单" });
  await expect(promptDrawer.getByRole("heading", { name: "检查", exact: true })).toBeVisible();
  expect(pageErrors).toEqual([]);
  expectNoExternalRequests();
});

test("无需备份仓库仍可选中和检测，但批量备份会跳过，且不访问外部服务", async ({ page }) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?lang=zh&tab=repositories");
  await page.getByRole("button", { name: "清空选择" }).click();
  const watchingName = "example-org/content-skill-kit";
  const watchingRow = page.locator("tbody tr").filter({ hasText: watchingName });
  await watchingRow.click();
  const preference = page.getByRole("checkbox", { name: "允许备份", exact: true });
  await expect(preference).toBeChecked();
  await preference.uncheck();
  await expect(preference).not.toBeChecked();
  await expect(watchingRow).toContainText("无需备份");
  await expect(page.getByRole("button", { name: "立即备份", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "打开备份目录", exact: true })).toBeEnabled();
  const watchingSelection = page.getByRole("checkbox", { name: `仓库: ${watchingName}`, exact: true });
  await watchingSelection.check();
  await expect(page.getByRole("button", { name: "备份选中（0）", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "清空选择" })).toBeEnabled();
  await page.getByRole("button", { name: "检测全部", exact: true }).click();
  await expect(page.getByRole("button", { name: "检测全部", exact: true })).toBeEnabled();
  await expect(preference).not.toBeChecked();
  await expect(watchingSelection).toBeChecked();
  await page.getByRole("checkbox", { name: "仓库: example-org/agent-framework", exact: true }).check();
  await page.getByRole("button", { name: "备份选中（1）", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "备份选中仓库" });
  await expect(dialog.getByText(watchingName, { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("example-org/agent-framework", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "确认备份", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(watchingRow).toContainText("无需备份");
  await watchingRow.click();
  await expect(preference).not.toBeChecked();
  await preference.check();
  await expect(page.getByRole("button", { name: "立即备份", exact: true })).toBeEnabled();
  expectNoExternalRequests();
});

test("项目文件夹的两种空状态都在可用内容区紧凑居中", async ({ page }, testInfo) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?tab=skills&lang=zh");
  await page.getByRole("button", { name: "项目文件夹" }).click();

  async function checkEmpty(title: string, action: string, stage: string) {
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    for (const [width, height] of [[1440, 800], [1280, 760], [1120, 720]]) {
      await page.setViewportSize({ width, height });
      await expect(page.getByRole("button", { name: action, exact: true })).toBeInViewport();
      const layout = await page.locator(".skill-projects .empty-state").evaluate(empty => {
        const area = empty.parentElement!.getBoundingClientRect();
        const top = empty.previousElementSibling!.getBoundingClientRect().bottom;
        const [icon, heading, copy] = Array.from(empty.children, child => child.getBoundingClientRect());
        return {
          offsetX: Math.abs((icon.left + icon.right - area.left - area.right) / 2),
          offsetY: Math.abs((icon.top + copy.bottom - top - area.bottom) / 2),
          iconGap: heading.top - icon.bottom,
          textGap: copy.top - heading.bottom,
        };
      });
      await page.screenshot({ path: testInfo.outputPath(stage + "-" + width + ".png") });
      expect.soft(layout.offsetX).toBeLessThan(2);
      expect.soft(layout.offsetY).toBeLessThan(18);
      expect.soft(layout.iconGap).toBeGreaterThanOrEqual(0);
      expect.soft(layout.iconGap).toBeLessThanOrEqual(24);
      expect.soft(layout.textGap).toBeGreaterThanOrEqual(0);
      expect.soft(layout.textGap).toBeLessThanOrEqual(16);
    }
  }

  await checkEmpty("还没有项目文件夹", "新建文件夹", "no-folders");
  await page.getByRole("button", { name: "新建文件夹" }).click();
  await page.getByRole("textbox", { name: "文件夹名称" }).fill("啊");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await checkEmpty("选择项目需要的技能", "选择技能", "empty-folder");
  await expect(page.getByRole("button", { name: "导出 ZIP" })).toBeDisabled();
  expectNoExternalRequests();
});

test("文件夹分页在长列表底部保持可见，换页后选中项与详情一致", async ({ page }, testInfo) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.goto("/?tab=skills&lang=zh");
  await page.getByRole("button", { name: "项目文件夹" }).click();
  const create = page.getByRole("button", { name: "新建文件夹" });
  const pager = page.getByRole("combobox", { name: "文件夹页码" });
  for (let i = 1; i <= 31; i++) {
    await create.click();
    await page.getByRole("textbox", { name: "文件夹名称" }).fill("技能项目 " + i);
    await page.getByRole("button", { name: "创建", exact: true }).click();
    if (i === 10) await expect(pager).toBeHidden();
  }
  await expect(pager).toHaveValue("4");
  await expect(page.getByRole("heading", { name: "技能项目 31" })).toBeVisible();
  await pager.selectOption("2");
  const folders = page.getByRole("group", { name: "文件夹", exact: true });
  await expect(folders.getByRole("button")).toHaveCount(10);
  await folders.getByRole("button", { name: /技能项目 18/ }).click();
  for (const [width, height] of [[1440, 800], [1280, 760], [1120, 720]]) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole("heading", { name: "技能项目 18" })).toBeVisible();
    await expect(pager).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "上一页" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "下一页" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "选择技能", exact: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("folder-pages-" + width + ".png") });
  }
  expectNoExternalRequests();
});

test("技能按工具独立链接，项目选择跨筛选且不安装技能", async ({ page }, testInfo) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto("/?tab=skills&lang=zh");
  const name = "source-reviewer-skill";
  const codex = page.getByRole("checkbox", { name: "Codex · " + name });
  const claude = page.getByRole("checkbox", { name: "Claude Code · " + name });
  await expect(codex).toBeEnabled();
  await codex.press("Space");
  await expect(codex).toBeChecked();
  await claude.check();
  await codex.uncheck();
  await expect(claude).toBeChecked();
  await expect(page.locator("aside.skill-inspector")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "整理旧版副本" })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("skill-links-1120.png") });

  await page.getByPlaceholder("搜索 Skill 名称...").fill("source-reviewer");
  await page.getByRole("button", { name: "项目文件夹" }).click();
  await page.getByRole("button", { name: "新建文件夹" }).click();
  await page.getByRole("textbox", { name: "文件夹名称" }).fill("前端审查");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  const select = page.getByRole("button", { name: "选择技能", exact: true });
  await select.click();
  const picker = page.getByRole("dialog", { name: "选择技能" });
  const search = picker.getByRole("searchbox");
  await expect(search).toBeFocused();
  await search.fill("scene-director");
  await picker.getByRole("checkbox", { name: /scene-director/ }).check();
  await search.fill("source-reviewer");
  await picker.getByRole("checkbox", { name: /source-reviewer/ }).check();
  await search.clear();
  await expect(picker.getByText("已选 2 项")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("skill-selector-1120.png") });
  await picker.getByRole("button", { name: "保存", exact: true }).click();
  await expect(select).toBeFocused();
  const exportButton = page.getByRole("button", { name: "导出 ZIP" });
  for (const [width, height] of [[1120, 720], [1280, 800], [1440, 1024]]) {
    await page.setViewportSize({ width, height });
    await expect(select).toBeInViewport();
    await expect(exportButton).toBeInViewport();
    expect(await page.locator(".skill-project-grid").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("skill-projects-" + width + ".png") });
  }
  await exportButton.click();
  await expect(page.locator(".project-report")).toContainText("skills/scene-director-skill/");
  await page.getByRole("button", { name: "全部技能" }).click();
  await expect(page.getByPlaceholder("搜索 Skill 名称...")).toHaveValue("source-reviewer");
  await page.getByPlaceholder("搜索 Skill 名称...").clear();
  await expect(page.getByRole("button", { name: "存入主库: scene-director-skill" })).toBeEnabled();
  await expect(claude).toBeChecked();
  expectNoExternalRequests();
});

test("English skill folders in the compact dark view keep the focused action visible", async ({ page }, testInfo) => {
  const expectNoExternalRequests = await blockExternalRequests(page);
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto("/?tab=skills&lang=en&theme=dark&density=compact");
  await expect(page.getByRole("button", { name: "Project folders" })).toBeInViewport();
  await page.getByRole("checkbox", { name: "Codex · scene-director-skill" }).press("Space");
  const confirm = page.getByRole("dialog", { name: "Store and link" });
  await expect(confirm.getByRole("button", { name: "Store and link to Codex" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(page.getByRole("checkbox", { name: "Codex · scene-director-skill" })).not.toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("skill-links-en-dark-1120.png") });
  await page.getByRole("button", { name: "Project folders" }).press("Enter");
  await expect(page.getByRole("button", { name: "New folder" })).toBeInViewport();
  expectNoExternalRequests();
});
