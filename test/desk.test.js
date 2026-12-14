import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  classifyTurn,
  clip,
  ensureSessionState,
  nextPointer,
  pickState,
  renderAsk,
  renderDesk,
  shouldAutoCompact,
} from '../lib/desk.js';

test('闲聊：只认明摆着的聊法', () => {
  for (const s of ['在吗', '哈哈今天好热', '晚安', '你觉得这个方案怎么样']) {
    assert.equal(classifyTurn(s).mode, 'chat', s);
  }
});

test('陈述句闲聊也认（生活寒暄不再误摆台面）', () => {
  for (const s of ['今天好累', '晚饭吃啥', '外面天气不错', '有点困']) {
    assert.equal(classifyTurn(s).mode, 'chat', s);
  }
});

test('用户口令优先于词表：前缀指定闲聊/工程', () => {
  assert.equal(classifyTurn('闲聊：帮我看看这个脚本').mode, 'chat');
  assert.equal(classifyTurn('工程：今天好累').mode, 'work');
  assert.equal(classifyTurn('聊天 天气不错').mode, 'chat');
  // 记下词表本来会判什么：这是纠错样本
  assert.equal(classifyTurn('工程：今天好累').auto, 'chat');
  assert.equal(classifyTurn('闲聊：改一下脚本').auto, 'work');
});

test('工程：给了路径/@ 或明确动作', () => {
  for (const s of ['帮我改一下 C:\\work\\a.js 的报错', '@lib/index.js 这个函数', '把台面拆两段', '写个流程图']) {
    assert.equal(classifyTurn(s).mode, 'work', s);
  }
});

test('含糊：像派活但说不清，先问一句', () => {
  for (const s of ['弄一下那个', '整一下台面']) {
    assert.equal(classifyTurn(s).mode, 'ask', s);
  }
});

test('「调整」不该被当成含糊派活（整 是子串）', () => {
  const s = '明明我的想法得到了验证你却没有使用在调整的时候';
  assert.equal(classifyTurn(s).mode, 'work');
});

test('拿不准就不撤台面', () => {
  assert.equal(classifyTurn('看看效果呢').mode, 'work');
});

test('问过之后答「要」直接算工程，不再问第二遍', () => {
  assert.equal(classifyTurn('要', { mode: 'ask' }).mode, 'work');
  assert.equal(classifyTurn('那就开始吧', { mode: 'ask' }).mode, 'work');
  assert.equal(classifyTurn('不用', { mode: 'ask' }).mode, 'work');
});

test('clip 在标点处截断，nextPointer 只摆第一条', () => {
  assert.equal(clip('一二三四五六七八九十', 4), '一二三四…');
  assert.equal(nextPointer('1) 甲 2) 乙 3) 丙'), '甲（还有 2 条在 state）');
});

test('台面：已定的判断要摆出来，标成别重议', () => {
  const t = renderDesk({ s: { t: '活', stop: '停', next: '1) 甲', fixed: ['闲聊不立项', '一件活一个会话'] }, sessionId: 's' });
  assert.match(t, /已定（别重议）：闲聊不立项；一件活一个会话/);
  assert.match(t, /下一步：甲/);
});

test('台面：空台面提一句上一件已归档', () => {
  const t = renderDesk({ s: { done: '上一次那件活' }, sessionId: 's' });
  assert.match(t, /上一件已归档：上一次那件活/);
});

test('先问一句时，不摆整张桌子', () => {
  const t = renderAsk({ t: '台面插件' });
  assert.match(t, /先问一句/);
  assert.ok(!t.includes('已定（别重议）'));
});

test('新会话是空桌：不从 state.json 复制', () => {
  const home = mkdtempSync(join(tmpdir(), 'desk-'));
  const f = ensureSessionState(home, 'session-fresh');
  const { s } = pickState(home, 'session-fresh');
  assert.ok(f.endsWith('session-fresh.json'));
  assert.equal(s.t, undefined);
  assert.ok(JSON.parse(readFileSync(f, 'utf8'))._meta);
});

test('压缩阈值：关着就不压', () => {
  assert.equal(shouldAutoCompact({ calls: 100, ctx: 999999 }, 0), false);
  assert.equal(shouldAutoCompact({ calls: 5, ctx: 999999 }, 1000), false);
  assert.equal(shouldAutoCompact({ calls: 100, ctx: 300000 }, 300000), true);
});
