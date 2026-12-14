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

/**
 * 会话还没有自己的 state 时，建一份**空的**。
 * 一件活一个会话：新会话不该背着上一个会话没干完的活（那是旧的"复制 state.json"行为，
 * 会让新会话一开就替上一件活付钱）。真要用旧台面，走 desk find 去翻。
 */
export function ensureSessionState(home, sessionId) {
  if (!sessionId) return '';
  const target = stateFileFor(home, sessionId);
  if (existsSync(target)) return target;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify({ _meta: { created_at: new Date().toISOString() } }, null, 1));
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
  const id = String(sessionId || '').trim();
  if (!id) return join(home, 'state.json');
  // 会话 id 有的带 session- 前缀、有的不带（宿主和 desk 各自叫法不同）。
  // 只认一种的话，DSH_DESK_SESSION 一传短 id 就会落到根 state.json，
  // uv/done 全写进兜底文件——账记了，台面没动。
  const withPrefix = id.startsWith('session-') ? id : `session-${id}`;
  const named = join(home, 'state', `${withPrefix}.json`);
  const bare = join(home, 'state', `${id}.json`);
  try {
    if (existsSync(named)) return named;
    if (existsSync(bare)) return bare;
  } catch {
    /* 目录不可读就按标准名新建 */
  }
  return named;
}

/** 先找本会话的，再退回 default。返回 { s, file } */
export function pickState(home, sessionId) {
  const files = [];
  if (sessionId) files.push(stateFileFor(home, sessionId));
  files.push(join(home, 'state.json'));
  for (const f of files) {
    try {
      if (!existsSync(f)) continue;
      // 带 BOM 的 JSON 会让 JSON.parse 直接抛——那会把整张台面静默清空，
      // 只剩个空壳（实测被编辑器/echo 写过的 state 就是这个下场）
      const s = JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
      if (s && typeof s === 'object') return { s, file: f };
    } catch {
      /* 坏文件跳过，退回下一个 */
    }
  }
  return { s: null, file: '' };
}

/** 原子写 state（临时文件 + rename）；被沙箱拒时退回直接覆盖 */
export function saveState(file, s) {
  if (!file) return false;
  const text = JSON.stringify(s, null, 1);
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, text);
    renameSync(tmp, file);
    return true;
  } catch {
    // 台面目录常在 junction 外（E:\dsh-mem），「新建临时文件 + rename」会被沙箱判成新建；
    // 直接覆盖已有文件一般仍允许——原子性差一点，但总比 agent 调 CLI 写不进去强。
    try {
      writeFileSync(file, text);
      return true;
    } catch {
      return false;
    }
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

/** 证据最多留几条（只留最近的：旧的证据不是证据，是历史） */
export const EVIDENCE_CAP = 6;

/**
 * 记一条"可指的证据"：断言要落到 path:行 上，不是落到"我刚才说过"。
 * 为什么是证据而不是对话：前三轮里只放着我说过的话，放不下文件里到底写了什么；
 * 拿对话当样本，验的是自洽，不是真假。
 */
export function addEvidence(s, { path = '', loc = '', why = '' } = {}, now = Date.now()) {
  const next = { ...(s || {}) };
  const p = String(path || '').trim();
  if (!p) return touch(next);
  const list = Array.isArray(next.ev) ? next.ev.slice() : [];
  const item = { path: p, loc: String(loc || '').trim(), why: short(why, 40), at: new Date(now).toISOString() };
  const i = list.findIndex((e) => e && e.path === item.path && e.loc === item.loc);
  if (i !== -1) list.splice(i, 1);
  list.push(item);
  // 超了先丢"只记了读过、没指认行"的那种：真正指到行上的证据留着
  while (list.length > EVIDENCE_CAP) {
    const i = list.findIndex((e) => e && e.path && !e.loc && !e.why);
    if (i !== -1) list.splice(i, 1);
    else list.shift();
  }
  next.ev = list;
  return touch(next);
}

/** 证据写成 path:行；没有行就是整个文件 */
export function evidenceLabel(ev) {
  if (!ev || !ev.path) return '';
  return ev.loc ? `${ev.path}:${ev.loc}` : ev.path;
}

/**
 * 解析 `desk ev` 的参数：`<路径>[:<行>[-<行>]] | <为什么>`。
 * 用 `|` 分开——路径里不会有 `|`，但可能有空格。
 */
export function parseEvidence(arg = '') {
  const [left, ...tail] = String(arg || '').split('|');
  let path = left.trim();
  let loc = '';
  const m = path.match(/^(.*?):(\d+(?:-\d+)?)$/);
  if (m) {
    path = m[1].trim();
    loc = m[2];
  }
  return { path, loc, why: tail.join('|').trim() };
}

/**
 * 验证块：档位只管"读多少"，验证不管档位——但**只出得起一行**，不出就不出。
 * 轻档：一行规则，不带清单（闲聊里连这条都不该出现）。
 * 中/重档：带最多 3 条本轮指认过的证据 + 一句"落不上就标未核实"。
 */
export function renderVerify(s, level = '') {
  const lv = String(level || (s && s.level) || '轻').trim() || '轻';
  const all = Array.isArray(s && s.ev) ? s.ev : [];
  const named = all.filter((e) => e && e.path && (e.loc || e.why)).slice(-3);
  if (lv === '轻') {
    if (!named.length) return '';
    return '核一遍：断言要指到证据，指不到就标「未核实」（别拿对话前三轮当证据）';
  }
  const head = '核一遍（同轮自查，不另开调用）：';
  const body = named.length
    ? named.map((e) => `  · ${evidenceLabel(e)}${e.why ? `（${e.why}）` : ''}`)
    : ['  · 这轮还没指认证据：读完用 desk ev "<路径>:<行> | <为什么>" 记一笔'];
  return [head, ...body, '  断言落在哪条？落不上→标「未核实」；跟上一轮说的冲突→先说冲突。'].join('\n');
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
    // 存全文长度：reply 本身被截到 120 字，拿它算"上轮超没超"永远超不了
    replyLen: String(reply || '').length,
    tools: Array.isArray(tools) ? tools.slice(-8) : [],
  };
  return autoBumpLevel(next, { reply, now });
}

/**
 * 自动升档的阈值：攒够信号才升，不为一句话的波动升。
 * 卡住/超字数各要连续 2 轮，自报未核实要累计 3 处。
 */
export const AUTO_LEVEL = { stuck: 2, over: 2, uv: 3 };

/**
 * 档位自动升级：只看能数出来的信号，不猜心情。
 *   · 卡住：有活（s.t），但 stop/next 两轮一字没变
 *   · 超字数：连续两轮回复超过这一档的字数预算（预算本身来自 TALE 的显式输出预算）
 *   · 未核实：累计 3 处（回复里自报的 + desk uv 记的）
 * 只升不降；手动 desk level 过的这一件不自动升（levelManual）。
 * 不到阈值但已经冒头时只留一句 kicker（"再来一轮就自动升"），升档由它自己做。
 */
export function autoBumpLevel(s, { reply = '', now = Date.now() } = {}) {
  const next = { ...(s || {}) };
  if (!next.t || next.levelManual) return next;
  const lv = String(next.level || '轻').trim() || '轻';
  if (lv === '重') return next;
  const budget = levelWords(lv);
  const prevLen = Number.isFinite(next.last && next.last.replyLen)
    ? next.last.replyLen
    : String((next.last && next.last.reply) || '').length;
  const overStreak = budget > 0 && prevLen > budget ? Number(next.overStreak || 0) + 1 : 0;
  const moved = Boolean(next.stop || next.next);
  const same =
    moved && (next.stop || '') === (next._tierStop ?? '') && (next.next || '') === (next._tierNext ?? '');
  const stuck = same ? Number(next.stuck || 0) + 1 : 0;
  const uv = Number(next.uv || 0) + (String(reply).match(/未核实/g) || []).length;
  next.overStreak = overStreak;
  next.stuck = stuck;
  next.uv = uv;
  next._tierStop = next.stop || '';
  next._tierNext = next.next || '';
  const why = [];
  if (stuck >= AUTO_LEVEL.stuck) why.push(`连续 ${stuck} 轮没推进`);
  if (overStreak >= AUTO_LEVEL.over) why.push(`连着 ${overStreak} 轮超 ${budget} 字`);
  if (uv >= AUTO_LEVEL.uv) why.push(`自报未核实 ${uv} 处`);
  const up = nextLevel(lv);
  if (why.length && up) {
    next.level = up;
    next.levelWhy = why.join('、');
    next.levelAt = new Date(now).toISOString();
    next.escalated = Number(next.escalated || 0) + 1;
    next.overStreak = 0;
    next.stuck = 0;
    next.kicker = '';
  } else if (!why.length) {
    next.kicker =
      stuck === 1
        ? '上一轮 stop/next 没动——再一轮不推进就自动升档'
        : overStreak === 1
          ? `上轮超 ${budget} 字——再来一轮就自动升档`
          : '';
  }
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
  next.ev = [];
  next.uv = 0;
  next.level = '';
  next.levelWhy = '';
  next.escalated = 0;
  next.levelManual = false;
  next.plan = '';
  next.planGate = false;
  next.stuck = 0;
  next.overStreak = 0;
  next.kicker = '';
  if (note) next.done = short(note, 200);
  next._meta = { ...(next._meta || {}), updated_at: new Date(now).toISOString() };
  return next;
}

/**
 * 任务起算点：把「此刻的累计用量」钉进 state，done 时做差就是这一件活的钱。
 * 钉在 fork（上桌）而不是会话开头：一个会话里干三件事，结算要分开，
 * 不然第二件会把第一件的账一起背上，¥/任务 这张表就永远对不上。
 */
export function taskBase(s, usage = {}, now = Date.now()) {
  const next = { ...(s || {}) };
  next._task = {
    at: new Date(now).toISOString(),
    calls: usage.calls || 0,
    miss: usage.miss || 0,
    hit: usage.hit || 0,
    out: usage.out || 0,
  };
  return next;
}

/**
 * 本任务用量 = 现在 − 起算点。
 * 没有起算点（老会话、手改过 state）就当整会话，from 留空——口径要能看出来，不能假装是任务账。
 */
export function taskDelta(usage = {}, s = {}) {
  const base = s && s._task;
  const b = base || { calls: 0, miss: 0, hit: 0, out: 0 };
  const sub = (k) => Math.max(0, (usage[k] || 0) - (b[k] || 0));
  return {
    calls: sub('calls'),
    miss: sub('miss'),
    hit: sub('hit'),
    out: sub('out'),
    ctx: usage.ctx || 0,
    maxTool: usage.maxTool || 0,
    files: usage.files || [],
    tools: usage.tools || {},
    compactions: usage.compactions || 0,
    from: base ? base.at : '',
  };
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

/**
 * 三档输出预算（字）。为什么要有这一行：输出是 ¥4/M 最贵的一档，
 * 而「心里有个期望」等于没有约束——得把数字写进提示词里才算数（TALE 的结论）。
 */
export const LEVEL_WORDS = { 轻: 300, 中: 800, 重: 1500 };

/**
 * 三档步数预算。为什么单独有这一行：一步 = 一次全量重发，
 * 总成本 ≈ 步数 × 上下文。输出只占一五成，步数才是乘法项。
 */
export const LEVEL_STEPS = { 轻: 8, 中: 20, 重: 40 };

export function stepsFor(level) {
  const k = String(level || '').trim();
  return Object.prototype.hasOwnProperty.call(LEVEL_STEPS, k) ? LEVEL_STEPS[k] : 0;
}

/** 档位 → 字数；不认识的档位返回 0（渲染时就不出这一行，别假装有预算） */
export function levelWords(level) {
  const k = String(level || '').trim();
  return Object.prototype.hasOwnProperty.call(LEVEL_WORDS, k) ? LEVEL_WORDS[k] : 0;
}

const LEVEL_ORDER = ['轻', '中', '重'];

/** 升一档；到顶或档位不认识就返回空串（自动升只管往上，不降） */
export function nextLevel(level) {
  const i = LEVEL_ORDER.indexOf(String(level || '').trim());
  return i >= 0 && i < LEVEL_ORDER.length - 1 ? LEVEL_ORDER[i + 1] : '';
}

const HEAVY_WORDS = ['做一', '设计', '创作', '写一篇', '写个', '片子', '视频', '发版', '写文档'];
const MID_WORDS = ['改', '修', '实现', '重构', '插件', '脚本', '加一个', '配置', '测试', '跑一下'];

/**
 * 上桌时先按词估个档：宁可判高，别把大活按轻档跑（升级便宜，降级贵）。
 * 估错了人改一句 desk level 就行——档位不是分类，是这轮的油门。
 */
export function judgeLevel(text = '') {
  const t = String(text || '');
  if (HEAVY_WORDS.some((w) => t.includes(w))) return '重';
  if (MID_WORDS.some((w) => t.includes(w))) return '中';
  return '轻';
}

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
export function hintLines(stats, { ctxLimit = 300000, toolLimit = 8000, stepLimit = 0 } = {}) {
  if (!stats) return '';
  const out = [];
  // 会话刹车：一步 = 整段上下文重发一次，上下文又随步数长——长会话是平方账，
  // 2000 步的会话能到 ¥34。插件把「开新会话」的痛消掉了，就得补一道刹车。
  if (stepLimit > 0 && (stats.calls || 0) >= stepLimit) {
    out.push(`⚠ 本会话 ${stats.calls} 步（刹车线 ${stepLimit}）：再干是平方账——desk done 写交接包，开新会话接着干`);
  }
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

/**
 * 台面只放指针：长句截在标点处，全文留在 state 文件里。
 * 理由：每步都重发一遍台面，粘一整段结论等于每步都替它付一次钱；
 * 真要看细节，按路径读 state 就行——那一步是有意的，不是默认的。
 */
export function clip(text, n = 60) {
  const t = short(text, 2000);
  if (t.length <= n) return t;
  const head = t.slice(0, n);
  const at = Math.max(head.lastIndexOf('；'), head.lastIndexOf('。'), head.lastIndexOf('，'));
  const body = at >= Math.floor(n * 0.5) ? head.slice(0, at) : head;
  return `${body}…`;
}

/** 下一步只摆第一条，剩下的报个数；全文在 state 里，别每步背一遍 */
export function nextPointer(next = '', n = 60) {
  const t = String(next || '').trim();
  const first = t.match(/1\)\s*([\s\S]*?)(?=\s*2\)|$)/);
  const total = (t.match(/\d\)/g) || []).length;
  const head = clip(first ? first[1] : t, n);
  return total > 1 ? `${head}（还有 ${total - 1} 条在 state）` : head;
}

/**
 * 开口之前先分档：这轮是闲聊，还是工程？
 * 只用本地信号，不另请一次模型——判错一次只影响这一轮，代价是一整段台面白付。
 * 返回 { mode: 'work' | 'ask' | 'chat', why }
 *   work：明摆着的工程（给了路径/附件/@，或明确动作 + 具体宾语）
 *   ask ：像工程但不结实（说了"弄一下""搞搞"），先问一句再上台面
 *   chat：一句"在吗""晚安"这种——不注入台面，聊完只记一行
 *   认不准就留在 work：把台面撤了而其实在干活，比多摆一轮贵得多
 */
export function classifyTurn(text, prev = null) {
  const raw = String(text || '').trim();
  const t = short(raw, 400);
  if (!t) return { mode: 'chat', why: '空消息', rule: 'empty' };

  // 上一轮问过"要不要开工"，这轮是应答：直接进工程，不再问第二遍
  const yes = /^(要|好|行|可以|开|开始|弄吧|做吧|来吧|干吧|嗯+(要|好|行|开)|对|继续|接着|那就)/;
  if (prev && prev.mode === 'ask' && yes.test(t) && t.length <= 12) {
    return { mode: 'work', why: '应答上一轮的"要不要开工"', rule: 'yes' };
  }

  const pathy = /(?:[A-Za-z]:[\\/]|(?:^|\s)[~.]?[\\/]?\w[\w.-]*[\\/]\w|@[\w./\\-]{2,}|附件|截图)/;
  const verb = /(改|修|写|做|加|删|装|跑|运行|测|部署|重构|迁移|接入|拆分|拆|压缩|压|生成|导出|整理|排查|查一下|看一下|读一下|翻一下|重写|升级|换|补|接上)/;
  // "调整""完整"这种词里也带"整"，光看单字会把长句判成含糊派活
  const vague = /(弄|搞|整|安排|处理)(一下|下|个|点)/;
  const chat =
    /^(在吗|在么|在不在|哈+|嗯+|哦+|好的?|谢谢|谢啦|晚安|早安|午安|吃了吗|你觉得|你说|是不是|为什么|为啥|怎么样|吗|呢)/;
  // 陈述句闲聊：寒暄、生活、情绪——没有工程动词，才轮到这里判
  const life = /(累|困|饿|无聊|烦|心情|emo|吃了?(没|吗)|吃啥|吃什么|天气|在干嘛|在干啥|干啥呢|睡了吗|起床|今天吃|最近怎么)/;

  // 用户自己指定档：比词表分类可靠，半自动优先（前缀：闲聊：/工程：）
  // 同时记下"词表本来会怎么判"——这就是带标注的纠错样本，供 desk gate 分析
  const forcedChat = /^(闲聊|聊天|聊会|随便聊)[:：\s]/;
  const forcedWork = /^(工程|开工|干活)[:：\s]/;
  if (forcedChat.test(t) || forcedWork.test(t)) {
    const mode = forcedChat.test(t) ? 'chat' : 'work';
    const rest = t.replace(forcedChat, '').replace(forcedWork, '').trim();
    const auto = rest ? classifyTurn(rest, prev).mode : mode;
    return { mode, why: mode === 'chat' ? '用户指定闲聊' : '用户指定工程', rule: 'forced', auto };
  }

  if (pathy.test(t)) return { mode: 'work', why: '给了路径/附件', rule: 'path' };
  if (verb.test(t) && t.length >= 5) return { mode: 'work', why: '明确动作', rule: 'verb' };
  if (vague.test(t)) return { mode: 'ask', why: '动作含糊', rule: 'vague' };
  if (chat.test(t)) return { mode: 'chat', why: '闲聊开场', rule: 'chat-open' };
  if (life.test(t)) return { mode: 'chat', why: '生活寒暄', rule: 'life' };
  // 拿不准就摆着：把台面撤了而其实在干活，比多摆一轮贵得多
  return { mode: 'work', why: '没抓到工程信号，但不像闲聊', rule: 'fallback' };
}

/**
 * 计划模式先走半自动：中/重档开工前报一张 3 行以内的草图，报完直接开做，
 * 不岔一个"等你点头"的动作——真卡了用户会喊停，不会看着你跑偏。
 * 草图落盘（desk plan）之后台面只摆它，不再每轮提醒怎么写。
 */
export function renderPlan(s, level = '') {
  if (!s || typeof s !== 'object') return '';
  if (s.plan) return `草图（已报，直接开做；用户喊停才停）：${clip(s.plan, 120)}`;
  const lv = String(level || s.level || '轻');
  if (!s.planGate || (lv !== '中' && lv !== '重')) return '';
  return `计划（半自动·${lv}档）：先发 3 行以内草图——做什么、先动哪、怎么验——然后直接开做；草图写回：desk plan "<草图>"`;
}

/** 问了"要不要开工"之后，台面只留一句话，别摆整张桌子 */
export function renderAsk(s) {
  const t = s && s.t ? `上一件活是「${short(s.t, 40)}」` : '手上没有没干完的活';
  return [
    '【这轮还没上台面】',
    `这句话像是在派活，但不确定——先问一句"要开工吗"，再拼台面。${t}。`,
    '（用户说不用，就当闲聊聊完；说用，再按 desk 流程走。）',
  ].join('\n');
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

  // 没定档就按轻档算：闲聊这类没有交付物的活最容易一路铺开，默认给个刹车
  const lv = s.level || '轻';
  const budget = levelWords(lv);
  // 上轮到底写了多少：光有预算没人对账，等于没有
  const prevChars = Number.isFinite(s.last && s.last.replyLen) ? s.last.replyLen : String((s.last && s.last.reply) || '').length;
  const prevOver = budget > 0 && prevChars > budget;
  const verify = renderVerify(s, lv);
  const lines = [
    '【你的台面】（硬盘上的指针，不是记忆）',
    sessionId ? `会话：${sessionId}` : '',
    s.t ? `做什么：${s.t}` : '',
    s.stop ? `停在哪：${clip(s.stop, 90)}` : '',
    s.next ? `下一步：${nextPointer(s.next, 60)}` : '',
    // 验证过的判断要当结论用：写在这里等于"别再重议"，不是待办
    Array.isArray(s.fixed) && s.fixed.length
      ? `已定（别重议）：${s.fixed.slice(0, 3).map((x) => clip(x, 26)).join('；')}${s.fixed.length > 3 ? `（还有 ${s.fixed.length - 3} 条）` : ''}`
      : '',
    `卡在哪：${s.blocked || '（没有）'}`,
    levelWords(lv) ? `这轮输出 ≤${budget} 字（${s.level ? `${lv}档` : '未定档·暂按轻'}；估错了 desk level 轻/中/重）` : '',
    // 光有数字没人照做：把"什么样算短"和"上轮做到没"一起摆出来
    budget > 0
      ? `输出口（${lv}档）：闲聊像发微信——1–3 句，不列清单、不复述、不总结；要动手就先调工具，别先写“我去看看”，工具回来只留一句结论。`
      : '',
    prevOver ? `上一轮写了 ${prevChars} 字，超 ${lv}档 ${budget}——这轮往回收。` : '',
    s.levelWhy ? `档位自动升到${lv}档：${clip(s.levelWhy, 40)}（不满意就 desk level 轻/中/重 定死）` : '',
    s.kicker ? `该升档了：${clip(s.kicker, 46)}` : '',
    renderPlan(s, lv),
    stepsFor(lv) ? `这轮最多 ${stepsFor(lv)} 步（${lv}档；一步 = 一次全量重发，能合批就合批）` : '',
    verify ? verify : '',    at ? `手边：\n  ${at}` : '',
    lastLine,
    assemble ? assemble : '',
    account ? account : '',
    hints ? hints : '',
    read ? `已读（别重读）：${read}` : '',
    file ? `写回：${file}` : '',
    stale ? `⚠ 台面已经 ${age} 分钟没更新了——这轮结束前把 stop/next 改掉（或跑 desk touch）。` : '',
    '拼装：开工前按事情挑件（desk fork "<任务>" 或 skill workbench-assemble）；干完 desk done。',
    // 用户提方案时最容易犯的错：直接开做，不查是不是早有共识
    '（用户提了个方案：先花一步查现成的——平台有没有配置项、网上有没有同款、机制和坑在哪——再动手。）',
    !s.t && s.done ? `上一件已归档：${clip(s.done, 60)}（要接着干就说一声，按回档取指针，别凭记忆）` : '',
    cmd ? `记已读：${cmd} read <路径>（同一个任务别重读）` : '（要看内容按路径取；同一个任务里别重读同一份文件。）',
    '（用户只说「在吗」这类没给新任务的话：一句话确认，然后报台面——停在哪、下一步、卡在哪。）',
  ];
  return lines.filter(Boolean).join('\n');
}

/** 读一份 JSONL，坏行跳过，只留最近 max 行 */
function readJsonl(file, max = 400) {
  try {
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
    const rows = [];
    for (const line of lines.slice(-max)) {
      try {
        rows.push(JSON.parse(line));
      } catch {
        /* 半行/坏行 */
      }
    }
    return rows;
  } catch {
    return [];
  }
}

/**
 * 记忆库检索——**只在卡住时**由 agent 手动调用，不注入系统提示词。
 * 按 tiers §4：闲聊一条都不查；出现升级信号（指代不明、被追问、提旧事）才查。
 * 顺序/优先级：summary（memo 写，最可信）→ 已核实的 chat（verified）→ journal；三个词全命中才算命中。
 * 未核实的 chat gist、闲聊轮的 journal（kind=meta）都不参与回忆。
 * 返回 { lines, total, missed }；空手不在这里写日志，由 CLI 记「记忆库漏了」。
 */
export function recallMemory(home, query, { limit = 3, maxDays = 7 } = {}) {
  const q = short(query, 80);
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { lines: [], total: 0, missed: true, query: '' };
  const day = (ts) => String(ts || '').slice(0, 10);
  const matches = (...parts) => {
    const hay = parts.filter(Boolean).join(' ').toLowerCase();
    return tokens.every((t) => hay.includes(t));
  };
  const hits = [];
  const add = (ts, line, tier) => hits.push({ ts: String(ts || ''), line, tier });

  // 三路信任度：summary（人手用 memo 写的，最可信）> 已核实的 chat > journal；同层里新的排前面
  for (const rec of readJsonl(join(home, 'memory', 'summary.jsonl'))) {
    if (matches(rec.text)) add(rec.ts, `记忆[${day(rec.ts)}] ${short(rec.text, 160)}`, 0);
  }
  for (const rec of readJsonl(join(home, 'memory', 'chat.jsonl'))) {
    // 自动抄下的闲聊回答默认未核（verified 缺省/为 false 都算未核），不进回忆
    if (rec.verified !== true) continue;
    if (matches(rec.user, rec.gist)) {
      add(rec.ts, `闲聊[${day(rec.ts)}] 用户：${short(rec.user, 56)} → 她：${short(rec.gist, 56)}`, 1);
    }
  }

  let files = [];
  try {
    files = readdirSync(join(home, 'journal'))
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .sort()
      .reverse()
      .slice(0, maxDays);
  } catch {
    /* 没有 journal 目录 */
  }
  for (const f of files) {
    for (const rec of readJsonl(join(home, 'journal', f)).reverse()) {
      // 闲聊轮日记里的台面话/进度话不是事实（如"等你哪天说想读"），不参与回忆
      if (rec.kind === 'meta' || rec.mode === 'chat') continue;
      if (matches(rec.user, rec.reply)) {
        add(rec.ts, `日记[${day(rec.ts)}] 用户：${short(rec.user, 50)} → 回：${short(rec.reply, 50)}`, 2);
      }
    }
  }

  // 先按信任度分层（summary 先），同层里新的排前面
  hits.sort((a, b) => (a.tier - b.tier) || String(b.ts).localeCompare(String(a.ts)));
  return { lines: hits.slice(0, limit).map((h) => h.line), total: hits.length, missed: hits.length === 0, query: q };
}
