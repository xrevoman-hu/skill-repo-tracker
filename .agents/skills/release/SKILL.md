---
name: release
description: 执行或审查 Skill Repo Tracker 的 macOS 发布、发布前验收、DMG 签名和 main/tag/manifest/公开资产证据链。Use for release readiness, local/remote release verification, artifact provenance and recovery from uncertain uploads. 仅在用户明确授权后正式发布。开发机完成发布前检查和发布后下载复验。
---

# macOS 发布证据链

本包的仓库适配、owner、review cadence、output contract、rollback boundary 与评测限制
见 [治理说明](references/governance.md)；`agents/`、`evals/`、`reports/` 分别保存接口、案例和证据。

用简体中文沟通。把准备、local 验收、公开发布和 remote 实物验收分别记录；任何一层
通过都不能代替后续层。两个 phase 都在开发机执行。保留 GitHub 工作流和权限设置，
不触发或等待 GitHub Release gate，不申请、代批或等待 Environment 审批。

## 先核对当前合同

读取 `CONTRIBUTING.md`、`SECURITY.md`、`docs/engineering/architecture.md`、
`docs/rules/testing-release.md`、`docs/macos-release-checklist.md`、目标版本的
`docs/releases/vX.Y.Z.md` 与已有发布回执。需要实现变化时先运行
治理上下文选择器，加载 owning Rule/ADR/Invariant。版本号、toolchain、验收项目、
产物名与操作顺序以当前 tracked 文件和实时远端为准，不能从历史成功日志继承。

核对发布授权、目标版本、分支/HEAD、dirty 状态、远端 main、目标 tag/Release 是否已存在。
保留未提交工作；所有编辑用 apply_patch，不 reset/stash；main 只在授权及本地验证后快进推送，不 force-push，
不修改历史 tag/Release/fixture。仅要求预检或审查时不创建 tag、Release 或上传。

## 准备与 local phase

版本、README、Release notes、发布文档在本地分支保持一致。完成本地验证与治理审查，
获授权后仅快进推送 main。GitHub CI 和 Security audit 的结果单独记录，不等待或重跑。
已知失败须保留证据并排查，不能用本机通过掩盖真实缺陷。

在 Apple Silicon 开发机的最终干净 main 上，按 Rule 的唯一 `npm run release:verify` 接口执行
local phase。确认治理迁移已完成阶段 B，HEAD 与官方远端 main 一致，目标 tag 尚未发布。
按仓库规则核对累计验证基线，三个 BASE_REF 共用同一祖先，不能以 HEAD 截断累计变更。
完整运行 verify、覆盖率、E2E、MSRV、性能检查和构建。不能挑子步骤替代或沿用旧候选。

确认 App 完整签名后单独 staging 重封装并签名 DMG，hdiutil verify 与只读挂载内容、版本、
arm64、bytes/SHA-256 均通过。adhoc 分发不等于 Developer ID 或 notarization；保留中英文
首次打开披露。生成清单前复核工作树、官方 main 和目标 tag，保留此次不可变 manifest
generation 和验收日志。来源漂移、实物校验失败或证据缺失时停止并报告具体阻断。

## tag、公开资产与 remote phase

明确发布授权下，用核验过的 commit 创建并推送新 annotated tag，按 tracked notes 创建
final Release。已有同版本 tag 或 Release 时先核对现状与回执，只续接尚未完成的步骤。
仅上传目标正式 DMG，不能上传 App、日志、源码、manifest generation、manifest.token 或真实
用户数据。token 是 unsigned artifact-field carrier，不是 local gate 执行证明；不打印内容。

上传结果不明时先只读查询 tag、Release、资产名/size/digest 和下载内容，判断是否已完成、
缺失或冲突；不盲目重传、覆盖或删除重建。冲突留证并报告，不自行重写历史。

在开发机按 Rule 从本次 generation 读取交接文件，执行 remote phase，重新从 GitHub 下载
唯一公开 DMG。使用验证器的隔离非强制 tag ref
核对 annotated type/peel；不能相信 checkout 意外创建的本地 lightweight tag。确认 final
Release 标题、正文与 tracked notes 一致，公开 DMG 下载后的签名、挂载、版本、架构、bytes
与 SHA-256 均与 manifest 一致。

## 完成报告

面向用户先用不超过 200 字说明发布状态、阻断和下一步，已有授权不重复询问。附版本、
累计基线、本机两阶段结果、Release 链接与唯一公开 DMG 的名称、bytes、SHA-256。
证明本地 main = 官方远端 main = tag peeled commit = manifest.commit，并核对 GitHub
资产元数据和下载文件。发布后复验失败时写明“已发布，下载复验未通过”，不重复上传。
GitHub CI 和安全审计按实际状态另列，未知项标为 UNKNOWN。云端发布门标为未执行，
不能将本机结果、Release 页面或 unsigned token 当作云端执行证据。
