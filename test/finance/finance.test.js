/**
 * gamevault.finance@1 —— 利润表 / 成本明细 / 日结的验收测试。
 *
 * 覆盖 spec 验收表逐行场景与冻结口径：收入、构成、COGS、折旧、摊销、费用、
 * 毛利/经营利润、days 汇总一致性、入参校验、只读性。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { costDetail, dailyReport, profitReport } from '../../server/services/finance.js';
import { dashboard, salesBreakdown } from '../../server/services/reports.js';
import {
  addConsole,
  addExpense,
  addGame,
  addGameStock,
  addMember,
  addOpenOrder,
  addProduct,
  addService,
  addSettledOrder,
  addRoom,
  createFixture,
  productLine,
  recharge,
  seedStore,
  serviceLine,
  sumField,
  tableCounts,
} from './fixtures.js';

/** 基础库：店铺 + 一个房间。 */
function setup(t) {
  const db = createFixture(t);
  seedStore(db);
  const room = addRoom(db, { name: '四人包', room_type: 'PRIVATE_4', capacity: 4 });
  return { db, room };
}

/** 断言对象键与顺序完全等于给定契约字段。 */
function assertKeys(value, keys, label) {
  assert.deepEqual(Object.keys(value), keys, `${label} 字段名/顺序不符`);
}

test('验收：主机 400000 分 / 36 月 / 残值 0，整月 → 月折旧 11111 分', (t) => {
  const { db, room } = setup(t);
  const console = addConsole(db, room.id, {
    code: 'PS5-001',
    purchase_price_cents: 400000,
    purchase_date: '2026-01-10',
    depreciation_months: 36,
    residual_cents: 0,
  });

  const detail = costDetail(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(detail.consoles.length, 1);
  assert.equal(detail.consoles[0].id, console.id);
  assert.equal(detail.consoles[0].monthly_depreciation_cents, 11111);
  assert.equal(detail.consoles[0].amount_cents, 11111);

  const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(report.console_depreciation_cents, 11111);
  assert.equal(sumField(report.days, 'console_depreciation_cents'), 11111);
});

test('验收：主机 600000 分 / 36 月 → 月折旧 16666 分（向下取整）', (t) => {
  const { db, room } = setup(t);
  addConsole(db, room.id, {
    code: 'PS5-002',
    purchase_price_cents: 600000,
    purchase_date: '2026-01-01',
    depreciation_months: 36,
    residual_cents: 0,
  });

  const detail = costDetail(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(detail.consoles[0].monthly_depreciation_cents, 16666);
  assert.equal(detail.consoles[0].amount_cents, 16666);
  assert.equal(profitReport(db, { from: '2026-01-01', to: '2026-01-31' }).console_depreciation_cents, 16666);
});

test('验收：2026-02-15..2026-02-28（14/28 天）→ 11111 × 14/28 = 5556 分（按日四舍五入）', (t) => {
  const { db, room } = setup(t);
  addConsole(db, room.id, {
    code: 'PS5-003',
    purchase_price_cents: 400000,
    purchase_date: '2026-01-10',
    depreciation_months: 36,
    residual_cents: 0,
  });

  const detail = costDetail(db, { from: '2026-02-15', to: '2026-02-28' });
  assert.equal(detail.consoles.length, 1);
  assert.equal(detail.consoles[0].amount_cents, 5556);

  const report = profitReport(db, { from: '2026-02-15', to: '2026-02-28' });
  assert.equal(report.days.length, 14);
  assert.equal(report.console_depreciation_cents, 5556);
  assert.equal(sumField(report.days, 'console_depreciation_cents'), 5556);
});

test('验收：收入 20000 / 商品成本 3000 / 游戏摊销 2000 / 折旧 2000 / 费用 5000 → 毛利 15000、经营利润 8000', (t) => {
  const { db, room } = setup(t);
  const service = addService(db, { name: 'PS5 标准', hourly_price_cents: 6000 });
  const product = addProduct(db, { name: '可乐', price_cents: 2500, cost_cents: 1500, stock_qty: 10 });
  const game = addGame(db, { title: '战神', platform: 'PS5' });
  addGameStock(db, game.id, {
    edition: 'PHYSICAL',
    total_qty: 1,
    cost_cents: 24000,
    amortize_months: 12,
    acquired_at: '2026-01-01',
  });
  addConsole(db, room.id, {
    code: 'PS5-004',
    purchase_price_cents: 24000,
    purchase_date: '2026-01-01',
    depreciation_months: 12,
    residual_cents: 0,
  });
  addExpense(db, { date: '2026-01-20', category: 'RENT', amountCents: 5000, note: '一月房租' });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-15',
    paymentMethod: 'CASH',
    totalCents: 20000,
    lines: [
      serviceLine({ serviceId: service.id, amountCents: 15000, billedMinutes: 120, hourlyPriceCents: 6000 }),
      productLine({ productId: product.id, quantity: 2, unitPriceCents: 2500, unitCostCents: 1500 }),
    ],
  });

  const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(report.revenue_cents, 20000);
  assert.deepEqual(report.revenue_by_kind, { service: 15000, room: 0, product: 5000 });
  assert.equal(report.cogs_cents, 3000);
  assert.equal(report.game_amortization_cents, 2000);
  assert.equal(report.gross_profit_cents, 15000);
  assert.equal(report.console_depreciation_cents, 2000);
  assert.equal(report.expense_cents, 5000);
  assert.equal(report.operating_profit_cents, 8000);
  assert.equal(report.gross_margin, 0.75);
  assert.equal(report.operating_margin, 0.4);

  // 汇总值 = 各日之和（单一口径）。
  assert.equal(sumField(report.days, 'revenue_cents'), report.revenue_cents);
  assert.equal(sumField(report.days, 'cogs_cents'), report.cogs_cents);
  assert.equal(sumField(report.days, 'game_amortization_cents'), report.game_amortization_cents);
  assert.equal(sumField(report.days, 'console_depreciation_cents'), report.console_depreciation_cents);
  assert.equal(sumField(report.days, 'expense_cents'), report.expense_cents);
  assert.equal(sumField(report.days, 'operating_profit_cents'), report.operating_profit_cents);
});

test('验收：无收入期间 → 所有金额 0、比率为 0、无 NaN', (t) => {
  const db = createFixture(t);
  const report = profitReport(db, { from: '2026-05-01', to: '2026-05-31' });

  assertKeys(report, [
    'from',
    'to',
    'revenue_cents',
    'revenue_by_kind',
    'cogs_cents',
    'game_amortization_cents',
    'gross_profit_cents',
    'console_depreciation_cents',
    'expense_cents',
    'operating_profit_cents',
    'gross_margin',
    'operating_margin',
    'days',
  ], 'profitReport');
  assert.equal(report.revenue_cents, 0);
  assert.deepEqual(report.revenue_by_kind, { service: 0, room: 0, product: 0 });
  for (const field of [
    'cogs_cents',
    'game_amortization_cents',
    'gross_profit_cents',
    'console_depreciation_cents',
    'expense_cents',
    'operating_profit_cents',
  ]) {
    assert.equal(report[field], 0, `${field} 应为 0`);
  }
  assert.equal(report.gross_margin, 0);
  assert.equal(report.operating_margin, 0);
  assert.equal(report.days.length, 31);
  for (const day of report.days) {
    assertKeys(day, [
      'date',
      'revenue_cents',
      'cogs_cents',
      'game_amortization_cents',
      'console_depreciation_cents',
      'expense_cents',
      'operating_profit_cents',
    ], 'days[]');
    for (const field of Object.keys(day)) {
      if (field === 'date') continue;
      assert.equal(day[field], 0, `${day.date}.${field} 应为 0`);
    }
  }

  const json = JSON.stringify(report);
  assert.ok(!json.includes('NaN'), '输出不得包含 NaN');
  assert.ok(!json.includes('Infinity'), '输出不得包含 Infinity');
});

test('无收入但有成本 → 比率为 0 而不是 NaN，经营利润为负', (t) => {
  const { db, room } = setup(t);
  const game = addGame(db, { title: '无收入游戏' });
  addGameStock(db, game.id, {
    edition: 'DIGITAL',
    total_qty: 1,
    cost_cents: 24000,
    amortize_months: 12,
    acquired_at: '2026-01-01',
  });
  addConsole(db, room.id, {
    code: 'PS5-005',
    purchase_price_cents: 24000,
    purchase_date: '2026-01-01',
    depreciation_months: 12,
  });
  addExpense(db, { date: '2026-01-10', amountCents: 5000, category: 'RENT' });

  const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(report.revenue_cents, 0);
  assert.equal(report.gross_profit_cents, -2000);
  assert.equal(report.operating_profit_cents, -9000);
  assert.equal(report.gross_margin, 0);
  assert.equal(report.operating_margin, 0);
  assert.ok(Number.isFinite(report.gross_margin));
  assert.ok(Number.isFinite(report.operating_margin));
});

test('验收：区间外费用/订单不计入', (t) => {
  const { db, room } = setup(t);
  const service = addService(db, { name: '区间服务' });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-05',
    totalCents: 10000,
    lines: [serviceLine({ serviceId: service.id, amountCents: 10000, billedMinutes: 60 })],
  });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-02-05',
    totalCents: 7000,
    lines: [serviceLine({ serviceId: service.id, amountCents: 7000, billedMinutes: 60 })],
  });
  addOpenOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-10',
    lines: [serviceLine({ serviceId: service.id, amountCents: 5000, billedMinutes: 60, status: 'OPEN' })],
  });
  addExpense(db, { date: '2026-01-31', amountCents: 1000, category: 'UTILITY' });
  addExpense(db, { date: '2026-02-01', amountCents: 9000, category: 'UTILITY' });

  const january = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(january.revenue_cents, 10000);
  assert.deepEqual(january.revenue_by_kind, { service: 10000, room: 0, product: 0 });
  assert.equal(january.expense_cents, 1000);
  assert.equal(sumField(january.days, 'revenue_cents'), 10000);
  assert.equal(sumField(january.days, 'expense_cents'), 1000);

  const february = profitReport(db, { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(february.revenue_cents, 7000);
  assert.equal(february.expense_cents, 9000);
});

test('验收：储值充值（member_txn RECHARGE）不影响收入', (t) => {
  const { db, room } = setup(t);
  const service = addService(db, { name: '储值服务' });
  const member = addMember(db, { name: '李四' });
  recharge(db, member.id, 100000);

  const before = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(before.revenue_cents, 0);
  assert.equal(before.revenue_by_kind.service, 0);
  const beforeDay = dailyReport(db, { date: '2026-01-15' });
  assert.equal(beforeDay.revenue_cents, 0);
  assert.equal(beforeDay.member_consumption_cents, 0);

  // 用储值消费 3000 → 只有结算金额计入收入。
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-15',
    memberId: member.id,
    paymentMethod: 'STORED_VALUE',
    totalCents: 3000,
    lines: [serviceLine({ serviceId: service.id, amountCents: 3000, billedMinutes: 30 })],
  });

  const after = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(after.revenue_cents, 3000);
  const afterDay = dailyReport(db, { date: '2026-01-15' });
  assert.equal(afterDay.revenue_cents, 3000);
  assert.equal(afterDay.revenue_by_payment.STORED_VALUE, 3000);
  assert.equal(afterDay.member_consumption_cents, 3000);
});

test('验收：两次结算同额 → 收入累加，不重复计折旧', (t) => {
  const { db, room } = setup(t);
  addConsole(db, room.id, {
    code: 'PS5-006',
    purchase_price_cents: 24000,
    purchase_date: '2026-01-01',
    depreciation_months: 12,
  });
  const service = addService(db, { name: '双单服务' });
  for (const day of ['2026-01-10', '2026-01-20']) {
    addSettledOrder(db, {
      roomId: room.id,
      businessDate: day,
      totalCents: 5000,
      lines: [serviceLine({ serviceId: service.id, amountCents: 5000, billedMinutes: 60 })],
    });
  }

  const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(report.revenue_cents, 10000);
  assert.equal(sumField(report.days, 'revenue_cents'), 10000);
  assert.equal(report.console_depreciation_cents, 2000, '一个月只计提一次折旧');
  assert.equal(costDetail(db, { from: '2026-01-01', to: '2026-01-31' }).consoles[0].amount_cents, 2000);
});

test('验收：折旧超过折旧月数 → 不再计提，且成本明细不再列出', (t) => {
  const { db, room } = setup(t);
  addConsole(db, room.id, {
    code: 'PS5-OLD',
    purchase_price_cents: 12000,
    purchase_date: '2020-01-15',
    depreciation_months: 12,
    residual_cents: 0,
  });
  const future = addConsole(db, room.id, {
    code: 'PS5-FUTURE',
    purchase_price_cents: 24000,
    purchase_date: '2026-02-01',
    depreciation_months: 12,
  });
  addConsole(db, room.id, {
    code: 'PS5-NODATE',
    purchase_price_cents: 500000,
    purchase_date: '',
    depreciation_months: 36,
  });

  // 折旧窗口 2020-01..2020-12：窗口内的月份正常计提。
  assert.equal(profitReport(db, { from: '2020-01-01', to: '2020-01-31' }).console_depreciation_cents, 1000);
  assert.equal(profitReport(db, { from: '2020-12-01', to: '2020-12-31' }).console_depreciation_cents, 1000);

  // 超过月数后不再计提；未来购入 / 无购入日期的也不在本区间。
  const after = profitReport(db, { from: '2021-01-01', to: '2021-01-31' });
  assert.equal(after.console_depreciation_cents, 0);
  assert.deepEqual(costDetail(db, { from: '2021-01-01', to: '2021-01-31' }).consoles, []);

  const february = profitReport(db, { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(february.console_depreciation_cents, 2000);
  const februaryDetail = costDetail(db, { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(februaryDetail.consoles.length, 1);
  assert.equal(februaryDetail.consoles[0].id, future.id);
});

test('收入构成是折前口径：构成合计 = 明细合计，收入 = 折后应收', (t) => {
  const { db, room } = setup(t);
  const service = addService(db, { name: '折扣服务' });
  const product = addProduct(db, { name: '折扣商品', price_cents: 2000, cost_cents: 0 });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-12',
    totalCents: 9500,
    discountCents: 500,
    lines: [
      serviceLine({ serviceId: service.id, amountCents: 8000, billedMinutes: 60 }),
      productLine({ productId: product.id, quantity: 1, unitPriceCents: 2000, unitCostCents: 0 }),
    ],
  });

  const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(report.revenue_cents, 9500);
  assert.deepEqual(report.revenue_by_kind, { service: 8000, room: 0, product: 2000 });
  assert.equal(report.cogs_cents, 0);
});

test('CANCELLED 明细不计入收入构成与商品成本', (t) => {
  const { db, room } = setup(t);
  const product = addProduct(db, { name: '取消商品', price_cents: 500, cost_cents: 200 });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-13',
    totalCents: 1000,
    lines: [
      productLine({ productId: product.id, quantity: 2, unitPriceCents: 500, unitCostCents: 200 }),
      productLine({
        productId: product.id,
        quantity: 1,
        unitPriceCents: 900,
        unitCostCents: 900,
        status: 'CANCELLED',
      }),
    ],
  });

  const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(report.revenue_cents, 1000);
  assert.equal(report.revenue_by_kind.product, 1000, '取消行金额不进入构成');
  assert.equal(report.cogs_cents, 400, '取消行成本不进入 COGS');
  const detail = costDetail(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(detail.product_cogs, [
    { product_id: product.id, name: '取消商品', quantity: 2, cost_cents: 400 },
  ]);
});

test('costDetail 明细形状与字段顺序（主机/游戏实体+数字/商品/费用）', (t) => {
  const { db, room } = setup(t);
  const console = addConsole(db, room.id, {
    code: 'PS5-100',
    model: 'PS5 Pro',
    purchase_price_cents: 360000,
    purchase_date: '2026-01-01',
    depreciation_months: 36,
    residual_cents: 36000,
  });
  const game = addGame(db, { title: '战神', platform: 'PS5' });
  addGameStock(db, game.id, {
    edition: 'PHYSICAL',
    total_qty: 2,
    cost_cents: 24000,
    amortize_months: 24,
    acquired_at: '2026-01-01',
  });
  addGameStock(db, game.id, {
    edition: 'DIGITAL',
    total_qty: 1,
    cost_cents: 12000,
    amortize_months: 24,
    acquired_at: '2026-01-01',
  });
  const product = addProduct(db, { name: '可乐', price_cents: 500, cost_cents: 200 });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-15',
    totalCents: 1500,
    lines: [
      productLine({ productId: product.id, quantity: 3, unitPriceCents: 500, unitCostCents: 200 }),
    ],
  });
  addExpense(db, { date: '2026-01-20', category: 'RENT', amountCents: 5000, note: '一月房租' });

  const detail = costDetail(db, { from: '2026-01-01', to: '2026-01-31' });
  assertKeys(detail, ['from', 'to', 'consoles', 'games', 'product_cogs', 'expenses'], 'costDetail');
  assert.equal(detail.consoles.length, 1);
  assertKeys(detail.consoles[0], [
    'id',
    'code',
    'model',
    'purchase_price_cents',
    'residual_cents',
    'depreciation_months',
    'monthly_depreciation_cents',
    'amount_cents',
  ], 'consoles[]');
  assert.deepEqual(detail.consoles[0], {
    id: console.id,
    code: 'PS5-100',
    model: 'PS5 Pro',
    purchase_price_cents: 360000,
    residual_cents: 36000,
    depreciation_months: 36,
    monthly_depreciation_cents: 9000,
    amount_cents: 9000,
  });

  assert.equal(detail.games.length, 2);
  const physical = detail.games.find((item) => item.edition === 'PHYSICAL');
  const digital = detail.games.find((item) => item.edition === 'DIGITAL');
  assertKeys(physical, [
    'game_id',
    'title',
    'edition',
    'cost_cents',
    'amortize_months',
    'monthly_amortization_cents',
    'amount_cents',
  ], 'games[]');
  assert.deepEqual(physical, {
    game_id: game.id,
    title: '战神',
    edition: 'PHYSICAL',
    cost_cents: 24000,
    amortize_months: 24,
    monthly_amortization_cents: 1000,
    amount_cents: 1000,
  });
  assert.equal(digital.monthly_amortization_cents, 500);
  assert.equal(digital.amount_cents, 500);

  assert.deepEqual(detail.product_cogs, [
    { product_id: product.id, name: '可乐', quantity: 3, cost_cents: 600 },
  ]);
  assert.equal(detail.expenses.length, 1);
  assertKeys(detail.expenses[0], ['id', 'expense_date', 'category', 'amount_cents', 'note'], 'expenses[]');
  assert.equal(detail.expenses[0].category, 'RENT');
  assert.equal(detail.expenses[0].amount_cents, 5000);
  assert.equal(detail.expenses[0].note, '一月房租');

  // 游戏摊销进入利润表，实体与数字行都覆盖。
  assert.equal(profitReport(db, { from: '2026-01-01', to: '2026-01-31' }).game_amortization_cents, 1500);
});

test('游戏摊销：acquired_at 为空不计，两个版本分别按月分摊', (t) => {
  const { db } = setup(t);
  const game = addGame(db, { title: '双版本游戏' });
  addGameStock(db, game.id, {
    edition: 'PHYSICAL',
    total_qty: 1,
    cost_cents: 12000,
    amortize_months: 12,
    acquired_at: '2026-01-15',
  });
  addGameStock(db, game.id, {
    edition: 'DIGITAL',
    total_qty: 1,
    cost_cents: 6000,
    amortize_months: 12,
    acquired_at: '',
  });

  const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(report.game_amortization_cents, 1000);
  assert.equal(sumField(report.days, 'game_amortization_cents'), 1000);
  const detail = costDetail(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(detail.games.length, 1);
  assert.equal(detail.games[0].edition, 'PHYSICAL');
  assert.equal(detail.games[0].monthly_amortization_cents, 1000);
});

test('days 汇总 = 各日之和（跨月区间、收入/成本/摊销/折旧/费用均有值）', (t) => {
  const { db, room } = setup(t);
  const service = addService(db, { name: '跨月服务' });
  const product = addProduct(db, { name: '跨月商品', price_cents: 500, cost_cents: 200 });
  const game = addGame(db, { title: '跨月游戏' });
  addGameStock(db, game.id, {
    edition: 'PHYSICAL',
    total_qty: 1,
    cost_cents: 24000,
    amortize_months: 12,
    acquired_at: '2026-01-20',
  });
  addConsole(db, room.id, {
    code: 'PS5-007',
    purchase_price_cents: 400000,
    purchase_date: '2026-01-15',
    depreciation_months: 36,
  });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-31',
    totalCents: 12000,
    lines: [
      serviceLine({ serviceId: service.id, amountCents: 10000, billedMinutes: 120 }),
      productLine({ productId: product.id, quantity: 4, unitPriceCents: 500, unitCostCents: 200 }),
    ],
  });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-02-03',
    totalCents: 5000,
    lines: [serviceLine({ serviceId: service.id, amountCents: 5000, billedMinutes: 60 })],
  });
  addExpense(db, { date: '2026-01-31', amountCents: 1000, category: 'UTILITY' });
  addExpense(db, { date: '2026-02-05', amountCents: 2000, category: 'UTILITY' });

  const report = profitReport(db, { from: '2026-01-15', to: '2026-02-10' });
  assert.equal(report.revenue_cents, 17000);
  assert.equal(report.cogs_cents, 800);
  assert.equal(report.expense_cents, 3000);
  // 1 月 overlap 17/31 → 1097；2 月 overlap 10/28 → 714。
  assert.equal(report.game_amortization_cents, 1811);
  assert.equal(report.days.length, 27);
  for (const field of [
    'revenue_cents',
    'cogs_cents',
    'game_amortization_cents',
    'console_depreciation_cents',
    'expense_cents',
    'operating_profit_cents',
  ]) {
    assert.equal(sumField(report.days, field), report[field], `days.${field} 之和应等于汇总`);
  }
  assert.equal(
    report.gross_profit_cents,
    report.revenue_cents - report.cogs_cents - report.game_amortization_cents,
  );
  assert.equal(
    report.operating_profit_cents,
    report.gross_profit_cents - report.console_depreciation_cents - report.expense_cents,
  );
});

test('costDetail 列出与区间有交集但金额为 0 的资产项，区间外不列出', (t) => {
  const { db, room } = setup(t);
  addConsole(db, room.id, {
    code: 'PS5-ZERO',
    purchase_price_cents: 0,
    purchase_date: '2026-01-01',
    depreciation_months: 12,
  });
  const game = addGame(db, { title: '零成本游戏' });
  addGameStock(db, game.id, {
    edition: 'DIGITAL',
    total_qty: 1,
    cost_cents: 0,
    amortize_months: 12,
    acquired_at: '2026-01-05',
  });

  const detail = costDetail(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(detail.consoles.length, 1);
  assert.equal(detail.consoles[0].monthly_depreciation_cents, 0);
  assert.equal(detail.consoles[0].amount_cents, 0);
  assert.equal(detail.games.length, 1);
  assert.equal(detail.games[0].monthly_amortization_cents, 0);
  assert.equal(detail.games[0].amount_cents, 0);

  const before = costDetail(db, { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(before.consoles, []);
  assert.deepEqual(before.games, []);
});

test('比率保留 4 位小数（Math.round(x × 10000) / 10000）', (t) => {
  const { db, room } = setup(t);
  const service = addService(db, { name: '比率服务' });
  const product = addProduct(db, { name: '比率商品', price_cents: 100, cost_cents: 100 });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-14',
    totalCents: 30000,
    lines: [
      serviceLine({ serviceId: service.id, amountCents: 29900, billedMinutes: 60 }),
      productLine({ productId: product.id, quantity: 1, unitPriceCents: 100, unitCostCents: 100 }),
    ],
  });

  const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(report.gross_profit_cents, 29900);
  assert.equal(report.gross_margin, 0.9967);
  assert.equal(report.operating_margin, 0.9967);
});

test('入参校验：from > to 与非法日期抛 E_VALIDATION', (t) => {
  const db = createFixture(t);
  const isValidation = (err) => err.code === 'E_VALIDATION';

  for (const fn of [profitReport, costDetail, salesBreakdown]) {
    assert.throws(() => fn(db, { from: '2026-02-01', to: '2026-01-31' }), isValidation);
    assert.throws(() => fn(db, { from: '2026-13-01', to: '2026-01-31' }), isValidation);
    assert.throws(() => fn(db, { from: '2026-02-30', to: '2026-03-01' }), isValidation);
    assert.throws(() => fn(db, {}), isValidation);
  }
  assert.throws(() => dailyReport(db, { date: '2026-02-30' }), isValidation);
  assert.throws(() => dailyReport(db, {}), isValidation);
});

test('所有 finance/reports 服务只读：调用前后各表行数不变', (t) => {
  const { db, room } = setup(t);
  const service = addService(db, { name: '只读服务' });
  const product = addProduct(db, { name: '只读商品' });
  const game = addGame(db, { title: '只读游戏' });
  addGameStock(db, game.id, {
    edition: 'PHYSICAL',
    total_qty: 1,
    cost_cents: 12000,
    amortize_months: 12,
    acquired_at: '2026-01-01',
  });
  addConsole(db, room.id, {
    code: 'PS5-008',
    purchase_price_cents: 24000,
    purchase_date: '2026-01-01',
    depreciation_months: 12,
  });
  addExpense(db, { date: '2026-01-05', amountCents: 1000, category: 'OTHER' });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-06',
    totalCents: 2500,
    lines: [
      serviceLine({ serviceId: service.id, amountCents: 2000, billedMinutes: 60 }),
      productLine({ productId: product.id, quantity: 1, unitPriceCents: 500, unitCostCents: 200 }),
    ],
  });
  addOpenOrder(db, {
    roomId: room.id,
    businessDate: '2026-01-06',
    lines: [serviceLine({ serviceId: service.id, amountCents: 1000, billedMinutes: 30, status: 'OPEN' })],
  });

  const before = tableCounts(db);
  profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
  costDetail(db, { from: '2026-01-01', to: '2026-01-31' });
  dailyReport(db, { date: '2026-01-06' });
  salesBreakdown(db, { from: '2026-01-01', to: '2026-01-31' });
  dashboard(db);
  assert.deepEqual(tableCounts(db), before, '只读服务不得写入任何表');
});
