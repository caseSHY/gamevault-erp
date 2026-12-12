/**
 * 主机数据访问：CRUD、状态切换、引用计数、当前绑定账号查询。
 */
import { conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { oneOf } from '../../lib/validate.js';
import { nowMs } from '../index.js';
import { guard, insertRow, plainRow, plainRows, updateById } from './_helpers.js';

const STATUSES = ['AVAILABLE', 'IN_USE', 'MAINTENANCE', 'RETIRED'];

const UPDATE_COLUMNS = [
  'code',
  'model',
  'room_id',
  'status',
  'purchase_price_cents',
  'purchase_date',
  'depreciation_months',
  'residual_cents',
  'note',
];

/** 主机列表，可按房间与状态过滤。 */
export function listConsoles(db, { room_id, status } = {}) {
  const where = [];
  const params = [];
  if (room_id !== undefined && room_id !== null && room_id !== '') {
    where.push('room_id = ?');
    params.push(room_id);
  }
  if (status !== undefined && status !== null && status !== '') {
    where.push('status = ?');
    params.push(status);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return plainRows(db.prepare(`SELECT * FROM console ${whereSql} ORDER BY code`).all(...params));
}

/** 按 id 取主机；不存在返回 undefined。 */
export function getConsole(db, id) {
  return plainRow(db.prepare('SELECT * FROM console WHERE id = ?').get(id));
}

/** 新建主机（code 唯一）。 */
export function createConsole(db, input = {}) {
  return guard(() => {
    const now = nowMs();
    return insertRow(db, 'console', {
      id: input.id ?? newId(),
      code: input.code,
      model: input.model ?? 'PS5',
      room_id: input.room_id,
      status: input.status ?? 'AVAILABLE',
      purchase_price_cents: input.purchase_price_cents ?? 0,
      purchase_date: input.purchase_date ?? '',
      depreciation_months: input.depreciation_months ?? 36,
      residual_cents: input.residual_cents ?? 0,
      note: input.note ?? '',
      created_at: now,
      updated_at: now,
    });
  });
}

/** 更新主机。 */
export function updateConsole(db, id, patch = {}) {
  return guard(() => {
    const current = getConsole(db, id);
    if (!current) throw notFound('主机不存在');
    updateById(db, 'console', id, patch, UPDATE_COLUMNS);
    return getConsole(db, id);
  });
}

/** 删除主机：被订单行或账号绑定引用时抛 E_CONFLICT。 */
export function deleteConsole(db, id) {
  return guard(() => {
    const current = getConsole(db, id);
    if (!current) throw notFound('主机不存在');
    if (countConsoleRefs(db, id) > 0) {
      throw conflict('主机已被订单或账号绑定引用，不能删除，请改为停用');
    }
    db.prepare('DELETE FROM console WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}

/** 主机被引用次数：订单行 + 账号绑定（含历史）。 */
export function countConsoleRefs(db, id) {
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM order_lines WHERE console_id = ?) +
         (SELECT COUNT(*) FROM console_account WHERE console_id = ?) AS n`,
    )
    .get(id, id);
  return Number(row.n);
}

/** 切换主机状态（AVAILABLE/IN_USE/MAINTENANCE/RETIRED）。 */
export function setConsoleStatus(db, id, status) {
  const nextStatus = oneOf(status, STATUSES, { required: true, name: 'status' });
  return guard(() => {
    const current = getConsole(db, id);
    if (!current) throw notFound('主机不存在');
    db.prepare('UPDATE console SET status = ?, updated_at = ? WHERE id = ?').run(
      nextStatus,
      nowMs(),
      id,
    );
    return getConsole(db, id);
  });
}

/** 主机当前生效的账号绑定（含账号信息）；未绑定返回 undefined。 */
export function getConsoleAccount(db, consoleId) {
  return plainRow(
    db
      .prepare(
        `SELECT ca.*, ga.platform, ga.account_email, ga.display_name, ga.region,
                ga.status AS account_status
           FROM console_account ca
           JOIN game_account ga ON ga.id = ca.account_id
          WHERE ca.console_id = ? AND ca.active = 1`,
      )
      .get(consoleId),
  );
}
