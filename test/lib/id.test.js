/**
 * 标识生成：UUID 主键与营业日订单号。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { newId, orderNo } from '../../server/lib/id.js';

test('newId：UUID v4 且不重复', () => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ids = new Set();
  for (let index = 0; index < 100; index += 1) {
    const id = newId();
    assert.match(id, uuidPattern);
    ids.add(id);
  }
  assert.equal(ids.size, 100);
});

test('orderNo：GV-YYYYMMDD-0001 格式，序号至少 4 位', () => {
  assert.equal(orderNo('2026-01-02', 1), 'GV-20260102-0001');
  assert.equal(orderNo('2026-01-02', 999), 'GV-20260102-0999');
  assert.equal(orderNo('2026-12-31', 1000), 'GV-20261231-1000');
  assert.equal(orderNo('2026-01-02', 12345), 'GV-20260102-12345');
});

test('orderNo：非法日期或序号抛 E_VALIDATION', () => {
  assert.throws(() => orderNo('2026-13-01', 1), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => orderNo('2026-02-30', 1), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => orderNo('20260102', 1), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => orderNo('2026-01-02', 0), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => orderNo('2026-01-02', 1.5), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => orderNo('2026-01-02', 'abc'), (err) => err.code === 'E_VALIDATION');
});
