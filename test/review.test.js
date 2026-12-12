import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import {
  decompressFrames,
  findSessionLog,
  readEvents,
  summarize,
  usageOf,
} from '../lib/logfeed.js';
import { addLesson, buildReview, grade, loadLessons, matchLessons, pickLessons, renderLessons } from '../lib/review.js';

const home = () => mkdtempSync(join(tmpdir(), 'dsh-desk-'));

const ev = (type, data) => ({ type, data });
const msg = (inputTokens, cacheReadTokens, outputTokens) =>
  ev('assistant/message', { usage: { inputTokens, cacheReadTokens, outputTokens, totalTokens: 0 } });
const call = (name, args) => ev('tool/call', { name, arguments: JSON.stringify(args) });
const result = (text) => ev('tool/result', { message: { content: [{ type: 'text', text }] } });

test('summarize 把日志算成真实用量', () => {
  const events = [
    msg(100, 1000, 10),
    call('read', { file_path: 'E:\\a.md' }),
    result('x'.repeat(50)),
    call('read', { file_path: 'E:\\a.md' }),
    result('y'.repeat(20)),
    call('grep', { pattern: 'z' }),
    result('z'),
    msg(200, 2000, 20),
  ];
  const s = summarize(events);
  assert.equal(s.calls, 2);
  assert.equal(s.miss, 300);
  assert.equal(s.hit, 3000);
  assert.equal(s.out, 30);
  assert.equal(s.ctx, 2200); // 最后一次调用的 input+hit
  assert.equal(s.maxTool, 50);
  assert.deepEqual(s.files, ['E:\\a.md']); // 去重
  assert.deepEqual(s.tools, { read: 2, grep: 1 });
});

test('summarize 只把碰文件的工具算进 files（grep 的 path 是搜索根）', () => {
  const s = summarize([call('grep', { pattern: 'x', path: 'D:\\repo' }), call('read', { file_path: 'E:\\a.md' })]);
  assert.deepEqual(s.files, ['E:\\a.md']);
  assert.deepEqual(s.tools, { grep: 1, read: 1 });
});

test('summarize 把压缩那一刀也算一步', () => {
  const s = summarize([msg(10, 20, 30), ev('compaction/summary', { usage: { inputTokens: 1, cacheReadTokens: 2, outputTokens: 3 } })]);
  assert.equal(s.calls, 2);
  assert.equal(s.compactions, 1);
});

test('decompressFrames 能解多帧 zstd', () => {
  const a = zstdCompressSync(Buffer.from('{"type":"a"}\n'));
  const b = zstdCompressSync(Buffer.from('{"type":"b"}\n'));
  const buf = Buffer.concat([a, b]);
  assert.equal(decompressFrames(buf), '{"type":"a"}\n{"type":"b"}\n');
  assert.equal(decompressFrames(Buffer.alloc(0)), '');
});

test('findSessionLog 在 sessions/<ws>/session-<id>/ 里找得到；坏目录不抛', () => {
  const root = home();
  const dir = join(root, 'ws-x', 'session-abc-123');
  writeFileSync(join(root, 'keep.txt'), '');
  mkdirSync(dir, { recursive: true }); // 目录存在但文件没有
  assert.equal(findSessionLog('abc-123', root), '');
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from('{"type":"assistant/message","data":{"usage":{"inputTokens":7,"cacheReadTokens":70,"outputTokens":1}}}\n')));
  const f = findSessionLog('abc-123', root);
  assert.ok(f.endsWith('session.v4.jsonl.zstd'));
  // 宿主给的 id 有时自带 session- 前缀，不能拼成 session-session-
  assert.equal(findSessionLog('session-abc-123', root), f);
  const u = usageOf('abc-123', root);
  assert.equal(u.calls, 1);
  assert.equal(u.ctx, 77);
  assert.equal(usageOf('没有这个会话', root).calls, 0);
});

test('grade 判白上、漏件、大输出', () => {
  const g = grade({
    s: { at: ['E:\\a.md', 'E:\\b.md'] },
    usage: { files: ['E:\\a.md', 'E:\\c.md'], maxTool: 9000 },
  });
  assert.deepEqual(g.used, ['E:\\a.md']);
  assert.deepEqual(g.idle, ['E:\\b.md']);
  assert.deepEqual(g.extra, ['E:\\c.md']);
  assert.equal(g.big, true);
  assert.equal(g.tips.length, 3);
});

test('grade 忽略临时文件和日志', () => {
  const g = grade({ s: { at: [] }, usage: { files: ['C:\\t\\.tmp-x.mjs', 'C:\\w\\session.v4.jsonl', 'C:\\t\\node_modules\\a.js'] } });
  assert.deepEqual(g.extra, []);
});

test('grade 认「叉车这次上了什么」——上了的不算漏件', () => {
  const g = grade({
    s: { at: ['E:\\a.md'], fork: { files: ['E:\\style\\implement.md'] } },
    usage: { files: ['E:\\a.md', 'E:\\style\\implement.md', 'E:\\x.md'] },
  });
  assert.deepEqual(g.used, ['E:\\a.md']);
  assert.deepEqual(g.extra, ['E:\\x.md']);
});

test('buildReview 出 Markdown 和文件名', () => {
  const r = buildReview({
    s: { t: '装个插件', at: ['E:\\a.md'], next: '跑测试' },
    usage: { calls: 12, miss: 1000, hit: 10000, out: 500, maxTool: 100, tools: { read: 5, pwsh: 2 }, files: ['E:\\a.md'] },
    note: '装完了',
  });
  // 同名任务同一天不能再互相覆盖：文件名要带时分
  assert.match(r.name, /^\d{4}-\d{2}-\d{2}-\d{4}-装个插件\.md$/);
  assert.match(r.md, /## 做完什么\n装完了/);
  assert.match(r.md, /12 步/);
  assert.match(r.md, /read 5、pwsh 2/);
  assert.match(r.md, /真用了 1 件/);
  assert.match(r.md, /下次第一步\n跑测试/);
});

test('教训：存、查、匹配、渲染', () => {
  const h = home();
  assert.deepEqual(loadLessons(h), []);
  const r = addLesson(h, { when: '插件,发版', do: '改完先 toggle 再验日志', why: 'remove+install 慢' });
  assert.equal(r.ok, true);
  addLesson(h, { when: '插件,发版', do: '改完先 toggle 再验日志', why: 'x' }); // 同一条 +1
  addLesson(h, { when: '小绘', do: '先看 AstrBot 日志' });
  const list = loadLessons(h);
  assert.equal(list.length, 2);
  assert.equal(list[0].n, 2);

  const hit = matchLessons(list, '这个插件要发版了');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].do, '改完先 toggle 再验日志');
  assert.equal(matchLessons(list, '完全不相关').length, 0);
  assert.equal(matchLessons(list, '').length, 0);
  assert.match(renderLessons(hit), /教训：\n  · 改完先 toggle 再验日志（remove\+install 慢）/);
  assert.equal(renderLessons([]), '');
});

test('pickLessons：命中的按词带出；一条都不命中就补最近一条并标「上次的」', () => {
  const list = [
    { id: 'l1', when: ['插件'], do: 'A', n: 1, last: '2026-12-12T08:00:00Z' },
    { id: 'l2', when: ['小绘'], do: 'B', n: 1, last: '2026-12-12T09:00:00Z' },
  ];
  const hit = pickLessons(list, '这个插件要改');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].do, 'A');
  assert.equal(hit[0].last, false);
  // 换个说法（任务里一个 when 词都没有）也带一条出来，标成上次的
  const miss = pickLessons(list, '加个 desk cost 看钱花在哪');
  assert.equal(miss.length, 1);
  assert.equal(miss[0].do, 'B'); // last 最新的那条
  assert.equal(miss[0].last, true);
  assert.match(renderLessons(miss), /← 上次的/);
  assert.deepEqual(pickLessons([], '随便'), []);
});

test('没有 when 的教训算「总是」', () => {
  const h = home();
  addLesson(h, { when: '', do: '先读 state 再动手' });
  const list = loadLessons(h);
  assert.equal(matchLessons(list, '随便什么任务').length, 1);
});

test('addLesson 没有做法就不记', () => {
  const h = home();
  assert.equal(addLesson(h, { when: 'x', do: '   ' }).ok, false);
  assert.deepEqual(loadLessons(h), []);
});
