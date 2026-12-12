/**
 * 纯逻辑：找会话 id、挑 state 文件、改 state、渲染台面、叉车装货。
 * 不注册宿主 API，方便单测。
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export const READ_CAP = 20;
export const FORK_BUDGET = 6000;

/** 压成一行并截断 */
export function short(text, n = 120) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, n);
}

/** 子 agent（委派出来的）不该看到主会话的台面 */
export function isSubagent(agent) {
  try {
    return agent?.session?.header?.origin === 'subagent';
  } catch {
    return false;
  }
}

/** 会话还没有自己的 state 时，从 default 复制一份，免得多个会话抢同一个文件 */
export function ensureSessionState(home, sessionId) {
  if (!sessionId) return '';
  const target = stateFileFor(home, sessionId);
  if (existsSync(target)) return target;
  const def = join(home, 'state.json');
  try {
    if (!existsSync(def)) return '';
    const raw = readFileSync(def, 'utf8');
    JSON.parse(raw); // 坏的不要复制
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, raw);
    return target;
  } catch {
    return '';
  }
}

/** 在台面目录放一个能直接跑的命令：优先用 DSH 自带的 node，没有才退回 PATH 里的 node */
export function ensureCliWrapper(home, cli, platform = process.platform) {
  const win = platform === 'win32';
  const file = join(home, win ? 'desk.cmd' : 'desk');
  const body = win
    ? `@echo off\r\nsetlocal\r\nif defined DSH_NODE_EXECUTABLE (\r\n  set "ELECTRON_RUN_AS_NODE=1"\r\n  "%DSH_NODE_EXECUTABLE%" "${cli}" %*\r\n) else (\r\n  node "${cli}" %*\r\n)\r\n`
    : `#!/bin/sh\nif [ -n "$DSH_NODE_EXECUTABLE" ]; then\n  ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" "${cli}" "$@"\nelse\n  node "${cli}" "$@"\nfi\n`;
  try {
    writeFileSync(file, body);
    if (!win) chmodSync(file, 0o755);
    return file;
  } catch {
    return '';
  }
}

/** 从 systemPrompt 的 context 里尽力捞出会话 id */
export function sessionIdOf(context) {
  const c = context || {};
  const cands = [c.sessionId, c.session?.id, c.agent?.session?.id, c.agent?.sessionId, c.agent?.id];
  for (const v of cands) {
    if (typeof v === 'string' && v.length > 3) return v;
  }
  return '';
}

export function stateFileFor(home, sessionId) {
  return sessionId ? join(home, 'state', `${sessionId}.json`) : join(home, 'state.json');
}

/** 先找本会话的，再退回 default。返回 { s, file } */
export function pickState(home, sessionId) {
  const files = [];
  if (sessionId) files.push(stateFileFor(home, sessionId));
  files.push(join(home, 'state.json'));
  for (const f of files) {
    try {
      if (!existsSync(f)) continue;
      const s = JSON.parse(readFileSync(f, 'utf8'));
      if (s && typeof s === 'object') return { s, file: f };
    } catch {
      /* 坏文件跳过，退回下一个 */
    }
  }
  return { s: null, file: '' };
}

/** 原子写 state（临时文件 + rename） */
export function saveState(file, s) {
  if (!file) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(s, null, 1));
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** 记一笔"读过了"（去重、截断到 READ_CAP），返回新的 state */
export function addRead(s, file) {
  const next = { ...(s || {}) };
  const list = Array.isArray(next.read) ? next.read.slice() : [];
  const clean = String(file || '').trim();
  if (clean) {
    const i = list.indexOf(clean);
    if (i !== -1) list.splice(i, 1);
    list.push(clean);
    while (list.length > READ_CAP) list.shift();
  }
  next.read = list;
  return touch(next);
}

/** 打上"刚更新过"的时间戳 */
export function touch(s, now = Date.now()) {
  const next = { ...(s || {}) };
  next._meta = { ...(next._meta || {}), updated_at: new Date(now).toISOString() };
  return next;
}

/** 台面多少分钟没更新了（没有时间戳返回 null） */
export function deskAgeMinutes(s, now = Date.now()) {
  const at = s && s._meta && s._meta.updated_at;
  if (!at) return null;
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  return Math.round((now - t) / 60000);
}

/** 这一轮结束时自动写回：只记"上一轮"，不猜 stop/next */
export function markLast(s, { user = '', reply = '', tools = [], now = Date.now() } = {}) {
  const next = { ...(s || {}) };
  next.last = {
    ts: new Date(now).toISOString(),
    user: short(user, 120),
    reply: short(reply, 120),
    tools: Array.isArray(tools) ? tools.slice(-8) : [],
  };
  return next;
}

/** 归位：清空任务相关字段，留一句"上一件是什么" */
export function markDone(s, note = '', now = Date.now()) {
  const next = { ...(s || {}) };
  next.t = '';
  next.stop = '';
  next.next = '';
  next.blocked = '';
  next.at = [];
  next.read = [];
  if (note) next.done = short(note, 200);
  next._meta = { ...(next._meta || {}), updated_at: new Date(now).toISOString() };
  return next;
}

const CODE_WORDS = ['代码', '插件', '守卫', '图纸', '脚本', '改', '修', '写一个', '实现', '重构', '加一个'];
const DATA_WORDS = ['数据', '影子', '统计', '轮次', '日志', '报告', '成本'];

/** 按任务里的词打标记（和 fork.py 同一套） */
export function forkFlags(text = '', targets = {}) {
  const hitTarget = Object.keys(targets).some((k) => text.includes(k));
  return {
    code: CODE_WORDS.some((w) => text.includes(w)) || hitTarget,
    data: DATA_WORDS.some((w) => text.includes(w)),
    always: true,
  };
}

/** 把 source 解析成文件列表；支持 target 和 style/*.md 这种简单通配 */
function resolveSource(src, text, targets, home) {
  if (src === 'target') {
    for (const [k, v] of Object.entries(targets || {})) {
      if (text.includes(k)) return [v];
    }
    return [];
  }
  const p = /^[A-Za-z]:[\\/]/.test(src) || src.startsWith('/') ? src : join(home, src);
  if (p.includes('*')) {
    const dir = dirname(p);
    const pat = p.split(/[\\/]/).pop();
    const re = new RegExp(`^${pat.replace(/\./g, '\\.').replace(/\*/g, '.*')}$`);
    try {
      return readdirSync(dir)
        .filter((n) => re.test(n))
        .map((n) => join(dir, n))
        .sort();
    } catch {
      return [];
    }
  }
  return existsSync(p) ? [p] : [];
}

/** 叉车：算出这次读哪几份、各读多少字，装满就停 */
export function forkPlan(cfg = {}, text = '', home = '', now = Date.now()) {
  const budget = Number(cfg.budget ?? FORK_BUDGET);
  const targets = cfg.targets || {};
  const flags = forkFlags(text, targets);
  const items = (cfg.forklifts || []).slice().sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));
  const picked = [];
  const skipped = [];
  let total = 0;
  for (const it of items) {
    const when = it.when || 'always';
    if (when !== 'always' && !flags[when]) {
      skipped.push({ id: it.id, why: `when=${when} 不匹配` });
      continue;
    }
    const files = resolveSource(it.source, text, targets, home);
    if (!files.length) {
      skipped.push({ id: it.id, why: '文件不在' });
      continue;
    }
    for (const f of files) {
      let size = 0;
      try {
        size = readFileSync(f, 'utf8').length;
      } catch {
        continue;
      }
      const take = Math.min(size, Number(it.max_chars ?? 800), Math.max(0, budget - total));
      if (take <= 0) {
        skipped.push({ id: it.id, why: '预算满了', chars: size });
        continue;
      }
      total += take;
      picked.push({ id: it.id, path: f, take, size });
    }
  }
  return {
    cue: Object.keys(flags).filter((k) => flags[k]),
    budget,
    total,
    picked,
    skipped,
    at: new Date(now).toISOString(),
  };
}

/** 叉车计划的可读输出 */
export function renderFork(p) {
  const lines = [`【叉车】cue=${p.cue.join(',') || '（无）'}  预算 ${p.budget} 字  实读 ${p.total} 字`];
  for (const x of p.picked) lines.push(`  + ${x.id} ${x.take}/${x.size} 字  ${x.path}`);
  for (const s of p.skipped) {
    lines.push(`  - ${s.id} （${s.why}${s.chars ? `，${s.chars} 字` : ''}）`);
  }
  return lines.join('\n');
}

/** 默认叉车配置（第一次用时写盘） */
export function defaultForkConfig() {
  return {
    budget: FORK_BUDGET,
    targets: {},
    forklifts: [
      { id: 'state', when: 'always', source: 'state.json', max_chars: 800, priority: 100 },
      { id: 'plan', when: 'always', source: 'plan/current.yaml', max_chars: 1200, priority: 95 },
      { id: 'style', when: 'always', source: 'style/*.md', max_chars: 900, priority: 90 },
    ],
  };
}

/** 读装配单（工具面）：没有就是 all */
export function readAssemble(home) {
  try {
    const raw = readFileSync(join(home, 'assemble.json'), 'utf8');
    const s = JSON.parse(raw);
    if (s && s.mode === 'only' && Array.isArray(s.allow)) return { mode: 'only', allow: s.allow.filter((x) => typeof x === 'string') };
    return { mode: 'all' };
  } catch {
    return { mode: 'all' };
  }
}

/** 装配单的一行摘要 */
export function renderAssemble(sheet) {
  if (!sheet || sheet.mode !== 'only' || !sheet.allow.length) return '工具面：all';
  return `工具面：${sheet.allow.join('、')}`;
}

/** deepseek-flash 官方价（元/百万 token） */
export const PRICE = {
  idle: { miss: 1, hit: 0.02, out: 4 },
  peak: { miss: 2, hit: 0.04, out: 8 },
};

/** 北京时间周一至周五 9-12、14-18 是高峰 */
export function isPeak(d = new Date()) {
  const day = d.getDay();
  if (day === 0 || day === 6) return false;
  const h = d.getHours();
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}

/** 一次会话的估算费用（元） */
export function costOf(stats, peak = false) {
  const p = peak ? PRICE.peak : PRICE.idle;
  const s = stats || {};
  return ((s.miss || 0) * p.miss + (s.hit || 0) * p.hit + (s.out || 0) * p.out) / 1e6;
}

/** 把 123456 写成 123k / 1.2M */
export function human(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}k`;
  return String(Math.round(v));
}

/** 台面上的账：步数 / 钱 / 上下文 / 命中率 */
export function accountLine(stats, now = new Date()) {
  if (!stats || !stats.calls) return '';
  const peak = isPeak(now);
  const pct = stats.miss + stats.hit > 0 ? Math.round((stats.hit / (stats.miss + stats.hit)) * 100) : 0;
  return `账：本会话 ${stats.calls} 步 · ¥${costOf(stats, peak).toFixed(2)}${peak ? '（峰）' : ''} · 上下文 ${human(stats.ctx)} · 命中 ${pct}%`;
}

/** 超阈值时的提醒 */
export function hintLines(stats, { ctxLimit = 300000, toolLimit = 8000 } = {}) {
  if (!stats) return '';
  const out = [];
  if ((stats.ctx || 0) > ctxLimit) out.push(`⚠ 上下文 ${human(stats.ctx)}：跑 /compact 或开新会话再干`);
  if ((stats.maxTool || 0) > toolLimit) out.push(`⚠ 上次最大工具输出 ${human(stats.maxTool)} 字：read 用 offset/limit，grep 加 include`);
  return out.join('\n');
}

/**
 * 轮结束时该不该自己压一刀。
 * 判据用账行里那个真实的 ctx（provider 报的 input+hit），不是宿主的 chars/4 估算——
 * 所以 42 万就是 42 万，中文也不打折。
 *
 * @param stats - 本会话的 meter（ctx/calls）
 * @param limit - 真实 token 阈值；0 或负数表示关掉自动压
 * @param minCalls - 至少跑过这么多步才压（防止刚开局就压）
 * @returns 是否该压
 */
export function shouldAutoCompact(stats, limit, minCalls = 20) {
  if (!stats || !limit || limit <= 0) return false;
  if ((stats.calls || 0) < minCalls) return false;
  return (stats.ctx || 0) >= limit;
}

/** 台面文本。内容为空就返回空串（不注入废段） */
export function renderDesk({ s, sessionId, file, now = Date.now(), staleMinutes = 30, cmd = '', assemble = '', account = '', hints = '' }) {
  if (!s || typeof s !== 'object') return '';
  const at = Array.isArray(s.at) ? s.at.slice(0, 3).join('\n  ') : '';
  const read = Array.isArray(s.read) && s.read.length ? s.read.slice(-5).join('、') : '';
  const age = deskAgeMinutes(s, now);
  const stale = age !== null && age >= staleMinutes;
  const last = s.last;
  const lastLine = last
    ? `上一轮：${short(last.user, 30) || '（用户没说话）'} → ${short(last.reply, 30) || '（没回）'}`
    : '';

  const lines = [
    '【你的台面】（硬盘上的指针，不是记忆）',
    sessionId ? `会话：${sessionId}` : '',
    s.t ? `做什么：${s.t}` : '',
    s.stop ? `停在哪：${s.stop}` : '',
    s.next ? `下一步：${s.next}` : '',
    `卡在哪：${s.blocked || '（没有）'}`,
    at ? `手边：\n  ${at}` : '',
    lastLine,
    assemble ? assemble : '',
    account ? account : '',
    hints ? hints : '',
    read ? `已读（别重读）：${read}` : '',
    file ? `写回：${file}` : '',
    stale ? `⚠ 台面已经 ${age} 分钟没更新了——这轮结束前把 stop/next 改掉（或跑 desk touch）。` : '',
    '拼装：开工前按事情挑件（desk fork "<任务>" 或 skill workbench-assemble）；干完 desk done。',
    cmd ? `记已读：${cmd} read <路径>（同一个任务别重读）` : '（要看内容按路径取；同一个任务里别重读同一份文件。）',
    '（用户只说「在吗」这类没给新任务的话：一句话确认，然后报台面——停在哪、下一步、卡在哪。）',
  ];
  return lines.filter(Boolean).join('\n');
}
