/**
 * gamevault.orders — 库存同步、数字游戏可玩性与库存一致性。
 *
 * 契约：`refs/dsh/specs/gamevault.orders/1` §1。
 * - 所有写操作走 core repo（`adjustGameStock` / `reconcileDigitalTotals`），本文件不直接写表；
 * - 同步函数，返回值可 JSON 序列化；
 * - `consumeGame` 前由本函数自身再执行 `assertAvailable`，避免调用方遗漏导致超卖。
 */
import { AppError, notFound } from '../lib/errors.js';
import { getGame } from '../db/repos/game.js';
import { getConsole } from '../db/repos/console.js';
import { listPlayableGames } from '../db/repos/account.js';
import {
  adjustGameStock,
  getGameStock,
  reconcileDigitalTotals,
} from '../db/repos/gameStock.js';

const EDITIONS = Object.freeze(['PHYSICAL', 'DIGITAL']);

/** 校验游戏版本枚举；非法值抛 E_VALIDATION。 */
function requireEdition(edition) {
  if (!EDITIONS.includes(edition)) {
    throw new AppError('E_VALIDATION', 'edition 不合法', { field: 'edition' });
  }
  return edition;
}

/** 游戏必须存在（错误码契约：游戏不存在 → E_NOT_FOUND）。 */
function requireGame(db, gameId) {
  const game = getGame(db, gameId);
  if (!game) throw notFound('游戏不存在');
  return game;
}

/**
 * 可用数 = total_qty - in_use_qty。库存行不存在时按 0 处理（由 assertAvailable 报不足）。
 * @returns {number}
 */
export function availableQty(db, gameId, edition) {
  const game = requireGame(db, gameId);
  const normalized = requireEdition(edition);
  const stock = getGameStock(db, { game_id: game.id, edition: normalized });
  if (!stock) return 0;
  return Number(stock.total_qty) - Number(stock.in_use_qty);
}

/**
 * 断言至少 1 份可借库存，否则抛 E_STOCK_INSUFFICIENT。
 * @returns {number} 当前可用数
 */
export function assertAvailable(db, { game_id, edition } = {}) {
  const game = requireGame(db, game_id);
  const normalized = requireEdition(edition);
  const available = availableQty(db, game.id, normalized);
  if (available < 1) {
    throw new AppError(
      'E_STOCK_INSUFFICIENT',
      `游戏库存不足：${game.title}（${normalized}）可用 ${available}`,
      { game_id: game.id, edition: normalized, available_qty: available },
    );
  }
  return available;
}

/**
 * 数字游戏可玩性：主机必须绑定拥有该游戏 ACTIVE 授权的账号。
 * 实体版本不做校验（可用性由 assertAvailable 负责）。
 * @returns {object[]|undefined} 数字版本返回该主机的可玩列表
 */
export function assertPlayable(db, { console_id, game_id, edition } = {}) {
  const normalized = requireEdition(edition);
  if (normalized !== 'DIGITAL') return undefined;

  const consoleRow = getConsole(db, console_id);
  if (!consoleRow) throw notFound('主机不存在');

  const playable = listPlayableGames(db, consoleRow.id);
  if (!playable.some((game) => game.id === game_id)) {
    throw new AppError(
      'E_GAME_NOT_PLAYABLE',
      '该主机未绑定拥有此数字游戏授权的账号',
      { console_id: consoleRow.id, game_id, edition: normalized },
    );
  }
  return playable;
}

/**
 * 占用 1 份游戏库存：in_use +1，流水 reason=SESSION_OPEN / field=in_use / ref_type=order_line。
 * @returns {object} 调整后的库存行
 */
export function consumeGame(db, { game_id, edition, ref_id = '', actor = '' } = {}) {
  const normalized = requireEdition(edition);
  requireGame(db, game_id);
  assertAvailable(db, { game_id, edition: normalized });
  return adjustGameStock(db, {
    game_id,
    edition: normalized,
    field: 'in_use',
    delta: 1,
    reason: 'SESSION_OPEN',
    ref_type: 'order_line',
    ref_id,
    actor,
  });
}

/**
 * 释放 1 份游戏库存：in_use -1，流水 reason=SESSION_CLOSE / field=in_use / ref_type=order_line。
 * @returns {object} 调整后的库存行
 */
export function releaseGame(db, { game_id, edition, ref_id = '', actor = '' } = {}) {
  const normalized = requireEdition(edition);
  requireGame(db, game_id);
  const stock = getGameStock(db, { game_id, edition: normalized });
  if (!stock) throw notFound('游戏库存不存在');
  if (Number(stock.in_use_qty) < 1) {
    throw new AppError(
      'E_INVALID_STATE',
      '游戏在店数量为 0，无法释放',
      { game_id, edition: normalized, in_use_qty: Number(stock.in_use_qty) },
    );
  }
  return adjustGameStock(db, {
    game_id,
    edition: normalized,
    field: 'in_use',
    delta: -1,
    reason: 'SESSION_CLOSE',
    ref_type: 'order_line',
    ref_id,
    actor,
  });
}

/** 主机当前可玩的数字游戏（透传 core account.listPlayableGames）。 */
export function playableGamesForConsole(db, consoleId) {
  return listPlayableGames(db, consoleId);
}

/**
 * 数字库存一致性：目标总数 = ACTIVE 账号授权数。
 * 只检查 DIGITAL（实体库存无授权概念）。
 * @returns {{items: Array<{game_id:string,title:string,edition:string,current_qty:number,
 *            license_qty:number,delta:number}>, consistent:boolean}}
 */
export function consistencyReport(db) {
  const rows = db
    .prepare(
      `SELECT gs.game_id, g.title, gs.edition, gs.total_qty AS current_qty,
              (SELECT COUNT(*) FROM account_game ag
                WHERE ag.game_id = gs.game_id AND ag.status = 'ACTIVE') AS license_qty
         FROM game_stock gs
         JOIN game g ON g.id = gs.game_id
        WHERE gs.edition = 'DIGITAL'
        ORDER BY g.title, gs.game_id`,
    )
    .all();

  const items = rows.map((row) => {
    const currentQty = Number(row.current_qty);
    const licenseQty = Number(row.license_qty);
    return {
      game_id: row.game_id,
      title: row.title,
      edition: row.edition,
      current_qty: currentQty,
      license_qty: licenseQty,
      delta: licenseQty - currentQty,
    };
  });
  return { items, consistent: items.every((item) => item.delta === 0) };
}

/**
 * 数字库存对账（透传 core gameStock.reconcileDigitalTotals）。
 * dry_run=true 只报告差异；false 时按差额写 ADJUST 流水。
 */
export function reconcileDigitalStock(db, { actor = '', dry_run = true } = {}) {
  return reconcileDigitalTotals(db, { actor, dry_run });
}
