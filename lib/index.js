/**
 * dsh-desk-inject — 把「台面」放进系统提示词：记忆在硬盘上，注意力只有一屏。
 *
 * 版本：
 *  v0.1  agent.inject("字符串")           签名错
 *  v0.2  created 时注入                  首轮 TRANSPORT 失败
 *  v0.3  agent.ctx.on('turn/end')        turn/end 是 session 事件，永不触发
 *  v0.4  ctx.systemPrompt.section()      每步现读，通了
 *  v0.5  按会话取 state/<sessionId>.json  多会话不再抢同一张桌子
 *  v0.6  默认 ~/.dsh-desk、纯逻辑拆出、可跨平台
 *  v0.7  已读清单、过期提醒、desk CLI
 *  v0.7.1 子 agent 不注入；会话首次自动复制 default；生成可执行的 desk 包装
 *  v0.7.2 仓库入库口：turn/end 抄进 journal
 *  v0.8.0 自动写回「上一轮」；journal 记工具用量；desk fork（读预算）/ desk done（归位）
 *  v0.9.x 压掉假用户消息；台面加账行和阈值提醒
 *  v0.11.0 账行开局从会话日志回填（重载不再归零）；desk done 写回档 + 测评；教训表
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  accountLine,
  classifyTurn,
  defaultForkConfig,
  ensureCliWrapper,
  ensureSessionState,
  hintLines,
  isSubagent,
  markLast,
  pickState,
  readAssemble,
  renderAsk,
  renderAssemble,
  renderDesk,
  saveState,
  sessionIdOf,
  short,
  shouldAutoCompact,
} from './desk.js';
import { appendChatMemory, appendGate, appendJournal, isHumanUserMessage, sizeOf, textOf } from './journal.js';
import { usageOf } from './logfeed.js';

export const name = 'dsh-desk-inject';
export const VERSION = '0.20.3';
export const inject = ['systemPrompt', 'tools', 'agents'];

const SECTION_NAME = 'dsh-desk-inject:desk';
const ORDER = 9900;
// 闲聊也留一句口径，不然"像发微信"这条规矩跟着台面一起没了
const CHAT_HINT =
  '【闲聊】直接答，1–3 句，像发微信：不列清单、不复述、不总结。平时不查记忆库、不拼台面；' +
  '只有这问题必须靠过去的事才答得出（指代不明、被追问、用户提旧事），才允许查一次 desk.cmd recall "<词>"，' +
  '最多 3 行；查不到就说不知道，别编。' +
  '聊完要是聊出了值得留的一句，用 desk.cmd memo "<一句总结>" 写进记忆库；没有就不写。';

export { pickState, renderDesk, sessionIdOf };

export function apply(ctx) {
  const home = process.env.DSH_DESK_HOME || join(homedir(), '.dsh-desk');
  const logFile = process.env.DSH_DESK_LOG || join(home, 'inject.log');

  const log = (line) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* 记不上就算了 */
    }
  };

  try {
    mkdirSync(join(home, 'state'), { recursive: true });
  } catch {
    /* 建不了就算了 */
  }

  // 叉车配置：第一次用时落一份默认的
  const forkFile = join(home, 'forklifts.json');
  try {
    if (!existsSync(forkFile)) writeFileSync(forkFile, JSON.stringify(defaultForkConfig(), null, 1));
  } catch {
    /* 建不了就算了 */
  }

  const cli = fileURLToPath(new URL('./desk-cli.js', import.meta.url));
  const cmd = ensureCliWrapper(home, cli);

  // 装配器：按 assemble.json 收窄这个 agent 的工具面（mode=all 时不动）
  const agentsBySession = new Map();
  const applied = new WeakMap();
  const meter = new Map();
  const seeded = new Set();
  const statOf = (id) => {
    let m = meter.get(id);
    if (!m) {
      m = { miss: 0, hit: 0, out: 0, calls: 0, ctx: 0, maxTool: 0 };
      meter.set(id, m);
    }
    return m;
  };
  /**
   * 开局回填：meter 在内存里，插件一重载就归零，台面就会低报（8 万写成 2 千）。
   * 宿主自己写的会话日志不会丢，所以第一次渲染时把它整份读进来当基线，
   * 之后内存里只累加增量。只做一次，读失败就算了（宁可少报也不能卡住渲染）。
   */
  const seedMeter = (id) => {
    if (!id || seeded.has(id)) return;
    seeded.add(id);
    try {
      const u = usageOf(id);
      if (!u || !u.calls) return;
      const m = statOf(id);
      m.miss += u.miss || 0;
      m.hit += u.hit || 0;
      m.out += u.out || 0;
      m.calls += u.calls || 0;
      if (u.ctx) m.ctx = u.ctx;
      if (u.maxTool > m.maxTool) m.maxTool = u.maxTool;
      log(`meter 回填 ${id}：${u.calls} 步 · 上下文 ${u.ctx}（日志 ${u.file}）`);
    } catch (e) {
      log(`meter 回填失败：${e && e.message}`);
    }
  };
  const applyAssemble = (agent, why) => {
    try {
      const sheet = readAssemble(home);
      const key = JSON.stringify(sheet);
      const cur = applied.get(agent);
      if (cur && cur.key === key) return;
      if (cur && typeof cur.dispose === 'function') {
        try {
          cur.dispose();
        } catch {
          /* 释放失败就重挂 */
        }
      }
      applied.set(agent, { key, dispose: null });
      if (sheet.mode !== 'only' || sheet.allow.length === 0) {
        log(`assemble(all) ${why}`);
        return;
      }
      const dispose = agent.ctx.tools.restrict({ allow: sheet.allow });
      applied.set(agent, { key, dispose });
      log(`assemble(only: ${sheet.allow.join(',')}) ${why}`);
    } catch (e) {
      log(`assemble 失败（放行）：${e && e.message}`);
    }
  };

  ctx.effect(() =>
    ctx.on('agent/created', ({ agent }) => {
      try {
        if (isSubagent(agent)) return;
        if (agent?.session?.id) agentsBySession.set(agent.session.id, agent);
        applyAssemble(agent, 'created');
      } catch (e) {
        log(`assemble created 失败：${e && e.message}`);
      }
    }),
  );

  // 插件挂载前就存在的会话：把已有 agent 补进来
  try {
    const list = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : [];
    for (const a of list) {
      if (isSubagent(a)) continue;
      if (a?.session?.id) agentsBySession.set(a.session.id, a);
      applyAssemble(a, 'seed');
    }
  } catch (e) {
    log(`assemble seed 失败：${e && e.message}`);
  }

  let lastText = '';
  let loggedKeys = false;

  /**
   * 轮结束时自己压一刀。
   *
   * 为什么不用宿主那套：web-app 把 host 的 compaction-basic 关掉了，真正生效的那份在
   * agent preset 里；而它判压力用的是 tokenMeter 的估算（字符数/4），中文会被低估，
   * 结果就是「装了自动压缩却永远不压」。这里改用账行里真实报的 ctx（input+hit）。
   *
   * 为什么挑轮结束：compaction.compactNow 只对空闲会话成立，轮中调用会抛 busy；
   * 而且你本来就说「别在活儿没干完的时候压」——轮末就是天然的任务边界。
   */
  // 压缩交给引擎（compaction-basic 已启用，按 thresholdRatio 0.36 ≈ 37.7 万 token 自己压）。
  // 插件不再抢着压：0 = 关；要它代压再设 DSH_DESK_COMPACT_AT。
  const COMPACT_AT = Number(process.env.DSH_DESK_COMPACT_AT ?? 0);
  // 闲聊那几轮没台面、没工具，压掉的风险最小——阈值单独给，可以设得比干活低
  const COMPACT_CHAT_AT = Number(process.env.DSH_DESK_COMPACT_CHAT_AT ?? 0);
  // 会话刹车：一步=整段上下文重发一次，上下文随步数长，长会话是平方账。
  // 100 步以下的会话，件均还在 ¥1 上下；上千步就会滚到几十块。
  const STEP_LIMIT = Number(process.env.DSH_DESK_STEP_LIMIT ?? 100);
  const compacting = new Set();
  let probed = false;
  const maybeAutoCompact = (id, mode = '') => {
    try {
      const at = mode === 'chat' && COMPACT_CHAT_AT > 0 ? COMPACT_CHAT_AT : COMPACT_AT;
      const agent = agentsBySession.get(id);
      // compaction 服务挂在 agent preset 的 realm 里，host 那一层看不到——
      // 所以先问 agent 自己的 ctx，再退回本插件的 ctx。
      const service =
        (agent && agent.ctx && typeof agent.ctx.get === 'function' ? agent.ctx.get('compaction') : undefined) ??
        (typeof ctx.get === 'function' ? ctx.get('compaction') : undefined);
      const usable = !!agent && !!service && typeof service.compactNow === 'function';
      // 探针放在阈值判断之前：阈值 0（关着）时也要能回答"到底拿不拿得到服务"
      if (!probed) {
        probed = true;
        log(
          `压缩探针：${usable ? '服务可用' : '服务拿不到'}（work=${COMPACT_AT || '关'} chat=${COMPACT_CHAT_AT || '关'}；agent=${agent ? '有' : '无'}）`,
        );
      }
      if (!usable) return;
      if (!shouldAutoCompact(statOf(id), at)) return;
      if (compacting.has(id)) return;
      compacting.add(id);
      const ctl = new AbortController();
      service
        .compactNow(agent, ctl.signal)
        .then((r) => {
          if (r) log(`auto-compact(turn/end) 压掉 ${r.shadowedTokenCount} tokens（真实 ctx 触发，阈值 ${COMPACT_AT}）`);
          else log('auto-compact(turn/end)：没有安全的可压区间');
        })
        .catch((e) => log(`auto-compact 失败：${e && (e.code || e.message)}`))
        .finally(() => compacting.delete(id));
    } catch (e) {
      log(`auto-compact 判断失败：${e && e.message}`);
    }
  };

  ctx.effect(() =>
    ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: ORDER,
      text: (context) => {
        try {
          if (!loggedKeys) {
            loggedKeys = true;
            log(`context keys: ${Object.keys(context || {}).join(',')}`);
          }
          if (isSubagent(context?.agent)) return '';
          const sessionId = sessionIdOf(context);
          if (sessionId) ensureSessionState(home, sessionId);
          if (sessionId) seedMeter(sessionId);
          const { s, file } = pickState(home, sessionId);
          const stats = sessionId ? meter.get(sessionId) : null;
          // 闲聊就整段不注入：没有活要干，摆张桌子只会让每步多付一次钱
          const mode = sessionId ? modes.get(sessionId) : null;
          if (mode && mode.mode === 'chat') {
            if (lastText !== CHAT_HINT) {
              lastText = CHAT_HINT;
              log(`ok(step) 闲聊·不立项（${mode.why}）`);
            }
            return CHAT_HINT;
          }
          if (mode && mode.mode === 'ask') {
            const ask = renderAsk(s);
            if (ask !== lastText) {
              lastText = ask;
              log(`ok(step) 像工程·先问（${mode.why}）`);
            }
            return ask;
          }
          const acct = sessionId
            ? accountFor(sessionId, stats)
            : { account: accountLine(stats), hints: hintLines(stats, { stepLimit: STEP_LIMIT }) };          const text = renderDesk({
            s,
            sessionId,
            file,
            cmd,
            assemble: renderAssemble(readAssemble(home)),
            account: acct.account,
            hints: acct.hints,
          });
          if (text !== lastText) {
            lastText = text;
            log(text ? `ok(step) 台面 ${text.length} 字（${sessionId || 'default'}）` : 'ok(step) 台面为空');
          }
          return text;
        } catch (e) {
          log(`render 失败：${e && e.message}`);
          return '';
        }
      },
    }),
  );

  // 开口前的分档：闲聊不摆桌、像工程先问一句。只放内存，重启就回默认值 work
  const modes = new Map();
  // 账行每步都在变（步数+上下文），一变整段前缀就作废。
  // 按 10 步一档缓存：在这 10 步里台面字节完全一样，缓存能一路命中。
  const acctCache = new Map();
  const accountFor = (id, stats) => {
    const bucket = Math.floor(((stats && stats.calls) || 0) / 10);
    const hit = acctCache.get(id);
    if (hit && hit.b === bucket) return hit;
    const fresh = { b: bucket, account: accountLine(stats), hints: hintLines(stats, { stepLimit: STEP_LIMIT }) };
    acctCache.set(id, fresh);
    return fresh;
  };

  // 仓库入库口 + 自动写回：每轮结束抄一行、把「上一轮」写回 state
  const turns = new Map();
  let journalLogged = false;
  let eventSeen = false;
  const bucket = (id) => {
    let b = turns.get(id);
    if (!b) {
      b = { user: '', reply: '', names: [], tools: [] };
      turns.set(id, b);
    }
    return b;
  };
  ctx.effect(() =>
    ctx.on('session/event', (session, event) => {
      try {
        if (!eventSeen) {
          eventSeen = true;
          log(`event 已接：${event?.type || '?'}`);
        }
        const id = session?.id;
        if (!id) return;
        const origin = session?.header?.origin || '';
        if (origin === 'subagent') return;
        const b = bucket(id);
        if (event.type === 'turn/start') {
          const a = agentsBySession.get(id);
          if (a) applyAssemble(a, 'turn/start');
        }
        if (event.type === 'user/message') {
          if (isHumanUserMessage(event.data)) {
            b.user = textOf(event.data);
            const prev = modes.get(id) || null;
            const g = classifyTurn(b.user, prev);
            modes.set(id, { mode: g.mode, why: g.why, at: Date.now() });
            // 纯字句的决策记录：不调模型。之后 desk gate 用来看规则错在哪
            appendGate(home, { sessionId: id, user: b.user, mode: g.mode, why: g.why, rule: g.rule, auto: g.auto, prevMode: prev && prev.mode });
            log(`分档：${g.mode}（${g.why}）← ${short(b.user, 40)}`);
          }
        } else if (event.type === 'assistant/message') {
          const t = textOf(event.data?.message);
          if (t) b.reply = t;
          const u = event.data?.usage;
          if (u) {
            const m = statOf(id);
            m.miss += u.inputTokens || 0;
            m.hit += u.cacheReadTokens || 0;
            m.out += u.outputTokens || 0;
            m.calls += 1;
            m.ctx = (u.inputTokens || 0) + (u.cacheReadTokens || 0);
          }
        } else if (event.type === 'tool/call') {
          b.names.push(event.data?.name || '');
        } else if (event.type === 'tool/result') {
          const name = b.names.shift() || event.data?.name || '';
          const chars = sizeOf(event.data);
          b.tools.push({ name, chars });
          const m = statOf(id);
          if (chars > m.maxTool) m.maxTool = chars;
        } else if (event.type === 'turn/end') {
          const cur = turns.get(id);
          turns.delete(id);
          const turnMode = (modes.get(id) || {}).mode || '';
          if (!cur || (!cur.user && !cur.reply)) return;
          const file = appendJournal(home, {
            sessionId: id,
            origin,
            user: cur.user,
            reply: cur.reply,
            turn: event.data?.turn,
            tools: cur.tools,
            mode: turnMode,
          });
          // 闲聊不进正文，只留一行给记忆库：谁问的、聊出个什么
          if (turnMode === 'chat') {
            appendChatMemory(home, { sessionId: id, user: cur.user, reply: cur.reply });
          }
          if (!journalLogged) {
            journalLogged = true;
            log(`journal → ${file}`);
          }
          const picked = pickState(home, id);
          if (picked.s && picked.file) {
            saveState(picked.file, markLast(picked.s, { user: cur.user, reply: cur.reply, tools: cur.tools }));
          }
          maybeAutoCompact(id, turnMode);
        }
      } catch (e) {
        log(`journal 失败：${e && e.message}`);
      }
    }),
  );

  log(`已挂 systemPrompt.section（v${VERSION}，home=${home}，cmd=${cmd || '无'}）`);
  return { version: VERSION };
}

export default { name, inject, apply, version: VERSION };
