# 个性化派单 Skill · Agent Teams Dispatch Guide

**为一项任务比较可用的 AI 模型和推理档位。** 先检查权限、必需能力和预算，再按本单的权重算分。默认离线运行，不调用任何模型。既可以当本地计算器，也可以在有权限的 DeepSeek Harness（DSH）会话里生成普通子代理或 Agent Teams 派单预览。

| 功能 | 做法 |
|---|---|
| 编程、中文文本与混合任务 | 编程按模型＋实测档位比较；文本只比较模型，实际档位另定。混合任务只比较与验收有关的分项。 |
| 个人规则 | 按模型和档位设置常用／需确认／禁用，以及速度、成本偏好和可选硬预算。榜单不授予调用权限。 |
| 可解释的结果 | 列出分项贡献、缺项和近似并列；只有在口径一致且候选被支配时才收起，可按任务恢复。 |
| 本地快照 | 从你指定的 ModelDial 同源入口导入，失败时保留上一份快照；没有内置站点和跨站回退。仓库和 ZIP 只带合成样例。 |

## 先跑离线示例

需要 Node.js 24 或更新版本，无需 `npm install`、DSH 或模型账号。从源码仓库进入 `skills/agent-teams-dispatch-guide`；从 Release ZIP 解压后进入 `agent-teams-dispatch-guide`。运行：

```sh
node setup/install.mjs check
node setup/cli.mjs score-preview setup/example.json data/catalog.fixture.json
```

样例会建议虚构路线 `example/routine`、`medium`，质量分 **68.88**，派单预检返回 `advice-only`（仅建议）。这是用合成数据复验流程，不是实测模型成绩。使用真实能力数据时，请先按[数据导入说明](skills/agent-teams-dispatch-guide/data/coverage.md)生成你自己的本地快照。

## 安装与使用

- **交给 AI 安装：** 从本仓库的 GitHub Releases 下载独立 Skill ZIP，让 AI 按包内[部署入口](skills/agent-teams-dispatch-guide/setup/INSTALL-AI.md)核对宿主并安装。它不会覆盖已有 Skill、打开权限或安装宿主补丁。
- **为自己配置：** 按[首次配置说明](skills/agent-teams-dispatch-guide/setup/README.md)确认获准路线、档位和偏好。真实快照和个人配置应放在仓库外。
- **接入 DSH：** 先检查[原生工具和当前会话权限](docs/personalization-dsh.md)。团队计划仍需用户批准；宿主允许、任务有依据时，可以在计划中直接明确指定 `max`。可选的任务级 `auto` 走宿主已有策略，本 Skill 不改变它的上限。
- **继续开发：** [计算与权重](skills/agent-teams-dispatch-guide/references/calculator.md) · [变更记录](CHANGELOG.md) · [复验和打包](docs/maintainers.md)。

## 验证边界

这是预发行版本。已在 Windows 上验证双榜实源导入、离线评分和隔离安装；原生 DSH 的安装发现已在隔离环境核对。当前版本未在正式 DSH 环境实测真实模型调用或批准后派发。DS 工单审计、历史宿主补丁和写作评测工具均不随本项目分发。

代码与文档使用 [MIT](LICENSE)。上游 Agent Teams 署名、数据来源与适用范围见 [NOTICE](NOTICE.md)。
