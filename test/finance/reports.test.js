/**
 * gamevault.finance@1 —— 日结（dailyReport）与销售构成（salesBreakdown）测试。
 *
 * 所有汇总基于 SETTLED 订单 + 未取消明细；Open/Cancelled 订单与取消行均不得计入。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { dailyReport } from '../../server/services/finance.js';
import { salesBreakdown } from '../../server/services/reports.js';
import {
  addCancelledOrder,
  addGame,
  addMember,
  addOpenOrder,
  addProduct,
  addRoom,
  addService,
  addSettledOrder,
  createFixture,
  productLine,
  roomLine,
  seedStore,
  serviceLine,
} from './fixtures.js';

function assertKeys(value, keys, label) {
  assert.deepEqual(Object.keys(value), keys, `${label} 字段名/顺序不符`);
}

/**
 * 一套覆盖日结/销售构成的经营数据：
 * - 2026-03-10：现金单 A（服务+房费+商品，含 1 条取消商品行）、储值单 B（会员）；
 * - 2026-03-11：微信单 C；
 * - 2026-03-12：现金单 F；
 * - 同日还有进行中单 D 与已取消单 E（均不得计入）。
 */
function seedBusiness(t) {
  const db = createFixture(t);
  seedStore(db);
  const room = addRoom(db, { name: '四人包', room_type: 'PRIVATE_4' });
  const service1 = addService(db, { name: 'PS5 标准', hourly_price_cents: 6000 });
  const service2 = addService(db, { name: 'PS5 Pro', hourly_price_cents: 8000 });
  const cola = addProduct(db, { name: '可乐', price_cents: 500, cost_cents: 200, stock_qty: 20 });
  const chips = addProduct(db, { name: '薯片', price_cents: 1000, cost_cents: 600, stock_qty: 20 });
  const game1 = addGame(db, { title: '战神', platform: 'PS5' });
  const game2 = addGame(db, { title: '塞尔达', platform: 'SWITCH' });
  const member = addMember(db, { name: '李四', balance_cents: 50000 });

  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-10',
    operator: '小王',
    paymentMethod: 'CASH',
    totalCents: 29000,
    paidCents: 30000,
    lines: [
      serviceLine({ serviceId: service1.id, gameId: game1.id, amountCents: 12000, billedMinutes: 120 }),
      roomLine({ roomId: room.id, amountCents: 16000, billedMinutes: 120 }),
      productLine({ productId: cola.id, quantity: 2, unitPriceCents: 500, unitCostCents: 200 }),
      productLine({
        productId: chips.id,
        quantity: 1,
        unitPriceCents: 1000,
        unitCostCents: 600,
        status: 'CANCELLED',
      }),
    ],
  });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-10',
    operator: '小李',
    paymentMethod: 'STORED_VALUE',
    memberId: member.id,
    totalCents: 12500,
    lines: [
      serviceLine({ serviceId: service2.id, gameId: game1.id, amountCents: 12000, billedMinutes: 90 }),
      productLine({ productId: cola.id, quantity: 1, unitPriceCents: 500, unitCostCents: 200 }),
    ],
  });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-11',
    operator: '小王',
    paymentMethod: 'WECHAT',
    totalCents: 6000,
    lines: [
      serviceLine({ serviceId: service1.id, gameId: game2.id, amountCents: 6000, billedMinutes: 60 }),
    ],
  });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-12',
    operator: '小王',
    paymentMethod: 'CASH',
    totalCents: 1000,
    lines: [
      productLine({ productId: chips.id, quantity: 1, unitPriceCents: 1000, unitCostCents: 600 }),
    ],
  });
  addOpenOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-10',
    operator: '小王',
    lines: [
      serviceLine({ serviceId: service1.id, gameId: game1.id, amountCents: 5000, billedMinutes: 60, status: 'OPEN' }),
    ],
  });
  addCancelledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-10',
    operator: '小王',
    totalCents: 9999,
    lines: [
      serviceLine({ serviceId: service1.id, gameId: game1.id, amountCents: 9999, billedMinutes: 60, status: 'CANCELLED' }),
    ],
  });

  return { db, room, service1, service2, cola, chips, game1, game2, member };
}

test('dailyReport 形状与关键数字（收入构成/支付方式/售出小时/商品销售/现金应缴/会员消费）', (t) => {
  const { db } = seedBusiness(t);

  const report = dailyReport(db, { date: '2026-03-10' });
  assertKeys(report, [
    'date',
    'orders',
    'revenue_cents',
    'revenue_by_kind',
    'revenue_by_payment',
    'service_hours',
    'product_sales',
    'cash_expected_cents',
    'member_consumption_cents',
  ], 'dailyReport');
  assert.equal(report.date, '2026-03-10');
  assert.equal(report.orders, 2, '只统计当日 SETTLED 订单');
  assert.equal(report.revenue_cents, 41500);

  assertKeys(report.revenue_by_kind, ['service', 'room', 'product'], 'revenue_by_kind');
  assert.deepEqual(report.revenue_by_kind, { service: 24000, room: 16000, product: 1500 });

  assert.deepEqual(Object.keys(report.revenue_by_payment), [
    'CASH',
    'WECHAT',
    'ALIPAY',
    'STORED_VALUE',
    'OTHER',
  ]);
  assert.deepEqual(report.revenue_by_payment, {
    CASH: 29000,
    WECHAT: 0,
    ALIPAY: 0,
    STORED_VALUE: 12500,
    OTHER: 0,
  });

  assert.equal(report.service_hours, 3.5, '(120 + 90) 分钟 = 3.5 小时');
  assert.deepEqual(report.product_sales, [
    { name: '可乐', quantity: 3, amount_cents: 1500, cost_cents: 600 },
  ]);
  assert.equal(report.cash_expected_cents, 30000, '现金应缴按 CASH 单 paid_cents 合计');
  assert.equal(report.member_consumption_cents, 12500);
});

test('dailyReport 按营业日隔离：其他日订单/支付方式不计入', (t) => {
  const { db } = seedBusiness(t);

  const report = dailyReport(db, { date: '2026-03-11' });
  assert.equal(report.orders, 1);
  assert.equal(report.revenue_cents, 6000);
  assert.deepEqual(report.revenue_by_kind, { service: 6000, room: 0, product: 0 });
  assert.deepEqual(report.revenue_by_payment, {
    CASH: 0,
    WECHAT: 6000,
    ALIPAY: 0,
    STORED_VALUE: 0,
    OTHER: 0,
  });
  assert.equal(report.service_hours, 1);
  assert.deepEqual(report.product_sales, []);
  assert.equal(report.cash_expected_cents, 0);
  assert.equal(report.member_consumption_cents, 0);

  const empty = dailyReport(db, { date: '2026-04-01' });
  assert.equal(empty.orders, 0);
  assert.equal(empty.revenue_cents, 0);
  assert.equal(empty.service_hours, 0);
  assert.deepEqual(empty.revenue_by_kind, { service: 0, room: 0, product: 0 });
  assert.deepEqual(empty.product_sales, []);
  assert.equal(empty.cash_expected_cents, 0);
  assert.equal(empty.member_consumption_cents, 0);
});

test('salesBreakdown 形状与关键数字（服务/房间/商品/游戏/支付/操作员）', (t) => {
  const { db, room, service1, service2, cola, chips, game1, game2 } = seedBusiness(t);

  const breakdown = salesBreakdown(db, { from: '2026-03-10', to: '2026-03-12' });
  assertKeys(breakdown, [
    'from',
    'to',
    'by_service',
    'by_room',
    'by_product',
    'by_game',
    'by_payment',
    'by_operator',
  ], 'salesBreakdown');
  assert.equal(breakdown.from, '2026-03-10');
  assert.equal(breakdown.to, '2026-03-12');

  assert.deepEqual(breakdown.by_service, [
    { service_id: service1.id, name: 'PS5 标准', lines: 2, billed_minutes: 180, amount_cents: 18000 },
    { service_id: service2.id, name: 'PS5 Pro', lines: 1, billed_minutes: 90, amount_cents: 12000 },
  ]);
  assert.deepEqual(breakdown.by_room, [
    { room_id: room.id, name: '四人包', lines: 1, billed_minutes: 120, amount_cents: 16000 },
  ]);
  assert.deepEqual(breakdown.by_product, [
    { product_id: cola.id, name: '可乐', quantity: 3, amount_cents: 1500, cost_cents: 600 },
    { product_id: chips.id, name: '薯片', quantity: 1, amount_cents: 1000, cost_cents: 600 },
  ]);
  assert.deepEqual(breakdown.by_game, [
    { game_id: game1.id, title: '战神', uses: 2, amount_cents: 24000 },
    { game_id: game2.id, title: '塞尔达', uses: 1, amount_cents: 6000 },
  ]);
  assert.deepEqual(breakdown.by_payment, [
    { payment_method: 'CASH', orders: 2, amount_cents: 30000 },
    { payment_method: 'WECHAT', orders: 1, amount_cents: 6000 },
    { payment_method: 'STORED_VALUE', orders: 1, amount_cents: 12500 },
  ]);
  assert.deepEqual(breakdown.by_operator, [
    { operator: '小王', orders: 3, amount_cents: 36000 },
    { operator: '小李', orders: 1, amount_cents: 12500 },
  ]);

  for (const item of breakdown.by_service) {
    assertKeys(item, ['service_id', 'name', 'lines', 'billed_minutes', 'amount_cents'], 'by_service[]');
  }
  for (const item of breakdown.by_room) {
    assertKeys(item, ['room_id', 'name', 'lines', 'billed_minutes', 'amount_cents'], 'by_room[]');
  }
  for (const item of breakdown.by_product) {
    assertKeys(item, ['product_id', 'name', 'quantity', 'amount_cents', 'cost_cents'], 'by_product[]');
  }
  for (const item of breakdown.by_game) {
    assertKeys(item, ['game_id', 'title', 'uses', 'amount_cents'], 'by_game[]');
  }
  for (const item of breakdown.by_payment) {
    assertKeys(item, ['payment_method', 'orders', 'amount_cents'], 'by_payment[]');
  }
  for (const item of breakdown.by_operator) {
    assertKeys(item, ['operator', 'orders', 'amount_cents'], 'by_operator[]');
  }
});

test('dailyReport service_hours 保留两位小数', (t) => {
  const db = createFixture(t);
  seedStore(db);
  const room = addRoom(db, { name: '小数房', room_type: 'HALL', capacity: 2 });
  const service = addService(db, { name: '小数服务', hourly_price_cents: 6000 });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-10',
    totalCents: 10000,
    lines: [serviceLine({ serviceId: service.id, amountCents: 10000, billedMinutes: 100 })],
  });

  const report = dailyReport(db, { date: '2026-03-10' });
  assert.equal(report.service_hours, 1.67, '100 分钟 = 1.666… → 1.67');
});

test('salesBreakdown 空区间返回空数组（全部字段存在）', (t) => {
  const { db } = seedBusiness(t);
  const breakdown = salesBreakdown(db, { from: '2027-01-01', to: '2027-01-31' });
  assert.deepEqual(breakdown.by_service, []);
  assert.deepEqual(breakdown.by_room, []);
  assert.deepEqual(breakdown.by_product, []);
  assert.deepEqual(breakdown.by_game, []);
  assert.deepEqual(breakdown.by_payment, []);
  assert.deepEqual(breakdown.by_operator, []);
  const json = JSON.stringify(breakdown);
  assert.ok(!json.includes('NaN'));
  assert.ok(!json.includes('Infinity'));
});
