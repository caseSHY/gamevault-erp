/**
 * 标识生成：主键使用 UUID，订单号使用营业日 + 序号的可读格式。
 */
import { randomUUID } from 'node:crypto';
import { dateStr, int } from './validate.js';

/** 新主键（v4 UUID）。 */
export function newId() {
  return randomUUID();
}

/**
 * 订单号：GV-YYYYMMDD-0001（seq 至少 4 位，超过 9999 时自然加宽）。
 * @param {string} businessDate 'YYYY-MM-DD'
 * @param {number} seq 从 1 开始的整数
 */
export function orderNo(businessDate, seq) {
  const date = dateStr(businessDate, { name: 'businessDate' });
  const sequence = int(seq, { min: 1, required: true, name: 'seq' });
  return `GV-${date.replaceAll('-', '')}-${String(sequence).padStart(4, '0')}`;
}
