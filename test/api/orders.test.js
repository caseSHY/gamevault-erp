/**
 * 商单 API 测试：开台/详情/追加/删除明细/关单/结算、报价一致性、取消恢复资源、错误码、分页。
 * 计费金额的冻结口径在 test/e2e 中做端到端断言，本文件聚焦 HTTP 行为与状态机边界。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { expectError, expectOk, startApp } from './support.js';

async function createRoom(api, body = {}) {
  return expectOk(await api('/api/rooms', { method: 'POST', body: {
    name: '测试房间', room_type: 'PRIVATE_4', capacity: 4, hourly_price_cents: 0, ...body,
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
    name: '可乐', category: 'DRINK', price_cents: 500, cost_cents: 200, stock_qty: 5, ...body,
  } }));
}

async function createGame(api, body = {}) {
  return expectOk(await api('/api/games', { method: 'POST', body: {
    title: '订单游戏', platform: 'PS5', ...body,
  } }));
}

test('开台→追加→删除未关闭明细→关单→结算，金额与库存一致', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const service = await createService(api);
  const product = await createProduct(api);
  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;

  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    operator: '店员A',
    customer_name: '王先生',
    start_at: startAt,
    services: [{ service_id: service.id }],
    products: [{ product_id: product.id, quantity: 1 }],
  } }));
  assert.match(order.order_no, /^GV-\d{8}-\d{4}$/);
  assert.equal(order.status, 'OPEN');
  assert.equal(order.lines.length, 2);
  assert.equal(order.subtotal_cents, 6500);
  assert.equal(order.operator, '店员A');
  assert.equal(expectOk(await api('/api/products')).find((p) => p.id === product.id).stock_qty, 4);

  const afterAdd = expectOk(await api(`/api/orders/${order.id}/lines/service`, {
    method: 'POST',
    body: { service_id: service.id, start_at: startAt },
  }));
  assert.equal(afterAdd.lines.length, 3);
  const addedServiceLine = afterAdd.lines.find((line) => line.status === 'OPEN' && line.start_at === startAt && line.service_id === service.id && line.id !== order.lines.find((l) => l.kind === 'SERVICE').id);

  const afterProduct = expectOk(await api(`/api/orders/${order.id}/lines/product`, {
    method: 'POST', body: { product_id: product.id, quantity: 2 },
  }));
  assert.equal(afterProduct.lines.length, 4);
  assert.equal(afterProduct.lines.filter((line) => line.kind === 'PRODUCT').length, 2);
  assert.equal(expectOk(await api('/api/products')).find((p) => p.id === product.id).stock_qty, 2);

  const afterDelete = expectOk(await api(`/api/orders/${order.id}/lines/${addedServiceLine.id}`, {
    method: 'DELETE',
  }));
  assert.equal(afterDelete.lines.length, 3);

  const closed = expectOk(await api(`/api/orders/${order.id}/close`, {
    method: 'POST', body: { end_at: endAt },
  }));
  assert.equal(closed.subtotal_cents, 7500);
  assert.ok(closed.lines.every((line) => line.status !== 'OPEN'));

  const settled = expectOk(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST',
    body: { payment_method: 'CASH', paid_cents: 7500, operator: '店员A', end_at: endAt },
  }));
  assert.equal(settled.status, 'SETTLED');
  assert.equal(settled.subtotal_cents, 7500);
  assert.equal(settled.discount_cents, 0);
  assert.equal(settled.total_cents, 7500);
  assert.equal(settled.paid_cents, 7500);
  assert.equal(settled.change_cents, 0);
  assert.ok(settled.settled_at > 0);

  const detail = expectOk(await api(`/api/orders/${order.id}`));
  assert.equal(detail.status, 'SETTLED');
  assert.equal(detail.estimate.total_cents, 7500);

  for (const action of ['order.create', 'order.line.add', 'order.line.delete', 'order.close', 'order.settle']) {
    assert.ok(
      expectOk(await api(`/api/audit?action=${action}`)).items.length >= 1,
      `缺少审计 ${action}`,
    );
  }
});

test('报价与结算一致：会员折扣 + 手动优惠', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const service = await createService(api);
  const member = expectOk(await api('/api/members', { method: 'POST', body: {
    name: '会员甲', phone: '13900000001', level: 'GOLD', discount_permille: 950,
  } }));
  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;

  const quote = expectOk(await api('/api/quote', { method: 'POST', body: {
    room_id: room.id,
    member_id: member.id,
    adult_confirmed: true,
    start_at: startAt,
    end_at: endAt,
    manual_discount_cents: 600,
    services: [{ service_id: service.id }],
  } }));
  assert.equal(quote.subtotal_cents, 6000);
  assert.equal(quote.member_discount_cents, 300);
  assert.equal(quote.discount_cents, 900);
  assert.equal(quote.total_cents, 5100);

  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    member_id: member.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{ service_id: service.id }],
  } }));
  const settled = expectOk(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST',
    body: {
      payment_method: 'WECHAT',
      paid_cents: quote.total_cents,
      manual_discount_cents: 600,
      member_id: member.id,
      end_at: endAt,
    },
  }));
  assert.equal(settled.subtotal_cents, quote.subtotal_cents);
  assert.equal(settled.discount_cents, quote.discount_cents);
  assert.equal(settled.total_cents, quote.total_cents);
  assert.equal(settled.change_cents, 0);
});

test('取消仅限 OPEN：恢复游戏库存与主机状态，写审计', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const service = await createService(api, { play_mode: 'DISC' });
  const game = await createGame(api);
  expectOk(await api('/api/game-stock', { method: 'PUT', body: {
    game_id: game.id, edition: 'PHYSICAL', total_qty: 2, cost_cents: 8000,
  } }));
  const consoleRow = expectOk(await api('/api/consoles', { method: 'POST', body: {
    code: 'PS5-99', model: 'PS5', room_id: room.id,
  } }));
  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;

  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{ service_id: service.id, console_id: consoleRow.id, game_id: game.id, edition: 'PHYSICAL' }],
  } }));
  assert.equal(expectOk(await api('/api/game-stock?edition=PHYSICAL'))[0].available_qty, 1);
  assert.equal(expectOk(await api(`/api/consoles`)).find((c) => c.id === consoleRow.id).status, 'IN_USE');

  const cancelled = expectOk(await api(`/api/orders/${order.id}/cancel`, {
    method: 'POST', body: { reason: '顾客临时离开' },
  }));
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(expectOk(await api('/api/game-stock?edition=PHYSICAL'))[0].available_qty, 2);
  assert.equal(expectOk(await api(`/api/consoles`)).find((c) => c.id === consoleRow.id).status, 'AVAILABLE');
  assert.equal(expectOk(await api('/api/audit?action=order.cancel')).items.length, 1);

  expectError(await api(`/api/orders/${order.id}/cancel`, {
    method: 'POST', body: { reason: '重复取消' },
  }), 409, 'E_INVALID_STATE');

  // 已结算单不可取消
  const order2 = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{ service_id: service.id }],
  } }));
  expectOk(await api(`/api/orders/${order2.id}/settle`, {
    method: 'POST', body: { payment_method: 'WECHAT', paid_cents: 6000, end_at: endAt },
  }));
  expectError(await api(`/api/orders/${order2.id}/cancel`, {
    method: 'POST', body: { reason: '已结算' },
  }), 409, 'E_INVALID_STATE');
});

test('商单错误映射：404/405/400/409 与商品明细不可删除', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const service = await createService(api);
  const product = await createProduct(api);
  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;

  expectError(await api('/api/orders/no-such-order'), 404, 'E_NOT_FOUND');
  expectError(await api('/api/orders', { method: 'DELETE' }), 405, 'E_METHOD_NOT_ALLOWED');
  expectError(await api('/api/orders', { method: 'POST', body: { room_id: room.id, services: [] } }), 400, 'E_VALIDATION');
  expectError(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id, services: [{ service_id: service.id }],
  } }), 400, 'E_VALIDATION');
  expectError(await api('/api/orders', { method: 'POST', body: {
    room_id: 'no-such-room', adult_confirmed: true, start_at: startAt,
    services: [{ service_id: service.id }],
  } }), 404, 'E_NOT_FOUND');

  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{ service_id: service.id }],
    products: [{ product_id: product.id, quantity: 1 }],
  } }));

  expectError(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST', body: { payment_method: 'CARD' },
  }), 400, 'E_VALIDATION');
  expectError(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST', body: { payment_method: 'STORED_VALUE' },
  }), 400, 'E_VALIDATION');
  expectError(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST', body: { payment_method: 'CASH', paid_cents: 1, end_at: endAt },
  }), 400, 'E_VALIDATION');
  expectError(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST', body: { payment_method: 'CASH', paid_cents: 6500, manual_discount_cents: 99999, end_at: endAt },
  }), 400, 'E_VALIDATION');

  const productLine = order.lines.find((line) => line.kind === 'PRODUCT');
  expectError(await api(`/api/orders/${order.id}/lines/${productLine.id}`, {
    method: 'DELETE',
  }), 409, 'E_INVALID_STATE');
  expectError(await api(`/api/orders/${order.id}/cancel`, {
    method: 'POST', body: {},
  }), 400, 'E_VALIDATION');
  expectError(await api(`/api/orders/${order.id}/close`, {
    method: 'POST', body: { end_at: startAt - 60000 },
  }), 400, 'E_VALIDATION');

  // 非法 JSON 与未知明细
  expectError(await api(`/api/orders/${order.id}/lines/service`, {
    method: 'POST', body: '{bad-json',
  }), 400, 'E_VALIDATION');
  expectError(await api(`/api/orders/${order.id}/lines/no-such-line/close`, {
    method: 'POST', body: { end_at: endAt },
  }), 404, 'E_NOT_FOUND');
});

test('单条明细关闭：POST /api/orders/:id/lines/:lineId/close 按 end_at 计费', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const service = await createService(api);
  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;
  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{ service_id: service.id }],
  } }));
  const line = order.lines.find((item) => item.kind === 'SERVICE');

  const afterClose = expectOk(await api(`/api/orders/${order.id}/lines/${line.id}/close`, {
    method: 'POST', body: { end_at: endAt },
  }));
  assert.equal(afterClose.status, 'OPEN', '关明细不改变订单状态');
  const closedLine = afterClose.lines.find((item) => item.id === line.id);
  assert.equal(closedLine.status, 'CLOSED');
  assert.equal(closedLine.duration_minutes, 60);
  assert.equal(closedLine.billed_minutes, 60);
  assert.equal(closedLine.amount_cents, 6000);
  assert.equal(afterClose.subtotal_cents, 6000);

  expectError(await api(`/api/orders/${order.id}/lines/${line.id}/close`, {
    method: 'POST', body: { end_at: endAt },
  }), 409, 'E_INVALID_STATE');
  expectError(await api(`/api/orders/${order.id}/lines/${line.id}`, {
    method: 'DELETE',
  }), 409, 'E_INVALID_STATE');
});

test('营业记录分页：limit/offset/total 与筛选', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const service = await createService(api, { hourly_price_cents: 0 });
  const endAt = Date.now();
  const startAt = endAt - 10 * 60 * 1000;

  for (let index = 0; index < 3; index += 1) {
    expectOk(await api('/api/orders', { method: 'POST', body: {
      room_id: room.id,
      adult_confirmed: true,
      start_at: startAt,
      customer_name: `顾客${index}`,
      services: [{ service_id: service.id }],
    } }));
  }

  const page1 = expectOk(await api('/api/orders?limit=2&offset=0'));
  assert.equal(page1.total, 3);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.limit, 2);
  assert.equal(page1.offset, 0);

  const page2 = expectOk(await api('/api/orders?limit=2&offset=2'));
  assert.equal(page2.items.length, 1);

  // 超过上限时按 500 截断（core normalizeLimit 口径）
  const capped = expectOk(await api('/api/orders?limit=1000'));
  assert.equal(capped.limit, 500);
  assert.ok(capped.items.length <= 500);

  const open = expectOk(await api('/api/orders?status=OPEN'));
  assert.equal(open.total, 3);
  const settled = expectOk(await api('/api/orders?status=SETTLED'));
  assert.equal(settled.total, 0);
  const byCustomer = expectOk(await api('/api/orders?q=顾客1'));
  assert.equal(byCustomer.total, 1);

  // 空查询参数（UI 可能传 ?status=&from=&to=）按未提供处理
  const emptyFilters = expectOk(await api('/api/orders?status=&from=&to=&room_id=&member_id=&q='));
  assert.equal(emptyFilters.total, 3);

  expectError(await api('/api/orders?limit=abc'), 400, 'E_VALIDATION');
  expectError(await api('/api/orders?status=BAD'), 400, 'E_VALIDATION');
  expectError(await api('/api/orders?from=2026-13-01'), 400, 'E_VALIDATION');
});
