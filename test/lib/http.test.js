/**
 * readJsonBody：空 body、JSON 解析、大小限制。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readJsonBody } from '../../server/lib/http.js';

function requestFrom(chunks) {
  return Readable.from(chunks.map((chunk) => (typeof chunk === 'string' ? Buffer.from(chunk) : chunk)));
}

test('readJsonBody：解析 JSON 对象与数组', async () => {
  assert.deepEqual(await readJsonBody(requestFrom(['{"a":1,"b":[2,3]}'])), { a: 1, b: [2, 3] });
  assert.deepEqual(await readJsonBody(requestFrom([' [1,2] '])), [1, 2]);
  assert.deepEqual(await readJsonBody(requestFrom(['"text"'])), 'text');
});

test('readJsonBody：空 body 返回 {}', async () => {
  assert.deepEqual(await readJsonBody(requestFrom([])), {});
  assert.deepEqual(await readJsonBody(requestFrom(['   \n\t '])), {});
});

test('readJsonBody：分块读取', async () => {
  const body = JSON.stringify({ name: '张三', amount_cents: 12000 });
  const chunks = [];
  for (let index = 0; index < body.length; index += 5) chunks.push(body.slice(index, index + 5));
  assert.deepEqual(await readJsonBody(requestFrom(chunks)), { name: '张三', amount_cents: 12000 });
});

test('readJsonBody：非法 JSON 抛 E_VALIDATION', async () => {
  await assert.rejects(
    () => readJsonBody(requestFrom(['{not-json}'])),
    (err) => err.code === 'E_VALIDATION' && err.status === 400,
  );
});

test('readJsonBody：超过 limitBytes 抛 E_VALIDATION', async () => {
  await assert.rejects(
    () => readJsonBody(requestFrom(['{"key":"0123456789"}']), { limitBytes: 8 }),
    (err) => err.code === 'E_VALIDATION' && err.message === '请求体过大',
  );
});
