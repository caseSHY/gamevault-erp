/**
 * HTTP 请求体工具：读取并解析 JSON，空请求体视为 {}。
 */
import { AppError } from './errors.js';

/**
 * 读取 JSON 请求体。
 * @param {import('node:http').IncomingMessage} req
 * @param {{ limitBytes?: number }} [options]
 * @returns {Promise<unknown>} 解析后的 JSON（空 body → {}）
 */
export async function readJsonBody(req, { limitBytes = 1048576 } = {}) {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > limitBytes) {
        throw new AppError('E_VALIDATION', '请求体过大', { limitBytes });
      }
      chunks.push(buffer);
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('E_VALIDATION', '读取请求体失败');
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError('E_VALIDATION', '请求体不是合法 JSON');
  }
}
