/**
 * 店铺（单行，id='default'）：读取与更新。
 */
import { notFound } from '../../lib/errors.js';
import { guard, plainRow, updateById } from './_helpers.js';

const UPDATE_COLUMNS = [
  'name',
  'address',
  'city',
  'phone',
  'open_time',
  'close_time',
  'timezone',
  'room_fee_enabled',
];

/** 读取店铺；尚未初始化时返回 undefined。 */
export function getStore(db) {
  return plainRow(db.prepare("SELECT * FROM store WHERE id = 'default'").get());
}

/** 更新店铺（只允许白名单字段），返回更新后的行。 */
export function updateStore(db, patch = {}) {
  return guard(() => {
    const current = getStore(db);
    if (!current) throw notFound('店铺信息不存在');
    updateById(db, 'store', 'default', patch, UPDATE_COLUMNS);
    return getStore(db);
  });
}
