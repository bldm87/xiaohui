# dsh-desk-inject

把「台面」放进系统提示词：**记忆在硬盘上，注意力只有一屏。**

```
【你的台面】（硬盘上的指针，不是记忆）
会话：session-84f2b769-…
做什么：dsh-desk-inject 插件：从跑通到上架
停在哪：v0.5 通了，按会话取 state
下一步：打包、测试、上架
卡在哪：只在 Windows 这台机验过
手边：
  …/lib/index.js
  …/README.md
写回：~/.dsh-desk/state/<sessionId>.json
```

## 解决什么问题

会话一长、一换，agent 就"失忆"——因为它把记忆放在上下文里，压缩一次就丢。

这个插件把"这一轮手边有什么"变成**硬盘上的指针**，每个模型步骤重新读一次：

- 记忆不随会话变长而膨胀
- 换会话不用重讲一遍（新会话第一次看到的就是停在哪）
- 每个会话有自己的 state，互不覆盖
- 台面里写着「写回」路径，agent 知道该更新哪个文件

## 安装

```
dsh plugin add <本目录或仓库地址>
```

或在 DSH 里：**Plugins → Add plugin**，填本目录。

## 状态文件

```
~/.dsh-desk/state.json               默认（所有会话都看得到）
~/.dsh-desk/state/<sessionId>.json   这个会话自己的（优先）
```

取用顺序：先找本会话的；没有、或文件坏了，退回默认。

## 闭环怎么转

```
注入      每个 step 现读 state，把台面放进系统提示词
取         按「手边」的路径去读，不凭记忆
叉车       desk fork "<任务>"  →  先算这次读哪几份、各多少字（装满就停）
记已读     desk read <路径>  →  下一轮台面出现「已读（别重读）」
写回       desk stop/next <文本>  →  下一轮台面就是新的
自动写回   每轮结束自动记「上一轮：用户说了什么 → 回了什么」，不用手写
防过期     30 分钟没动，台面里出现 ⚠ 提醒
归位       desk done "<一句话>"  →  清空台面，留一句"上一件是什么"
```

`desk` 是这个包带的命令（`npx desk` / `node lib/desk-cli.js`）：

| 命令 | 作用 |
|---|---|
| `desk status` | 看当前台面 |
| `desk read <路径>` | 记一笔"读过了"（去重、留最近 20 条） |
| `desk stop <文本>` | 改"停在哪" |
| `desk next <文本>` | 改"下一步" |
| `desk at <路径,路径>` | 换"手边"那几件（最多 3 条） |
| `desk fork <任务文本>` | 叉车：按 `forklifts.json` 算读单和预算，并带出匹配的教训 |
| `desk done [一句话]` | 归位：写回档、打印测评、清空任务字段 |
| `desk cost` | 这个会话的钱拆开看：漏 / 命 / 出 三段、每步均价、压缩次数 |
| `desk lesson add "<情形词>" "<做法>" [证据]` | 存一条教训 |
| `desk lesson list` | 看教训表 |
| `desk touch` | 只打时间戳（表示台面还新鲜） |

插件挂载时会在台面目录生成可直接运行的 `desk.cmd`（Windows）/ `desk`（其他平台）：
它优先用 DSH 自带的 node（`DSH_NODE_EXECUTABLE`），没有才退回 PATH 里的 `node`——
所以不用先 `npm install`，也不用把 npm 全局 bin 加进 PATH。

会话用 `DSH_DESK_SESSION=<sessionId>` 指定；不给就写默认的 `state.json`。

## 叉车（读预算）

`desk fork "<任务>"` 读 `~/.dsh-desk/forklifts.json`（没有就写一份默认的），
按任务里的词决定上哪几件，按 `max_chars` 和总 `budget` 装货，装不下就记 `skipped`：

```
【叉车】cue=always,code  预算 6000 字  实读 3800 字
  + state    300/300 字  …\state.json
  + plan    1200/1200 字  …\plan\current.yaml
  + style    900/900 字  …\style\implement.md
  - style    （预算满了，400 字）
```

配置长这样（`targets` 是"任务里的词 → 要动的那个文件"）：

```json
{
  "budget": 6000,
  "targets": { "台面": "C:/.../lib/index.js" },
  "forklifts": [
    { "id": "state", "when": "always", "source": "state.json", "max_chars": 800, "priority": 100 },
    { "id": "target", "when": "code", "source": "target", "max_chars": 6000, "priority": 92 }
  ]
}
```

`when` 可选 `always` / `code` / `data`；分越高越先装。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DSH_DESK_HOME` | `~/.dsh-desk` | 台面根目录 |
| `DSH_DESK_LOG` | `<HOME>/inject.log` | 注入日志 |

## 为什么用 `systemPrompt.section` 而不是 `agent.inject`

| 做法 | 结果 |
|---|---|
| `agent.inject()` | 进收件箱，下一次 admitted step 才领取——新会话第一轮必然没有 |
| `agent/created` 时注入 | 首次请求可能带着半成品状态出去（实测 TRANSPORT 失败） |
| `agent.ctx.on('turn/end')` | `turn/end` 是 session 事件，挂在 agent 上永不触发 |
| `ctx.systemPrompt.section({ text: fn })` | **每个 step 组装一次，fn 现读文件**——第一轮就有，且永远是新的 |

## 测试

```
npm test     # node --test：50 条（会话优先/退回/坏文件/渲染/已读/过期/写回/归位/叉车/装配/回填/测评/教训）
```

## 自动入库

每轮结束（`turn/end`）把这一轮的「用户说了什么 / 回复开头 / 用了哪些工具、各多大」
抄一行进 `~/.dsh-desk/journal/YYYY-MM-DD.jsonl`：只记不判、不进上下文、不改行为。
子 agent 的轮次不记。台面告诉你停在哪，仓库告诉你发生过什么——叉车以后从这里搬货。

## 账（每步）

台面里多一行：

```
账：本会话 100 步 · ¥4.80（峰） · 上下文 450k · 命中 98%
```

- 数据来自每个 `assistant/message` 的 `usage`（未命中/命中/输出），按 deepseek-flash 官方价算钱，
  工作日 9–12、14–18 自动按高峰价。
- 上下文 = 最近一次请求的 未命中 + 命中；超过 30 万会多一行 `⚠ 该 compact 了`。
- 单次工具输出超过 8k 字，会提示下次 `read` 用 `offset/limit`、`grep` 加 `include`。
- 计数在内存里累加，但**开局会从会话日志回填**（见下节），所以重载/重启不会归零。
- `desk cost` 把同一个账拆得更细：漏 / 命 / 出 三段各花了多少、每步均价、压缩次数。

## 账不会归零：从会话日志回填

插件的计量在内存里，一开始的版本一重载就归零——台面写「2 步 · ¥0.01」，实际已经花了 ¥4。
现在每步渲染前先把宿主自己写的会话日志当基线读一遍：

```
~/.dsh/sessions/<workspace>/<会话>/session.v4.jsonl.zstd
```

多帧 zstd（按魔数 `28 B5 2F FD` 分帧），解出事件后累计 `assistant/message` 与 `compaction/summary`
的 `usage`，并统计工具分布、读过的文件、单次最大输出。每个会话只回填一次，之后只加增量。

实测：重载后台面直接写出「427 步 · 上下文 393k」，与日志算出来的真账一致。

## 回档、测评、教训（v0.11.0）

「干完了记得复盘」这件事，靠回忆是靠不住的。所以 `desk done` 改成**量证据**：

```
$ desk done "desk cost 上线"
台面已归位：desk cost 上线
回档：~/.dsh-desk/archive/2026-12-12-1818-….md
账：396 步 · ¥4.57 · 手边真用 2/2 件
测评：
  · 漏件：6 份真读了但没在台面上（index.js、inject.log、README.md）——挑一份进件库
  · 大输出：单次 42k 字——read 大文件用 offset/limit，grep 加 include
```

回档是一份 Markdown（做了什么 / 账 / 工具分布 / 台面准不准 / 测评 / 下次第一步），全部数字来自日志。
文件名带时分，同一天同名任务不会互相覆盖。

测评只判三件能机器判的事：

| 判什么 | 依据 | 说明 |
|---|---|---|
| **白上** | 台面「手边」里的件，日志里没读过 | 下次别放，或该降权 |
| **漏件** | 读了、但既不在手边也不在叉车读单里 | 件库该补这一条 |
| **大输出** | 单次 `tool/result` 超过 8k 字 | 读法要改（`offset/limit`、`grep include`） |

路径比对走 `realpathSync`：台面目录常是 junction/软链，日志记的是真实路径，不解析永远对不上；
只认 `read/write/edit` 这类碰文件的工具，`grep` 的 `path` 是搜索根，不算"读过"。

**优化落在教训上，不落在流程上**：

```
$ desk lesson add "插件,重载" "改完用 bundle 名 remove、目录路径 install，再看日志确认版本行" "set_plugin 报 unaddressable"
```

教训存 `~/.dsh-desk/lessons.json`。下次 `desk fork "<任务>"` 时按任务里的词匹配带出来（最多 3 条，占预算）；
一条都不命中就补最近一条，标 `← 上次的`——换个说法也得想起来。

所以闭环是：**上桌带教训 → 干完量证据 → 教训更准**。`workbench-assemble` 那种 skill 只在
「流程本身错了」时才改；平时改的是教训。

## 工具面（装配器）

按任务把工具面收窄：只留这次要用的工具，其余从模型可见的 schema 里拿掉。

```
desk assemble                    # 看当前
desk assemble read,write,edit    # 只开这几件（下一轮开头生效）
desk assemble all                # 放开
```

写的是 `~/.dsh-desk/assemble.json`，插件在 agent 创建、插件挂载、每轮开头各读一次，
用 `agent.ctx.tools.restrict({ allow })` 收窄。名字写错会**放行**并记日志（`assemble 失败（放行）`），
不会让你干不了活。台账面里会出现一行「工具面：read、write…」。

**保底规则**：`allow` 里必须写 `read` 和 `write`（至少 `write`）。收窄生效后没有任何内部通道能改回
`all`，只能关插件或重启——这两个工具就是留给"从里面把自己救出来"的。

实测（2026-12-12）：收到 `read,write,edit` 后，会话里的技能目录清空、`pwsh`/`subagent`/`web_search`
全部消失；把 `assemble.json` 改回 `all` 后，下一轮开头自动解除，工具全回来。

## 改完代码怎么重载

不用 remove+install（那会跑 pnpm）。在 Plugins 里把它关掉再打开即可：

```
plugin_manager set_plugin  target=include:dsh-desk-inject  enabled=false
plugin_manager set_plugin  target=include:dsh-desk-inject  enabled=true
```

日志里会再出现一行「已挂 systemPrompt.section（v…）」，就是重挂上了。

## 已知限制

- 只在 Windows + DSH Desktop 4.x 上验过
- 子 agent（委派出来的）不注入台面，主会话和子会话互不干扰
- 会话第一次出现时会把默认 `state.json` 复制一份到 `state/<sessionId>.json`，之后各写各的
- 写回仍要 agent 或人触发（`desk stop/next` 便宜，但没人是自动的）
- **只负责"推台面"，不负责"决定取什么"**——路由/检索不在本插件里
- section 变化会让前缀缓存失效；所以只有 state 真变了才变一次

## License

MIT
