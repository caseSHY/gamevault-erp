/**
 * 库存与设备 API 测试：游戏库存 upsert/adjust/流水、数字库存对账、主机-账号绑定、可玩数字游戏。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { expectError, expectOk, startApp } from './support.js';

async function createGame(api, body = {}) {
  return expectOk(await api('/api/games', { method: 'POST', body: {
    title: '库存游戏', platform: 'PS5', publisher: '测试', ...body,
  } }));
}

async function createRoom(api, body = {}) {
  return expectOk(await api('/api/rooms', { method: 'POST', body: {
    name: '测试房间', room_type: 'PRIVATE_4', capacity: 4, hourly_price_cents: 0, ...body,
  } }));
}

async function createConsole(api, roomId, code) {
  return expectOk(await api('/api/consoles', { method: 'POST', body: {
    code, model: 'PS5', room_id: roomId,
  } }));
}

async function createAccount(api, body = {}) {
  return expectOk(await api('/api/accounts', { method: 'POST', body: {
    platform: 'PS5', account_email: `${Math.random().toString(36).slice(2)}@psn.test`,
    display_name: '测试账号', region: 'HK', ...body,
  } }));
}

test('游戏库存 upsert → adjust → movements，负库存/越界返回 409', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const game = await createGame(api, { title: '实体游戏 G' });
  const stock = expectOk(await api('/api/game-stock', { method: 'PUT', body: {
    game_id: game.id,
    edition: 'PHYSICAL',
    total_qty: 3,
    cost_cents: 9000,
    amortize_months: 24,
    list_price_cents: 15000,
    acquired_at: '2026-01-01',
    note: '首批到货',
  } }));
  assert.equal(stock.total_qty, 3);
  assert.equal(stock.in_use_qty, 0);
  assert.equal(stock.available_qty, 3);

  const upserted = expectOk(await api('/api/game-stock', { method: 'PUT', body: {
    game_id: game.id, edition: 'PHYSICAL', total_qty: 4, cost_cents: 8000,
  } }));
  assert.equal(upserted.id, stock.id);
  assert.equal(upserted.total_qty, 4);

  const adjusted = expectOk(await api(`/api/game-stock/${stock.id}/adjust`, {
    method: 'POST', body: { delta: -1, note: '盘点少 1' },
  }));
  assert.equal(adjusted.total_qty, 3);

  const movements = expectOk(await api(`/api/game-stock/${stock.id}/movements`));
  assert.equal(movements.length, 1);
  assert.equal(movements[0].field, 'total');
  assert.equal(movements[0].delta, -1);
  assert.equal(movements[0].qty_after, 3);
  assert.equal(movements[0].reason, 'ADJUST');

  // 在店 +2 → 可用 1；再加 2 会超过总数
  expectOk(await api(`/api/game-stock/${stock.id}/adjust`, {
    method: 'POST', body: { field: 'in_use', delta: 2 },
  }));
  expectError(await api(`/api/game-stock/${stock.id}/adjust`, {
    method: 'POST', body: { field: 'in_use', delta: 2 },
  }), 409, 'E_INVALID_STATE');

  // 总数不能低于在店数量
  expectError(await api(`/api/game-stock/${stock.id}/adjust`, {
    method: 'POST', body: { delta: -2 },
  }), 409, 'E_STOCK_INSUFFICIENT');

  // 在店 3 = 总数 3 → 可用 0，low_only 命中
  expectOk(await api(`/api/game-stock/${stock.id}/adjust`, {
    method: 'POST', body: { field: 'in_use', delta: 1 },
  }));
  const low = expectOk(await api('/api/game-stock?edition=PHYSICAL&low_only=1&q=实体'));
  assert.equal(low.length, 1);
  assert.equal(low[0].available_qty, 0);

  expectError(await api('/api/game-stock/not-a-stock-id/adjust', {
    method: 'POST', body: { delta: 1 },
  }), 404, 'E_NOT_FOUND');
  expectError(await api(`/api/game-stock/${stock.id}/adjust`, {
    method: 'POST', body: { delta: 1, field: 'bad' },
  }), 400, 'E_VALIDATION');

  const audits = expectOk(await api('/api/audit?action=game_stock.adjust'));
  assert.equal(audits.items.length, 3);
  assert.ok(expectOk(await api('/api/audit?action=game_stock.upsert')).items.length >= 2);
});

test('数字库存与账号授权对账：dry_run 只报告，正式对账写 ADJUST 流水', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const game = await createGame(api, { title: '数字游戏 H' });
  const stock = expectOk(await api('/api/game-stock', { method: 'PUT', body: {
    game_id: game.id, edition: 'DIGITAL', total_qty: 2, cost_cents: 6000, amortize_months: 12,
  } }));
  const account = await createAccount(api);
  const license = expectOk(await api(`/api/accounts/${account.id}/games`, {
    method: 'POST', body: { game_id: game.id, license_type: 'PURCHASE' },
  }));
  assert.equal(license.game_id, game.id);
  expectError(await api(`/api/accounts/${account.id}/games`, {
    method: 'POST', body: { game_id: game.id },
  }), 409, 'E_CONFLICT');

  const accountGames = expectOk(await api(`/api/accounts/${account.id}/games`));
  assert.equal(accountGames.length, 1);
  assert.equal(accountGames[0].title, '数字游戏 H');

  const before = expectOk(await api('/api/inventory/consistency'));
  assert.equal(before.consistent, false);
  assert.equal(before.items[0].current_qty, 2);
  assert.equal(before.items[0].license_qty, 1);
  assert.equal(before.items[0].delta, -1);

  const dry = expectOk(await api('/api/inventory/reconcile', {
    method: 'POST', body: { dry_run: true },
  }));
  assert.equal(dry.fixed, 0);
  assert.equal(dry.items[0].delta, -1);
  assert.equal(expectOk(await api('/api/game-stock?edition=DIGITAL'))[0].total_qty, 2);

  const fixed = expectOk(await api('/api/inventory/reconcile', {
    method: 'POST', body: { dry_run: false },
  }));
  assert.equal(fixed.fixed, 1);
  assert.equal(expectOk(await api('/api/game-stock?edition=DIGITAL'))[0].total_qty, 1);

  const after = expectOk(await api('/api/inventory/consistency'));
  assert.equal(after.consistent, true);
  assert.equal(after.items[0].delta, 0);

  const movements = expectOk(await api(`/api/game-stock/${stock.id}/movements`));
  assert.equal(movements.length, 1);
  assert.equal(movements[0].reason, 'ADJUST');
  assert.equal(movements[0].ref_type, 'RECONCILE');
  assert.equal(movements[0].qty_after, 1);

  const audits = expectOk(await api('/api/audit?action=inventory.reconcile'));
  assert.equal(audits.items.length, 2);
});

test('主机 CRUD、账号绑定唯一性与可玩数字游戏', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const room = await createRoom(api);
  const console1 = await createConsole(api, room.id, 'PS5-01');
  const console2 = await createConsole(api, room.id, 'PS5-02');

  const updated = expectOk(await api(`/api/consoles/${console1.id}`, {
    method: 'PUT', body: { status: 'MAINTENANCE', purchase_price_cents: 400000, purchase_date: '2026-01-01' },
  }));
  assert.equal(updated.status, 'MAINTENANCE');
  expectOk(await api(`/api/consoles/${console1.id}`, {
    method: 'PUT', body: { status: 'AVAILABLE' },
  }));

  const game = await createGame(api, { title: '账号数字游戏' });
  const account1 = await createAccount(api, { display_name: '账号一' });
  const account2 = await createAccount(api, { display_name: '账号二' });
  expectOk(await api(`/api/accounts/${account1.id}/games`, {
    method: 'POST', body: { game_id: game.id },
  }));

  assert.equal(expectOk(await api(`/api/consoles/${console1.id}/games`)).length, 0);

  const binding = expectOk(await api(`/api/consoles/${console1.id}/bind-account`, {
    method: 'POST', body: { account_id: account1.id },
  }));
  assert.equal(binding.active, 1);
  const playable = expectOk(await api(`/api/consoles/${console1.id}/games`));
  assert.equal(playable.length, 1);
  assert.equal(playable[0].id, game.id);
  assert.equal(playable[0].license_type, 'PURCHASE');
  assert.equal(playable[0].account_id, account1.id);

  // 换绑账号：旧绑定自动失效，可玩列表清空
  expectOk(await api(`/api/consoles/${console1.id}/bind-account`, {
    method: 'POST', body: { account_id: account2.id },
  }));
  assert.equal(expectOk(await api(`/api/consoles/${console1.id}/games`)).length, 0);

  // 账号一绑到第二台主机（从第一台移走）
  expectOk(await api(`/api/consoles/${console2.id}/bind-account`, {
    method: 'POST', body: { account_id: account1.id },
  }));
  assert.equal(expectOk(await api(`/api/consoles/${console2.id}/games`)).length, 1);

  const unbound = expectOk(await api(`/api/consoles/${console2.id}/unbind`, { method: 'POST', body: {} }));
  assert.equal(unbound.unbound, true);
  assert.equal(expectOk(await api(`/api/consoles/${console2.id}/games`)).length, 0);
  expectError(await api(`/api/consoles/${console2.id}/unbind`, { method: 'POST', body: {} }), 409, 'E_INVALID_STATE');

  expectError(await api(`/api/consoles/${console1.id}/bind-account`, {
    method: 'POST', body: { account_id: 'no-such-account' },
  }), 404, 'E_NOT_FOUND');

  // 被绑定历史/授权引用时不可删除
  expectError(await api(`/api/accounts/${account1.id}`, { method: 'DELETE' }), 409, 'E_CONFLICT');
  expectError(await api(`/api/consoles/${console1.id}`, { method: 'DELETE' }), 409, 'E_CONFLICT');

  // 无引用的主机可删除
  const console3 = await createConsole(api, room.id, 'PS5-03');
  expectOk(await api(`/api/consoles/${console3.id}`, { method: 'DELETE' }));

  const audits = expectOk(await api('/api/audit?action=console.bind'));
  assert.equal(audits.items.length, 3);
  assert.ok(expectOk(await api('/api/audit?action=console.unbind')).items.length === 1);
});

test('账号授权移除与账号 CRUD 审计', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const api = app.api;

  const game = await createGame(api, { title: '授权移除游戏' });
  const account = await createAccount(api);
  expectOk(await api(`/api/accounts/${account.id}/games`, {
    method: 'POST', body: { game_id: game.id, license_type: 'PS_PLUS' },
  }));
  const removed = expectOk(await api(`/api/accounts/${account.id}/games/${game.id}`, {
    method: 'DELETE',
  }));
  assert.equal(removed.deleted, true);
  expectError(await api(`/api/accounts/${account.id}/games/${game.id}`, {
    method: 'DELETE',
  }), 404, 'E_NOT_FOUND');

  const updated = expectOk(await api(`/api/accounts/${account.id}`, {
    method: 'PUT', body: { display_name: '改名账号', status: 'DISABLED' },
  }));
  assert.equal(updated.display_name, '改名账号');

  const list = expectOk(await api('/api/accounts?platform=PS5&q=改名'));
  assert.equal(list.length, 1);

  assert.ok(expectOk(await api('/api/audit?action=account.game_add')).items.length === 1);
  assert.ok(expectOk(await api('/api/audit?action=account.game_remove')).items.length === 1);
  assert.ok(expectOk(await api('/api/audit?action=account.update')).items.length === 1);
});
