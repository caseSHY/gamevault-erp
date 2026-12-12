/**
 * 金额工具：整数分、按分钟折算、元分换算。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fenToYuan, prorateCents, yuanToFen } from '../../server/lib/money.js';

test('prorateCents：spec 样例 6000 分 × 90 分钟 = 9000 分', () => {
  assert.equal(prorateCents(6000, 90), 9000);
  assert.equal(prorateCents(6000, 60), 6000);
  assert.equal(prorateCents(8000, 120), 16000);
  assert.equal(prorateCents(6000, 0), 0);
});

test('prorateCents：先乘后除并四舍五入', () => {
  assert.equal(prorateCents(6000, 30), 3000);
  assert.equal(prorateCents(6000, 31), 3100); // 3100 分
  assert.equal(prorateCents(1000, 1), 17); // 16.666… → 17
  assert.equal(prorateCents(1, 30), 1); // 0.5 → 1
  assert.equal(prorateCents(0, 999), 0);
});

test('prorateCents：非法输入抛 E_VALIDATION', () => {
  for (const [hourly, minutes] of [
    [-1, 60],
    [6000, -1],
    [6000.5, 60],
    [6000, 60.5],
    ['6000', 60],
    [NaN, 60],
  ]) {
    assert.throws(
      () => prorateCents(hourly, minutes),
      (err) => err.code === 'E_VALIDATION' && err.status === 400,
    );
  }
});

test('fenToYuan / yuanToFen 往返', () => {
  assert.equal(fenToYuan(1250), 12.5);
  assert.equal(fenToYuan(0), 0);
  assert.equal(fenToYuan(1), 0.01);
  assert.equal(yuanToFen(12.5), 1250);
  assert.equal(yuanToFen('0.1'), 10);
  assert.equal(yuanToFen(0.29), 29);
  assert.equal(yuanToFen(0), 0);
});

test('fenToYuan / yuanToFen 非法输入抛 E_VALIDATION', () => {
  assert.throws(() => fenToYuan(1.5), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => yuanToFen('abc'), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => yuanToFen(''), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => yuanToFen(Infinity), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => yuanToFen(null), (err) => err.code === 'E_VALIDATION');
});
