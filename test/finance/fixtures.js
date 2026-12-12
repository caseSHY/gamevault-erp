/**
 * finance 节点测试夹具：临时 SQLite 库 + core repo 造主数据/订单/费用。
 *
 * 只允许测试写库；被测的 finance/reports 服务本身是只读的（另有只读性测试验证）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { applySchema, openDatabase } from '../../server/db/index.js';
import { createConsole } from '../../server/db/repos/console.js';
import { createExpense } from '../../server/db/repos/expense.js';
import { createGame } from '../../server/db/repos/game.js';
import { upsertGameStock } from '../../server/db/repos/gameStock.js';
import { addMemberTxn, createMember } from '../../server/db/repos/member.js';
import { createOrder, createOrderLine, updateOrder } from '../../server/db/repos/order.js';
import { createProduct } from '../../server/db/repos/product.js';
import { createRoom } from '../../server/db/repos/room.js';
import { createService } from '../../server/db/repos/service.js';
import { startOfBusinessDay } from '../../server/lib/time.js';

let seq = 0;

function next(prefix) {
  seq += 1;
  return `${prefix}${seq}`;
}

/**
 * 创建临时库并应用 schema；测试结束自动关闭并删除临时目录。
 * @param {import('node:test').TestContext} t
 * @returns {import('node:sqlite').DatabaseSync}
 */
export function createFixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gamevault-finance-'));
  const db = openDatabase({ file: path.join(dir, 'finance.db') });
  applySchema(db);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

/** 店铺单行（单行表，没有 create repo）。 */
export function seedStore(db, overrides = {}) {
  const now = Date.now();
  const data = {
    name: '电玩店测试店',
    address: '测试路 1 号',
    city: '上海',
    phone: '021-00000000',
    open_time: '10:00',
    close_time: '23:00',
    timezone: 'Asia/Shanghai',
    room_fee_enabled: 1,
    ...overrides,
  };
  db.prepare(
    `INSERT INTO store
       (id, name, address, city, phone, open_time, close_time, timezone,
        room_fee_enabled, created_at, updated_at)
     VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    data.name,
    data.address,
    data.city,
    data.phone,
    data.open_time,
    data.close_time,
    data.timezone,
    data.room_fee_enabled,
    now,
    now,
  );
  return data;
}

export function addRoom(db, overrides = {}) {
  return createRoom(db, {
    name: next('房间'),
    room_type: 'PRIVATE_4',
    capacity: 4,
    hourly_price_cents: 0,
    ...overrides,
  });
}

export function addService(db, overrides = {}) {
  return createService(db, {
    name: next('服务'),
    console_type: 'PS5',
    play_mode: 'BOTH',
    hourly_price_cents: 6000,
    ...overrides,
  });
}

export function addProduct(db, overrides = {}) {
  return createProduct(db, {
    name: next('商品'),
    category: 'DRINK',
    price_cents: 500,
    cost_cents: 200,
    stock_qty: 10,
    ...overrides,
  });
}

export function addGame(db, overrides = {}) {
  return createGame(db, {
    title: next('游戏'),
    platform: 'PS5',
    ...overrides,
  });
}

export function addGameStock(db, gameId, overrides = {}) {
  return upsertGameStock(db, {
    game_id: gameId,
    edition: 'PHYSICAL',
    total_qty: 1,
    cost_cents: 0,
    amortize_months: 24,
    acquired_at: '',
    ...overrides,
  });
}

export function addConsole(db, roomId, overrides = {}) {
  return createConsole(db, {
    code: next('PS5-'),
    room_id: roomId,
    model: 'PS5',
    purchase_price_cents: 0,
    purchase_date: '',
    depreciation_months: 36,
    residual_cents: 0,
    ...overrides,
  });
}

export function addMember(db, overrides = {}) {
  return createMember(db, {
    name: next('会员'),
    phone: `138${String(seq).padStart(8, '0')}`,
    discount_permille: 1000,
    balance_cents: 0,
    ...overrides,
  });
}

export function recharge(db, memberId, amountCents) {
  return addMemberTxn(db, {
    member_id: memberId,
    kind: 'RECHARGE',
    amount_cents: amountCents,
    actor: 'tester',
  });
}

export function addExpense(db, { date, amountCents, category = 'RENT', note = '' }) {
  return createExpense(db, {
    expense_date: date,
    category,
    amount_cents: amountCents,
    note,
  });
}

/** 营业日中午 12:00（门店时区）的 epoch ms，用于订单开台/结算时间。 */
function noonOf(businessDate) {
  return startOfBusinessDay(businessDate) + 12 * 60 * 60 * 1000;
}

/**
 * 造一张已结算订单（明细金额快照由调用方给）。
 * @returns {object} SETTLED 订单行
 */
export function addSettledOrder(
  db,
  {
    roomId,
    businessDate,
    operator = '店员A',
    paymentMethod = 'CASH',
    memberId = null,
    lines = [],
    subtotalCents,
    discountCents = 0,
    totalCents,
    paidCents,
    note = '',
  },
) {
  const openedAt = noonOf(businessDate);
  const order = createOrder(db, {
    room_id: roomId,
    business_date: businessDate,
    opened_at: openedAt,
    status: 'OPEN',
    member_id: memberId,
    adult_confirmed: 1,
    operator,
    note,
  });
  for (const line of lines) {
    createOrderLine(db, { order_id: order.id, status: 'CLOSED', ...line });
  }
  const activeLines = lines.filter((line) => line.status !== 'CANCELLED');
  const subtotal =
    subtotalCents ?? activeLines.reduce((sum, line) => sum + (line.amount_cents ?? 0), 0);
  const total = totalCents ?? subtotal - discountCents;
  return updateOrder(db, order.id, {
    status: 'SETTLED',
    closed_at: openedAt + 60 * 60 * 1000,
    settled_at: openedAt + 60 * 60 * 1000,
    subtotal_cents: subtotal,
    discount_cents: discountCents,
    total_cents: total,
    paid_cents: paidCents ?? total,
    payment_method: paymentMethod,
  });
}

/**
 * 造一张进行中订单；未指定状态的明细默认 OPEN。
 * @returns {object} OPEN 订单行
 */
export function addOpenOrder(
  db,
  { roomId, businessDate, operator = '店员B', lines = [], note = '' },
) {
  const order = createOrder(db, {
    room_id: roomId,
    business_date: businessDate,
    opened_at: noonOf(businessDate),
    status: 'OPEN',
    adult_confirmed: 1,
    operator,
    note,
  });
  for (const line of lines) {
    createOrderLine(db, { order_id: order.id, status: 'OPEN', ...line });
  }
  return order;
}

/**
 * 造一张已取消订单（金额不应进入任何报表）。
 * @returns {object} CANCELLED 订单行
 */
export function addCancelledOrder(
  db,
  { roomId, businessDate, operator = '店员C', totalCents = 0, lines = [], note = '' },
) {
  const order = createOrder(db, {
    room_id: roomId,
    business_date: businessDate,
    opened_at: noonOf(businessDate),
    status: 'CANCELLED',
    total_cents: totalCents,
    adult_confirmed: 1,
    operator,
    note,
  });
  for (const line of lines) {
    createOrderLine(db, { order_id: order.id, status: 'CANCELLED', ...line });
  }
  return order;
}

/** SERVICE 明细（价格/时长快照）。 */
export function serviceLine({
  serviceId,
  amountCents,
  billedMinutes = 60,
  gameId = null,
  edition = null,
  consoleId = null,
  controllerCount = 0,
  hourlyPriceCents = 0,
  status = 'CLOSED',
}) {
  return {
    kind: 'SERVICE',
    service_id: serviceId,
    game_id: gameId,
    edition,
    console_id: consoleId,
    billed_minutes: billedMinutes,
    controller_count: controllerCount,
    hourly_price_cents: hourlyPriceCents,
    amount_cents: amountCents,
    status,
  };
}

/** ROOM 明细。 */
export function roomLine({
  roomId,
  amountCents,
  billedMinutes = 60,
  hourlyPriceCents = 0,
  status = 'CLOSED',
}) {
  return {
    kind: 'ROOM',
    room_id: roomId,
    billed_minutes: billedMinutes,
    hourly_price_cents: hourlyPriceCents,
    amount_cents: amountCents,
    status,
  };
}

/** PRODUCT 明细。 */
export function productLine({
  productId,
  quantity = 1,
  unitPriceCents = 0,
  unitCostCents = 0,
  amountCents,
  status = 'CLOSED',
}) {
  return {
    kind: 'PRODUCT',
    product_id: productId,
    quantity,
    unit_price_cents: unitPriceCents,
    unit_cost_cents: unitCostCents,
    amount_cents: amountCents ?? unitPriceCents * quantity,
    status,
  };
}

/** 数组字段求和（用于“汇总 = 各日之和”断言）。 */
export function sumField(items, field) {
  return items.reduce((sum, item) => sum + item[field], 0);
}

/** 所有表当前行数快照（只读性测试用）。 */
export const ALL_TABLES = Object.freeze([
  'store',
  'room',
  'service',
  'product',
  'game',
  'game_stock',
  'stock_movement',
  'console',
  'game_account',
  'account_game',
  'console_account',
  'member',
  'member_txn',
  'orders',
  'order_lines',
  'expense',
  'shift',
  'audit_log',
]);

export function tableCounts(db) {
  const counts = {};
  for (const table of ALL_TABLES) {
    counts[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  }
  return counts;
}
