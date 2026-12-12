import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { pickState, renderDesk, sessionIdOf } from '../lib/desk.js';

function home() {
  return mkdtempSync(join(tmpdir(), 'dsh-desk-'));
}

test('sessionIdOf 从几种 context 形状里都能取到', () => {
  assert.equal(sessionIdOf({ sessionId: 'session-a' }), 'session-a');
  assert.equal(sessionIdOf({ session: { id: 'session-b' } }), 'session-b');
  assert.equal(sessionIdOf({ agent: { session: { id: 'session-c' } } }), 'session-c');
  assert.equal(sessionIdOf({}), '');
  assert.equal(sessionIdOf(null), '');
});

test('没有文件时返回空', () => {
  const { s, file } = pickState(home(), 'session-x');
  assert.equal(s, null);
  assert.equal(file, '');
});

test('本会话的 state 优先于 default', () => {
  const h = home();
  mkdirSync(join(h, 'state'), { recursive: true });
  writeFileSync(join(h, 'state.json'), JSON.stringify({ t: 'default 的活' }));
  writeFileSync(join(h, 'state', 'session-x.json'), JSON.stringify({ t: '本会话的活' }));
  const { s } = pickState(h, 'session-x');
  assert.equal(s.t, '本会话的活');
});

test('本会话没有就退回 default', () => {
  const h = home();
  writeFileSync(join(h, 'state.json'), JSON.stringify({ t: 'default 的活' }));
  const { s } = pickState(h, 'session-y');
  assert.equal(s.t, 'default 的活');
});

test('本会话文件坏了就退回 default', () => {
  const h = home();
  mkdirSync(join(h, 'state'), { recursive: true });
  writeFileSync(join(h, 'state.json'), JSON.stringify({ t: '好文件' }));
  writeFileSync(join(h, 'state', 'session-x.json'), '{ 坏掉的 json');
  const { s } = pickState(h, 'session-x');
  assert.equal(s.t, '好文件');
});

test('渲染：指针齐全、没有空行', () => {
  const text = renderDesk({
    s: { t: '做插件', stop: '写到 v0.6', next: '上架', blocked: '没测', at: ['a.js', 'b.md'] },
    sessionId: 'session-x',
    file: '/tmp/state/session-x.json',
  });
  assert.match(text, /做什么：做插件/);
  assert.match(text, /停在哪：写到 v0\.6/);
  assert.match(text, /下一步：上架/);
  assert.match(text, /卡在哪：没测/);
  assert.match(text, /会话：session-x/);
  assert.match(text, /写回：/);
  assert.ok(!text.includes('\n\n'), '不该有空行');
});

test('渲染：空 state 返回空串（不注入废段）', () => {
  assert.equal(renderDesk({ s: null, sessionId: 'session-x', file: '' }), '');
});

test('渲染：只有任务也能出来', () => {
  const text = renderDesk({ s: { t: '只有任务' }, sessionId: '', file: '' });
  assert.match(text, /做什么：只有任务/);
  assert.match(text, /卡在哪：（没有）/);
});
