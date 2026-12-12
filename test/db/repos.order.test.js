/**
 * 订单/明细、费用、交班、审计 repo。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countOrdersForDate,
  createOrder,
  createOrderLine,
  deleteOrderLine,
  getOpenLines,
  getOrder,
  getOrderLines,
  listOrders,
  sumLineAmounts,
  updateOrder,
  updateOrderLine,
} from '../../server/db/repos/order.js';
import {
  createExpense,
  deleteExpense,
  getExpense,
  listExpenses,
  updateExpense,
} from '../../server/db/repos/expense.js';
import {
  closeShift,
  createShift,
  getOpenShift,
  getShift,
  listShifts,
} from '../../server/db/repos/shift.js';
import { listAudit, writeAudit } from '../../server/db/repos/audit.js';
import { createRoom } from '../../server/db/repos/room.js';
import { createMember } from '../../server/db/repos/member.js';
import { businessDate } from '../../server/lib/time.js';
import { expectCode, makeTestDb } from './_util.js';

function orderFixtures(db) {
  return {
    room1: createRoom(db, { name: '大厅', room_type: 'HALL' }),
    room2: createRoom(db, { name: '包厢', room_type: 'PRIVATE_4', hourly_price_cents: 8000 }),
    member: createMember(db, { name: '张伟', phone: '13800000001' }),
  };
}

test('createOrder：默认营业日/订单号、序号递增、显式字段与更新', (t) => {
  const { db } = makeTestDb(t);
  const { room1 } = orderFixtures(db);

  const first = createOrder(db, { room_id: room1.id, adult_confirmed: true });
  assert.equal(first.status, 'OPEN');
  assert.equal(first.adult_confirmed, 1);
  assert.equal(first.paid_cents, 0);
  assert.equal(first.total_cents, 0);
  assert.equal(first.member_id, null);
  assert.match(first.order_no, /^GV-\d{8}-0001$/);
  assert.equal(first.business_date, businessDate(first.opened_at));
  assert.equal(first.order_no, `GV-${first.business_date.replaceAll('-', '')}-0001`);

  const second = createOrder(db, { room_id: room1.id });
  assert.match(second.order_no, /-0002$/);

  // 跨 UTC 午夜：上海时区归属次日
  const crossMidnight = createOrder(db, {
    room_id: room1.id,
    opened_at: Date.UTC(2026, 0, 1, 16, 30),
  });
  assert.equal(crossMidnight.business_date, '2026-01-02');
  assert.equal(crossMidnight.order_no, 'GV-20260102-0001');
  assert.equal(countOrdersForDate(db, '2026-01-02'), 1);
  assert.equal(countOrdersForDate(db, crossMidnight.business_date), 1);

  // 显式订单号
  const explicit = createOrder(db, {
    room_id: room1.id,
    business_date: '2026-01-02',
    order_no: 'GV-20260102-0099',
    customer_name: '李四',
  });
  assert.equal(explicit.order_no, 'GV-20260102-0099');
  expectCode(
    () => createOrder(db, { room_id: room1.id, order_no: 'GV-20260102-0099', business_date: '2026-01-02' }),
    'E_CONFLICT',
  );
  expectCode(() => createOrder(db, { room_id: 'missing' }), 'E_NOT_FOUND');

  const updated = updateOrder(db, first.id, {
    status: 'SETTLED',
    subtotal_cents: 10000,
    discount_cents: 500,
    total_cents: 9500,
    paid_cents: 10000,
    payment_method: 'CASH',
    closed_at: Date.now(),
    settled_at: Date.now(),
  });
  assert.equal(updated.status, 'SETTLED');
  assert.equal(updated.total_cents, 9500);
  assert.equal(updated.payment_method, 'CASH');
  expectCode(() => updateOrder(db, 'missing', { status: 'SETTLED' }), 'E_NOT_FOUND');
  expectCode(() => updateOrder(db, first.id, { status: 'BAD' }), 'E_CONFLICT');
  assert.equal(getOrder(db, first.id).status, 'SETTLED');
});

test('order_lines：seq 自动递增、更新、合计排除取消行、删除', (t) => {
  const { db } = makeTestDb(t);
  const { room1 } = orderFixtures(db);
  const order = createOrder(db, { room_id: room1.id });

  const serviceLine = createOrderLine(db, {
    order_id: order.id,
    kind: 'SERVICE',
    service_id: null,
    start_at: 0,
    end_at: 3600000,
    duration_minutes: 60,
    billed_minutes: 60,
    hourly_price_cents: 6000,
    amount_cents: 6000,
  });
  assert.equal(serviceLine.seq, 1);
  assert.equal(serviceLine.status, 'OPEN');
  assert.equal(serviceLine.quantity, 1);

  const productLine = createOrderLine(db, {
    order_id: order.id,
    kind: 'PRODUCT',
    quantity: 2,
    unit_price_cents: 500,
    unit_cost_cents: 200,
    amount_cents: 1000,
  });
  assert.equal(productLine.seq, 2);

  const cancelled = createOrderLine(db, {
    order_id: order.id,
    kind: 'ROOM',
    seq: 5,
    amount_cents: 500,
    status: 'CANCELLED',
  });
  assert.equal(cancelled.seq, 5);

  assert.deepEqual(getOrderLines(db, order.id).map((item) => item.seq), [1, 2, 5]);
  assert.deepEqual(getOpenLines(db, order.id).map((item) => item.seq), [1, 2]);
  assert.equal(sumLineAmounts(db, order.id), 7000);

  const updated = updateOrderLine(db, serviceLine.id, {
    amount_cents: 6500,
    status: 'CLOSED',
    end_at: 7200000,
  });
  assert.equal(updated.amount_cents, 6500);
  assert.equal(updated.status, 'CLOSED');
  assert.equal(getOpenLines(db, order.id).length, 1);
  assert.equal(sumLineAmounts(db, order.id), 7500);

  assert.deepEqual(deleteOrderLine(db, productLine.id), { id: productLine.id, deleted: true });
  assert.equal(getOrderLines(db, order.id).length, 2);
  assert.equal(sumLineAmounts(db, order.id), 6500);
  assert.equal(sumLineAmounts(db, 'missing'), 0);

  expectCode(() => deleteOrderLine(db, 'missing'), 'E_NOT_FOUND');
  expectCode(() => updateOrderLine(db, 'missing', { amount_cents: 1 }), 'E_NOT_FOUND');
  expectCode(
    () => createOrderLine(db, { order_id: 'missing', kind: 'SERVICE' }),
    'E_NOT_FOUND',
  );
  expectCode(
    () => createOrderLine(db, { order_id: order.id, kind: 'BAD' }),
    'E_CONFLICT',
  );
  expectCode(
    () => createOrderLine(db, { order_id: order.id, kind: 'PRODUCT', quantity: 0 }),
    'E_CONFLICT',
  );
});

test('listOrders：日期闭区间/状态/房间/会员/关键字/分页/total', (t) => {
  const { db } = makeTestDb(t);
  const { room1, room2, member } = orderFixtures(db);

  const o1 = createOrder(db, {
    room_id: room1.id,
    business_date: '2026-01-01',
    customer_name: '张三',
    customer_phone: '13900000001',
  });
  const o2 = createOrder(db, {
    room_id: room1.id,
    business_date: '2026-01-15',
    member_id: member.id,
    customer_name: '李四',
  });
  updateOrder(db, o2.id, { status: 'SETTLED' });
  const o3 = createOrder(db, { room_id: room2.id, business_date: '2026-02-01' });
  const o4 = createOrder(db, {
    room_id: room2.id,
    business_date: '2026-01-20',
    customer_name: '王五',
  });
  updateOrder(db, o4.id, { status: 'CANCELLED' });

  const january = listOrders(db, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(january.total, 3);
  assert.deepEqual(january.items.map((item) => item.id).sort(), [o1.id, o2.id, o4.id].sort());
  assert.equal('lines' in january.items[0], false);

  assert.equal(listOrders(db, { status: 'OPEN' }).total, 2);
  assert.equal(listOrders(db, { status: 'SETTLED' }).items[0].id, o2.id);
  assert.equal(listOrders(db, { room_id: room2.id }).total, 2);
  assert.equal(listOrders(db, { member_id: member.id }).total, 1);
  assert.equal(listOrders(db, { q: '张三' }).total, 1);
  assert.equal(listOrders(db, { q: '0001' }).total, 4); // 每个营业日各自从 0001 起编
  assert.equal(listOrders(db, { q: '13900000001' }).total, 1);
  assert.equal(listOrders(db, { q: '不存在' }).total, 0);

  // 分页：total 不受 limit/offset 影响
  const page = listOrders(db, { limit: 2, offset: 2 });
  assert.equal(page.total, 4);
  assert.equal(page.items.length, 2);
  // 非法 limit/offset 回退默认
  assert.equal(listOrders(db, { limit: -1, offset: -5 }).items.length, 4);
  assert.equal(listOrders(db, { limit: 9999 }).items.length, 4);
  // 日期闭区间包含边界
  assert.equal(listOrders(db, { from: '2026-01-15', to: '2026-01-15' }).items[0].id, o2.id);
});

test('expense：CRUD、日期/类别筛选与约束', (t) => {
  const { db } = makeTestDb(t);
  const rent = createExpense(db, {
    expense_date: '2026-01-01',
    category: 'RENT',
    amount_cents: 800000,
    note: '房租',
  });
  createExpense(db, { expense_date: '2026-01-15', category: 'UTILITY', amount_cents: 35000 });
  createExpense(db, { expense_date: '2026-02-01', category: 'SALARY', amount_cents: 1200000 });

  assert.equal(listExpenses(db).length, 3);
  assert.deepEqual(listExpenses(db, { from: '2026-01-01', to: '2026-01-31' }).map((item) => item.category).sort(), [
    'RENT',
    'UTILITY',
  ]);
  assert.deepEqual(listExpenses(db, { category: 'SALARY' }).map((item) => item.id).length, 1);

  const updated = updateExpense(db, rent.id, { amount_cents: 820000, note: '房租调整' });
  assert.equal(updated.amount_cents, 820000);
  assert.equal(getExpense(db, rent.id).note, '房租调整');

  expectCode(
    () => createExpense(db, { expense_date: '2026-01-01', category: 'RENT', amount_cents: 0 }),
    'E_CONFLICT',
  );
  expectCode(
    () => createExpense(db, { expense_date: '2026-01-01', category: 'BAD', amount_cents: 1 }),
    'E_CONFLICT',
  );
  expectCode(() => updateExpense(db, 'missing', { note: 'x' }), 'E_NOT_FOUND');
  expectCode(() => deleteExpense(db, 'missing'), 'E_NOT_FOUND');

  assert.deepEqual(deleteExpense(db, rent.id), { id: rent.id, deleted: true });
  assert.equal(getExpense(db, rent.id), undefined);
});

test('shift：开班唯一、关班差异计算、重复关班拒绝', (t) => {
  const { db } = makeTestDb(t);
  const shift = createShift(db, { operator: '小王', opening_cash_cents: 20000 });
  assert.equal(shift.status, 'OPEN');
  assert.equal(shift.opening_cash_cents, 20000);
  assert.equal(shift.expected_cash_cents, 0);
  assert.equal(shift.closed_at, null);
  assert.equal(getOpenShift(db).id, shift.id);
  assert.equal(listShifts(db).length, 1);

  expectCode(() => createShift(db, { operator: '小李' }), 'E_CONFLICT');

  const closed = closeShift(db, {
    id: shift.id,
    expected_cash_cents: 45000,
    counted_cash_cents: 50000,
    note: '盘点',
  });
  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.expected_cash_cents, 45000);
  assert.equal(closed.counted_cash_cents, 50000);
  assert.equal(closed.difference_cents, 5000);
  assert.equal(closed.note, '盘点');
  assert.equal(typeof closed.closed_at, 'number');
  assert.equal(getOpenShift(db), undefined);

  expectCode(() => closeShift(db, { id: shift.id, counted_cash_cents: 1 }), 'E_INVALID_STATE');
  expectCode(() => closeShift(db, { id: 'missing', counted_cash_cents: 1 }), 'E_NOT_FOUND');
  assert.equal(getShift(db, shift.id).status, 'CLOSED');

  // 兼容 closeShift(db, id, payload)，expected 缺省沿用当前值
  const second = createShift(db, { operator: '小李', expected_cash_cents: 10000 });
  const closedSecond = closeShift(db, second.id, { counted_cash_cents: 9000 });
  assert.equal(closedSecond.difference_cents, -1000);
  assert.equal(listShifts(db).length, 2);
  assert.equal(listShifts(db, { limit: 1 }).length, 1);
});

test('audit：只增日志、JSON 细节、过滤与非法输入', (t) => {
  const { db } = makeTestDb(t);
  const entry = writeAudit(db, {
    actor: '小王',
    action: 'ORDER_SETTLE',
    entity: 'orders',
    entity_id: 'o-1',
    detail: { total_cents: 38950, payment_method: 'CASH' },
    note: '结算完成',
  });
  assert.equal(entry.actor, '小王');
  assert.equal(entry.action, 'ORDER_SETTLE');
  assert.equal(entry.entity, 'orders');
  assert.equal(entry.entity_id, 'o-1');
  assert.equal(entry.detail_json, JSON.stringify({ total_cents: 38950, payment_method: 'CASH' }));
  assert.deepEqual(JSON.parse(entry.detail_json), { total_cents: 38950, payment_method: 'CASH' });
  assert.equal(typeof entry.at, 'number');

  writeAudit(db, { action: 'STOCK_ADJUST', entity: 'game_stock', entity_id: 'gs-1' });
  writeAudit(db, { action: 'ORDER_SETTLE', entity: 'orders', entity_id: 'o-2' });

  assert.equal(listAudit(db).length, 3);
  assert.deepEqual(listAudit(db, { entity: 'orders' }).map((item) => item.entity_id), ['o-2', 'o-1']);
  assert.deepEqual(listAudit(db, { action: 'STOCK_ADJUST' }).map((item) => item.entity_id), ['gs-1']);
  assert.equal(listAudit(db, { limit: 1 }).length, 1);
  assert.equal(listAudit(db, { limit: 9999 }).length, 3);

  expectCode(() => writeAudit(db, { action: '', entity: 'orders' }), 'E_VALIDATION');
  expectCode(() => writeAudit(db, { action: 'X', entity: '' }), 'E_VALIDATION');
  const circular = {};
  circular.self = circular;
  expectCode(
    () => writeAudit(db, { action: 'X', entity: 'orders', detail: circular }),
    'E_VALIDATION',
  );
});
