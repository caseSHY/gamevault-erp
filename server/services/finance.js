/**
 * gamevault.finance@1 —— 成本与利润核算（只读）。
 *
 * 契约：`refs/dsh/specs/gamevault.finance/1`（generation 1），需求基线
 * `docs/REQ-001.md` §4.3/§6/§10，架构 `docs/ARCH.md` §4.5。
 *
 * 本模块只执行 SELECT 聚合，不写任何表；所有金额为整数分，同步返回可 JSON 序列化对象。
 *
 * 冻结口径：
 * - 收入 = 结算日（`orders.business_date`）落在区间内且 `status='SETTLED'` 的
 *   `orders.total_cents` 合计；储值充值（`member_txn`）不是收入，OPEN/CANCELLED 不计。
 * - 收入构成按 `order_lines.kind` 汇总 `amount_cents`（未取消明细，折前口径）。
 * - 商品成本 = PRODUCT 行 `unit_cost_cents × quantity` 合计（销售时快照）。
 * - 主机折旧 / 游戏摊销 = 直线法，`monthly` 向下取整到分；从购入/取得当月起第
 *   0..(N−1) 个月计提，区间内按自然月 overlapDays 按天四舍五入分摊。
 * - 毛利 = 收入 − 商品成本 − 游戏摊销；经营利润 = 毛利 − 主机折旧 − 运营费用。
 * - `days` 各字段之和 = 报表汇总（摊销/折旧把每月金额用最大余数法分摊到日，
 *   保证只有一套口径，页面数字能对上）。
 */
import { AppError } from '../lib/errors.js';
import { addDays, monthRange } from '../lib/time.js';
import { dateStr } from '../lib/validate.js';

const MINUTES_PER_HOUR = 60;
const RATIO_SCALE = 10000;
const PAYMENT_METHODS = Object.freeze(['CASH', 'WECHAT', 'ALIPAY', 'STORED_VALUE', 'OTHER']);

/** 明细 kind → 收入构成字段名。 */
const KIND_FIELD = Object.freeze({ SERVICE: 'service', ROOM: 'room', PRODUCT: 'product' });

/* ------------------------------------------------------------------ */
/* 日期与区间                                                          */
/* ------------------------------------------------------------------ */

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** SQL 聚合值 → 整数分；null/undefined 归一为 0。 */
function toCents(value) {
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

/** 区间内每个营业日（含首尾）。 */
function businessDays(from, to) {
  const dates = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/**
 * 区间覆盖的自然月，附带该月与报表区间的交集。
 * @returns {Array<{year:number, month:number, days:number, firstDay:number,
 *                  overlapDays:number, startDate:string}>}
 */
function monthsOfRange(from, to) {
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const lastYear = Number(to.slice(0, 4));
  const lastMonth = Number(to.slice(5, 7));
  const periods = [];
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    const range = monthRange(year, month);
    const startDate = from > range.from ? from : range.from;
    const endDate = to < range.to ? to : range.to;
    const firstDay = Number(startDate.slice(8, 10));
    const lastDay = Number(endDate.slice(8, 10));
    periods.push({
      year,
      month,
      days: range.days,
      firstDay,
      overlapDays: lastDay - firstDay + 1,
      startDate,
    });
    if (month === 12) {
      month = 1;
      year += 1;
    } else {
      month += 1;
    }
  }
  return periods;
}

/**
 * 读取资产日期（`purchase_date` / `acquired_at`）。
 * 空值或非法日期视为“无效”，该资产不计提（折旧/摊销口径只认有效购入日期）。
 * @returns {string|null}
 */
function readAssetDate(value) {
  try {
    return dateStr(value, { name: 'date' });
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 直线法折旧 / 摊销                                                    */
/* ------------------------------------------------------------------ */

/**
 * 把一项按月直线法资产的区间金额按自然月计算，并把每月金额分摊到该月的营业日。
 *
 * - 月索引以购入/取得月为 0，只计提第 0..(lifeMonths−1) 个月；
 * - 每月金额 = Math.round(monthlyCents × overlapDays / daysInMonth)（按日四舍五入）；
 * - 日金额用最大余数法分摊，保证 Σ 日金额 = 区间金额（days 与汇总同口径）。
 *
 * @param {object} input
 * @param {number} input.monthlyCents 月折旧/摊销（已向下取整到分）
 * @param {number} input.startYear 购入/取得年
 * @param {number} input.startMonth 购入/取得月（1–12）
 * @param {number} input.lifeMonths 折旧/摊销月数（≥1）
 * @param {ReturnType<typeof monthsOfRange>} input.months 报表区间覆盖的自然月
 * @returns {{amountCents:number, intersects:boolean, daily:Array<{date:string,cents:number}>}}
 */
function allocateMonthlyAsset({ monthlyCents, startYear, startMonth, lifeMonths, months }) {
  let amountCents = 0;
  let intersects = false;
  const daily = [];

  for (const period of months) {
    const monthIndex = (period.year - startYear) * 12 + (period.month - startMonth);
    if (monthIndex < 0 || monthIndex >= lifeMonths) continue;
    intersects = true;

    const monthAmount = Math.round((monthlyCents * period.overlapDays) / period.days);
    amountCents += monthAmount;

    const base = Math.floor(monthAmount / period.overlapDays);
    const extra = monthAmount - base * period.overlapDays;
    for (let offset = 0; offset < period.overlapDays; offset += 1) {
      const cents = base + (offset < extra ? 1 : 0);
      if (cents === 0) continue;
      const day = period.firstDay + offset;
      daily.push({ date: `${period.startDate.slice(0, 8)}${pad2(day)}`, cents });
    }
  }

  return { amountCents, intersects, daily };
}

/** 主机月折旧：floor((购入价 − 残值) / 折旧月数)，负数按 0（异常主数据不产生负折旧）。 */
function monthlyDepreciationCents(console) {
  const depreciableCents = console.purchase_price_cents - console.residual_cents;
  return Math.max(0, Math.floor(depreciableCents / console.depreciation_months));
}

/** 游戏月摊销：floor(成本 / 摊销月数)。 */
function monthlyAmortizationCents(stock) {
  return Math.max(0, Math.floor(stock.cost_cents / stock.amortize_months));
}

/**
 * 全部主机的区间折旧计划（无有效购入日期的主机被跳过）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof monthsOfRange>} months
 * @returns {Array<{console:object, monthlyCents:number, amountCents:number,
 *                  intersects:boolean, daily:Array<{date:string,cents:number}>}>}
 */
function consoleSchedules(db, months) {
  const rows = db.prepare('SELECT * FROM console ORDER BY code, id').all();
  const schedules = [];
  for (const console of rows) {
    const purchaseDate = readAssetDate(console.purchase_date);
    if (!purchaseDate) continue;
    const monthlyCents = monthlyDepreciationCents(console);
    schedules.push({
      console,
      monthlyCents,
      ...allocateMonthlyAsset({
        monthlyCents,
        startYear: Number(purchaseDate.slice(0, 4)),
        startMonth: Number(purchaseDate.slice(5, 7)),
        lifeMonths: console.depreciation_months,
        months,
      }),
    });
  }
  return schedules;
}

/**
 * 全部游戏库存（实体 + 数字）的区间摊销计划（无 acquired_at 的行不计）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof monthsOfRange>} months
 * @returns {Array<{stock:object, monthlyCents:number, amountCents:number,
 *                  intersects:boolean, daily:Array<{date:string,cents:number}>}>}
 */
function gameSchedules(db, months) {
  const rows = db
    .prepare(
      `SELECT gs.*, g.title
         FROM game_stock gs
         JOIN game g ON g.id = gs.game_id
        ORDER BY g.title, gs.edition, gs.id`,
    )
    .all();
  const schedules = [];
  for (const stock of rows) {
    const acquiredAt = readAssetDate(stock.acquired_at);
    if (!acquiredAt) continue;
    const monthlyCents = monthlyAmortizationCents(stock);
    schedules.push({
      stock,
      monthlyCents,
      ...allocateMonthlyAsset({
        monthlyCents,
        startYear: Number(acquiredAt.slice(0, 4)),
        startMonth: Number(acquiredAt.slice(5, 7)),
        lifeMonths: stock.amortize_months,
        months,
      }),
    });
  }
  return schedules;
}

/** 比率保留 4 位小数；0 收入 → 0，并归一化 −0，禁止 NaN/Infinity。 */
function ratio(numeratorCents, revenueCents) {
  if (revenueCents === 0) return 0;
  const value = Math.round((numeratorCents / revenueCents) * RATIO_SCALE) / RATIO_SCALE;
  return Object.is(value, -0) ? 0 : value;
}

/* ------------------------------------------------------------------ */
/* 公共契约                                                            */
/* ------------------------------------------------------------------ */

/**
 * 期间利润表。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{from:string, to:string}} range `YYYY-MM-DD` 闭区间
 * @returns {{
 *   from:string, to:string,
 *   revenue_cents:number, revenue_by_kind:{service:number,room:number,product:number},
 *   cogs_cents:number, game_amortization_cents:number, gross_profit_cents:number,
 *   console_depreciation_cents:number, expense_cents:number, operating_profit_cents:number,
 *   gross_margin:number, operating_margin:number,
 *   days:Array<{date:string, revenue_cents:number, cogs_cents:number,
 *               game_amortization_cents:number, console_depreciation_cents:number,
 *               expense_cents:number, operating_profit_cents:number}>
 * }}
 */
export function profitReport(db, { from, to } = {}) {
  const range = validateRange(from, to);
  const dates = businessDays(range.from, range.to);
  const dayIndex = new Map(dates.map((date, index) => [date, index]));
  const days = dates.map((date) => ({
    date,
    revenue_cents: 0,
    cogs_cents: 0,
    game_amortization_cents: 0,
    console_depreciation_cents: 0,
    expense_cents: 0,
    operating_profit_cents: 0,
  }));

  // 收入：结算日落在区间内的 SETTLED 订单（储值充值没有订单，天然不计）。
  const revenueRows = db
    .prepare(
      `SELECT business_date AS date, COALESCE(SUM(total_cents), 0) AS amount_cents
         FROM orders
        WHERE status = 'SETTLED' AND business_date >= ? AND business_date <= ?
        GROUP BY business_date`,
    )
    .all(range.from, range.to);
  for (const row of revenueRows) {
    const day = days[dayIndex.get(row.date)];
    if (day) day.revenue_cents = toCents(row.amount_cents);
  }

  // 收入构成：未取消明细按 kind 汇总（折前口径，不摊回折扣）。
  const kindRows = db
    .prepare(
      `SELECT l.kind AS kind, COALESCE(SUM(l.amount_cents), 0) AS amount_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
        WHERE o.status = 'SETTLED' AND o.business_date >= ? AND o.business_date <= ?
          AND l.status <> 'CANCELLED'
        GROUP BY l.kind`,
    )
    .all(range.from, range.to);
  const revenueByKind = { service: 0, room: 0, product: 0 };
  for (const row of kindRows) {
    const field = KIND_FIELD[row.kind];
    if (field) revenueByKind[field] += toCents(row.amount_cents);
  }

  // 商品销售成本：PRODUCT 行 unit_cost_cents × quantity（销售时快照）。
  const cogsRows = db
    .prepare(
      `SELECT o.business_date AS date,
              COALESCE(SUM(l.unit_cost_cents * l.quantity), 0) AS amount_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
        WHERE o.status = 'SETTLED' AND o.business_date >= ? AND o.business_date <= ?
          AND l.kind = 'PRODUCT' AND l.status <> 'CANCELLED'
        GROUP BY o.business_date`,
    )
    .all(range.from, range.to);
  for (const row of cogsRows) {
    const day = days[dayIndex.get(row.date)];
    if (day) day.cogs_cents = toCents(row.amount_cents);
  }

  // 运营费用。
  const expenseRows = db
    .prepare(
      `SELECT expense_date AS date, COALESCE(SUM(amount_cents), 0) AS amount_cents
         FROM expense
        WHERE expense_date >= ? AND expense_date <= ?
        GROUP BY expense_date`,
    )
    .all(range.from, range.to);
  for (const row of expenseRows) {
    const day = days[dayIndex.get(row.date)];
    if (day) day.expense_cents = toCents(row.amount_cents);
  }

  // 折旧 / 摊销：逐项计算区间金额，并按天累加到 days。
  const months = monthsOfRange(range.from, range.to);
  for (const schedule of consoleSchedules(db, months)) {
    for (const entry of schedule.daily) {
      const day = days[dayIndex.get(entry.date)];
      if (day) day.console_depreciation_cents += entry.cents;
    }
  }
  for (const schedule of gameSchedules(db, months)) {
    for (const entry of schedule.daily) {
      const day = days[dayIndex.get(entry.date)];
      if (day) day.game_amortization_cents += entry.cents;
    }
  }

  // 汇总值 = 各日之和（单一口径）。
  let revenueCents = 0;
  let cogsCents = 0;
  let gameAmortizationCents = 0;
  let consoleDepreciationCents = 0;
  let expenseCents = 0;
  let operatingProfitCents = 0;
  for (const day of days) {
    day.operating_profit_cents =
      day.revenue_cents -
      day.cogs_cents -
      day.game_amortization_cents -
      day.console_depreciation_cents -
      day.expense_cents;
    revenueCents += day.revenue_cents;
    cogsCents += day.cogs_cents;
    gameAmortizationCents += day.game_amortization_cents;
    consoleDepreciationCents += day.console_depreciation_cents;
    expenseCents += day.expense_cents;
    operatingProfitCents += day.operating_profit_cents;
  }
  const grossProfitCents = revenueCents - cogsCents - gameAmortizationCents;

  return {
    from: range.from,
    to: range.to,
    revenue_cents: revenueCents,
    revenue_by_kind: revenueByKind,
    cogs_cents: cogsCents,
    game_amortization_cents: gameAmortizationCents,
    gross_profit_cents: grossProfitCents,
    console_depreciation_cents: consoleDepreciationCents,
    expense_cents: expenseCents,
    operating_profit_cents: operatingProfitCents,
    gross_margin: ratio(grossProfitCents, revenueCents),
    operating_margin: ratio(operatingProfitCents, revenueCents),
    days,
  };
}

/**
 * 成本明细：主机折旧、游戏摊销、商品销售成本、运营费用。
 * 只列金额 > 0 或折旧/摊销窗口与区间有交集的项。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{from:string, to:string}} range `YYYY-MM-DD` 闭区间
 * @returns {{
 *   from:string, to:string,
 *   consoles:Array<{id:string, code:string, model:string, purchase_price_cents:number,
 *                   residual_cents:number, depreciation_months:number,
 *                   monthly_depreciation_cents:number, amount_cents:number}>,
 *   games:Array<{game_id:string, title:string, edition:string, cost_cents:number,
 *                amortize_months:number, monthly_amortization_cents:number, amount_cents:number}>,
 *   product_cogs:Array<{product_id:string, name:string, quantity:number, cost_cents:number}>,
 *   expenses:Array<{id:string, expense_date:string, category:string,
 *                   amount_cents:number, note:string}>
 * }}
 */
export function costDetail(db, { from, to } = {}) {
  const range = validateRange(from, to);
  const months = monthsOfRange(range.from, range.to);

  const consoles = consoleSchedules(db, months)
    .filter((schedule) => schedule.intersects)
    .map((schedule) => ({
      id: schedule.console.id,
      code: schedule.console.code,
      model: schedule.console.model,
      purchase_price_cents: schedule.console.purchase_price_cents,
      residual_cents: schedule.console.residual_cents,
      depreciation_months: schedule.console.depreciation_months,
      monthly_depreciation_cents: schedule.monthlyCents,
      amount_cents: schedule.amountCents,
    }));

  const games = gameSchedules(db, months)
    .filter((schedule) => schedule.intersects)
    .map((schedule) => ({
      game_id: schedule.stock.game_id,
      title: schedule.stock.title,
      edition: schedule.stock.edition,
      cost_cents: schedule.stock.cost_cents,
      amortize_months: schedule.stock.amortize_months,
      monthly_amortization_cents: schedule.monthlyCents,
      amount_cents: schedule.amountCents,
    }));

  const productCogs = db
    .prepare(
      `SELECT l.product_id AS product_id, p.name AS name,
              COALESCE(SUM(l.quantity), 0) AS quantity,
              COALESCE(SUM(l.unit_cost_cents * l.quantity), 0) AS cost_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
         LEFT JOIN product p ON p.id = l.product_id
        WHERE o.status = 'SETTLED' AND o.business_date >= ? AND o.business_date <= ?
          AND l.kind = 'PRODUCT' AND l.status <> 'CANCELLED'
          AND l.product_id IS NOT NULL
        GROUP BY l.product_id, p.name
        ORDER BY p.name, l.product_id`,
    )
    .all(range.from, range.to)
    .map((row) => ({
      product_id: row.product_id,
      name: row.name ?? '',
      quantity: Number(row.quantity),
      cost_cents: toCents(row.cost_cents),
    }));

  const expenses = db
    .prepare(
      `SELECT id, expense_date, category, amount_cents, note
         FROM expense
        WHERE expense_date >= ? AND expense_date <= ?
        ORDER BY expense_date, created_at, id`,
    )
    .all(range.from, range.to)
    .map((row) => ({
      id: row.id,
      expense_date: row.expense_date,
      category: row.category,
      amount_cents: toCents(row.amount_cents),
      note: row.note,
    }));

  return {
    from: range.from,
    to: range.to,
    consoles,
    games,
    product_cogs: productCogs,
    expenses,
  };
}

/**
 * 日结报表（交班/营业记录用）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{date:string}} input 营业日 `YYYY-MM-DD`
 * @returns {{
 *   date:string, orders:number, revenue_cents:number,
 *   revenue_by_kind:{service:number,room:number,product:number},
 *   revenue_by_payment:Record<'CASH'|'WECHAT'|'ALIPAY'|'STORED_VALUE'|'OTHER', number>,
 *   service_hours:number,
 *   product_sales:Array<{name:string, quantity:number, amount_cents:number, cost_cents:number}>,
 *   cash_expected_cents:number, member_consumption_cents:number
 * }}
 */
export function dailyReport(db, { date } = {}) {
  const day = dateStr(date, { name: 'date' });

  const orderRow = db
    .prepare(
      `SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents), 0) AS revenue_cents
         FROM orders
        WHERE status = 'SETTLED' AND business_date = ?`,
    )
    .get(day);

  const kindRows = db
    .prepare(
      `SELECT l.kind AS kind, COALESCE(SUM(l.amount_cents), 0) AS amount_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
        WHERE o.status = 'SETTLED' AND o.business_date = ?
          AND l.status <> 'CANCELLED'
        GROUP BY l.kind`,
    )
    .all(day);
  const revenueByKind = { service: 0, room: 0, product: 0 };
  for (const row of kindRows) {
    const field = KIND_FIELD[row.kind];
    if (field) revenueByKind[field] += toCents(row.amount_cents);
  }

  // 收入按支付方式：用订单应收 total_cents 归集，保证 Σ = revenue_cents。
  const paymentRows = db
    .prepare(
      `SELECT payment_method, COALESCE(SUM(total_cents), 0) AS amount_cents
         FROM orders
        WHERE status = 'SETTLED' AND business_date = ? AND payment_method IS NOT NULL
        GROUP BY payment_method`,
    )
    .all(day);
  const revenueByPayment = {};
  for (const method of PAYMENT_METHODS) revenueByPayment[method] = 0;
  for (const row of paymentRows) {
    if (Object.hasOwn(revenueByPayment, row.payment_method)) {
      revenueByPayment[row.payment_method] = toCents(row.amount_cents);
    }
  }

  const serviceRow = db
    .prepare(
      `SELECT COALESCE(SUM(l.billed_minutes), 0) AS billed_minutes
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
        WHERE o.status = 'SETTLED' AND o.business_date = ?
          AND l.kind = 'SERVICE' AND l.status <> 'CANCELLED'`,
    )
    .get(day);

  const productSales = db
    .prepare(
      `SELECT p.name AS name,
              COALESCE(SUM(l.quantity), 0) AS quantity,
              COALESCE(SUM(l.amount_cents), 0) AS amount_cents,
              COALESCE(SUM(l.unit_cost_cents * l.quantity), 0) AS cost_cents
         FROM orders o
         JOIN order_lines l ON l.order_id = o.id
         LEFT JOIN product p ON p.id = l.product_id
        WHERE o.status = 'SETTLED' AND o.business_date = ?
          AND l.kind = 'PRODUCT' AND l.status <> 'CANCELLED'
          AND l.product_id IS NOT NULL
        GROUP BY l.product_id, p.name
        ORDER BY p.name, l.product_id`,
    )
    .all(day)
    .map((row) => ({
      name: row.name ?? '',
      quantity: Number(row.quantity),
      amount_cents: toCents(row.amount_cents),
      cost_cents: toCents(row.cost_cents),
    }));

  // 交班用：当日 CASH 结算单的实收（paid_cents）合计。
  const cashRow = db
    .prepare(
      `SELECT COALESCE(SUM(paid_cents), 0) AS paid_cents
         FROM orders
        WHERE status = 'SETTLED' AND business_date = ? AND payment_method = 'CASH'`,
    )
    .get(day);

  const memberRow = db
    .prepare(
      `SELECT COALESCE(SUM(total_cents), 0) AS total_cents
         FROM orders
        WHERE status = 'SETTLED' AND business_date = ? AND member_id IS NOT NULL`,
    )
    .get(day);

  const serviceMinutes = Number(serviceRow.billed_minutes);
  return {
    date: day,
    orders: Number(orderRow.orders),
    revenue_cents: toCents(orderRow.revenue_cents),
    revenue_by_kind: revenueByKind,
    revenue_by_payment: revenueByPayment,
    service_hours: Math.round((serviceMinutes / MINUTES_PER_HOUR) * 100) / 100,
    product_sales: productSales,
    cash_expected_cents: toCents(cashRow.paid_cents),
    member_consumption_cents: toCents(memberRow.total_cents),
  };
}
