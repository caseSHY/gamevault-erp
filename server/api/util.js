/**
 * API 层共享工具：字段解析（PATCH 语义）、查询参数、CSV 输出与时间格式化。
 * 只做「入参 → 强类型值」的转换，不包含业务规则。
 */
import { bool, dateStr, int, str } from '../lib/validate.js';

/**
 * 按规格解析创建入参：每个字段的 parse(value, name) 自带 required/default 规则。
 * 未知字段天然被忽略（只遍历 specs 的键）。
 */
export function parseCreate(body, specs) {
  const parsed = {};
  for (const [field, parse] of Object.entries(specs)) parsed[field] = parse(body[field], field);
  return parsed;
}

/** 按规格解析更新入参：只校验 body 中显式出现的字段（PATCH 语义）。 */
export function parsePatch(body, specs) {
  const parsed = {};
  for (const [field, parse] of Object.entries(specs)) {
    if (body[field] !== undefined) parsed[field] = parse(body[field], field);
  }
  return parsed;
}

/** 可选字符串查询参数（空串视为未提供）。 */
export function optionalStr(value, name, options = {}) {
  if (value === undefined || value === '') return undefined;
  return str(value, { ...options, name });
}

/** 可选日期查询参数（`YYYY-MM-DD`；空串视为未提供）。 */
export function optionalDate(value, name) {
  if (value === undefined || value === '') return undefined;
  return dateStr(value, { name });
}

/** 可选整数查询参数（空串视为未提供）。 */
export function optionalInt(value, name, options = {}) {
  if (value === undefined || value === '') return undefined;
  return int(value, { ...options, name });
}

/** 可选布尔查询参数（true/false/1/0；空串视为未提供）。 */
export function optionalBool(value, name) {
  if (value === undefined || value === '') return undefined;
  return bool(value, { name });
}

/** CSV 单元格转义：含逗号、引号或换行时加引号并把内部引号翻倍。 */
export function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

// CSV 时间统一按 Asia/Shanghai 输出（spec §5）。
const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** epoch 毫秒 → `YYYY-MM-DD HH:mm`（Asia/Shanghai）；空值返回空串。 */
export function formatDateTime(epochMs) {
  if (epochMs === null || epochMs === undefined) return '';
  const parts = {};
  for (const part of DATE_TIME_FORMATTER.formatToParts(new Date(Number(epochMs)))) {
    parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/**
 * 输出 CSV（UTF-8 BOM）并结束响应。
 * 调用后 res.writableEnded = true，app.js 会跳过 JSON 信封。
 */
export function sendCsv(res, filename, header, rows) {
  const lines = [
    header.map(csvCell).join(','),
    ...rows.map((row) => row.map(csvCell).join(',')),
  ];
  const body = `\uFEFF${lines.join('\r\n')}\r\n`;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}
