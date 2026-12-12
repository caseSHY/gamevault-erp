/**
 * gamevault.pricing@1 —— orderTotals、模块导出面与跨函数组合测试。
 *
 * 契约来源：spec.md Public（六个导出）与金额例
 * `subtotal=41000, permille=950 → discount 2050, total 38950`。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import * as pricing from '../../server/domain/pricing.js';

const {
  BILLING_POLICIES,
  billMinutes,
  quoteServiceLine,
  quoteRoomLine,
  quoteProductLine,
  memberDiscount,
  orderTotals,
} = pricing;

const MS_PER_MINUTE = 60000;
const START_AT = 0;

/** @param {number} minutes */
function endAt(minutes) {
  return START_AT + minutes * MS_PER_MINUTE;
}

/** @param {Array<number>} amounts */
function lineFixtures(amounts) {
  return amounts.map((amount_cents) => ({ amount_cents }));
}

test('模块导出面：1 个策略常量 + 6 个函数', () => {
  assert.deepEqual(Object.keys(pricing).sort(), [
    'BILLING_POLICIES',
    'billMinutes',
    'memberDiscount',
    'orderTotals',
    'quoteProductLine',
    'quoteRoomLine',
    'quoteServiceLine',
  ]);
  for (const name of [
    'billMinutes',
    'memberDiscount',
    'orderTotals',
    'quoteProductLine',
    'quoteRoomLine',
    'quoteServiceLine',
  ]) {
    assert.equal(typeof pricing[name], 'function', name);
  }
  assert.deepEqual(BILLING_POLICIES, ['ROUND_HALF_THEN_HOUR', 'ROUND_UP_HOUR', 'EXACT_MINUTE']);
});

test('金额例：subtotal=41000、permille=950 → discount 2050、total 38950', () => {
  assert.deepEqual(orderTotals({ lines: lineFixtures([21000, 20000]), member_discount_permille: 950 }), {
    subtotal_cents: 41000,
    discount_cents: 2050,
    total_cents: 38950,
  });
});

test('默认 member_discount_permille=1000：不打折', () => {
  assert.deepEqual(orderTotals({ lines: lineFixtures([21000, 20000]) }), {
    subtotal_cents: 41000,
    discount_cents: 0,
    total_cents: 41000,
  });
});

test('仅手动优惠：member=1000 + manual=500 → 500', () => {
  assert.deepEqual(
    orderTotals({ lines: lineFixtures([41000]), manual_discount_cents: 500 }),
    { subtotal_cents: 41000, discount_cents: 500, total_cents: 40500 },
  );
});

test('会员折扣 + 手动优惠叠加：2050 + 500 = 2550', () => {
  assert.deepEqual(
    orderTotals({ lines: lineFixtures([41000]), member_discount_permille: 950, manual_discount_cents: 500 }),
    { subtotal_cents: 41000, discount_cents: 2550, total_cents: 38450 },
  );
});

test('折扣 clamp 到 subtotal：手动优惠超过小计 → total=0', () => {
  assert.deepEqual(orderTotals({ lines: lineFixtures([1000]), manual_discount_cents: 5000 }), {
    subtotal_cents: 1000,
    discount_cents: 1000,
    total_cents: 0,
  });
});

test('会员全折 + 手动优惠仍 clamp 到 subtotal', () => {
  assert.deepEqual(
    orderTotals({ lines: lineFixtures([1000]), member_discount_permille: 0, manual_discount_cents: 500 }),
    { subtotal_cents: 1000, discount_cents: 1000, total_cents: 0 },
  );
});

test('空明细：subtotal/discount/total 均为 0（含折扣参数）', () => {
  assert.deepEqual(orderTotals({ lines: [] }), {
    subtotal_cents: 0,
    discount_cents: 0,
    total_cents: 0,
  });
  assert.deepEqual(orderTotals({ lines: [], member_discount_permille: 950, manual_discount_cents: 500 }), {
    subtotal_cents: 0,
    discount_cents: 0,
    total_cents: 0,
  });
});

test('多行求和：100 + 200 + 300 = 600；0 金额行合法', () => {
  assert.deepEqual(orderTotals({ lines: lineFixtures([100, 0, 200, 300]) }), {
    subtotal_cents: 600,
    discount_cents: 0,
    total_cents: 600,
  });
});

test('单行明细', () => {
  assert.deepEqual(orderTotals({ lines: lineFixtures([12345]), member_discount_permille: 900 }), {
    subtotal_cents: 12345,
    discount_cents: 1234,
    total_cents: 11111,
  });
});

test('输出字段恰好为 subtotal_cents/discount_cents/total_cents', () => {
  const result = orderTotals({ lines: lineFixtures([100]) });
  assert.deepEqual(Object.keys(result), ['subtotal_cents', 'discount_cents', 'total_cents']);
});

test('不修改明细入参（冻结数组与冻结行）', () => {
  const lines = Object.freeze(
    lineFixtures([21000, 20000]).map((line) => Object.freeze({ ...line, kind: 'SERVICE' })),
  );
  const snapshot = lines.map((line) => ({ ...line }));
  const result = orderTotals({ lines, member_discount_permille: 950, manual_discount_cents: 0 });
  assert.deepEqual(result, { subtotal_cents: 41000, discount_cents: 2050, total_cents: 38950 });
  assert.deepEqual(
    lines.map((line) => ({ ...line })),
    snapshot,
  );
});

test('非法入参：lines 缺失/非数组、行缺 amount_cents、负数/字符串/小数 → TypeError', () => {
  assert.throws(() => orderTotals(), { name: 'TypeError', message: /lines/ });
  assert.throws(() => orderTotals({}), { name: 'TypeError', message: /lines/ });
  assert.throws(() => orderTotals({ lines: null }), { name: 'TypeError', message: /lines/ });
  assert.throws(() => orderTotals({ lines: 'abc' }), { name: 'TypeError', message: /lines/ });
  assert.throws(() => orderTotals({ lines: {} }), { name: 'TypeError', message: /lines/ });
  assert.throws(() => orderTotals({ lines: [null] }), { name: 'TypeError', message: /lines\[0\]/ });
  assert.throws(() => orderTotals({ lines: [{}] }), {
    name: 'TypeError',
    message: /lines\[0\]\.amount_cents/,
  });
  for (const amount_cents of [-1, 1.5, '100', NaN, Infinity, null]) {
    assert.throws(
      () => orderTotals({ lines: [{ amount_cents }] }),
      { name: 'TypeError', message: /lines\[0\]\.amount_cents/ },
      `amount_cents=${String(amount_cents)}`,
    );
  }
});

test('非法入参：member_discount_permille / manual_discount_cents 非法 → TypeError', () => {
  const base = { lines: lineFixtures([1000]) };
  for (const member_discount_permille of [-1, 1.5, '950', null, NaN]) {
    assert.throws(
      () => orderTotals({ ...base, member_discount_permille }),
      { name: 'TypeError', message: /member_discount_permille/ },
      `permille=${String(member_discount_permille)}`,
    );
  }
  for (const manual_discount_cents of [-1, 1.5, '500', null, NaN]) {
    assert.throws(
      () => orderTotals({ ...base, manual_discount_cents }),
      { name: 'TypeError', message: /manual_discount_cents/ },
      `manual=${String(manual_discount_cents)}`,
    );
  }
});

test('六个导出组合成一张单：服务 + 房间 + 商品 → 会员 95 折', () => {
  const serviceLine = quoteServiceLine({
    service: {
      hourly_price_cents: 6000,
      extra_controller_price_cents: 1000,
      included_controllers: 1,
      billing_policy: 'ROUND_HALF_THEN_HOUR',
      min_bill_minutes: 0,
    },
    start_at: START_AT,
    end_at: endAt(61),
    controller_count: 2,
  });
  const roomLine = quoteRoomLine({
    room: { hourly_price_cents: 8000 },
    start_at: START_AT,
    end_at: endAt(91),
  });
  const productLine = quoteProductLine({ product: { price_cents: 500, cost_cents: 200 }, quantity: 2 });

  assert.equal(serviceLine.amount_cents, 10500);
  assert.equal(roomLine.amount_cents, 16000);
  assert.equal(productLine.amount_cents, 1000);

  const totals = orderTotals({
    lines: [serviceLine, roomLine, productLine],
    member_discount_permille: 950,
  });
  assert.deepEqual(totals, {
    subtotal_cents: 27500,
    discount_cents: 1375,
    total_cents: 26125,
  });
});

test('billMinutes 与 quoteServiceLine 的 billed_minutes 保持一致', () => {
  const service = {
    hourly_price_cents: 6000,
    extra_controller_price_cents: 1000,
    included_controllers: 1,
    billing_policy: 'ROUND_HALF_THEN_HOUR',
    min_bill_minutes: 30,
  };
  for (const duration of [0, 1, 30, 31, 60, 61, 89, 91, 120, 121]) {
    const bill = billMinutes({
      start_at: START_AT,
      end_at: endAt(duration),
      policy: service.billing_policy,
      min_bill_minutes: service.min_bill_minutes,
    });
    const line = quoteServiceLine({
      service,
      start_at: START_AT,
      end_at: endAt(duration),
      controller_count: 1,
    });
    assert.equal(line.duration_minutes, bill.duration_minutes, `duration=${duration}`);
    assert.equal(line.billed_minutes, bill.billed_minutes, `duration=${duration}`);
  }
});

test('memberDiscount 与 orderTotals 的会员折扣部分一致', () => {
  const lines = lineFixtures([21000, 20000]);
  for (const permille of [0, 1, 500, 950, 1000, 1200]) {
    const expected = memberDiscount(41000, permille);
    assert.equal(orderTotals({ lines, member_discount_permille: permille }).discount_cents, expected);
  }
});
