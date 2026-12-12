/**
 * gamevault.finance@1 —— 销售构成与经营看板（只读）。
 *
 * 契约：`refs/dsh/specs/gamevault.finance/1`（generation 1），需求基线
 * `docs/REQ-001.md` §4.3/§6/§10，架构 `docs/ARCH.md` §4.5。
 *
 * 本模块只执行 SELECT 聚合，不写任何表；金额一律整数分。
 * 所有销售构成均基于区间内 `status='SETTLED'` 的订单与未取消明细。
 */
import { AppError } from '../lib/errors.js';
import { businessDate, monthRange } from '../lib/time.js';
import { dateStr } from '../lib/validate.js';
import { dailyReport, profitReport } from './finance.js';

const PAYMENT_ORDER_SQL = `CASE payment_method
    WHEN 'CASH' THEN 0
    WHEN 'WECHAT' THEN 1
    WHEN 'ALIPAY' THEN 2
    WHEN 'STORED_VALUE' THEN 3
    WHEN 'OTHER' THEN 4
    ELSE 5
  END`;

/** SQL 聚合值 → 整数分/整数。 */
function toInt(value) {
  return value === null || value === undefined ? 0 : Number(value);
}

/** 校验闭区间 `YYYY-MM-DD`；from > to 抛 E_VALIDATION。 */
function validateRange(from, to) {
  const fromDate = dateStr(from, { name: 'from' });
  const toDate = dateStr(to, { name: 'to' });
  if (fromDate > toDate) {
    throw new AppError('E_VALIDATION', 'from 不能晚于 to', { field: 'from' });
  }
  return { from: fromDate, to: toDate };
}

/**
 * 销售构成报表。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{from:string, to:string}} range `YYYY-MM-DD` 闭区间
 * @returns {{
 *   from:string, to:string,
 *   by_service:Array<{service_id:string, name:string, lines:number,
 *                     billed_minutes:number, amount_cents:number}>,
 *   by_room:Array<{room_id:string, name:string, lines:number,
 *                  billed_minutes:number, amount_cents:number}>,
 *   by_product:Array<{product_id:string, name:string, quantity:number,
 *                     amount_cents:number, cost_cents:number}>,
 *   by_game:Array<{game_id:string, title:string, uses:number, amount_cents:number}>,
 *   by_payment:Array<{payment_method:string, orders:number, amount_cents:number}>,
 *   by_operator:Array<{operator:string, orders:number, amount_cents:number}>
 * }}
 */
export function salesBreakdown(db, { from, to } = {}) {
  const range = validateRange(from, to);

  const byService = db
    .prepare(
      `SELECT l.service_id AS service_id, s.name AS name,
              COUNT(*) AS lines,
              COALESCE(SUM(l.billed_minutes), 0) AS billed_minutes,
              COALESCE(SUM(l.amount_cents), 0) AS amount_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
         LEFT JOIN service s ON s.id = l.service_id
        WHERE o.status = 'SETTLED' AND o.business_date >= ? AND o.business_date <= ?
          AND l.status <> 'CANCELLED'
          AND l.kind = 'SERVICE' AND l.service_id IS NOT NULL
        GROUP BY l.service_id, s.name
        ORDER BY amount_cents DESC, s.name, l.service_id`,
    )
    .all(range.from, range.to)
    .map((row) => ({
      service_id: row.service_id,
      name: row.name ?? '',
      lines: toInt(row.lines),
      billed_minutes: toInt(row.billed_minutes),
      amount_cents: toInt(row.amount_cents),
    }));

  const byRoom = db
    .prepare(
      `SELECT l.room_id AS room_id, r.name AS name,
              COUNT(*) AS lines,
              COALESCE(SUM(l.billed_minutes), 0) AS billed_minutes,
              COALESCE(SUM(l.amount_cents), 0) AS amount_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
         LEFT JOIN room r ON r.id = l.room_id
        WHERE o.status = 'SETTLED' AND o.business_date >= ? AND o.business_date <= ?
          AND l.status <> 'CANCELLED'
          AND l.kind = 'ROOM' AND l.room_id IS NOT NULL
        GROUP BY l.room_id, r.name
        ORDER BY amount_cents DESC, r.name, l.room_id`,
    )
    .all(range.from, range.to)
    .map((row) => ({
      room_id: row.room_id,
      name: row.name ?? '',
      lines: toInt(row.lines),
      billed_minutes: toInt(row.billed_minutes),
      amount_cents: toInt(row.amount_cents),
    }));

  const byProduct = db
    .prepare(
      `SELECT l.product_id AS product_id, p.name AS name,
              COALESCE(SUM(l.quantity), 0) AS quantity,
              COALESCE(SUM(l.amount_cents), 0) AS amount_cents,
              COALESCE(SUM(l.unit_cost_cents * l.quantity), 0) AS cost_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
         LEFT JOIN product p ON p.id = l.product_id
        WHERE o.status = 'SETTLED' AND o.business_date >= ? AND o.business_date <= ?
          AND l.status <> 'CANCELLED'
          AND l.kind = 'PRODUCT' AND l.product_id IS NOT NULL
        GROUP BY l.product_id, p.name
        ORDER BY amount_cents DESC, p.name, l.product_id`,
    )
    .all(range.from, range.to)
    .map((row) => ({
      product_id: row.product_id,
      name: row.name ?? '',
      quantity: toInt(row.quantity),
      amount_cents: toInt(row.amount_cents),
      cost_cents: toInt(row.cost_cents),
    }));

  // uses = 出现该游戏的未取消明细数。
  const byGame = db
    .prepare(
      `SELECT l.game_id AS game_id, g.title AS title,
              COUNT(*) AS uses,
              COALESCE(SUM(l.amount_cents), 0) AS amount_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
         LEFT JOIN game g ON g.id = l.game_id
        WHERE o.status = 'SETTLED' AND o.business_date >= ? AND o.business_date <= ?
          AND l.status <> 'CANCELLED'
          AND l.game_id IS NOT NULL
        GROUP BY l.game_id, g.title
        ORDER BY amount_cents DESC, g.title, l.game_id`,
    )
    .all(range.from, range.to)
    .map((row) => ({
      game_id: row.game_id,
      title: row.title ?? '',
      uses: toInt(row.uses),
      amount_cents: toInt(row.amount_cents),
    }));

  const byPayment = db
    .prepare(
      `SELECT payment_method, COUNT(*) AS orders,
              COALESCE(SUM(total_cents), 0) AS amount_cents
         FROM orders
        WHERE status = 'SETTLED' AND business_date >= ? AND business_date <= ?
          AND payment_method IS NOT NULL
        GROUP BY payment_method
        ORDER BY ${PAYMENT_ORDER_SQL}, payment_method`,
    )
    .all(range.from, range.to)
    .map((row) => ({
      payment_method: row.payment_method,
      orders: toInt(row.orders),
      amount_cents: toInt(row.amount_cents),
    }));

  const byOperator = db
    .prepare(
      `SELECT operator, COUNT(*) AS orders,
              COALESCE(SUM(total_cents), 0) AS amount_cents
         FROM orders
        WHERE status = 'SETTLED' AND business_date >= ? AND business_date <= ?
        GROUP BY operator
        ORDER BY amount_cents DESC, operator`,
    )
    .all(range.from, range.to)
    .map((row) => ({
      operator: row.operator,
      orders: toInt(row.orders),
      amount_cents: toInt(row.amount_cents),
    }));

  return {
    from: range.from,
    to: range.to,
    by_service: byService,
    by_room: byRoom,
    by_product: byProduct,
    by_game: byGame,
    by_payment: byPayment,
    by_operator: byOperator,
  };
}

/**
 * 经营看板：今日指标、进行中、空闲主机、低库存、会员、本月利润。
 *
 * `today` 复用 `dailyReport`，`month` 复用 `profitReport`，保证与营业记录/利润表同口径。
 * `store.room_fee_enabled` 输出布尔值（库内为 0/1）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{
 *   now:number, business_date:string,
 *   store:{name:string, room_fee_enabled:boolean},
 *   today:{revenue_cents:number, orders:number, service_hours:number},
 *   open:{orders:number, sessions:number},
 *   consoles:{total:number, available:number, in_use:number, maintenance:number},
 *   low_stock:{games:Array<{title:string, edition:string, available_qty:number}>,
 *              products:Array<{name:string, stock_qty:number}>},
 *   members:{total:number, balance_cents:number},
 *   month:{from:string, to:string, revenue_cents:number, operating_profit_cents:number}
 * }}
 */
export function dashboard(db) {
  const now = Date.now();
  const store = db
    .prepare("SELECT name, room_fee_enabled, timezone FROM store WHERE id = 'default'")
    .get();
  const timezone = store?.timezone ?? 'Asia/Shanghai';
  const todayDate = businessDate(now, timezone);

  const todayReport = dailyReport(db, { date: todayDate });

  const openOrdersRow = db
    .prepare("SELECT COUNT(*) AS orders FROM orders WHERE status = 'OPEN'")
    .get();
  // sessions = status='OPEN' 的 SERVICE 明细数。
  const openSessionsRow = db
    .prepare("SELECT COUNT(*) AS sessions FROM order_lines WHERE status = 'OPEN' AND kind = 'SERVICE'")
    .get();

  const consoleCounts = { AVAILABLE: 0, IN_USE: 0, MAINTENANCE: 0 };
  let consoleTotal = 0;
  for (const row of db.prepare('SELECT status, COUNT(*) AS count FROM console GROUP BY status').all()) {
    const count = toInt(row.count);
    consoleTotal += count;
    if (Object.hasOwn(consoleCounts, row.status)) consoleCounts[row.status] = count;
  }

  // 低库存：游戏 available_qty ≤ 1；商品 stock_qty ≤ 5（仅 ACTIVE）。
  const lowGames = db
    .prepare(
      `SELECT g.title AS title, gs.edition AS edition,
              (gs.total_qty - gs.in_use_qty) AS available_qty
         FROM game_stock gs
         JOIN game g ON g.id = gs.game_id
        WHERE (gs.total_qty - gs.in_use_qty) <= 1
        ORDER BY g.title, gs.edition, gs.id`,
    )
    .all()
    .map((row) => ({
      title: row.title,
      edition: row.edition,
      available_qty: toInt(row.available_qty),
    }));

  const lowProducts = db
    .prepare(
      `SELECT name, stock_qty
         FROM product
        WHERE status = 'ACTIVE' AND stock_qty <= 5
        ORDER BY name`,
    )
    .all()
    .map((row) => ({
      name: row.name,
      stock_qty: toInt(row.stock_qty),
    }));

  const membersRow = db
    .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(balance_cents), 0) AS balance_cents FROM member')
    .get();

  // 本月：营业日所在自然月（门店时区）。
  const year = Number(todayDate.slice(0, 4));
  const monthNumber = Number(todayDate.slice(5, 7));
  const month = monthRange(year, monthNumber);
  const monthProfit = profitReport(db, { from: month.from, to: month.to });

  return {
    now,
    business_date: todayDate,
    store: {
      name: store?.name ?? '',
      room_fee_enabled: Boolean(store?.room_fee_enabled),
    },
    today: {
      revenue_cents: todayReport.revenue_cents,
      orders: todayReport.orders,
      service_hours: todayReport.service_hours,
    },
    open: {
      orders: toInt(openOrdersRow.orders),
      sessions: toInt(openSessionsRow.sessions),
    },
    consoles: {
      total: consoleTotal,
      available: consoleCounts.AVAILABLE,
      in_use: consoleCounts.IN_USE,
      maintenance: consoleCounts.MAINTENANCE,
    },
    low_stock: {
      games: lowGames,
      products: lowProducts,
    },
    members: {
      total: toInt(membersRow.total),
      balance_cents: toInt(membersRow.balance_cents),
    },
    month: {
      from: month.from,
      to: month.to,
      revenue_cents: monthProfit.revenue_cents,
      operating_profit_cents: monthProfit.operating_profit_cents,
    },
  };
}
