/**
 * 审计日志：只增不改，detail 以 JSON 文本存储。
 */
import { validation } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { nowMs } from '../index.js';
import { guard, insertRow, normalizeLimit, plainRow, plainRows } from './_helpers.js';

/** 写一条审计日志；action/entity 必填。 */
export function writeAudit(
  db,
  { actor = '', action, entity, entity_id = '', detail, note = '' } = {},
) {
  if (typeof action !== 'string' || action === '') {
    throw validation('action 不合法', { field: 'action' });
  }
  if (typeof entity !== 'string' || entity === '') {
    throw validation('entity 不合法', { field: 'entity' });
  }
  let detailJson = '{}';
  if (detail !== undefined) {
    try {
      detailJson = JSON.stringify(detail);
    } catch {
      throw validation('detail 不合法', { field: 'detail' });
    }
  }
  return guard(() =>
    insertRow(db, 'audit_log', {
      id: newId(),
      at: nowMs(),
      actor,
      action,
      entity,
      entity_id,
      detail_json: detailJson,
      note,
    }),
  );
}

/** 审计列表（按时间倒序），支持 entity/action 过滤，默认 100 条。 */
export function listAudit(db, { limit = 100, entity, action } = {}) {
  const where = [];
  const params = [];
  if (entity !== undefined && entity !== null && entity !== '') {
    where.push('entity = ?');
    params.push(entity);
  }
  if (action !== undefined && action !== null && action !== '') {
    where.push('action = ?');
    params.push(action);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  params.push(normalizeLimit(limit, 100, 500));
  return plainRows(
    db
      .prepare(`SELECT * FROM audit_log ${whereSql} ORDER BY at DESC, rowid DESC LIMIT ?`)
      .all(...params),
  );
}
