import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { apply } from '../lib/index.js';
import { appendGate, appendJournal, clip, isHumanUserMessage, readGate, renderGate, sizeOf, summarizeGate, textOf } from '../lib/journal.js';

function home() {
  return mkdtempSync(join(tmpdir(), 'dsh-desk-'));
}

test('isHumanUserMessage 只认真人说的话', () => {
  assert.equal(isHumanUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '在吗' }] }), true);
  assert.equal(isHumanUserMessage({ content: [{ type: 'text', text: '没 source 也算' }] }), true);
  assert.equal(isHumanUserMessage({ source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '<system-reminder>\nx' }] }), false);
  assert.equal(isHumanUserMessage({ source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '<system-reminder>\nA skill' }] }), false);
  assert.equal(isHumanUserMessage({ source: { kind: 'user-approval' }, content: [{ type: 'text', text: 'x' }] }), false);
  assert.equal(isHumanUserMessage({ content: [{ type: 'text', text: '   ' }] }), false);
});

test('clip 压成一行并截断', () => {
  assert.equal(clip('  a\n\nb  '), 'a b');
  assert.equal(clip('x'.repeat(700)).length, 600);
  assert.equal(clip(null), '');
});

test('分档日志：记下决策，能把用户口令纠错的样本拎出来', () => {
  const h = home();
  appendGate(h, { sessionId: 's1', user: '在吗', mode: 'chat', why: '闲聊开场', rule: 'chat-open' });
  appendGate(h, { sessionId: 's1', user: '工程：今天好累', mode: 'work', rule: 'forced', auto: 'chat' });
  appendGate(h, { sessionId: 's1', user: '闲聊：改一下脚本', mode: 'chat', rule: 'forced', auto: 'work' });
  const rows = readGate(h);
  assert.equal(rows.length, 3);
  const s = summarizeGate(rows);
  assert.equal(s.n, 3);
  assert.equal(s.byMode.chat, 2);
  assert.equal(s.corrections.length, 2);
  assert.match(renderGate(rows), /纠错样本（自动判错、用户口令改对）：2 条/);
  assert.match(renderGate(rows), /自动=work → 人定=chat/);
});

test('textOf 从消息里取纯文本', () => {
  assert.equal(textOf({ content: [{ type: 'text', text: '你好' }, { type: 'image' }] }), '你好');
  assert.equal(textOf({}), '');
  assert.equal(textOf(null), '');
});

test('sizeOf 估内容体积', () => {
  assert.equal(sizeOf({ content: [{ type: 'text', text: 'abc' }] }), 3);
  assert.ok(sizeOf({ a: 'xx', b: ['yyy', 'zzzz'] }) >= 9);
  assert.equal(sizeOf(null), 0);
});

test('appendJournal 按天落盘', () => {
  const h = home();
  const at = new Date('2026-12-12T08:00:00Z');
  const f = appendJournal(h, { at, sessionId: 's1', user: '在吗', reply: '在', turn: 3 });
  assert.match(f, /journal[\\/]2026-12-12\.jsonl$/);
  const rec = JSON.parse(readFileSync(f, 'utf8').trim());
  assert.equal(rec.session, 's1');
  assert.equal(rec.turn, 3);
});

test('apply 注册了入库口：一轮结束落一行，子 agent 不记', () => {
  const h = home();
  const prev = process.env.DSH_DESK_HOME;
  process.env.DSH_DESK_HOME = h;
  try {
    const listeners = {};
    const ctx = {
      effect(fn) {
        return fn();
      },
      on(evt, fn) {
        listeners[evt] = fn;
        return () => {};
      },
      systemPrompt: {
        section() {
          return () => {};
        },
      },
    };
    apply(ctx);
    const onEvent = listeners['session/event'];
    assert.equal(typeof onEvent, 'function');

    const session = { id: 'session-t', header: { origin: 'startup' } };
    onEvent(session, { type: 'user/message', data: { content: [{ type: 'text', text: '你好' }] } });
    onEvent(session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '在' }] } } });
    onEvent(session, { type: 'turn/end', data: { turn: 1 } });

    const dir = join(h, 'journal');
    const files = readdirSync(dir);
    assert.equal(files.length, 1);
    const rec = JSON.parse(readFileSync(join(dir, files[0]), 'utf8').trim());
    assert.equal(rec.user, '你好');
    assert.equal(rec.reply, '在');
    assert.equal(rec.turn, 1);

    // 子 agent 的轮次不入库
    const sub = { id: 'session-sub', header: { origin: 'subagent' } };
    onEvent(sub, { type: 'user/message', data: { content: [{ type: 'text', text: '子任务' }] } });
    onEvent(sub, { type: 'turn/end', data: { turn: 1 } });
    assert.equal(readFileSync(join(dir, files[0]), 'utf8').trim().split('\n').length, 1);
  } finally {
    if (prev === undefined) delete process.env.DSH_DESK_HOME;
    else process.env.DSH_DESK_HOME = prev;
  }
});
