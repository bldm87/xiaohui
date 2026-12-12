/**
 * 仓库入库口：每轮结束把「用户说了什么 / 她回了什么 / 用了哪些工具」抄一行进 journal。
 * 只记不判，不当记忆用——叉车以后从这里搬货。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const CLIP = 600;

/** 去掉换行、压成一行、截断 */
export function clip(text, n = CLIP) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, n);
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
export function appendJournal(home, { at = new Date(), sessionId = '', origin = '', user = '', reply = '', turn = 0, tools = [] } = {}) {
  const day = at.toISOString().slice(0, 10);
  const dir = join(home, 'journal');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${day}.jsonl`);
  const rec = {
    ts: at.toISOString(),
    session: sessionId,
    origin: origin || '',
    turn: turn || 0,
    user: clip(user),
    reply: clip(reply),
    tools: Array.isArray(tools) ? tools.slice(-12) : [],
  };
  appendFileSync(file, `${JSON.stringify(rec)}\n`);
  return file;
}
