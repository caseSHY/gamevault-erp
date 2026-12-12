/**
 * 端到端验收（REQ-001 §10 / spec §6）：
 * - E2E-1 单服务 91 分钟 + 加量手柄 + 商品 = 14500 分，quote 与 settle 一致
 * - E2E-2 双服务 + 房费 + 2 商品 = 41000 分
 * - E2E-3 实体库存 3→2→3；未绑定账号的数字游戏 409 E_GAME_NOT_PLAYABLE
 * - E2E-4 充值不计收入；储值消费 3000 后收入 3000、余额 7000、经营利润 −4000
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { businessDate, monthRange } from '../../server/lib/time.js';
import { expectError, expectOk, startApp } from '../api/support.js';

async function createRoom(api, body = {}) {
  return expectOk(await api('/api/rooms', { method: 'POST', body: {
    name: '四人包', room_type: 'PRIVATE_4', capacity: 4, hourly_price_cents: 0, ...body,
  } }));
}

async function createService(api, body = {}) {
  return expectOk(await api('/api/services', { method: 'POST', body: {
    name: 'PS5 服务', console_type: 'PS5', play_mode: 'BOTH',
    hourly_price_cents: 6000, extra_controller_price_cents: 1000,
    included_controllers: 1, billing_policy: 'ROUND_HALF_THEN_HOUR', min_bill_minutes: 60,
    ...body,
  } }));
}

async function createProduct(api, body = {}) {
  return expectOk(await api('/api/products', { method: 'POST', body: {
    name: '可乐', category: 'DRINK', price_cents: 500, cost_cents: 200, stock_qty: 10, ...body,
  } }));
}

async function createGame(api, body = {}) {
  return expectOk(await api('/api/games', { method: 'POST', body: {
    title: '测试游戏', platform: 'PS5', ...body,
  } }));
}

test('E2E-1：91 分钟 + 加量手柄 1 个 + 商品 1 件 = 14500 分；quote/settle 一致', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api, { hourly_price_cents: 0 });
  const service = await createService(api);
  const product = await createProduct(api);

  const endAt = Date.now();
  const startAt = endAt - 91 * 60 * 1000;

  const quotePayload = {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    end_at: endAt,
    services: [{ service_id: service.id, controller_count: 1 }],
    products: [{ product_id: product.id, quantity: 1 }],
  };
  const quote = expectOk(await api('/api/quote', { method: 'POST', body: quotePayload }));
  assert.equal(quote.subtotal_cents, 14500);
  assert.equal(quote.discount_cents, 0);
  assert.equal(quote.total_cents, 14500);
  const quoteService = quote.lines.find((line) => line.kind === 'SERVICE');
  assert.equal(quoteService.duration_minutes, 91);
  assert.equal(quoteService.billed_minutes, 120);
  assert.equal(quoteService.amount_cents, 14000); // 6000×2h + 1000×2h（加量 1 个手柄）

  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    operator: '店员A',
    start_at: startAt,
    services: [{ service_id: service.id, controller_count: 1 }],
    products: [{ product_id: product.id, quantity: 1 }],
  } }));
  assert.equal(order.subtotal_cents, 14500);

  const closed = expectOk(await api(`/api/orders/${order.id}/close`, {
    method: 'POST', body: { end_at: endAt },
  }));
  assert.equal(closed.subtotal_cents, 14500);
  const serviceLine = closed.lines.find((line) => line.kind === 'SERVICE');
  assert.equal(serviceLine.duration_minutes, 91);
  assert.equal(serviceLine.billed_minutes, 120);
  assert.equal(serviceLine.amount_cents, 14000);
  const productLine = closed.lines.find((line) => line.kind === 'PRODUCT');
  assert.equal(productLine.amount_cents, 500);
  assert.equal(productLine.unit_cost_cents, 200);

  const settled = expectOk(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST',
    body: { payment_method: 'CASH', paid_cents: 14500, operator: '店员A', end_at: endAt },
  }));
  assert.equal(settled.status, 'SETTLED');
  assert.equal(settled.subtotal_cents, 14500);
  assert.equal(settled.discount_cents, 0);
  assert.equal(settled.total_cents, 14500);
  assert.equal(settled.paid_cents, 14500);
  assert.equal(settled.change_cents, 0);
  assert.equal(settled.total_cents, quote.total_cents, 'quote 与 settle 金额必须一致');

  assert.equal(expectOk(await api('/api/products'))[0].stock_qty, 9);
});

test('E2E-2：2 台服务 ×2h + 房费 80 元/h ×2h + 2 瓶饮料 = 41000 分', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api, { hourly_price_cents: 8000 });
  const service = await createService(api, {
    name: 'PS5 双人', hourly_price_cents: 6000, extra_controller_price_cents: 0,
  });
  const product = await createProduct(api);

  const endAt = Date.now();
  const startAt = endAt - 120 * 60 * 1000;
  const quotePayload = {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    end_at: endAt,
    services: [{ service_id: service.id }, { service_id: service.id }],
    products: [{ product_id: product.id, quantity: 2 }],
  };

  const quote = expectOk(await api('/api/quote', { method: 'POST', body: quotePayload }));
  assert.equal(quote.subtotal_cents, 41000);
  assert.equal(quote.total_cents, 41000);
  assert.equal(quote.lines.filter((line) => line.kind === 'SERVICE').length, 2);
  assert.equal(quote.lines.find((line) => line.kind === 'ROOM').amount_cents, 16000);
  assert.equal(quote.lines.find((line) => line.kind === 'PRODUCT').amount_cents, 1000);
  for (const line of quote.lines.filter((item) => item.kind === 'SERVICE')) {
    assert.equal(line.billed_minutes, 120);
    assert.equal(line.amount_cents, 12000);
  }

  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    operator: '店员B',
    start_at: startAt,
    services: [{ service_id: service.id }, { service_id: service.id }],
    products: [{ product_id: product.id, quantity: 2 }],
  } }));
  const settled = expectOk(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST',
    body: { payment_method: 'CASH', paid_cents: 41000, operator: '店员B', end_at: endAt },
  }));

  assert.equal(settled.subtotal_cents, 41000);
  assert.equal(settled.total_cents, 41000);
  assert.equal(settled.total_cents, quote.total_cents);
  const roomLine = settled.lines.find((line) => line.kind === 'ROOM');
  assert.equal(roomLine.billed_minutes, 120);
  assert.equal(roomLine.amount_cents, 16000);
  const serviceLines = settled.lines.filter((line) => line.kind === 'SERVICE');
  assert.equal(serviceLines.length, 2);
  assert.equal(serviceLines[0].amount_cents + serviceLines[1].amount_cents, 24000);
  assert.equal(settled.lines.find((line) => line.kind === 'PRODUCT').amount_cents, 1000);
});

test('E2E-3：实体库存 3→开台可用 2→关台 3；数字游戏未绑定账号 409', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const discService = await createService(api, { name: '光驱服务', play_mode: 'DISC', hourly_price_cents: 0 });
  const digitalService = await createService(api, {
    name: '数字服务', play_mode: 'DIGITAL', hourly_price_cents: 0,
  });
  const physicalGame = await createGame(api, { title: '实体游戏 G' });
  const digitalGame = await createGame(api, { title: '数字游戏 H' });
  expectOk(await api('/api/game-stock', { method: 'PUT', body: {
    game_id: physicalGame.id, edition: 'PHYSICAL', total_qty: 3, cost_cents: 9000,
  } }));
  expectOk(await api('/api/game-stock', { method: 'PUT', body: {
    game_id: digitalGame.id, edition: 'DIGITAL', total_qty: 2, cost_cents: 6000,
  } }));
  const consoleRow = expectOk(await api('/api/consoles', { method: 'POST', body: {
    code: 'PS5-E2E', model: 'PS5', room_id: room.id,
  } }));

  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;
  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{ service_id: discService.id, game_id: physicalGame.id, edition: 'PHYSICAL' }],
  } }));
  const physicalStock = expectOk(await api('/api/game-stock?edition=PHYSICAL'));
  assert.equal(physicalStock[0].total_qty, 3);
  assert.equal(physicalStock[0].available_qty, 2, '开台占 1 份实体库存后可用应剩 2');

  expectOk(await api(`/api/orders/${order.id}/close`, {
    method: 'POST', body: { end_at: endAt },
  }));
  const afterClose = expectOk(await api('/api/game-stock?edition=PHYSICAL'));
  assert.equal(afterClose[0].available_qty, 3, '关台后可用库存恢复为 3');

  // 数字游戏：主机未绑定拥有该游戏授权的账号 → 409
  const digitalError = expectError(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{
      service_id: digitalService.id,
      console_id: consoleRow.id,
      game_id: digitalGame.id,
      edition: 'DIGITAL',
    }],
  } }), 409, 'E_GAME_NOT_PLAYABLE');
  assert.equal(digitalError.code, 'E_GAME_NOT_PLAYABLE');

  const digitalStock = expectOk(await api('/api/game-stock?edition=DIGITAL'));
  assert.equal(digitalStock[0].available_qty, 2, '失败的开台不得占用/改变数字库存');
  const allOrders = expectOk(await api('/api/orders'));
  assert.equal(allOrders.total, 1, '失败的开台不得落库订单');
});

test('E2E-4：充值不计收入；储值消费 3000 → 收入 3000、余额 7000、经营利润 -4000', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const today = businessDate(Date.now());
  const month = monthRange(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const profitUrl = `/api/finance/profit?from=${month.from}&to=${month.to}`;

  const room = await createRoom(api);
  const service = await createService(api, {
    name: '储值服务', hourly_price_cents: 3000, extra_controller_price_cents: 0, min_bill_minutes: 60,
  });
  const member = expectOk(await api('/api/members', { method: 'POST', body: {
    name: '储值会员', phone: '13700000001', level: 'NORMAL', discount_permille: 1000,
  } }));

  assert.equal(expectOk(await api(profitUrl)).revenue_cents, 0);
  const recharge = expectOk(await api(`/api/members/${member.id}/recharge`, {
    method: 'POST', body: { amount_cents: 10000, method: 'CASH', note: '充值 100 元' },
  }));
  assert.equal(recharge.member.balance_cents, 10000);
  assert.equal(expectOk(await api(profitUrl)).revenue_cents, 0, '充值不得计入收入');

  // 折旧：72000 分 / 36 月 = 2000 分/月
  expectOk(await api('/api/consoles', { method: 'POST', body: {
    code: 'PS5-DEP', model: 'PS5', room_id: room.id,
    purchase_price_cents: 72000, purchase_date: today, depreciation_months: 36, residual_cents: 0,
  } }));

  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;
  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    member_id: member.id,
    adult_confirmed: true,
    operator: '店长',
    start_at: startAt,
    services: [{ service_id: service.id }],
  } }));
  const settled = expectOk(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST',
    body: {
      payment_method: 'STORED_VALUE',
      member_id: member.id,
      operator: '店长',
      end_at: endAt,
    },
  }));
  assert.equal(settled.total_cents, 3000);
  assert.equal(settled.payment_method, 'STORED_VALUE');
  assert.equal(settled.change_cents, 0);
  assert.equal(settled.member_balance_cents, 7000);

  const afterMember = expectOk(await api(`/api/members/${member.id}`));
  assert.equal(afterMember.balance_cents, 7000);
  assert.equal(afterMember.total_recharge_cents, 10000);
  assert.equal(afterMember.total_spent_cents, 3000);

  const txns = expectOk(await api(`/api/members/${member.id}/transactions`));
  assert.equal(txns.length, 2);
  assert.equal(txns[0].kind, 'CONSUME');
  assert.equal(txns[0].amount_cents, 3000);
  assert.equal(txns[0].order_id, order.id);
  assert.equal(txns[1].kind, 'RECHARGE');

  expectOk(await api('/api/expenses', { method: 'POST', body: {
    expense_date: today, category: 'RENT', amount_cents: 5000, note: '当月房租',
  } }));

  const profit = expectOk(await api(profitUrl));
  assert.equal(profit.revenue_cents, 3000);
  assert.equal(profit.cogs_cents, 0);
  assert.equal(profit.game_amortization_cents, 0);
  assert.equal(profit.gross_profit_cents, 3000);
  assert.equal(profit.console_depreciation_cents, 2000);
  assert.equal(profit.expense_cents, 5000);
  assert.equal(profit.operating_profit_cents, -4000);

  const daily = expectOk(await api(`/api/finance/daily?date=${businessDate(Date.now())}`));
  assert.equal(daily.revenue_cents, 3000);
  assert.equal(daily.revenue_by_payment.STORED_VALUE, 3000);
  assert.equal(daily.revenue_by_payment.CASH, 0);
  assert.equal(daily.orders, 1);
});
