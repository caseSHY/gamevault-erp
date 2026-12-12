/**
 * gamevault.finance@1 —— 经营看板（dashboard）测试。
 *
 * 时间被固定为 2026-03-10 12:00（Asia/Shanghai），保证今日/本月指标可断言。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { adjustGameStock } from '../../server/db/repos/gameStock.js';
import { dashboard } from '../../server/services/reports.js';
import {
  addConsole,
  addExpense,
  addGame,
  addGameStock,
  addMember,
  addOpenOrder,
  addProduct,
  addRoom,
  addService,
  addSettledOrder,
  createFixture,
  productLine,
  seedStore,
  serviceLine,
} from './fixtures.js';

/** 2026-03-10 12:00 Asia/Shanghai = 2026-03-10T04:00:00Z。 */
const FIXED_NOW = Date.UTC(2026, 2, 10, 4, 0, 0);

function withFixedNow(fn) {
  const original = Date.now;
  Date.now = () => FIXED_NOW;
  try {
    return fn();
  } finally {
    Date.now = original;
  }
}

function assertKeys(value, keys, label) {
  assert.deepEqual(Object.keys(value), keys, `${label} 字段名/顺序不符`);
}

function seedDashboard(t) {
  const db = createFixture(t);
  seedStore(db, { name: 'GameVault 测试店', room_fee_enabled: 1 });
  const room = addRoom(db, { name: '大厅', room_type: 'HALL', capacity: 2 });
  const service = addService(db, { name: 'PS5 标准', hourly_price_cents: 6000 });

  // 低库存：A=5（含）、B=0（含）、C=6（不含）、D 停用（不含）。
  const cola = addProduct(db, { name: 'A 可乐', price_cents: 500, cost_cents: 200, stock_qty: 5 });
  addProduct(db, { name: 'B 阿萨姆', price_cents: 600, cost_cents: 300, stock_qty: 0 });
  addProduct(db, { name: 'C 薯片', price_cents: 1000, cost_cents: 600, stock_qty: 6 });
  addProduct(db, { name: 'D 停售', price_cents: 500, cost_cents: 200, stock_qty: 3, status: 'RETIRED' });

  // 低库存游戏：A available=1（含）、B available=0（含）、C available=5（不含）。
  const gameLow = addGame(db, { title: 'A 紧缺游戏', platform: 'PS5' });
  addGameStock(db, gameLow.id, { edition: 'PHYSICAL', total_qty: 2 });
  const gameZero = addGame(db, { title: 'B 零库存游戏', platform: 'PS5' });
  addGameStock(db, gameZero.id, { edition: 'PHYSICAL', total_qty: 0 });
  const gameHigh = addGame(db, { title: 'C 充足游戏', platform: 'PS5' });
  addGameStock(db, gameHigh.id, {
    edition: 'PHYSICAL',
    total_qty: 5,
    cost_cents: 24000,
    amortize_months: 12,
    acquired_at: '2026-01-01',
  });
  adjustGameStock(db, {
    game_id: gameLow.id,
    edition: 'PHYSICAL',
    field: 'in_use',
    delta: 1,
    reason: 'SESSION_OPEN',
    actor: 'tester',
  });

  // 主机：total=5（含 RETIRED），available=2，in_use=1，maintenance=1。
  addConsole(db, room.id, {
    code: 'C1',
    status: 'AVAILABLE',
    purchase_price_cents: 24000,
    purchase_date: '2026-01-01',
    depreciation_months: 12,
  });
  addConsole(db, room.id, { code: 'C2', status: 'AVAILABLE' });
  addConsole(db, room.id, { code: 'C3', status: 'IN_USE' });
  addConsole(db, room.id, { code: 'C4', status: 'MAINTENANCE' });
  addConsole(db, room.id, { code: 'C5', status: 'RETIRED' });

  const member = addMember(db, { name: '会员一', balance_cents: 10000 });
  addMember(db, { name: '会员二', balance_cents: 5000 });

  // 进行中：2 张 OPEN 单、3 条 OPEN SERVICE 明细。
  addOpenOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-10',
    lines: [
      serviceLine({ serviceId: service.id, amountCents: 3000, billedMinutes: 60, status: 'OPEN' }),
      serviceLine({ serviceId: service.id, amountCents: 3000, billedMinutes: 60, status: 'OPEN' }),
      productLine({
        productId: cola.id,
        quantity: 1,
        unitPriceCents: 500,
        unitCostCents: 200,
        status: 'OPEN',
      }),
    ],
  });
  addOpenOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-09',
    lines: [serviceLine({ serviceId: service.id, amountCents: 3000, billedMinutes: 60, status: 'OPEN' })],
  });

  // 今日：2 张结算单，营业额 20000 + 5000；服务 120 + 30 分钟。
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-10',
    operator: '小王',
    totalCents: 20000,
    lines: [serviceLine({ serviceId: service.id, amountCents: 20000, billedMinutes: 120 })],
  });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-10',
    operator: '小李',
    memberId: member.id,
    paymentMethod: 'STORED_VALUE',
    totalCents: 5000,
    lines: [
      serviceLine({ serviceId: service.id, amountCents: 4500, billedMinutes: 30 }),
      productLine({ productId: cola.id, quantity: 1, unitPriceCents: 500, unitCostCents: 200 }),
    ],
  });
  // 本月其他日：+10000；下月 7000 不得计入本月。
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-03-05',
    operator: '小王',
    totalCents: 10000,
    lines: [serviceLine({ serviceId: service.id, amountCents: 10000, billedMinutes: 60 })],
  });
  addSettledOrder(db, {
    roomId: room.id,
    businessDate: '2026-04-01',
    operator: '小王',
    totalCents: 7000,
    lines: [serviceLine({ serviceId: service.id, amountCents: 7000, billedMinutes: 60 })],
  });

  addExpense(db, { date: '2026-03-15', category: 'RENT', amountCents: 5000 });
  addExpense(db, { date: '2026-04-02', category: 'RENT', amountCents: 9999 });

  return { db };
}

test('dashboard 形状与关键数字（今日/进行中/主机/低库存/会员/本月）', (t) => {
  const { db } = seedDashboard(t);

  const board = withFixedNow(() => dashboard(db));
  assertKeys(board, [
    'now',
    'business_date',
    'store',
    'today',
    'open',
    'consoles',
    'low_stock',
    'members',
    'month',
  ], 'dashboard');
  assert.equal(board.now, FIXED_NOW);
  assert.equal(board.business_date, '2026-03-10');

  assertKeys(board.store, ['name', 'room_fee_enabled'], 'store');
  assert.deepEqual(board.store, { name: 'GameVault 测试店', room_fee_enabled: true });

  assertKeys(board.today, ['revenue_cents', 'orders', 'service_hours'], 'today');
  assert.deepEqual(board.today, { revenue_cents: 25000, orders: 2, service_hours: 2.5 });

  assertKeys(board.open, ['orders', 'sessions'], 'open');
  assert.deepEqual(board.open, { orders: 2, sessions: 3 });

  assertKeys(board.consoles, ['total', 'available', 'in_use', 'maintenance'], 'consoles');
  assert.deepEqual(board.consoles, { total: 5, available: 2, in_use: 1, maintenance: 1 });

  assertKeys(board.low_stock, ['games', 'products'], 'low_stock');
  assert.deepEqual(board.low_stock, {
    games: [
      { title: 'A 紧缺游戏', edition: 'PHYSICAL', available_qty: 1 },
      { title: 'B 零库存游戏', edition: 'PHYSICAL', available_qty: 0 },
    ],
    products: [
      { name: 'A 可乐', stock_qty: 5 },
      { name: 'B 阿萨姆', stock_qty: 0 },
    ],
  });
  for (const item of board.low_stock.games) {
    assertKeys(item, ['title', 'edition', 'available_qty'], 'low_stock.games[]');
  }
  for (const item of board.low_stock.products) {
    assertKeys(item, ['name', 'stock_qty'], 'low_stock.products[]');
  }

  assertKeys(board.members, ['total', 'balance_cents'], 'members');
  assert.deepEqual(board.members, { total: 2, balance_cents: 15000 });

  // 本月：收入 10000 + 20000 + 5000；成本 200；摊销 2000；折旧 2000；费用 5000。
  assertKeys(board.month, ['from', 'to', 'revenue_cents', 'operating_profit_cents'], 'month');
  assert.deepEqual(board.month, {
    from: '2026-03-01',
    to: '2026-03-31',
    revenue_cents: 35000,
    operating_profit_cents: 25800,
  });

  const json = JSON.stringify(board);
  assert.ok(!json.includes('NaN'));
  assert.ok(!json.includes('Infinity'));
});

test('dashboard 空库可用：店铺缺失时有兜底、金额为 0、无 NaN', (t) => {
  const db = createFixture(t);
  const board = withFixedNow(() => dashboard(db));
  assert.equal(board.business_date, '2026-03-10');
  assert.deepEqual(board.store, { name: '', room_fee_enabled: false });
  assert.deepEqual(board.today, { revenue_cents: 0, orders: 0, service_hours: 0 });
  assert.deepEqual(board.open, { orders: 0, sessions: 0 });
  assert.deepEqual(board.consoles, { total: 0, available: 0, in_use: 0, maintenance: 0 });
  assert.deepEqual(board.low_stock, { games: [], products: [] });
  assert.deepEqual(board.members, { total: 0, balance_cents: 0 });
  assert.deepEqual(board.month, {
    from: '2026-03-01',
    to: '2026-03-31',
    revenue_cents: 0,
    operating_profit_cents: 0,
  });
  const json = JSON.stringify(board);
  assert.ok(!json.includes('NaN'));
  assert.ok(!json.includes('Infinity'));
});
