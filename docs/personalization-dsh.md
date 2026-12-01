# DSH 接入：原生设置与派单预检

Skill 在没有 DSH 的环境也可运行。接入时用[当前会话检查](../skills/agent-teams-dispatch-guide/setup/README.md)确认用户选择的通道；不写全局配置、不接触凭据、不安装或替换插件。没有证据时只给建议。

## 普通子代理

以下原生行为核对自 Windows DSH `0.2.1-rc.5`。管理员在自己的测试 profile 用宿主支持的方式检查现有设置，不用这段覆盖整份配置：

```yaml
# 宿主作用域：模型选择设置与非空的精确允许列表
- name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings'
  config:
    enabled: true
    allowedModels:
      - provider: '<already-authorized-llm-provider>'
        model: '<exact-model-id>'
# Agent preset：现有普通委派实例
- name: '@deepseek-ai/dsh-tool-subagent'
  config:
    provider: spawn
    toolName: subagent
    modelSelectionSettings: true
```

在**新顶层会话**核对生效结果。通过 `list_subagent_models` 查询供应商、模型及其精确档位；当前的 `subagent` 工具须实际提供 `provider`、`model`、`reasoning_effort`，还要核验工具权限、委派深度及固定项。发现目录不等于执行授权。只有原生普通 `spawn` 路径的字段生成已核验；外部工具不作为回退。

## 标准 Agent Teams

使用原生 `agent_teams_create`，当前工具需要支持 `approval:"required"` 和 `plan.members` 的精确模型及档位。每个工单一句理由；费用例外写在同一版待批卡上，不单独增加一次批准。固定项优先，明确写入并由宿主核准的 `max` 不是 Auto。

任务级 `auto` 仅在宿主已启用并且实际工具支持 `effort_assessment` 时提供预填。预览的自动档位只在 `low/medium/high` 范围；没有此能力则采用经核对的固定档位。批准前核对**实际任务**的显示档位；不把成员卡上的字面 `auto` 当实际档位。

已离线核验字段、合成许可例外及隔离安装发现；正式 DSH 会话中的真实审批、执行和供应商请求尚未验证。
