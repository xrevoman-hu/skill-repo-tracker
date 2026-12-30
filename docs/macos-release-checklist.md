# macOS Release Checklist

本清单是人工验收视图，不是第二套发布脚本。唯一可执行合同、local/remote phase 和 manifest
交接命令只维护在 [testing-release Rule](rules/testing-release.md)；这里不得复制命令。

本清单适用于 [v2.1.1](releases/v2.1.1.md)，应用版本为 `2.1.1`。单服务接入的历史候选检查对应 `v1.5.0-rc.3`，
凭据 GUI 的历史验收仍绑定 `v1.4.0-rc.4`。详见[分版本验收记录](credential-vault.md#验收状态)。
目标资产为 `Skill.Repo.Tracker_2.1.1_aarch64.dmg`，下载与发布状态以
[Release 列表](https://github.com/xrevoman-hu/skill-repo-tracker/releases)为准。
以下条目是验收要求，每层结果以对应执行记录为准。

## 数据库升级验收

- 按[升级提示词](releases/v2.0.0.md)核对同机路径、备份与恢复。先在副本演练，验收不读取凭据内容。
- 分别检查旧库首次升级与已升级开发库重开。比对原有各表的旧字段、主键和关联，确认快照可读、实例标识稳定、项目成员仍可解析。检查技能文件、链接及历史发布记录未被擅自改变。
- 验证未来版本和关键结构不完整的库在写入前被拒绝。保留新写入，回退时使用匹配的旧应用和旧库。

## 1. 授权与来源

- 只有用户明确要求发布时才进入正式发布；普通 push 不发布。
- 发布必须来自最终干净 `main`，治理迁移已完成阶段 B。核对官方 main 和累计基线，
  本机验收通过后创建 annotated tag。
- 按 [ADR 0022](adr/0022-local-release-verification.md) 在开发机执行两个阶段。
  不触发 GitHub Release gate 或 Environment 审批，不等当前提交的 CI，不为发布重跑云端任务。
  CI 与审计另记。上传结果不明时先查询，禁止盲目重试。

## 2. 本地实物验收

- 核对仓库备份按块写入源码 ZIP。持续收到数据的下载超过 120 秒仍可完成，连续 120 秒没有新数据时应超时。核对成功项的 ZIP、manifest 和备份记录，确认未完成的下载不会被记为成功。
- 仓库检测只查远端版本。确认默认跟踪遇旧分支失效才自动切换，仍可用的分支和显式 Ref 保持不变，旧快照、账号、备份开关及项目引用按 [ADR 0021](adr/0021-remote-checks.md) 处理。

- 使用 Rule 中唯一接口，不拆分、不替换步骤。
- 版本说明须先通过与远端相同的中英文分发披露检查，缺失时不得开始远端访问或构建。
- 证明测试、coverage、MSRV、E2E、性能门以及版本/仓库/架构治理全部通过。
- 完整签名 App 后重新封装并签名 DMG；旧 DMG 不得复用。
- 证明只读挂载内 App 的签名、版本、arm64、bytes 与 SHA-256。
- manifest generation 目录只用于操作者交接，不是凭据或 Release 资产，不进入日志。

### 凭据功能专项

- 使用隔离的合成记录和文件验收创建、锁定、重开后手动解锁，以及新增、筛选、编辑、删除。
- 验证小眼睛、复制、导出和文件检查的主密码门槛；覆盖失焦、关闭详情、切记录、锁库及迟到响应。
  原生隐藏、切换应用、最小化分别核对已显示秘密消失与重新验证，不以 DOM blur 单测代替。
- 原生文件框失焦后重新验证；取消不导出，陈旧票据不能越过记录版本或锁库边界。
- 核对钥匙串首次/跨签名授权、共享开关、访问码重置、撤权后拒读及受管文件清理失败提示。
- 各 Agent 分别记录实际版本、握手和工具清单。两个范围各配置一个 `skill_repo_tracker` 服务，
  `vault` 仅有 4 个凭据工具，`all` 有 68 个工具，其中 64 个用于工作区。核对锁库和关闭工作区时另一项授权仍独立生效。
- Codex CLI 和桌面客户端分别记录。读取版本与虚构词检索、指定字段读取、租约文件消费和释放分别验收。
  不得用配置生成、工具发现、SDK smoke 或历史 E0 结果替代当前客户端的实际调用。
- 核对上传/租约/导出的原字节与权限；PEM 解析/配对不替代真实 SSH 消费或证书部署验收。
- 覆盖备份、错误密码/损坏备份、取消、同库/不同库恢复和主密码修改；确认设备访问码不进备份。
- 浏览器演示仅证明界面行为；不得输入真实凭据或将其标成原生功能验收。
- Windows 保持 **BLOCKED**，单独列明恢复、权限和文件消费缺口。公开产物不附本机资料、
  客户端配置、凭据备份、真实账号、日志或未脱敏截图。

## 3. 本机下载远端实物验收

- 证明 `HEAD == origin/main == annotated tag commit == manifest.commit`。
- Release 必须 final，标题与 tracked `docs/releases/vX.Y.Z.md` 正文精确一致。
- 公开资产名、GitHub digest/size、下载后 bytes/SHA-256 与 manifest 一致。
- 下载后的 DMG 再做签名、`hdiutil verify`、只读挂载、版本与 arm64 检查。
- 只有 remote phase 通过，才可声称用户实际收到的线上文件已验证。

## 4. 分发边界与停止条件

当前只支持 Apple Silicon ad-hoc 测试包：不是 Developer ID signed，也未 notarized。Release notes
必须中英文说明首次打开需 Control-click Open 或 Privacy & Security -> Open Anyway。任一门禁、
签名、挂载、版本、架构、digest、远端 ref 或正文不一致都必须停止。若未来引入 Developer ID、
notarization 或新系统权限，须另立 ADR，不能把 ad-hoc lane 改名冒充。
