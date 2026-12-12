/**
 * 主数据 API 测试：房间/服务/商品/游戏 CRUD、唯一冲突、引用删除 409、库存调整、列表过滤。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { expectError, expectOk, startApp } from './support.js';

async function post(api, pathName, body) {
  return expectOk(await api(pathName, { method: 'POST', body }));
}

async function createRoom(api, body = {}) {
  return post(api, '/api/rooms', {
    name: '四人包',
    room_type: 'PRIVATE_4',
    capacity: 4,
    hourly_price_cents: 0,
    ...body,
  });
}

async function createService(api, body = {}) {
  return post(api, '/api/services', {
    name: 'PS5 标准',
    console_type: 'PS5',
    play_mode: 'BOTH',
    hourly_price_cents: 6000,
    extra_controller_price_cents: 1000,
    included_controllers: 1,
    billing_policy: 'ROUND_HALF_THEN_HOUR',
    min_bill_minutes: 60,
    ...body,
  });
}

async function createProduct(api, body = {}) {
  return post(api, '/api/products', {
    name: '可乐',
    category: 'DRINK',
    price_cents: 500,
    cost_cents: 200,
    stock_qty: 10,
    unit: '瓶',
    ...body,
  });
}

async function createGame(api, body = {}) {
  return post(api, '/api/games', {
    title: '测试游戏',
    platform: 'PS5',
    publisher: '测试发行',
    ...body,
  });
}

test('房间 CRUD：创建/列表/更新/删除 + 重名 409', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  assert.ok(room.id);
  assert.equal(room.status, 'ACTIVE');

  expectError(await api('/api/rooms', { method: 'POST', body: {
    name: '四人包', room_type: 'VIP',
  } }), 409, 'E_CONFLICT');

  const list = expectOk(await api('/api/rooms'));
  assert.equal(list.length, 1);

  const updated = expectOk(await api(`/api/rooms/${room.id}`, {
    method: 'PUT',
    body: { name: '四人包 VIP', hourly_price_cents: 8000, status: 'MAINTENANCE' },
  }));
  assert.equal(updated.name, '四人包 VIP');
  assert.equal(updated.hourly_price_cents, 8000);
  assert.equal(updated.status, 'MAINTENANCE');

  expectError(await api(`/api/rooms/${room.id}`, {
    method: 'PUT', body: { capacity: 0 },
  }), 400, 'E_VALIDATION');

  const deleted = expectOk(await api(`/api/rooms/${room.id}`, { method: 'DELETE' }));
  assert.equal(deleted.deleted, true);
  assert.equal(expectOk(await api('/api/rooms')).length, 0);

  expectError(await api(`/api/rooms/${room.id}`, { method: 'DELETE' }), 404, 'E_NOT_FOUND');
  expectError(await api('/api/rooms', { method: 'DELETE' }), 405, 'E_METHOD_NOT_ALLOWED');
});

test('服务 CRUD：默认计费策略/最低计费，更新后返回新值', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const service = await createService(api);
  assert.equal(service.billing_policy, 'ROUND_HALF_THEN_HOUR');
  assert.equal(service.min_bill_minutes, 60);
  assert.equal(service.included_controllers, 1);

  const updated = expectOk(await api(`/api/services/${service.id}`, {
    method: 'PUT',
    body: { hourly_price_cents: 7000, extra_controller_price_cents: 1500, billing_policy: 'EXACT_MINUTE' },
  }));
  assert.equal(updated.hourly_price_cents, 7000);
  assert.equal(updated.extra_controller_price_cents, 1500);
  assert.equal(updated.billing_policy, 'EXACT_MINUTE');

  expectError(await api('/api/services', { method: 'POST', body: {
    name: '坏服务', console_type: 'PS6', play_mode: 'DISC', hourly_price_cents: 100,
  } }), 400, 'E_VALIDATION');

  const list = expectOk(await api('/api/services?status=ACTIVE'));
  assert.equal(list.length, 1);
  expectOk(await api(`/api/services/${service.id}`, { method: 'DELETE' }));
});

test('商品 CRUD 与库存调整：入库/盘点/负库存 409', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const product = await createProduct(api);
  assert.equal(product.stock_qty, 10);

  const afterSale = expectOk(await api(`/api/products/${product.id}/stock`, {
    method: 'POST', body: { delta: -2, note: '盘点损耗' },
  }));
  assert.equal(afterSale.stock_qty, 8);

  const inbound = expectOk(await api(`/api/products/${product.id}/stock`, {
    method: 'POST', body: { delta: 5 },
  }));
  assert.equal(inbound.stock_qty, 13);

  expectError(await api(`/api/products/${product.id}/stock`, {
    method: 'POST', body: { delta: -99 },
  }), 409, 'E_STOCK_INSUFFICIENT');
  expectError(await api(`/api/products/${product.id}/stock`, {
    method: 'POST', body: {},
  }), 400, 'E_VALIDATION');

  const audits = expectOk(await api('/api/audit?action=product.stock_adjust'));
  assert.equal(audits.items.length, 2);
  assert.equal(audits.items[0].entity, 'product');

  const updated = expectOk(await api(`/api/products/${product.id}`, {
    method: 'PUT', body: { price_cents: 600, status: 'RETIRED' },
  }));
  assert.equal(updated.price_cents, 600);
  assert.equal(updated.status, 'RETIRED');

  const filtered = expectOk(await api('/api/products?category=DRINK&q=可'));
  assert.equal(filtered.length, 1);
  expectOk(await api(`/api/products/${product.id}`, { method: 'DELETE' }));
});

test('游戏档案 CRUD 与同平台重名 409', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const game = await createGame(api);
  assert.equal(game.title, '测试游戏');

  expectError(await api('/api/games', { method: 'POST', body: {
    title: '测试游戏', platform: 'PS5',
  } }), 409, 'E_CONFLICT');

  // 同标题不同平台允许
  const other = await createGame(api, { title: '测试游戏', platform: 'SWITCH' });
  assert.equal(other.platform, 'SWITCH');

  const list = expectOk(await api('/api/games?platform=SWITCH&q=测试'));
  assert.equal(list.length, 1);

  const updated = expectOk(await api(`/api/games/${game.id}`, {
    method: 'PUT', body: { publisher: '新发行商', status: 'RETIRED' },
  }));
  assert.equal(updated.publisher, '新发行商');

  expectOk(await api(`/api/games/${other.id}`, { method: 'DELETE' }));
});

test('删除被引用的主数据返回 409 E_CONFLICT', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  // 房间被主机引用
  const room = await createRoom(api, { name: '引用房间' });
  expectOk(await api('/api/consoles', { method: 'POST', body: {
    code: 'PS5-01', model: 'PS5', room_id: room.id,
  } }));
  expectError(await api(`/api/rooms/${room.id}`, { method: 'DELETE' }), 409, 'E_CONFLICT');

  // 服务/商品被订单行引用
  const service = await createService(api, { name: '引用服务' });
  const product = await createProduct(api, { name: '引用商品', stock_qty: 3 });
  expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    services: [{ service_id: service.id }],
    products: [{ product_id: product.id, quantity: 1 }],
  } }));
  expectError(await api(`/api/services/${service.id}`, { method: 'DELETE' }), 409, 'E_CONFLICT');
  expectError(await api(`/api/products/${product.id}`, { method: 'DELETE' }), 409, 'E_CONFLICT');

  // 游戏被库存引用
  const game = await createGame(api, { title: '引用游戏' });
  expectOk(await api('/api/game-stock', { method: 'PUT', body: {
    game_id: game.id, edition: 'PHYSICAL', total_qty: 1,
  } }));
  expectError(await api(`/api/games/${game.id}`, { method: 'DELETE' }), 409, 'E_CONFLICT');
});
