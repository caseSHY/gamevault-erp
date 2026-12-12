/**
 * 响应信封：成功/失败结构、状态码、未知错误不泄露堆栈。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fail, ok } from '../../server/http/respond.js';
import { AppError, notFound, validation } from '../../server/lib/errors.js';

function fakeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: undefined,
    writableEnded: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body) {
      this.body = body;
      this.writableEnded = true;
    },
  };
}

function parsed(res) {
  return JSON.parse(res.body);
}

test('ok：默认 200 与成功信封', () => {
  const res = fakeResponse();
  ok(res, { items: [1, 2] });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /application\/json/);
  assert.deepEqual(parsed(res), { ok: true, data: { items: [1, 2] } });
});

test('ok：自定义状态码，data 缺省输出 null', () => {
  const res = fakeResponse();
  ok(res, undefined, 201);
  assert.equal(res.statusCode, 201);
  assert.deepEqual(parsed(res), { ok: true, data: null });
});

test('ok：已结束的响应不重复写入', () => {
  const res = fakeResponse();
  ok(res, 1);
  const firstBody = res.body;
  ok(res, 2);
  assert.equal(res.body, firstBody);
});

test('fail：AppError 按映射输出状态与错误信封', () => {
  const res = fakeResponse();
  fail(res, notFound('房间不存在'));
  assert.equal(res.statusCode, 404);
  assert.deepEqual(parsed(res), {
    ok: false,
    error: { code: 'E_NOT_FOUND', message: '房间不存在' },
  });
});

test('fail：details 随错误输出', () => {
  const res = fakeResponse();
  fail(res, validation('参数不合法', { field: 'amount_cents' }));
  assert.equal(res.statusCode, 400);
  assert.deepEqual(parsed(res).error.details, { field: 'amount_cents' });
});

test('fail：未知错误 500，不泄露原始消息与堆栈', () => {
  const res = fakeResponse();
  const err = new Error('sqlite 内部路径 /secret.db 打开失败');
  err.stack = 'SECRET STACK';
  fail(res, err);
  assert.equal(res.statusCode, 500);
  const payload = parsed(res);
  assert.deepEqual(payload, {
    ok: false,
    error: { code: 'E_INTERNAL', message: '服务器内部错误' },
  });
  assert.equal(JSON.stringify(payload).includes('SECRET STACK'), false);
  assert.equal(JSON.stringify(payload).includes('/secret.db'), false);
});

test('fail：SQLite 约束错误转 409 E_CONFLICT', () => {
  const res = fakeResponse();
  fail(res, {
    code: 'ERR_SQLITE_ERROR',
    errcode: 2067,
    message: 'UNIQUE constraint failed: room.name',
  });
  assert.equal(res.statusCode, 409);
  assert.equal(parsed(res).error.code, 'E_CONFLICT');
});

test('fail：E_METHOD_NOT_ALLOWED → 405', () => {
  const res = fakeResponse();
  fail(res, new AppError('E_METHOD_NOT_ALLOWED', '方法不允许'));
  assert.equal(res.statusCode, 405);
});
