# dsh-cycle

pi 风格的 DeepSeek Harness：一个两层 turn/step 循环的 agent driver，加一套 pi 风格的工具定义与可见工具集收窄。
本目录是独立仓库，放在上游 `deepseek-harness` checkout 内但不进入上游的 git 和 pnpm workspace；
上游更新时只需 `pnpm install` + `build`，通过 `pnpm verify` 即无需改代码。

## 目录

| 路径 | 作用 |
|---|---|
| `packages/agent-loop/` | 方案 A driver：实现 `Agent` 与 `AgentFactory`，注册到 `ctx.agents.setFactory()` |
| `packages/tool-kit/` | `defineSimpleTool()` 与按 agent 的可见工具 `deny` / `allow` |
| `packages/llm-mock-tools/` | 仅开发用：无 key 的 mock 模型路由，第一次调用发一个 `read` 工具调用 |
| `bundle/` | `@dsh-cycle/bundle`：可安装的分发单元，`dsh.bundle.patch` 指向 patch |
| `profile/cycle.cordis.yml` | 开发用 overlay（`--patch`），替换 loop、禁用工具包、插入插件 |
| `profile/smoke.cordis.yml` | 仅开发用：把默认模型路由到 mock，配合 `pnpm smoke` |
| `scripts/dev.mjs` | 从上游目录启动 `dsh`，自动带上 overlay |
| `scripts/verify.mjs` | 上游同步后的兼容性检查：typecheck（含测试）+ `--dump-config` 核对插件树；`pnpm verify` 再接单元测试与冒烟 |
| `scripts/smoke.mjs` | 无 key 端到端冒烟：headless 跑一轮含工具调用的完整 turn |
| `scripts/replay.mjs` | 兼容性 oracle：同一录制场景分别用上游 driver 和本 driver 回放，逐角色对比持久化事件序列 |
| `profile/loop-only.cordis.yml` | 仅替换 driver 的 overlay，供 oracle 隔离工具集改动 |
| `packages/*/tests/*.spec.ts` | `node:test` 行为测试（driver 11 项、tool-kit 6 项） |

## 依赖如何对齐上游

所有 `@deepseek-ai/dsh-*` 与 `@deepseek-ai/cordis` 都是 `link:` 到上游的 `packages/*`、`vendor/*`。
上游包的 `exports` 指向 `lib/`，所以上游执行过 `pnpm run build:artifacts` 后这里直接可用，版本天然一致。
`link:` 到与宿主相同的目录保证 Cordis 是同一个模块实例。

## 日常开发

`pnpm dev` 和 `install:overlay` 默认使用独立的 `DSH_HOME=~/.dsh-dev`（可用环境变量覆盖）。原因：已安装的 Desktop 或 npm 版 dsh 与源码构建共享 `~/.dsh` 的产品数据，而 `workspace`、`schedule` 等存储域带版本号，旧版本应用会拒绝新版本改写后的文件（例如 Desktop 0.3.0-rc.3 读不了 0.4.0-alpha.1 写出的 `storages/workspace.json` v3）。首次使用时把旧 home 里的 `profiles/web/cordis.patch.yml`（模型路由配置）和 `.credentials.yaml` 复制到 `~/.dsh-dev` 对应位置即可。

```sh
# 终端 1：编译自己的包（tsc -b -w 产出 lib/）
cd dsh-cycle && pnpm run watch

# 终端 2：启动上游启动器，带 overlay
cd dsh-cycle && pnpm dev                       # dsh web --patch profile/cycle.cordis.yml
pnpm dev -- web --no-open                   # 自动把 --patch 放在子命令之后
pnpm dev -- --profile headless "task"       # 其他 profile 同理
```

`dsh-hmr` 的默认监视根是启动目录（上游根），`dsh-cycle/packages/*/lib` 在范围内，重编译后插件自动替换。

### 怎么确认现在跑的是哪个 driver

| 方法 | 操作 | 看到什么即是 dsh-cycle |
|---|---|---|
| 启动标记 | 任意方式启动后看 stderr | 一行 `dsh-cycle: agent-loop <版本> active (maxParallelToolCalls=N)`；上游 driver 没有任何对应输出 |
| 组合树 | `pnpm dev -- web --dump-config`，或对任意启动命令加 `--dump-config` | `- id: agent-loop` 带 `disabled: true`，且存在 `- id: agent-loop-cycle`，行注释标 `patched by ...cycle.cordis.yml` |
| Web 界面 | Settings -> Plugins | `@deepseek-ai/dsh-agent-loop` 显示禁用，`agent-loop-cycle` 显示已激活 |
| 进程参数 | 任务管理器或 `Get-CimInstance Win32_Process` 看 dsh 进程命令行 | 含 `--patch ...cycle.cordis.yml` |

会话日志无法区分：两个 driver 写出的事件序列按设计完全一致（oracle 的判据）。

### 命令一览

| 目的 | 命令 | DSH_HOME |
|---|---|---|
| dsh-cycle 开发启动（构建 + 启动） | `dsh-cycle` 目录下 `pnpm dev` | 默认 `~/.dsh-dev` |
| dsh-cycle 其他 profile | `pnpm dev -- --profile headless "task"` | 默认 `~/.dsh-dev` |
| 上游原版从源码启动 | 上游根目录 `$env:DSH_HOME="$env:USERPROFILE.dsh-dev"; pnpm dsh web` | 显式指定，避免写 `~/.dsh` |
| 桌面版 | 开始菜单 DeepSeek Harness | `~/.dsh`，永远是上游 driver，dsh-cycle 未安装进去 |

## 跟随上游

```sh
cd deepseek-harness
git fetch --tags && git checkout dsh-v<版本>   # 或 git pull
pnpm install --frozen-lockfile
pnpm run build:artifacts

cd dsh-cycle
pnpm install                                   # link: 不需要改版本号
pnpm verify                                    # typecheck + 组合树核对 + 单元测试 + 冒烟
pnpm oracle                                    # 录制回放对照上游 driver（约 15 分钟）
```

`verify` 通过即表示不需要改代码；`oracle` 通过表示本 driver 与同版本上游 driver 在录制场景上产出完全一致的事件序列。需要改代码只有一种情况：driver 依赖的 seam 接口变了，`verify` 的 typecheck 会直接指出；`--dump-config` 若报某个 patch id 不存在，说明上游重命名了该行。

注意：上游目录永远 `git clean -fd`，不要带 `-x`，否则会把本目录一起删掉。本目录通过上游
`.git/info/exclude` 排除，上游 `git status` 保持干净。

## 打包与分发

发布三个包：`@dsh-cycle/agent-loop`、`@dsh-cycle/tool-kit`、`@dsh-cycle/bundle`。`bundle` 是安装单元，patch 用包名引用两个插件，`dependencies` 带上它们，`pnpm pack` / `pnpm publish` 会把 `workspace:*` 替换成具体版本（已用 `pnpm pack` 验证）。

运行时依赖的解析方式（上游设计，已核对 `packages/boot/app-boot/src/plugin-compatibility.ts` 与 profile resolution note）：

- profile 的 `pnpm-workspace.yaml` 里 `autoInstallPeers: false`，安装 bundle 时不会去 npm 拉 `@deepseek-ai/dsh-*`
- profile 内对 `peerDependencies` 里声明的 `@deepseek-ai/dsh-*` 名称，由 `$DSH_HOME/profiles/node_modules/<package>` 的拦截层解析到**正在运行的 dsh 安装自带的副本**，所以版本天然等于运行中的 dsh，不需要上游包发到 npm
- `engines.dsh`（已声明为 `>=0.4.0-alpha.1 <0.5.0-0`）由 app-boot 预检：运行中的 dsh 不在范围内会在启动时给出结构化警告，用户可用 `dsh plugin allow-version` 显式豁免。每次用 `pnpm oracle` 验证通过后，把范围随新版本一起更新

用户侧安装（Web / CLI / Desktop 同一渠道）：

```sh
npx @deepseek-ai/dsh plugin install @dsh-cycle/bundle      # 或 dsh plugin add；也接受 git 地址、本地目录
npx @deepseek-ai/dsh web                                   # Plugins 页启用 bundle 后启动
```

Desktop 不需要重新打包：官方 Desktop 的 Plugins 页用同一套 plugin manager，安装后启用并重启即可；Desktop 升级保留 profile 内已安装的 bundle。需要“装上就是本 driver”的品牌安装包时，才需要浅 fork `apps/desktop` 与 `packages/util/official-bundles`，并满足 Windows 签名要求。

## 测试与 oracle

- `pnpm test`（`node --test`，经 tsx 加载测试文件，被测代码走构建产物 `lib/`）
  - driver（11 项）：单轮文本事件序列、工具往返与下一次请求可见结果、steer 在下一个 step 边界进入、followup 开启第二轮、取消保留已流出文本并以 `aborted` 结束、`agent/pre-step` 拒绝时以 `blocked` 关闭、已弃用的 `agent/request` 监听器可调 controls 但不可换模型路由、模型失败以 `error` 结束并记 `assistant/attempt`、JSONL 持久化后 resume 续写并保持轮次编号、dispose 下线 agent、在轮次边界 fork 后继承历史并继续轮次编号
  - tool-kit：`defineSimpleTool` 的定义/执行/渲染/并发/超时/`isError`/参数校验，`jsonSchema()` 转换与拒绝，`ToolKit` 对 agent 隐藏 deny 工具且模型请求的 tools 不含它
- `pnpm smoke`：真实 `dsh --profile headless` + mock 路由，完成含工具调用的两步 turn
- `pnpm oracle`：取 `snapshots/session` 的录制场景，用 `dsh-llm-replay` 分别驱动上游 driver 与本 driver，比较两者产出的会话日志。默认 26 个场景、31 个会话角色，逐角色比较父会话与子代理会话，结果为事件类型序列**完全一致**、轮次结束原因一致、结构不变量成立。覆盖：基础 turn 与工具往返、压缩恢复、子代理（多子、preset、模型失败、max-tokens 截断、深度限制）、上下文注入（agent instructions 预算、Claude Code / Codex 风格 hooks 的 prompt-submit 与 post-tool 注入、host 命名上下文、重复工具提醒、skill 加载、todo 提醒）、工具调用（审批 justification、deferred tools、全部 deferred、PTC 模式）。oracle 使用 `profile/loop-only.cordis.yml`（只替换 driver），以隔离 `cycle.cordis.yml` 里的工具集改动；约 15 分钟

测试通过 `lib/` 加载被测代码，所以 `pnpm test` 依赖先前的 `tsc -b`（`pnpm verify` 已包含）。原因是 Cordis 的 `FiberState` 是 `const enum`，只能由 `tsc` 内联，经 tsx 直接加载 `src/` 会保留运行时导入而失败。
## driver 做了什么、没做什么

已实现并通过单元测试、冒烟与回放 oracle：

- `AgentFactory.start`：`create` / `resume` / `data` 三种来源，Session 准备、scope、registry 进入与发布、`agent/created` 串行监听
- 持久 inbox：`followup` / `steer` / `inject` / `wake` / `cancel`，`agent/inbox/spliced` 投影
- 两层循环：`turn/start` -> 认领输入 -> `agent/pre-step` -> `step/start` -> 系统提示与工具 schema -> `request/header` -> 模型流 -> `assistant/message` 或 `assistant/attempt` -> `ctx.tools.execute()` -> `step/end` -> `agent/turn-stopping` -> `turn/end`
- 取消语义：已流出的文本作为 interrupted `assistant/message` 保留
- 失败 step 补齐缺失的 `tool/result`
- 压缩后重建 system head、`request/context`、工具增减的 `developer/message`

与上游默认 loop 的差异：

- `maxParallelToolCalls` 是普通配置项，不是 volatile（上游 Settings 的 agent loop 页编辑的是已禁用的上游行，要改请改 overlay）
- 服务 key 为 `agentLoopCycle`，不占用上游的 `agentLoop`

其余逐行对齐，包括已弃用但仍有监听者的 `agent/request` waterfall（例如 experimental 的 timeline 插件）。

`inbox.ts`、`assistant-stream.ts`、`runtime-context.ts` 从上游 `packages/core/agent-loop/src` 移植，
因为上游没有把它们作为公共 API 导出；它们是下游 UI、fork、resume 依赖的持久协议。

尚未覆盖：带 `workspace.setup` 的录制场景（需要上游测试文件里的工作区准备逻辑）、
Desktop / Web 界面下的人工验证、`bundle` 经 Plugins 页安装的分发验证。
