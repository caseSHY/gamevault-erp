/**
 * 游戏库存（game × edition）数据访问：查询、upsert、原子调整、流水、数字库存对账。
 * 不变量：total_qty >= 0；0 <= in_use_qty <= total_qty；每次调整都写 stock_movement。
 */
import { AppError, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/id.js';
import { int, oneOf } from '../../lib/validate.js';
import { nowMs, withTransaction } from '../index.js';
import { getGame } from './game.js';
import {
  guard,
  insertRow,
  isTruthy,
  likePattern,
  normalizeLimit,
  plainRow,
  plainRows,
} from './_helpers.js';

const EDITIONS = ['PHYSICAL', 'DIGITAL'];
const MOVEMENT_FIELDS = ['total', 'in_use'];
const MOVEMENT_REASONS = ['PURCHASE', 'ADJUST', 'SESSION_OPEN', 'SESSION_CLOSE'];

const BASE_SELECT = `SELECT gs.*, g.title, g.platform,
       (gs.total_qty - gs.in_use_qty) AS available_qty
  FROM game_stock gs JOIN game g ON g.id = gs.game_id`;

/**
 * 游戏库存列表（JOIN game，附 title/platform/available_qty）。
 * low_only 为真时只保留 available_qty <= 0（无可用库存）的行。
 */
export function listGameStock(db, { q, edition, low_only } = {}) {
  const where = [];
  const params = [];
  if (q !== undefined && q !== null && q !== '') {
    where.push("(g.title LIKE ? ESCAPE '\\' OR g.publisher LIKE ? ESCAPE '\\')");
    const pattern = likePattern(q);
    params.push(pattern, pattern);
  }
  if (edition !== undefined && edition !== null && edition !== '') {
    where.push('gs.edition = ?');
    params.push(edition);
  }
  if (isTruthy(low_only)) {
    where.push('(gs.total_qty - gs.in_use_qty) <= 0');
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return plainRows(
    db.prepare(`${BASE_SELECT} ${whereSql} ORDER BY g.title, gs.edition`).all(...params),
  );
}

/**
 * 取单条库存；不传 edition 时优先返回 PHYSICAL 行。
 * 不存在返回 undefined。
 */
export function getGameStock(db, { game_id, edition } = {}) {
  if (edition !== undefined && edition !== null && edition !== '') {
    return plainRow(
      db.prepare(`${BASE_SELECT} WHERE gs.game_id = ? AND gs.edition = ?`).get(game_id, edition),
    );
  }
  return plainRow(
    db
      .prepare(
        `${BASE_SELECT} WHERE gs.game_id = ?
          ORDER BY CASE gs.edition WHEN 'PHYSICAL' THEN 0 ELSE 1 END`,
      )
      .get(game_id),
  );
}

/**
 * 新增或更新库存（按 game_id + edition）。
 * in_use_qty 不由本函数修改（只能经 adjustGameStock / 开台关台事务变化）。
 */
export function upsertGameStock(db, input = {}) {
  const edition = oneOf(input.edition, EDITIONS, { required: true, name: 'edition' });
  return guard(() =>
    withTransaction(db, () => {
      const game = getGame(db, input.game_id);
      if (!game) throw notFound('游戏不存在');
      const existing = getGameStock(db, { game_id: input.game_id, edition });
      const now = nowMs();
      db.prepare(
        `INSERT INTO game_stock
           (id, game_id, edition, total_qty, in_use_qty, cost_cents, amortize_months,
            list_price_cents, acquired_at, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(game_id, edition) DO UPDATE SET
           total_qty = excluded.total_qty,
           cost_cents = excluded.cost_cents,
           amortize_months = excluded.amortize_months,
           list_price_cents = excluded.list_price_cents,
           acquired_at = excluded.acquired_at,
           note = excluded.note,
           updated_at = excluded.updated_at`,
      ).run(
        input.id ?? newId(),
        input.game_id,
        edition,
        input.total_qty ?? existing?.total_qty ?? 0,
        existing?.in_use_qty ?? 0,
        input.cost_cents ?? existing?.cost_cents ?? 0,
        input.amortize_months ?? existing?.amortize_months ?? 24,
        input.list_price_cents ?? existing?.list_price_cents ?? 0,
        input.acquired_at ?? existing?.acquired_at ?? '',
        input.note ?? existing?.note ?? '',
        now,
        now,
      );
      return getGameStock(db, { game_id: input.game_id, edition });
    }),
  );
}

/**
 * 原子调整库存并写流水。
 * field='total'：结果 <0 或小于 in_use_qty → E_STOCK_INSUFFICIENT；
 * field='in_use'：结果 <0 或 > total_qty → E_INVALID_STATE。
 * @returns {object} 调整后的库存行（JOIN game）
 */
export function adjustGameStock(db, input = {}) {
  const field = oneOf(input.field, MOVEMENT_FIELDS, { required: true, name: 'field' });
  const edition = oneOf(input.edition, EDITIONS, { required: true, name: 'edition' });
  const change = int(input.delta, { required: true, name: 'delta' });
  const reason = oneOf(input.reason, MOVEMENT_REASONS, { required: true, name: 'reason' });

  return guard(() =>
    withTransaction(db, () => {
      const stock = getGameStock(db, { game_id: input.game_id, edition });
      if (!stock) throw notFound('游戏库存不存在');
      const current = field === 'total' ? stock.total_qty : stock.in_use_qty;
      const next = current + change;

      if (field === 'total') {
        if (next < 0) {
          throw new AppError(
            'E_STOCK_INSUFFICIENT',
            `游戏库存总数不足：当前 ${current}，调整 ${change}`,
            { game_id: input.game_id, edition, field, current, delta: change },
          );
        }
        if (next < stock.in_use_qty) {
          throw new AppError(
            'E_STOCK_INSUFFICIENT',
            `库存总数不能小于在店数量（在店 ${stock.in_use_qty}）`,
            { game_id: input.game_id, edition, field, current, delta: change, in_use_qty: stock.in_use_qty },
          );
        }
        db.prepare(
          'UPDATE game_stock SET total_qty = ?, updated_at = ? WHERE game_id = ? AND edition = ?',
        ).run(next, nowMs(), input.game_id, edition);
      } else {
        if (next < 0) {
          throw new AppError('E_INVALID_STATE', '在店数量不能为负', {
            game_id: input.game_id,
            edition,
            field,
            current,
            delta: change,
          });
        }
        if (next > stock.total_qty) {
          throw new AppError('E_INVALID_STATE', `在店数量不能超过库存总数（总数 ${stock.total_qty}）`, {
            game_id: input.game_id,
            edition,
            field,
            current,
            delta: change,
          });
        }
        db.prepare(
          'UPDATE game_stock SET in_use_qty = ?, updated_at = ? WHERE game_id = ? AND edition = ?',
        ).run(next, nowMs(), input.game_id, edition);
      }

      insertRow(db, 'stock_movement', {
        id: newId(),
        game_id: input.game_id,
        edition,
        field,
        delta: change,
        qty_after: next,
        reason,
        ref_type: input.ref_type ?? '',
        ref_id: input.ref_id ?? '',
        note: input.note ?? '',
        actor: input.actor ?? '',
        created_at: nowMs(),
      });

      return getGameStock(db, { game_id: input.game_id, edition });
    }),
  );
}

/** 库存流动记录：按时间倒序，默认 100 条。 */
export function listStockMovements(db, { game_id, edition, limit = 100 } = {}) {
  const where = [];
  const params = [];
  if (game_id !== undefined && game_id !== null && game_id !== '') {
    where.push('game_id = ?');
    params.push(game_id);
  }
  if (edition !== undefined && edition !== null && edition !== '') {
    where.push('edition = ?');
    params.push(edition);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  params.push(normalizeLimit(limit, 100, 1000));
  return plainRows(
    db
      .prepare(
        `SELECT * FROM stock_movement ${whereSql}
          ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params),
  );
}

/**
 * 数字库存与账号授权对账：目标 total_qty = 有效授权数。
 * dry_run=true 只返回差异；false 时把差额写成 ADJUST 流水。
 * @returns {{items: Array<{game_id:string,title:string,current_qty:number,license_qty:number,delta:number}>, fixed: number}}
 */
export function reconcileDigitalTotals(db, { actor = '', dry_run = true } = {}) {
  const isDryRun = !(dry_run === false || dry_run === 'false' || dry_run === 0 || dry_run === '0');
  return guard(() =>
    withTransaction(db, () => {
      const stocks = plainRows(
        db
          .prepare(
            `SELECT gs.*, g.title FROM game_stock gs
              JOIN game g ON g.id = gs.game_id
             WHERE gs.edition = 'DIGITAL'
             ORDER BY g.title`,
          )
          .all(),
      );
      const items = stocks.map((stock) => {
        const row = db
          .prepare(
            "SELECT COUNT(*) AS n FROM account_game WHERE game_id = ? AND status = 'ACTIVE'",
          )
          .get(stock.game_id);
        const licenseQty = Number(row.n);
        return {
          game_id: stock.game_id,
          title: stock.title,
          current_qty: stock.total_qty,
          license_qty: licenseQty,
          delta: licenseQty - stock.total_qty,
        };
      });

      let fixed = 0;
      if (!isDryRun) {
        for (const item of items) {
          if (item.delta === 0) continue;
          const stock = getGameStock(db, { game_id: item.game_id, edition: 'DIGITAL' });
          if (item.current_qty + item.delta < stock.in_use_qty) {
            throw new AppError(
              'E_INVALID_STATE',
              `对账后数字库存将小于在店数量：${item.title}`,
              { game_id: item.game_id, current_qty: item.current_qty, delta: item.delta, in_use_qty: stock.in_use_qty },
            );
          }
          adjustGameStock(db, {
            game_id: item.game_id,
            edition: 'DIGITAL',
            field: 'total',
            delta: item.delta,
            reason: 'ADJUST',
            ref_type: 'RECONCILE',
            ref_id: '',
            note: '数字库存与账号授权对账',
            actor,
          });
          fixed += 1;
        }
      }
      return { items, fixed };
    }),
  );
}
