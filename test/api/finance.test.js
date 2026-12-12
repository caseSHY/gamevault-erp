/**
 * 财务/报表 API 测试：结算后利润、日结、成本明细、销售构成与费用 CRUD。
 * 金额口径与 REQ §4.3/§10 一致；E2E-4 的完整场景在 test/e2e 中断言。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { businessDate } from '../../server/lib/time.js';
import { expectError, expectOk, startApp } from './support.js';

async function seedAndSettle(api) {
  const room = expectOk(await api('/api/rooms', { method: 'POST', body: {
    name: '财务房间', room_type: 'HALL', capacity: 4, hourly_price_cents: 0,
  } }));
  const service = expectOk(await api('/api/services', { method: 'POST', body: {
    name: '财务服务', console_type: 'PS5', play_mode: 'DISC',
    hourly_price_cents: 6000, min_bill_minutes: 60,
  } }));
  const product = expectOk(await api('/api/products', { method: 'POST', body: {
    name: '财务商品', category: 'DRINK', price_cents: 500, cost_cents: 200, stock_qty: 5,
  } }));
  const endAt = Date.now();
  const startAt = endAt - 60 * 60 * 1000;
  const order = expectOk(await api('/api/orders', { method: 'POST', body: {
    room_id: room.id,
    adult_confirmed: true,
    start_at: startAt,
    services: [{ service_id: service.id }],
    products: [{ product_id: product.id, quantity: 1 }],
  } }));
  const settled = expectOk(await api(`/api/orders/${order.id}/settle`, {
    method: 'POST',
    body: { payment_method: 'CASH', paid_cents: 6500, end_at: endAt },
  }));
  return { room, service, product, order: settled, today: businessDate(Date.now()) };
}

test('结算后利润/日结/成本/销售构成数字正确', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const { order, today } = await seedAndSettle(api);
  assert.equal(order.total_cents, 6500);

  expectOk(await api('/api/expenses', { method: 'POST', body: {
    expense_date: today, category: 'RENT', amount_cents: 1000, note: '摊位费',
  } }));

  const profit = expectOk(await api(`/api/finance/profit?from=${today}&to=${today}`));
  assert.equal(profit.from, today);
  assert.equal(profit.to, today);
  assert.equal(profit.revenue_cents, 6500);
  assert.deepEqual(profit.revenue_by_kind, { service: 6000, room: 0, product: 500 });
  assert.equal(profit.cogs_cents, 200);
  assert.equal(profit.game_amortization_cents, 0);
  assert.equal(profit.gross_profit_cents, 6300);
  assert.equal(profit.console_depreciation_cents, 0);
  assert.equal(profit.expense_cents, 1000);
  assert.equal(profit.operating_profit_cents, 5300);
  assert.equal(profit.days.length, 1);
  assert.equal(profit.days[0].revenue_cents, 6500);

  const daily = expectOk(await api(`/api/finance/daily?date=${today}`));
  assert.equal(daily.date, today);
  assert.equal(daily.orders, 1);
  assert.equal(daily.revenue_cents, 6500);
  assert.deepEqual(daily.revenue_by_kind, { service: 6000, room: 0, product: 500 });
  assert.equal(daily.revenue_by_payment.CASH, 6500);
  assert.equal(daily.revenue_by_payment.WECHAT, 0);
  assert.equal(daily.service_hours, 1);
  assert.equal(daily.product_sales.length, 1);
  assert.equal(daily.product_sales[0].quantity, 1);
  assert.equal(daily.product_sales[0].amount_cents, 500);
  assert.equal(daily.product_sales[0].cost_cents, 200);
  assert.equal(daily.cash_expected_cents, 6500);

  const costs = expectOk(await api(`/api/finance/costs?from=${today}&to=${today}`));
  assert.deepEqual(costs.consoles, []);
  assert.deepEqual(costs.games, []);
  assert.equal(costs.product_cogs.length, 1);
  assert.equal(costs.product_cogs[0].quantity, 1);
  assert.equal(costs.product_cogs[0].cost_cents, 200);
  assert.equal(costs.expenses.length, 1);
  assert.equal(costs.expenses[0].amount_cents, 1000);

  const sales = expectOk(await api(`/api/reports/sales?from=${today}&to=${today}`));
  assert.equal(sales.by_service.length, 1);
  assert.equal(sales.by_service[0].amount_cents, 6000);
  assert.equal(sales.by_service[0].billed_minutes, 60);
  assert.equal(sales.by_product.length, 1);
  assert.equal(sales.by_product[0].amount_cents, 500);
  assert.equal(sales.by_product[0].cost_cents, 200);
  assert.equal(sales.by_payment.length, 1);
  assert.equal(sales.by_payment[0].payment_method, 'CASH');
  assert.equal(sales.by_payment[0].amount_cents, 6500);
});

test('费用 CRUD 与审计；财务参数校验 400', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;
  const today = businessDate(Date.now());

  expectError(await api('/api/finance/profit'), 400, 'E_VALIDATION');
  expectError(await api('/api/finance/profit?from=2026-01-02&to=2026-01-01'), 400, 'E_VALIDATION');
  expectError(await api('/api/finance/daily'), 400, 'E_VALIDATION');
  expectError(await api('/api/reports/sales?from=bad&to=bad'), 400, 'E_VALIDATION');

  expectError(await api('/api/expenses', { method: 'POST', body: {
    expense_date: today, category: 'FOOD', amount_cents: 100,
  } }), 400, 'E_VALIDATION');
  expectError(await api('/api/expenses', { method: 'POST', body: {
    expense_date: today, category: 'RENT', amount_cents: 0,
  } }), 400, 'E_VALIDATION');

  const expense = expectOk(await api('/api/expenses', { method: 'POST', body: {
    expense_date: today, category: 'UTILITY', amount_cents: 2000, note: '电费',
  } }));
  assert.equal(expense.amount_cents, 2000);

  const list = expectOk(await api(`/api/expenses?from=${today}&to=${today}`));
  assert.equal(list.length, 1);

  const updated = expectOk(await api(`/api/expenses/${expense.id}`, {
    method: 'PUT', body: { amount_cents: 2500, category: 'OTHER' },
  }));
  assert.equal(updated.amount_cents, 2500);
  assert.equal(updated.category, 'OTHER');

  expectOk(await api(`/api/expenses/${expense.id}`, { method: 'DELETE' }));
  expectError(await api(`/api/expenses/${expense.id}`, { method: 'DELETE' }), 404, 'E_NOT_FOUND');

  assert.equal(expectOk(await api('/api/audit?action=expense.create')).items.length, 1);
  assert.equal(expectOk(await api('/api/audit?action=expense.update')).items.length, 1);
  assert.equal(expectOk(await api('/api/audit?action=expense.delete')).items.length, 1);
});
