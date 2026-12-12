# v0.7.2 — 台面：记忆在硬盘上，注意力只有一屏

这是一个给 DeepSeek Harness 的小插件：把"这一轮手边有什么"变成硬盘上的五行指针，
每个模型步骤现读一次，塞进系统提示词。

## 这版能干什么

- **台面常驻**：每个模型步骤注入一次，不是收件箱排队——新会话第一轮就有。
- **按会话**：`state/<sessionId>.json`，会话第一次出现时自动从默认 `state.json` 克隆，多会话互不覆盖。
- **已读清单 + 过期提醒**：读过的文件记一笔，同一任务别重读；30 分钟没更新，台面自己提醒。
- **`desk` 命令**：`status / read / stop / next / touch`。挂载时自动生成 `desk.cmd`（Windows）/ `desk`，优先用 DSH 自带的 node——不用装 npm、不用配 PATH。
- **自动入库**：每轮 `turn/end` 把「用户说了什么 / 回复开头」抄进 `journal/YYYY-MM-DD.jsonl`。只记不判、不进上下文，子 agent 不记。

## 验证过的

- 23 条测试（`npm test`，node --test）
- 新会话首轮：17:22:42 首步就渲染出 664 字台面
- 重载：Plugins 里关掉再打开，一秒重挂
- 子会话：开子 agent 问它有没有台面，回答「没有台面」
- 入库：`journal/2026-12-12.jsonl` 已落盘

## 升级

替换后把插件关掉再打开（`set_plugin` 两次），或 remove + install。
旧 `state.json` 仍作默认值；已有会话的 `state/<id>.json` 不会被覆盖。

## 已知限制

- 只在 Windows + DSH Desktop 上验过
- 写回要人或 agent 触发（`desk stop/next`，还没做到全自动）
- 台面内容变了会让系统提示词前缀缓存失效；所以只有 state 真变了才变一次
- 只负责"推台面"，不负责"决定取什么"——检索/路由不在本插件里（后续的叉车那半）

完整改动见 [CHANGELOG.md](CHANGELOG.md)。
