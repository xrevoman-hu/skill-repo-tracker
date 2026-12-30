# Release Notes

## v2.1.1

[说明与首次打开 / Notes and first launch](docs/releases/v2.1.1.md) · [GitHub Release 与 SHA-256 / Release and SHA-256](https://github.com/xrevoman-hu/skill-repo-tracker/releases/tag/v2.1.1) · [下载 Apple Silicon DMG / Download](https://github.com/xrevoman-hu/skill-repo-tracker/releases/download/v2.1.1/Skill.Repo.Tracker_2.1.1_aarch64.dmg)

仓库备份将源码 ZIP 分块写入磁盘。只要持续收到数据，下载超过 120 秒仍可继续。连续 120 秒没有新数据时下载超时，未完成的文件不会登记为成功快照。若 Agent 提示结果未知，请[先查任务和备份记录](docs/workspace-agent.md#失败处理与边界)。

Repository backups stream source ZIPs to disk. Downloads can run longer than 120 seconds as long as data keeps arriving. After 120 consecutive seconds without new data, the download times out and the partial file is never recorded as a successful snapshot. If an Agent reports an unknown outcome, [check tasks and backup history](docs/workspace-agent.md#失败处理与边界) before retrying.

## v2.1.0

[说明与首次打开 / Notes and first launch](docs/releases/v2.1.0.md) · [正式包与 SHA-256 / Published downloads and SHA-256](https://github.com/xrevoman-hu/skill-repo-tracker/releases)

远端检测不再下载源码 ZIP。跟随默认分支的仓库在旧分支失效时会自动切换并保留历史快照。手动指定的 Ref 继续固定。可独立扫描内容，查看失败原因，备份会跳过检测失败及历史记录。

Remote checks skip ZIP downloads. Default tracking switches only when the old branch disappears and keeps historical snapshots. Explicit refs stay pinned. Scan contents separately and review check errors in the repository details. Backups skip failed checks and archived records.

## v2.0.0

[GitHub Release](https://github.com/xrevoman-hu/skill-repo-tracker/releases/tag/v2.0.0) · [下载 Apple Silicon DMG / Download](https://github.com/xrevoman-hu/skill-repo-tracker/releases/download/v2.0.0/Skill.Repo.Tracker_2.0.0_aarch64.dmg) · [数据库升级说明与 Agent 提示词 / Upgrade guide and Agent prompt](docs/releases/v2.0.0.md)

在「全部技能」中分别启用 Codex 与 Claude Code。只给项目使用的技能可以直接从已追踪仓库选择，导出为以 `skills/` 为顶层目录的 ZIP，无需安装。请在升级前备份数据库和技能目录，凭据库单独加密备份。首次启动自动升级原库，旧技能保持原状。回退到 1.5.0 时必须同时恢复旧应用和升级前的数据库。

Enable Codex and Claude Code independently or export tracked Skills to a ZIP rooted at `skills/` without installing them. Back up your database and Skill directories first, and make a separate encrypted vault backup. The first launch upgrades the existing database and leaves legacy Skills in place. To return to 1.5.0, restore both the old app and the pre-upgrade database.

macOS 12+ · Apple Silicon · ad-hoc 签名，未使用 Developer ID，未经 Apple 公证。Ad-hoc signed without Developer ID or Apple notarization. [首次打开 / First launch](docs/releases/v2.0.0.md)

**SHA-256** · `Skill.Repo.Tracker_2.0.0_aarch64.dmg` · 8,893,716 bytes

```text
9ff5b616f583c6e5fda5ae08aa19014b8b2433c3d40d30c6423fbc9a90733f60
```

## 近期版本

- [1.5.0](docs/releases/v1.5.0.md)用一个 `skill_repo_tracker` MCP 服务接入凭据库（4 个工具）或全部能力（68 个工具）。工作区访问与凭据共享分别授权。旧版迁移见[接入指南](docs/workspace-agent.md)。本版还增加可配置的 DeepSeek 备注与 Antigravity 共享目标。
- [1.4.2](docs/releases/v1.4.2.md)完善任务失败诊断和备份冲突处理。
- [1.4.1](docs/releases/v1.4.1.md)和 [1.4.0](docs/releases/v1.4.0.md)记录凭据功能及验收状态。

以下保留早期版本记录。

## v1.3.0 - 仓库备份许可

- 仓库详情新增默认开启的“允许备份”；关闭后继续追踪、检测更新和查看 README，备份选中、备份有更新、单仓备份、前台调度及旧任务重试均跳过该仓库。
- 列表选择保持独立；“无需备份”有独立状态和筛选，备份数量与确认清单排除关闭项，历史快照仍保留。
- SQLite 追加迁移使旧仓库默认开启，重新检测或追踪不会重置偏好；迁移包保存偏好，旧包缺字段不会重开已有关闭项。
- 开关只限制仓库源码 ZIP 备份；Skill 更新、同步和删除保护所需的安全备份保持原行为。
- 公共 `AGENTS.md` 只索引项目规则，本机资料与约定迁入被 Git 忽略的 `AGENTS-local.md`。
- `rustls 0.23.45` 与所需的 `rustls-webpki 0.103.15` 修复 `RUSTSEC-2026-0285`；审计同时正确显示真实漏洞的公告与包版本，仍对漏洞一律失败，不降低安全门禁。
- 开发测试依赖 `undici` 更新到最小修复补丁 `8.10.2`，处理 npm 高危审计公告。

升级前请退出旧版并备份应用数据目录。首次启动会追加数据库迁移；降级须恢复升级前的数据副本，旧版不能直接写入升级后的数据库。

[下载 Apple Silicon DMG](https://github.com/xrevoman-hu/skill-repo-tracker/releases/download/v1.3.0/Skill.Repo.Tracker_1.3.0_aarch64.dmg) · [完整版本说明](docs/releases/v1.3.0.md)。安装包采用 ad-hoc 签名，不是 Developer ID 签名，也没有经过 Apple notarization。首次打开若被 macOS 拦截，请在 Finder 中按住 Control 点击 App 并选择“打开”，或在“系统设置 -> 隐私与安全性”中选择“仍要打开”。

English summary: v1.3.0 adds an enabled-by-default repository backup preference that is enforced across manual backups, foreground scheduling and retries. Tracking, update detection and existing snapshots are retained. Selection stays independent, migration preserves explicit preferences, and machine-specific agent conventions move to an ignored local overlay. The preference applies only to repository ZIP snapshots; protective backups for Skill operations retain their existing behavior. Quit the previous app and back up its application data before upgrading; downgrading requires restoring that pre-upgrade copy because older apps cannot write directly to the upgraded database. [Download the Apple Silicon DMG](https://github.com/xrevoman-hu/skill-repo-tracker/releases/download/v1.3.0/Skill.Repo.Tracker_1.3.0_aarch64.dmg). The package is ad-hoc signed, not Developer ID signed, and not Apple notarized. If macOS blocks first launch, Control-click the app in Finder and choose Open, or use System Settings -> Privacy & Security -> Open Anyway.

The release also updates `rustls` to `0.23.45` and the required `rustls-webpki` to `0.103.15` for `RUSTSEC-2026-0285`, updates the development/test dependency `undici` to `8.10.2` for the npm high-severity findings, and preserves vulnerability identity in audit diagnostics while continuing to fail on every vulnerability.

## v1.2.7 - 依赖风险账本与安全审计闭环

这个补丁版不新增产品功能，而是把 v1.2.6 之后已合入 `main` 的运行时依赖安全修复与可执行依赖风险治理交付到新的 Apple Silicon DMG。

- `anyhow` 锁定到 `1.0.103`，修复 `RUSTSEC-2026-0190` 记录的 unsoundness；本版不声称该问题已被实际利用。
- 新增追加式 dependency risk ledger，active 风险必须记录依赖身份、advisory、适用 target、owner、理由、退出条件、触发器和最长 90 天复查日期；风险不得静默删除或扩大。
- Security audit 固定使用 `cargo-audit 0.22.2`，在隔离的临时 `CARGO_HOME` 中先证明 crates.io index 与 yanked 检查完整执行，再把 JSON 告警与三个目标平台的 Cargo resolve graph 双向对账；解析、网络、过滤、目标图或账本漂移均 fail closed。
- 当前唯一允许的 active unsound 风险仍是 `glib 0.18.5 / RUSTSEC-2024-0429`，只存在于既有 Linux GTK/WebKitGTK 依赖图，不在 Apple Silicon macOS 产品图中，最晚于 2026-12-01 复查；本版不宣称所有 RustSec 告警清零。
- 五个 GitHub workflows 已固定到 Node 24-native 的 `actions/checkout` v7 与 `actions/setup-node` v7 commit；本版不改变产品行为、SQLite schema、外部 API、设置、后台状态或系统权限。
- Apple Silicon 安装包继续采用 ad-hoc 签名，不是 Developer ID 签名，也没有经过 Apple notarization；首次打开若被 macOS 拦截，请在 Finder 中按住 Control 点击 App 并选择“打开”，或在“系统设置 -> 隐私与安全性”中选择“仍要打开”。

English summary: v1.2.7 adds no product feature. It delivers the post-v1.2.6 `anyhow 1.0.103` runtime security fix and an append-only dependency risk ledger. The pinned `cargo-audit 0.22.2` lane now proves a fresh crates.io index/yanked scan in an isolated temporary `CARGO_HOME`, then reconciles structured findings against three target-specific Cargo resolve graphs. The only active unsound risk remains `glib 0.18.5 / RUSTSEC-2024-0429` in the existing Linux GTK/WebKitGTK graph, not the Apple Silicon macOS product graph, with review due by 2026-12-01; this release does not claim all RustSec warnings are cleared. GitHub workflows use pinned Node 24-native action commits. Product behavior, SQLite, external APIs, settings, background state, and system permissions are unchanged. The package remains ad-hoc signed, not Developer ID signed, and not Apple notarized. If macOS blocks first launch, Control-click the app in Finder and choose Open, or use System Settings -> Privacy & Security -> Open Anyway.

## v1.2.6 - 发布门禁与 RustSec 依赖收口

这个补丁版不新增产品功能，而是把 v1.2.5 发布后已合入 `main` 的治理与依赖安全修复交付到新的 Apple Silicon DMG。

- `Trusted policy / guard` 改为由默认分支代码驱动、与当前 PR head 正确关联的原生 job；不再申请 `checks: write` 或手工创建同名 Check Run。
- `cargo-audit` 固定为 `0.22.2`，恢复对当前 RustSec advisory schema 的解析和稳定执行。
- 锁文件将 `plist` 升级到 `1.10.0`、`quick-xml` 升级到 `0.41.0`，消除已识别的 high-severity RustSec 公告；本版不声称这些问题已被实际利用。
- Browserslist 的传递 lock 已刷新，避免安全审计被过时的浏览器数据阻断。
- 本版不改变 SQLite schema、外部网络 API、设置、后台状态、系统权限或 v1.2.4 的 Skill hash/源码 ZIP 兼容边界。
- Apple Silicon 安装包继续采用 ad-hoc 签名，不是 Developer ID 签名，也没有经过 Apple notarization；首次打开若被 macOS 拦截，请在 Finder 中按住 Control 点击 App 并选择“打开”，或在“系统设置 -> 隐私与安全性”中选择“仍要打开”。

English summary: v1.2.6 adds no product feature. It delivers the governance and dependency-security fixes merged after v1.2.5 in a newly built Apple Silicon DMG. `Trusted policy / guard` is now a native, default-branch-driven job associated with the current PR head, without `checks: write` or a manually created Check Run. The security lane pins `cargo-audit 0.22.2`, and the lockfile updates `plist` to `1.10.0` and `quick-xml` to `0.41.0` to address the identified high-severity RustSec advisories; this release does not claim those issues were exploited. The Browserslist transitive lock is refreshed. SQLite, external APIs, settings, background state, system permissions, and the v1.2.4 Skill digest/source-ZIP compatibility boundaries are unchanged. The package remains ad-hoc signed, not Developer ID signed, and not Apple notarized. If macOS blocks first launch, Control-click the app in Finder and choose Open, or use System Settings -> Privacy & Security -> Open Anyway.

## v1.2.5 - 可执行治理与安全边界收口

这个补丁版不新增产品功能，而是把架构、Rules、ADR、高风险不变量和发布实物合同收敛成可跟随 Git 演进、可在本地与 GitHub 上自动执行的治理体系。

- `npm run verify` 继续作为唯一确定性入口；变更路径会选出应复审的 Rule、ADR 和 Invariant，架构、模块、表面积与验证计划预算会阻止新腐化。
- `main` 现在精确要求 `verify`、`coverage`、`msrv` 和 `Trusted policy / guard` 四项检查；治理关键路径必须在当前 PR head 上完成审查，新 push 会使旧标签证据失效。
- GitHub 治理检查器只精确识别 GitHub 托管的 `Dependabot Updates` 动态 workflow；未知动态 workflow、缺失路径或未知状态仍然 fail closed。
- Keychain service/account 限定在既有 namespace；CSP 固定 `form-action 'none'`，Tauri capability 只保留实际使用的 event/window 权限，外部导航只允许无凭据、无端口的 `https://github.com` URL，GitHub HTTP 只允许 HTTPS 且不继承环境代理。
- 统一发布事实链分别核对本地 commit、annotated tag、GitHub Release、远程 digest 和重新下载的 DMG，绿色源码检查不再被误当作已发布完成。
- 本版不改变 SQLite schema、设置、后台状态或系统权限；v1.2.4 的 Skill canonical/legacy hash 与源码 ZIP 120 秒修复保持原样，不作为本版新功能重复计入。
- Apple Silicon 安装包继续采用 ad-hoc 签名，不是 Developer ID 签名，也没有经过 Apple notarization；首次打开若被 macOS 拦截，请在 Finder 中按住 Control 点击 App 并选择“打开”，或在“系统设置 -> 隐私与安全性”中选择“仍要打开”。

English summary: v1.2.5 adds no product feature. It makes the tracked architecture, Rules, ADRs, invariants, budgets, and release artifact contract executable; activates four exact `main` checks (`verify`, `coverage`, `msrv`, and `Trusted policy / guard`); recognizes only GitHub's exact managed Dependabot workflow tuple while unknown workflows still fail closed; and tightens the existing Keychain namespace, CSP, minimal Tauri capability, external GitHub navigation, and HTTPS-only transport boundaries. The release chain now verifies the exact commit, annotated tag, GitHub Release metadata, digest, and freshly downloaded DMG. The v1.2.4 Skill digest and 120-second source-ZIP fixes remain unchanged and are not presented as v1.2.5 features. The Apple Silicon package remains ad-hoc signed, not Developer ID signed, and not Apple notarized. If macOS blocks the first launch, Control-click the app in Finder and choose Open, or use System Settings -> Privacy & Security -> Open Anyway.

## v1.2.4 - Skill 更新哈希兼容与大 ZIP 读取修复

这个补丁版修复了少数 Skill 在远端目录同时包含同名词干的文件和子目录时，下载 ZIP 与临时落盘目录会采用不同排序语义、从而导致更新校验失败的问题；同时修复较大源码 ZIP 被普通 GitHub API 的 30 秒预算过早中断的问题。

- ZIP 扫描与目录复验现在共享按相对路径组件排序的 canonical 摘要语义，`topic.md` 与 `topic/...` 等同词干路径不再产生伪哈希差异。
- 对 v1.2.3 已保存的旧摘要提供严格兼容迁移：只有同一固定远端 SHA、且本次下载内容独立复算命中 legacy digest 时才会迁移为 canonical digest。
- 已处理的本地自定义和等待用户处理的冲突会在摘要编码迁移后保持原状态；无关摘要继续 fail closed，不会修改本地 Skill 文件或元数据。
- 源码 ZIP 使用独立且有界的 120 秒完整请求预算，31 MB 等较大 Skill 仓库不再被普通 GitHub API 的 30 秒预算过早中断；普通 API 与 10 秒连接预算保持不变。
- 新增从公开 Tauri command seam 出发的更新、拒绝、已处理自定义与待处理冲突回归测试，并把摘要兼容边界写入文件系统 Rule。

English summary: v1.2.4 fixes false Skill update hash mismatches when a remote tree contains file/directory sibling paths with the same stem. ZIP scans and directory verification now share canonical component ordering. Legacy v1.2.3 digests migrate only for the same pinned remote SHA after an independently recomputed legacy match; unrelated hashes still fail closed without changing local files or metadata. Existing handled customizations and pending conflicts retain their state. Source ZIP downloads use a separate bounded 120-second request budget so larger Skill repositories are not cut off by the 30-second API budget; regular API and 10-second connect budgets remain unchanged. The Apple Silicon package is ad-hoc signed, not Developer ID signed, and not Apple notarized.

## v1.2.3 - 可靠性、安全边界与发布门禁

这个补丁版集中修复任务调度、备份目录访问和迁移失败路径，并把测试、覆盖率、MSRV、端到端测试与 ad-hoc DMG 实物校验收敛为统一发布门禁。

- 手工与定时任务共享 single-flight / generation 协调，旧任务或慢任务晚返回时不会再覆盖较新的结果；仅前台调度的产品边界保持不变。
- 打开备份目录只接受稳定的 `repositoryId`，实际路径由后端重新解析并 canonicalize，前端不再能提交任意文件系统路径。
- 移除没有实际作用的 `concurrency`、`retryCount` 和 `cleanupKeep` 设置；旧 SQLite 键继续保留并忽略，现有数据库无需破坏性迁移。
- 追加式迁移账本、事务和原子文件操作增强了失败回滚；文件系统、Keychain 和 GitHub 失败不会被误报为成功或留下半完成状态。
- `npm run verify` 成为确定性验证入口，CI 与发布流程另行覆盖 coverage、Rust MSRV、E2E 和完整 ad-hoc DMG 验证。
- 锁定依赖升级到 `quinn-proto 0.11.17`，修复对应的 high severity 公告。medium severity 的 `glib 0.18.5` 公告仍在跟踪，但不在 macOS arm64 产品的激活依赖图中，因此本版不宣称安全告警清零。
- local phase 会原子发布一个不可变、权限为 `0700` 的 generation 目录，其中 `manifest.json` 和 `manifest.token` 均为 `0600`；命令只输出文件路径，不再把 token 内容写入日志。这个未签名 token 只是产物字段载体，不是凭据或发布来源证明，整个 generation 目录也不会上传为 Release 资产或写入 Release notes。

English summary: v1.2.3 hardens task coordination, repository-based backup-folder access, additive migrations, and failure rollback while removing three no-op settings without breaking existing SQLite data. It also establishes verify, coverage, MSRV, E2E, and ad-hoc DMG release gates; updates `quinn-proto` to `0.11.17` for its high-severity advisory; and keeps manifest-token contents out of release logs. The separate medium-severity `glib 0.18.5` advisory remains tracked outside the active macOS arm64 dependency graph, so this release does not claim that all advisories are cleared. The Apple Silicon package is ad-hoc signed, not Developer ID signed, and not Apple notarized.

## v1.2.2 - 标签计数与提示词库界面修复

这个补丁版修复提示词保存后的标签使用数量未实时更新的问题。现在从详情编辑器新增或勾选标签并保存后，无需切换 Tab，标签管理面板会立即显示最新数量，并继续在后台以 SQLite 真值校正。

- 已有提示词可以可靠地新增、勾选和取消标签；抽屉内创建的新标签会自动选中，保存后卡片、详情和标签管理同步更新。
- 修复标签管理面板在小窗口或工具栏换行时被压缩的问题，并补齐加载、空态、错误重试和 20 标签上限保护。
- 提示词库工具栏按钮与其他 Tab 使用一致的通用样式，打开抽屉时不再改变按钮字号或几何尺寸。
- 抽屉动效缩短为轻量位移，保留点击外部安全关闭、未保存草稿保护和 reduced-motion 支持。

English summary: v1.2.2 fixes stale prompt-tag usage counts after saving, strengthens existing-prompt tag editing, aligns Prompt Library toolbar buttons with the other tabs, and makes the detail drawer motion lighter. The macOS package is ad-hoc signed, not Developer ID signed, and not notarized.

## v1.2.1 - 提示词分享、排序与标签体验

这个版本让提示词库真正具备跨设备分享闭环：批量 ZIP 保持一篇一个 Markdown，并增加不含正文的摘要清单；另一位 Skill Repo Tracker 用户可以先预检，再按明确冲突策略批量导入。标签只按规范化后的文本匹配，本机已有同名标签会复用，缺失标签会自动创建。

- 默认支持持久化手动排序，并保留“最近更新”视图；拖放有明确占位和落点，也支持键盘及组内首尾移动。
- 标签管理入口更清晰，补齐创建、搜索、重命名、同名合并、删除和防重复提交，并清理筛选、详情与草稿中的旧标签状态。
- 卡片显示更多紧凑标签，工具栏占用更少高度；抽屉支持安全的外部点击收起及 reduced-motion。
- 设置页 v1 JSON / v2 `.srtmigration` 继续兼容，提示词 ZIP 使用独立入口和严格清单校验。

English summary: v1.2.1 adds round-trip prompt ZIP import with text-matched tags, persistent manual ordering, reliable tag state, denser cards and toolbar controls, safe drawer click-away, and accessible drag feedback. The macOS package is ad-hoc signed, not Developer ID signed, and not notarized.

## v1.1.7 - 本地验证包

这个版本聚焦可验证的软件包记录。它延续 v1.1.6 的插件入口识别与失败态收口能力，并把本地 `.app` / `.dmg` 产物验证、版本号和校验和单独对齐。

- 版本号统一更新到 `1.1.7`，覆盖前端显示、Tauri 配置、Cargo 元数据、package metadata 和 Rust GitHub user-agent。
- README 中的当前版本和本地 DMG 产物路径更新到 `v1.1.7`。
- 新增 `docs/release-checksums-v1.1.7.txt`，记录本地验证 DMG 的路径、大小和 SHA-256。
- 本地验证产物仍未 notarize，不作为普通用户公开分发包；公开发布 DMG 仍需要 Developer ID 签名和 Apple notarization。

## v1.1.6 - 插件入口识别与失败态收口

这个版本把插件安装入口从 README/插件清单里的零散命令收拢到独立插件页，同时修正扫描失败时静默保存为“0 Skills / 0 Plugins”的误导状态。它解决的是“先看清来源和风险，再决定是否行动”，不是完整插件市场，也不会自动执行插件安装。

- ZIP、SKILL.md 和插件入口扫描失败时会返回失败状态并记录任务，不再把失败仓库保存成空识别结果。
- 新增插件扫描模块和边界测试，保留 `plugins`、`plugin_skill_links`、`list_plugins`、`get_plugin_detail` 数据/接口，语义明确为“安装入口识别”。
- 插件页从超长 `App.tsx` 拆出，前端 API 补充 `UiPlugin`、`PluginDetail` 等类型，降低新增逻辑的 `any` 扩散。
- 插件表格新增专属列宽、安装命令列、键盘可达行操作、详情页复制安装命令按钮，以及“未发现入口”和“当前筛选无结果”的不同空状态。
- 仓库详情和 Skill 详情中的插件条目现在可以直接跳转到插件详情，方便从来源、Skill 和安装入口之间来回核对。

下载说明：Apple Silicon，macOS 12+。本地验证产物未 notarize，不作为普通用户公开分发包。

## v1.1.5 - 右侧详情空白收起修复

这个版本补齐仓库列表类页面的右侧详情关闭闭环，让仓库页和 GitHub 工作台都能通过点击主区域空白收起详情，同时保留正常行点击和操作按钮行为。

- 仓库页继续支持点击标题/列表/表格下方空白收起右侧详情，筛选、搜索、复选框和备份按钮不会误触关闭。
- GitHub 工作台不再自动选中第一条仓库；点击仓库行打开详情，点击空白或右侧关闭按钮收起详情。
- 统一详情收起点击判断，避免仓库页和 GitHub 页各自维护一份交互规则。

下载说明：Apple Silicon，macOS 12+。本地验证产物未 notarize，不作为普通用户公开分发包。

## v1.1.4 - 手动 GitHub 账号与私仓健壮性

这个版本移除 GitHub 默认账号和旧全局 token 兜底逻辑。GitHub 账号需要在工作台里逐个手动添加，私仓追踪应从对应账号的仓库目录进入，避免旧 token 或默认账号在后台误用。

- 启动时清理旧版 `default` / `github:legacy-default` 账号、对应 GitHub catalog、旧全局 token 状态，并将相关已追踪仓库的账号绑定置空。
- GitHub API token 选择只来自显式账号绑定；手动 URL 添加不再借默认 token 访问私仓。
- GitHub 工作台移除“默认”标记和“设为默认”操作，删除账号后不会自动提升任何账号为默认。
- 添加账号改为顶部按钮 + 弹窗流程，账号列表可横向滚动，适合管理多个 GitHub 账号。
- 仓库筛选补齐“个人公开”和“个人私有”，组织/协作仓库不会混入个人仓库筛选。
- 仓库页支持点击主区域空白收起右侧详情，同时保留行点击、复选框、筛选、搜索和备份按钮的原行为。

下载说明：Apple Silicon，macOS 12+。本地验证产物未 notarize，不作为普通用户公开分发包。

## v1.1.3 - GitHub 私仓与 Star 工作台

这个版本新增独立 GitHub 工作台，用于管理多个 GitHub 账号 token、浏览可访问仓库和 Star 项目，并把私仓按正确账号加入追踪。

- 新增 GitHub 账号档案：SQLite 只保存账号元数据和 keyring 引用，真实 token 仍只进入 macOS Keychain。
- 新增仓库目录：可刷新个人仓库、私仓、组织可访问仓库和 Starred 仓库，并按全部 / 私有 / Starred / 已追踪筛选。
- 支持 Star / Unstar、从 GitHub 加入追踪、取消追踪、验证账号和删除账号。
- 已追踪仓库会记录首选 GitHub 账号，后续检测、备份、README 和 Skill 读取会优先使用对应账号 token。
- 设置页保留 GitHub 安全状态和工作台入口，不再把 token 配置做成孤立流程。

下载说明：Apple Silicon，macOS 12+。本地验证产物未 notarize，不作为普通用户公开分发包。

## v1.1.2 - Skill 同步安全修正版

这个版本延续 v1.1.1 的 Skill 同步安全策略，适用于 Apple Silicon macOS 12+。

- 默认同步目标仍然只有 Claude Code 和 Codex，其他工具需要手动开启。
- 已自定义过同步目标的 Skill 会保留原设置。
- 取消同步目标不会立刻删除主库内容；批量应用或保存单个 Skill 设置时，应用会先备份再调整已发布副本。
- 主库仍然是 `~/SkillRepoTracker/skills`，工具目录只是发布目标。

下载说明：Apple Silicon，macOS 12+。

## v1.1.1 - 默认同步与产品说明更新

这个版本让 Skill 同步更安全、更可预期。

- 默认只发布到 Claude Code 和 Codex，其他工具需要手动开启。
- 已自定义过同步目标的 Skill 会保留原设置。
- 取消某个默认目标不会立刻删除文件；批量应用或保存单个 Skill 设置时，应用会先备份再调整已发布副本。
- 主库仍然是 `~/SkillRepoTracker/skills`，工具目录只是发布目标。

下载说明：Apple Silicon，macOS 12+。

## v1.1.0 - Independent Skill Library

This release makes Skill Repo Tracker independent from cc-switch. The app now owns one Skill library at `~/SkillRepoTracker/skills` and treats tool-specific Skill directories as optional publish targets.

- Replaced the frontend folder picker with a Rust-backed native directory picker.
- Added editable folder inputs so hidden paths can be pasted and validated manually.
- Added optional copy-based sync targets for Claude Code, Codex, Gemini, OpenCode, OpenClaw, and Hermes.
- Added per-Skill sync target overrides with inherited or custom target sets.
- Added sync records so the app only removes published copies it created.
- Added backup-before-replace behavior for sync, unsync, restore, and delete flows.
- Added a manual action to apply sync settings to installed Skills.
