# 维护者：离线验收与打包

唯一的 Skill 源码目录是 [skills/agent-teams-dispatch-guide](../skills/agent-teams-dispatch-guide/SKILL.md)。目录中不得放个人配置、真实榜单、账户或会话资料。向社区提供可复验的缺项报告时，只用虚构 ID、同口径测试夹具，或获得再分发许可的最小素材。

从仓库根目录运行，推荐 Node.js 24 或更新版本：

```sh
node scripts/check-release.mjs
node skills/agent-teams-dispatch-guide/validation/verify.mjs
node --test "skills/agent-teams-dispatch-guide/validation/*.test.mjs"
node scripts/build-release.mjs ../dispatch-release-output agent-teams-dispatch-guide
```

[发行清单](../release-files.json)单独限制源码与 ZIP 的文件范围。打包器输出条目数、字节数和 SHA-256；相同 Node.js／压缩库及输入可以复现。保持已发布名称对应的字节不变，需要修改时改用新版本。ZIP 解压后在独立目录复跑 `node setup/install.mjs check` 和 `node --test "validation/*.test.mjs"`，合成用例必须保持 `advice-only`。

验证时分开报告离线计算、隔离安装／发现、宿主预览与真实派发，不能用前几项为最后一项背书。当前不需要加载任何 DS 工单审计或历史宿主补丁。许可和外部来源说明见 [NOTICE](../NOTICE.md)。
