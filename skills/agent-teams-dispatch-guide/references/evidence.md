# 证据口径与复测

[Skill 入口](../SKILL.md) · [编程权重示例](weighted-routing.md) · [本地数据扩展](model-data.md)

## 怎样读来源

- **ModelDial**：[方法](https://modeldial.com/en/method)与[数据入口](https://modeldial.com/data/overview.json)用于追溯来源，不是默认同步地址。使用者自行指定经允许的站点。编程使用对应版本的分项与实测档位；文本采用模型级分项。榜单赛道、评估工具和测试任务的适用范围以源说明为准。
- **Artificial Analysis（AA）**：[综合能力](https://artificialanalysis.ai/providers/openai/)与[编码评测](https://artificialanalysis.ai/agents/coding-agents/comparisons/claude-code-vs-codex#models)是不同实验。公开 API 报价与每题用时不能外推为宿主订阅费用；不同来源的输出速度不合并为一套耗时数据。
- **官方能力与宿主**：模型或供应商文档只能说明 API 定义。实际可执行组合须由当前会话的账户、通道、权限和工具精确核对；不要用源榜上测过的档位补齐宿主没有的档位。

## 什么时候能改推荐

事先确定关键验收和不可接受的漏项；用同宿主同工具权限比较相同任务，区分第一次合格的端到端耗时、通过率、关键漏项和实际可计成本。现金、公开价格和订阅用量分别记录；观测不到就写未知。小数差和小样本不证明全局胜者。仓库不附外部实测分与完整榜单，合成夹具只检验程序行为。
