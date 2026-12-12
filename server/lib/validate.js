/**
 * 入参校验工具：失败统一抛 E_VALIDATION，details 至少包含 field。
 * 允许查询串/表单里的数字字符串，boolean 只接受明确的真假取值。
 */
import { AppError } from './errors.js';

function reject(name) {
  const field = name ?? '参数';
  throw new AppError('E_VALIDATION', `${field} 不合法`, { field });
}

function isEmpty(value) {
  return value === undefined || value === null || value === '';
}

/** 整数：支持数字或 `^-?\d+$` 字符串；可选 min/max/default/required。 */
export function int(value, { min, max, default: defaultValue, required = false, name } = {}) {
  if (isEmpty(value)) {
    if (defaultValue !== undefined) return defaultValue;
    if (required) reject(name);
    return undefined;
  }
  let parsed = value;
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    if (!/^-?\d+$/.test(trimmed)) reject(name);
    parsed = Number(trimmed);
  }
  if (typeof parsed !== 'number' || !Number.isInteger(parsed)) reject(name);
  if (min !== undefined && parsed < min) reject(name);
  if (max !== undefined && parsed > max) reject(name);
  return parsed;
}

/** 字符串：去首尾空白；可选 min/max 长度、enum、default、required。 */
export function str(value, { min = 0, max, default: defaultValue, enum: allowed, required = false, name } = {}) {
  if (isEmpty(value)) {
    if (defaultValue !== undefined) return defaultValue;
    if (required) reject(name);
    return undefined;
  }
  if (typeof value !== 'string') reject(name);
  const parsed = value.trim();
  if (parsed === '' && required) reject(name);
  if (parsed.length < min) reject(name);
  if (max !== undefined && parsed.length > max) reject(name);
  if (allowed && !allowed.includes(parsed)) reject(name);
  return parsed;
}

/** 布尔：接受 true/false、1/0、'true'/'false'/'1'/'0'。 */
export function bool(value, { default: defaultValue, name } = {}) {
  if (value === undefined || value === null) {
    if (defaultValue !== undefined) return defaultValue;
    reject(name);
  }
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  reject(name);
}

/** 枚举：值必须命中列表；可选 default。 */
export function oneOf(value, list, { default: defaultValue, name } = {}) {
  if (isEmpty(value)) {
    if (defaultValue !== undefined) return defaultValue;
    reject(name);
  }
  if (!Array.isArray(list) || !list.includes(value)) reject(name);
  return value;
}

/** 日期字符串：严格 'YYYY-MM-DD' 且为真实日历日。 */
export function dateStr(value, { name } = {}) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) reject(name);
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    reject(name);
  }
  return value;
}

/** epoch 毫秒：整数（允许数字字符串），不限制正负，便于测试历史时间。 */
export function ms(value, { name } = {}) {
  let parsed = value;
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    if (!/^-?\d+$/.test(trimmed)) reject(name);
    parsed = Number(trimmed);
  }
  if (typeof parsed !== 'number' || !Number.isInteger(parsed)) reject(name);
  return parsed;
}

/** 数组：必须是 Array；可选 default。 */
export function array(value, { default: defaultValue, name } = {}) {
  if (value === undefined || value === null) {
    if (defaultValue !== undefined) return defaultValue;
    reject(name);
  }
  if (!Array.isArray(value)) reject(name);
  return value;
}
