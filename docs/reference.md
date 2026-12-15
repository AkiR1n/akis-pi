# 参考：版本、依赖与平台（Reference）

[README](../README.md) 仅保留总览表，本文说明每个版本锁定背后的工程原因、模型分档契约与跨平台依赖细节。部署步骤见 [DEPLOY.md](../DEPLOY.md)，设计权衡见 [decisions.md](decisions.md)。

---

## 1. 核心版本与依赖依据

### Node.js `24.22.3`
**不要使用 `24.19.0–24.21.x`。** 这几个版本在 `ObjectWrap` 清理钩子中存在上游缺陷（`nodejs/node#65446`），当 `pi-knowledge` 的 `better-sqlite3` 在 GC 阶段释放 `Statement` 时会触发 `SIGABRT` 崩溃。WSL2 实测 20 轮 memory 组合在 `24.21.0` 上崩溃 9 轮，切到 `24.22.3` 后为 0 崩溃。Pi 与全局 CLI（如 `agent-browser`）须共用同一 Node 树。

### Pi `1.10.0`
Pi `1.10.0` 上已验证 `pi-maintenance` 门禁 24/24、`verify.mjs` 12 PASS + 1 SKIP、`pi-knowledge` 单测 296/296（含第 5 补丁结构化 `sections.knowledge` 注入与第 6 补丁低频工具 `exposure: "deferred"`），以及权限 AST 与 reviewer 路由。`codemode.mode: "only"` 在 `1.10.0` 下保持 6 个直出工具（`ask_user_question`、`codemode`、`contact_supervisor`、`subagent`、`subagent_supervisor`、`tool_search`），并将工具声明与 MCP 命名空间迁至 `sections.codemode`、新增 `api(...)` 紧凑查表与大小写/标点容错。`pi-native-questions@0.2.0` 的 `ask_user_question` 返回结构与 `@mzwing/pi-permission-auto-review` 的可信 `user_interaction` 白名单原生对齐。提示词采用双层结构：`AGENTS.md` 承载共享给主会话与全部子代理的纯英通用底线，`APPEND_SYSTEM.md` 承载主会话专属路由/委派/记忆规范（`fresh` 子代理跳过，详见 [decisions.md](decisions.md) 第 8 节）。

`1.10.0` 变更要点：长对话帧渲染提速（5 万行约 8 ms 对 57 ms、降内存 ~40 MB）、新增 `pi.registerPendingNamespace()` 使 `codemode` 脚本不再被慢连接 MCP 阻塞、修复切模型后 `before_agent_start` 中 `model` 节仍显示旧模型以及缓存误报与软链 `AGENTS.md` 重复注入，并新增 GPT-6.3 Astra 支持。此前 `1.9.1` 修复长 CJK/框线缩放卡顿（#12869）与 stdio MCP 退出挂起（#12749），`1.9.0` 新增 `codemode` `api()` 查表与 `sections.codemode`，`1.8.0` 修复 `deepseek-flash` 提示词更新破坏缓存前缀问题（#12658）。

### Magic Context `0.49.x`（精确锁版本见 `manifest.json`）
基准 `0.49.141`（上游均标注无需数据库 schema 迁移）：`0.49.138–0.49.141` 新增中文项目规则保护、CJK 2–8 字短词子串检索、将 `ctx_reduce` 收敛为每轮末单次附带 stamp（禁止任务结束后空跑）并兼容 embedding 厂商前缀 `/` 与 `-`；此前 `0.49.134–0.49.137` 将 Pi `1.10.0` 纳入测试矩阵、修复最新工具输出重复计数与自定义 `sessionDir` 维护漏读；`0.49.126–0.49.133` 补齐 macOS checkpoint 刷盘、修复长摘要剧透（#774）与 `session_shutdown` 定时器归属告警。

### `agent-browser` CLI `>=0.45.0`
- `pi-agent-browser-native`（`>=0.9.46`，精确锁版本见 `manifest.json`）要求 Pi `>=1.8.0` 与 **`agent-browser >= 0.45.0`**，安装或升级扩展前必须先确认全局 `agent-browser` CLI 满足下限。
- 历史附带的 `extensions/rtk.ts` 已于 `2026-12-12` 退场（生产会话实测净省 < 1%，却带来权限改写失配与只读验收截断风险；详见 [decisions.md](decisions.md)）。

### 权限系统与自动评审
- `@gotgenes/pi-permission-system@52.1.0`：依赖 `web-tree-sitter` + `tree-sitter-bash` 做命令 AST 拆解（`52.0.0–52.1.0` 强化绝对路径 `bash` `deny` 穿透 `time`/`timeout`/`nice`/`stdbuf`/`setsid` 包装器匹配，并在审批弹窗支持交互编辑会话 pattern 与安全写入 `config.local.json`；`48.0.0–51.0.0` 强化 deny 优先级与转发包装器下限；`47.0.0` 起为每条决策与 review-log 写入结构化 rule `origin`；`46.1.0` 支持同目录 `config.local.json` 覆盖；`45.1.0` 起将等待审批状态上报给终端）；`path_write` 除保护 `~/.pi/agent/sessions/*`、`~/.pi/agent/memory/*` 外，亦将 `~/.pi/agent/extensions`、`~/.pi/agent/settings.json`、`~/.pi/agent/auth.json`、`~/.config/magpie`、`~/Library/LaunchAgents` 等控制面路径纳入强制人工确认；
- `@mzwing/pi-permission-auto-review@1.0.2`：通过 `config/pi-permission-auto-review/config.json` 挂载到 `{{PROVIDER}}` / `{{MODEL_EXEC}}`（生产环境可替换为带多级回退的路由组），使用 `codex` preset，超时或异常时自动 `defer` 给人类；
- **可选内核沙箱（暂仅支持 macOS）**：若加装独立扩展 `pi-codex-exec`（`v1.4.0`），可通过 `~/.pi/agent/extensions/pi-codex-exec.json` 默认启用 macOS Seatbelt（`/usr/bin/sandbox-exec`）`protect-sensitive` 敏感路径写保护，并在运行中用 `/sandbox [status|on|off]` 热切换（Linux / Windows 暂不支持，保持 `off`）。

### Magpie
**必装组件**。负责统一模型目录与路由、请求脱敏、反爬 `web_fetch` 兜底、独立 stdio `magpie mcp image` 生图服务以及技能索引路由。

---

## 2. 模型分档与角色契约

所有模板均使用占位符，不绑定具体商业模型：

| 占位符 | 定位 | 选型建议 |
| --- | --- | --- |
| `{{MODEL}}` | 主会话默认模型 | 高性价比、工具脚本稳定的日常主力 |
| `{{MODEL_EXEC}}` | 廉价执行 & 默认自动评审 | 响应快、单价低，适合批量执行、测试与权限初审 |
| `{{MODEL_REVIEW}}` | `analyze` 与 `review` 角色 | 更强的异构通用模型，用于方案分析与独立验收 |
| `{{MODEL_PLAN}}` | 临时覆盖（不绑常驻角色） | 最强旗舰模型，在 `subagent({ model: ... })` 按需调用 |
| `{{MODEL_HISTORIAN}}` | Magic Context 归档压缩 | 大窗口、低成本 |

5 个子代理角色的工具权限矩阵：

| 角色 | 工具权限 | 默认模型档位 |
| --- | --- | --- |
| `explore` | 读 + 联网（无 `bash`） | `{{MODEL_EXEC}}` |
| `implement` | 读 + 联网 + `bash` + 写 + `codemode` | `{{MODEL_EXEC}}` |
| `lead` | `implement` 全部 + `subagent` | `{{MODEL_EXEC}}` |
| `analyze` | 读 + 联网 + `bash`（带 `toolBudget` 护栏，无写） | `{{MODEL_REVIEW}}` |
| `review` | 同 `analyze`（只读验收，输出 `VERDICT`） | `{{MODEL_REVIEW}}` |

凭据只接受环境变量引用（`$VAR` / `${VAR}`）或 `!command`，明文密钥会被 `render.mjs` 直接拒绝。

---

## 3. 平台支持与专属依赖

- **macOS arm64（基准平台）**：全部模块、5 角色子代理、双层权限门禁与 LaunchAgent 均已实测；无需额外系统运行库。
- **WSL2（Windows 默认推荐）**：
  - 源码、`node_modules`、知识库与 MC 存储必须放在 `/home/<user>`，不要放 `/mnt/c`；
  - 安装 `memory` 模块前必须设置：
    ```sh
    export ONNXRUNTIME_NODE_INSTALL=skip
    export ONNXRUNTIME_NODE_INSTALL_CUDA=skip
    ```
    （CPU 预编译绑定已在包内，跳过默认的 CUDA 下载避免 302 丢包）。
- **原生 Windows x64（试验）**：
  - 必装 Git for Windows（`!command` 凭据与 shell 依赖 Git Bash）；
  - 启用 `memory` 需提前安装 Microsoft Visual C++ 2015–2022 x64 运行库（缺少 `vcruntime140.dll` 会导致 `onnxruntime-node` 报 Win32 126）；
  - `pi-knowledge` 第 4 份补丁已将无预编译产物的 `tree-sitter-qmljs` 降级为可选依赖，缺失仅影响 `.qml` 文件分块，不阻断安装。
- **Linux x64 glibc（试验）**：同 WSL2 设置两个 `ONNXRUNTIME_NODE_INSTALL*` 变量。

---

## 4. 装后自检命令

```sh
node scripts/doctor.mjs --home "$HOME" --modules core,magpie,memory
node scripts/deploy-check.mjs onnx   # 启用 memory 模块时核验 native runtime
```

`doctor.mjs` 返回 **0 FAIL** 即为安装合格；未实测平台的 `platform verification WARN` 属于如实标注而非故障。
