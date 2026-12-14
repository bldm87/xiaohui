import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  EVIDENCE_CAP,
  addEvidence,
  evidenceLabel,
  markDone,
  parseEvidence,
  pickState,
  renderDesk,
  renderVerify,
} from '../lib/desk.js';
import { renderLedger } from '../lib/review.js';

test('证据参数：路径+行+为什么，用 | 分隔', () => {
  assert.deepEqual(parseEvidence('E:/a/b.js:120-140 | 看到定义'), { path: 'E:/a/b.js', loc: '120-140', why: '看到定义' });
  assert.deepEqual(parseEvidence('E:/a/b.js'), { path: 'E:/a/b.js', loc: '', why: '' });
  // Windows 盘符里的冒号不能被当成行号
  assert.deepEqual(parseEvidence('C:\\x\\a.js:12'), { path: 'C:\\x\\a.js', loc: '12', why: '' });
  assert.deepEqual(parseEvidence('C:\\x\\a.js'), { path: 'C:\\x\\a.js', loc: '', why: '' });
});

test('证据标签：有行就带行，没行就整个文件', () => {
  assert.equal(evidenceLabel({ path: 'a.js', loc: '12' }), 'a.js:12');
  assert.equal(evidenceLabel({ path: 'a.js', loc: '' }), 'a.js');
  assert.equal(evidenceLabel(null), '');
});

test('同一条证据不重复记，且只留最近的', () => {
  let s = addEvidence({}, { path: 'a.js', loc: '1', why: 'x' });
  s = addEvidence(s, { path: 'a.js', loc: '1', why: 'y' });
  assert.equal(s.ev.length, 1);
  assert.equal(s.ev[0].why, 'y');
  for (let i = 0; i < EVIDENCE_CAP + 3; i++) s = addEvidence(s, { path: `f${i}.js`, loc: '1' });
  assert.equal(s.ev.length, EVIDENCE_CAP);
  assert.ok(s.ev.some((e) => e.path === `f${EVIDENCE_CAP + 2}.js`));
});

test('超容时先丢"没指到行"的那种，留着真指认过的', () => {
  let s = addEvidence({}, { path: 'keep.js', loc: '9-20', why: '关键段' });
  for (let i = 0; i < EVIDENCE_CAP; i++) s = addEvidence(s, { path: `r${i}.js` });
  assert.ok(s.ev.some((e) => e.path === 'keep.js'));
});

test('轻档：没有指认过的证据就一个字都不出', () => {
  assert.equal(renderVerify({ level: '轻' }, '轻'), '');
  assert.equal(renderVerify({ ev: [{ path: 'only-read.js' }] }, '轻'), '');
});

test('轻档：有证据也只出一行', () => {
  const txt = renderVerify({ ev: [{ path: 'a.js', loc: '3', why: '看到的' }] }, '轻');
  assert.equal(txt.split('\n').length, 1);
  assert.match(txt, /未核实/);
});

test('中档：带最多三条证据 + 落不上就标未核实', () => {
  const ev = [1, 2, 3, 4].map((n) => ({ path: `f${n}.js`, loc: String(n), why: '' }));
  const txt = renderVerify({ ev }, '中');
  assert.match(txt, /f2\.js:2/);
  assert.match(txt, /f4\.js:4/);
  assert.ok(!txt.includes('f1.js:1')); // 只要最近三条
  assert.match(txt, /未核实/);
});

test('中档：还没有证据时给一句"怎么记"', () => {
  assert.match(renderVerify({}, '中'), /desk ev/);
});

test('台面中档渲染出验证块，轻档不渲染', () => {
  const s = { t: '改插件', level: '中', ev: [{ path: 'a.js', loc: '5', why: '定义' }] };
  assert.match(renderDesk({ s }), /核一遍（同轮自查/);
  assert.match(renderDesk({ s }), /a\.js:5/);
  assert.ok(!renderDesk({ s: { t: '在吗', level: '轻', ev: [{ path: 'a.js', loc: '5' }] } }).includes('核一遍（同轮自查'));
});

test('归位时清掉证据', () => {
  assert.deepEqual(markDone({ t: 'x', ev: [{ path: 'a.js' }] }).ev, []);
});

test('结账本带「证 / 未核」两列（没这两列就看不见效果）', () => {
  const txt = renderLedger([{ at: '2026-01-01T00:00:00Z', money: 0.1, steps: 3, ctx: 1000, task: 'x', ev: 2, uv: 1 }]);
  assert.match(txt, /证\s+2/);
  assert.match(txt, /未核\s+1/);
  // 老账本没有这两列，别编一个 0 出来
  assert.match(renderLedger([{ at: '2026-01-01T00:00:00Z', money: 0.1, steps: 3, ctx: 1000, task: 'y' }]), /证\s+-\s+未核\s+-/);
});

test('结账本带「档 / 升」两列（没这两列算不出升级率）', () => {
  const txt = renderLedger([{ at: '2026-01-01T00:00:00Z', money: 0.5, steps: 20, ctx: 1000, task: 'x', level: '中', escalated: 1 }]);
  assert.match(txt, /档中 升1/);
  // 老账本没有 → 两个都显示「-」
  assert.match(renderLedger([{ at: '2026-01-01T00:00:00Z', money: 0.5, steps: 20, ctx: 1000, task: 'y' }]), /档- 升-/);
});

test('state 带 BOM 也读得进来（不然整张台面会被静默清空）', () => {
  const home = mkdtempSync(join(tmpdir(), 'desk-bom-'));
  mkdirSync(join(home, 'state'), { recursive: true });
  writeFileSync(join(home, 'state', 's1.json'), `\uFEFF${JSON.stringify({ t: '带 BOM 的台面' })}`);
  const { s } = pickState(home, 's1');
  assert.equal(s && s.t, '带 BOM 的台面');
});
