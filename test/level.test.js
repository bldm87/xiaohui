import test from 'node:test';
import assert from 'node:assert/strict';

import { LEVEL_WORDS, autoBumpLevel, hintLines, judgeLevel, levelWords, markDone, markLast, nextLevel, renderDesk, renderPlan } from '../lib/desk.js';

test('档位词表：三档且从轻到重递增', () => {
  assert.deepEqual(Object.keys(LEVEL_WORDS), ['轻', '中', '重']);
  assert.ok(LEVEL_WORDS.轻 < LEVEL_WORDS.中);
  assert.ok(LEVEL_WORDS.中 < LEVEL_WORDS.重);
});

test('不认识的档位不假装有预算', () => {
  assert.equal(levelWords('很大'), 0);
  assert.equal(levelWords(''), 0);
  assert.equal(levelWords('中'), 800);
});

test('上桌估档：宁可判高', () => {
  assert.equal(judgeLevel('在吗'), '轻');
  assert.equal(judgeLevel('这个插件改一下'), '中');
  assert.equal(judgeLevel('做一版设计稿'), '重');
  // 词命中多个时按重的算
  assert.equal(judgeLevel('改插件顺手做一版片子'), '重');
});

test('台面渲染出输出预算这一行', () => {
  const desk = renderDesk({ s: { t: '改插件', level: '中' } });
  assert.match(desk, /这轮输出 ≤800 字（中档/);
});

test('没设档位就按轻档渲染，并标明未定档', () => {
  const desk = renderDesk({ s: { t: '改插件' } });
  assert.match(desk, /这轮输出 ≤300 字（未定档·暂按轻/);
});

test('轻档带上输出口规则，重档也带', () => {
  assert.match(renderDesk({ s: { t: 'x', level: '轻' } }), /输出口（轻档）/);
  assert.match(renderDesk({ s: { t: 'x', level: '重' } }), /输出口（重档）/);
});

test('上轮超了预算就点名', () => {
  const over = renderDesk({ s: { t: 'x', level: '轻', last: { reply: '字'.repeat(120), replyLen: 620 } } });
  assert.match(over, /上一轮写了 620 字，超 轻档 300/);
  const ok = renderDesk({ s: { t: 'x', level: '轻', last: { reply: '短', replyLen: 40 } } });
  assert.ok(!ok.includes('上一轮写了'));
});

test('归位时清掉档位', () => {
  const done = markDone({ t: 'x', level: '重' });
  assert.equal(done.level, '');
});

test('升一档只往上，到顶就停', () => {
  assert.equal(nextLevel('轻'), '中');
  assert.equal(nextLevel('中'), '重');
  assert.equal(nextLevel('重'), '');
  assert.equal(nextLevel('很大'), '');
});

test('自动升档：连着两轮超字数就升一档，并写理由', () => {
  let s = { t: '改插件', level: '轻', stop: 'a', next: 'b' };
  s = markLast(s, { reply: '字'.repeat(380) });
  assert.equal(s.level, '轻');
  assert.match(s.kicker, /再来一轮就自动升档/);
  s = markLast(s, { reply: '字'.repeat(380) });
  assert.equal(s.level, '中');
  assert.match(s.levelWhy, /超 300 字/);
  assert.equal(s.overStreak, 0);
});

test('自动升档：stop/next 连续两轮没动就升', () => {
  let s = { t: '改插件', level: '中', stop: '停在这', next: '下一步' };
  s = autoBumpLevel(s, { reply: '短' });
  s = autoBumpLevel(s, { reply: '短' });
  assert.equal(s.stuck, 1);
  s = autoBumpLevel(s, { reply: '短' });
  assert.equal(s.level, '重');
  assert.match(s.levelWhy, /没推进/);
});

test('自动升档：自报未核实攒到 3 处就升', () => {
  const s = markLast({ t: 'x', level: '轻' }, { reply: '这两处未核实，那一处也未核实' });
  assert.equal(s.uv, 2);
  const s2 = markLast(s, { reply: '又一处处未核实' });
  assert.equal(s2.level, '中');
  assert.match(s2.levelWhy, /未核实 3 处/);
});

test('手动定档/重档到顶都不自动升', () => {
  const manual = markLast({ t: 'x', level: '轻', levelManual: true }, { reply: '字'.repeat(900) });
  assert.equal(manual.level, '轻');
  const top = markLast({ t: 'x', level: '重' }, { reply: '字'.repeat(2000) });
  assert.equal(top.level, '重');
});

test('台面把自动升档的理由摆出来', () => {
  const desk = renderDesk({ s: { t: 'x', level: '中', levelWhy: '连续 2 轮没推进' } });
  assert.match(desk, /档位自动升到中档：连续 2 轮没推进/);
});

test('计划半自动：中/重档提醒先报草图，报了就不再提醒', () => {
  assert.equal(renderPlan({ planGate: true }, '轻'), '');
  assert.match(renderPlan({ planGate: true }, '中'), /计划（半自动·中档）.*desk plan/);
  assert.match(renderPlan({ planGate: true, plan: '做什么/先动哪/怎么验' }, '中'), /草图（已报，直接开做/);
  assert.equal(renderPlan({}, '重'), '');
});

test('自动升档记次数（结账本要靠它算升级率）', () => {
  let s = { t: 'x', level: '轻' };
  s = markLast(s, { reply: '字'.repeat(400) });
  s = markLast(s, { reply: '字'.repeat(400) });
  assert.equal(s.escalated, 1);
  assert.equal(markDone(s).escalated, 0);
});

test('会话刹车：到步数线才喊收口，默认关', () => {
  assert.equal(hintLines({ calls: 60 }), '');
  assert.match(hintLines({ calls: 120 }, { stepLimit: 100 }), /本会话 120 步（刹车线 100）/);
  assert.equal(hintLines({ calls: 60 }, { stepLimit: 100 }), '');
});

test('归位时清掉草图与自动升档的痕迹', () => {
  const done = markDone({ t: 'x', plan: '草图', planGate: true, levelWhy: '卡住' });
  assert.equal(done.plan, '');
  assert.equal(done.planGate, false);
  assert.equal(done.levelWhy, '');
});
