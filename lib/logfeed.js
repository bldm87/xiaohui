/**
 * 会话日志口：把 DSH 自己写的 session.v4.jsonl.zstd 读出来。
 *
 * 为什么要读它：插件的 meter 存在内存里，一重载就归零——台面就会低报。
 * 日志是宿主自己写的、不会丢，所以「本会话总共花了多少」以它为准，内存里的只算增量。
 *
 * 格式：多帧 zstd 首尾相接（28 B5 2F FD 分帧），每帧解出来是若干行 JSON 事件。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** 会话日志根目录（可用 DSH_SESSIONS_DIR 覆盖，测试用） */
export function sessionsRoot() {
  return process.env.DSH_SESSIONS_DIR || join(homedir(), '.dsh', 'sessions');
}

/**
 * 在 sessions/<workspace>/<会话目录>/session.v4.jsonl.zstd 里找日志。
 * 会话目录名有的带 `session-` 前缀、有的不带（取决于宿主怎么给的 id），两种都试。
 */
export function findSessionLog(sessionId, root = sessionsRoot()) {
  if (!sessionId) return '';
  const names = [`session-${sessionId}`, sessionId];
  let dirs = [];
  try {
    dirs = readdirSync(root);
  } catch {
    return '';
  }
  for (const d of dirs) {
    for (const n of names) {
      const f = join(root, d, n, 'session.v4.jsonl.zstd');
      if (existsSync(f)) return f;
    }
  }
  return '';
}

/** 按帧切开，逐帧解压，拼回文本 */
export function decompressFrames(buf) {
  const starts = [];
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) starts.push(i);
  }
  if (!starts.length) return '';
  let text = '';
  for (let k = 0; k < starts.length; k++) {
    const end = k + 1 < starts.length ? starts[k + 1] : buf.length;
    try {
      text += zstdDecompressSync(buf.subarray(starts[k], end)).toString('utf8');
      if (!text.endsWith('\n')) text += '\n';
    } catch {
      /* 尾帧可能正在写，跳过 */
    }
  }
  return text;
}

/** 读日志 → 事件数组（坏行跳过） */
export function readEvents(file) {
  if (!file || !existsSync(file)) return [];
  let buf;
  try {
    buf = readFileSync(file);
  } catch {
    return [];
  }
  const out = [];
  for (const line of decompressFrames(buf).split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* 半行 */
    }
  }
  return out;
}

/**
 * 从一行工具参数里抠出路径（read/write/edit 都叫 file_path，grep 叫 path）。
 * 只对"碰文件"的工具算，grep/pwsh 的 path 是搜索根，不是读过的件——混进来会把「漏件」判歪。
 */
const FILE_TOOLS = new Set(['read', 'write', 'edit', 'notebook', 'notebook_edit', 'office_docx', 'office_xlsx', 'office_pptx']);

function pathOf(argsText, toolName) {
  if (!argsText || !FILE_TOOLS.has(toolName)) return '';
  try {
    const a = JSON.parse(argsText);
    return String(a.file_path || a.path || a.filePath || '').trim();
  } catch {
    return '';
  }
}

/**
 * 扫一遍日志，算出这个会话到目前为止的真实用量。
 * 返回 { calls, miss, hit, out, ctx, maxTool, files, tools, compactions }
 *   files：读/写过的路径（按出现顺序、去重）
 *   tools：{ 工具名: 次数 }
 */
export function summarize(events) {
  const s = { calls: 0, miss: 0, hit: 0, out: 0, ctx: 0, maxTool: 0, files: [], tools: {}, compactions: 0 };
  const seen = new Set();
  for (const e of events) {
    const t = e?.type;
    if (t === 'assistant/message' || t === 'compaction/summary') {
      const u = e?.data?.usage;
      if (!u || typeof u.inputTokens !== 'number') continue;
      s.calls += 1;
      s.miss += u.inputTokens || 0;
      s.hit += u.cacheReadTokens || 0;
      s.out += u.outputTokens || 0;
      s.ctx = (u.inputTokens || 0) + (u.cacheReadTokens || 0);
      if (t === 'compaction/summary') s.compactions += 1;
    } else if (t === 'tool/call') {
      const name = e?.data?.name || '?';
      s.tools[name] = (s.tools[name] || 0) + 1;
      const p = pathOf(e?.data?.arguments, name);
      if (p && !seen.has(p)) {
        seen.add(p);
        s.files.push(p);
      }
    } else if (t === 'tool/result') {
      const content = e?.data?.message?.content;
      let n = 0;
      if (Array.isArray(content)) for (const c of content) n += String(c?.text || '').length;
      if (n > s.maxTool) s.maxTool = n;
    }
  }
  return s;
}

/** 一步到位：给会话 id，返回它的真实用量（没日志就返回空壳） */
export function usageOf(sessionId, root) {
  const file = findSessionLog(sessionId, root);
  if (!file) return { ...summarize([]), file: '' };
  return { ...summarize(readEvents(file)), file };
}
