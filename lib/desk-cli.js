#!/usr/bin/env node
/**
 * desk-cli — 台面的"手"：读一眼、记已读、改状态、叉车装货、归位。
 *
 *   desk status                 看当前台面
 *   desk read <文件路径>         记一笔"读过了"
 *   desk ev "<路径>:<行> | <为什么>"  记一条可指的证据（断言要落在这上面）
 *   desk stop <文本>             改"停在哪"
 *   desk next <文本>             改"下一步"
 *   desk fork <任务文本>         叉车：算这次读哪几份、各多少字（带上匹配的教训）
 *   desk level <轻|中|重>       改这轮的输出预算（定了就不自动升；fork 时按任务词估）
 *   desk plan "<草图>"          报一张 3 行以内的计划草图（半自动：报了直接开做）
 *   desk gate [n]               看分档决策日志：各模式/规则多少条、用户口令纠错样本
 *   desk recall <词>            记忆库检索（只在卡住时用；summary/chat/journal，最多 3 行）
 *   desk done [一句话]           归位：写回档、结这一件的账、打印测评、记一句"上一件是什么"
 *   desk tasks [n]               结账本：最近 n 件活各多少钱（默认 20）
 *   desk lesson add <情形词> <做法> [证据]   存一条教训
 *   desk lesson list             看教训表
 *   desk touch                  只打时间戳（提醒我它新鲜）
 *
 * 会话取自环境变量 DSH_DESK_SESSION；没给就用 state/ 里最新的那份。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  addEvidence,
  addRead,
  costOf,
  defaultForkConfig,
  evidenceLabel,
  forkPlan,
  human,
  isPeak,
  judgeLevel,
  levelWords,
  markDone,
  parseEvidence,
  pickState,
  PRICE,
  readAssemble,
  recallMemory,
  renderAssemble,
  renderDesk,
  renderFork,
  saveState,
  stateFileFor,
  stepsFor,
  taskBase,
  taskDelta,
  touch,
} from './desk.js';
import { usageOf } from './logfeed.js';
import { addLesson, appendLedger, buildReview, ledgerFile, loadLessons, pickLessons, readLedger, renderLedger, renderLessons } from './review.js';
import { readGate, renderGate } from './journal.js';

const HOME = process.env.DSH_DESK_HOME || join(homedir(), '.dsh-desk');
const FORK = join(HOME, 'forklifts.json');

/** state/ 里最新的那份 = 正在用的会话（没显式给 DSH_DESK_SESSION 时） */
function currentSessionId(home) {
  try {
    const dir = join(home, 'state');
    let best = '';
    let bestT = 0;
    for (const n of readdirSync(dir)) {
      if (!n.endsWith('.json')) continue;
      const t = statSync(join(dir, n)).mtimeMs;
      if (t > bestT) {
        bestT = t;
        best = n.slice(0, -5);
      }
    }
    return best;
  } catch {
    return '';
  }
}

const SESSION = process.env.DSH_DESK_SESSION || currentSessionId(HOME);

function load() {
  const { s, file } = pickState(HOME, SESSION);
  return { s: s || {}, file: file || stateFileFor(HOME, SESSION) };
}

/** 件库里登记过的文件路径（有 path: 字段的才算） */
function partPaths(home) {
  try {
    const raw = readFileSync(join(home, 'parts.yaml'), 'utf8');
    return raw
      .split('\n')
      .map((l) => /^\s*-?\s*path:\s*(.+?)\s*$/.exec(l))
      .filter(Boolean)
      .map((m) => m[1].replace(/^["']|["']$/g, ''));
  } catch {
    return [];
  }
}

function save(file, s) {
  if (!saveState(file, s)) throw new Error(`写不进：${file}`);
}

function loadFork() {
  try {
    if (existsSync(FORK)) return JSON.parse(readFileSync(FORK, 'utf8'));
  } catch {
    /* 坏配置就用默认 */
  }
  const cfg = defaultForkConfig();
  try {
    mkdirSync(HOME, { recursive: true });
    writeFileSync(FORK, JSON.stringify(cfg, null, 1));
  } catch {
    /* 建不了就算了 */
  }
  return cfg;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = rest.join(' ').trim();
  const { s, file } = load();

  if (!cmd || cmd === 'status') {
    console.log(renderDesk({ s, sessionId: SESSION, file, cmd: join(HOME, process.platform === 'win32' ? 'desk.cmd' : 'desk') }) || '（台面是空的）');
    console.log(`\n文件：${file}`);
    return;
  }

  if (cmd === 'read') {
    if (!arg) throw new Error('read 要给文件路径');
    // 读过 = 可指的证据（只是没指到行）；指到行用 desk ev
    save(file, addEvidence(addRead(s, arg), { path: arg }));
    console.log(`已记：${arg}`);
    return;
  }

  if (cmd === 'ev') {
    const ev = parseEvidence(arg);
    if (!ev.path) throw new Error('ev 要给路径：desk ev "<路径>:<行> | <为什么>"');
    save(file, addEvidence(s, ev));
    console.log(`记了证据：${evidenceLabel(ev)}${ev.why ? `（${ev.why}）` : ''}`);
    return;
  }

  if (cmd === 'uv') {
    // 自报"这轮标了几处未核实"。自报只是趋势，判据还是人抽检——但没数就连趋势都看不见
    const n = Number(arg);
    if (!Number.isFinite(n) || n < 0) throw new Error('uv 要给个数：desk uv 2');
    save(file, touch({ ...s, uv: Math.floor(n) }));
    console.log(`记了未核实：${Math.floor(n)} 处`);
    return;
  }

  if (cmd === 'stop' || cmd === 'next' || cmd === 'blocked' || cmd === 't') {
    if (!arg) throw new Error(`${cmd} 要给内容`);
    save(file, touch({ ...s, [cmd]: arg }));
    console.log(`已改 ${cmd}：${arg}`);
    return;
  }

  if (cmd === 'at') {
    const list = String(arg || '')
      .split(/[,;]+/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 3);
    if (!list.length) throw new Error('at 要给 1-3 个路径（逗号分隔）');
    save(file, touch({ ...s, at: list }));
    console.log(`手边：${list.join('、')}`);
    return;
  }

  if (cmd === 'level') {
    const lv = String(arg || '').split(/\s+/)[0];
    const words = levelWords(lv);
    if (!words) throw new Error('level 要给 轻 / 中 / 重');
    // 手动定档 = 这件活不自动升（人比信号准）；新任务 fork/done 时清掉
    save(file, touch({ ...s, level: lv, levelManual: true, levelWhy: '', kicker: '', planGate: lv !== '轻' && !s.plan }));
    console.log(`档位：${lv} · 这轮输出 ≤${words} 字（手动定死，不再自动升）`);
    return;
  }

  if (cmd === 'gate') {
    const rows = readGate(HOME);
    console.log(renderGate(rows, Number(arg) > 0 ? Math.min(200, Number(arg)) : 8));
    return;
  }

  if (cmd === 'recall') {
    if (!arg) throw new Error('recall 要给词：desk recall <词>');
    const r = recallMemory(HOME, arg);
    try {
      const dir = join(HOME, 'memory');
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'recall.jsonl'), `${JSON.stringify({
        ts: new Date().toISOString(), session: SESSION, query: r.query, hits: r.total, miss: r.missed ? '记忆库漏了' : '',
      })}\n`);
    } catch {
      /* 记不上就算了 */
    }
    if (r.missed) {
      console.log(`记忆库空手：没命中「${r.query || arg}」——这属于升级信号，升中档去读文件；已记一条「记忆库漏了」。`);
      return;
    }
    console.log(r.lines.join('\n'));
    if (r.total > r.lines.length) console.log(`（还有 ${r.total - r.lines.length} 条；缩窄词再查）`);
    return;
  }

  if (cmd === 'plan') {
    const plan = String(arg || '').trim();
    if (!plan) throw new Error('plan 要给草图：desk plan "做什么/先动哪/怎么验"');
    save(file, touch({ ...s, plan, planAt: new Date().toISOString(), planGate: true }));
    console.log(`草图已报：${plan.slice(0, 100)}`);
    console.log('（半自动：报完直接开做，用户喊停才停）');
    return;
  }

  if (cmd === 'fork') {
    const plan = forkPlan(loadFork(), arg, HOME);
    const level = judgeLevel(arg);
    console.log(renderFork(plan));
    console.log(`\n档位：${level} · 这轮输出 ≤${levelWords(level)} 字（按任务词估的；估错了 desk level 轻/中/重）`);
    // 把「这次真上了什么」写进 state：done 时才有东西对照，不然测评只能猜。
    // 顺手钉起算点：这一件活的钱从这一刻算起，会话里上一件的账不背过来。
    if (file) {
      const usage = SESSION ? usageOf(SESSION) : {};
      const marked = touch({
        ...s,
        // 档位落盘：不写进 state，台面上就永远没有"这轮 ≤N 字"那行，预算等于不存在
        level,
        // 新任务清零：新的一件活从自动升档的起跑线重来，手动定档作废
        levelManual: false,
        levelWhy: '',
        kicker: '',
        plan: '',
        planGate: level !== '轻',
        stuck: 0,
        overStreak: 0,
        fork: { files: plan.picked.map((p) => p.path), total: plan.total, cue: plan.cue, ts: new Date().toISOString() },
      });
      save(file, taskBase(marked, usage));
    }
    if (level !== '轻') {
      console.log(`\n计划（半自动）：开工前给 3 行以内草图——做什么、先动哪、怎么验——然后直接开做；写回 desk plan "<草图>"。`);
    }
    const ls = renderLessons(pickLessons(loadLessons(HOME), arg));
    if (ls) console.log(`\n${ls}`);
    return;
  }

  if (cmd === 'cost') {
    const u = usageOf(SESSION || arg);
    if (!u.calls) {
      console.log(`没找到会话日志（会话：${SESSION || arg || '未知'}）——新会话还没落盘？`);
      return;
    }
    const p = isPeak(new Date()) ? PRICE.peak : PRICE.idle;
    const c = { miss: (u.miss * p.miss) / 1e6, hit: (u.hit * p.hit) / 1e6, out: (u.out * p.out) / 1e6 };
    const total = costOf(u, p === PRICE.peak);
    console.log(`账 ${SESSION || arg}：${u.calls} 步 · ¥${total.toFixed(2)}（${p === PRICE.peak ? '高峰价' : '闲时价'}）`);
    console.log(`  tokens：漏 ${human(u.miss)} / 命 ${human(u.hit)} / 出 ${human(u.out)}`);
    console.log(`  钱：漏 ¥${c.miss.toFixed(2)} · 命 ¥${c.hit.toFixed(2)} · 出 ¥${c.out.toFixed(2)}`);
    console.log(`  每步 ¥${(total / u.calls).toFixed(4)} · 上下文末值 ${human(u.ctx)} · 压缩 ${u.compactions || 0} 次`);
    console.log(`  日志：${u.file}`);
    return;
  }

  if (cmd === 'lesson') {
    const [sub, ...tail] = rest;
    if (sub === 'add') {
      const [when, doText, why] = tail;
      if (!doText) throw new Error('lesson add 要 3 段：<情形词> <做法> [证据]');
      const r = addLesson(HOME, { when, do: doText, why });
      console.log(r.ok ? `已记教训${r.repeat ? '（同一条 +1）' : ''}：${r.lesson.do}` : `没记：${r.why}`);
      return;
    }
    const list = loadLessons(HOME);
    console.log(list.length ? renderLessons(list, 20) : '（教训表是空的）');
    return;
  }

  if (cmd === 'assemble') {
    const file2 = join(HOME, 'assemble.json');
    if (!arg) {
      console.log(renderAssemble(readAssemble(HOME)));
      console.log(`文件：${file2}`);
      return;
    }
    if (arg === 'all' || arg === 'off') {
      writeFileSync(file2, JSON.stringify({ mode: 'all' }, null, 1));
      console.log('工具面：all（限制解除，下一轮生效）');
      return;
    }
    const allow = arg.split(/[,\s]+/).filter(Boolean);
    writeFileSync(file2, JSON.stringify({ mode: 'only', allow }, null, 1));
    console.log(`工具面：${allow.join('、')}（下一轮生效；放开跑 desk assemble all）`);
    return;
  }

  if (cmd === 'done') {
    const usage = SESSION ? usageOf(SESSION) : { calls: 0 };
    // 这一件活的钱 = 现在 − fork 时的起算点；会话里上一件不该算进来
    const task = taskDelta(usage, s);
    const rv = buildReview({ s, usage, task, partPaths: partPaths(HOME), note: arg });
    const dir = join(HOME, 'archive');
    // 回档不只是测评：把"下一件从哪起"也钉进去，新会话靠它接手，不靠 transcript
    const handoff = [
      '',
      '## 交接包（下一件活从这里起，别重读历史）',
      `- 做什么：${s.t || arg || '（没写）'}`,
      `- 停在哪：${s.stop || '（没写）'}`,
      `- 下一步：${s.next || '（没写）'}`,
      `- 手边：${(Array.isArray(s.at) ? s.at : []).join('\n  ') || '（空）'}`,
      `- 已定的判断：${(Array.isArray(s.fixed) ? s.fixed : []).join('；') || '（无）'}`,
      `- 卡在哪：${s.blocked || '无'}`,
    ].join('\n');
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, rv.name), `${rv.md}\n${handoff}\n`);
    } catch {
      /* 写不进就只在屏上给 */
    }
    const logged = appendLedger(HOME, {
      at: new Date().toISOString(),
      session: SESSION,
      task: s.t || arg || '',
      steps: task.calls,
      money: rv.taskMoney || 0,
      ctx: task.ctx,
      maxTool: task.maxTool,
      from: task.from || '',
      // 验收 §8 的两列：这轮在哪个档、自动升过几次——没有它们算不出升级率
      level: s.level || '',
      escalated: Number(s.escalated) || 0,
      // 这两列才是「验证有没有效果」的靶子：指认了几条证据、自报几处未核实
      ev: Array.isArray(s.ev) ? s.ev.length : 0,
      uv: Number(s.uv) || 0,
    });
    // 归位，同时把起算点挪到「现在」：同一会话里的下一件从这里开始算
    save(file, taskBase(markDone(s, arg), usage));
    const tips = rv.grade.tips.length ? rv.grade.tips.map((t) => `  · ${t}`).join('\n') : '  · 没发现问题';
    const capSteps = stepsFor(s.level);
    const stepTip = capSteps && task.calls > capSteps ? `\n  · 超步数：${task.calls} 步 / ${s.level}档 ${capSteps}——能合批的合批，少几次全量重发` : '';
    console.log(`台面已归位${arg ? `：${arg}` : ''}`);
    console.log(`回档：${join(dir, rv.name)}`);
    console.log(
      `本任务：${task.calls} 步 · ¥${(rv.taskMoney || 0).toFixed(2)} · 上下文末值 ${human(task.ctx)}${task.from ? '' : '（没有起算点，按整会话算）'}`,
    );
    console.log(`会话累计：${usage.calls || 0} 步 · ¥${rv.money.toFixed(2)}`);
    if (logged) console.log(`结账本：${ledgerFile(HOME)}（desk tasks 看这张表）`);
    console.log(`测评：\n${tips}${stepTip}`);
    if (rv.grade.tips.length) console.log('把站得住的写成教训：desk lesson add "<情形词>" "<做法>" "<证据>"');
    return;
  }

  if (cmd === 'tasks') {
    const n = Number(arg) > 0 ? Math.min(200, Number(arg)) : 20;
    console.log(renderLedger(readLedger(HOME, n)));
    return;
  }

  if (cmd === 'touch') {
    save(file, touch(s));
    console.log('已打时间戳');
    return;
  }

  // 旧台面不在新会话里，要用的自己去翻——这正是"一件活一个会话"要付的那点代价
  if (cmd === 'find') {
    const q = String(arg || '').trim();
    if (!q) {
      console.log('用法：desk find <词>——在 state/ 和 archive/ 里找以前那件活');
      return;
    }
    const hits = [];
    const stateDir = join(HOME, 'state');
    try {
      for (const f of readdirSync(stateDir)) {
        if (!f.endsWith('.json')) continue;
        const p = join(stateDir, f);
        let raw = '';
        try {
          raw = readFileSync(p, 'utf8');
        } catch {
          continue;
        }
        if (!raw.includes(q)) continue;
        let t = '';
        let stop = '';
        let next = '';
        try {
          const st = JSON.parse(raw.replace(/^\uFEFF/, ''));
          t = String(st.t || '');
          stop = String(st.stop || '');
          next = String(st.next || '');
        } catch {
          /* 坏文件也照样报个名字 */
        }
        hits.push(`state ${f}\n  做什么：${t}\n  停在哪：${human(stop, 80)}\n  下一步：${human(next, 80)}`);
      }
    } catch {
      /* 没有 state 目录 */
    }
    const archDir = join(HOME, 'archive');
    try {
      for (const f of readdirSync(archDir)) {
        const p = join(archDir, f);
        try {
          if (readFileSync(p, 'utf8').includes(q)) hits.push(`回档 ${f}`);
        } catch {
          /* 读不了就跳过 */
        }
      }
    } catch {
      /* 没有 archive 目录 */
    }
    console.log(hits.length ? hits.slice(0, 8).join('\n') : `没找到含「${q}」的旧台面`);
    return;
  }

  // 闲聊的出口：模型自己把这一轮压成一句写进来，插件不替它总结
  if (cmd === 'memo') {
    const text = String(arg || '').trim();
    if (!text) {
      console.log('用法：desk memo "<一句话总结>"——闲聊聊出了值得留的东西才写');
      return;
    }
    const dir = join(HOME, 'memory');
    mkdirSync(dir, { recursive: true });
    const memFile = join(dir, 'summary.jsonl');
    appendFileSync(memFile, `${JSON.stringify({ ts: new Date().toISOString(), session: SESSION, text })}\n`);
    console.log(`记进记忆库：${memFile}`);
    return;
  }

  throw new Error(`不认识的命令：${cmd}`);
}

try {
  main();
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 1;
}
