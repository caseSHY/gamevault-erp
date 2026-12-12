/**
 * gamevault.orders — 商单生命周期、库存同步与不带副作用的报价。
 *
 * 契约：`refs/dsh/specs/gamevault.orders/1`。
 * 关键不变量：
 * - 每个写函数一个 `withTransaction`；repo 内部事务由 core 的 SAVEPOINT 支持；
 * - 开台/关台/取消与库存、主机状态、订单行状态在同一事务；
 * - 单价快照写入明细行，后续改主数据不影响历史行金额；
 * - 金额只用整数分，时间只用 epoch 毫秒，返回值必须可 JSON 序列化。
 */
import { nowMs, withTransaction } from '../db/index.js';
import {
  createOrder as repoCreateOrder,
  createOrderLine,
  deleteOrderLine,
  getOrder,
  getOrderLines,
  getOpenLines,
  listOrders as repoListOrders,
  sumLineAmounts,
  updateOrder,
  updateOrderLine,
} from '../db/repos/order.js';
import { getRoom } from '../db/repos/room.js';
import { getService } from '../db/repos/service.js';
import { getProduct, adjustProductStock } from '../db/repos/product.js';
import { getGame } from '../db/repos/game.js';
import { addMemberTxn, getMember } from '../db/repos/member.js';
import { getStore } from '../db/repos/store.js';
import { getConsole, setConsoleStatus } from '../db/repos/console.js';
import { writeAudit } from '../db/repos/audit.js';
import {
  memberDiscount,
  quoteProductLine,
  quoteRoomLine,
  quoteServiceLine,
} from '../domain/pricing.js';
import { businessDate } from '../lib/time.js';
import { AppError, conflict, invalidState, notFound, validation } from '../lib/errors.js';
import { array, bool, int, oneOf, str } from '../lib/validate.js';
import {
  assertAvailable,
  assertPlayable,
  availableQty,
  consumeGame,
  releaseGame,
} from './inventory.js';

const PAYMENT_METHODS = Object.freeze(['CASH', 'WECHAT', 'ALIPAY', 'STORED_VALUE', 'OTHER']);
const EDITIONS = Object.freeze(['PHYSICAL', 'DIGITAL']);
const MAX_SERVICES = 10;
const MAX_PRODUCTS = 20;
const MAX_EXTRA_CONTROLLERS = 7;
const MS_PER_HOUR = 60 * 60 * 1000;
const START_AT_PAST_LIMIT_MS = 24 * MS_PER_HOUR;
const START_AT_FUTURE_LIMIT_MS = 7 * 24 * MS_PER_HOUR;
const CLOSE_END_FUTURE_TOLERANCE_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// 入参解析与主数据校验
// ---------------------------------------------------------------------------

/** 普通对象校验（数组/null 均拒绝）。 */
function requireObject(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw validation(`${field} 不合法`, { field });
  }
  return value;
}

/** 必填字符串 id。 */
function requireId(value, field) {
  return str(value, { required: true, min: 1, name: field });
}

/** 可选字符串 id（空串视为未提供）。 */
function optionalId(value, field) {
  return str(value, { name: field });
}

/** 数组入参：默认空数组，并限制最大条数。 */
function parseArrayInput(value, field, max) {
  const list = array(value, { default: [], name: field });
  if (list.length > max) {
    throw validation(`${field} 最多 ${max} 条`, { field, max, length: list.length });
  }
  return list;
}

/** 开台/加服务的操作人：1..40 个字符。 */
function parseOperator(value) {
  return str(value, { required: true, min: 1, max: 40, name: 'operator' });
}

/** 可选审计操作人（缺省由订单 operator 兜底）。 */
function parseActor(value) {
  return str(value, { max: 40, name: 'actor' });
}

/** 开始时间：默认 fallback，且必须在 [now-24h, now+7d] 内。 */
function parseStartAt(value, fallback, now) {
  const startAt = int(value, { default: fallback, name: 'start_at' });
  if (startAt < now - START_AT_PAST_LIMIT_MS || startAt > now + START_AT_FUTURE_LIMIT_MS) {
    throw validation('start_at 超出允许范围（now-24h ~ now+7d）', {
      field: 'start_at',
      start_at: startAt,
    });
  }
  return startAt;
}

/** 关台/结算结束时间：默认 now，不得晚于 now+60s。 */
function parseCloseEndAt(value, now) {
  const endAt = int(value, { default: now, name: 'end_at' });
  if (endAt > now + CLOSE_END_FUTURE_TOLERANCE_MS) {
    throw validation('end_at 不能晚于当前时间 60 秒', { field: 'end_at', end_at: endAt });
  }
  return endAt;
}

/** 当前会员的折扣千分比；无会员按 1000（不打折）。 */
function memberPermille(db, memberId) {
  if (!memberId) return 1000;
  const member = getMember(db, memberId);
  return member ? member.discount_permille : 1000;
}

function requireActiveRoom(db, roomId) {
  const room = getRoom(db, roomId);
  if (!room) throw notFound('房间不存在');
  if (room.status !== 'ACTIVE') throw invalidState(`房间「${room.name}」非启用状态`);
  return room;
}

function requireActiveService(db, serviceId) {
  const service = getService(db, serviceId);
  if (!service) throw notFound('服务不存在');
  if (service.status !== 'ACTIVE') throw invalidState(`服务「${service.name}」非启用状态`);
  return service;
}

function requireActiveProduct(db, productId) {
  const product = getProduct(db, productId);
  if (!product) throw notFound('商品不存在');
  if (product.status !== 'ACTIVE') throw invalidState(`商品「${product.name}」非启用状态`);
  return product;
}

function requireActiveGame(db, gameId) {
  const game = getGame(db, gameId);
  if (!game) throw notFound('游戏不存在');
  if (game.status !== 'ACTIVE') throw invalidState(`游戏「${game.title}」非启用状态`);
  return game;
}

function requireActiveMember(db, memberId) {
  const member = getMember(db, memberId);
  if (!member) throw notFound('会员不存在');
  if (member.status !== 'ACTIVE') throw invalidState(`会员「${member.name}」非启用状态`);
  return member;
}

function requireConsole(db, consoleId) {
  const consoleRow = getConsole(db, consoleId);
  if (!consoleRow) throw notFound('主机不存在');
  return consoleRow;
}

/** 主机必须属于订单房间，否则 E_CONFLICT。 */
function assertConsoleInRoom(consoleRow, roomId) {
  if (consoleRow.room_id !== roomId) {
    throw conflict('主机不在订单房间', {
      console_id: consoleRow.id,
      console_room_id: consoleRow.room_id,
      room_id: roomId,
    });
  }
}

/** 跨订单检查：主机已被其他未关闭明细占用 → E_CONFLICT。 */
function assertConsoleFree(db, consoleId) {
  const row = db
    .prepare(
      "SELECT id, order_id FROM order_lines WHERE console_id = ? AND status = 'OPEN' LIMIT 1",
    )
    .get(consoleId);
  if (row) {
    throw conflict('主机已被其他未关闭明细占用', {
      console_id: consoleId,
      order_id: row.order_id,
      line_id: row.id,
    });
  }
}

/** 若该主机没有其它 OPEN 明细，则恢复为空闲。 */
function releaseConsoleIfIdle(db, consoleId) {
  const row = db
    .prepare("SELECT id FROM order_lines WHERE console_id = ? AND status = 'OPEN' LIMIT 1")
    .get(consoleId);
  if (!row) setConsoleStatus(db, consoleId, 'AVAILABLE');
}

// ---------------------------------------------------------------------------
// 金额估算（OPEN 行按当前时刻；CLOSED 行用落库金额）
// ---------------------------------------------------------------------------

/**
 * 按快照单价估算某行在 endAt 时刻的金额。
 * SERVICE 的 billing_policy / min_bill_minutes 取当前 service（契约 §5 closeLine）；
 * 行上只存加量手柄数，因此以 included_controllers=0 + controller_count=加量数调用 pricing。
 */
function computeLinePreview(db, line, endAt) {
  if (line.kind === 'PRODUCT') {
    const amount = Number.isInteger(line.amount_cents) && line.amount_cents > 0
      ? line.amount_cents
      : Number(line.unit_price_cents) * Number(line.quantity);
    return { duration_minutes: 0, billed_minutes: 0, amount_cents: amount };
  }
  if (line.kind === 'ROOM') {
    return quoteRoomLine({
      room: { hourly_price_cents: line.hourly_price_cents },
      start_at: line.start_at,
      end_at: endAt,
    });
  }
  if (line.kind === 'SERVICE') {
    const service = getService(db, line.service_id);
    if (!service) throw notFound('服务不存在');
    return quoteServiceLine({
      service: {
        hourly_price_cents: line.hourly_price_cents,
        extra_controller_price_cents: line.controller_hourly_cents,
        included_controllers: 0,
        billing_policy: service.billing_policy,
        min_bill_minutes: service.min_bill_minutes,
      },
      start_at: line.start_at,
      end_at: endAt,
      controller_count: line.controller_count,
    });
  }
  throw invalidState(`未知明细类型：${String(line.kind)}`);
}

/** 行预览：CLOSED 用落库值；CANCELLED 金额为 0；OPEN 按 endAt 估算。 */
function linePreview(db, line, endAt) {
  if (line.status === 'CLOSED') {
    return {
      duration_minutes: Number(line.duration_minutes),
      billed_minutes: Number(line.billed_minutes),
      amount_cents: Number(line.amount_cents),
    };
  }
  if (line.status === 'CANCELLED') {
    return {
      duration_minutes: Number(line.duration_minutes),
      billed_minutes: Number(line.billed_minutes),
      amount_cents: 0,
    };
  }
  return computeLinePreview(db, line, endAt);
}

/** 小计 + 会员折扣（手动优惠只在结算/报价时叠加）。 */
function computeOrderAmounts(db, order, lines, now) {
  let subtotalCents = 0;
  for (const line of lines) {
    if (line.status === 'CANCELLED') continue;
    subtotalCents += linePreview(db, line, now).amount_cents;
  }
  const discountCents = memberDiscount(subtotalCents, memberPermille(db, order.member_id));
  return {
    subtotal_cents: subtotalCents,
    discount_cents: discountCents,
    total_cents: subtotalCents - discountCents,
  };
}

/** 内部金额重算：写回 orders.subtotal/discount/total。 */
function recalcOrderTotals(db, orderId) {
  const order = getOrder(db, orderId);
  if (!order) throw notFound('订单不存在');
  const totals = computeOrderAmounts(db, order, getOrderLines(db, orderId), nowMs());
  updateOrder(db, orderId, totals);
  return totals;
}

/** 明细中文描述。 */
function describeLine(db, line, preview) {
  if (line.kind === 'SERVICE') {
    const service = getService(db, line.service_id);
    let description = `${service ? service.name : '服务'} · ${preview.duration_minutes} 分钟（计费 ${preview.billed_minutes}）`;
    if (Number(line.controller_count) > 0) {
      description += `· 加手柄 ${line.controller_count}`;
    }
    return description;
  }
  if (line.kind === 'ROOM') {
    const room = getRoom(db, line.room_id);
    return `${room ? room.name : '房间'}房费 · ${preview.billed_minutes} 分钟`;
  }
  if (line.kind === 'PRODUCT') {
    const product = getProduct(db, line.product_id);
    return `${product ? product.name : '商品'} ×${line.quantity}`;
  }
  return '';
}

/** 明细行 → 对外展示结构。 */
function buildLineView(db, line, now) {
  const preview = linePreview(db, line, now);
  const service = line.service_id ? getService(db, line.service_id) : null;
  const consoleRow = line.console_id ? getConsole(db, line.console_id) : null;
  const game = line.game_id ? getGame(db, line.game_id) : null;
  const product = line.product_id ? getProduct(db, line.product_id) : null;
  return {
    ...line,
    service_name: service ? service.name : '',
    console_code: consoleRow ? consoleRow.code : '',
    game_title: game ? game.title : '',
    product_name: product ? product.name : '',
    description: describeLine(db, line, preview),
    preview_amount_cents: preview.amount_cents,
    preview_billed_minutes: preview.billed_minutes,
  };
}

// ---------------------------------------------------------------------------
// 写入辅助
// ---------------------------------------------------------------------------

function requireOpenOrder(db, orderId) {
  const order = getOrder(db, requireId(orderId, 'order_id'));
  if (!order) throw notFound('订单不存在');
  if (order.status !== 'OPEN') throw invalidState('订单已结算或已取消');
  return order;
}

function findOrderLine(db, orderId, lineId) {
  const id = requireId(lineId, 'line_id');
  const line = getOrderLines(db, orderId).find((item) => item.id === id);
  if (!line) throw notFound('订单明细不存在');
  return line;
}

/** 解析单条 service 输入（create / add / quote 共用）。 */
function parseServiceInput(db, raw, { roomId, defaultStartAt, now, checkOccupancy, label }) {
  const item = requireObject(raw, label);
  const serviceId = requireId(item.service_id, `${label}.service_id`);
  const service = requireActiveService(db, serviceId);
  const controllerCount = int(item.controller_count, {
    default: 0,
    min: 0,
    max: MAX_EXTRA_CONTROLLERS,
    name: `${label}.controller_count`,
  });
  const startAt = parseStartAt(item.start_at, defaultStartAt, now);
  const gameId = optionalId(item.game_id, `${label}.game_id`);
  const consoleId = optionalId(item.console_id, `${label}.console_id`);
  const editionRaw = item.edition;

  let consoleRow = null;
  if (consoleId !== undefined) {
    consoleRow = requireConsole(db, consoleId);
    assertConsoleInRoom(consoleRow, roomId);
  }

  let game = null;
  let edition = null;
  if (gameId !== undefined) {
    game = requireActiveGame(db, gameId);
    let editionValue = editionRaw;
    if (editionValue === undefined || editionValue === null || editionValue === '') {
      // edition 是可选字段：单一玩法可由 service.play_mode 推导；BOTH 必须显式指定。
      if (service.play_mode === 'DISC') editionValue = 'PHYSICAL';
      else if (service.play_mode === 'DIGITAL') editionValue = 'DIGITAL';
      else {
        throw validation('该服务同时支持实体/数字游戏，必须指定版本', {
          field: `${label}.edition`,
        });
      }
    }
    edition = oneOf(editionValue, EDITIONS, { name: `${label}.edition` });
    if (service.play_mode === 'DISC' && edition !== 'PHYSICAL') {
      throw validation('该服务仅支持实体游戏（DISC）', {
        field: `${label}.edition`,
        play_mode: service.play_mode,
        edition,
      });
    }
    if (service.play_mode === 'DIGITAL' && edition !== 'DIGITAL') {
      throw validation('该服务仅支持数字游戏（DIGITAL）', {
        field: `${label}.edition`,
        play_mode: service.play_mode,
        edition,
      });
    }
    if (edition === 'DIGITAL' && !consoleRow) {
      throw validation('数字游戏必须指定主机', { field: `${label}.console_id` });
    }
  } else if (editionRaw !== undefined && editionRaw !== null && editionRaw !== '') {
    throw validation('未指定游戏时不能指定游戏版本', { field: `${label}.edition` });
  }

  if (checkOccupancy && consoleRow) assertConsoleFree(db, consoleRow.id);

  return { service, console: consoleRow, game, edition, controllerCount, startAt };
}

/** 解析单条 product 输入（create / add / quote 共用）。 */
function parseProductInput(db, raw, label) {
  const item = requireObject(raw, label);
  const productId = requireId(item.product_id, `${label}.product_id`);
  const product = requireActiveProduct(db, productId);
  const quantity = int(item.quantity, {
    required: true,
    min: 1,
    max: 99,
    name: `${label}.quantity`,
  });
  return { product, quantity };
}

/** 是否收取房费：店铺启用 + 房间有房费 + 未显式关闭。 */
function shouldCollectRoomFee(store, room, collectRoomFee) {
  const enabled = store ? Number(store.room_fee_enabled) === 1 : true;
  return enabled && Number(room.hourly_price_cents) > 0 && collectRoomFee !== false;
}

/** 插入房费行（OPEN，按快照房费估算）。 */
function insertRoomFeeLine(db, order, room) {
  return createOrderLine(db, {
    order_id: order.id,
    kind: 'ROOM',
    room_id: room.id,
    start_at: order.opened_at,
    hourly_price_cents: room.hourly_price_cents,
    status: 'OPEN',
  });
}

/** 插入服务行并同步库存/主机状态（调用方保证事务与校验顺序）。 */
function insertServiceLine(db, order, parsed, actor) {
  if (parsed.game) {
    assertAvailable(db, { game_id: parsed.game.id, edition: parsed.edition });
    if (parsed.edition === 'DIGITAL') {
      assertPlayable(db, {
        console_id: parsed.console.id,
        game_id: parsed.game.id,
        edition: parsed.edition,
      });
    }
  }
  const line = createOrderLine(db, {
    order_id: order.id,
    kind: 'SERVICE',
    service_id: parsed.service.id,
    console_id: parsed.console ? parsed.console.id : null,
    game_id: parsed.game ? parsed.game.id : null,
    edition: parsed.edition,
    start_at: parsed.startAt,
    hourly_price_cents: parsed.service.hourly_price_cents,
    controller_count: parsed.controllerCount,
    controller_hourly_cents: parsed.service.extra_controller_price_cents,
    status: 'OPEN',
  });
  if (parsed.game) {
    consumeGame(db, {
      game_id: parsed.game.id,
      edition: parsed.edition,
      ref_id: line.id,
      actor,
    });
  }
  if (parsed.console) setConsoleStatus(db, parsed.console.id, 'IN_USE');
  return line;
}

/** 插入商品行（创建即 CLOSED）并扣减商品库存。 */
function insertProductLine(db, orderId, product, quantity, actor) {
  const stockQty = Number(product.stock_qty);
  if (stockQty < quantity) {
    throw new AppError('E_STOCK_INSUFFICIENT', `商品库存不足：${product.name} 剩余 ${stockQty}`, {
      product_id: product.id,
      stock_qty: stockQty,
      quantity,
    });
  }
  const quoted = quoteProductLine({ product, quantity });
  const line = createOrderLine(db, {
    order_id: orderId,
    kind: 'PRODUCT',
    product_id: product.id,
    status: 'CLOSED',
    quantity: quoted.quantity,
    unit_price_cents: quoted.unit_price_cents,
    unit_cost_cents: quoted.unit_cost_cents,
    amount_cents: quoted.amount_cents,
  });
  adjustProductStock(db, {
    product_id: product.id,
    delta: -quantity,
    reason: 'SALE',
    ref_type: 'order_line',
    ref_id: line.id,
    actor,
  });
  return line;
}

/** 关闭单条 SERVICE/ROOM 明细并释放资源（不写审计，由外层决定审计动作）。 */
function closeLineInternal(db, order, line, endAt, actor) {
  if (line.status !== 'OPEN') throw invalidState('订单明细不是 OPEN 状态');
  if (line.kind !== 'SERVICE' && line.kind !== 'ROOM') {
    throw invalidState('该类型明细不可关闭');
  }
  if (line.start_at === null || line.start_at === undefined) {
    throw invalidState('明细缺少开始时间');
  }
  if (endAt < line.start_at) {
    throw validation('end_at 不能早于明细开始时间', {
      field: 'end_at',
      line_id: line.id,
      start_at: line.start_at,
      end_at: endAt,
    });
  }
  const preview = computeLinePreview(db, line, endAt);
  const updated = updateOrderLine(db, line.id, {
    end_at: endAt,
    duration_minutes: preview.duration_minutes,
    billed_minutes: preview.billed_minutes,
    amount_cents: preview.amount_cents,
    status: 'CLOSED',
  });
  if (line.game_id) {
    releaseGame(db, {
      game_id: line.game_id,
      edition: line.edition,
      ref_id: line.id,
      actor,
    });
  }
  if (line.console_id) releaseConsoleIfIdle(db, line.console_id);
  return updated;
}

/** 报价用的虚拟库存占用检查（不落库）。 */
function reserveGameForQuote(db, game, edition, reserved) {
  const key = `${game.id}:${edition}`;
  const used = reserved.get(key) ?? 0;
  const available = availableQty(db, game.id, edition);
  if (available - used < 1) {
    throw new AppError(
      'E_STOCK_INSUFFICIENT',
      `游戏库存不足：${game.title}（${edition}）可用 ${available - used}`,
      { game_id: game.id, edition, available_qty: available, reserved: used },
    );
  }
  reserved.set(key, used + 1);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * 开台建单。
 * @returns {object} getOrderDetail 结构
 */
export function createOrder(db, input = {}) {
  return withTransaction(db, () => {
    const now = nowMs();
    const payload = input ?? {};

    const roomId = requireId(payload.room_id, 'room_id');
    const room = requireActiveRoom(db, roomId);
    const memberId = optionalId(payload.member_id, 'member_id');
    if (memberId !== undefined) requireActiveMember(db, memberId);

    const adultConfirmed = bool(payload.adult_confirmed, {
      default: false,
      name: 'adult_confirmed',
    });
    const operator = parseOperator(payload.operator);
    const customerName = str(payload.customer_name, { max: 40, name: 'customer_name' }) ?? '';
    const customerPhone = str(payload.customer_phone, { max: 20, name: 'customer_phone' }) ?? '';
    const note = str(payload.note, { max: 200, name: 'note' }) ?? '';
    const startAt = parseStartAt(payload.start_at, now, now);
    const collectRoomFee = bool(payload.collect_room_fee, {
      default: true,
      name: 'collect_room_fee',
    });

    const servicesRaw = parseArrayInput(payload.services, 'services', MAX_SERVICES);
    const productsRaw = parseArrayInput(payload.products, 'products', MAX_PRODUCTS);
    if (servicesRaw.length + productsRaw.length === 0) {
      throw validation('至少需要一条服务或商品明细', { field: 'lines' });
    }
    if (servicesRaw.length > 0 && adultConfirmed !== true) {
      throw validation('开台前必须确认已提示未成年人规则且顾客已成年', {
        field: 'adult_confirmed',
      });
    }

    const store = getStore(db);
    const order = repoCreateOrder(db, {
      room_id: room.id,
      member_id: memberId ?? null,
      customer_name: customerName,
      customer_phone: customerPhone,
      adult_confirmed: adultConfirmed,
      operator,
      note,
      opened_at: startAt,
    });

    if (shouldCollectRoomFee(store, room, collectRoomFee)) {
      insertRoomFeeLine(db, order, room);
    }

    for (let index = 0; index < servicesRaw.length; index += 1) {
      const parsed = parseServiceInput(db, servicesRaw[index], {
        roomId: room.id,
        defaultStartAt: startAt,
        now,
        checkOccupancy: true,
        label: `services[${index}]`,
      });
      insertServiceLine(db, order, parsed, operator);
    }

    for (let index = 0; index < productsRaw.length; index += 1) {
      const { product, quantity } = parseProductInput(db, productsRaw[index], `products[${index}]`);
      insertProductLine(db, order.id, product, quantity, operator);
    }

    const totals = recalcOrderTotals(db, order.id);
    writeAudit(db, {
      actor: operator,
      action: 'order.create',
      entity: 'orders',
      entity_id: order.id,
      detail: {
        order_no: order.order_no,
        room_id: room.id,
        member_id: memberId ?? null,
        subtotal_cents: totals.subtotal_cents,
        discount_cents: totals.discount_cents,
        total_cents: totals.total_cents,
      },
    });
    return getOrderDetail(db, order.id);
  });
}

/**
 * 追加服务明细（订单必须 OPEN）。
 * @returns {object} getOrderDetail 结构
 */
export function addServiceLine(db, orderId, input = {}) {
  return withTransaction(db, () => {
    const now = nowMs();
    const order = requireOpenOrder(db, orderId);
    const payload = input ?? {};
    const actor = parseActor(payload.actor) ?? order.operator;
    const parsed = parseServiceInput(db, payload, {
      roomId: order.room_id,
      defaultStartAt: now,
      now,
      checkOccupancy: true,
      label: 'service',
    });
    const line = insertServiceLine(db, order, parsed, actor);
    const totals = recalcOrderTotals(db, orderId);
    writeAudit(db, {
      actor,
      action: 'order.line.add',
      entity: 'orders',
      entity_id: order.id,
      detail: {
        line_id: line.id,
        service_id: parsed.service.id,
        console_id: parsed.console ? parsed.console.id : null,
        game_id: parsed.game ? parsed.game.id : null,
        edition: parsed.edition,
        controller_count: parsed.controllerCount,
        subtotal_cents: totals.subtotal_cents,
        total_cents: totals.total_cents,
      },
    });
    return getOrderDetail(db, order.id);
  });
}

/**
 * 追加商品明细（创建即 CLOSED，扣商品库存）。
 * @returns {object} getOrderDetail 结构
 */
export function addProductLine(db, orderId, input = {}) {
  return withTransaction(db, () => {
    const order = requireOpenOrder(db, orderId);
    const payload = input ?? {};
    const actor = parseActor(payload.actor) ?? order.operator;
    const { product, quantity } = parseProductInput(db, payload, 'product');
    const line = insertProductLine(db, order.id, product, quantity, actor);
    const totals = recalcOrderTotals(db, orderId);
    writeAudit(db, {
      actor,
      action: 'order.product.add',
      entity: 'orders',
      entity_id: order.id,
      detail: {
        line_id: line.id,
        product_id: product.id,
        quantity,
        amount_cents: line.amount_cents,
        subtotal_cents: totals.subtotal_cents,
        total_cents: totals.total_cents,
      },
    });
    return getOrderDetail(db, order.id);
  });
}

/**
 * 关闭单条 SERVICE/ROOM 明细。
 * @returns {object} getOrderDetail 结构
 */
export function closeLine(db, orderId, lineId, { end_at, actor } = {}) {
  return withTransaction(db, () => {
    const now = nowMs();
    const order = requireOpenOrder(db, orderId);
    const line = findOrderLine(db, orderId, lineId);
    const endAt = parseCloseEndAt(end_at, now);
    const actorName = parseActor(actor) ?? order.operator;
    const updated = closeLineInternal(db, order, line, endAt, actorName);
    recalcOrderTotals(db, orderId);
    writeAudit(db, {
      actor: actorName,
      action: 'order.line.close',
      entity: 'orders',
      entity_id: order.id,
      detail: {
        line_id: updated.id,
        kind: updated.kind,
        end_at: updated.end_at,
        duration_minutes: updated.duration_minutes,
        billed_minutes: updated.billed_minutes,
        amount_cents: updated.amount_cents,
      },
    });
    return getOrderDetail(db, order.id);
  });
}

/**
 * 删除未关闭明细（商品行不可删除）。
 * @returns {object} getOrderDetail 结构
 */
export function deleteLine(db, orderId, lineId, { actor } = {}) {
  return withTransaction(db, () => {
    const order = requireOpenOrder(db, orderId);
    const line = findOrderLine(db, orderId, lineId);
    if (line.kind === 'PRODUCT') {
      throw invalidState('商品明细不可删除，请取消整单');
    }
    if (line.status !== 'OPEN') throw invalidState('仅未关闭明细可删除');
    const actorName = parseActor(actor) ?? order.operator;

    if (line.game_id) {
      releaseGame(db, {
        game_id: line.game_id,
        edition: line.edition,
        ref_id: line.id,
        actor: actorName,
      });
    }
    deleteOrderLine(db, line.id);
    if (line.console_id) releaseConsoleIfIdle(db, line.console_id);
    const totals = recalcOrderTotals(db, orderId);
    writeAudit(db, {
      actor: actorName,
      action: 'order.line.delete',
      entity: 'orders',
      entity_id: order.id,
      detail: {
        line_id: line.id,
        kind: line.kind,
        service_id: line.service_id,
        console_id: line.console_id,
        game_id: line.game_id,
        edition: line.edition,
        subtotal_cents: totals.subtotal_cents,
        total_cents: totals.total_cents,
      },
    });
    return getOrderDetail(db, order.id);
  });
}

/**
 * 整单关闭：所有 OPEN 明细使用同一 end_at 关闭（订单仍保持 OPEN，等待结算/取消）。
 * @returns {object} getOrderDetail 结构
 */
export function closeOrder(db, orderId, { end_at, actor } = {}) {
  return withTransaction(db, () => {
    const now = nowMs();
    const order = requireOpenOrder(db, orderId);
    const openLines = getOpenLines(db, order.id);
    if (openLines.length === 0) throw invalidState('订单没有待关闭的明细');
    const endAt = parseCloseEndAt(end_at, now);
    const actorName = parseActor(actor) ?? order.operator;
    for (const line of openLines) closeLineInternal(db, order, line, endAt, actorName);
    const totals = recalcOrderTotals(db, orderId);
    writeAudit(db, {
      actor: actorName,
      action: 'order.close',
      entity: 'orders',
      entity_id: order.id,
      detail: {
        end_at: endAt,
        line_count: openLines.length,
        subtotal_cents: totals.subtotal_cents,
        total_cents: totals.total_cents,
      },
    });
    return getOrderDetail(db, order.id);
  });
}

/**
 * 结算：关闭所有 OPEN 明细 → 会员折扣 + 手动优惠 → 支付 → SETTLED。
 * @returns {object} getOrderDetail + change_cents + member_balance_cents?
 */
export function settleOrder(db, orderId, input = {}) {
  return withTransaction(db, () => {
    const now = nowMs();
    const order = requireOpenOrder(db, orderId);
    const payload = input ?? {};

    const paymentMethod = oneOf(payload.payment_method, PAYMENT_METHODS, {
      required: true,
      name: 'payment_method',
    });
    const operator = parseOperator(payload.operator);
    const manualDiscountCents = int(payload.manual_discount_cents, {
      default: 0,
      min: 0,
      name: 'manual_discount_cents',
    });
    const endAt = parseCloseEndAt(payload.end_at, now);

    const inputMemberId = optionalId(payload.member_id, 'member_id');
    if (order.member_id && inputMemberId && order.member_id !== inputMemberId) {
      throw conflict('订单会员与结算会员不一致', {
        order_member_id: order.member_id,
        member_id: inputMemberId,
      });
    }
    const memberId = order.member_id ?? inputMemberId ?? null;
    let member = null;
    if (memberId) member = requireActiveMember(db, memberId);

    // 1. 先关闭所有 OPEN 明细（与 closeOrder 同逻辑，同一事务）。
    for (const line of getOpenLines(db, order.id)) {
      closeLineInternal(db, order, line, endAt, operator);
    }

    // 2. 小计 = 非取消明细金额之和。
    const subtotalCents = sumLineAmounts(db, order.id);
    const memberDiscountCents = member
      ? memberDiscount(subtotalCents, member.discount_permille)
      : 0;
    if (memberDiscountCents + manualDiscountCents > subtotalCents) {
      throw validation('折扣总额不能超过小计', {
        field: 'manual_discount_cents',
        subtotal_cents: subtotalCents,
        member_discount_cents: memberDiscountCents,
        manual_discount_cents: manualDiscountCents,
      });
    }
    const discountCents = memberDiscountCents + manualDiscountCents;
    const totalCents = subtotalCents - discountCents;

    // 3. 支付。
    let paidCents;
    let changeCents;
    let memberBalanceCents;
    if (paymentMethod === 'STORED_VALUE') {
      if (!member) throw validation('储值支付必须指定会员', { field: 'member_id' });
      const txn = addMemberTxn(db, {
        member_id: member.id,
        kind: 'CONSUME',
        amount_cents: totalCents,
        order_id: order.id,
        actor: operator,
      });
      paidCents = totalCents;
      changeCents = 0;
      memberBalanceCents = txn.balance_after_cents;
    } else {
      paidCents = int(payload.paid_cents, {
        default: totalCents,
        min: 0,
        name: 'paid_cents',
      });
      if (paymentMethod === 'CASH') {
        if (paidCents < totalCents) {
          throw validation('现金实收不能小于应收', {
            field: 'paid_cents',
            paid_cents: paidCents,
            total_cents: totalCents,
          });
        }
        changeCents = paidCents - totalCents;
      } else {
        if (paidCents !== totalCents) {
          throw validation('非现金实收必须等于应收', {
            field: 'paid_cents',
            paid_cents: paidCents,
            total_cents: totalCents,
          });
        }
        changeCents = 0;
      }
    }

    // 4. 更新订单：收入确认在结算日。
    const store = getStore(db);
    const settleDay = businessDate(now, store ? store.timezone : 'Asia/Shanghai');
    updateOrder(db, order.id, {
      status: 'SETTLED',
      closed_at: now,
      settled_at: now,
      business_date: settleDay,
      subtotal_cents: subtotalCents,
      discount_cents: discountCents,
      total_cents: totalCents,
      paid_cents: paidCents,
      payment_method: paymentMethod,
      member_id: memberId,
    });
    writeAudit(db, {
      actor: operator,
      action: 'order.settle',
      entity: 'orders',
      entity_id: order.id,
      detail: {
        subtotal_cents: subtotalCents,
        member_discount_cents: memberDiscountCents,
        manual_discount_cents: manualDiscountCents,
        discount_cents: discountCents,
        total_cents: totalCents,
        paid_cents: paidCents,
        change_cents: changeCents,
        payment_method: paymentMethod,
        member_id: memberId,
      },
    });

    const detail = getOrderDetail(db, order.id);
    if (member) {
      const current = getMember(db, member.id);
      if (current) memberBalanceCents = current.balance_cents;
    }
    return memberBalanceCents === undefined
      ? { ...detail, change_cents: changeCents }
      : { ...detail, change_cents: changeCents, member_balance_cents: memberBalanceCents };
  });
}

/**
 * 取消整单：恢复游戏/主机/商品库存，明细与订单置为 CANCELLED。
 * @returns {object} getOrderDetail 结构
 */
export function cancelOrder(db, orderId, { reason, actor } = {}) {
  return withTransaction(db, () => {
    const now = nowMs();
    const order = requireOpenOrder(db, orderId);
    const reasonText = str(reason, { required: true, min: 1, max: 100, name: 'reason' });
    const actorName = parseActor(actor) ?? order.operator;
    let cancelledCount = 0;

    for (const line of getOrderLines(db, order.id)) {
      if (line.status === 'CANCELLED') continue;
      if (line.kind === 'PRODUCT') {
        adjustProductStock(db, {
          product_id: line.product_id,
          delta: Number(line.quantity),
          reason: 'CANCEL',
          ref_type: 'order_line',
          ref_id: line.id,
          actor: actorName,
        });
      } else if (line.status === 'OPEN' && line.game_id) {
        releaseGame(db, {
          game_id: line.game_id,
          edition: line.edition,
          ref_id: line.id,
          actor: actorName,
        });
      }
      updateOrderLine(db, line.id, { status: 'CANCELLED' });
      if (line.console_id) releaseConsoleIfIdle(db, line.console_id);
      cancelledCount += 1;
    }

    updateOrder(db, order.id, { status: 'CANCELLED', closed_at: now });
    writeAudit(db, {
      actor: actorName,
      action: 'order.cancel',
      entity: 'orders',
      entity_id: order.id,
      detail: { reason: reasonText, line_count: cancelledCount },
    });
    return getOrderDetail(db, order.id);
  });
}

/**
 * 订单详情：order 行 + room_name/member_name/lines/estimate。
 * estimate 按当前时刻重算，不落库；OPEN 单的数字是估算值。
 * @returns {object}
 */
export function getOrderDetail(db, orderId) {
  const order = getOrder(db, requireId(orderId, 'order_id'));
  if (!order) throw notFound('订单不存在');
  const now = nowMs();
  const room = getRoom(db, order.room_id);
  const member = order.member_id ? getMember(db, order.member_id) : null;
  const lines = getOrderLines(db, order.id).map((line) => buildLineView(db, line, now));

  let subtotalCents = 0;
  for (const line of lines) {
    if (line.status === 'CANCELLED') continue;
    subtotalCents += line.preview_amount_cents;
  }
  const discountCents = memberDiscount(
    subtotalCents,
    member ? member.discount_permille : 1000,
  );
  return {
    ...order,
    room_name: room ? room.name : '',
    member_name: member ? member.name : '',
    lines,
    estimate: {
      subtotal_cents: subtotalCents,
      discount_cents: discountCents,
      total_cents: subtotalCents - discountCents,
    },
  };
}

/**
 * 订单列表：透传 core listOrders，并补 room_name。
 * @returns {{items:object[], total:number, limit:number, offset:number}}
 */
export function listOrders(db, filters = {}) {
  const payload = filters ?? {};
  const limit = normalizeLimit(payload.limit);
  const offset = normalizeOffset(payload.offset);
  const result = repoListOrders(db, { ...payload, limit, offset });
  const roomCache = new Map();
  const items = result.items.map((order) => {
    let room = roomCache.get(order.room_id);
    if (room === undefined) {
      room = getRoom(db, order.room_id);
      roomCache.set(order.room_id, room);
    }
    return { ...order, room_name: room ? room.name : '' };
  });
  return { items, total: result.total, limit, offset };
}

function normalizeLimit(value) {
  if (value === undefined || value === null || value === '') return 100;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return 100;
  return Math.min(parsed, 500);
}

function normalizeOffset(value) {
  if (value === undefined || value === null || value === '') return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return 0;
  return parsed;
}

/**
 * 不带副作用的报价：不写库、不占资源；除“主机已被占用”外校验规则同 create。
 * 允许 end_at 作为预览结束时间。
 * @returns {{subtotal_cents:number, discount_cents:number, total_cents:number,
 *            member_discount_cents:number, lines:object[], adult_confirmed_required:boolean}}
 */
export function quote(db, input = {}) {
  const payload = input ?? {};
  const now = nowMs();

  const roomId = requireId(payload.room_id, 'room_id');
  const room = requireActiveRoom(db, roomId);
  const memberId = optionalId(payload.member_id, 'member_id');
  const member = memberId !== undefined ? requireActiveMember(db, memberId) : null;

  const servicesRaw = parseArrayInput(payload.services, 'services', MAX_SERVICES);
  const productsRaw = parseArrayInput(payload.products, 'products', MAX_PRODUCTS);
  if (servicesRaw.length + productsRaw.length === 0) {
    throw validation('至少需要一条服务或商品明细', { field: 'lines' });
  }
  const adultConfirmed = bool(payload.adult_confirmed, {
    default: false,
    name: 'adult_confirmed',
  });
  if (servicesRaw.length > 0 && adultConfirmed !== true) {
    throw validation('开台前必须确认已提示未成年人规则且顾客已成年', {
      field: 'adult_confirmed',
    });
  }

  const startAt = parseStartAt(payload.start_at, now, now);
  const endAt = int(payload.end_at, { default: now, name: 'end_at' });
  const collectRoomFee = bool(payload.collect_room_fee, {
    default: true,
    name: 'collect_room_fee',
  });
  const manualDiscountCents = int(payload.manual_discount_cents, {
    default: 0,
    min: 0,
    name: 'manual_discount_cents',
  });
  const store = getStore(db);

  const lines = [];
  const reservedGames = new Map();
  const reservedProducts = new Map();
  const reservedConsoles = new Set();

  if (shouldCollectRoomFee(store, room, collectRoomFee)) {
    const virtual = {
      kind: 'ROOM',
      room_id: room.id,
      start_at: startAt,
      hourly_price_cents: room.hourly_price_cents,
    };
    const preview = computeLinePreview(db, virtual, endAt);
    lines.push({
      kind: 'ROOM',
      description: describeLine(db, virtual, preview),
      start_at: startAt,
      end_at: endAt,
      duration_minutes: preview.duration_minutes,
      billed_minutes: preview.billed_minutes,
      amount_cents: preview.amount_cents,
    });
  }

  for (let index = 0; index < servicesRaw.length; index += 1) {
    const parsed = parseServiceInput(db, servicesRaw[index], {
      roomId: room.id,
      defaultStartAt: startAt,
      now,
      checkOccupancy: false,
      label: `services[${index}]`,
    });
    if (parsed.console) {
      if (reservedConsoles.has(parsed.console.id)) {
        throw conflict('同一主机不能在一张单内重复开台', {
          console_id: parsed.console.id,
        });
      }
      reservedConsoles.add(parsed.console.id);
    }
    if (parsed.game) {
      reserveGameForQuote(db, parsed.game, parsed.edition, reservedGames);
      if (parsed.edition === 'DIGITAL') {
        assertPlayable(db, {
          console_id: parsed.console.id,
          game_id: parsed.game.id,
          edition: parsed.edition,
        });
      }
    }
    const virtual = {
      kind: 'SERVICE',
      service_id: parsed.service.id,
      console_id: parsed.console ? parsed.console.id : null,
      game_id: parsed.game ? parsed.game.id : null,
      edition: parsed.edition,
      start_at: parsed.startAt,
      hourly_price_cents: parsed.service.hourly_price_cents,
      controller_count: parsed.controllerCount,
      controller_hourly_cents: parsed.service.extra_controller_price_cents,
    };
    const preview = computeLinePreview(db, virtual, endAt);
    lines.push({
      kind: 'SERVICE',
      description: describeLine(db, virtual, preview),
      start_at: parsed.startAt,
      end_at: endAt,
      duration_minutes: preview.duration_minutes,
      billed_minutes: preview.billed_minutes,
      amount_cents: preview.amount_cents,
    });
  }

  for (let index = 0; index < productsRaw.length; index += 1) {
    const { product, quantity } = parseProductInput(db, productsRaw[index], `products[${index}]`);
    const used = reservedProducts.get(product.id) ?? 0;
    const stockQty = Number(product.stock_qty);
    if (stockQty - used < quantity) {
      throw new AppError('E_STOCK_INSUFFICIENT', `商品库存不足：${product.name} 剩余 ${stockQty - used}`, {
        product_id: product.id,
        stock_qty: stockQty,
        reserved: used,
        quantity,
      });
    }
    reservedProducts.set(product.id, used + quantity);
    const quoted = quoteProductLine({ product, quantity });
    lines.push({
      kind: 'PRODUCT',
      description: `${product.name} ×${quantity}`,
      start_at: null,
      end_at: null,
      duration_minutes: 0,
      billed_minutes: 0,
      amount_cents: quoted.amount_cents,
    });
  }

  const subtotalCents = lines.reduce((sum, line) => sum + line.amount_cents, 0);
  const memberDiscountCents = member
    ? memberDiscount(subtotalCents, member.discount_permille)
    : 0;
  if (memberDiscountCents + manualDiscountCents > subtotalCents) {
    throw validation('折扣总额不能超过小计', {
      field: 'manual_discount_cents',
      subtotal_cents: subtotalCents,
      member_discount_cents: memberDiscountCents,
      manual_discount_cents: manualDiscountCents,
    });
  }
  const discountCents = memberDiscountCents + manualDiscountCents;
  return {
    subtotal_cents: subtotalCents,
    discount_cents: discountCents,
    total_cents: subtotalCents - discountCents,
    member_discount_cents: memberDiscountCents,
    lines,
    adult_confirmed_required: true,
  };
}
