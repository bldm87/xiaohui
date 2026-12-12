/**
 * 纯逻辑：找会话 id、挑 state 文件、渲染台面。
 * 不注册任何宿主 API，方便单测。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 从 systemPrompt 的 context 里尽力捞出会话 id */
export function sessionIdOf(context) {
  const c = context || {};
  const cands = [c.sessionId, c.session?.id, c.agent?.session?.id, c.agent?.sessionId, c.agent?.id];
  for (const v of cands) {
    if (typeof v === 'string' && v.length > 3) return v;
  }
  return '';
}

/** 先找本会话的，再退回 default。返回 { s, file } */
export function pickState(home, sessionId) {
  const files = [];
  if (sessionId) files.push(join(home, 'state', `${sessionId}.json`));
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

/** 台面文本。内容为空就返回空串（不注入废段） */
export function renderDesk({ s, sessionId, file }) {
  if (!s || typeof s !== 'object') return '';
  const at = Array.isArray(s.at) ? s.at.slice(0, 3).join('\n  ') : '';
  return [
    '【你的台面】（硬盘上的指针，不是记忆）',
    sessionId ? `会话：${sessionId}` : '',
    `做什么：${s.t || ''}`,
    `停在哪：${s.stop || ''}`,
    `下一步：${s.next || ''}`,
    `卡在哪：${s.blocked || '（没有）'}`,
    at ? `手边：\n  ${at}` : '',
    file ? `写回：${file}` : '',
    '（要看内容按路径取；同一个任务里别重读同一份文件。）',
    '（用户只说「在吗」这类没给新任务的话：一句话确认，然后报台面——停在哪、下一步、卡在哪。）',
  ]
    .filter(Boolean)
    .join('\n');
}
