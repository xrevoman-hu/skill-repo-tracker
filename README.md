# Skill Repo Tracker

[中文](#中文) | [English](#english)

本地管理 Skills、提示词和 GitHub 仓库。Local-first Skills, prompts, and GitHub repository management for macOS.

**[Apple Silicon DMG · 下载与 SHA-256 / Download and SHA-256](https://github.com/xrevoman-hu/skill-repo-tracker/releases/latest)** · [v2.1.1 说明 / Changes](docs/releases/v2.1.1.md) · [从 1.x 升级 / Upgrade from 1.x](docs/releases/v2.0.0.md)

**从 1.x 升级**　如使用凭据库，先在应用内单独加密备份。退出应用和共用数据库的 MCP 服务，备份旧应用、数据库和技能目录。同机首次启动 2.x 会自动升级原库，无需导入或整理旧技能。若使用 2.0.0 指南中的 Agent 提示词，请把首行目标版本改为要安装的版本。回退到 1.5.0 时要同时恢复旧应用和升级前的数据库。

**Upgrading from 1.x**　If you use the vault, make an encrypted backup in the app first. Quit the app and any MCP processes sharing the database. Back up the old app, database and Skill directories. On the same Mac, 2.x upgrades the database on first launch and leaves existing Skills in place. No import is needed. If you use the Agent prompt in the 2.0.0 guide, change the target version in the first line to the version you plan to install. To return to 1.5.0, restore both the old app and its pre-upgrade database.

**[正式版下载与发布状态 / Latest public release](https://github.com/xrevoman-hu/skill-repo-tracker/releases/latest)** · [版本说明 / Release notes](RELEASE_NOTES.md) · [贡献指南 / Contributing](CONTRIBUTING.md)

[Agent 接入 / Agent setup](docs/workspace-agent.md) · [凭据库 / Credential vault](docs/credential-vault.md) · [验收与限制 / Acceptance and limitations](docs/credential-vault.md#验收状态) · [历史版本 / Previous versions](RELEASE_NOTES.md)

macOS 12+ · Apple Silicon（arm64）。安装包为 **ad-hoc 签名测试分发，不是 Developer ID 签名，未经过 Apple notarization**；首次打开方式见下文。The installer is ad-hoc signed, not Developer ID signed, and not Apple notarized; first-launch instructions are below.

[![MIT + NO CLAUDE License (MITNC-1.0)](https://img.shields.io/badge/license-MITNC--1.0-blue)](LICENSE)
![Tauri](https://img.shields.io/badge/Tauri-v2-blue)
![React](https://img.shields.io/badge/React-19-61dafb)
![Rust](https://img.shields.io/badge/Rust-backend-orange)
![macOS](https://img.shields.io/badge/macOS-12%2B-lightgrey)

<p align="center">
  <img src="docs/images/v1.1.8/product-logo.png" alt="Skill Repo Tracker Logo" width="96" />
</p>

<p align="center">
  <img src="docs/images/v1.2.8/repositories-demo.png" alt="v1.2.8 仓库管理演示：全部为虚构仓库与示例路径" width="1000" />
</p>

## 界面预览 / Interface Preview

以下截图来自 v1.2.8 前端在本机浏览器中的实际运行，使用自带 `DemoAppService` 虚构数据。账号、仓库、数量、时间、提示词和路径均为演示内容，不来自维护者的真实账号或数据库；这些是 Web 演示截图，不是原生 macOS 窗口截图。

These screenshots capture the locally running v1.2.8 frontend with built-in fictional `DemoAppService` data. Accounts, repositories, counts, dates, prompts, and paths are examples, not maintainer data. They show the web demo, not a native macOS window.

<table>
  <tr>
    <td><strong>技能 / Skills</strong><br /><img src="docs/images/v1.2.8/skills-demo.png" alt="v1.2.8 Skills with fictional repository data" width="480" /></td>
    <td><strong>提示词库 / Prompts</strong><br /><img src="docs/images/v1.2.8/prompts-demo.png" alt="v1.2.8 prompt library with fictional example prompts" width="480" /></td>
  </tr>
</table>

## 中文

Skill Repo Tracker 是一个 local-first macOS 桌面工具，用于追踪 GitHub 仓库、备份源码快照、管理本地 Skills 和提示词。项目可以直接选取追踪的技能导出。常用技能可安装到独立主库，分别链接到 Codex 和 Claude Code。

如果你经常从多个仓库安装 Skills，最容易遇到这些麻烦：

- 不知道哪个 Skill 来自哪个仓库、哪个路径、哪个版本。
- README 里有 `/plugin install`、CLI 或单 Skill 安装命令，但不知道它从哪里来、关联哪些 Skill。
- 手动复制到不同工具目录后，更新和删除都容易乱。
- 覆盖前没有备份，出了问题才发现没有可追溯记录。

### 仓库检测、扫描与备份

从 GitHub 列表添加或留空 Ref 时，只要原分支仍可用，应用就继续跟踪它。检测确认原分支失效后，应用会跟随同一仓库的新默认分支，并记录切换前后的分支名。手动指定 Ref 可以固定分支。旧分支保留快照和项目引用，新分支需单独扫描和备份。

检测只查询仓库信息和最新提交。看到「待扫描」时，点「扫描内容」更新技能、插件和 README 索引。备份会单独下载源码 ZIP，跳过关闭备份、检测失败和已归档的仓库。通过 Agent 备份大仓库时，若客户端提示结果未知，请[先查任务和备份记录](docs/workspace-agent.md#失败处理与边界)，避免重复提交。

### 技能快速上手

| 我想做什么 | 在「技能」页的操作 | 结果 |
|---|---|---|
| 只给某个项目打包 | 打开「项目文件夹」→「新建文件夹」→「选择技能」，按名称、备注、来源仓库或路径搜索，勾选后保存。点「导出 ZIP」并选择保存位置 | 得到 `skills/<技能目录>/SKILL.md` 和配套文件。只追踪的技能仍未安装 |
| 让两个工具共用常用技能 | 在「全部技能」中勾选 Codex 和 Claude Code。尚未安装时，核对来源并确认存入主库 | 两个工具读取同一份文件。取消其中一项后，另一项和主库保留 |
| 暂时保留旧版副本 | 升级后照常使用。在「整理旧版副本」里可以预览，点「稍后处理」退出 | 文件和链接保持原状。无需先整理就能导出项目 |

例如，把同一项代码审查技能加入「网站」和「桌面应用」两个文件夹，只在「网站」里再选网页测试技能。导出「网站」只会打包这两项。下次要更新交付内容，重新导出即可。

### v1.5.0 更新

- GitHub 和仓库共用备注，先写后追踪也会保留。在这两页与技能页的详情中用「AI 备注」单独起草或重写。页头批量操作只补空白，每次最多 20 项，预览后保存。
- 在「设置 → AI 备注」中配置 DeepSeek 官方 API 和写作提示词。默认 Flash，思考开启、等级高。密钥在系统钥匙串，模型和写作偏好保存在本机 SQLite。连接测试和生成都可能计费。生成时会发送写作提示词、所选条目的名称、描述和索引摘录，请先排除敏感内容。
- 在“设置 → Agent 接入 → 接入说明”或凭据页只需配置一个 MCP 服务 `skill_repo_tracker`。“仅接入凭据库”提供 4 个工具，“同时接入全部能力”提供 68 个工具，含 64 个工作区工具。工作区访问和凭据共享分别授权。只用工作区时可选全部，无需建库或开启共享。
- 工作区访问每次启动默认关闭。开启后，同一系统用户下能启动本应用的其他本机进程也能操作工作区。
- 旧版入口仍可用。迁移时先核对差异，经用户确认后替换为一项，避免重复配置。见[接入指南与 Codex 示例](docs/workspace-agent.md)、[产品需求与验收条件](docs/PRD/产品需求.md)和[版本说明](docs/releases/v1.5.0.md)。
- Antigravity App 和 IDE 共用一个目标。原 Gemini 选项已移除，旧副本保留。升级后请按需勾选并保存新目标。

### v1.4.0：本地凭据库

- “插件”下方新增“凭据”，沿用提示词库的卡片、搜索、类型筛选和详情抽屉。可管理网站、SSH、数据库实例、单库账号、邮箱、TLS 证书、API Token 和通用凭据。
- 主密码用于手动解锁和人工查看、复制、导出；凭据与文件原字节保存在独立 SQLCipher 加密库中。Agent 共用访问码由应用保存在 macOS Keychain，与主密码分开。
- 卡片“使用”复制记录定位信息；凭据页右上角和设置中的“Agent 接入说明”共用同一弹窗，只生成所选客户端的文档，不包含密码或访问码。开启共享后，同一电脑、同一系统用户的已配置 Agent 可读取现有和以后新增的全部凭据；返回的秘密可能进入 Agent 上下文与历史。
- 设置提供共享开关、访问码重置、主密码修改及独立加密备份恢复。每次重新打开应用仍须手动解锁。SSH 文件按需以限时租约交给本机工具，显式导出的副本由用户保管。

macOS 凭据界面的历史验收对应 `v1.4.0-rc.4`。各客户端的秘密读取、文件消费和独立口令输入结果按实际测试版本分别记录。详见[验收状态](docs/credential-vault.md#验收状态)与[版本说明](docs/releases/v1.4.1.md)。

### v1.3.0 更新

- 仓库详情新增默认开启的“允许备份”。关闭后继续追踪和查看更新，所有仓库源码 ZIP 备份入口均跳过该仓库；Skill 操作所需的安全备份保持原行为。
- 列表选择与备份许可分开：仍可选中“无需备份”仓库，但备份数量及确认清单只包含允许备份的仓库。
- 旧仓库升级后默认允许备份，已有快照保留。详见[版本说明](docs/releases/v1.3.0.md)。

首次启动会追加数据库迁移。升级前请退出旧版并备份应用数据目录；如需降级，须恢复升级前的数据副本，旧版不能直接写入升级后的数据库。

### v1.2.9 更新

- 修复仓库表头全选仅选中当前页的问题，现在覆盖当前搜索、筛选结果的所有页。
- 翻页和排序保留选择，表头半选状态反映完整筛选范围；取消全选保留范围外选择。
- 备份仍需确认，仅 GitHub 来源仓库可选。详见[版本说明](docs/releases/v1.2.9.md)。

### 它帮你完成什么

- **统一看见来源**：添加 GitHub 仓库后，应用会识别其中的 `SKILL.md`，显示仓库、路径、版本和安装状态。
- **本地提示词库**：以卡片、标签、置顶、全文搜索、分页和持久化手动排序管理长提示词；详情默认只读，显式点击“编辑”后才允许修改。
- **复制、分享与回导**：单篇复制保留原始正文；单篇导出 UTF-8 Markdown，批量导出可分享、可预检回导的安全 ZIP。标签按规范化文本匹配，本机缺失的标签会自动创建。
- **识别安装入口**：插件页会收拢常见 marketplace、CLI 和单 Skill 安装入口，并关联来源仓库与 Skill；它是入口识别器，不是自动安装执行器。
- **多账号 GitHub 工作台**：每个 GitHub 账号都通过弹窗手动添加，个人公开仓库、个人私仓、Starred 和已追踪仓库可以在同一个工作台里筛选和操作。
- **本地备注同步**：GitHub 工作台和仓库页中的同一个 GitHub 仓库共用一条备注，也可以给 Skill 和插件入口记录用途。
- **跨设备迁移**。设置页默认导出 v1 JSON，勾选提示词后使用 v2 `.srtmigration`。两种格式均不含项目清单、链接归属、技能文件、凭据库或应用托管的 GitHub token。导入前请预检备注差异。提示词正文连同粘贴的秘密会以明文导出。
- **安全安装和更新**：更新 Skill 前会检查本地内容是否被改过，避免静默覆盖你的修改。
- **技能按需使用**。逐项链接到 Codex 或 Claude Code，也可以直接把追踪到的技能加入项目文件夹。
- **撤回复制副本**。对使用复制方式的其他工具，应用只处理已核实的受管副本，并在移除前备份。
- **源码快照备份**：仓库更新可以保存 ZIP、manifest 和任务日志，方便以后审计或回滚。从 v2.1.1 起，源码 ZIP 边下载边写入磁盘。下载可以超过 120 秒，连续 120 秒没有收到新数据时会超时。下载失败保留旧快照。
- **凭据存储**：应用托管的 GitHub token 存在 macOS Keychain，不写入 SQLite、manifest 或任务日志。用户自行粘贴到提示词和备注中的秘密不属于这一保证。

### 隐私与分享

- local-first 不等于全部内容都可公开：仓库列表、私仓数量、账号来源、备注、任务日志和完整本机路径都可能识别使用者或暴露工作内容。
- 截图和报错请使用虚构数据；检查表格、状态栏、弹窗、日志、文件选择器和图片元数据。只给头像或账号按钮打码并不足够。
- 提示词、Markdown、ZIP 和迁移包可能包含你输入的明文内容；分享前检查正文与路径，不上传真实数据库、token 或私密导出包。
- 安全问题请按 [SECURITY.md](SECURITY.md) 私密报告，不在公开 Issue 中粘贴凭据或真实用户数据。

### 主库、工具链接与项目文件夹

- **全部技能**中，入库、更新和恢复只修改主库。勾选 Codex 或 Claude Code 建立对应工具的符号链接，尚未入库时会先提示。取消勾选只撤下应用核实的该端链接。通过任一链接编辑会改变共用文件。
- **整理旧版副本**时逐项核实归属。对已确认处理的旧副本，勾选「转为链接」会改用主库，取消「转为链接」会收回该副本。想保留原样就不要选中该项。应用先核实整批备份，再逐项处理。
- **项目文件夹**每页显示 10 个，保存的是技能清单。移除成员或删除文件夹不会卸载技能、断开工具链接或改写已有 ZIP。遇到「已失联」时，移除或重新选择该项。同名技能需在这份清单中只保留一个来源。
- **从 GitHub 导出**时，应用先联网核对版本。追踪只保留索引。需要文件时，优先复用与该提交匹配的可信备份，否则按需下载仓库压缩包。只追踪的技能需要联网。若应用提示可使用上次核实的本机版本，请核对时间再决定。
- **主库有新版**时，先确认更新，再导出。更新会影响所有链接。即使 ZIP 写入失败，已完成的主库更新也会保留。遇到双方都修改的文件，需要先处理差异。
- **其他工具**在设置中选择复制目标并手动应用，也可在单个技能详情中覆盖。应用只移除已核实、已备份的受管副本。Codex 和 Claude Code 不参与批量复制。

### 从 GitHub 开始

1. 在 GitHub 工作台手动添加需要管理的 GitHub 账号。
2. 从对应账号的仓库目录或 Starred 列表中追踪仓库；私仓请从持有权限的账号目录加入。
3. 在“技能”页检查识别出的 Skill、来源路径和版本。
4. 按[技能快速上手](#技能快速上手)选择工具或导出项目。分享前检查 ZIP 里的脚本和明文内容。如果显示「保存结果待核实」，先检查所选位置再重试。

### 数据位置

- 默认 Skill 主库：`~/SkillRepoTracker/skills`
- 默认同步备份：`~/SkillRepoTracker/sync-backups`
- 默认源码备份：`~/SkillRepoBackups`
- 按技能链接到 `~/.claude/skills` 或 `~/.codex/skills`
- 集中整理备份保存在 `~/SkillRepoTracker/skill-conversions`
- 可选同步目标：`~/.gemini/config/skills`、`~/.config/opencode/skills`、`~/.openclaw/skills`、`~/.hermes/skills`
- SQLite 默认位置为 `~/Library/Application Support/com.skillrepotracker.desktop/skill-repo-tracker.sqlite`。旧技能表首次升级时，同目录会生成 `before-skill-projects-*.sqlite` 快照。已升级到核心版本 3 的开发版不会重复生成。仍需另存独立备份。
- 提示词正文：保存在同一 SQLite 中，每篇最多 5 MiB（`5,242,880` UTF-8 bytes）
- GitHub token：macOS Keychain
- v1.4.0 凭据库：应用数据目录内独立的 SQLCipher 库；凭据备份使用专用加密格式，不进入普通迁移包。主密码不持久保存，Agent 访问码保存在 macOS Keychain。

### 本地运行

环境要求：

- macOS 12+
- Node.js 22.23.1（Node 22）
- npm 10.9.8
- Rust / Cargo 1.95.0（声明并由 CI 验证的 MSRV 为 1.89.0）

安装依赖：

```bash
npm ci
```

启动 Web 预览：

```bash
npm run dev
```

启动 Tauri 桌面开发版：

```bash
npm run tauri dev
```

Web 预览使用 mock state；Tauri 桌面版会调用真实 Rust commands、SQLite、文件系统和 GitHub API。

### 构建和验证

本地与 CI 的确定性检查只有一个入口：

```bash
npm run verify
```

它固定执行版本/仓库/架构预算、TypeScript strict、Vitest、Vite build、包体预算、
Cargo fmt、Clippy `-D warnings`、Rust tests 和 Git diff 检查。`CI / verify` 会在该入口后
追加 Playwright E2E；Coverage、MSRV、网络安全审计、性能和 Release 实物是独立 lane，详见
[`docs/rules/testing-release.md`](docs/rules/testing-release.md)。

#### 免费分发测试包

没有 Apple Developer ID 时，本项目只支持明确披露的 ad-hoc 测试分发。发布者的唯一可执行
合同、local/remote phase、manifest 交接与停止条件只维护在
[`docs/rules/testing-release.md`](docs/rules/testing-release.md)；README 不复制操作命令，避免
发布流程分叉。

这种包可以挂载、复制到 `/Applications` 并本机验证，但不是 Apple notarized 公开安装包。首次打开时，macOS 可能提示无法验证开发者；测试用户需要右键打开，或在“系统设置 -> 隐私与安全性”里选择“仍要打开”。安装测试包时请注意：

1. 在 [GitHub Release](https://github.com/xrevoman-hu/skill-repo-tracker/releases/latest) 核对正式版本，下载对应的 `aarch64.dmg` 并核验 SHA-256。升级前先备份应用和资料。从 1.x 升级时请查看[备份和升级检查](docs/releases/v2.0.0.md)。
2. 双击打开 DMG，把 `Skill Repo Tracker.app` 拖入 `/Applications`。
3. 首次启动如果提示“无法验证开发者”或类似安全提示，请在 Finder 里右键这个 App，选择“打开”，再在弹窗中确认“打开”。
4. 如果右键打开仍被拦截，请进入“系统设置 -> 隐私与安全性”，在底部找到被拦截的 Skill Repo Tracker，点击“仍要打开”。

如果要做到普通用户双击下载后无安全提示，仍然需要 Developer ID 签名并完成 Apple notarization。

### 手动验收建议

1. 添加普通仓库，确认可以检测远端 SHA 和创建源码 ZIP 备份。
2. 添加包含 `SKILL.md` 的仓库，确认 Skill 页出现来源路径和版本。
3. 安装 Skill，确认主库写入 `~/SkillRepoTracker/skills`。
4. 分别勾选两个工具，再取消其中一项，确认另一项和主库文件保持不变。
5. 创建项目文件夹，混选已入库与仅追踪的技能，重开后检查清单。
6. 选择保存位置并导出，检查 ZIP 内的目录、文件、脚本权限和未入库状态。
7. 检查发现新版时取消、确认更新及 ZIP 写入失败的结果。

### 为什么不是完整 Git mirror？

Skill Repo Tracker 备份的是当前 GitHub ref 的源码 ZIP 快照。这样更适合“我要留住这次可用状态”的本地工作流，也避免把 Git mirror、LFS、submodule 和增量 fetch 的复杂度带进一个桌面工具。

### 许可证

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) © 2026 xrevoman-hu

本项目采用源码可用许可证，授权范围不包括 Anthropic 及第 2 条列明的其他主体。独立用户为自身目的使用本项目时，只要用途与 Anthropic 无关，就可以自行选择工具或服务。

---

## English

Skill Repo Tracker is a local-first macOS app for people who install, update, and publish AI Skills across multiple tools.

### Repository checks, scans and backups

Add a repository from the GitHub list or leave Ref blank to keep tracking the original branch while it works. If a check confirms that branch is gone, the app switches to the same repository’s new default branch and logs both names. Enter a Ref to pin it. Snapshots and project references stay with the old branch. Scan and back up the new branch separately.

Checks read repository metadata and the latest commit. When you see **Scan needed**, choose **Scan contents** to update the Skill, plugin and README index. Backups download the source ZIP separately. They skip archived records, repositories with backups disabled and repositories that failed their last check. If an Agent reports an unknown outcome for a large backup, [check tasks and backup history](docs/workspace-agent.md#失败处理与边界) before retrying.

### Skills quick start

| Goal | Steps in Skills | Result |
|---|---|---|
| Package Skills for one project | Open **Project folders → New folder → Select skills**. Search by name, note, repository or path. Save your selection, choose **Export ZIP** and pick a destination. | The archive contains `skills/<name>/SKILL.md` and supporting files. Tracked-only Skills stay uninstalled. |
| Share a Skill across tools | In **All Skills**, check Codex and Claude Code. Confirm the source and library installation if prompted. | Both tools read the same files. Unchecking one leaves the other link and the library intact. |
| Keep legacy copies | Leave existing files in place. To preview them, open **Review legacy copies** and choose **Later**. | You can export a project without converting any copies. |

### v1.5.0 Highlights

Configure DeepSeek Flash and a writing prompt in Settings to review Chinese drafts. Single-item actions can rewrite a note. Batches skip existing notes and send at most 20 items per request. The key stays in Keychain. Connection tests and drafts may incur charges. Exclude sensitive items before sending the prompt, selected names, descriptions and indexed excerpts to DeepSeek.

Under Settings → Agent access → Connection guide, configure one MCP server named `skill_repo_tracker`. Choose **Credential vault only** for 4 tools or **All capabilities** for 68 tools, including 64 workspace tools. Allow workspace access for each desktop session. Vault sharing is independent and can stay off if you only need the workspace. Legacy entries still work. Review the differences and confirm before replacing them with one entry. See the [connection guide and Codex example](docs/workspace-agent.md).

When you enable workspace access, any local process running as your OS user that can launch the app can also use the workspace.

Antigravity App and IDE share a single sync target. The former Gemini option is gone. Existing copies remain in place. Select the new target in Settings if you want to sync to Antigravity.

### v1.4.0: local credential vault

- A Credentials page below Plugins reuses the prompt library's cards, search, type filter and detail drawer. Record types cover websites, SSH, database instances, individual database accounts, email, TLS certificates, API tokens and generic credentials.
- A master password unlocks the vault and verifies human viewing, copying and exporting. Records and original file bytes are stored in a separate SQLCipher database. The app manages a separate shared Agent access code in macOS Keychain.
- Each card's Use button copies a record locator. The Agent guide produces only the selected client's instructions, without passwords or access codes. Sharing grants configured Agents on the same computer and OS user access to all existing and future records; returned secrets may enter Agent context and history.
- Settings provide sharing, access-code reset, password change, encrypted backup and recovery. Reopening the app requires manual unlock. SSH files use expiring local leases; users manage explicitly exported copies.

The earlier macOS vault interface checks covered `v1.4.0-rc.4`. Results for credential reads, file use and independent passphrase input apply only to the clients and versions tested. See the [acceptance matrix](docs/credential-vault.md#验收状态) and [release notes](docs/releases/v1.4.1.md).

### v1.3.0 Highlights

Repository details now include an enabled-by-default Allow backup checkbox. Disabling it keeps tracking and update detection active while every repository ZIP backup entry point skips the repository; protective backups for Skill operations retain their existing behavior. Selection is independent of backup permission; counts and confirmation lists include only eligible repositories. Existing repositories default to enabled after migration, and existing snapshots are retained. See the [release notes](docs/releases/v1.3.0.md).

First launch adds a database migration. Quit the previous app and back up its application data directory before upgrading. To downgrade, restore the pre-upgrade data copy; older apps cannot write directly to the upgraded database.

### v1.2.9 Highlights

The repository header checkbox now selects all pages of the current search and filters. Selection survives paging and sorting, and the header mixed state reflects the full result. Unchecking preserves selections outside the filter. Backups still require confirmation and only GitHub repositories are selectable. See the [release notes](docs/releases/v1.2.9.md).

### Privacy and Sharing

Local-first data can still be sensitive. Screenshots may disclose account associations, private-repository counts, notes, task history, and local paths. Use fictional demo data and inspect tables, status bars, dialogs, logs, and image metadata before sharing. Masking only an avatar or account button is insufficient.

GitHub tokens stay in Keychain. In v1.4.0, vault records and attachments use a separate encrypted database; only the shared Agent access code uses Keychain. Secrets pasted into prompts or notes remain user content and may be exported in plaintext. Do not post real databases, private exports, credentials, or personal paths in public issues. Use [SECURITY.md](SECURITY.md) for private vulnerability reporting.

### What It Helps With

- Track which GitHub repository, path, and version each Skill came from.
- Manage long prompts locally with cards, tags, pinning, full-text search, pagination, and persistent manual ordering. Details remain read-only until Edit is explicitly selected.
- Copy the original prompt body, export one prompt as UTF-8 Markdown, or export a safe, shareable batch ZIP that can be preflighted and imported. Tags match by normalized text and missing local tags are created automatically.
- Recognize common plugin install entries from READMEs or plugin manifests and connect them back to their repository and Skills. This identifies install entries; it does not run installation.
- Manage multiple manually added GitHub accounts, including personal public repositories, private repositories, Starred repositories, and tracked repositories.
- Back up repository source ZIPs. Starting in v2.1.1, backups stream to disk and can take longer than 120 seconds. The download times out after 120 consecutive seconds without new data. A failed download leaves earlier snapshots intact.
- Keep one shared local note for the same GitHub repository across the GitHub workbench and tracked repository view, plus notes for Skills and plugin entries.
- To transfer data to another Mac, use the default v1 JSON or include prompts and tags in a v2 `.srtmigration` package. Both omit project lists, link ownership, Skill files, the vault and app-managed GitHub tokens. Check note conflicts before importing. Prompts are exported in plaintext, including any secrets pasted into them.
- Install and update Skills without silently overwriting local edits.
- Enable Codex and Claude Code independently for each Skill. Both links point to the same library files.
- Optionally publish to Antigravity App / IDE, OpenCode, OpenClaw, and Hermes.
- Back up published copies before replacing or removing them.
- Store GitHub tokens in macOS Keychain instead of SQLite or logs.

### Sync Semantics

Installing, updating and restoring affect the library (default `~/SkillRepoTracker/skills`). Edits through a Codex or Claude Code link affect the shared files. During legacy review, leave an item unconfirmed to keep it unchanged. For a confirmed item, clearing **Use link** withdraws the old copy after backup. Other tools use separate copy settings that you apply explicitly.

Project folders store references and show 10 folders per page. A Skill can belong to several folders. Deleting a folder leaves installed Skills, links and previous ZIPs intact. Remove or reselect unavailable entries and keep one source per Skill name in a folder.

Export checks GitHub versions online. When files are needed, it reuses a verified backup for the matching commit or downloads the repository archive. Tracked-only GitHub Skills require a connection. Approved library updates affect linked tools even if saving the ZIP later fails. If the save result is uncertain, check the destination before retrying. Review scripts and plaintext files before sharing.

### Development

```bash
npm ci
npm run dev
npm run tauri dev
```

The deterministic local and CI gate has one entry point: `npm run verify`. `CI / verify`
then adds Playwright E2E; coverage, MSRV, network audit, performance, and release
artifacts remain separate lanes.

Free test distribution without an Apple Developer ID is explicitly ad-hoc. The sole executable
operator contract for its local/remote phases, manifest handoff, and stop conditions lives in
[`docs/rules/testing-release.md`](docs/rules/testing-release.md); this README intentionally does
not duplicate release commands.

This is suitable for GitHub Release test assets that users manually allow through Gatekeeper. It is not an Apple-notarized public installer. A no-warning public DMG still requires Developer ID signing and notarization.

Install notes for the downloaded DMG:

1. Check the version on the [latest GitHub Release](https://github.com/xrevoman-hu/skill-repo-tracker/releases/latest), download its `aarch64.dmg` and verify the SHA-256 checksum. Back up your app and data before upgrading. If you use 1.x, follow the [backup and upgrade checks](docs/releases/v2.0.0.md).
2. Open the DMG and drag `Skill Repo Tracker.app` into `/Applications`.
3. On first launch, macOS may block the app because it is ad-hoc signed. Control-click the app in Finder, choose Open, then confirm Open.
4. If it is still blocked, open System Settings -> Privacy & Security and choose Open Anyway for Skill Repo Tracker.

### License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) © 2026 xrevoman-hu

This source-available license excludes Anthropic and the other parties defined in Section 2. Independent users may choose their own tools or services for their own non-Anthropic purposes.
