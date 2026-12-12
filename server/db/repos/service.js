/**
 * 服务（主机+计费策略）数据访问：CRUD + 引用计数。
 */
import { conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { nowMs } from '../index.js';
import { guard, insertRow, plainRow, plainRows, updateById } from './_helpers.js';

const UPDATE_COLUMNS = [
  'name',
  'console_type',
  'play_mode',
  'hourly_price_cents',
  'extra_controller_price_cents',
  'included_controllers',
  'billing_policy',
  'min_bill_minutes',
  'status',
  'sort_no',
  'note',
];

/** 服务列表，可按 status 过滤。 */
export function listServices(db, { status } = {}) {
  if (status !== undefined && status !== null && status !== '') {
    return plainRows(
      db.prepare('SELECT * FROM service WHERE status = ? ORDER BY sort_no, name').all(status),
    );
  }
  return plainRows(db.prepare('SELECT * FROM service ORDER BY sort_no, name').all());
}

/** 按 id 取服务；不存在返回 undefined。 */
export function getService(db, id) {
  return plainRow(db.prepare('SELECT * FROM service WHERE id = ?').get(id));
}

/** 新建服务。 */
export function createService(db, input = {}) {
  return guard(() => {
    const now = nowMs();
    return insertRow(db, 'service', {
      id: input.id ?? newId(),
      name: input.name,
      console_type: input.console_type,
      play_mode: input.play_mode,
      hourly_price_cents: input.hourly_price_cents,
      extra_controller_price_cents: input.extra_controller_price_cents ?? 0,
      included_controllers: input.included_controllers ?? 1,
      billing_policy: input.billing_policy ?? 'ROUND_HALF_THEN_HOUR',
      min_bill_minutes: input.min_bill_minutes ?? 60,
      status: input.status ?? 'ACTIVE',
      sort_no: input.sort_no ?? 0,
      note: input.note ?? '',
      created_at: now,
      updated_at: now,
    });
  });
}

/** 更新服务。 */
export function updateService(db, id, patch = {}) {
  return guard(() => {
    const current = getService(db, id);
    if (!current) throw notFound('服务不存在');
    updateById(db, 'service', id, patch, UPDATE_COLUMNS);
    return getService(db, id);
  });
}

/** 删除服务：被订单行引用时抛 E_CONFLICT。 */
export function deleteService(db, id) {
  return guard(() => {
    const current = getService(db, id);
    if (!current) throw notFound('服务不存在');
    if (countServiceRefs(db, id) > 0) throw conflict('服务已被订单明细引用，不能删除，请改为停用');
    db.prepare('DELETE FROM service WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}

/** 服务被订单行引用次数。 */
export function countServiceRefs(db, id) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE service_id = ?').get(id);
  return Number(row.n);
}
