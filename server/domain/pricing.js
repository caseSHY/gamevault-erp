/**
 * GameVault 计费引擎 —— 纯函数实现（gamevault.pricing@1）。
 *
 * 契约：`refs/dsh/specs/gamevault.pricing/1`，规则与 `docs/REQ-001.md` §5 PR-1..6 一致。
 * 约束：
 * - 无 IO、无 Date.now、无随机、无 DB、无第三方依赖；
 * - 金额只用整数“分”计算，`Math.round` 前先做乘法（先乘后除）；
 * - 只读取入参声明字段，不修改入参；
 * - 非法输入（NaN / 负数 / 非整数 / 缺字段 / 未知策略）抛 TypeError，消息含字段名。
 *
 * 与 spec 的已知冲突（不在本文件擅自改契约，见 CCR refs/dsh/ccr/gamevault.pricing/1）：
 * 1) spec 边界表中 “90 分钟” 单元格写作 120，但 PR-2 公式 `r=30 → 60h+30` 给出 90；
 * 2) spec 金额例 `controller_count=2, included=1, extra=1000, billed=90 → 1000`，
 *    但 PR-4 手柄费公式 `max(0,2-1) × Math.round(1000×90/60)` = 1500。
 * 本实现以 PR-2 / PR-4 的公式为唯一权威（docs/REQ-001.md §5、ARCH §4.3、W-03 一致）。
 */

export const BILLING_POLICIES = ['ROUND_HALF_THEN_HOUR', 'ROUND_UP_HOUR', 'EXACT_MINUTE'];

const DEFAULT_POLICY = 'ROUND_HALF_THEN_HOUR';
const MS_PER_MINUTE = 60000;
const MINUTES_PER_HOUR = 60;
const PERMILLE_BASE = 1000;

/**
 * 抛出含字段名的 TypeError。
 * @param {string} field 字段名（可含路径，如 lines[0].amount_cents）。
 * @param {string} detail 中文原因。
 * @returns {never}
 */
function failType(field, detail) {
  throw new TypeError(`${field} ${detail}`);
}

/**
 * 校验“非负整数”（金额分 / 计数 / 时间戳）。NaN、±Infinity、小数、负数、非 number 均拒绝。
 * @param {unknown} value
 * @param {string} field
 * @returns {number}
 */
function requireNonNegativeInteger(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    failType(field, '必须是非负整数');
  }
  return value;
}

/**
 * 校验策略枚举，未知策略抛 TypeError。
 * @param {unknown} policy
 * @param {string} field
 * @returns {string}
 */
function requirePolicy(policy, field) {
  if (typeof policy !== 'string' || !BILLING_POLICIES.includes(policy)) {
    failType(field, `未知: ${String(policy)}（允许 ${BILLING_POLICIES.join(' / ')}）`);
  }
  return policy;
}

/**
 * 校验行对象（允许含多余字段，仅要求非 null 的普通对象）。
 * @param {unknown} value
 * @param {string} field
 * @returns {Record<string, unknown>}
 */
function requireObject(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    failType(field, '必须是对象');
  }
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * 按策略把时长（分钟）换算成计费分钟。
 * @param {number} duration 非负整分钟。
 * @param {string} policy 已校验策略。
 * @returns {number}
 */
function computeBilledMinutes(duration, policy) {
  if (duration === 0) return 0;
  if (policy === 'ROUND_UP_HOUR') {
    return Math.ceil(duration / MINUTES_PER_HOUR) * MINUTES_PER_HOUR;
  }
  if (policy === 'EXACT_MINUTE') {
    return duration;
  }
  // ROUND_HALF_THEN_HOUR：整点按整点；余数 ≤30 按半小时；余数 >30 进一小时。
  const hours = Math.floor(duration / MINUTES_PER_HOUR);
  const remainder = duration % MINUTES_PER_HOUR;
  if (remainder === 0) return hours * MINUTES_PER_HOUR;
  if (remainder <= 30) return hours * MINUTES_PER_HOUR + 30;
  return (hours + 1) * MINUTES_PER_HOUR;
}

/**
 * 按 PR-1/PR-2/PR-3 计算时长与计费分钟。
 *
 * @param {object} input
 * @param {number} input.start_at 开始时间（epoch 毫秒，非负整数）。
 * @param {number} input.end_at 结束时间（epoch 毫秒，非负整数）。
 * @param {'ROUND_HALF_THEN_HOUR'|'ROUND_UP_HOUR'|'EXACT_MINUTE'} [input.policy='ROUND_HALF_THEN_HOUR']
 * @param {number} [input.min_bill_minutes=0] 最低计费分钟（非负整数）。
 * @returns {{ duration_minutes: number, billed_minutes: number }}
 */
export function billMinutes({
  start_at,
  end_at,
  policy = DEFAULT_POLICY,
  min_bill_minutes = 0,
} = {}) {
  requireNonNegativeInteger(start_at, 'start_at');
  requireNonNegativeInteger(end_at, 'end_at');
  requirePolicy(policy, 'policy');
  requireNonNegativeInteger(min_bill_minutes, 'min_bill_minutes');

  const elapsedMs = end_at - start_at;
  const duration_minutes = Math.max(0, Math.floor(elapsedMs / MS_PER_MINUTE));
  const computed = computeBilledMinutes(duration_minutes, policy);
  // PR-3：仅当 duration>0 时应用最低计费；duration=0 → billed=0。
  const billed_minutes = duration_minutes > 0 ? Math.max(computed, min_bill_minutes) : 0;
  return { duration_minutes, billed_minutes };
}

/**
 * 服务行报价（主机时长 + 加手柄），时间费与手柄费分别四舍五入到分。
 *
 * @param {object} input
 * @param {{ hourly_price_cents: number, extra_controller_price_cents: number,
 *           included_controllers: number, billing_policy: string, min_bill_minutes: number }} input.service
 * @param {number} input.start_at epoch 毫秒。
 * @param {number} input.end_at epoch 毫秒。
 * @param {number} input.controller_count 使用手柄总数（非负整数）。
 * @returns {{ duration_minutes: number, billed_minutes: number, time_amount_cents: number,
 *             controller_amount_cents: number, amount_cents: number }}
 */
export function quoteServiceLine({ service, start_at, end_at, controller_count } = {}) {
  requireObject(service, 'service');
  const hourlyPriceCents = requireNonNegativeInteger(service.hourly_price_cents, 'hourly_price_cents');
  const extraControllerPriceCents = requireNonNegativeInteger(
    service.extra_controller_price_cents,
    'extra_controller_price_cents',
  );
  const includedControllers = requireNonNegativeInteger(service.included_controllers, 'included_controllers');
  const billingPolicy = requirePolicy(service.billing_policy, 'billing_policy');
  const minBillMinutes = requireNonNegativeInteger(service.min_bill_minutes, 'min_bill_minutes');
  const controllerCount = requireNonNegativeInteger(controller_count, 'controller_count');

  const { duration_minutes, billed_minutes } = billMinutes({
    start_at,
    end_at,
    policy: billingPolicy,
    min_bill_minutes: minBillMinutes,
  });

  // PR-4：先乘后除，Math.round(hourly × billed / 60)。
  const timeAmountCents = Math.round(hourlyPriceCents * billed_minutes / MINUTES_PER_HOUR);
  const paidControllers = Math.max(0, controllerCount - includedControllers);
  const controllerAmountCents = paidControllers
    * Math.round(extraControllerPriceCents * billed_minutes / MINUTES_PER_HOUR);
  const amountCents = timeAmountCents + controllerAmountCents;

  return {
    duration_minutes,
    billed_minutes,
    time_amount_cents: timeAmountCents,
    controller_amount_cents: controllerAmountCents,
    amount_cents: amountCents,
  };
}

/**
 * 房间行报价：固定 `ROUND_HALF_THEN_HOUR` + 最低 60 分钟。
 *
 * @param {object} input
 * @param {{ hourly_price_cents: number }} input.room
 * @param {number} input.start_at epoch 毫秒。
 * @param {number} input.end_at epoch 毫秒。
 * @returns {{ duration_minutes: number, billed_minutes: number, amount_cents: number }}
 */
export function quoteRoomLine({ room, start_at, end_at } = {}) {
  requireObject(room, 'room');
  const hourlyPriceCents = requireNonNegativeInteger(room.hourly_price_cents, 'hourly_price_cents');

  const { duration_minutes, billed_minutes } = billMinutes({
    start_at,
    end_at,
    policy: DEFAULT_POLICY,
    min_bill_minutes: 60,
  });
  const amountCents = Math.round(hourlyPriceCents * billed_minutes / MINUTES_PER_HOUR);
  return { duration_minutes, billed_minutes, amount_cents: amountCents };
}

/**
 * 商品行报价：单价/成本原样快照，金额 = 单价 × 数量。
 *
 * @param {object} input
 * @param {{ price_cents: number, cost_cents: number }} input.product
 * @param {number} input.quantity 非负整数。
 * @returns {{ quantity: number, unit_price_cents: number, unit_cost_cents: number, amount_cents: number }}
 */
export function quoteProductLine({ product, quantity } = {}) {
  requireObject(product, 'product');
  const priceCents = requireNonNegativeInteger(product.price_cents, 'price_cents');
  const costCents = requireNonNegativeInteger(product.cost_cents, 'cost_cents');
  const qty = requireNonNegativeInteger(quantity, 'quantity');

  return {
    quantity: qty,
    unit_price_cents: priceCents,
    unit_cost_cents: costCents,
    amount_cents: priceCents * qty,
  };
}

/**
 * 会员折扣（分）：`discount = subtotal − Math.round(subtotal × permille / 1000)`，clamp 到 [0, subtotal]。
 *
 * @param {number} subtotal_cents 小计（非负整数分）。
 * @param {number} discount_permille 折扣千分比（1000 = 不打折，950 = 95 折；非负整数）。
 * @returns {number} 折扣金额（非负整数分，≤ subtotal_cents）。
 */
export function memberDiscount(subtotal_cents, discount_permille) {
  const subtotalCents = requireNonNegativeInteger(subtotal_cents, 'subtotal_cents');
  const permille = requireNonNegativeInteger(discount_permille, 'discount_permille');

  const payableCents = Math.round(subtotalCents * permille / PERMILLE_BASE);
  const discountCents = subtotalCents - payableCents;
  return Math.max(0, Math.min(subtotalCents, discountCents));
}

/**
 * 订单合计：小计 + 会员折扣 + 手动优惠，折扣 clamp 到 [0, subtotal]。
 *
 * @param {object} input
 * @param {Array<{ amount_cents: number }>} input.lines 明细行（只读 amount_cents）。
 * @param {number} [input.member_discount_permille=1000]
 * @param {number} [input.manual_discount_cents=0]
 * @returns {{ subtotal_cents: number, discount_cents: number, total_cents: number }}
 */
export function orderTotals({
  lines,
  member_discount_permille = 1000,
  manual_discount_cents = 0,
} = {}) {
  if (!Array.isArray(lines)) failType('lines', '必须是数组');
  requireNonNegativeInteger(member_discount_permille, 'member_discount_permille');
  requireNonNegativeInteger(manual_discount_cents, 'manual_discount_cents');

  let subtotalCents = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === null || typeof line !== 'object' || Array.isArray(line)) {
      failType(`lines[${index}]`, '必须是对象');
    }
    subtotalCents += requireNonNegativeInteger(line.amount_cents, `lines[${index}].amount_cents`);
  }

  const memberDiscountCents = memberDiscount(subtotalCents, member_discount_permille);
  const rawDiscountCents = memberDiscountCents + manual_discount_cents;
  const discountCents = Math.max(0, Math.min(subtotalCents, rawDiscountCents));
  return {
    subtotal_cents: subtotalCents,
    discount_cents: discountCents,
    total_cents: subtotalCents - discountCents,
  };
}
