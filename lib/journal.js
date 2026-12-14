/**
 * 仓库入库口：每轮结束把「用户说了什么 / 她回了什么 / 用了哪些工具」抄一行进 journal。
 * 只记不判，不当记忆用——叉车以后从这里搬货。
 *
 * 另有一条窄路：闲聊那几轮不进 journal 正文，只留一行"聊了什么"给记忆库，
 * 免得三个月后翻记录全是"在吗/哈哈"，还占着要重发的位置。
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CLIP = 600;

/** 去掉换行、压成一行、截断 */
export function clip(text, n = CLIP) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, n);
}

/** 一句话结论：取第一句，没有标点就截断。闲聊只存这么长 */
export function gist(text, n = 80) {
  const t = clip(text, 400);
  if (!t) return '';
  const m = t.match(/^[\s\S]*?[。！？!?；;]/);
  const head = m ? m[0] : t;
  return head.length > n ? `${head.slice(0, n)}…` : head;
}

/** 从消息内容数组里取纯文本 */
export function textOf(message) {
  const parts = Array.isArray(message?.content) ? message.content : [];
  return parts
    .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
}

/** 是不是真人说的话（runtime-context / skill-catalog / time-context 这些都算系统注入） */
export function isHumanUserMessage(message) {
  const kind = message?.source?.kind;
  if (kind && kind !== 'user') return false;
  const t = textOf(message);
  if (!t) return false;
  if (t.startsWith('<system-reminder>')) return false;
  return true;
}

/** 估算一个值里有多少字符（用于记"这轮读了/用了多少"） */
export function sizeOf(v, depth = 0) {
  if (v == null || depth > 6) return 0;
  if (typeof v === 'string') return v.length;
  if (typeof v === 'number' || typeof v === 'boolean') return 0;
  if (Array.isArray(v)) return v.reduce((n, x) => n + sizeOf(x, depth + 1), 0);
  if (typeof v === 'object') {
    if (typeof v.text === 'string') return v.text.length;
    if (Array.isArray(v.content)) return sizeOf(v.content, depth + 1);
    let n = 0;
    for (const k of Object.keys(v)) n += sizeOf(v[k], depth + 1);
    return n;
  }
  return 0;
}

/** 落一行到 <home>/journal/YYYY-MM-DD.jsonl，返回文件路径 */
export function appendJournal(home, { at = new Date(), sessionId = '', origin = '', user = '', reply = '', turn = 0, tools = [], mode = '' } = {}) {
  const day = at.toISOString().slice(0, 10);
  const dir = join(home, 'journal');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${day}.jsonl`);
  const rec = {
    ts: at.toISOString(),
    session: sessionId,
    origin: origin || '',
    turn: turn || 0,
    mode: mode || '',
    // 闲聊轮的日记里常是台面/进度这类"当时的话"，不是事实；打上标签，recall 不当作回忆
    kind: mode === 'chat' ? 'meta' : '',
    user: clip(user),
    reply: clip(reply),
    tools: Array.isArray(tools) ? tools.slice(-12) : [],
  };
  appendFileSync(file, `${JSON.stringify(rec)}\n`);
  return file;
}

/**
 * 闲聊专线：只留"谁、问了啥、聊出个什么"，一行一条，攒着当记忆。
 * 存两句话：user 原话压到 120 字（未来要认"她提过这事"），gist 是回的结论。
 */
export function appendChatMemory(home, { at = new Date(), sessionId = '', user = '', reply = '', verified = false } = {}) {
  const dir = join(home, 'memory');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'chat.jsonl');
  const rec = {
    ts: at.toISOString(),
    session: sessionId,
    user: clip(user, 120),
    gist: gist(reply, 80),
    // 自动抄的答案一律算未核；被用户确认或 desk memo 过的才允许进 recall
    verified: verified === true,
  };
  appendFileSync(file, `${JSON.stringify(rec)}\n`);
  return file;
}

/**
 * 分档决策日志（gate.jsonl）：每条用户消息一行，记下"怎么判的、哪条规则命中、
 * 用户有没有用口令纠错"。不调模型，纯字句；攒着就是标注数据——以后要升级成
 * 分类器/前端开关，先看这里到底错在哪。
 */
export function appendGate(home, { at = new Date(), sessionId = '', user = '', mode = '', why = '', rule = '', auto = '', prevMode = '' } = {}) {
  try {
    const file = join(home, 'gate.jsonl');
    const rec = {
      ts: at.toISOString(),
      session: sessionId,
      user: clip(user, 160),
      len: String(user || '').length,
      mode,
      why,
      rule,
      auto: auto || '',
      prev: prevMode || '',
    };
    appendFileSync(file, `${JSON.stringify(rec)}\n`);
    return file;
  } catch {
    return '';
  }
}

/** 读 gate.jsonl（坏行跳过；最多留 max 行） */
export function readGate(home, max = 2000) {
  try {
    const lines = readFileSync(join(home, 'gate.jsonl'), 'utf8').split('\n').filter((l) => l.trim());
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

/** 分档决策汇总：按模式/规则计数 + 用户口令纠错的样本（自动会判错、人改对了） */
export function summarizeGate(rows = []) {
  const byMode = {};
  const byRule = {};
  const corrections = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    byMode[r.mode || '?'] = (byMode[r.mode || '?'] || 0) + 1;
    byRule[r.rule || '?'] = (byRule[r.rule || '?'] || 0) + 1;
    if (r.rule === 'forced' && r.auto && r.auto !== r.mode) corrections.push(r);
  }
  return { n: rows.length, byMode, byRule, corrections };
}

/** 把汇总渲染成几行字（案例最多 n 条） */
export function renderGate(rows = [], n = 8) {
  if (!rows.length) return '（gate.jsonl 还是空的：新消息进来才会记）';
  const s = summarizeGate(rows);
  const pct = (v) => `${Math.round((100 * v) / s.n)}%`;
  const out = [
    `分档：${s.n} 条 · ${Object.entries(s.byMode).map(([k, v]) => `${k} ${v}（${pct(v)}）`).join(' · ')}`,
    `规则：${Object.entries(s.byRule).map(([k, v]) => `${k} ${v}`).join(' · ')}`,
    `纠错样本（自动判错、用户口令改对）：${s.corrections.length} 条`,
  ];
  for (const r of s.corrections.slice(-n)) {
    out.push(`  · 「${clip(r.user, 60)}」 自动=${r.auto} → 人定=${r.mode}`);
  }
  return out.join('\n');
}
