/**
 * 金额工具：系统内一律使用整数「分」，只在展示时换算成「元」。
 */
import { AppError } from './errors.js';

function assertNonNegativeInt(value, name) {
  if (!Number.isInteger(value) || value < 0) {
    throw new AppError('E_VALIDATION', `${name} 必须为非负整数`, { field: name });
  }
  return value;
}

/**
 * 按分钟比例折算金额：Math.round(hourly_cents * minutes / 60)。
 * 先乘后除，避免先除造成的精度损失。
 */
export function prorateCents(hourlyCents, minutes) {
  assertNonNegativeInt(hourlyCents, 'hourly_cents');
  assertNonNegativeInt(minutes, 'minutes');
  return Math.round((hourlyCents * minutes) / 60);
}

/** 分 → 元（数值，仅用于展示；存储仍用分）。 */
export function fenToYuan(cents) {
  if (!Number.isInteger(cents)) {
    throw new AppError('E_VALIDATION', 'cents 必须为整数分', { field: 'cents' });
  }
  return cents / 100;
}

/** 元 → 分（四舍五入到整数分；接受数字或数字字符串）。 */
export function yuanToFen(yuan) {
  let value = yuan;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      throw new AppError('E_VALIDATION', 'yuan 不合法', { field: 'yuan' });
    }
    value = Number(trimmed);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AppError('E_VALIDATION', 'yuan 必须为数字', { field: 'yuan' });
  }
  return Math.round(value * 100);
}
