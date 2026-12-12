/**
 * 交班数据访问：同一时刻至多一个 OPEN 班次（部分唯一索引兜底）。
 */
import { invalidState, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { nowMs, withTransaction } from '../index.js';
import { guard, insertRow, normalizeLimit, plainRow, plainRows } from './_helpers.js';

/** 班次列表（按开班时间倒序），默认 20 条。 */
export function listShifts(db, { limit = 20 } = {}) {
  return plainRows(
    db
      .prepare('SELECT * FROM shift ORDER BY opened_at DESC, rowid DESC LIMIT ?')
      .all(normalizeLimit(limit, 20, 200)),
  );
}

/** 按 id 取班次；不存在返回 undefined。 */
export function getShift(db, id) {
  return plainRow(db.prepare('SELECT * FROM shift WHERE id = ?').get(id));
}

/** 当前未关闭班次；没有返回 undefined。 */
export function getOpenShift(db) {
  return plainRow(db.prepare("SELECT * FROM shift WHERE status = 'OPEN'").get());
}

/** 开班；已有 OPEN 班次时抛 E_CONFLICT（唯一索引）。 */
export function createShift(db, input = {}) {
  return guard(() => {
    const data = {
      id: input.id ?? newId(),
      operator: input.operator,
      opened_at: input.opened_at ?? nowMs(),
      closed_at: null,
      opening_cash_cents: input.opening_cash_cents ?? 0,
      expected_cash_cents: input.expected_cash_cents ?? 0,
      counted_cash_cents: null,
      difference_cents: null,
      status: 'OPEN',
      note: input.note ?? '',
      created_at: nowMs(),
    };
    insertRow(db, 'shift', data);
    return getShift(db, data.id);
  });
}

/**
 * 关班：记录应有现金、实点现金与差异（difference = counted - expected）。
 * 兼容 closeShift(db, input) 与 closeShift(db, id, input) 两种调用形式。
 * @returns {object} 关闭后的班次行
 */
export function closeShift(db, input = {}, extra) {
  let payload = input;
  if (typeof input === 'string') payload = { ...(extra ?? {}), id: input };

  return guard(() =>
    withTransaction(db, () => {
      const shift = getShift(db, payload.id);
      if (!shift) throw notFound('班次不存在');
      if (shift.status !== 'OPEN') throw invalidState('班次已关闭，不能重复关班');

      const expectedCash = payload.expected_cash_cents ?? shift.expected_cash_cents;
      const countedCash = payload.counted_cash_cents ?? null;
      const difference = countedCash === null ? null : countedCash - expectedCash;

      db.prepare(
        `UPDATE shift
            SET closed_at = ?, expected_cash_cents = ?, counted_cash_cents = ?,
                difference_cents = ?, status = 'CLOSED', note = ?
          WHERE id = ?`,
      ).run(
        payload.closed_at ?? nowMs(),
        expectedCash,
        countedCash,
        difference,
        payload.note ?? shift.note,
        payload.id,
      );
      return getShift(db, payload.id);
    }),
  );
}
