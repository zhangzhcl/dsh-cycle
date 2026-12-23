# dsh-pi

pi 风格的 DeepSeek Harness：一个两层 turn/step 循环的 agent driver，加一套 pi 风格的工具定义与可见工具集收窄。
本目录是独立仓库，放在上游 `deepseek-harness` checkout 内但不进入上游的 git 和 pnpm workspace；
上游更新时只需 `pnpm install` + `build`，通过 `pnpm verify` 即无需改代码。

## 目录

| 路径 | 作用 |
|---|---|
| `packages/agent-loop-pi/` | 方案 A driver：实现 `Agent` 与 `AgentFactory`，注册到 `ctx.agents.setFactory()` |
| `packages/tool-kit/` | `defineSimpleTool()` 与按 agent 的可见工具 `deny` / `allow` |
| `packages/llm-mock-tools/` | 仅开发用：无 key 的 mock 模型路由，第一次调用发一个 `read` 工具调用 |
| `bundle/` | `@dsh-pi/bundle`：可安装的分发单元，`dsh.bundle.patch` 指向 patch |
| `profile/pi.cordis.yml` | 开发用 overlay（`--patch`），替换 loop、禁用工具包、插入插件 |
| `profile/smoke.cordis.yml` | 仅开发用：把默认模型路由到 mock，配合 `pnpm smoke` |
| `scripts/dev.mjs` | 从上游目录启动 `dsh`，自动带上 overlay |
| `scripts/verify.mjs` | 上游同步后的兼容性检查：typecheck + `--dump-config` 核对插件树 |
| `scripts/smoke.mjs` | 无 key 端到端冒烟：headless 跑一轮含工具调用的完整 turn |

## 依赖如何对齐上游

所有 `@deepseek-ai/dsh-*` 与 `@deepseek-ai/cordis` 都是 `link:` 到上游的 `packages/*`、`vendor/*`。
上游包的 `exports` 指向 `lib/`，所以上游执行过 `pnpm run build:artifacts` 后这里直接可用，版本天然一致。
`link:` 到与宿主相同的目录保证 Cordis 是同一个模块实例。

## 日常开发

```sh
# 终端 1：编译自己的包（tsc -b -w 产出 lib/）
cd dsh-pi && pnpm run watch

# 终端 2：启动上游启动器，带 overlay
cd dsh-pi && pnpm dev                       # dsh web --patch profile/pi.cordis.yml
pnpm dev -- --profile headless "task"       # 其他 profile 同理
```

`dsh-hmr` 的默认监视根是启动目录（上游根），`dsh-pi/packages/*/lib` 在范围内，重编译后插件自动替换。

## 跟随上游

```sh
cd deepseek-harness
git fetch --tags && git checkout dsh-v<版本>   # 或 git pull
pnpm install --frozen-lockfile
pnpm run build:artifacts

cd dsh-pi
pnpm install                                   # link: 不需要改版本号
pnpm verify                                    # tsc -b + --dump-config 核对
pnpm smoke                                     # 无 key 跑一轮完整 turn
```

`verify` 通过即表示不需要改代码。需要改代码只有一种情况：driver 依赖的 seam 接口变了，
`verify` 的 typecheck 会直接指出；`--dump-config` 若报某个 patch id 不存在，说明上游重命名了该行。

注意：上游目录永远 `git clean -fd`，不要带 `-x`，否则会把本目录一起删掉。本目录通过上游
`.git/info/exclude` 排除，上游 `git status` 保持干净。

## 分发

`bundle/` 里的 `@dsh-pi/bundle` 是安装单元：patch 用包名引用两个插件，`dependencies` 带上它们。
用户在 Web 或 Desktop 的 Plugins 页安装（npm / git / 本地目录）后启用即可，不需要重新打包 Desktop。
发布前把 `workspace:*` 解析为版本号由 pnpm 发布流程完成。

## driver 做了什么、没做什么

已实现并通过冒烟：

- `AgentFactory.start`：`create` / `resume` / `data` 三种来源，Session 准备、scope、registry 进入与发布、`agent/created` 串行监听
- 持久 inbox：`followup` / `steer` / `inject` / `wake` / `cancel`，`agent/inbox/spliced` 投影
- 两层循环：`turn/start` -> 认领输入 -> `agent/pre-step` -> `step/start` -> 系统提示与工具 schema -> `request/header` -> 模型流 -> `assistant/message` 或 `assistant/attempt` -> `ctx.tools.execute()` -> `step/end` -> `agent/turn-stopping` -> `turn/end`
- 取消语义：已流出的文本作为 interrupted `assistant/message` 保留
- 失败 step 补齐缺失的 `tool/result`
- 压缩后重建 system head、`request/context`、工具增减的 `developer/message`

与上游默认 loop 的差异：

- 不派发已弃用的 `agent/request` waterfall
- `maxParallelToolCalls` 是普通配置项，不是 volatile
- 服务 key 为 `agentLoopPi`，不占用上游的 `agentLoop`

`inbox.ts`、`assistant-stream.ts`、`runtime-context.ts` 从上游 `packages/core/agent-loop/src` 移植，
因为上游没有把它们作为公共 API 导出；它们是下游 UI、fork、resume 依赖的持久协议。

尚未覆盖：fork / resume 的专项测试、compaction 触发、subagent 完成通知经 inbox 唤醒、
用上游 `snapshots/session` 录制做回放对照。
