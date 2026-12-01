# 给旧六维计算器提供本地证据

[Skill 入口](../SKILL.md) · [计算器](calculator.md) · [合成样例](../validation/model-profiles.synthetic.json)

**证据文件不是允许列表。** 始终在当前宿主的模型目录、工具 schema 和路由预览中单独核对精确 `provider/model` 与 `effort`。示例路线 `example-provider/fifth-model` 是虚构的，不可用于真实调用。

在 Skill 目录演示（PowerShell）：

```powershell
'{"mode":"team-auto","difficulty":"ordinary","weights":{"backend":20,"aesthetic":0,"knowledge":10,"frontend":50,"maintainability":10,"speed":10},"candidates":[{"route":"example-provider/fifth-model","effort":"high","eligible":true}]}' |
  node ./score.mjs --model-data ./validation/model-profiles.synthetic.json
```

文件为 UTF-8 JSON（可带 BOM），`{"schemaVersion":1,"profiles":[...]}`。每条记录包含：

| 字段 | 填法 |
|---|---|
| `route`, `effort` | 精确的 `provider/model`、`low/medium/high/xhigh/max` 之一。每个组合至多一条。此旧路径的路线两段只接受 ASCII 字母、数字、点、下划线、连字符；两段以字母或数字开始，分别最多 64、128 字符。较复杂的精确路线用 `--catalog`。 |
| `axes` | 恰好 `backend`、`aesthetic`、`knowledge`、`frontend`、`maintainability`；有限的 0–100 或 `null`。缺轴填 `null`，不补测、不借别档。 |
| `provenance` | `source`（来源）、`reference`（引用）、`revision`（快照/评测版本）、`method`（配置、场景与分项说明）。各 1–512 字符，无控制字符。计算器只回显，不访问。 |

每次一个本地文件，最多 256 KiB、1–100 条记录。不接受 URL、UNC 路径或含授权字段的证据文件。不自动下载或安装。公开包没有历史内置模型分数，须显式提供本地证据；顶层 `snapshot` 为 `null`，每行证据来源见 `provenance`。扩展证据不会自动把对应模型加入候选。

证据来自可授权使用的数据或自己的测量。仅在许可允许时在本机保留必要数据，不将外部实测文件提交到项目仓库。无法比较时宁可保留缺项。
