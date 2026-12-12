/**
 * 时间与营业日工具。
 * 约定：时间点用 epoch 毫秒；营业日用 'YYYY-MM-DD'，按门店时区（默认 Asia/Shanghai）计算。
 */
import { AppError } from './errors.js';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function invalid(name) {
  throw new AppError('E_VALIDATION', `${name} 不合法`, { field: name });
}

/** 用 UTC 构造时间点，兼容 0–99 年（避免 Date.UTC 的 1900 年偏移）。 */
function utcMs(year, month, day, hour = 0, minute = 0, second = 0) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** 某年某月的天数（month 为 1–12）。 */
export function daysInMonth(year, month) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isInteger(y) || y < 1 || y > 9999) invalid('year');
  if (!Number.isInteger(m) || m < 1 || m > 12) invalid('month');
  const date = new Date(0);
  date.setUTCFullYear(y, m, 0);
  date.setUTCHours(0, 0, 0, 0);
  return date.getUTCDate();
}

/** 解析并校验 'YYYY-MM-DD'（真实日历日期）。 */
function parseDateStr(dateStr, name = 'date') {
  if (typeof dateStr !== 'string') invalid(name);
  const matched = DATE_RE.exec(dateStr);
  if (!matched) invalid(name);
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  if (month < 1 || month > 12) invalid(name);
  if (day < 1 || day > daysInMonth(year, month)) invalid(name);
  return { year, month, day };
}

function createDateFormatter(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    invalid('timeZone');
  }
}

function createPartsFormatter(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    invalid('timeZone');
  }
}

/** 某时刻在指定时区相对 UTC 的偏移（毫秒）。 */
function timeZoneOffsetMs(epochMs, timeZone) {
  const formatter = createPartsFormatter(timeZone);
  const parts = {};
  for (const part of formatter.formatToParts(new Date(epochMs))) parts[part.type] = part.value;
  const asUtc = utcMs(
    Number(parts.year),
    Number(parts.month),
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - epochMs;
}

/**
 * 营业日：epoch 毫秒 → 指定时区的 'YYYY-MM-DD'。
 * 例：2026-01-01T16:30:00Z 在 Asia/Shanghai 为 2026-01-02 00:30 → '2026-01-02'。
 */
export function businessDate(epochMs, timeZone = 'Asia/Shanghai') {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) invalid('epochMs');
  return createDateFormatter(timeZone).format(new Date(epochMs));
}

/**
 * 营业日 'YYYY-MM-DD' 在该时区 00:00:00 的 epoch 毫秒。
 * 用两次迭代校正时区偏移，对夏令时切换日同样收敛。
 */
export function startOfBusinessDay(dateStr, timeZone = 'Asia/Shanghai') {
  const { year, month, day } = parseDateStr(dateStr);
  const utcMidnight = utcMs(year, month, day);
  let timestamp = utcMidnight;
  for (let i = 0; i < 2; i += 1) {
    timestamp = utcMidnight - timeZoneOffsetMs(timestamp, timeZone);
  }
  return timestamp;
}

/** 日期字符串加减天数（按日历日，不受时区/夏令时影响）。 */
export function addDays(dateStr, n) {
  const { year, month, day } = parseDateStr(dateStr);
  if (!Number.isInteger(n)) invalid('n');
  const shifted = new Date(utcMs(year, month, day) + n * 86400000);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

/** 某年某月的自然区间：{ from, to, days }。 */
export function monthRange(year, month) {
  const days = daysInMonth(year, month);
  const y = Number(year);
  const m = Number(month);
  return {
    from: `${y}-${pad2(m)}-01`,
    to: `${y}-${pad2(m)}-${pad2(days)}`,
    days,
  };
}

/** 时长（整分钟）：非负、向下取整；结束早于开始时按 0。 */
export function parseDurationMinutes(startAt, endAt) {
  if (typeof startAt !== 'number' || !Number.isFinite(startAt)) invalid('start_at');
  if (typeof endAt !== 'number' || !Number.isFinite(endAt)) invalid('end_at');
  return Math.max(0, Math.floor((endAt - startAt) / 60000));
}
