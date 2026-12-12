/**
 * 基础 API 测试：健康检查、元信息、看板、404/405/非法 JSON、静态文件、店铺更新与审计。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { expectError, expectOk, startApp } from './support.js';

test('GET /api/health 与 /api/meta 返回版本、schema 版本与时间', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const health = expectOk(await app.api('/api/health'));
  assert.equal(health.status, 'ok');
  assert.equal(health.version, '0.1.0');
  assert.ok(health.now > 0);

  const meta = expectOk(await app.api('/api/meta'));
  assert.equal(meta.name, 'GameVault 电玩店 ERP');
  assert.equal(meta.version, '0.1.0');
  assert.equal(meta.schema_version, 1);
  assert.equal(meta.timezone, 'Asia/Shanghai');
  assert.equal(meta.host, process.env.HOST ?? '127.0.0.1');
  assert.equal(meta.port, 5180);
});

test('看板在空数据下返回稳定结构', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const dashboard = expectOk(await app.api('/api/dashboard'));
  assert.equal(dashboard.store.name, '测试电玩店');
  assert.equal(dashboard.store.room_fee_enabled, true);
  assert.equal(dashboard.today.revenue_cents, 0);
  assert.equal(dashboard.today.orders, 0);
  assert.equal(dashboard.open.orders, 0);
  assert.equal(dashboard.members.total, 0);
  assert.match(dashboard.business_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(dashboard.month.from.slice(0, 7), dashboard.business_date.slice(0, 7));
});

test('未知接口 404、方法不允许 405、非法 JSON 400、缺少字段 400', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  expectError(await app.api('/api/nope'), 404, 'E_NOT_FOUND');
  expectError(await app.api('/api/health', { method: 'POST', body: {} }), 405, 'E_METHOD_NOT_ALLOWED');
  expectError(
    await app.api('/api/rooms', { method: 'POST', body: '{"name": ' }),
    400,
    'E_VALIDATION',
  );
  expectError(await app.api('/api/rooms', { method: 'POST', body: {} }), 400, 'E_VALIDATION');
  expectError(
    await app.api('/api/rooms', {
      method: 'POST',
      body: { name: '错误房型', room_type: 'BALCONY' },
    }),
    400,
    'E_VALIDATION',
  );
});

test('静态 / 返回 web/index.html；缺失文件与缺失 web 目录均 404 不抛错', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const index = await app.api('/');
  assert.equal(index.status, 200);
  assert.match(index.contentType, /text\/html/);
  assert.match(index.text, /GameVault 测试壳/);

  const missing = await app.api('/js/not-installed.js');
  assert.equal(missing.status, 404);
  assert.match(missing.contentType, /text\/plain/);
  assert.equal(missing.text, 'Not Found');

  const apiMissing = await app.api('/api/not-installed');
  assert.equal(apiMissing.status, 404);
  assert.match(apiMissing.contentType, /application\/json/);
  expectError(apiMissing, 404, 'E_NOT_FOUND');

  const emptyRoot = path.join(tmpdir(), `gamevault-no-web-${process.pid}-${Date.now()}`);
  const bare = await startApp({ webRoot: emptyRoot });
  try {
    const bareIndex = await bare.api('/');
    assert.equal(bareIndex.status, 404);
    assert.equal(bareIndex.text, 'Not Found');
  } finally {
    await bare.close();
  }
});

test('PUT /api/store 持久化、忽略未知字段、写审计且 operator 优先取 body', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const updated = expectOk(
    await app.api('/api/store', {
      method: 'PUT',
      headers: { 'x-operator': 'staff-B' },
      body: {
        name: '新测试店',
        address: '新地址 9 号',
        room_fee_enabled: false,
        operator: '店长C',
        hacker_field: 'ignored',
      },
    }),
  );
  assert.equal(updated.name, '新测试店');
  assert.equal(updated.address, '新地址 9 号');
  assert.equal(updated.room_fee_enabled, 0);

  const store = expectOk(await app.api('/api/store'));
  assert.equal(store.name, '新测试店');
  assert.equal(store.address, '新地址 9 号');

  const audits = expectOk(
    await app.api('/api/audit?action=store.update&entity=store&limit=10'),
  );
  assert.equal(audits.items.length, 1);
  assert.equal(audits.items[0].action, 'store.update');
  assert.equal(audits.items[0].actor, '店长C');
  assert.equal(audits.items[0].entity, 'store');
  assert.equal(audits.items[0].entity_id, 'default');
});

test('主数据写入默认 actor=店长，未知字段被忽略', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const room = expectOk(
    await app.api('/api/rooms', {
      method: 'POST',
      body: {
        name: '大厅 A',
        room_type: 'HALL',
        capacity: 4,
        hourly_price_cents: 0,
        whatever: 'ignored',
      },
    }),
  );
  assert.equal(room.name, '大厅 A');
  assert.equal(room.status, 'ACTIVE');
  assert.equal(Object.hasOwn(room, 'whatever'), false);

  const audits = expectOk(await app.api('/api/audit?action=room.create'));
  assert.equal(audits.items.length, 1);
  assert.equal(audits.items[0].actor, '店长');
});
