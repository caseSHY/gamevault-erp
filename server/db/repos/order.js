/**
 * 订单与明细数据访问。
 * 只提供单条 SQL / 单事务的原子性；开台、关台、结算、取消等状态机在 orders 服务层。
 */
import { notFound } from '../../lib/errors.js';
import { newId, orderNo } from '../../lib/id.js';
import { businessDate } from '../../lib/time.js';
import { nowMs, withTransaction } from '../index.js';
import { getRoom } from './room.js';
import { getStore } from './store.js';
import {
  guard,
  insertRow,
  likePattern,
  normalizeLimit,
  plainRow,
  plainRows,
  updateById,
} from './_helpers.js';

const ORDER_UPDATE_COLUMNS = [
  'room_id',
  'member_id',
  'customer_name',
  'customer_phone',
  'adult_confirmed',
  'status',
  'opened_at',
  'closed_at',
  'business_date',
  'subtotal_cents',
  'discount_cents',
  'total_cents',
  'paid_cents',
  'payment_method',
  'operator',
  'note',
  'settled_at',
];

const LINE_UPDATE_COLUMNS = [
  'seq',
  'service_id',
  'room_id',
  'console_id',
  'game_id',
  'edition',
  'product_id',
  'start_at',
  'end_at',
  'duration_minutes',
  'billed_minutes',
  'hourly_price_cents',
  'controller_count',
  'controller_hourly_cents',
  'quantity',
  'unit_price_cents',
  'unit_cost_cents',
  'amount_cents',
  'status',
  'note',
];

/**
 * 订单列表（不含明细）：business_date 闭区间 + 可选状态/房间/会员/关键字。
 * @returns {{items: object[], total: number}}
 */
export function listOrders(
  db,
  { status, from, to, room_id, member_id, q, limit = 100, offset = 0 } = {},
) {
  const where = [];
  const params = [];
  if (status !== undefined && status !== null && status !== '') {
    where.push('status = ?');
    params.push(status);
  }
  if (from !== undefined && from !== null && from !== '') {
    where.push('business_date >= ?');
    params.push(from);
  }
  if (to !== undefined && to !== null && to !== '') {
    where.push('business_date <= ?');
    params.push(to);
  }
  if (room_id !== undefined && room_id !== null && room_id !== '') {
    where.push('room_id = ?');
    params.push(room_id);
  }
  if (member_id !== undefined && member_id !== null && member_id !== '') {
    where.push('member_id = ?');
    params.push(member_id);
  }
  if (q !== undefined && q !== null && q !== '') {
    where.push("(order_no LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR customer_phone LIKE ? ESCAPE '\\')");
    const pattern = likePattern(q);
    params.push(pattern, pattern, pattern);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM orders ${whereSql}`).get(...params);
  const pageSize = normalizeLimit(limit, 100, 500);
  const offsetValue = Number.isInteger(Number(offset)) && Number(offset) > 0 ? Number(offset) : 0;
  const items = plainRows(
    db
      .prepare(
        `SELECT * FROM orders ${whereSql} ORDER BY opened_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offsetValue),
  );
  return { items, total: Number(totalRow.n) };
}

/** 按 id 取订单；不存在返回 undefined。 */
export function getOrder(db, id) {
  return plainRow(db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
}

/** 订单全部明细（按 seq 排序）。 */
export function getOrderLines(db, orderId) {
  return plainRows(
    db.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY seq, created_at').all(orderId),
  );
}

/** 订单未关闭明细（status='OPEN'）。 */
export function getOpenLines(db, orderId) {
  return plainRows(
    db
      .prepare("SELECT * FROM order_lines WHERE order_id = ? AND status = 'OPEN' ORDER BY seq")
      .all(orderId),
  );
}

/**
 * 新建订单：order_no 缺省按营业日序号生成；business_date 缺省按门店时区计算。
 */
export function createOrder(db, input = {}) {
  return guard(() =>
    withTransaction(db, () => {
      const room = getRoom(db, input.room_id);
      if (!room) throw notFound('房间不存在');

      const openedAt = input.opened_at ?? nowMs();
      const store = getStore(db);
      const day =
        input.business_date ?? businessDate(openedAt, store?.timezone ?? 'Asia/Shanghai');
      const data = {
        id: input.id ?? newId(),
        order_no:
          input.order_no ?? orderNo(day, countOrdersForDate(db, day) + 1),
        room_id: input.room_id,
        member_id: input.member_id ?? null,
        customer_name: input.customer_name ?? '',
        customer_phone: input.customer_phone ?? '',
        adult_confirmed: input.adult_confirmed ?? 0,
        status: input.status ?? 'OPEN',
        opened_at: openedAt,
        closed_at: input.closed_at ?? null,
        business_date: day,
        subtotal_cents: input.subtotal_cents ?? 0,
        discount_cents: input.discount_cents ?? 0,
        total_cents: input.total_cents ?? 0,
        paid_cents: input.paid_cents ?? 0,
        payment_method: input.payment_method ?? null,
        operator: input.operator ?? '',
        note: input.note ?? '',
        created_at: input.created_at ?? nowMs(),
        settled_at: input.settled_at ?? null,
      };
      insertRow(db, 'orders', data);
      return getOrder(db, data.id);
    }),
  );
}

/** 更新订单（不含 order_no；状态机由 orders 服务层保证）。 */
export function updateOrder(db, id, patch = {}) {
  return guard(() => {
    const current = getOrder(db, id);
    if (!current) throw notFound('订单不存在');
    updateById(db, 'orders', id, patch, ORDER_UPDATE_COLUMNS, { touchUpdatedAt: false });
    return getOrder(db, id);
  });
}

/** 新增订单明细；seq 缺省取当前最大值 +1。 */
export function createOrderLine(db, input = {}) {
  return guard(() =>
    withTransaction(db, () => {
      const order = getOrder(db, input.order_id);
      if (!order) throw notFound('订单不存在');

      let seq = input.seq;
      if (seq === undefined || seq === null) {
        const row = db
          .prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM order_lines WHERE order_id = ?')
          .get(input.order_id);
        seq = Number(row.n) + 1;
      }
      const now = nowMs();
      const data = {
        id: input.id ?? newId(),
        order_id: input.order_id,
        seq,
        kind: input.kind,
        service_id: input.service_id ?? null,
        room_id: input.room_id ?? null,
        console_id: input.console_id ?? null,
        game_id: input.game_id ?? null,
        edition: input.edition ?? null,
        product_id: input.product_id ?? null,
        start_at: input.start_at ?? null,
        end_at: input.end_at ?? null,
        duration_minutes: input.duration_minutes ?? 0,
        billed_minutes: input.billed_minutes ?? 0,
        hourly_price_cents: input.hourly_price_cents ?? 0,
        controller_count: input.controller_count ?? 0,
        controller_hourly_cents: input.controller_hourly_cents ?? 0,
        quantity: input.quantity ?? 1,
        unit_price_cents: input.unit_price_cents ?? 0,
        unit_cost_cents: input.unit_cost_cents ?? 0,
        amount_cents: input.amount_cents ?? 0,
        status: input.status ?? 'OPEN',
        note: input.note ?? '',
        created_at: now,
        updated_at: now,
      };
      insertRow(db, 'order_lines', data);
      return plainRow(db.prepare('SELECT * FROM order_lines WHERE id = ?').get(data.id));
    }),
  );
}

/** 更新订单明细（价格快照/计费结果/状态）。 */
export function updateOrderLine(db, id, patch = {}) {
  return guard(() => {
    const current = plainRow(db.prepare('SELECT * FROM order_lines WHERE id = ?').get(id));
    if (!current) throw notFound('订单明细不存在');
    updateById(db, 'order_lines', id, patch, LINE_UPDATE_COLUMNS);
    return plainRow(db.prepare('SELECT * FROM order_lines WHERE id = ?').get(id));
  });
}

/** 删除订单明细（库存回滚由 orders 服务层在同一事务内完成）。 */
export function deleteOrderLine(db, id) {
  return guard(() => {
    const current = plainRow(db.prepare('SELECT * FROM order_lines WHERE id = ?').get(id));
    if (!current) throw notFound('订单明细不存在');
    db.prepare('DELETE FROM order_lines WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}

/** 订单明细金额合计（不含已取消明细）。 */
export function sumLineAmounts(db, orderId) {
  const row = db
    .prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS n FROM order_lines WHERE order_id = ? AND status <> 'CANCELLED'",
    )
    .get(orderId);
  return Number(row.n);
}

/** 某营业日的订单数（用于生成 order_no 序号）。 */
export function countOrdersForDate(db, businessDateValue) {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM orders WHERE business_date = ?')
    .get(businessDateValue);
  return Number(row.n);
}
