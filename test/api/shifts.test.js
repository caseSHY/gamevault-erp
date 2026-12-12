/**
 * 交班 API 测试：开班/当前班次/重复开班 409/关班现金差异/非现金不计入应有现金。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { expectError, expectOk, startApp } from './support.js';

async function createRoom(api) {
  return expectOk(await api('/api/rooms', { method: 'POST', body: {
    name: '交班房间', room_type: 'HALL', capacity: 4, hourly_price_cents: 0,
  } }));
}

async function createService(api, body = {}) {
  return expectOk(await api('/api/services', { method: 'POST', body: {
    name: '交班服务', console_type: 'PS5', play_mode: 'DISC',
    hourly_price_cents: 30000, min_bill_minutes: 60, ...body,
  } }));
}

/** 创建并结算一张 60 分钟的订单。 */
async function settledOrder(api, { room, service, product, method, amount }) {
  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;
  const body = { room_id: room.id, adult_confirmed: true, start_at: startAt };
  if (service) body.services = [{ service_id: service.id }];
  if (product) body.products = [{ product_id: product.id, quantity: 1 }];
  const order = expectOk(await api('/api/orders', { method: 'POST', body }));
  return expectOk(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST',
    body: { payment_method: method, paid_cents: amount, end_at: endAt },
  }));
}

test('现金单 300 元、清点 290 元 → 差异 -1000；当前班次/历史/重复操作', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const service = await createService(api);

  assert.equal(expectOk(await api('/api/shifts/current')), null);
  const shift = expectOk(await api('/api/shifts/open', {
    method: 'POST', body: { opening_cash_cents: 0, operator: '店员A' },
  }));
  assert.equal(shift.status, 'OPEN');
  assert.equal(shift.opening_cash_cents, 0);
  assert.equal(shift.operator, '店员A');
  assert.equal(expectOk(await api('/api/shifts/current')).id, shift.id);
  expectError(await api('/api/shifts/open', { method: 'POST', body: {} }), 409, 'E_CONFLICT');

  const settled = await settledOrder(api, { room, service, method: 'CASH', amount: 30000 });
  assert.equal(settled.total_cents, 30000);
  assert.equal(settled.paid_cents, 30000);

  const closed = expectOk(await api(`/api/shifts/${shift.id}/close`, {
    method: 'POST', body: { counted_cash_cents: 29000, note: '少 10 元' },
  }));
  assert.equal(closed.expected_cash_cents, 30000);
  assert.equal(closed.difference_cents, -1000);
  assert.equal(closed.shift.status, 'CLOSED');
  assert.equal(closed.shift.counted_cash_cents, 29000);
  assert.equal(closed.shift.expected_cash_cents, 30000);
  assert.equal(closed.shift.difference_cents, -1000);

  assert.equal(expectOk(await api('/api/shifts/current')), null);
  const history = expectOk(await api('/api/shifts?limit=10'));
  assert.equal(history.length, 1);
  assert.equal(history[0].id, shift.id);

  expectError(await api(`/api/shifts/${shift.id}/close`, {
    method: 'POST', body: { counted_cash_cents: 29000 },
  }), 409, 'E_INVALID_STATE');
  expectError(await api('/api/shifts/no-such-shift/close', {
    method: 'POST', body: { counted_cash_cents: 0 },
  }), 404, 'E_NOT_FOUND');

  // 新班次：缺少清点现金 → 400（状态校验通过后才校验入参）
  const secondShift = expectOk(await api('/api/shifts/open', {
    method: 'POST', body: { opening_cash_cents: 0, operator: '店员A' },
  }));
  expectError(await api(`/api/shifts/${secondShift.id}/close`, {
    method: 'POST', body: {},
  }), 400, 'E_VALIDATION');

  assert.equal(expectOk(await api('/api/audit?action=shift.open')).items.length, 2);
  assert.equal(expectOk(await api('/api/audit?action=shift.close')).items.length, 1);
});

test('应有现金 = 备用金 + 现金实收；微信单不计入', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const service = await createService(api);
  const product = expectOk(await api('/api/products', { method: 'POST', body: {
    name: '收款商品', category: 'OTHER', price_cents: 10000, cost_cents: 0, stock_qty: 1,
  } }));

  const shift = expectOk(await api('/api/shifts/open', {
    method: 'POST', body: { opening_cash_cents: 5000, operator: '店员B' },
  }));
  await settledOrder(api, { room, service, method: 'CASH', amount: 30000 });
  await settledOrder(api, { room, product, method: 'WECHAT', amount: 10000 });

  const closed = expectOk(await api(`/api/shifts/${shift.id}/close`, {
    method: 'POST', body: { counted_cash_cents: 35000 },
  }));
  assert.equal(closed.expected_cash_cents, 35000);
  assert.equal(closed.difference_cents, 0);
});
