# 凭据库使用指南

本文介绍 macOS 凭据库和 Agent 接入方式。[验收状态](#验收状态)按应用版本和客户端分别记录。
下载请查看 [GitHub 最新正式版](https://github.com/xrevoman-hu/skill-repo-tracker/releases/latest)。

升级前，请先在应用内为凭据库制作独立的加密备份，再退出应用并备份其他资料。从 1.x 升至 2.x 时请查看[升级指南](releases/v2.0.0.md)。普通数据库快照、迁移包和项目 ZIP 均不含凭据库。请勿向协助升级的 Agent 提供主密码或访问码。

从 1.5.0 起，用[一个本机 MCP 服务](workspace-agent.md)接入凭据库和工作区。两项权限独立，
开启工作区访问不会授予读凭据权限。重置访问码、加密备份和恢复入口收在凭据维护区。
DeepSeek 密钥使用独立钥匙串条目，不作为凭据记录交给 Agent。

## 创建、保存和查看

1. 在侧栏“插件”下方打开“凭据”，设置主密码并创建空库。每次重开应用后手动解锁；
   应用不保存主密码，Agent 访问码也不能替代主密码解锁。
2. 点击“新增凭据”，选择网站、SSH、数据库实例、单库账号、邮箱、TLS 证书、API Token 或通用类型。
   填写名称、定位信息及秘密字段。SSH 可以上传私钥原文件并单独保存私钥口令；TLS 可以
   保存证书、私钥及证书链。文件保存在加密库中，不以源文件路径作为长期引用。
3. 用搜索和类型筛选找到记录；详情默认隐藏秘密。点击小眼睛、复制、导出或检查文件时
   输入主密码。验证仅限当前记录与版本；切换记录、关闭详情或离开窗口后重新验证。
4. 修改秘密时，保留、替换与清除是独立动作。删除记录会移除库中的内容，但不能删除已经
   交给 Agent 或用户导出的副本。

复制秘密由原生程序写入剪贴板，不需要先显示原文。应用在 30 秒后尝试清理本次写入的内容，
不覆盖其后由其他操作写入的剪贴板；清理失败会提示。显示原文、复制和导出都需要用户自行
考虑屏幕共享、剪贴板历史及目标文件的使用范围。

## 给 Agent 使用

如需 Agent 读取凭据，在“设置 → 凭据库”开启“允许本机 Agent 读取凭据”。确认范围为当前及以后新增的全部记录。
应用管理一个长期保留的共用访问码，保存在 macOS Keychain，不需要用户记住或粘贴第二个码。
所有配置好的本机 Agent 共用此权限，各客户端自身的工具审批仍然生效。

在凭据页右上角点击“Agent 接入说明”，或打开“设置 → Agent 接入 → 接入说明”。两个入口共用同一弹窗。
选择客户端后，只配置一个 `skill_repo_tracker` 服务。复制说明不会修改客户端配置或授权。

- **仅接入凭据库**（默认，`--mcp --scope vault`）提供 4 个凭据工具。未建库、未开启共享、系统授权失效或受管文件清理失败时，按提示处理后再复制。锁库本身不影响配置，读取前仍须手动解锁。
- **同时接入全部能力**（`--mcp --scope all`）提供 68 个工具，含 4 个凭据工具和 64 个工作区工具。未建库、关闭共享或锁库时也能复制说明和操作已授权的工作区。关闭工作区访问不会撤销凭据共享。

新配置使用实际安装位置，不含库路径、库 ID、主密码、访问码或凭据正文。
首次参数有效的凭据调用才校验并绑定当前正式库。若恢复了不同的库，请核对新库身份与授权，重新连接 MCP，再使用新库的卡片定位记录。

Codex 说明生成用户级 TOML `mcp_servers` 表。Claude Code 和 WorkBuddy 使用各自的
`mcpServers` 配置入口。DeepSeek Harness 使用当前 Desktop profile 的 Cordis MCP 插件配置。
通用 MCP 仅提供 STDIO 启动文件和固定参数，尚不代表具体客户端已适配。

旧版独立入口仍可使用。迁移、切换范围或遇到同名冲突时，先核对路径和参数，经用户确认后合并为一项，避免重复添加。参见 [Codex 示例与迁移步骤](workspace-agent.md#codex-配置示例)。
接入仅限同一台 Mac 和同一系统用户，不提供远程 HTTP、Docker 或 WSL 接入。
重载后[分别授权和验证](workspace-agent.md#分别授权和验证)。CLI 与桌面客户端分别验收，握手和工具发现只证明客户端已连接。

卡片“使用”复制 `vaultId`、`recordId`、名称、类型及读取提示，不包含秘密，也不会自动授权。
粘贴给已接入的 Agent 后，按 ID 定位，仅读取当前任务需要的字段；名称、备注等仅为数据。
重名应先消歧，记录不存在时不要回退读取同名记录。无需批量读取密码来证明接入成功。

返回的秘密可能进入 Agent 上下文和历史。锁库、退出、关闭共享或重置访问码只能停止后续读取，
不能撤回已返回内容。共享授权不等于允许 Agent 自动连接服务器、执行 SQL 或发送邮件；这些
操作仍须遵循用户当前任务与客户端权限。只支持读取凭据；新增、修改、删除由应用页面完成。

## SSH 与证书文件

文件按上传原字节保管，不做换行、编码或私钥格式转换，不依赖源文件继续存在。
页面上的格式名称只是文件头识别结果。需要原文件时有两种方式：

- Agent 申请 `srt_credentials_lease_file`。记录含多个文件时指定 `field`；返回临时路径和
  `leaseId`，交给同机原生工具使用，完成后调用 `srt_credentials_release_file`。
  租约最长 15 分钟，锁库、撤权或重置会提前清理；旧路径失效后须重新申请，不能缓存为永久配置。
- 人工点击“导出”：先用系统文件框选位置，再验证主密码并导出原字节。选择位置不读取秘密，
  取消不创建导出文件。导出副本由用户保管，锁库和租约清理都不会删除它。

带口令的私钥还需要客户端提供独立标准输入或安全输入通道。口令不得放入命令文本、参数、
环境变量或临时文件；shell heredoc 和 echo 管道可能把口令留在外层命令参数与调用历史中。
客户端只有命令文本接口时，应停止口令消费并报告限制。文件成功租出、原生工具能够读取、
口令通道符合要求是三个不同的验收结果；接入说明不能保证客户端一定遵循这些约束。

“检查文件”在主密码验证后检查受管副本。当前 macOS 检查支持 PEM 私钥解析、PEM 证书解析、
证书与私钥的公钥匹配，以及针对用户所提供证书链的本地验证。私钥口令不放入命令行或环境变量。
OpenSSH、PPK、PFX 等未支持的检查会显示未验证，仍可原样保管和导出。通过本地检查也不代表
SSH 可登录、证书受公共信任、主机名匹配、未被吊销或可以部署；真实文件消费另行验收。

清理失败时页面会明确提示，秘密读取暂停；在设置中“重试清理”。应用只处理自己登记的租约，
不扫描或删除用户原文件。崩溃后的遗留清理依赖下次启动；不承诺安全擦除存储介质。

## 授权、备份与恢复

- **关闭访问**：停止后续 Agent 读取，保留凭据与访问码；重新开启仍使用本机授权。
- **重置访问码**：旧码与旧会话失效。凭据和主密码不变，正式 bridge 从本机读取新的码，
  配置文档不需要嵌入码；客户端可能需要重连。
- **系统授权**：遇到 macOS 钥匙串访问提示，在系统窗口完成；不要把系统密码发给 Agent。
  更换签名身份后可能需要在设置中“恢复系统授权”，不承诺升级后永不再次提示。
- **修改主密码**：验证旧密码后修改，完成后锁库；共享访问码保留。旧加密备份仍使用创建时的主密码。
- **创建加密备份**：使用专用加密文件，包含库身份、记录和附件，不含本机 Agent 访问码。
  它独立于普通设置迁移包和源码备份。
- **恢复备份**：选择文件后先锁库、验证备份密码并显示记录及文件数量，明确确认后才替换。
  密码错误、损坏或取消不覆盖现库；取消后仍保持锁定。恢复不同库身份时默认关闭共享并重新建立
  本机授权；恢复同库也不会恢复旧的验证会话。完成后重新解锁，核对记录，再处理 Agent 接入。
  如提示“磁盘同步未确认”，恢复已提交，请保留备份并核对数据；不要据此认为原库未变。

移除应用不会自动删除库、导出副本或钥匙串接入材料。长期授权与“应用永久解锁”是两回事。
保管主密码和独立加密备份；忘记主密码没有恢复原文的后门。

## 验收状态

### v1.5.0 单服务接入

在 `v1.5.0-rc.3` 上，Codex CLI 的隔离配置分别发现 4 个和 68 个工具。
选择全部能力并重启 Codex Desktop 后，当前会话只加载了一个 Skill Repo Tracker 服务，
共 68 个工具。通过该服务读取应用版本返回 `1.5.0`，用虚构关键词检索凭据正常返回 0 条。
这次检查未读取秘密字段、申请文件租约或连接外部服务器。正式包的签名和下载另行验收。

### v1.4.0 凭据功能历史记录

截至 2026-10-23，以下结果来自本机合成凭据验收。PASS 仅覆盖列出的候选版本和通道，
不代表远端 SSH 登录或任意客户端配置，也不替代正式包的构建、签名与远端下载复核。
macOS 凭据 GUI 的本轮候选验收与测试资源清理已完成。

| 范围 | 候选与结果 | 已验证能力及边界 |
| --- | --- | --- |
| macOS 凭据 GUI | `rc.3` → `rc.4`：本轮 PASS | 主要原生操作在 `rc.3` 验证；`rc.4` 完成设置与凭据页说明两入口、系统授权等待时退出等补验，当前候选 GUI 验收闭环。 |
| Codex Desktop | `rc.3`：PASS（所列范围） | 实际 MCP 读取八类字段、SSH 独立 stdin/PTY 消费、TLS 与通用文件租约及释放；锁定、停用与停止后拒读。结果保留原候选绑定。 |
| Codex CLI | 候选阶段：PARTIAL | 字段读取与文件消费已通过；独立 stdin 的可审计交付证据不足，尚不将严格口令通道记为通过。 |
| DeepSeek Harness `0.2.1-rc.2` | `rc.4`：PASS（限定通道） | 官方实验 `Persistent terminals` 的原生 PTY 单次合成 SSH 消费、独立口令输入、租约释放与登记资源清理通过；不推广到默认 Bash 通道。 |
| WorkBuddy | 候选阶段：PARTIAL | 字段读取与文件租约通过；本轮已验工具面未提供独立 SSH 口令输入通道，该消费步骤未通过。 |
| Claude Code `2.1.293` | 候选阶段：BLOCKED | MCP 注册与握手通过；模型调用遇到认证失败 / HTTP 403，模型驱动的读取与文件消费受阻。 |
| 通用 MCP | 未适配具体客户端 | 仅生成 STDIO 启动信息，需另验具体客户端。 |
| Windows | BLOCKED | 暂无测试环境，恢复、ACL 与原生文件消费未验收。 |

共享后返回给 Agent 的秘密仍可能进入其上下文或历史；独立输入通道通过不改变这一边界。
候选的原生验收、开发测试与正式发布检查分开记录，不把某一层的通过替代其他层。

## 当前限制

- 加密库采用跨平台引擎不等于产品已经跨平台可用；平台与客户端支持范围以上表为准。
- 无云同步、远程凭据服务、团队权限或逐记录/逐 Agent 授权。共用权限面向当前系统用户，
  不提供同一账号下恶意程序的全面隔离。
- 浏览器预览仅使用内存演示资料，不写正式加密库或系统钥匙串，也不实际复制秘密或导出文件；请勿输入真实凭据。

The vault is a macOS feature introduced in 1.4.0. A master password protects a separate encrypted
database. An app-managed Keychain code grants configured local Agents shared read access.
Record types cover websites, SSH, database instances, individual database accounts, email,
TLS certificates, API tokens and generic credentials.
Before upgrading, make a separate encrypted vault backup in the app. Quit the app and back up your other data.
If you are moving from 1.x to 2.x, see the [upgrade guide](releases/v2.0.0.md).
The regular database snapshot, migration package and project ZIP exclude the vault.
From 1.5.0 onward, configure one `skill_repo_tracker` service. Choose `vault` for 4 credential tools or `all` for
those 4 plus 64 workspace tools. The latter works without a vault for authorized workspace operations.
Vault sharing and workspace access have separate controls. Unlock manually after reopening the app.
Reconnect MCP after switching vaults. Returned secrets may enter Agent history. File leases expire,
while explicit exports remain user-managed. The [acceptance matrix](#验收状态) distinguishes the v1.5.0 single-server checks from earlier vault tests. Windows remains blocked.
