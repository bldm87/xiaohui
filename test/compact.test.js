import assert from 'node:assert/strict';
import test from 'node:test';

import { shouldAutoCompact } from '../lib/desk.js';

test('shouldAutoCompact 用真实 ctx 判，不看估算', () => {
  assert.equal(shouldAutoCompact({ ctx: 420000, calls: 100 }, 420000), true);
  assert.equal(shouldAutoCompact({ ctx: 419999, calls: 100 }, 420000), false);
  assert.equal(shouldAutoCompact({ ctx: 500000, calls: 100 }, 0), false); // 0 = 关掉
  assert.equal(shouldAutoCompact(null, 420000), false);
  assert.equal(shouldAutoCompact({ ctx: 500000 }, 420000), false); // 没跑过步
});

test('shouldAutoCompact 至少跑够步数才动手', () => {
  assert.equal(shouldAutoCompact({ ctx: 900000, calls: 3 }, 420000), false);
  assert.equal(shouldAutoCompact({ ctx: 900000, calls: 20 }, 420000), true);
  assert.equal(shouldAutoCompact({ ctx: 900000, calls: 20 }, 420000, 50), false);
});
