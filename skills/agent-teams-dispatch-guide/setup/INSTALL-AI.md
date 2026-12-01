# AI 部署入口（不需要用户逐条阅读）

从新解压的 `agent-teams-dispatch-guide` 目录操作。安装范围仅是这个独立 Skill，不启用 DS 工单审计、不安装插件或依赖、不改全局权限、不提交派单、不发真实模型请求。普通部署不需要问用户确认每一步；只问无法从当前工具确认的目标工作区、希望接通的功能和用户自己决定的配置。

## 1. 先预检，后落盘

- 先用 `node --version` 确认 Node.js ≥ 24。运行 `node setup/install.mjs check`。应返回单个 JSON，`ok:true`、`status:"checked"`、`offline:"passed"`；虚构示例必须是 `advice-only`。非零退出或 `ok:false` 时按 `code` 查明缺项，不继续覆盖安装。
- **DSH 默认项目根扫描已启用**：用工作目录工具确认目标会话 cwd，传其绝对路径作为 `<ABSOLUTE_DSH_CWD>`。原生约定是最近 `.git` 祖先（若无则为 cwd）的 `.dsh/skills`。若计算出的 `projectRoot` 不是用户指定的范围，停在预检并确认正确根，不写入上级仓库。宿主关闭默认根时不使用这个分支。
- **其他宿主或自定义根**：查当前宿主的 Skill 安装说明或生效配置，只传其已确认且存在的绝对扫描目录 `<ABSOLUTE_SKILLS_DIR>`。未知时不要猜目录；保持离线使用。不要假设任意 AI 具有文件写入、命令执行或 Skill 加载能力。

```text
node setup/install.mjs check --dsh-cwd "<ABSOLUTE_DSH_CWD>"
node setup/install.mjs install --dsh-cwd "<ABSOLUTE_DSH_CWD>"

node setup/install.mjs check --skills-dir "<ABSOLUTE_SKILLS_DIR>"
node setup/install.mjs install --skills-dir "<ABSOLUTE_SKILLS_DIR>"
```

有且只选择一种目标。`install` 会重做离线预检。如返回 `target-exists`，保留现有目录或扁平文件，不覆盖、不删除、不自动改名；若同名 Skill 来自其他根，先用宿主目录和实际加载路径辨认，不用重复安装试错。`installed-on-disk` 仅代表文件已复制，`discovery` 和 `dispatch` 仍为 `unverified`。回退时只用宿主原生停用机制，或移出本次新落盘的准确目录；不动旧 Skill、宿主配置和个人数据。

## 2. 核对宿主确实读到了这份 Skill

在目标工作区的宿主目录中寻找 `agent-teams-dispatch-guide` 并加载一次（DSH 可用 `skill` 工具；若目录尚未反映变更，用同一工作区的新会话核对，不强制重启宿主）。核对返回的资源目录与安装结果的 `target` 或等价真实路径一致。只有名字、文件存在或旧的同名条目不算加载成功。宿主没有目录证据时记录 `discovery: unverified`，不宣称已加载。

## 3. 按请求完成首次配置

- 只要离线演示：通过第 1 步即可，不要求账号、榜单地址或派单权限。
- 要个人评分：集中确认可访问且获准的站点根 URL、候选模型及档位和速度／费用偏好。只将必要字段按[输入样例](example.json)写入本地 JSON；真实快照、配置和手册均放在 Skill 外。运行下列命令。`sync-site` 不用内置 URL，不回退其他站；导入失败时保留旧快照。榜单模型和宿主精确路线由实际证据对应，不猜别名、档位或价格，不把榜分当授权。

```text
node data/catalog.mjs sync-site --source "<USER_SOURCE_URL>" --out "<SNAPSHOT_PATH>"
node data/catalog.mjs validate "<SNAPSHOT_PATH>"
node setup/cli.mjs init "<INPUT_JSON>" "<NEW_PERSONAL_DIR>"
node setup/cli.mjs score-preview "<INPUT_JSON>" "<SNAPSHOT_PATH>"
```

- 要 DSH 接入：按[当前会话预检](README.md)只核用户选择的通道。用生效目录、原生设置和当前工具字段填入已验证的 `host` 数据，再运行 `node setup/cli.mjs check "<INPUT_JSON>"`。普通子代理缺 `provider/model/reasoning_effort` 任一字段或允许列表未开启时是 `advice-only`；标准 Agent Teams 须支持原生待审计划及人工批准。开关未验证时只指出准确缺项，不自开权限、不借用另一工具装作已适配。`fields-ready`、`ready`、`stage-only` 都不是已派发；安装流程不得创建团队或调用真实模型。

## 4. 只向用户报告结果，不转发手册

向用户说明四项实际结果：**安装位置／离线自检／宿主发现／派单预检**。区分文件已落盘、宿主已加载、仅建议、字段预检通过与未验证的真实执行。不要复述本手册、权限字段或命令清单；只有发现阻塞才简述需要用户补的那一项。
