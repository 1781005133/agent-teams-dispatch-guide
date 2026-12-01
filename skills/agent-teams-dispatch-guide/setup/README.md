# 首次配置与派单预检

此目录只处理个人选择、宿主证据和字段预览。命令不登录、不读取 DSH profile 或凭据、不连接宿主、不调用模型。`init` 在你指定的**新**本地目录生成两份文件，其余命令只读输入并输出结果。个人目录不要放进发布包；更新榜单与其无关。

## 初始化

1. 对选用的通道按下表核对宿主，记录精确 `provider`、`model`、允许的档位及当下授权。无法确认时保留未知，不试跑委派。
2. 取 [虚构填写示例](example.json) 的结构，向用户集中确认日常或旗舰 (`group: routine/flagship`)、“常用 / 需确认 / 禁用” (`policy: routine/confirm/disabled`) 及每条的具体档位；`preference` 为 `economy`、`balanced` 或 `speed`。同一路线不同档可以用不同策略，不得重复同一个模型＋档位。未选路线不会自动加入。可选 `budget:{max,group,basis,unit}` 是硬预算，必须使用宿主的同口径任务成本；可选 `sourceVersion` 仅记录设置时参考的数据版本。
3. 从 Skill 目录执行 `node setup/cli.mjs init <input.json> <new-dir>`，只生成 `profile.json` 和 `manual.md`（不覆盖已有目录）。用户可直接编辑个人配置；`node setup/cli.mjs manual <profile.json>` 把短手册输出到标准输出。不要重新跑初始化来更新榜单。配置字段删去非必要元数据，但输入文件本身也不要包含凭据。

## 宿主证据：每次在当前会话复查

`node setup/cli.mjs check <input.json>` 只检查指定 `channel` (`ordinary` / `team`)，顶层 `auto:true` 额外核对团队 Auto。传入最小的 `host` JSON，不要复制整份宿主设置。布尔项明确证实才填 `true`；`false` 为未满足，省略为未知。`host.platform:"dsh"`、`host.currentSession:true` 必须是当前 DSH 会话的证据，不能由安装版本推定。`fields-ready` 仅表示字段预检通过，不是已经派发。

| 路径与输入 | 如何核证 | 未满足时 |
|---|---|---|
| `host.routes:[{provider,model,ordinaryEfforts?,teamEfforts?,autoEfforts?}]` | 每通道分别填**当前获准且精确解析**的档。普通只用当前 `list_subagent_models`；团队从宿主路由能力与插件允许路径交叉核对，不能沿用普通白名单。空数组为确定无该通道档；缺数组为未知。适配器不接受 `auto/default` 冒充具体档位。 | 仍可保留个人偏好，移除本次不可用候选，不猜路线或档位。 |
| `host.ordinary`：`backend:"spawn"`；`modelSelectionSettings`、`sessionPolicyEnabled`、`listSubagentModels`、`delegationDepthAvailable`、`toolsPermitted`、`locksChecked`；`toolFields` 数组 | 核对原生设置、当前会话捕获的授权、子代理深度及范围；记录 **当前** `subagent` 工具暴露的 `provider/model/reasoning_effort` 三个字段。`list_subagent_models` 只做目录发现，不通过启动子代理来试错。 | 工具缺字段、仅有外部 Codex/ACP 通道、未经授权或陈旧会话，一律只给建议。普通此候选范围不含 `max`。 |
| `host.team`：`nativeStandardPlan`、`humanApproval`、`toolsPermitted`、`locksChecked`；`createFields`、`approvalValues`、`memberFields`、`taskFields` 数组 | 核对原生 `agent_teams_create` 实际支持 `name/plan/approval`，枚举含 `required`，`plan.members[]` 有 `name/provider/model/reasoning_effort`，`plan.tasks[]` 有 `id/subject/assignee/description`；宿主有人工审阅入口。不要切成 `automatic`，不走 DS 终审路径。 | 仅输出建议和一句理由，不创建运行态团队。 |
| 团队 Auto 另外核 `taskEffortEnabled`、`autoModeSupported`、`assessmentFields` 与该路线 `autoEfforts` | 只有已启用且文档/活动 schema 确证的插件才支持；同时检查任务 schema 的 `effort_assessment` 与其 `level/reason/verification/rework` 字段。 | 给可用固定档建议；不拼未知字段或把 `max` 作为 Auto。 |
| `host.ordinary.pinned`、`host.team.pinned`，可选 `{route,effort}` | 读宿主已固定项；`locksChecked` 表示已检查有无。普通宿主锁定时，只有另经核对 `host.ordinary.effective:{route,effort}` 等于选中组合才给 `ready-inherit-lock`，该调用不携带覆盖字段。 | 锁项无法证实或不满足任务时给建议，不自动解除锁。 |

## 从离线数据到派单预览

`score-preview` 输入结构是 `host/profile/channel/task/mappings`，团队另有 `plan`。`task.id` 是本次操作的唯一键（不能重用旧任务的费用许可），`started:false` 必须确认；其他状态只建议。惯用任务字段是 `kind`, `weights`, `gates`, `writingTemplate`, `fixed:{route?,effort?}`, `restore:["provider/model:effort"]`。纯文本提前按难度从宿主已允许档选 `writingEffort` 或 `writingEffortByRoute:{"provider/model":"medium"}`，不能因为文本榜分而加档。宿主和操作员固定项优先。`mappings` 按精确 `provider/model:effort` 键填写：

```json
{"provider/model:high":{"taskEligible":true,"mapping":{"coding":{"modelId":"catalog-coding-id","effort":"high"},"writing":{"modelId":"catalog-writing-id"}}}}
```

`taskEligible` 表示项目硬条件（工具、通道、合规、必需功能）已核证，不是打分结论。未知省略，明确不合格填 `false`。编程映射的 `effort` 是快照相应实测档，文本映射只填模型；不知道相等关系就省略，禁止猜测。可附 `metrics:{cost:{value,group,basis,unit},speed:{value,group,basis,unit,direction?}}`，只填可比宿主证据，不把公共 API 价换算成订阅成本。快照是假数据或来源不明时仅建议。

```sh
node setup/cli.mjs score-preview input.json snapshot.json
# 如需分别核对，先输出计分请求，然后把同一本单的计算器结果作为 ranking 再预检。
node setup/cli.mjs rank-input input.json
node setup/cli.mjs preview input-with-ranking.json
```

- **普通 `ready`**：管家把返回的 `fields` 并入原始 `subagent` 请求，不把选型理由拼进子任务。`ready-inherit-lock` 使用空覆盖字段。`expense-confirmation` 时展示本单候选、预期增益与可验证成本或明确未知；只记录用户本单明确批准的 `{taskId,key,granted:true}` 到顶层 `consent`，再计分并复查。拒绝或预算超限不调用该路线，其他候选仍须过同一硬门。
- **团队 `stage-only`**：`plan` 需 `{phase:"new"|"staged",member,subject,reason,description?}`。仅对新建计划把 `memberFields`/`taskFields` 合入 `agent_teams_create` 的 `plan.members/tasks`，保留任务依赖，带 `createFields.approval:"required"`。已在 `staged` 的计划只输出字段供宿主原生已授权的预审编辑使用，不再建一个团队。若同一成员的不同任务要求不兼容的固定档/路线，调整计划分工后才提交；不要覆盖已有固定项。`plan.auto:true` 另填 `verification: mechanical|partial|manual`、`rework: local|downstream|critical`。`team-exception-needs-nomination` 时，只可从本单过硬门的候选提名 `plan.exceptionKey`；费用例外须固定明确档位，写在待批卡的一句理由里，与该计划一次人工审批。不同未获批或被拒的费用例外不能沿用。
- 在当前可见的宿主实际字段可读取时，`node setup/cli.mjs compare <input.json>` 使用 `{preview,visible:{taskId,provider,model,reasoning_effort}}`。团队使用同一工单（创建前本地 ID 按宿主映射到实际 ID 后核对）；Auto 用宿主任务实际规划档，不用成员卡字面值 `auto`。计划卡有不同档或不显示实际档时，先报 `mismatch` 或 `unverified`；未确认前不推进，用户手改锁项不自动恢复原建议。普通工具只返回启动 ID 而看不到实际路由时标未验证，不重发或切已开始的任务。

任何其他状态不派发。适配器本身不会申请批准、创建团队、启动成员或更改宿主权限。
