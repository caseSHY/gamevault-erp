/**
 * CSV 导出测试：UTF-8 BOM、固定表头、Content-Disposition、行数与筛选。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { businessDate } from '../../server/lib/time.js';
import { expectOk, startApp } from './support.js';

const ORDER_HEADER =
  '订单号,营业日,状态,房间,客户,会员,开台时间,结算时间,小计(分),优惠(分),应收(分),实收(分),支付方式,操作人';
const AUDIT_HEADER = '时间,操作人,动作,对象,对象ID,备注';

/** 去掉 BOM 后按 CRLF 拆行，并丢弃末尾空行。 */
function csvLines(text) {
  assert.equal(text.charCodeAt(0), 0xfeff, 'CSV 必须带 UTF-8 BOM');
  const lines = text.slice(1).split('\r\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

test('GET /api/export/orders.csv：BOM + 表头 + 行数 + 筛选', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = expectOk(await api('/api/rooms', { method: 'POST', body: {
    name: '导出房间', room_type: 'PRIVATE_4', capacity: 4, hourly_price_cents: 0,
  } }));
  const paidService = expectOk(await api('/api/services', { method: 'POST', body: {
    name: '导出服务', console_type: 'PS5', play_mode: 'DISC',
    hourly_price_cents: 6000, min_bill_minutes: 60,
  } }));
  const freeService = expectOk(await api('/api/services', { method: 'POST', body: {
    name: '挂单服务', console_type: 'PS5', play_mode: 'DISC',
    hourly_price_cents: 0, min_bill_minutes: 60,
  } }));
  const product = expectOk(await api('/api/products', { method: 'POST', body: {
    name: '导出可乐', category: 'DRINK', price_cents: 500, cost_cents: 200, stock_qty: 5,
  } }));

  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;
  const settledOrder = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    operator: '店员甲',
    customer_name: '陈先生',
    start_at: startAt,
    services: [{ service_id: paidService.id }],
    products: [{ product_id: product.id, quantity: 1 }],
  } }));
  expectOk(await api(`/api/orders/${settledOrder.id}/settle`, {
    method: 'POST',
    body: { payment_method: 'CASH', paid_cents: 6500, end_at: endAt },
  }));
  expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{ service_id: freeService.id }],
  } }));

  const csv = await api('/api/export/orders.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.contentType, /text\/csv/);
  assert.match(csv.contentType, /charset=utf-8/);
  assert.equal(csv.headers.get('content-disposition'), 'attachment; filename="orders.csv"');

  const lines = csvLines(csv.text);
  assert.equal(lines[0], ORDER_HEADER);
  assert.equal(lines.length, 3, `表头 + 2 行订单，实际：${lines.length}`);
  for (const line of lines) {
    assert.equal(line.split(',').length, 14);
  }

  const settledRow = lines.find((line) => line.includes('店员甲'));
  assert.ok(settledRow, '导出应包含已结算订单');
  const columns = settledRow.split(',');
  assert.equal(columns[1], businessDate(endAt));
  assert.equal(columns[2], '已结算');
  assert.equal(columns[3], '导出房间');
  assert.equal(columns[4], '陈先生');
  assert.equal(columns[8], '6500');
  assert.equal(columns[9], '0');
  assert.equal(columns[10], '6500');
  assert.equal(columns[11], '6500');
  assert.equal(columns[12], '现金');
  assert.equal(columns[13], '店员甲');
  assert.match(columns[6], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.match(columns[7], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

  const future = await api('/api/export/orders.csv?from=2099-01-01&to=2099-01-02');
  assert.equal(future.status, 200);
  assert.deepEqual(csvLines(future.text), [ORDER_HEADER]);

  const today = businessDate(Date.now());
  const todayCsv = await api(`/api/export/orders.csv?from=${today}&to=${today}`);
  assert.equal(csvLines(todayCsv.text).length, 3);
});

test('GET /api/export/audit.csv：BOM + 表头 + 每行 6 列', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  expectOk(await api('/api/rooms', { method: 'POST', body: {
    name: '审计房间', room_type: 'HALL', capacity: 4, hourly_price_cents: 0,
  } }));
  expectOk(await api('/api/store', { method: 'PUT', body: { name: '审计店铺' } }));

  const csv = await api('/api/export/audit.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.contentType, /text\/csv/);
  assert.equal(csv.headers.get('content-disposition'), 'attachment; filename="audit.csv"');

  const lines = csvLines(csv.text);
  assert.equal(lines[0], AUDIT_HEADER);
  assert.ok(lines.length >= 3, `期望至少 2 条审计，实际 ${lines.length - 1}`);
  for (const line of lines) {
    assert.equal(line.split(',').length, 6);
  }
  const actionColumn = lines.map((line) => line.split(',')[2]);
  assert.ok(actionColumn.includes('room.create'));
  assert.ok(actionColumn.includes('store.update'));
  for (const line of lines.slice(1)) {
    assert.match(line.split(',')[0], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  }
});
