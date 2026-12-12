/**
 * dsh-desk-inject — 把「台面」放进系统提示词：记忆在硬盘上，注意力只有一屏。
 *
 * 版本：
 *  v0.1  agent.inject("字符串")           签名错
 *  v0.2  created 时注入                  首轮 TRANSPORT 失败
 *  v0.3  agent.ctx.on('turn/end')        turn/end 是 session 事件，永不触发
 *  v0.4  ctx.systemPrompt.section()      每步现读，通了
 *  v0.5  按会话取 state/<sessionId>.json  多会话不再抢同一张桌子
 *  v0.6  默认 ~/.dsh-desk、纯逻辑拆出、可跨平台
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { pickState, renderDesk, sessionIdOf } from './desk.js';

export const name = 'dsh-desk-inject';
export const VERSION = '0.6.0';
export const inject = ['systemPrompt'];

const SECTION_NAME = 'dsh-desk-inject:desk';
const ORDER = 9900;

export { pickState, renderDesk, sessionIdOf };

export function apply(ctx) {
  const home = process.env.DSH_DESK_HOME || join(homedir(), '.dsh-desk');
  const logFile = process.env.DSH_DESK_LOG || join(home, 'inject.log');

  const log = (line) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* 记不上就算了 */
    }
  };

  try {
    mkdirSync(join(home, 'state'), { recursive: true });
  } catch {
    /* 建不了就算了 */
  }

  let lastText = '';
  let loggedKeys = false;

  ctx.effect(() =>
    ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: ORDER,
      text: (context) => {
        try {
          if (!loggedKeys) {
            loggedKeys = true;
            log(`context keys: ${Object.keys(context || {}).join(',')}`);
          }
          const sessionId = sessionIdOf(context);
          const { s, file } = pickState(home, sessionId);
          const text = renderDesk({ s, sessionId, file });
          if (text !== lastText) {
            lastText = text;
            log(text ? `ok(step) 台面 ${text.length} 字（${sessionId || 'default'}）` : 'ok(step) 台面为空');
          }
          return text;
        } catch (e) {
          log(`render 失败：${e && e.message}`);
          return '';
        }
      },
    }),
  );

  log(`已挂 systemPrompt.section（v${VERSION}，home=${home}）`);
  return { version: VERSION };
}

export default { name, inject, apply, version: VERSION };
