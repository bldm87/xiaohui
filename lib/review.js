/**
 * 回档 + 测评 + 教训。
 *
 * 回档：一件事干完，把「这次到底怎么干的」落一份带证据的文件（不是凭感觉的点评）。
 * 测评：拿三条硬指标对台面本身打分——手边的件真用了吗、漏了什么、单次输出是不是太大。
 * 教训：把测评里站得住的结论写成一条（情形 → 做法），下次装配时带在装配单里。
 *
 * 这三步合起来才是闭环：上桌时带教训 → 干完量证据 → 教训更准。SKILL.md 只在
 * 「这套流程本身错了」时才改，平时改的是 lessons——流程是骨架，教训是肉。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { costOf, human, isPeak, short } from './desk.js';

const NOISE = /node_modules|\.git[\\/]|\\Temp\\|\.tmp-|session\.v4/i;

export function lessonsFile(home) {
  return join(home, 'lessons.json');
}

/** 教训表：{ version, lessons: [{ id, when: [词], do, why, n, last }] } */
export function loadLessons(home) {
  try {
    const j = JSON.parse(readFileSync(lessonsFile(home), 'utf8'));
    return Array.isArray(j.lessons) ? j.lessons : [];
  } catch {
    return [];
  }
}

export function saveLessons(home, list) {
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(lessonsFile(home), JSON.stringify({ version: 1, lessons: list }, null, 1));
    return true;
  } catch {
    return false;
  }
}

/** 加一条教训（同 do 视为同一条，只加次数） */
export function addLesson(home, { when = [], do: doText = '', why = '', now = Date.now() } = {}) {
  const list = loadLessons(home);
  const words = Array.isArray(when) ? when : String(when).split(/[,，\s]+/);
  const clean = words.map((w) => String(w).trim()).filter(Boolean);
  const text = String(doText || '').trim();
  if (!text) return { ok: false, why: '没有做法' };
  const hit = list.find((l) => l.do === text);
  if (hit) {
    hit.n = (hit.n || 0) + 1;
    hit.last = new Date(now).toISOString();
    saveLessons(home, list);
    return { ok: true, repeat: true, lesson: hit };
  }
  const lesson = { id: `l${list.length + 1}`, when: clean, do: text, why: short(why, 200), n: 1, last: new Date(now).toISOString() };
  list.push(lesson);
  saveLessons(home, list);
  return { ok: true, lesson };
}

/** 按任务里出现的词挑教训；没词的算「总是」 */
export function matchLessons(list, text = '', max = 3) {
  const t = String(text || '');
  const out = [];
  for (const l of list || []) {
    const when = Array.isArray(l.when) ? l.when : [];
    if (!when.length || when.some((w) => w && t.includes(w))) out.push(l);
  }
  return out.sort((a, b) => (b.n || 0) - (a.n || 0)).slice(0, max);
}

/**
 * 上桌时到底带哪几条：先按词命中，不够就用最近的补一条。
 * 为什么补：教训的用处在「换个说法也得想起来」，只按词匹配等于——任务一改口，经验就失效。
 * 补进来的标 last:true，渲染成「上次的」，让人一眼看出这条不是这次的情形。
 */
export function pickLessons(list, text = '', max = 3) {
  const hit = matchLessons(list, text, max).map((l) => ({ ...l, last: false }));
  if (hit.length) return hit;
  const pool = (list || []).slice().sort((a, b) => Date.parse(b.last || 0) - Date.parse(a.last || 0));
  return pool.slice(0, 1).map((l) => ({ ...l, last: true }));
}

/** 一行一条；长了截断并加省略号，免得「做法」和「证据」粘在一起看不出是哪句断了 */
const cut = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function renderLessons(list, max = 3) {
  const ok = (list || []).slice(0, max);
  if (!ok.length) return '';
  return ['教训：', ...ok.map((l) => `  · ${cut(l.do, 90)}${l.why ? `（${cut(l.why, 40)}）` : ''}${l.last ? ' ← 上次的' : ''}`)].join('\n');
}

const realCache = new Map();
/** 解成真路径：台面目录常是 junction/软链，日志里记的却是真实路径，不解析就永远对不上 */
function realOf(p) {
  const k = String(p || '');
  if (realCache.has(k)) return realCache.get(k);
  let v = k.replace(/\\/g, '/').toLowerCase();
  try {
    v = realpathSync(k).replace(/\\/g, '/').toLowerCase();
  } catch {
    /* 不存在就用原样 */
  }
  realCache.set(k, v);
  return v;
}

const sameFile = (a, b) => realOf(a) === realOf(b);

/**
 * 测评：拿日志里的真实读取量，对着台面上的「手边」和这次真的上了的件判三条。
 * 返回 { used, idle, extra, big, tips }
 *   used ：手边里真读了的
 *   idle ：手边里没读的（白上）
 *   extra：读了但既不在手边、也不在叉车读单里的（漏件——这份件该进件库）
 *   big  ：单次工具输出超阈值
 */
export function grade({ s = {}, usage = {}, partPaths = [], toolLimit = 8000 } = {}) {
  const files = usage.files || [];
  const at = Array.isArray(s.at) ? s.at : [];
  const forked = Array.isArray(s.fork?.files) ? s.fork.files : [];
  const used = [];
  const idle = [];
  for (const a of at) {
    if (files.some((f) => sameFile(f, a))) used.push(a);
    else idle.push(a);
  }
  const known = [...at, ...forked, ...partPaths];
  const extra = files.filter((f) => !NOISE.test(f) && !known.some((k) => sameFile(k, f))).slice(0, 6);
  const big = (usage.maxTool || 0) > toolLimit;
  const tips = [];
  if (idle.length) tips.push(`白上：手边 ${idle.length} 件没读（${idle.map((x) => short(x.split(/[\\/]/).pop(), 24)).join('、')}）——下次别放，或它在件库里该降权`);
  if (extra.length) tips.push(`漏件：${extra.length} 份真读了但没在台面上（${extra.slice(0, 3).map((x) => short(x.split(/[\\/]/).pop(), 20)).join('、')}）——挑一份进件库`);
  if (big) tips.push(`大输出：单次 ${human(usage.maxTool)} 字——read 大文件用 offset/limit，grep 加 include`);
  if ((usage.compactions || 0) > 0) tips.push(`压缩过 ${usage.compactions} 次——超过 30 万上下文就该主动压，别等提示`);
  return { used, idle, extra, big, tips };
}

/** 结账本：一件事一行，攒起来才有「¥/任务」这条线 */
export function ledgerFile(home) {
  return join(home, 'ledger.jsonl');
}

export function appendLedger(home, row) {
  try {
    mkdirSync(home, { recursive: true });
    appendFileSync(ledgerFile(home), `${JSON.stringify(row)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** 读最近 max 条（坏行跳过） */
export function readLedger(home, max = 20) {
  try {
    const lines = readFileSync(ledgerFile(home), 'utf8').split('\n').filter((l) => l.trim());
    const rows = [];
    for (const l of lines.slice(-max)) {
      try {
        rows.push(JSON.parse(l));
      } catch {
        /* 半行 */
      }
    }
    return rows;
  } catch {
    return [];
  }
}

/** 结账本一张纸：一行一件活，末尾给总数和平均 */
export function renderLedger(rows = []) {
  if (!rows.length) return '（还没结过账：干完一件跑 desk done，这里就有数了）';
  const money = rows.reduce((a, r) => a + (Number(r.money) || 0), 0);
  const steps = rows.reduce((a, r) => a + (Number(r.steps) || 0), 0);
  const out = rows.map((r) => {
    const d = String(r.at || '').slice(0, 10);
    const m = (Number(r.money) || 0).toFixed(2);
    // 证 = 这件活指认了几条证据；未核 = 自报几处没证据的断言
    const ev = r.ev === undefined ? '-' : String(r.ev);
    const uv = r.uv === undefined ? '-' : String(r.uv);
    // 档 = 收工时在哪个档；升 = 自动升了几次（老账本没有这两项，显示「-」不编 0）
    const lv = r.level ? String(r.level) : '-';
    const up = r.escalated === undefined ? '-' : String(r.escalated);
    return `  ${d}  ¥${m.padStart(5)}  ${String(r.steps || 0).padStart(4)} 步  档${lv} 升${up}  上下文 ${human(r.ctx).padStart(5)}  证 ${ev.padStart(2)} 未核 ${uv.padStart(2)}  ${short(r.task || '（没写）', 30)}`;
  });
  out.push(`  —— ${rows.length} 件 · ¥${money.toFixed(2)} · ${steps} 步 · 件均 ¥${(money / rows.length).toFixed(2)}`);
  return out.join('\n');
}


export function buildReview({ s = {}, usage = {}, task = null, partPaths = [], note = '', now = Date.now() } = {}) {
  const g = grade({ s, usage, partPaths });
  const peak = isPeak(new Date(now));
  const money = costOf(usage, peak);
  // 任务账 = 从 fork 起算的那一段；没有起算点就 null，别拿会话账冒充
  const taskMoney = task ? costOf(task, peak) : null;
  const top = Object.entries(usage.tools || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, v]) => `${k} ${v}`)
    .join('、');
  const d = new Date(now);
  const day = d.toISOString().slice(0, 10);
  const hhmm = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const title = short(s.t || note || '一件事', 40).replace(/[\\/:*?"<>|\s（）()]+/g, '-').replace(/^-+|-+$/g, '');
  const name = `${day}-${hhmm}-${title || '一件事'}.md`;

  const md = [
    `# 回档 ${day} · ${short(s.t || note || '（没写任务）', 60)}`,
    '',
    '## 做完什么',
    note || s.stop || '（没写）',
    '',
    '## 账（来自会话日志，不靠记忆）',
    ...(task
      ? [
          `- 本任务：${task.calls || 0} 步 · ¥${taskMoney.toFixed(2)}${peak ? '（峰价）' : ''} · 上下文末值 ${human(task.ctx)}${task.from ? '' : '（没有 fork 起算点，按整会话算）'}`,
          `- 会话累计：${usage.calls || 0} 步 · ¥${money.toFixed(2)}`,
        ]
      : [`- ${usage.calls || 0} 步 · ¥${money.toFixed(2)}${peak ? '（峰价）' : ''} · 上下文末值 ${human(usage.ctx)}`]),
    `- 工具：${top || '（没调工具）'}`,
    `- 单次最大输出：${human(usage.maxTool)} 字`,
    '',
    '## 台面准不准',
    `- 手边 ${(s.at || []).length} 件，真用了 ${g.used.length} 件`,
    g.idle.length ? `- 白上：${g.idle.join('、')}` : '- 白上：无',
    g.extra.length ? `- 漏件：${g.extra.join('、')}` : '- 漏件：无',
    '',
    '## 测评',
    ...(g.tips.length ? g.tips.map((t) => `- ${t}`) : ['- 没发现问题']),
    '',
    '## 下次第一步',
    s.next || '（没写）',
    '',
  ].join('\n');
  return { md, name, grade: g, money, taskMoney };
}
