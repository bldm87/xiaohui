# Changelog

## 0.12.0

- 自己按真实上下文压一刀：每轮结束（`turn/end`）看账行里的真实 `ctx`（provider 报的 input+hit），
  超过 `DSH_DESK_COMPACT_AT`（默认 420000）就调 `ctx.compaction.compactNow()` 压一次；`0` 关掉
- 为什么不用宿主的自动压缩：web-app 这一层把 host 的 `compaction-basic` 设成 `disabled`，
  真正生效的实例在 agent preset 里，profile patch 改的那条是死行；而且它判压力用的是
  `tokenMeter` 的估算（字符数/4），中文会被低估，实测 1.68M 字符 ≈ 419k 估算 vs 472k 真实
- 为什么挑轮末：`compactNow` 只对空闲会话成立（轮中调用抛 `busy`），轮末正好是任务边界，
  不会把没干完的活掐断
- 新增纯函数 `shouldAutoCompact(stats, limit, minCalls)`：起手 20 步内不压，避免刚开局就动刀

## 0.11.0

- 账行不再重载归零：开局把宿主自己写的会话日志（`~/.dsh/sessions/<ws>/<会话>/session.v4.jsonl.zstd`）整份读进来当基线，之后只累加内存增量。8 万写成 2 千这种事不会再发生
- 新增 `lib/logfeed.js`：多帧 zstd 解压 + 事件扫描（用量、工具分布、读过的文件、单次最大输出、压缩次数）
- `desk done` 现在写回档：`archive/<日期>-<任务>.md`，账全部来自日志，不靠回忆
- 新增测评（`lib/review.js`）：手边哪件真读了（白上）、读了什么不在台面上的（漏件）、单次输出是否过大、压过几次
- 新增教训表 `lessons.json` + `desk lesson add "<情形词>" "<做法>" "<证据>"`；`desk fork` 把匹配的教训带进读单（最多 3 条，占预算）；一条都不命中时补最近一条并标「← 上次的」——换个说法也得想起来
- 新增 `desk cost`：把这次的钱拆成漏/命/出三段（+ 每步均价、上下文末值、压缩次数），数字全部来自会话日志
- 新增 `desk at <路径,路径>`：手边三件以前只能手改 state.json
- `desk fork` 把这次真上了哪些件写进 state（`fork.files`），`desk done` 才有东西可对照组「上了 vs 真读了」
- 回档文件名带时分（同一天同名任务不再互相覆盖）；路径比对走 `realpathSync`——台面用 `~/.dsh-desk` junction、日志记的是 `E:\dsh-mem`，不解析就永远对不上
- `workbench-assemble` skill 改成闭环：上桌带教训 → 干完量证据（`desk done`）→ 只把站得住的写成教训；SKILL.md 本身只在流程错了时才改

## 0.10.0

- 台面加「账」：本会话步数 / 估算费用（按 deepseek-flash 官方价，自动分闲时高峰）/ 上下文大小 / 缓存命中率
- 超阈值提醒：上下文 > 30 万提示 `/compact` 或开新会话；单次工具输出 > 8k 字提示用 `offset/limit`、`grep` 加 `include`
- 计量来自 `assistant/message.data.usage`，工具体积来自 `tool/result`，全部内存累计（重载清零）

## 0.9.1

- 修：`user/message` 只认真人说的（`source.kind === 'user'`），runtime-context / skill-catalog / time-context / user-approval 这些注入不再被当成"上一轮用户说了什么"
- 兜底：以 `<system-reminder>` 开头的文本也不收

## 0.9.0

- 新增装配器：`desk assemble <工具列表>` 写 `assemble.json`，按任务收窄工具面（`agent.ctx.tools.restrict({ allow })`）
- 收窄在 agent 创建、插件挂载、每轮开头生效；名字写错就放行并记日志（不会锁死）
- 台面多一行「工具面：…」；`desk assemble all` 一键放开

## 0.8.0

- 每轮结束自动写回「上一轮」（用户说了什么 → 回了什么），台面不用手写这一行
- journal 每行补 `tools`（工具名 + 估算字符数），点评有据可查
- 新增 `desk fork "<任务>"`：按 `forklifts.json` 算读单和预算，装满就停，砍掉的记 `skipped`
- 新增 `desk done [一句话]`：归位，清空任务字段
- 台面加一行「拼装」提醒（开工前先挑件）

## 0.7.2

- 新增自动入库：每轮 `turn/end` 把「用户说了什么 / 回复开头」抄进 `journal/YYYY-MM-DD.jsonl`
- 子 agent 的轮次不入库
- 新增 `lib/journal.js`（`clip` / `textOf` / `appendJournal`），带 4 条测试

## 0.7.1

- 子 agent 不注入台面（按 `agent.session.header.origin`）
- 会话首次出现时自动把默认 `state.json` 复制到 `state/<sessionId>.json`，多会话不再抢同一张桌子
- 挂载时生成 `desk.cmd` / `desk` 包装，优先用 DSH 自带的 node，不需要 npm
- 台面里显示可执行的「记已读」命令

## 0.7.0

- 已读清单（`desk read`）
- 30 分钟过期提醒
- `desk` CLI（status / read / stop / next / touch）

## 0.6.0

- 默认目录改为 `~/.dsh-desk`
- 纯逻辑拆到 `lib/desk.js`，可单测
- 可跨平台

## 0.5.0

- 按会话取 `state/<sessionId>.json`，多会话不再互相覆盖

## 0.4.0

- 改用 `ctx.systemPrompt.section()`，每个模型步骤现读 state——新会话第一轮就有台面，且不改请求形状

## 0.3.0

- 尝试在 `turn/end` 注入（事件名挂错，永不触发）

## 0.2.0

- 尝试在 `agent/created` 时注入（首轮 model 请求 TRANSPORT 失败）

## 0.1.0

- 首版：`agent.inject("字符串")` 签名错，静默无效果
