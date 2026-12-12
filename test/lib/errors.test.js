/**
 * AppError / 错误码映射 / 错误归一化。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AppError,
  conflict,
  invalidState,
  isSqliteConstraint,
  notFound,
  toAppError,
  toHttpStatus,
  validation,
} from '../../server/lib/errors.js';

test('toHttpStatus：冻结的错误码映射与未知码 500', () => {
  assert.equal(toHttpStatus('E_VALIDATION'), 400);
  assert.equal(toHttpStatus('E_NOT_FOUND'), 404);
  assert.equal(toHttpStatus('E_METHOD_NOT_ALLOWED'), 405);
  assert.equal(toHttpStatus('E_CONFLICT'), 409);
  assert.equal(toHttpStatus('E_INVALID_STATE'), 409);
  assert.equal(toHttpStatus('E_STOCK_INSUFFICIENT'), 409);
  assert.equal(toHttpStatus('E_GAME_NOT_PLAYABLE'), 409);
  assert.equal(toHttpStatus('E_MEMBER_BALANCE'), 409);
  assert.equal(toHttpStatus('E_INTERNAL'), 500);
  assert.equal(toHttpStatus('E_UNKNOWN'), 500);
});

test('AppError 携带 code/details/status', () => {
  const err = new AppError('E_VALIDATION', '金额不合法', { field: 'amount_cents' });
  assert.ok(err instanceof Error);
  assert.equal(err.name, 'AppError');
  assert.equal(err.code, 'E_VALIDATION');
  assert.equal(err.status, 400);
  assert.deepEqual(err.details, { field: 'amount_cents' });
  assert.equal(err.message, '金额不合法');
});

test('错误构造助手使用稳定错误码', () => {
  assert.equal(notFound().code, 'E_NOT_FOUND');
  assert.equal(conflict().code, 'E_CONFLICT');
  assert.equal(invalidState().code, 'E_INVALID_STATE');
  assert.equal(validation().code, 'E_VALIDATION');
  assert.equal(notFound().status, 404);
  assert.equal(conflict('重复').message, '重复');
});

test('isSqliteConstraint：按 errcode 低 8 位判断 SQLITE_CONSTRAINT', () => {
  assert.equal(isSqliteConstraint(undefined), false);
  assert.equal(isSqliteConstraint(new Error('boom')), false);
  assert.equal(isSqliteConstraint({ errcode: 2067 }), true); // UNIQUE
  assert.equal(isSqliteConstraint({ errcode: 275 }), true); // CHECK
  assert.equal(isSqliteConstraint({ message: 'UNIQUE constraint failed: room.name' }), true);
});

test('toAppError：AppError 原样返回，SQLite 约束转 E_CONFLICT，未知错误隐藏细节', () => {
  const original = new AppError('E_NOT_FOUND', '不存在');
  assert.equal(toAppError(original), original);

  const unique = toAppError({
    code: 'ERR_SQLITE_ERROR',
    errcode: 2067,
    message: 'UNIQUE constraint failed: room.name',
  });
  assert.equal(unique.code, 'E_CONFLICT');
  assert.equal(unique.status, 409);
  assert.match(unique.message, /数据约束冲突/);

  const unknown = toAppError(new Error('内部数据库密码泄露风险'));
  assert.equal(unknown.code, 'E_INTERNAL');
  assert.equal(unknown.status, 500);
  assert.equal(unknown.message, '服务器内部错误');
  assert.equal(unknown.details, undefined);
});

test('toAppError：带已知 code 的普通错误可还原语义', () => {
  const err = Object.assign(new Error('余额不足'), { code: 'E_MEMBER_BALANCE' });
  const appError = toAppError(err);
  assert.equal(appError.code, 'E_MEMBER_BALANCE');
  assert.equal(appError.status, 409);
  assert.equal(appError.message, '余额不足');
});
