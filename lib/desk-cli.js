#!/usr/bin/env node
/**
 * desk-cli — 台面的"手"：读一眼、记已读、改状态、叉车装货、归位。
 *
 *   desk status                 看当前台面
 *   desk read <文件路径>         记一笔"读过了"
 *   desk stop <文本>             改"停在哪"
 *   desk next <文本>             改"下一步"
 *   desk fork <任务文本>         叉车：算这次读哪几份、各多少字（带上匹配的教训）
 *   desk done [一句话]           归位：写回档、打印测评、记一句"上一件是什么"
 *   desk lesson add <情形词> <做法> [证据]   存一条教训
 *   desk lesson list             看教训表
 *   desk touch                  只打时间戳（提醒我它新鲜）
 *
 * 会话取自环境变量 DSH_DESK_SESSION；没给就用 state/ 里最新的那份。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  addRead,
  costOf,
  defaultForkConfig,
  forkPlan,
  human,
  isPeak,
  markDone,
  pickState,
  PRICE,
  readAssemble,
  renderAssemble,
  renderDesk,
  renderFork,
  saveState,
  stateFileFor,
  touch,
} from './desk.js';
import { usageOf } from './logfeed.js';
import { addLesson, buildReview, loadLessons, pickLessons, renderLessons } from './review.js';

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
    save(file, addRead(s, arg));
    console.log(`已记：${arg}`);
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

  if (cmd === 'fork') {
    const plan = forkPlan(loadFork(), arg, HOME);
    console.log(renderFork(plan));
    // 把「这次真上了什么」写进 state：done 时才有东西对照，不然测评只能猜
    if (file) save(file, touch({ ...s, fork: { files: plan.picked.map((p) => p.path), total: plan.total, cue: plan.cue, ts: new Date().toISOString() } }));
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
    const rv = buildReview({ s, usage, partPaths: partPaths(HOME), note: arg });
    const dir = join(HOME, 'archive');
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, rv.name), rv.md);
    } catch {
      /* 写不进就只在屏上给 */
    }
    save(file, markDone(s, arg));
    const tips = rv.grade.tips.length ? rv.grade.tips.map((t) => `  · ${t}`).join('\n') : '  · 没发现问题';
    console.log(`台面已归位${arg ? `：${arg}` : ''}`);
    console.log(`回档：${join(dir, rv.name)}`);
    console.log(`账：${usage.calls || 0} 步 · ¥${rv.money.toFixed(2)} · 手边真用 ${rv.grade.used.length}/${(s.at || []).length} 件`);
    console.log(`测评：\n${tips}`);
    if (rv.grade.tips.length) console.log('把站得住的写成教训：desk lesson add "<情形词>" "<做法>" "<证据>"');
    return;
  }

  if (cmd === 'touch') {
    save(file, touch(s));
    console.log('已打时间戳');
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
