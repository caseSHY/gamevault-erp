/**
 * 营业日 / 时区 / 日期区间 / 时长工具。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  businessDate,
  daysInMonth,
  monthRange,
  parseDurationMinutes,
  startOfBusinessDay,
} from '../../server/lib/time.js';

test('businessDate：跨 UTC 午夜按 Asia/Shanghai 归属营业日', () => {
  // 2026-01-01T16:30:00Z = 上海 2026-01-02 00:30
  assert.equal(businessDate(Date.UTC(2026, 0, 1, 16, 30)), '2026-01-02');
  // 2026-01-01T15:59:00Z = 上海 2026-01-01 23:59
  assert.equal(businessDate(Date.UTC(2026, 0, 1, 15, 59)), '2026-01-01');
  // 指定 UTC 时区时不偏移
  assert.equal(businessDate(Date.UTC(2026, 0, 1, 16, 30), 'UTC'), '2026-01-01');
});

test('startOfBusinessDay：返回该时区当日 00:00:00 的 epoch ms', () => {
  assert.equal(startOfBusinessDay('2026-01-02', 'Asia/Shanghai'), Date.UTC(2026, 0, 1, 16));
  assert.equal(startOfBusinessDay('2026-07-01', 'Asia/Shanghai'), Date.UTC(2026, 5, 30, 16));
  assert.equal(startOfBusinessDay('2026-01-02', 'UTC'), Date.UTC(2026, 0, 2));
  // 与 businessDate 互为往返
  for (const date of ['2026-01-01', '2026-01-02', '2026-12-31', '2024-02-29']) {
    assert.equal(businessDate(startOfBusinessDay(date, 'Asia/Shanghai')), date);
  }
});

test('addDays：跨月、跨年、闰年', () => {
  assert.equal(addDays('2026-01-01', 31), '2026-02-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('2023-02-28', 1), '2023-03-01');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('daysInMonth / monthRange', () => {
  assert.equal(daysInMonth(2026, 1), 31);
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2024, 2), 29);
  assert.equal(daysInMonth(2026, 4), 30);
  assert.deepEqual(monthRange(2026, 1), { from: '2026-01-01', to: '2026-01-31', days: 31 });
  assert.deepEqual(monthRange(2024, 2), { from: '2024-02-01', to: '2024-02-29', days: 29 });
  assert.deepEqual(monthRange('2026', '09'), { from: '2026-09-01', to: '2026-09-30', days: 30 });
  assert.throws(() => daysInMonth(2026, 13), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => monthRange(2026, 0), (err) => err.code === 'E_VALIDATION');
});

test('parseDurationMinutes：非负整分钟', () => {
  assert.equal(parseDurationMinutes(0, 90 * 60000), 90);
  assert.equal(parseDurationMinutes(0, 89 * 60000 + 59999), 89);
  assert.equal(parseDurationMinutes(1000, 1000), 0);
  assert.equal(parseDurationMinutes(1000, 0), 0); // 结束早于开始 → 0
  assert.throws(() => parseDurationMinutes('0', 1000), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => parseDurationMinutes(0, NaN), (err) => err.code === 'E_VALIDATION');
});

test('非法日期字符串 / 时区抛 E_VALIDATION', () => {
  for (const date of ['2026-13-01', '2026-02-30', '2026-1-1', 'abc', '', null, 20260102]) {
    assert.throws(() => startOfBusinessDay(date), (err) => err.code === 'E_VALIDATION');
    assert.throws(() => addDays(date, 1), (err) => err.code === 'E_VALIDATION');
  }
  assert.throws(() => businessDate(0, 'Not/AZone'), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => businessDate('0'), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => startOfBusinessDay('2026-01-01', 'Not/AZone'), (err) => err.code === 'E_VALIDATION');
});
