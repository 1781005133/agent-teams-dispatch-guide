# 本地六维派单计算器

[Skill 入口](../SKILL.md) · [分项表与公式](weighted-routing.md) · [证据来源](evidence.md) · [本地数据扩展](model-data.md)

在 Skill 目录运行 `node score.mjs`，标准输入仍为一个 JSON 请求，标准输出为一个 JSON 结果。公开包不带历史内置实测值；排名请传本地数据文件。PowerShell 合成示例：

```powershell
'{"mode":"team-auto","difficulty":"ordinary","weights":{"backend":20,"aesthetic":0,"knowledge":10,"frontend":50,"maintainability":10,"speed":10},"candidates":[{"route":"example-provider/fifth-model","effort":"high","eligible":true}]}' | node ./score.mjs --model-data ./validation/model-profiles.synthetic.json
```

- `mode`: `subagent` 比较普通 GPT 订阅路线（`openai-codex/gpt-*`，不含 `max`）；`team-auto` 只比较 `low/medium/high`；`team-plan` 比较审批前显式固定档位，`xhigh/max` 还须该候选明确带 `explicit:true`。内置 Flash 路线仅比较 `low/high`，公开其他档不是中转支持证明。任何情况下都只提交精确且由当前宿主确认的组合；模式过滤不代替宿主检查。
- `difficulty`: `mechanical`、`simple`、`ordinary`、`difficult`；速度权重分别为 40–60、20–35、10–20、0–10（含端点）。`weights` 为 `backend`、`aesthetic`、`knowledge`、`frontend`、`maintainability`、`speed` 六个 0–100 整数，合计 100。
- `candidates`: 1–40 个不重复的 `route`（完整 `provider/model`）、`effort`（`low/medium/high/xhigh/max`）组合；**先独立核对宿主与用户允许的组合**，再用布尔 `eligible` 表示该候选通过任务硬门槛。当硬门槛未知或失败时用 `false`，不排名。`fixed` 可给操作方固定的 `route` 与/或 `effort`；固定项无榜分也不会推荐别人顶替。
- `speed` 可选，例如 `{"basis":"comparable-first-pass-runtime","cohort":"example-v1","targetMs":1000,"byCandidate":{"openai-codex/gpt-6.2-sol:high":900,"openai-codex/gpt-6.2-astra:high":1400}}`。仅在全部入围候选的同条件首次合格耗时为有限正数时采用；否则所有入围行统一只算五维质量。公开速度和综合分不入公式。

可选 `node score.mjs --model-data <local-file.json>` 补充本地证据；仍由标准输入提供任务及候选。程序不联网、不配置宿主、不创建 Agent 或团队、不批准计划。`decision` 只是解释输出；`operator-fixed-host-must-validate` 不确认固定组合可运行。输入错误通过 stderr 与非零退出码报告。建议不要把路线排名、账户选项或本地测量材料写进成员工单。

## 个性化离线选型（`--catalog`）

独立的新入口不改变上面的调用：`node score.mjs --catalog <本地快照.json>`，stdin 仍为单个 JSON。也可从 `score.mjs` 导入 `rankPersonalized(request, snapshot)`。快照经数据层验证，仅用 `records` 作能力证据，不从快照映射推导宿主授权；完整 `snapshot` 元数据随结果返回。下面只演示虚构数据，不可据此派发：

```powershell
'{"kind":"mixed","weights":{"coding.aesthetic":40,"writing.expression":12.5,"writing.style":12.5,"writing.completeness":20,"writing.evidence":10,"writing.rules":5},"gates":{"coding.aesthetic":25},"candidates":[{"route":"example-provider/fixture-sol-a","effort":"high","eligible":true,"policy":"routine","mapping":{"coding":{"modelId":"fixture-sol-a","effort":"high"},"writing":{"modelId":"fixture-writer-a"}}}]}' | node ./score.mjs --catalog ./data/catalog.fixture.json
```

- `kind`: `coding`、`writing` 或 `mixed`。`weights` 总和 100，省略项为 0，可使用小数；混合每榜须有正权重。编程轴为 `coding.backend/aesthetic/knowledge/frontend/maintainability`（每项须写全前缀）；写作轴为 `writing.semantic/evidence/intent/rules/expression/style/narrative/completeness`。纯写作也可只填 `writingTemplate`：`fact_summary`、`directed_rewrite`、`multi_source_document`、`creative_draft`，原四套权重见[写作策略](writing-policy.json)。不要按候选存量反调权重。示例以编程榜美学分代理 PPT 视觉能力，不是 PPT 实测；两个榜的分项不互减、不互补缺项。
- `candidates`: 调用方以独立的宿主允许集合与个人配置构造。每条须有精确 `route`、`effort`、`policy`（`routine`、`confirm`、`disabled`）和 `eligible`（`true` 已核实宿主及工具/通道/项目门槛，`false` 不通过，`null` 待核）。`mapping.coding` 传榜单 `modelId` 与实测 `effort`（必须与候选档位相同）；`mapping.writing` 仅需 `modelId`。写作的语言质量只按榜单模型算，实际档位请事先按任务复杂度、平台支持及固定项选择。相同模型的多档写作若没有可比效率证据，计算器不替调用方任意选档。
- `gates` 是任务开始前设定的质量下限，适用于任意在本题可用的质量轴（包括零权重项）；模板的文字门槛仍由调用方核对。下限未达和证据缺项分别返回失败和待核，不能相互抵消。每条的 `components` 显示原值、权重、贡献；`contributions` 按榜汇总。混合在同一快照中分别对同榜分项计算，用共同参评集合；主要候选还有证据或资格待核时给可核对分项、不形成总排名或建议。质量分分母对入围候选相同。
- 可选每候选 `metrics.cost` / `metrics.speed` 为 `{value,group,basis,unit,direction?}`；可比须来源类别、组、口径、单位和方向一致。明确单位 `ms/s/seconds` 越少越好，`tok/s` 和 `tokens/s` 越多越好；未知速度方向不参与。缺宿主指标时可显示/比较同一实测编程档的目录参考口径，不从仅有模型级写作行借用档位时价；显式 `null` 保留未知。`speed` 权重只检查实际争夺推荐的候选（有合格常用候选时只看常用组，否则按原许可规则看已获准的例外），只有组内全部具备同组本机 `comparable-first-pass-runtime`、`ms`，且提供正数 `speedTargetMs` 时才计；速度分 `100 × min(1, 目标毫秒/耗时毫秒)`。组内缺项则统一不计速度并重归一质量；未竞争推荐的行仅显示质量分，不和竞争组的总分横比。公开吞吐量和价目可以是参考，但不是宿主端到端用时或真实花费。
- `budget:{max,group,basis,unit}` 是硬门，只接受同组、同口径、同单位的宿主费用证据；目录价不能冒充订阅额度或费用上限。`preference` 取 `economy`、`balanced`（默认）或 `speed`。基准分相差最多 0.5 分，或正权重单轴上下扰动最多 5 个百分点并重归一后翻盘，则标近似并列（可预设 `nearMargin`、`perturbPoints`）；此时仅用组内可比的经济/速度偏好打破并列，没有唯一依据时返回 `selected:null`。
- 同一权限类别内且已通过硬门，若另一条路线质量不低、成本不高、速度不慢并至少一项严格优，则只收起。`pruned` 说明被谁及按哪几项压过。把准确的 `provider/model:effort` 放入 `restore` 重新显示，或设候选 `protected:true` 保留特殊能力备用，均不绕过权限与硬门。`fixed:{route?,effort?}` 不被剪枝、不改走未固定的档位或路线；固定项证据不足时保留待核，不输出执行建议。
- `selected` 仅是离线建议，`permission.candidates` 是可申请许可的清单、不是获准路线或总排名；常用过硬门时不会因为旗舰高几分而询问。常用已知无可用路线时才可询问；常用缺证据但尚未证实不合格时先核实。`approved:true` 仅传本工单、该确切档位已经批准的 `confirm` 候选；仍须过硬门。输出 `decision` 可为 `advisory`、`permission-required`、`incomparable-evidence`、`near-tie`、`fixed-not-verified` 或 `insufficient-data`。程序不会联网、切档、发派单或批准计划。`snapshot.synthetic:true` 的结果只用于测试或演示。

离线校验：`node --test validation/score.test.mjs validation/score-personalized.test.mjs` 和 `node validation/verify.mjs`。
