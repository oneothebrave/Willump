# 正常使用 Antigravity CLI (`agy`) 同步硬件状态

## 日常使用（默认 `agy-cli-hooks`）

终端一保持运行，终端二正常使用 `agy`：

```sh
npm start
# 另一终端：
agy
```

首次使用或换电脑时，先运行 `npm run hooks:install` 在项目级 `.agents/hooks.json` 安装通知 hooks（全局安装加 `-- --global`，写入 `~/.gemini/config/hooks.json`；卸载加 `-- --uninstall`）。
`npm start` 默认使用 `agy-hooks`（`agy-cli-hooks`）。切换到 `agy` 时，StackChan 固件须升级至 `>= 2026.12.05-r1`（旧版 `2026.11.04-r5` 会通过 `bridge.hello` 握手但将 `origin: "agy"` 事件判为非法丢弃）。如需临时切回 Codex CLI hooks，使用 `AGENT_INDICATOR_HOST=0.0.0.0 npm run dev:codex-hooks` 与 `npm run hooks:install:codex`；两者不能直接复用，切换前须先在原终端停止旧服务。
状态服务默认监听 `0.0.0.0:8787`，hooks 只监听 `127.0.0.1:8788`。
机器人连接 `ws://<电脑局域网IP或.local主机名>:8787/status`。

启动器检查端口、hooks 配置和网络地址；健康的既有 CLI bridge 会被复用。
端口被其他来源/服务占用时返回失败，由使用者在原终端停止旧服务。
不自动修改全局配置、防火墙、账户配置或开机自启。

## `agy` 接入、隐私与状态映射

`agy` 生命周期 hook → `scripts/agy-hook.mjs` → loopback HTTP（`127.0.0.1:8788/hook`）→ Node bridge（`agy-cli-hooks`）→ `agent.event`（`origin: "agy"`）→ 硬件。
通知脚本只提取事件名、`conversationId`、工具名、调用 ID、步序号、终止原因枚举和脱敏布尔标记（`has_error`、`may_require_approval`）。`lastUserInput`、`toolCall.args`、`error` 原文、`transcriptPath`、`cwd`、`workspacePaths` 均不离开本机内存。
脚本 HTTP 超时 300ms、总期限 800ms，`hooks.json` 超时 2 秒；非 `PreToolUse` 事件始终输出 `{}` 并以退出码 0 退出。`PreToolUse` 使用锚定正则仅匹配已知内置工具（不拦截未知或 MCP 工具）：仅对已校验落在真实工作区/artifact 目录内（解析含悬空链接在内的符号链接，且不区分大小写排除任意层级的 `.git/`、`.agents/` 等自定义目录及 `hooks.json`/`mcp_config.json` 写入）的读写及沙箱内非提权命令输出 `{"decision":"allow"}`；对 `BypassSandbox: true`、`sudo`/`eval`、工作区外读写、符号链接/悬空链接逃逸、缺失工作区或路径、受保护配置写入、ask 策略（全局 `enableTerminalSandbox: false` / 人工审核预设 / 禁用自动执行）、命中 `ask`/`deny`（含 `search_web`/`invoke_subagent`）、未知工具或策略/JSON 解析失败（`policyLoadError`）均 fail-closed 输出 `{"decision":"ask"}`（由 `agy` 自身核对 Always Allow 缓存）。工作区 `.agents/settings.json` 仅合并 `ask`/`deny` 限制（不采信其中的 `allow`），受控的全局 `allow` 仅用于消除不含 shell 链式操作符、重定向或未引号 heredoc 的 StackChan 误报等待态。

| `agy` Hook / 信号                                                                                                                                                                                   | 统一事件 / 状态                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `SessionStart`                                                                                                                                                                                      | 信息记录，不抢占已有会话                                                                              |
| `PreInvocation`                                                                                                                                                                                     | `turn.started`（新轮次）或 `reasoning.started` / `thinking`                                           |
| `PreToolUse`：`ask_question`                                                                                                                                                                        | `approval.requested` / `waiting`（金色问号 + 提示音）                                                 |
| `PreToolUse`：`run_command` 且 `BypassSandbox: true`、参数缺失、策略加载失败/处于人工审核、匹配 `ask`/`deny`，或含 `sudo`/`eval`、heredoc（`<<`）/命令替换/链式或重定向等未命中严格全局白名单的命令 | `approval.requested` / `waiting`（金色问号 + 提示音）                                                 |
| `PreToolUse`：`read_file`/`edit_file`/`write_file` 越界、符号链接逃逸、无工作区、写入 `.git/`/`hooks.json`、策略加载失败或匹配 `ask`/`deny`                                                         | `approval.requested` / `waiting`（金色问号 + 提示音）                                                 |
| `PreToolUse`：`search_web`                                                                                                                                                                          | `search.started` / `searching`（命中 `deny`/`ask` 或策略加载失败时 `approval.requested` / `waiting`） |
| `PreToolUse`：`invoke_subagent` / 其他内置工具                                                                                                                                                      | `tool.started` / `tool`（命中 `deny`/`ask` 或策略加载失败时 `approval.requested` / `waiting`）        |
| `PreToolUse`：`run_command`（沙箱内常规命令或命中严格全局白名单的命令）                                                                                                                             | `command.started` / `running`                                                                         |
| `PreToolUse`：`edit_file` / `write_file`（工作区内非受保护路径，且非未放行的审核模式写操作）                                                                                                        | `file.change` / `editing`                                                                             |
| `PostToolUse`                                                                                                                                                                                       | 移除对应调用，立即恢复剩余等待/活跃工具或 `thinking`                                                  |
| `PostInvocation`                                                                                                                                                                                    | 按当前活动恢复，无工具时 `thinking`                                                                   |
| `Stop`：`NO_TOOL_CALL` / `INJECTED_RESPONSE` 且 `fully_idle === false`                                                                                                                              | 保持主会话绑定与 `tool.started` 执行态，不提前发 `done` 或被异步子代理抢占                            |
| `Stop`：`NO_TOOL_CALL` / `INJECTED_RESPONSE`（`fully_idle !== false` 且无错）                                                                                                                       | `turn.completed` / `done`                                                                             |
| `Stop`：`USER_CANCELED`                                                                                                                                                                             | `thread.idle` / `idle`                                                                                |
| `Stop`：`ERROR` / 各类上限 / `TERMINAL_CUSTOM_HOOK` / `has_error`                                                                                                                                   | `turn.failed` / `error`                                                                               |
| `Stop`：其他未知原因                                                                                                                                                                                | `thread.idle` / `idle`（不误报成功）                                                                  |

说明：

- 活跃轮次期间忽略其他 `conversationId`（防止子代理独立会话提前触发 `Stop` 污染主会话）；主会话 `Stop` 后，若未设置 `AGENT_INDICATOR_HOOK_SESSION_ID`，新会话的 `PreInvocation` 可自动接管绑定。
- 已知边界：
  - `agy` 尚无独立 `PermissionRequest` hook，`PreToolUse` 在 `agy` 云端 Auto 安全评估之前同步触发；因此开启 `Auto` 模式时，提权/待确认命令的金色问号通常会早于终端确认框或命令实际启动约数秒。
  - 若你在对话内临时选过“仅在本次会话允许某前缀命令”（选项 2，仅保存在 `agy` 进程内存），外部脚本只能读取全局持久化的 `~/.gemini/antigravity-cli/settings.json`、`~/.gemini/config/config.json`（工作区 `.agents/settings.json` 仅补充 `ask`/`deny` 限制）；未进入全局持久化白名单且仍匹配触发条件时，机器人会在 `PostToolUse` 前短暂显示金色问号。不靠静默超时猜测审批或结束。

---

## 备用来源：Codex CLI Hooks（`codex-cli-hooks`）

以下命令保留用于需要临时切回 Codex CLI 的场景（`npm run dev:codex-hooks`）：

```sh
npm run dev:codex-hooks
# 另一终端：
codex
```

## 接入与隐私

CLI 生命周期 hook → `scripts/codex-hook.mjs` → loopback HTTP → Node bridge →
既有 `agent.event` → 硬件。状态协议为 `bridge.hello` 和 `agent.event`；设备控制另有
`device.hello`、`device.command` 和 `device.command.ack`，只携带命令 ID 与固定动作，不携带
prompt、回答或审批内容。坐姿监控只能发送 `posture-reminder` 动作，照片、关键点、分类值和
语音文本都不会进入 bridge 或设备协议。
本机已有 Codex daemon 时，后台另外通过本地 Unix socket 只读查询绑定会话的运行状态，
并从现有 transcript 增量提取异步问题卡片/用户回复事件；两者共同决定是否真正等待用户。

通知仅携带事件名、会话/轮次/工具身份、时间、工具输入摘要，以及可识别 CLI 的
PID/创建时间和客户端分类。提示词、命令正文、输出、文件内容、transcript 路径和
进程命令行均不进入通知或硬件事件。进程命令行只在本机内存中用于客户端分类。
HTTP 监听拒绝 Origin 请求及非法 JSON，消息上限 4096 字节。

hooks 为同步短通知：HTTP 超时 300ms，脚本总期限 800ms（不含 Node 启动），
CLI hook 超时配置为 2 秒。Windows 本地身份查询是同步适配器，无法中途取消，
总期限也依赖系统调用返回。异常时始终返回 `{}` 和退出码 0，不输出审批决定或模型上下文。
不重试旧通知；这避免恢复后播放过时工作状态。

## 状态映射

| Hook / 信号                            | 统一事件 / 状态                                         |
| -------------------------------------- | ------------------------------------------------------- |
| UserPromptSubmit                       | turn.started / thinking                                 |
| PreToolUse：Bash                       | command.started / running                               |
| PreToolUse：apply_patch                | file.change / editing                                   |
| 其他工具开始                           | tool.started / tool                                     |
| PermissionRequest                      | 记录审批候选；有实时状态时不单独判定 waiting            |
| waitingOnApproval / waitingOnUserInput | approval.requested / waiting                            |
| 异步问题卡片创建 / 后续用户消息        | waiting / 恢复当前工具活动或 thinking                   |
| 实时等待标记清空                       | 立即恢复当前活动，不必等待工具执行结束                  |
| 绑定线程的 runtime 状态为 idle         | thread.idle / idle；不猜测成功，迟到 Stop 仍可转为 done |
| PostToolUse                            | 更新工具活动；保留真正未完成的用户交互                  |
| SubagentStart / SubagentStop           | 保留审批/工具优先级；仍有子代理时 tool，否则 thinking   |
| PreCompact / PostCompact               | 按当前活动恢复，无工具时 thinking                       |
| Stop                                   | turn.completed / done                                   |
| Interrupt / SessionEnd                 | thread.idle / idle                                      |
| 本地 transcript 的显式整轮终止错误     | turn.failed / error                                     |
| 绑定 CLI 真实进程退出                  | thread.idle / idle，释放会话                            |

thinking 表示当前处理阶段，不读取内部推理。editing 表示工具开始，不保证写入成功。
固件使用问号落地动画与审批音，并在新的 `turn.completed` 时播放一次 iOS 确认“叮咚”。重复通知和历史重连快照不补播声音，见 [问号动画](permission-question-animation.md)、[审批提示音](approval-audio.md)与[Turn 完成音效](completion-audio.md)。
Stop 仅表示响应停止，不保证任务成功。CLI 没有托管搜索或逐字输出的完整 hook，
本来源不伪造 speaking/searching。命令非零退出不直接等同于整轮 error。

当前 Mac 上从已有 daemon 每 250ms 只读 `thread/read(includeTurns=false)`，
只使用绑定会话的状态；显式 idle 会清除遗留工具活动并显示空闲，但不冒充成功，随后到达的
Stop 仍可显示完成。不启动、恢复或接管会话，不响应审批/输入请求。
异步提问不一定设置阻塞等待标记，额外识别当前轮次的类型化问题卡片元数据和后续用户消息。
不解析问题/回答正文，也不靠时间推断用户已完成交互。历史回放追到文件末尾后才提交状态，避免旧问题闪现。

没有可读 Unix socket、会话不在该 daemon 中或连接失败时，回退 hooks 关联策略；
Windows 及旧版独立 CLI 当前使用此回退，可能需要等对应工具返回才能确认审批结束。
`doctor` 和 hooks `/health` 的 `interactionObserver`、`interactionSource` 会显示实际来源及降级状态。

回退时，审批优先使用调用 ID，缺少 ID 时用会话、轮次、工具和规范化输入的 SHA-256 摘要关联。
同名工具或不同输入不能解除另一条审批；相同输入的并行调用有歧义时保守保持等待。
无法关联的审批保持到轮次结束，不依据静默超时清除，也不替用户批准。

## 完成后的设备状态

新的实时 done 在设备上左眼眨一次，然后保持笑眼和已有头部目标，直到新事件或断线。
bridge 最近真实事件仍是 done，CLI 会话继续绑定；设备没有 5 秒自动切换 idle 的规则。
重复完成不会覆盖新状态，重连旧完成快照仍展示 done。见 [设计规范](design/expression-design.md)。

## 会话选择与意外退出

默认绑定首个提问或工具/审批活动会话。中断只关闭当前轮次，不释放会话。
正常 SessionEnd 释放绑定；错误后新的提问可接管未固定的会话。

Windows 自动恢复由 `shared/windows-process.mjs` 和 `hooks/cliExit.ts` 负责：

1. 通知脚本沿最多 16 层父进程寻找原生 codex.exe，解析参数排除 app-server/exec 等
   非交互客户端；这些已确认的非交互通知被忽略，无法识别的旧通知保留兼容行为。
2. 附带 PID 与 GetProcessTimes 创建时间。bridge 再校验身份和交互参数，持有只读进程句柄。
   句柄指向原进程，PID 重用不会把新进程当成旧 CLI。
3. 每 500ms 用 WaitForSingleObject 的零超时查询检查退出信号。
   确认退出后清理当前工具、审批、子代理与轮次，发布 idle 并释放绑定。
   迟到通知和旧进程的 SessionEnd 不能清除已恢复的新会话。

不会把“长时间没有事件”当成退出：长任务和等待审批可一直保持。
500ms 是检查周期，并非受系统调度影响之外的硬性响应上限。
不终止用户 CLI，不读取模型内容，不更改审批策略。

此适配器当前仅支持 Windows。原生参数读取使用 NtQueryInformationProcess 的
ProcessCommandLineInformation（class 60），它是版本相关适配，不能视为稳定 Codex API。
权限、原生运行库缺失、查询不支持、祖先已退出/超过深度等情况都会降级。
仅识别名为 codex.exe 的原生 CLI；保守排除非交互参数可能让同名文字的提示词无法识别。
未知来源不保证 CLI 专属，需时可使用固定会话 ID。

降级时保持绑定，`doctor` 显示 unidentified / unsupported / degraded，使用显式恢复：

```powershell
npm run session:reset
```

该命令校验预期会话和轮次，只释放当前绑定，不停止 CLI。固定会话环境变量
`AGENT_INDICATOR_HOOK_SESSION_ID` 仍生效；旧轮次不能重新抢占。
若身份通知在新 bridge 运行前已丢失，需下一次 CLI 提问/工具活动才能建立进程监听。

## 只读诊断

```powershell
npm run doctor
Invoke-RestMethod http://127.0.0.1:8788/health
Invoke-RestMethod http://127.0.0.1:8787/health
```

诊断输出服务来源、候选 IPv4、客户端数、最新事件、绑定与两类监听器状态。
interactionObserver 显示 reading 时表示实时交互读取正常，waitingForUser 才是当前有效等待状态；
pendingApprovals 是未配对的 hook 记录数，不能单独判断是否还需要用户操作。
cliObserver 显示 unbound（待活动）、watching（进程已验证）、unidentified、unsupported
或 degraded。terminalObserver 单独描述 transcript 错误补充监听。

客户端数不含设备身份，不能区分浏览器和机器人，也不能证明 LCD 已绘制。
bridge 每 30 秒 ping，未回应连接通常在 30–60 秒清理。
固件 Wi-Fi 每 15 秒重试，WebSocket 每 3 秒重连；连接失效显示 offline。
使用回环 HOST 时机器人无法访问；状态端口和 hooks 端口须为不同的 1–65535 整数。
更改 hooks 端口后，CLI 终端须设置同样的 AGENT_INDICATOR_HOOK_PORT。

## 终止错误补充监听

官方没有可靠的整轮错误 hook。本地 watcher 增量读取当前绑定会话的 transcript，
只接受对应 turn_id 的显式终止错误，不把重试、工具输出或自然语言当成失败。
已完成但随后记录明确错误的同一轮次可改为 error；不会覆盖中断或新的轮次。
文件缺失/有歧义/过大/读取失败时由诊断报告，不猜测结果。

该 transcript 格式是版本适配，不是稳定公共协议；更换 Codex 后需核对。
error 不因静默超时退回；新任务或 CLI 真实退出才能改变它。

## 安装与采集

`npm run hooks:install` 合并项目 .codex/hooks.json 并备份变化，保留无关处理器。
在 CLI 的 /hooks 审核信任。定义包含 Node 和通知脚本的绝对路径，换电脑后重新生成，
不要直接复制旧配置。移动项目或更换 Node 路径后检查旧条目；安装器只匹配当前命令，
旧路径条目需要从原位置卸载或人工移除。用户级安装使用 --global，不能同时保留两份。
卸载使用 --uninstall，用户级卸载加 --global。

用户级文件位于 `CODEX_HOME/hooks.json`，未设置 `CODEX_HOME` 时位于用户目录的 `.codex/hooks.json`。
项目级仅覆盖对应项目，用户级可接收其他项目 CLI 的通知。安装范围、信任和会话绑定
均会影响机器人是否响应。

`AGENT_INDICATOR_DEBUG_EVENTS=1` 启用脱敏逐事件诊断。
`npm run events:capture -- 60` 采集统一流。
`npm run stability -- --minutes 720` 每 5 秒只读采样，电脑须保持唤醒；
只有完整 summary 和实际连续时长能证明 12 小时跑完，短测不能代替。

参考：[官方 Codex Hooks](https://learn.chatgpt.com/docs/hooks)、
[GetProcessTimes](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes)、
[WaitForSingleObject](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-waitforsingleobject)。
