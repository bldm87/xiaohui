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
记已读     desk read <路径>  →  下一轮台面出现「已读（别重读）」
写回       desk stop/next <文本>  →  下一轮台面就是新的
防过期     30 分钟没动，台面里出现 ⚠ 提醒
```

`desk` 是这个包带的命令（`npx desk` / `node lib/desk-cli.js`）：

| 命令 | 作用 |
|---|---|
| `desk status` | 看当前台面 |
| `desk read <路径>` | 记一笔"读过了"（去重、留最近 20 条） |
| `desk stop <文本>` | 改"停在哪" |
| `desk next <文本>` | 改"下一步" |
| `desk touch` | 只打时间戳（表示台面还新鲜） |

会话用 `DSH_DESK_SESSION=<sessionId>` 指定；不给就写默认的 `state.json`。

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
npm test     # node --test：14 条（会话优先/退回/坏文件/渲染/已读/过期）
```

## 已知限制

- 只在 Windows + DSH Desktop 4.x 上验过
- 写回仍要 agent 或人触发（`desk stop/next` 便宜，但没人是自动的）
- **只负责"推台面"，不负责"决定取什么"**——路由/检索不在本插件里
- section 变化会让前缀缓存失效；所以只有 state 真变了才变一次

## License

MIT
