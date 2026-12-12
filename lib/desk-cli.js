#!/usr/bin/env node
/**
 * desk-cli — 台面的"手"：读一眼、记已读、改状态。
 *
 *   node lib/desk-cli.js status                 看当前台面
 *   node lib/desk-cli.js read <文件路径>         记一笔"读过了"
 *   node lib/desk-cli.js stop <文本>             改"停在哪"
 *   node lib/desk-cli.js next <文本>             改"下一步"
 *   node lib/desk-cli.js touch                  只打时间戳（提醒我它新鲜）
 *
 * 会话取自环境变量 DSH_DESK_SESSION；没给就用 default（~/.dsh-desk/state.json）。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { addRead, pickState, renderDesk, stateFileFor, touch } from './desk.js';

const HOME = process.env.DSH_DESK_HOME || join(homedir(), '.dsh-desk');
const SESSION = process.env.DSH_DESK_SESSION || '';

function load() {
  const { s, file } = pickState(HOME, SESSION);
  return { s: s || {}, file: file || stateFileFor(HOME, SESSION) };
}

function save(file, s) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(s, null, 1));
  renameSync(tmp, file);
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = rest.join(' ').trim();
  const { s, file } = load();

  if (!cmd || cmd === 'status') {
    const text = renderDesk({ s, sessionId: SESSION, file });
    console.log(text || '（台面是空的）');
    console.log(`\n文件：${file}`);
    return;
  }

  if (cmd === 'read') {
    if (!arg) throw new Error('read 要给文件路径');
    save(file, addRead(s, arg));
    console.log(`已记：${arg}`);
    return;
  }

  if (cmd === 'stop' || cmd === 'next' || cmd === 'blocked' || cmd === 't') {
    if (!arg) throw new Error(`${cmd} 要给内容`);
    save(file, touch({ ...s, [cmd]: arg }));
    console.log(`已改 ${cmd}：${arg}`);
    return;
  }

  if (cmd === 'touch') {
    save(file, touch(s));
    console.log('已打时间戳');
    return;
  }

  throw new Error(`不认识的命令：${cmd}`);
}

try {
  main();
} catch (e) {
  console.error(String(e.message || e));
  process.exitCode = 1;
}
