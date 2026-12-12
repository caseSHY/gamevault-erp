/**
 * 入参校验工具：类型/边界/默认值/枚举/错误结构。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  array,
  bool,
  dateStr,
  int,
  ms,
  oneOf,
  str,
} from '../../server/lib/validate.js';

function isValidationError(field) {
  return (err) => {
    assert.equal(err.code, 'E_VALIDATION');
    assert.equal(err.status, 400);
    assert.match(err.message, /不合法/);
    assert.deepEqual(err.details, { field });
    return true;
  };
}

test('int：默认值、边界、数字字符串', () => {
  assert.equal(int(5), 5);
  assert.equal(int('42'), 42);
  assert.equal(int(undefined, { default: 0 }), 0);
  assert.equal(int(undefined), undefined);
  assert.equal(int(3, { min: 1, max: 5 }), 3);
  assert.throws(() => int(0, { min: 1 }), isValidationError('参数'));
  assert.throws(() => int(6, { max: 5, name: 'limit' }), isValidationError('limit'));
  assert.throws(() => int(undefined, { required: true, name: 'age' }), isValidationError('age'));
  assert.throws(() => int('5.5', { name: 'age' }), isValidationError('age'));
  assert.equal(int(''), undefined); // 空字符串视为未提供
  assert.throws(() => int('', { required: true, name: 'age' }), isValidationError('age'));
  assert.throws(() => int(true, { name: 'age' }), isValidationError('age'));
  assert.throws(() => int(1.5, { name: 'age' }), isValidationError('age'));
});

test('str：去空白、长度、枚举、required', () => {
  assert.equal(str('  张三  '), '张三');
  assert.equal(str(undefined, { default: 'ACTIVE' }), 'ACTIVE');
  assert.equal(str(undefined), undefined);
  assert.equal(str('ACTIVE', { enum: ['ACTIVE', 'DISABLED'] }), 'ACTIVE');
  assert.throws(() => str('XX', { enum: ['ACTIVE'], name: 'status' }), isValidationError('status'));
  assert.throws(() => str('ab', { min: 3, name: 'name' }), isValidationError('name'));
  assert.throws(() => str('abcd', { max: 3, name: 'name' }), isValidationError('name'));
  assert.throws(() => str('', { required: true, name: 'name' }), isValidationError('name'));
  assert.throws(() => str(1, { name: 'name' }), isValidationError('name'));
});

test('bool：布尔、0/1、字符串真假、默认值', () => {
  assert.equal(bool(true), true);
  assert.equal(bool(false), false);
  assert.equal(bool(1), true);
  assert.equal(bool(0), false);
  assert.equal(bool('true'), true);
  assert.equal(bool('false'), false);
  assert.equal(bool('1'), true);
  assert.equal(bool('0'), false);
  assert.equal(bool(undefined, { default: false }), false);
  assert.throws(() => bool(undefined, { name: 'adult_confirmed' }), isValidationError('adult_confirmed'));
  assert.throws(() => bool('yes', { name: 'adult_confirmed' }), isValidationError('adult_confirmed'));
  assert.throws(() => bool(2, { name: 'adult_confirmed' }), isValidationError('adult_confirmed'));
});

test('oneOf：枚举与默认值', () => {
  assert.equal(oneOf('PS5', ['PS5', 'SWITCH']), 'PS5');
  assert.equal(oneOf(undefined, ['PS5'], { default: 'PS5' }), 'PS5');
  assert.throws(() => oneOf('XBOX_SERIES', ['PS5'], { name: 'platform' }), isValidationError('platform'));
  assert.throws(() => oneOf(undefined, ['PS5'], { name: 'platform' }), isValidationError('platform'));
});

test('dateStr / ms / array', () => {
  assert.equal(dateStr('2026-01-02'), '2026-01-02');
  assert.equal(dateStr('2024-02-29'), '2024-02-29');
  const dateError = isValidationError('date');
  assert.throws(() => dateStr('2026-02-29', { name: 'date' }), dateError);
  assert.throws(() => dateStr('2026/01/02', { name: 'date' }), dateError);
  assert.throws(() => dateStr(null, { name: 'date' }), dateError);

  assert.equal(ms(1735689600000), 1735689600000);
  assert.equal(ms('1735689600000'), 1735689600000);
  assert.throws(() => ms('abc', { name: 'at' }), isValidationError('at'));
  assert.throws(() => ms(1.5, { name: 'at' }), isValidationError('at'));

  const list = [{ id: 1 }];
  assert.equal(array(list), list);
  assert.deepEqual(array(undefined, { default: [] }), []);
  assert.throws(() => array('no', { name: 'lines' }), isValidationError('lines'));
  assert.throws(() => array(undefined, { name: 'lines' }), isValidationError('lines'));
});
