/**
 * 游戏账号与授权数据访问：CRUD、账号授权、主机-账号绑定（唯一性由部分唯一索引兜底）。
 */
import { conflict, invalidState, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { nowMs, withTransaction } from '../index.js';
import { getConsole } from './console.js';
import { getGame } from './game.js';
import {
  guard,
  insertRow,
  likePattern,
  plainRow,
  plainRows,
  updateById,
} from './_helpers.js';

const UPDATE_COLUMNS = ['platform', 'account_email', 'display_name', 'region', 'status', 'note'];

/** 账号列表：支持 q（邮箱/昵称模糊）与 platform。 */
export function listAccounts(db, { q, platform } = {}) {
  const where = [];
  const params = [];
  if (q !== undefined && q !== null && q !== '') {
    where.push("(account_email LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')");
    const pattern = likePattern(q);
    params.push(pattern, pattern);
  }
  if (platform !== undefined && platform !== null && platform !== '') {
    where.push('platform = ?');
    params.push(platform);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return plainRows(
    db.prepare(`SELECT * FROM game_account ${whereSql} ORDER BY platform, display_name`).all(...params),
  );
}

/** 按 id 取账号；不存在返回 undefined。 */
export function getAccount(db, id) {
  return plainRow(db.prepare('SELECT * FROM game_account WHERE id = ?').get(id));
}

/** 新建账号（不存密码）。 */
export function createAccount(db, input = {}) {
  return guard(() => {
    const now = nowMs();
    return insertRow(db, 'game_account', {
      id: input.id ?? newId(),
      platform: input.platform,
      account_email: input.account_email ?? '',
      display_name: input.display_name ?? '',
      region: input.region ?? '',
      status: input.status ?? 'ACTIVE',
      note: input.note ?? '',
      created_at: now,
      updated_at: now,
    });
  });
}

/** 更新账号。 */
export function updateAccount(db, id, patch = {}) {
  return guard(() => {
    const current = getAccount(db, id);
    if (!current) throw notFound('游戏账号不存在');
    updateById(db, 'game_account', id, patch, UPDATE_COLUMNS);
    return getAccount(db, id);
  });
}

/** 删除账号：被授权或绑定引用时抛 E_CONFLICT。 */
export function deleteAccount(db, id) {
  return guard(() => {
    const current = getAccount(db, id);
    if (!current) throw notFound('游戏账号不存在');
    if (countAccountRefs(db, id) > 0) {
      throw conflict('账号已被游戏授权或主机绑定引用，不能删除，请改为停用');
    }
    db.prepare('DELETE FROM game_account WHERE id = ?').run(id);
    return { id, deleted: true };
  });
}

/** 账号被引用次数：游戏授权 + 绑定历史。 */
export function countAccountRefs(db, id) {
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM account_game WHERE account_id = ?) +
         (SELECT COUNT(*) FROM console_account WHERE account_id = ?) AS n`,
    )
    .get(id, id);
  return Number(row.n);
}

/** 账号拥有的游戏授权列表（JOIN game，附 title）。 */
export function listAccountGames(db, accountId) {
  return plainRows(
    db
      .prepare(
        `SELECT ag.*, g.title, g.platform AS game_platform
           FROM account_game ag
           JOIN game g ON g.id = ag.game_id
          WHERE ag.account_id = ?
          ORDER BY g.title`,
      )
      .all(accountId),
  );
}

/** 新增账号-游戏授权；(account_id, game_id) 唯一，重复抛 E_CONFLICT。 */
export function addAccountGame(db, input = {}) {
  return guard(() => {
    const account = getAccount(db, input.account_id);
    if (!account) throw notFound('游戏账号不存在');
    const game = getGame(db, input.game_id);
    if (!game) throw notFound('游戏不存在');
    const data = {
      id: input.id ?? newId(),
      account_id: input.account_id,
      game_id: input.game_id,
      license_type: input.license_type ?? 'PURCHASE',
      status: input.status ?? 'ACTIVE',
      acquired_at: input.acquired_at ?? '',
      note: input.note ?? '',
      created_at: nowMs(),
    };
    return insertRow(db, 'account_game', data);
  });
}

/** 移除账号-游戏授权；不存在抛 E_NOT_FOUND。 */
export function removeAccountGame(db, accountId, gameId) {
  return guard(() => {
    const result = db
      .prepare('DELETE FROM account_game WHERE account_id = ? AND game_id = ?')
      .run(accountId, gameId);
    if (result.changes === 0) throw notFound('授权不存在');
    return { account_id: accountId, game_id: gameId, deleted: true };
  });
}

/** 绑定列表（含主机与账号信息），可按主机过滤。 */
export function listBindings(db, { console_id } = {}) {
  const params = [];
  let whereSql = '';
  if (console_id !== undefined && console_id !== null && console_id !== '') {
    whereSql = 'WHERE ca.console_id = ?';
    params.push(console_id);
  }
  return plainRows(
    db
      .prepare(
        `SELECT ca.*, c.code AS console_code, c.model AS console_model, c.room_id,
                ga.display_name AS account_display_name, ga.account_email, ga.platform
           FROM console_account ca
           JOIN console c ON c.id = ca.console_id
           JOIN game_account ga ON ga.id = ca.account_id
           ${whereSql}
          ORDER BY ca.active DESC, c.code, ca.since DESC`,
      )
      .all(...params),
  );
}

/**
 * 绑定主机与账号：同一事务内先把该主机、该账号的旧 active 绑定置 0，再插入新绑定。
 * 一台主机仅一个 active、一个账号仅一台 active（部分唯一索引兜底，冲突转 E_CONFLICT）。
 */
export function bindAccount(db, { console_id, account_id, note = '', actor = '' } = {}) {
  // actor 保留给调用方写审计日志
  void actor;
  return guard(() =>
    withTransaction(db, () => {
      const consoleRow = getConsole(db, console_id);
      if (!consoleRow) throw notFound('主机不存在');
      const account = getAccount(db, account_id);
      if (!account) throw notFound('游戏账号不存在');

      db.prepare(
        'UPDATE console_account SET active = 0 WHERE active = 1 AND (console_id = ? OR account_id = ?)',
      ).run(console_id, account_id);

      const data = {
        id: newId(),
        console_id,
        account_id,
        since: nowMs(),
        active: 1,
        note,
      };
      insertRow(db, 'console_account', data);
      return plainRow(db.prepare('SELECT * FROM console_account WHERE id = ?').get(data.id));
    }),
  );
}

/** 解绑主机当前生效账号；没有生效绑定抛 E_INVALID_STATE。 */
export function unbindAccount(db, { console_id, actor = '' } = {}) {
  // actor 保留给调用方写审计日志，repo 只改绑定状态
  void actor;
  return guard(() =>
    withTransaction(db, () => {
      const active = plainRow(
        db
          .prepare('SELECT * FROM console_account WHERE console_id = ? AND active = 1')
          .get(console_id),
      );
      if (!active) throw invalidState('该主机没有生效的账号绑定');
      db.prepare('UPDATE console_account SET active = 0 WHERE id = ?').run(active.id);
      return { console_id, account_id: active.account_id, unbound: true };
    }),
  );
}

/** 主机可玩的数字游戏：当前绑定账号的有效授权且游戏为 ACTIVE。 */
export function listPlayableGames(db, consoleId) {
  const consoleRow = getConsole(db, consoleId);
  if (!consoleRow) throw notFound('主机不存在');
  return plainRows(
    db
      .prepare(
        `SELECT DISTINCT g.id, g.title, g.platform, g.publisher, g.status,
                ag.license_type, ag.status AS license_status, ca.account_id
           FROM console_account ca
           JOIN account_game ag ON ag.account_id = ca.account_id AND ag.status = 'ACTIVE'
           JOIN game g ON g.id = ag.game_id
          WHERE ca.console_id = ? AND ca.active = 1 AND g.status = 'ACTIVE'
          ORDER BY g.title`,
      )
      .all(consoleId),
  );
}
