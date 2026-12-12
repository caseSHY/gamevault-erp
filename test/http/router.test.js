/**
 * 路由匹配：参数、尾斜杠归一化、405/404。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../../server/http/router.js';

const roomsHandler = () => 'rooms';
const roomHandler = () => 'room';

const router = createRouter([
  { method: 'GET', path: '/api/rooms', handler: roomsHandler },
  { method: 'GET', path: '/api/rooms/:id', handler: roomHandler },
  { method: 'DELETE', path: '/api/rooms/:id', handler: roomHandler },
  { method: 'GET', path: '/', handler: () => 'root' },
]);

test('router.match：静态路径与 :param 参数匹配', () => {
  const listMatch = router.match('GET', '/api/rooms');
  assert.equal(listMatch.handler, roomsHandler);
  assert.deepEqual(listMatch.params, {});

  const detail = router.match('GET', '/api/rooms/abc-123');
  assert.equal(detail.handler, roomHandler);
  assert.deepEqual(detail.params, { id: 'abc-123' });
});

test('router.match：尾斜杠归一化、忽略 query/hash', () => {
  assert.equal(router.match('GET', '/api/rooms/').handler, roomsHandler);
  assert.equal(router.match('GET', '/api/rooms/abc/').handler, roomHandler);
  assert.deepEqual(router.match('GET', '/api/rooms/abc?x=1').params, { id: 'abc' });
  assert.equal(router.match('GET', '/').handler(), 'root');
});

test('router.match：方法不匹配返回 E_METHOD_NOT_ALLOWED', () => {
  const result = router.match('POST', '/api/rooms');
  assert.equal(result.error, 'E_METHOD_NOT_ALLOWED');
  assert.equal(result.handler, undefined);
});

test('router.match：路径不存在返回 E_NOT_FOUND', () => {
  assert.equal(router.match('GET', '/api/unknown').error, 'E_NOT_FOUND');
  assert.equal(router.match('GET', '/api/rooms/abc/extra').error, 'E_NOT_FOUND');
  assert.equal(router.match('GET', '/api/rooms//abc').error, 'E_NOT_FOUND');
  // 多个尾斜杠归一化为同一路径
  assert.equal(router.match('GET', '/api/rooms//').handler, roomsHandler);
});

test('router.match：URL 编码参数被解码，非法编码保留原文', () => {
  assert.deepEqual(router.match('GET', '/api/rooms/%E4%B8%AD%E6%96%87').params, { id: '中文' });
  assert.deepEqual(router.match('GET', '/api/rooms/%E0%A4%A').params, { id: '%E0%A4%A' });
});

test('createRouter：非法路由定义抛 E_VALIDATION', () => {
  assert.throws(() => createRouter([{ method: 'GET' }]), (err) => err.code === 'E_VALIDATION');
  assert.throws(() => createRouter('not-array'), (err) => err.code === 'E_VALIDATION');
});
