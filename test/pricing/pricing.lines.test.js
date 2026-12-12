/**
 * gamevault.pricing@1 —— 服务/房间/商品行报价与会员折扣测试。
 *
 * 契约来源：spec.md Public 六个导出中的 quoteServiceLine / quoteRoomLine /
 * quoteProductLine / memberDiscount 与「金额例」。
 *
 * 已知契约冲突（实现以 PR-4 公式为权威，见 CCR refs/dsh/ccr/gamevault.pricing/1）：
 * spec 金额例 `controller_count=2, included=1, extra=1000, billed=90 → 1000`，
 * 但 PR-4 手柄费公式为 `max(0, 2-1) × Math.round(1000×90/60)` = 1500；
 * docs/REQ-001.md §5 PR-4 与 specs/WISH-COVERAGE.md W-03（120 分钟 → 手柄 2000）均支持按分钟折算。
 * 本文件断言公式值 1500，并保留 120 分钟 → 2000 的 W-03 例作交叉验证。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  quoteServiceLine,
  quoteRoomLine,
  quoteProductLine,
  memberDiscount,
} from '../../server/domain/pricing.js';

const MS_PER_MINUTE = 60000;
const START_AT = 0;

/** @param {number} minutes */
function endAt(minutes) {
  return START_AT + minutes * MS_PER_MINUTE;
}

/** @param {Partial<Record<string, unknown>>} overrides */
function serviceFixture(overrides = {}) {
  return {
    hourly_price_cents: 6000,
    extra_controller_price_cents: 1000,
    included_controllers: 1,
    billing_policy: 'ROUND_HALF_THEN_HOUR',
    min_bill_minutes: 0,
    ...overrides,
  };
}

// ---------------- quoteServiceLine ----------------

test('金额例：hourly=6000、billed=90（61 分钟）→ 时间费 9000', () => {
  const result = quoteServiceLine({
    service: serviceFixture(),
    start_at: START_AT,
    end_at: endAt(61),
    controller_count: 1,
  });
  assert.deepEqual(result, {
    duration_minutes: 61,
    billed_minutes: 90,
    time_amount_cents: 9000,
    controller_amount_cents: 0,
    amount_cents: 9000,
  });
});

test('金额例：hourly=8000、billed=120（91 分钟）→ 时间费 16000', () => {
  const result = quoteServiceLine({
    service: serviceFixture({ hourly_price_cents: 8000 }),
    start_at: START_AT,
    end_at: endAt(91),
    controller_count: 1,
  });
  assert.deepEqual(result, {
    duration_minutes: 91,
    billed_minutes: 120,
    time_amount_cents: 16000,
    controller_amount_cents: 0,
    amount_cents: 16000,
  });
});

test('手柄费按分钟折算：count=2, included=1, extra=1000, billed=90 → 1500（spec 例写 1000，见 CCR）', () => {
  const result = quoteServiceLine({
    service: serviceFixture(),
    start_at: START_AT,
    end_at: endAt(61),
    controller_count: 2,
  });
  assert.deepEqual(result, {
    duration_minutes: 61,
    billed_minutes: 90,
    time_amount_cents: 9000,
    controller_amount_cents: 1500,
    amount_cents: 10500,
  });
});

test('W-03 交叉验证：91 分钟（billed=120）+ 2 手柄 → 时间 12000 + 手柄 2000 = 14000', () => {
  const result = quoteServiceLine({
    service: serviceFixture(),
    start_at: START_AT,
    end_at: endAt(91),
    controller_count: 2,
  });
  assert.deepEqual(result, {
    duration_minutes: 91,
    billed_minutes: 120,
    time_amount_cents: 12000,
    controller_amount_cents: 2000,
    amount_cents: 14000,
  });
});

test('手柄数不超过含手柄数时手柄费为 0', () => {
  const cases = [
    { controller_count: 0, included_controllers: 0 },
    { controller_count: 1, included_controllers: 1 },
    { controller_count: 2, included_controllers: 5 },
  ];
  for (const { controller_count, included_controllers } of cases) {
    const result = quoteServiceLine({
      service: serviceFixture({ included_controllers }),
      start_at: START_AT,
      end_at: endAt(61),
      controller_count,
    });
    assert.equal(result.controller_amount_cents, 0, `count=${controller_count}`);
    assert.equal(result.amount_cents, result.time_amount_cents);
  }
});

test('多个加手柄：count=3, included=1, billed=60, extra=500 → 2 × 500 = 1000', () => {
  const result = quoteServiceLine({
    service: serviceFixture({ extra_controller_price_cents: 500 }),
    start_at: START_AT,
    end_at: endAt(60),
    controller_count: 3,
  });
  assert.deepEqual(result, {
    duration_minutes: 60,
    billed_minutes: 60,
    time_amount_cents: 6000,
    controller_amount_cents: 1000,
    amount_cents: 7000,
  });
});

test('先乘后除四舍五入：hourly=999、billed=30 → round(499.5) = 500', () => {
  const result = quoteServiceLine({
    service: serviceFixture({ hourly_price_cents: 999 }),
    start_at: START_AT,
    end_at: endAt(1),
    controller_count: 1,
  });
  assert.equal(result.billed_minutes, 30);
  assert.equal(result.time_amount_cents, 500);
  assert.equal(result.amount_cents, 500);
});

test('手柄费单价四舍五入：extra=999、billed=30、1 个加手柄 → 500', () => {
  const result = quoteServiceLine({
    service: serviceFixture({ extra_controller_price_cents: 999 }),
    start_at: START_AT,
    end_at: endAt(1),
    controller_count: 2,
  });
  assert.equal(result.controller_amount_cents, 500);
});

test('服务计费策略 EXACT_MINUTE：30 分钟按 30 计费', () => {
  const result = quoteServiceLine({
    service: serviceFixture({ billing_policy: 'EXACT_MINUTE' }),
    start_at: START_AT,
    end_at: endAt(30),
    controller_count: 2,
  });
  assert.deepEqual(result, {
    duration_minutes: 30,
    billed_minutes: 30,
    time_amount_cents: 3000,
    controller_amount_cents: 500,
    amount_cents: 3500,
  });
});

test('服务计费策略 ROUND_UP_HOUR：61 分钟按 120 计费', () => {
  const result = quoteServiceLine({
    service: serviceFixture({ billing_policy: 'ROUND_UP_HOUR' }),
    start_at: START_AT,
    end_at: endAt(61),
    controller_count: 1,
  });
  assert.deepEqual(result, {
    duration_minutes: 61,
    billed_minutes: 120,
    time_amount_cents: 12000,
    controller_amount_cents: 0,
    amount_cents: 12000,
  });
});

test('服务最低计费 min_bill_minutes：1 分钟抬到 60 分钟', () => {
  const result = quoteServiceLine({
    service: serviceFixture({ min_bill_minutes: 60 }),
    start_at: START_AT,
    end_at: endAt(1),
    controller_count: 1,
  });
  assert.deepEqual(result, {
    duration_minutes: 1,
    billed_minutes: 60,
    time_amount_cents: 6000,
    controller_amount_cents: 0,
    amount_cents: 6000,
  });
});

test('服务时长 0：billed 与金额全为 0（忽略手柄数与最低计费）', () => {
  const result = quoteServiceLine({
    service: serviceFixture({ min_bill_minutes: 60 }),
    start_at: endAt(10),
    end_at: endAt(10),
    controller_count: 3,
  });
  assert.deepEqual(result, {
    duration_minutes: 0,
    billed_minutes: 0,
    time_amount_cents: 0,
    controller_amount_cents: 0,
    amount_cents: 0,
  });
});

test('服务行只读声明字段：多余字段被忽略，冻结对象不被修改', () => {
  const service = Object.freeze(
    serviceFixture({ id: 'svc-1', name: 'PS5', status: 'ACTIVE', extra: { nested: true } }),
  );
  const result = quoteServiceLine({
    service,
    start_at: START_AT,
    end_at: endAt(61),
    controller_count: 1,
  });
  assert.deepEqual(result, {
    duration_minutes: 61,
    billed_minutes: 90,
    time_amount_cents: 9000,
    controller_amount_cents: 0,
    amount_cents: 9000,
  });
  assert.deepEqual(Object.keys(service), [
    'hourly_price_cents',
    'extra_controller_price_cents',
    'included_controllers',
    'billing_policy',
    'min_bill_minutes',
    'id',
    'name',
    'status',
    'extra',
  ]);
});

test('服务行非法入参：缺字段 / 负数 / 非整数 / 非 number / 未知策略 → TypeError', () => {
  const base = { start_at: START_AT, end_at: endAt(61), controller_count: 1 };

  assert.throws(() => quoteServiceLine({ ...base }), { name: 'TypeError', message: /service/ });
  assert.throws(() => quoteServiceLine({ ...base, service: null }), {
    name: 'TypeError',
    message: /service/,
  });
  assert.throws(() => quoteServiceLine({ ...base, service: [] }), {
    name: 'TypeError',
    message: /service/,
  });

  for (const field of [
    'hourly_price_cents',
    'extra_controller_price_cents',
    'included_controllers',
    'billing_policy',
    'min_bill_minutes',
  ]) {
    const service = serviceFixture();
    delete service[field];
    assert.throws(
      () => quoteServiceLine({ ...base, service }),
      { name: 'TypeError', message: new RegExp(field) },
      `missing ${field}`,
    );
  }

  const invalidFields = {
    hourly_price_cents: [-1, 1.5, '6000', NaN, Infinity],
    extra_controller_price_cents: [-1, 1.5, '1000', NaN, Infinity],
    included_controllers: [-1, 1.5, '1', NaN],
    min_bill_minutes: [-1, 1.5, '0', NaN],
  };
  for (const [field, values] of Object.entries(invalidFields)) {
    for (const value of values) {
      assert.throws(
        () => quoteServiceLine({ ...base, service: serviceFixture({ [field]: value }) }),
        { name: 'TypeError', message: new RegExp(field) },
        `${field}=${String(value)}`,
      );
    }
  }

  assert.throws(
    () => quoteServiceLine({ ...base, service: serviceFixture({ billing_policy: 'HOURLY' }) }),
    { name: 'TypeError', message: /billing_policy/ },
  );

  for (const controller_count of [undefined, -1, 1.5, '2', null, NaN]) {
    assert.throws(
      () => quoteServiceLine({ ...base, service: serviceFixture(), controller_count }),
      { name: 'TypeError', message: /controller_count/ },
      `controller_count=${String(controller_count)}`,
    );
  }

  assert.throws(() => quoteServiceLine({ ...base, service: serviceFixture(), start_at: -1 }), {
    name: 'TypeError',
    message: /start_at/,
  });
  assert.throws(() => quoteServiceLine({ ...base, service: serviceFixture(), end_at: NaN }), {
    name: 'TypeError',
    message: /end_at/,
  });
});

// ---------------- quoteRoomLine ----------------

/** @param {Partial<Record<string, unknown>>} overrides */
function roomFixture(overrides = {}) {
  return { hourly_price_cents: 8000, ...overrides };
}

test('房间行：时长 0 → billed 0 / 金额 0', () => {
  assert.deepEqual(
    quoteRoomLine({ room: roomFixture(), start_at: endAt(5), end_at: endAt(5) }),
    { duration_minutes: 0, billed_minutes: 0, amount_cents: 0 },
  );
});

test('房间行固定最低 60 分钟：1/30/60 分钟都按 60 计费', () => {
  for (const duration of [1, 30, 60]) {
    assert.deepEqual(
      quoteRoomLine({ room: roomFixture(), start_at: START_AT, end_at: endAt(duration) }),
      { duration_minutes: duration, billed_minutes: 60, amount_cents: 8000 },
      `duration=${duration}`,
    );
  }
});

test('房间行 61 分钟 → billed 90 → 8000×90/60 = 12000', () => {
  assert.deepEqual(quoteRoomLine({ room: roomFixture(), start_at: START_AT, end_at: endAt(61) }), {
    duration_minutes: 61,
    billed_minutes: 90,
    amount_cents: 12000,
  });
});

test('房间行 91 分钟 → billed 120 → 16000', () => {
  assert.deepEqual(quoteRoomLine({ room: roomFixture(), start_at: START_AT, end_at: endAt(91) }), {
    duration_minutes: 91,
    billed_minutes: 120,
    amount_cents: 16000,
  });
});

test('房间行 90 分钟 → 公式 billed 90 → 12000（spec 表写 120，见 CCR）', () => {
  assert.deepEqual(quoteRoomLine({ room: roomFixture(), start_at: START_AT, end_at: endAt(90) }), {
    duration_minutes: 90,
    billed_minutes: 90,
    amount_cents: 12000,
  });
});

test('房间行忽略 room 上的 billing_policy/min_bill_minutes（固定半小时间隔+最低 60）', () => {
  const room = roomFixture({ billing_policy: 'EXACT_MINUTE', min_bill_minutes: 0 });
  assert.deepEqual(quoteRoomLine({ room, start_at: START_AT, end_at: endAt(1) }), {
    duration_minutes: 1,
    billed_minutes: 60,
    amount_cents: 8000,
  });
});

test('房间行先乘后除四舍五入：hourly=999、billed=60 → 999', () => {
  assert.equal(
    quoteRoomLine({ room: roomFixture({ hourly_price_cents: 999 }), start_at: START_AT, end_at: endAt(1) })
      .amount_cents,
    999,
  );
});

test('房间行不修改冻结的 room 入参；多余字段被忽略', () => {
  const room = Object.freeze(roomFixture({ id: 'room-1', name: '四人包' }));
  const result = quoteRoomLine({ room, start_at: START_AT, end_at: endAt(61) });
  assert.deepEqual(result, { duration_minutes: 61, billed_minutes: 90, amount_cents: 12000 });
  assert.deepEqual(Object.keys(room), ['hourly_price_cents', 'id', 'name']);
});

test('房间行非法入参：TypeError 且消息含字段名', () => {
  const base = { start_at: START_AT, end_at: endAt(61) };
  assert.throws(() => quoteRoomLine({ ...base }), { name: 'TypeError', message: /room/ });
  assert.throws(() => quoteRoomLine({ ...base, room: null }), { name: 'TypeError', message: /room/ });
  assert.throws(() => quoteRoomLine({ ...base, room: [] }), { name: 'TypeError', message: /room/ });
  assert.throws(() => quoteRoomLine({ ...base, room: {} }), {
    name: 'TypeError',
    message: /hourly_price_cents/,
  });
  for (const value of [-1, 1.5, '8000', NaN, Infinity, null]) {
    assert.throws(
      () => quoteRoomLine({ ...base, room: roomFixture({ hourly_price_cents: value }) }),
      { name: 'TypeError', message: /hourly_price_cents/ },
      `hourly_price_cents=${String(value)}`,
    );
  }
  assert.throws(() => quoteRoomLine({ ...base, room: roomFixture(), start_at: '0' }), {
    name: 'TypeError',
    message: /start_at/,
  });
  assert.throws(() => quoteRoomLine({ ...base, room: roomFixture(), end_at: -1 }), {
    name: 'TypeError',
    message: /end_at/,
  });
});

// ---------------- quoteProductLine ----------------

test('金额例：product 500×2 → 1000，单价/成本原样快照', () => {
  assert.deepEqual(
    quoteProductLine({ product: { price_cents: 500, cost_cents: 200 }, quantity: 2 }),
    {
      quantity: 2,
      unit_price_cents: 500,
      unit_cost_cents: 200,
      amount_cents: 1000,
    },
  );
});

test('商品数量 0 或单价 0 → 金额 0，字段仍原样返回', () => {
  assert.deepEqual(
    quoteProductLine({ product: { price_cents: 500, cost_cents: 200 }, quantity: 0 }),
    { quantity: 0, unit_price_cents: 500, unit_cost_cents: 200, amount_cents: 0 },
  );
  assert.deepEqual(
    quoteProductLine({ product: { price_cents: 0, cost_cents: 0 }, quantity: 5 }),
    { quantity: 5, unit_price_cents: 0, unit_cost_cents: 0, amount_cents: 0 },
  );
});

test('商品金额为整数乘法：12345 × 7 = 86415', () => {
  assert.equal(
    quoteProductLine({ product: { price_cents: 12345, cost_cents: 10000 }, quantity: 7 }).amount_cents,
    86415,
  );
});

test('商品行不修改冻结入参；多余字段被忽略', () => {
  const product = Object.freeze({ price_cents: 500, cost_cents: 200, id: 'p1', name: '可乐' });
  const result = quoteProductLine({ product, quantity: 2 });
  assert.deepEqual(result, { quantity: 2, unit_price_cents: 500, unit_cost_cents: 200, amount_cents: 1000 });
  assert.deepEqual(Object.keys(product), ['price_cents', 'cost_cents', 'id', 'name']);
});

test('商品行非法入参：TypeError 且消息含字段名', () => {
  assert.throws(() => quoteProductLine({ quantity: 1 }), { name: 'TypeError', message: /product/ });
  assert.throws(() => quoteProductLine({ product: null, quantity: 1 }), {
    name: 'TypeError',
    message: /product/,
  });
  assert.throws(() => quoteProductLine({ product: {}, quantity: 1 }), {
    name: 'TypeError',
    message: /price_cents/,
  });
  assert.throws(() => quoteProductLine({ product: { price_cents: 500 }, quantity: 1 }), {
    name: 'TypeError',
    message: /cost_cents/,
  });
  for (const [field, values] of Object.entries({
    price_cents: [-1, 1.5, '500', NaN, Infinity],
    cost_cents: [-1, 1.5, '200', NaN, Infinity],
  })) {
    for (const value of values) {
      assert.throws(
        () => quoteProductLine({ product: { price_cents: 500, cost_cents: 200, [field]: value }, quantity: 1 }),
        { name: 'TypeError', message: new RegExp(field) },
        `${field}=${String(value)}`,
      );
    }
  }
  for (const quantity of [undefined, -1, 1.5, '2', null, NaN]) {
    assert.throws(
      () => quoteProductLine({ product: { price_cents: 500, cost_cents: 200 }, quantity }),
      { name: 'TypeError', message: /quantity/ },
      `quantity=${String(quantity)}`,
    );
  }
});

// ---------------- memberDiscount ----------------

test('金额例：subtotal=41000、permille=950 → 折扣 2050', () => {
  assert.equal(memberDiscount(41000, 950), 2050);
});

test('会员折扣边界：1000 不打折、0 全折、>1000 clamp 到 0', () => {
  assert.equal(memberDiscount(41000, 1000), 0);
  assert.equal(memberDiscount(41000, 0), 41000);
  assert.equal(memberDiscount(41000, 1200), 0);
  assert.equal(memberDiscount(0, 500), 0);
});

test('会员折扣四舍五入与 clamp：1/10001/3 分小计', () => {
  assert.equal(memberDiscount(1, 950), 0); // 1 - round(0.95) = 0
  assert.equal(memberDiscount(10001, 950), 500); // 10001 - round(9500.95) = 500
  assert.equal(memberDiscount(3, 500), 1); // 3 - round(1.5) = 1
  assert.equal(memberDiscount(41000, 1), 40959); // 41000 - 41
});

test('会员折扣输出为非负整数且 ≤ subtotal', () => {
  for (const [subtotal, permille] of [
    [41000, 950],
    [1, 1000],
    [999, 333],
  ]) {
    const discount = memberDiscount(subtotal, permille);
    assert.equal(Number.isInteger(discount), true);
    assert.ok(discount >= 0 && discount <= subtotal);
  }
});

test('会员折扣非法入参：TypeError 且消息含字段名', () => {
  for (const subtotal of [-1, 1.5, '41000', NaN, null, Infinity]) {
    assert.throws(() => memberDiscount(subtotal, 950), {
      name: 'TypeError',
      message: /subtotal_cents/,
    });
  }
  for (const permille of [undefined, -1, 1.5, '950', null, NaN]) {
    assert.throws(() => memberDiscount(41000, permille), {
      name: 'TypeError',
      message: /discount_permille/,
    });
  }
});
