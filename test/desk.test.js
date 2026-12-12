import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  addRead,
  deskAgeMinutes,
  pickState,
  READ_CAP,
  renderDesk,
  sessionIdOf,
  stateFileFor,
  touch,
} from '../lib/desk.js';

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

test('stateFileFor 按会话分文件', () => {
  assert.match(stateFileFor('/h', 'session-x'), /state[\\/]session-x\.json$/);
  assert.match(stateFileFor('/h', ''), /state\.json$/);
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
  assert.equal(pickState(h, 'session-x').s.t, '本会话的活');
});

test('本会话没有就退回 default', () => {
  const h = home();
  writeFileSync(join(h, 'state.json'), JSON.stringify({ t: 'default 的活' }));
  assert.equal(pickState(h, 'session-y').s.t, 'default 的活');
});

test('本会话文件坏了就退回 default', () => {
  const h = home();
  mkdirSync(join(h, 'state'), { recursive: true });
  writeFileSync(join(h, 'state.json'), JSON.stringify({ t: '好文件' }));
  writeFileSync(join(h, 'state', 'session-x.json'), '{ 坏掉的 json');
  assert.equal(pickState(h, 'session-x').s.t, '好文件');
});

test('addRead 去重、后进后出、超上限截断', () => {
  let s = {};
  s = addRead(s, 'a.js');
  s = addRead(s, 'b.md');
  s = addRead(s, 'a.js');
  assert.deepEqual(s.read, ['b.md', 'a.js']);
  for (let i = 0; i < READ_CAP + 5; i++) s = addRead(s, `f${i}.txt`);
  assert.equal(s.read.length, READ_CAP);
  assert.equal(s.read[s.read.length - 1], `f${READ_CAP + 4}.txt`);
  assert.ok(s._meta.updated_at, 'addRead 应该顺带打时间戳');
});

test('touch 和 deskAgeMinutes', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  const s = touch({ t: 'x' }, now - 45 * 60000);
  assert.equal(deskAgeMinutes(s, now), 45);
  assert.equal(deskAgeMinutes({}, now), null);
});

test('渲染：指针齐全、没有空行', () => {
  const text = renderDesk({
    s: { t: '做插件', stop: '写到 v0.7', next: '上架', blocked: '没测', at: ['a.js', 'b.md'] },
    sessionId: 'session-x',
    file: '/tmp/state/session-x.json',
  });
  assert.match(text, /做什么：做插件/);
  assert.match(text, /停在哪：写到 v0\.7/);
  assert.match(text, /卡在哪：没测/);
  assert.match(text, /会话：session-x/);
  assert.match(text, /写回：/);
  assert.ok(!text.includes('\n\n'), '不该有空行');
});

test('渲染：已读清单出现在台面上', () => {
  const text = renderDesk({ s: { t: 'x', read: ['a.js', 'b.md'] }, sessionId: '', file: '' });
  assert.match(text, /已读（别重读）：a\.js、b\.md/);
});

test('渲染：台面老了会提醒', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  const s = touch({ t: 'x' }, now - 45 * 60000);
  const text = renderDesk({ s, sessionId: '', file: '', now, staleMinutes: 30 });
  assert.match(text, /台面已经 45 分钟没更新/);
});

test('渲染：刚更新过就不提醒', () => {
  const now = Date.parse('2026-12-12T10:00:00Z');
  const s = touch({ t: 'x' }, now - 2 * 60000);
  const text = renderDesk({ s, sessionId: '', file: '', now, staleMinutes: 30 });
  assert.ok(!text.includes('没更新'));
});

test('渲染：空 state 返回空串', () => {
  assert.equal(renderDesk({ s: null, sessionId: 'session-x', file: '' }), '');
});

test('渲染：只有任务也能出来', () => {
  const text = renderDesk({ s: { t: '只有任务' }, sessionId: '', file: '' });
  assert.match(text, /做什么：只有任务/);
  assert.match(text, /卡在哪：（没有）/);
});
