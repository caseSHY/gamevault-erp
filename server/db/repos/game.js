/**
 * 游戏档案数据访问：CRUD + 引用计数（库存/流水/授权/订单行）。
 */
import { conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { nowMs } from '../index.js';
import {
  guard,
  insertRow,
  likePattern,
  plainRow,
  plainRows,
  updateById,
} from './_helpers.js';

const UPDATE_COLUMNS = ['title', 'platform', 'publisher', 'status', 'note'];

/** 游戏列表：支持 q（名称/发行商模糊）、platform、status。 */
export function listGames(db, { q, platform, status } = {}) {
  const where = [];
  const params = [];
  if (q !== undefined && q !== null && q !== '') {
    where.push("(title LIKE ? ESCAPE '\\' OR publisher LIKE ? ESCAPE '\\')");
    const pattern = likePattern(q);
    params.push(pattern, pattern);
  }
  if (platform !== undefined && platform !== null && platform !== '') {
    where.push('platform = ?');
    params.push(platform);
  }
  if (status !== undefined && status !== null && status !== '') {
    where.push('status = ?');
    params.push(status);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return plainRows(
    db.prepare(`SELECT * FROM game ${whereSql} ORDER BY title, platform`).all(...params),
  );
}

/** 按 id 取游戏；不存在返回 undefined。 */
export function getGame(db, id) {
  return plainRow(db.prepare('SELECT * FROM game WHERE id = ?').get(id));
}

/** 新建游戏（title + platform 唯一）。 */
export function createGame(db, input = {}) {
  return guard(() => {
    const now = nowMs();
    return insertRow(db, 'game', {
      id: input.id ?? newId(),
      title: input.title,
      platform: input.platform,
      publisher: input.publisher ?? '',
      status: input.status ?? 'ACTIVE',
      note: input.note ?? '',
      created_at: now,
      updated_at: now,
    });
  });
}

/** 更新游戏。 */
export function updateGame(db, id, patch = {}) {
  return guard(() => {
    const current = getGame(db, id);
    if (!current) throw notFound('游戏不存在');
    updateById(db, 'game', id, patch, UPDATE_COLUMNS);
    return getGame(db, id);
  });
}

/** 删除游戏：有任何库存、流水、授权或订单行引用时抛 E_CONFLICT。 */
export function deleteGame(db, id) {
  return guard(() => {
    const current = getGame(db, id);
    if (!current) throw notFound('游戏不存在');
    if (countGameRefs(db, id) > 0) {
      throw conflict('游戏已被库存、账号授权或订单引用，不能删除，请改为停用');
    }
    db.prepare('DELETE FROM game WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}

/** 游戏被引用次数：game_stock + stock_movement + account_game + order_lines。 */
export function countGameRefs(db, id) {
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM game_stock WHERE game_id = ?) +
         (SELECT COUNT(*) FROM stock_movement WHERE game_id = ?) +
         (SELECT COUNT(*) FROM account_game WHERE game_id = ?) +
         (SELECT COUNT(*) FROM order_lines WHERE game_id = ?) AS n`,
    )
    .get(id, id, id, id);
  return Number(row.n);
}
