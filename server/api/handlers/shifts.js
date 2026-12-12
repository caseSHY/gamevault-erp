/**
 * 交班域：开班、当前班次、历史班次、关班。
 * 应有现金 = 开班备用金 + 班次内已结算现金单的实收合计；
 * 差异 = 清点现金 − 应有现金。
 * 审计动作：shift.open / shift.close。
 */
import { writeAudit } from '../../db/repos/audit.js';
import {
  closeShift,
  createShift,
  getOpenShift,
  getShift,
  listShifts,
} from '../../db/repos/shift.js';
import { conflict, invalidState, notFound } from '../../lib/errors.js';
import { int, str } from '../../lib/validate.js';
import { listOrders } from '../../services/orders.js';
import { optionalInt } from '../util.js';

const PAGE_SIZE = 500;

/** 班次内已结算现金单的实收合计（分）。分页遍历，避免上限截断。 */
function settledCashCents(db, { openedAt, now }) {
  let total = 0;
  let offset = 0;
  for (;;) {
    const page = listOrders(db, { status: 'SETTLED', limit: PAGE_SIZE, offset });
    for (const order of page.items) {
      if (order.payment_method !== 'CASH') continue;
      const settledAt = order.settled_at;
      if (settledAt === null || settledAt === undefined) continue;
      const at = Number(settledAt);
      if (at >= openedAt && at <= now) total += Number(order.paid_cents);
    }
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) break;
  }
  return total;
}

export function routes(db) {
  return [
    {
      method: 'GET',
      path: '/api/shifts/current',
      handler: () => getOpenShift(db) ?? null,
    },
    {
      method: 'GET',
      path: '/api/shifts',
      handler: ({ query }) =>
        listShifts(db, { limit: optionalInt(query.limit, 'limit', { min: 1 }) }),
    },
    {
      method: 'POST',
      path: '/api/shifts/open',
      handler: ({ body, actor }) => {
        if (getOpenShift(db)) throw conflict('已有未关闭的班次');
        const openingCash = int(body.opening_cash_cents, {
          default: 0,
          min: 0,
          name: 'opening_cash_cents',
        });
        const operator = str(body.operator, { max: 40, name: 'operator' }) ?? actor;
        const shift = createShift(db, {
          operator,
          opening_cash_cents: openingCash,
        });
        writeAudit(db, {
          actor,
          action: 'shift.open',
          entity: 'shift',
          entity_id: shift.id,
          detail: { operator, opening_cash_cents: openingCash },
        });
        return shift;
      },
    },
    {
      method: 'POST',
      path: '/api/shifts/:id/close',
      handler: ({ params, body, actor }) => {
        const shift = getShift(db, params.id);
        if (!shift) throw notFound('班次不存在');
        if (shift.status !== 'OPEN') throw invalidState('班次已关闭，不能重复关班');
        const counted = int(body.counted_cash_cents, {
          required: true,
          min: 0,
          name: 'counted_cash_cents',
        });
        const note = str(body.note, { max: 200, name: 'note' });

        const now = Date.now();
        const openedAt = Number(shift.opened_at);
        const expected =
          Number(shift.opening_cash_cents) + settledCashCents(db, { openedAt, now });
        const closed = closeShift(db, params.id, {
          counted_cash_cents: counted,
          expected_cash_cents: expected,
          closed_at: now,
          note,
        });
        writeAudit(db, {
          actor,
          action: 'shift.close',
          entity: 'shift',
          entity_id: closed.id,
          detail: {
            expected_cash_cents: expected,
            counted_cash_cents: counted,
            difference_cents: closed.difference_cents,
          },
        });
        return {
          shift: closed,
          expected_cash_cents: expected,
          difference_cents: closed.difference_cents,
        };
      },
    },
  ];
}
