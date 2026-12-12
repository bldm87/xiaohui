import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  accountLine,
  addRead,
  costOf,
  defaultForkConfig,
  deskAgeMinutes,
  ensureCliWrapper,
  ensureSessionState,
  forkPlan,
  hintLines,
  human,
  isPeak,
  isSubagent,
  markDone,
  markLast,
  pickState,
  READ_CAP,
  readAssemble,
  renderAssemble,
  renderDesk,
  renderFork,
  saveState,
  sessionIdOf,
  short,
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

test('isSubagent 认得子 agent，主会话不算', () => {
  assert.equal(isSubagent({ session: { header: { origin: 'subagent' } } }), true);
  assert.equal(isSubagent({ session: { header: { origin: 'startup' } } }), false);
  assert.equal(isSubagent(null), false);
  assert.equal(isSubagent({}), false);
});

test('ensureSessionState 首次把 default 复制成本会话的', () => {
  const h = home();
  writeFileSync(join(h, 'state.json'), JSON.stringify({ t: 'default 的活' }));
  const f = ensureSessionState(h, 'session-x');
  assert.match(f, /session-x\.json$/);
  assert.equal(pickState(h, 'session-x').s.t, 'default 的活');
  // 之后改 default 不影响这个会话
  writeFileSync(join(h, 'state.json'), JSON.stringify({ t: '改过的 default' }));
  ensureSessionState(h, 'session-x');
  assert.equal(pickState(h, 'session-x').s.t, 'default 的活');
});

test('ensureSessionState 没有 default 就不建、坏文件不复制', () => {
  assert.equal(ensureSessionState(home(), 'session-x'), '');
  const h = home();
  writeFileSync(join(h, 'state.json'), '{ 坏的');
  assert.equal(ensureSessionState(h, 'session-x'), '');
});

test('ensureCliWrapper 生成能跑的 desk 包装', () => {
  const h = home();
  const win = ensureCliWrapper(h, 'C:/x/lib/desk-cli.js', 'win32');
  assert.match(win, /desk\.cmd$/);
  const body = readFileSync(win, 'utf8');
  assert.match(body, /ELECTRON_RUN_AS_NODE=1/);
  assert.match(body, /desk-cli\.js/);
  const posix = ensureCliWrapper(home(), '/x/lib/desk-cli.js', 'linux');
  assert.match(posix, /desk$/);
});

test('渲染：用可执行的命令记已读', () => {
  const text = renderDesk({ s: { t: 'x' }, sessionId: '', file: '', cmd: 'C:/d/desk.cmd' });
  assert.match(text, /记已读：C:\/d\/desk\.cmd read <路径>/);
});

test('short 压成一行', () => {
  assert.equal(short('  a\n\nb  '), 'a b');
  assert.equal(short('x'.repeat(200), 50).length, 50);
});

test('saveState 原子写、能把 state 读回来', () => {
  const h = home();
  const f = join(h, 'state', 'session-s.json');
  assert.equal(saveState(f, { t: '写盘' }), true);
  assert.equal(pickState(h, 'session-s').s.t, '写盘');
});

test('markLast 只记上一轮，不动 stop/next', () => {
  const s = markLast({ t: '活', stop: '停在 A' }, { user: '你好', reply: '在', tools: [{ name: 'read', chars: 10 }] });
  assert.equal(s.stop, '停在 A');
  assert.equal(s.last.user, '你好');
  assert.equal(s.last.tools[0].name, 'read');
});

test('markDone 清空任务字段、留一句上一件', () => {
  const s = markDone({ t: '活', stop: 'x', next: 'y', blocked: 'z', at: ['a'], read: ['b'] }, '做完了');
  assert.equal(s.t, '');
  assert.equal(s.stop, '');
  assert.deepEqual(s.at, []);
  assert.deepEqual(s.read, []);
  assert.equal(s.done, '做完了');
});

test('渲染：上一轮出现在台面上', () => {
  const s = markLast({ t: 'x' }, { user: '在吗', reply: '在' });
  const text = renderDesk({ s, sessionId: '', file: '' });
  assert.match(text, /上一轮：在吗 → 在/);
});

function forkHome() {
  const h = home();
  mkdirSync(join(h, 'plan'), { recursive: true });
  mkdirSync(join(h, 'style'), { recursive: true });
  writeFileSync(join(h, 'state.json'), JSON.stringify({ t: 'x'.repeat(300) }));
  writeFileSync(join(h, 'plan', 'current.yaml'), 'task: y'.repeat(100));
  writeFileSync(join(h, 'style', 'implement.md'), 'z'.repeat(400));
  writeFileSync(join(h, 'style', 'investigate.md'), 'w'.repeat(200));
  return h;
}

test('forkPlan 按优先级装、装满就停、超预算的记 skipped', () => {
  const h = forkHome();
  const p = forkPlan(defaultForkConfig(), '改插件', h);
  assert.ok(p.picked.length >= 4, 'state/plan/style 两张都该上');
  assert.ok(p.total <= p.budget);
  // 预算很紧：只装得下第一件
  const tight = forkPlan({ ...defaultForkConfig(), budget: 350 }, '改插件', h);
  assert.ok(tight.total <= 350);
  assert.ok(tight.skipped.some((s) => s.why === '预算满了' || s.why === '文件不在'));
});

test('forkPlan 认 target：任务里出现关键词就指向那个文件', () => {
  const h = forkHome();
  const target = join(h, 'style', 'implement.md');
  const cfg = {
    budget: 6000,
    targets: { 插件: target },
    forklifts: [{ id: 'target', when: 'code', source: 'target', max_chars: 6000, priority: 92 }],
  };
  const p = forkPlan(cfg, '改一下插件', h);
  assert.equal(p.picked.length, 1);
  assert.equal(p.picked[0].path, target);
  assert.match(renderFork(p), /target/);
});

test('forkPlan 的 when 不匹配就跳过', () => {
  const h = forkHome();
  const cfg = {
    budget: 6000,
    forklifts: [{ id: 'onlyData', when: 'data', source: 'state.json', max_chars: 800, priority: 50 }],
  };
  const p = forkPlan(cfg, '改插件', h);
  assert.equal(p.picked.length, 0);
  assert.match(renderFork(p), /when=data 不匹配/);
});

test('assemble 默认 all，only 时只认 allow', () => {
  const h = home();
  assert.deepEqual(readAssemble(h), { mode: 'all' });
  writeFileSync(join(h, 'assemble.json'), JSON.stringify({ mode: 'only', allow: ['read', 'write', 42] }));
  assert.deepEqual(readAssemble(h), { mode: 'only', allow: ['read', 'write'] });
  assert.match(renderAssemble(readAssemble(h)), /工具面：read、write/);
  assert.equal(renderAssemble({ mode: 'all' }), '工具面：all');
});

test('human / costOf：按价目算钱', () => {
  assert.equal(human(999), '999');
  assert.equal(human(1234), '1k');
  assert.equal(human(1234567), '1.2M');
  const s = { miss: 1_000_000, hit: 50_000_000, out: 100_000 };
  assert.ok(Math.abs(costOf(s, false) - 2.4) < 1e-9); // 1 + 1 + 0.4
  assert.ok(Math.abs(costOf(s, true) - 4.8) < 1e-9); // 峰时翻倍
});

test('isPeak：工作日 9-12/14-18 才是峰', () => {
  const monday = new Date(2026, 0, 5, 10, 0, 0);
  while (monday.getDay() !== 1) monday.setDate(monday.getDate() + 1);
  const at = (h) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), h, 0, 0);
  assert.equal(isPeak(at(10)), true);
  assert.equal(isPeak(at(13)), false);
  assert.equal(isPeak(at(19)), false);
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  assert.equal(isPeak(new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate(), 10, 0, 0)), false);
});

test('accountLine / hintLines：账与阈值', () => {
  const s = { miss: 1_000_000, hit: 50_000_000, out: 100_000, calls: 100, ctx: 450_000, maxTool: 9000 };
  const monday = new Date(2026, 0, 5, 10, 0, 0);
  while (monday.getDay() !== 1) monday.setDate(monday.getDate() + 1);
  const line = accountLine(s, monday);
  assert.match(line, /100 步/);
  assert.match(line, /¥4\.80（峰）/);
  assert.match(line, /450k/);
  assert.match(line, /98%/);
  const h = hintLines(s);
  assert.match(h, /上下文 450k/);
  assert.match(h, /9k/);
  assert.equal(accountLine(null), '');
  assert.equal(hintLines({ ctx: 1000, maxTool: 10 }), '');
});
