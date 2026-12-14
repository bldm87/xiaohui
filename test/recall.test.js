import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { recallMemory } from '../lib/desk.js';

function makeHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-desk-recall-'));
  mkdirSync(join(home, 'memory'), { recursive: true });
  mkdirSync(join(home, 'journal'), { recursive: true });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';

test('summary/chat/journal 三路命中，summary 优先、已核 chat 次之', (t) => {
  const home = makeHome(t);
  writeFileSync(join(home, 'memory', 'summary.jsonl'), jsonl([
    { ts: '2026-12-14T08:00:00.000Z', text: '小绘书架上架了《全职高手》，1765 章' },
  ]));
  writeFileSync(join(home, 'memory', 'chat.jsonl'), jsonl([
    { ts: '2026-12-14T11:00:00.000Z', user: '全职高手好看吗', gist: '蝴蝶蓝的网游小说', verified: true },
  ]));
  writeFileSync(join(home, 'journal', '2026-12-13.jsonl'), jsonl([
    { ts: '2026-12-13T12:00:00.000Z', user: '把那本全职高手加进去', reply: '加好了，切成 1765 章' },
  ]));

  const r = recallMemory(home, '全职');
  assert.equal(r.total, 3);
  assert.equal(r.missed, false);
  assert.match(r.lines[0], /^记忆\[2026-12-14\]/);
  assert.match(r.lines[1], /^闲聊\[2026-12-14\]/);
  assert.match(r.lines[2], /^日记\[2026-12-13\]/);
});

test('未核实的闲聊回答不参与回忆', (t) => {
  const home = makeHome(t);
  writeFileSync(join(home, 'memory', 'chat.jsonl'), jsonl([
    { ts: '2026-12-14T10:00:00.000Z', user: '上次全职高手读了多少', gist: '一句都没读' },
    { ts: '2026-12-14T10:01:00.000Z', user: '全职高手进度', gist: '读了 12 章', verified: false },
  ]));
  const r = recallMemory(home, '全职高手');
  assert.equal(r.total, 0);
  assert.equal(r.missed, true);
});

test('闲聊轮写进 journal 的台面话不当回忆', (t) => {
  const home = makeHome(t);
  writeFileSync(join(home, 'journal', '2026-12-14.jsonl'), jsonl([
    { ts: '2026-12-14T10:00:00.000Z', mode: 'chat', kind: 'meta', user: '在吗', reply: '台面还停在《全职高手》，等你哪天说想读' },
    { ts: '2026-12-14T10:00:00.000Z', mode: '', kind: 'meta', user: '在吗', reply: '台面还停在《全职高手》' },
    { ts: '2026-12-14T09:00:00.000Z', mode: 'work', user: '加全职高手', reply: '切成 1765 章' },
  ]));
  const r = recallMemory(home, '全职');
  assert.equal(r.total, 1);
  assert.match(r.lines[0], /切成 1765 章/);
});

test('多个词要全命中', (t) => {
  const home = makeHome(t);
  writeFileSync(join(home, 'memory', 'summary.jsonl'), jsonl([
    { ts: '2026-12-14T10:00:00.000Z', text: '全职高手进了书架' },
    { ts: '2026-12-14T09:00:00.000Z', text: '全职高手很好看' },
  ]));
  const r = recallMemory(home, '全职 书架');
  assert.equal(r.total, 1);
  assert.match(r.lines[0], /进了书架/);
});

test('最多 3 行，超出的报总数', (t) => {
  const home = makeHome(t);
  writeFileSync(join(home, 'memory', 'chat.jsonl'), jsonl([
    { ts: '2026-12-14T01:00:00.000Z', user: '书', gist: '一', verified: true },
    { ts: '2026-12-14T02:00:00.000Z', user: '书', gist: '二', verified: true },
    { ts: '2026-12-14T03:00:00.000Z', user: '书', gist: '三', verified: true },
    { ts: '2026-12-14T04:00:00.000Z', user: '书', gist: '四', verified: true },
  ]));
  const r = recallMemory(home, '书');
  assert.equal(r.total, 4);
  assert.equal(r.lines.length, 3);
  assert.match(r.lines[0], /四/);
});

test('空手：missed 为 true，不编答案', (t) => {
  const home = makeHome(t);
  writeFileSync(join(home, 'memory', 'summary.jsonl'), jsonl([
    { ts: '2026-12-14T10:00:00.000Z', text: '别的事' },
  ]));
  const r = recallMemory(home, '不存在的词');
  assert.equal(r.missed, true);
  assert.deepEqual(r.lines, []);
  assert.equal(r.total, 0);
});

test('坏行跳过，不影响后面的命中', (t) => {
  const home = makeHome(t);
  writeFileSync(join(home, 'memory', 'chat.jsonl'), '{坏行\n' + jsonl([
    { ts: '2026-12-14T09:00:00.000Z', user: '书架', gist: '十六本', verified: true },
  ]));
  const r = recallMemory(home, '书架');
  assert.equal(r.total, 1);
  assert.match(r.lines[0], /十六本/);
});
