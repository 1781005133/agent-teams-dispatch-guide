# 本地榜单导入、快照与覆盖报告

[Skill 入口](../SKILL.md) · [证据口径](../references/evidence.md) · [本地数据扩展](../references/model-data.md) · [快照 schema](catalog.schema.json) · [合成夹具](catalog.fixture.json)

从 Skill 目录运行。用自己有权访问的 ModelDial **站点根地址**，输出到已存在且不在仓库内的个人数据目录。以下占位须替换为实际地址与路径：

```sh
node data/catalog.mjs sync-site --source "<USER_SOURCE_URL>" --out "<LOCAL_SNAPSHOT_PATH>"
node data/catalog.mjs validate "<LOCAL_SNAPSHOT_PATH>"
node data/catalog.mjs report "<LOCAL_SNAPSHOT_PATH>"
```

- `sync-site` 只读当前适配的同源编程与文本发布接口，不跟随重定向，不提供默认站点或公网回退。可用 `--track coding` 或 `--track writing` 只导一榜；独立快照各用独立输出目录（每目录共用一份 `catalog.prev.json`）。双榜同步中任一榜失败，旧文件不会被本次导入覆盖。
- `sync` 只支持已经归一化、`schemaVersion: 1` 的 JSON URL，不把任意网页当榜单。已经在本地的标准快照可以直接 `validate` 或用于 `--catalog`。
- 成功替换现有快照前，上一份保存在同目录 `catalog.prev.json`；需恢复时可先保存当前版本，再把该备份恢复到目标文件名。更新快照不会改动你的个人配置。

在曾验证的 2026-11-24 实源版本，导入了编程 **55 个模型、118 条配置**及中文文本 **39 个模型**。这是导入数据覆盖，不是可调用路线数，也不是对站点以后所有版本或其他部署的兼容承诺。真正用于你的任务时，以你取得的发布版本、来源和缺项报告为准。

## 快照契约与缺项

`schemaVersion: 1`，含 `snapshot`（来源、版本、时间、再分发状态、是否合成）、`tracks`（榜别）、`records`（分项）、`mapping`（路线证据，`authorization` 恒为 `data-only`）。映射只说明你如何核对榜单 ID 和宿主路线，不能授权调用。

- **编程** `coding`：后端、审美、知识、前端、可维护性。键为模型＋实测档位；`low/medium/high/xhigh/max` 为候选的标准档。网站的非标准字面如 `default` 保留为数据，不猜与哪一档等效。
- **文本** `writing`：语义、证据、意图、规则、表达、文体、叙事、成稿。`tierIsKey: false`，按模型记录，档位不作键，`tier` 为 `null`。
- **分项与缺测**：能力分须为有限的 0–100 或 `null`（未知，不是零）。费用、速度必须按同口径、同单位才可比较；公开 API 价不是订阅实际花费，公开 `tok/s` 不是本机首次合格耗时。
- **报告**：同步输出包含来源、发布标识、记录模型与配置数、排除和缺项。没有现场可见行证据时，`report` 保持 `site.visibleRows:null`，不冒充零行或浏览器渲染结果。两个榜的总分不可直接拼加；混合任务由调用方预先选相关轴，并分列榜别贡献。

## 合成示例

```sh
node data/catalog.mjs validate data/catalog.fixture.json
node data/catalog.mjs report data/catalog.fixture.json
node --test validation/catalog.test.mjs
```

仓库与发行包的夹具只用于离线测试，不含真实榜单或真实模型实测分。不要提交导出的真实快照；MIT 许可不替代数据源条款。
