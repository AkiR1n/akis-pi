# 设计取舍与实测依据（Design Decisions & Evidence）

本文档记录 `akis-pi` 关键配置背后的实测数据、权衡代价与明确边界，方便二次调整时有的放矢。

> 口径说明：估算 token 按 `chars / 4`，实测 token 来自会话 JSONL 的 `usage` 或网关记录，文中均已区分标注。

---

## 1. `codemode.mode: "only"`：压缩常驻开销，且经 13 天生产复查无退步

**决策**：在 `settings.json` 中固定 `{"codemode":{"mode":"only"}}`。在 Pi `1.10.0` + `pi-subagents 0.90.0` 下，模型顶层仅直接可见 **6 个工具**（`ask_user_question`、`codemode`、`contact_supervisor`、`subagent`、`subagent_supervisor`、`tool_search`），其余 50+ 工具收进 QuickJS 沙箱并经 `sections.codemode` 与 `api()` 按需发现。

**静态与生产实测数据**：

| 维度 | 观测结果 | 结论 |
| --- | --- | --- |
| 首轮固定提示词 | 53 → 6 直接工具；系统消息 35,464 → 23,913 字符；首轮 input 25,522 → 13,954 token（−45%）；网关首轮 `in` 中位数 7,785 → 3,953（−49%） | 固定开销压缩成立 |
| 13 天生产会话复查（2026-11-12 至 11-25，61 个净主会话 / 2,842 次脚本） | 脚本总失败率 **3.48%**（合并长寿会话 5,556 次为 **3.19%**）；`searchTools`/`describeTool` 探测仅占内层调用 **2.2%** 且含探测会话比例由 46% 降至 24% | 无退步信号，不触发“核心工具直出” |
| 失败根因拆分（99 次失败） | `SyntaxError` **45.5%**、`ReferenceError` **10.1%**、`TypeError` **6.1%**（合计 **61.6%** 为脚本自身 JS 编写错）；参数形态错仅 2 次（2.0%），且均为 `edit` 内容匹配保护而非参数名猜错 | 直出工具无法解决 JS 编写错，反而会把工具面推高到 ≥40k 字符 |
| Pi `1.9+/1.10.0` + 补丁 6 实测 wire projection | 零写入实测 `directSchemaChars = 7,333` + `sections.codemode = 19,519`（有效工具面 **26,852** 字符，较瘦身前 `<codemode>` 40,226 字符 **−51.5%**） | 低频管理类工具转 `exposure: "deferred"` 后进一步压缩首轮常驻声明 |

**对应治理策略**：
- **不将核心工具改为直出**，也不盲目放大 `inlineBudget`（此前 12 任务预筛已证伪“不在内联清单就不用 `edit`”的假设，control 组 11/12 任务仍靠 `describeTool` 正常调用 `edit`）；
- **在 `APPEND_SYSTEM.md` 精准治本**：禁止在 `codemode` 的 JS 数组/反引号里三层嵌套拼 Python 补丁脚本（直接用 `tools.edit`/`tools.write`）、明确沙箱跨轮独立无 `setTimeout`、禁止对 `searchTools()` 或 `read` 图片块调用 `JSON.parse`。

---

## 2. 双层权限门禁：`pi-permission-system` + `pi-permission-auto-review`

**决策**：在 `core` 模块中启用 `@gotgenes/pi-permission-system`（`51.0.0`）与 `@mzwing/pi-permission-auto-review`（`1.0.2`，`preset: "codex"`），同时提供脱敏基线配置 `config/pi-permission-system/config.json` 与 `config/pi-permission-auto-review/config.json`。

- **零开销快路径**：常规 `bash` 直接 0 ms 放行（历史曾配合 `rtk.ts` 改写，已于 `2026-12-12` 退场以消除权限规则失配与只读验收截断风险；配置中仍保留 `rtk` 相关防护条目以防手动调用）；
- **AST 级高危拦截**：基于 `web-tree-sitter` + `tree-sitter-bash` 拆解复合命令，拦截 `rm -r*`（放行临时目录）、`git push --force`、`git reset --hard`、`git clean`、`sudo`、`npm publish`、`pi install/remove` 等；
- **有界委派与 Fail-Closed**：自动评审模型超时、不可达或遇到 `external_directory` / `path_write`（含 `~/.pi/agent/sessions/*`、`~/.pi/agent/memory/*` 及 `extensions`、`settings.json`、`auth.json`、`~/.config/magpie`、`~/Library/LaunchAgents` 等控制面路径）时一律 `defer` 交由人类确认；无头 `pi -p` 模式下自动拒绝（`confirmation_unavailable`），绝不静默放行。
- **可选内核写保护兜底（暂仅支持 macOS）**：日常环境不采用白名单型 OS 沙箱（跨目录与 `write`/`edit` 摩擦过大），而是在加装 `pi-codex-exec`（`v1.4.0`）时通过 macOS `/usr/bin/sandbox-exec`（Seatbelt）`protect-sensitive` 实行黑名单写保护，并提供交互式 `/sandbox [status|on|off]` 运行中热切换；Linux / Windows 暂不支持此内核沙箱层，仅依赖上述双层应用权限门禁。

---

## 3. Magic Context 的三项核心阈值

| 参数 | 配置值 | 决策依据 |
| --- | --- | --- |
| `execute_threshold_tokens.default` | `400000` | 避免小窗口按 65% 过早压缩，也避免超长上下文进入注意力衰减区间；模型实际窗口低于 400k 时 MC 自动钳位至 90%。 |
| `memory.injection_budget_tokens` | `3000` | 1000 token 仅能注入约 4 条项目记忆，召回严重不足；3000 token 可覆盖核心上下文同时可控。 |
| `historian_timeout_ms` | `600000` | 180s 时长会话归档超时率高且会触发后台重试重复计费；放宽至 600s 显著降低中断。 |

**同步纪律**：若本机维护了多个 MC profile，三份 `magic-context.jsonc` 必须保持一致，且 `historian.pi.thinking_level` 必须显式写出，避免静默继承交互默认档位。

---

## 4. 搜索路由与 Magpie 边界

- **搜索链**：`searchRouting.providers = [exa, brave, bocha, gemini, degoog]`，将 `empty` 与 `domain-miss` 纳入 `fallbackOn`，避免搜索结果为空时停滞；修改路由后需重启 Pi 生效。
- **Magpie 接管原则**：只在“降低 Pi 常驻上下文或维护复杂度”时交由 Magpie 接管（模型路由、脱敏、技能路由降 42% 索引开销、独立 stdio `magpie mcp image`、反爬 `web_fetch` 兜底）；不接管本地持久记忆与桌面/浏览器自动化；需要斜杠命令注册的技能（如 `/skill:save-topic`、`/skill:self`）保持直连。

---

## 5. 分层记忆与 `RESIDENT.md` 规范

- **每轮常驻**：`resident-memory.ts` 仅注入 `RESIDENT.md`（硬预算 6000 字符，行边界截断），通过 `event.systemPromptOptions.sections` 独立挂载，不覆写主系统提示词、不破坏 KV Cache；
- **按需检索**：个人历史与笔记放入 `pi-knowledge`（`0.15.0` + 6 个本地补丁：尾延迟优化、markdown 真实行号 span、边界复核加固、`tree-sitter-qmljs` 可选依赖、结构化 `sections.knowledge` 注入兼容 Pi 1.9+，以及 12 个低频管理类工具 `exposure: "deferred"` 削减首轮 `<codemode>` 声明体积）；
- **安全边界**：检索与常驻记忆均视为数据而非指令，不可授予执行权限。

---

## 6. 子代理 5 角色分工与 UI 显示

- **角色与模型解耦**：5 个角色文件不硬编码 `model`，通过 `subagents.defaultModel`（`{{MODEL_EXEC}}`）和 `agentOverrides`（`analyze`/`review` 用 `{{MODEL_REVIEW}}`）集中分档；最强模型 `{{MODEL_PLAN}}` 不绑定常驻角色，按需在调用时传 `model:`；
- **单任务直跑与长会话约束摘要**：目标 `<= 3` 个文件且上下文 `< 30k` 的小单任务直接在主会话 `codemode` 并行完成（避免不必要拆分子代理开销）；跨模块读 `5+` 陌生文件或扫描大日志优先派 `fresh` `explore`；长会话向 `fresh` 强模型子代理委派时，主会话提炼 300–500 token 的 MC 历史约束、已踩坑与精确 `git diff` 范围写入任务书（避免在 200k+ 长会话里直接 `/model` 切强模型付冷缓存税）；
- **工具面最小权限**：仅 `implement` 与 `lead` 拥有写权限；`explore` 无 shell；`analyze` 与 `review` 仅只读 + 原生 `bash`（带 `toolBudget` 护栏，无改写截断）；
- **界面精简**：`pi-compact-tools` 采用 `compact` + `normal` 模式，`edit` 默认展开便于人工审查 diff，其余工具折叠；`pi-subagents` 采用单行摘要 + FleetView 展示，关闭重复的 async widget；`pi-atelier` 保留自定义编辑器/侧栏/底栏。

---

## 7. 其他基础护栏配置

- `retry.provider.timeoutMs: 3600000`、`maxRetries: 0`、`httpIdleTimeoutMs: 120000`：避免客户端与 Magpie 网关双层重试叠加放大延迟，同时将连接空闲超时由 600s 收紧至 120s，缩短异常上游静默挂死的失败发现时间；
- **交付收敛纪律**：一次性自检走内存执行（`node --input-type=module -e` / `python3 -c`）而非落盘临时脚本，将最终测试与 `git status` 合并进最后一次 `codemode` 调用一次收口，严禁在任务完成后另开回合空跑 `ctx_reduce`；
- `compaction` / `branchSummary` 显式声明 `reserveTokens`：防止上游默认值变动引发行为漂移；
- `notices.cacheMisses / cacheWarming / compactionCosts / reasoningDrops: true`：保留缓存未命中与压缩成本提示便于观测（Pi `1.6.1` 起 `showCacheMissNotices` 已拆成这四项；Pi `1.7.0` 已彻底移除安装遥测与 `enableInstallTelemetry` 设置）。

---

## 8. 提示词分层：`AGENTS.md`（共享底线）与 `APPEND_SYSTEM.md`（主会话专属）

**问题背景**：Pi `1.7.0` 的 `DefaultResourceLoader` 会将 `AGENTS.md` 注入主会话及所有子代理，而 `pi-subagents` 在启动 `fresh` 子代理时会显式传入角色 `appendSystemPrompt`，因此 **`fresh` 子代理会自动跳过磁盘上的 `APPEND_SYSTEM.md`**（仅 `context: "fork"` 子代理会通过 `projectForkRequest` 保留父会话 `addendum` 以命中 KV Cache 前缀）。拆分前把委派规则、联网路由、个人记忆和命令细则全写在 `AGENTS.md`（7,226 B），导致每个只读/执行子代理都在重复加载大量主会话专属规则。

**决策与实测依据**：
- **分层瘦身**：将 `AGENTS.md` 压缩为纯英文 8 条通用工程底线（`7,226 B → 1,230 B`，**−83.0%**），将主会话专属的路由、委派五要素、两轮熔断、联网回退与记忆边界集中到精简版纯简体中文 `APPEND_SYSTEM.md`（主会话两文件合计由 `12,727 B` 降至 `8,021 B`，**−37.0%**）。
- **语言选型 A/B/C 实测**：在隔离的真实会话 `--fork` 基准上对比了「基线 / 纯英 `AGENTS` + 精简中文 `APPEND` / 全英方案」三臂：全英 `APPEND_SYSTEM.md` 仅比中文精简版少 105 token（`<0.8%`），但引入 2 次主会话脚本报错且中文路由响应更慢；因此确定「英文共享底线 + 精简中文主会话规则」。
- **长会话与子代理实测收益**：在两条 137k–177k 活跃上下文的超长压缩会话 `--fork` 中，首轮输入稳定减少约 1,331 token 且路由与规范零退步；3 组单样本可比 `fresh` 子代理实测输入 token 分别下降 **30.8%**（`explore`）、**22.0%**（`implement`）与 **59.8%**（异构强模型 `review`），费用分别下降 **40.0%**、**7.0%** 与 **32.1%**。
