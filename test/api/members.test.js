/**
 * 会员 API 测试：资料 CRUD、充值与退款流水、余额不足 409、余额只读、删除被引用 409。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { expectError, expectOk, startApp } from './support.js';

async function createMember(api, body = {}) {
  return expectOk(await api('/api/members', { method: 'POST', body: {
    name: '张三', phone: '13800000001', level: 'NORMAL', discount_permille: 1000, ...body,
  } }));
}

test('会员 CRUD：余额只读、手机号唯一、更新折扣', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const member = await createMember(api, { balance_cents: 999999 });
  assert.equal(member.balance_cents, 0);
  assert.equal(member.total_recharge_cents, 0);
  assert.equal(member.status, 'ACTIVE');

  expectError(await api('/api/members', { method: 'POST', body: {
    name: '李四', phone: '13800000001',
  } }), 409, 'E_CONFLICT');
  expectError(await api('/api/members', { method: 'POST', body: { name: '无手机号' } }), 400, 'E_VALIDATION');

  const updated = expectOk(await api(`/api/members/${member.id}`, {
    method: 'PUT', body: { level: 'GOLD', discount_permille: 950, note: '老客户' },
  }));
  assert.equal(updated.level, 'GOLD');
  assert.equal(updated.discount_permille, 950);
  assert.equal(updated.balance_cents, 0);

  const list = expectOk(await api('/api/members?q=张&status=ACTIVE'));
  assert.equal(list.length, 1);
  assert.equal(expectOk(await api(`/api/members/${member.id}`)).id, member.id);
  expectOk(await api(`/api/members/${member.id}`, { method: 'DELETE' }));
  expectError(await api(`/api/members/${member.id}`), 404, 'E_NOT_FOUND');
});

test('充值/退款：写流水与余额，退款超额 409 E_MEMBER_BALANCE', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const member = await createMember(api);
  const recharged = expectOk(await api(`/api/members/${member.id}/recharge`, {
    method: 'POST',
    body: { amount_cents: 10000, method: 'CASH', note: '首次充值' },
  }));
  assert.equal(recharged.member.balance_cents, 10000);
  assert.equal(recharged.member.total_recharge_cents, 10000);
  assert.equal(recharged.txn.kind, 'RECHARGE');
  assert.equal(recharged.txn.amount_cents, 10000);
  assert.equal(recharged.txn.balance_after_cents, 10000);

  const refunded = expectOk(await api(`/api/members/${member.id}/refund`, {
    method: 'POST', body: { amount_cents: 3000, note: '退现金' },
  }));
  assert.equal(refunded.member.balance_cents, 7000);
  assert.equal(refunded.txn.kind, 'REFUND');
  assert.equal(refunded.txn.balance_after_cents, 7000);

  expectError(await api(`/api/members/${member.id}/refund`, {
    method: 'POST', body: { amount_cents: 7001 },
  }), 409, 'E_MEMBER_BALANCE');
  assert.equal(expectOk(await api(`/api/members/${member.id}`)).balance_cents, 7000);

  expectError(await api(`/api/members/${member.id}/recharge`, {
    method: 'POST', body: { amount_cents: 0 },
  }), 400, 'E_VALIDATION');

  const txns = expectOk(await api(`/api/members/${member.id}/transactions?limit=10`));
  assert.equal(txns.length, 2);
  assert.equal(txns[0].kind, 'REFUND');
  assert.equal(txns[1].kind, 'RECHARGE');

  assert.equal(expectOk(await api('/api/audit?action=member.recharge')).items.length, 1);
  assert.equal(expectOk(await api('/api/audit?action=member.refund')).items.length, 1);
});

test('有流水的会员不能删除；无流水会员可删', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const member = await createMember(api, { phone: '13800000002' });
  const other = await createMember(api, { name: '李四', phone: '13800000003' });
  expectOk(await api(`/api/members/${member.id}/recharge`, {
    method: 'POST', body: { amount_cents: 100 },
  }));
  expectError(await api(`/api/members/${member.id}`, { method: 'DELETE' }), 409, 'E_CONFLICT');
  expectOk(await api(`/api/members/${other.id}`, { method: 'DELETE' }));
});
