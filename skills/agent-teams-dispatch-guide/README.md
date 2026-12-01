# 个性化派单 Skill · 公开预发行版

先按项目验收条件选模型，再在合格候选里比较速度和成本。支持编程、中文文本及混合任务；只按本单收起被支配候选，随时可恢复。**独立使用只需 Node.js，不需要 DSH、团队补丁、账号或 npm 安装。**

**由 AI 部署时，先读[包内安装流程](setup/INSTALL-AI.md)。** 按该入口完成自检、落盘和宿主发现核对，只向用户汇报结果。

## 解压即测

进入包含 [SKILL.md](SKILL.md) 的目录。以下命令仅读虚构夹具，不联网、不调用模型，也不创建团队：

```powershell
node data/catalog.mjs validate data/catalog.fixture.json
node setup/cli.mjs score-preview setup/example.json data/catalog.fixture.json
node validation/verify.mjs
node --test "validation/*.test.mjs"
```

第二条应给出文本模型级的离线选型，且派发状态为 `advice-only`。三个任务种类的输入以及旧六维入口见[计算器说明](references/calculator.md)。若要用你自己的数据，按[覆盖与同步说明](data/coverage.md)填经授权站点的根地址，输出到独立目录；不内置站点、无公网回退。真实榜单不随包附带。

## 兼容性与边界

| 环境／状态 | 可用能力 | 证据边界 |
|---|---|---|
| 不使用 DSH，或 DSH 未授予工具权限 | 离线计分、同任务剪枝/恢复、个人配置与精简手册、预检建议 | Windows + Node.js 26 实测；建议 Node.js 24 或更新版，其他系统、版本未实测。 |
| DSH 原生普通委派，现有 `spawn` 工具已允许选择模型和档位 | 预览 `provider/model/reasoning_effort`，由管家按当前宿主授权传给原工具；只有费用例外才需额外询问 | Windows DSH `0.2.1-rc.5` 的原生文档、源码及字段级离线证据。实际账户、重启后的设置、真实派发未实测。缺字段则仅建议。 |
| DSH 已有标准 Agent Teams、支持 `approval:"required"` | 固定路线/档的待批计划，每单一句理由；费用例外合入同一次人工审批 | Agent Teams `0.1.30` 兼容夹具，实际审批、成员执行未实测。Skill 不批准、不启动、不重派。 |
| 已获授权且已有兼容任务选档能力 | 可额外预览 `reasoning_effort:"auto"` 和本单 `effort_assessment`，Auto 至多 `high` | 验证的是输入字段与边界，不保证当前插件会选出同档；核对原生卡片。手动锁档和已经开工的任务不更改。无此能力用固定档建议。 |

已在独立验收中核对本机 ModelDial 两份实源，编程 118 配置／55 模型，中文文本 39 模型；只验证本次已观察的发布结构，不承诺任意站点或将来版本兼容。参考 API 费用和前端流式速度不代表你的宿主实际费用、额度或首次合格耗时。

## 首次配置与回退

1. 只使用离线计算时，不打开宿主开关。按[配置步骤](setup/README.md)为已确认的路线和档位选日常/旗舰与常用/需确认/禁用，设置速度/成本偏好。`init` 将个人配置和手册写入新的独立目录；真实快照、手册和个人文件不要放在 Skill 安装目录或发布包中。
2. 需要宿主接入时，使用其原生 Skill 安装机制加载本目录；在独立 profile 验证需要的通道。普通代理检查 `@deepseek-ai/dsh-tool-subagent/model-selection-settings` 的 `enabled/allowedModels`、现有实例的 `modelSelectionSettings:true`、新顶层会话和实际 schema。团队只用普通待批计划和已有人工审批入口，无需启用 DS 终审。本包不附带或安装补丁、不替你开权限或登录。
3. 回退时，先停用本 Skill 或从其加载目录移出；保留个性化目录，便于下次恢复。不满意新快照可恢复同目录的 `catalog.prev.json`；榜单失败不覆盖当前快照或偏好。如曾单独改宿主测试开关，按原生方式恢复测试 profile，并用新会话核对。不要回改已开始的任务。

## 为什么这样设计

| 设计 | 用户收益 |
|---|---|
| 先冻结验收和硬门，未知保留未知 | 不会因为快、便宜或其他轴高分就派给明显不合格的候选。 |
| 编程按实测档比，中文文本按模型评分 | 不把文风误认作升档收益；混合交付能看到各榜对结果的贡献。 |
| 只按本单可比质量、成本、速度收起候选，并记录原因 | 下次可以恢复，不因为一个总榜名次永久删掉擅长别类任务的模型。 |
| 只加载短手册，个人设置与数据同步分开 | 降低上下文噪声，榜单更新不重置习惯。 |
| 宿主开关/权限预检、一次人工审批、精确档位 | 装好即可知道哪些路径只建议；不会静默升级费用、越过权限或改掉锁档。 |

本项目不代表上游认可。原生团队工作流依托 [NanmiCoder/dsh-agent-teams](https://github.com/NanmiCoder/dsh-agent-teams)，上游版权 `Copyright (c) 2026 程序员阿江(Relakkes)`；[项目 MIT 许可证](LICENSE)随 Skill 安装；ZIP 也保留原样上游 MIT 许可。外部评测数据受各自权利人条件约束，参见[证据来源](references/evidence.md)。本预发行版不包含写作评测工具包，不运行试写，不内置真实模型分数。
