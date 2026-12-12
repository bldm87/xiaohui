/**
 * 纯逻辑：找会话 id、挑 state 文件、改 state、渲染台面。
 * 不注册宿主 API，方便单测。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const READ_CAP = 20;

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

/** 台面文本。内容为空就返回空串（不注入废段） */
export function renderDesk({ s, sessionId, file, now = Date.now(), staleMinutes = 30 }) {
  if (!s || typeof s !== 'object') return '';
  const at = Array.isArray(s.at) ? s.at.slice(0, 3).join('\n  ') : '';
  const read = Array.isArray(s.read) && s.read.length ? s.read.slice(-5).join('、') : '';
  const age = deskAgeMinutes(s, now);
  const stale = age !== null && age >= staleMinutes;

  const lines = [
    '【你的台面】（硬盘上的指针，不是记忆）',
    sessionId ? `会话：${sessionId}` : '',
    `做什么：${s.t || ''}`,
    `停在哪：${s.stop || ''}`,
    `下一步：${s.next || ''}`,
    `卡在哪：${s.blocked || '（没有）'}`,
    at ? `手边：\n  ${at}` : '',
    read ? `已读（别重读）：${read}` : '',
    file ? `写回：${file}` : '',
    stale ? `⚠ 台面已经 ${age} 分钟没更新了——这轮结束前把 stop/next 改掉（或跑 desk-cli touch）。` : '',
    '（要看内容按路径取；读完用 desk-cli read <路径> 记一笔，同一个任务别重读。）',
    '（用户只说「在吗」这类没给新任务的话：一句话确认，然后报台面——停在哪、下一步、卡在哪。）',
  ];
  return lines.filter(Boolean).join('\n');
}
