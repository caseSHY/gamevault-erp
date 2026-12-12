/**
 * 房间数据访问：CRUD + 引用计数。
 */
import { conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { nowMs } from '../index.js';
import { guard, insertRow, plainRow, plainRows, updateById } from './_helpers.js';

const UPDATE_COLUMNS = [
  'name',
  'room_type',
  'capacity',
  'hourly_price_cents',
  'status',
  'sort_no',
  'note',
];

/** 房间列表，可按 status 过滤。 */
export function listRooms(db, { status } = {}) {
  if (status !== undefined && status !== null && status !== '') {
    return plainRows(
      db.prepare('SELECT * FROM room WHERE status = ? ORDER BY sort_no, name').all(status),
    );
  }
  return plainRows(db.prepare('SELECT * FROM room ORDER BY sort_no, name').all());
}

/** 按 id 取房间；不存在返回 undefined。 */
export function getRoom(db, id) {
  return plainRow(db.prepare('SELECT * FROM room WHERE id = ?').get(id));
}

/** 新建房间。 */
export function createRoom(db, input = {}) {
  return guard(() => {
    const now = nowMs();
    return insertRow(db, 'room', {
      id: input.id ?? newId(),
      name: input.name,
      room_type: input.room_type,
      capacity: input.capacity ?? 1,
      hourly_price_cents: input.hourly_price_cents ?? 0,
      status: input.status ?? 'ACTIVE',
      sort_no: input.sort_no ?? 0,
      note: input.note ?? '',
      created_at: now,
      updated_at: now,
    });
  });
}

/** 更新房间。 */
export function updateRoom(db, id, patch = {}) {
  return guard(() => {
    const current = getRoom(db, id);
    if (!current) throw notFound('房间不存在');
    updateById(db, 'room', id, patch, UPDATE_COLUMNS);
    return getRoom(db, id);
  });
}

/** 删除房间：存在引用（主机/订单/订单行）时抛 E_CONFLICT。 */
export function deleteRoom(db, id) {
  return guard(() => {
    const current = getRoom(db, id);
    if (!current) throw notFound('房间不存在');
    if (countRoomRefs(db, id) > 0) throw conflict('房间已被主机或订单引用，不能删除，请改为停用');
    db.prepare('DELETE FROM room WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}

/** 房间被引用次数：主机 + 订单 + 订单行。 */
export function countRoomRefs(db, id) {
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM console WHERE room_id = ?) +
         (SELECT COUNT(*) FROM orders WHERE room_id = ?) +
         (SELECT COUNT(*) FROM order_lines WHERE room_id = ?) AS n`,
    )
    .get(id, id, id);
  return Number(row.n);
}
