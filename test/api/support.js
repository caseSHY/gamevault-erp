/**
 * API/E2E 测试共享夹具：
 * - 每个测试独立临时目录 + SQLite 文件 + 独立 http.Server(127.0.0.1:0)
 * - 通过 fetch 调用真实 HTTP 接口，不 mock
 * - close() 关闭 server/db 并删除临时目录
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applySchema, openDatabase } from '../../server/db/index.js';
import { createApp } from '../../server/app.js';

const DEFAULT_INDEX_HTML =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>GameVault</title></head>' +
  '<body><div id="app">GameVault 测试壳</div></body></html>';

/** 建临时 DB、店铺行、静态目录。 */
function prepareEnvironment({ webRoot } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gamevault-api-'));
  const db = openDatabase({ file: path.join(dir, 'test.db') });
  applySchema(db);
  const now = Date.now();
  db.prepare(
    `INSERT INTO store
       (id, name, address, city, phone, open_time, close_time, timezone,
        room_fee_enabled, created_at, updated_at)
     VALUES ('default', '测试电玩店', '测试路 1 号', '上海', '021-00000000',
             '10:00', '23:00', 'Asia/Shanghai', 1, ?, ?)`,
  ).run(now, now);

  let root = webRoot;
  if (root === undefined) {
    root = path.join(dir, 'web');
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, 'index.html'), DEFAULT_INDEX_HTML);
  }
  return { dir, db, webRoot: root };
}

/**
 * 启动测试应用。
 * @param {{webRoot?: string, useStore?: boolean}} [options]
 */
export async function startApp({ webRoot } = {}) {
  const env = prepareEnvironment({ webRoot });
  const server = createApp({ db: env.db, webRoot: env.webRoot });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let closed = false;

  /**
   * 调用接口。
   * @param {string} pathName 形如 `/api/health`
   * @param {{method?:string, body?:unknown, headers?:Record<string,string>}} [options]
   */
  async function api(pathName, { method = 'GET', body, headers = {} } = {}) {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const response = await fetch(baseUrl + pathName, init);
    const buffer = Buffer.from(await response.arrayBuffer());
    // Buffer.toString 保留 BOM，便于断言 CSV 的 UTF-8 BOM。
    const text = buffer.toString('utf8');
    const contentType = response.headers.get('content-type') ?? '';
    let json = null;
    if (contentType.includes('application/json')) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return {
      status: response.status,
      headers: response.headers,
      contentType,
      text,
      buffer,
      json,
    };
  }

  async function close() {
    if (closed) return;
    closed = true;
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    try {
      env.db.close();
    } catch {
      // 已关闭则忽略
    }
    rmSync(env.dir, { recursive: true, force: true });
  }

  return { db: env.db, server, baseUrl, api, close, dir: env.dir, webRoot: env.webRoot };
}

/** 断言成功信封并返回 data。 */
export function expectOk(result) {
  assert.equal(result.status, 200, `期望 200，实际 ${result.status}：${result.text.slice(0, 500)}`);
  assert.equal(result.json?.ok, true, `期望 ok:true：${result.text.slice(0, 500)}`);
  return result.json.data;
}

/** 断言错误信封（状态码 + 错误码）并返回 error。 */
export function expectError(result, status, code) {
  assert.equal(result.status, status, `期望状态 ${status}，实际 ${result.status}：${result.text.slice(0, 500)}`);
  assert.equal(result.json?.ok, false, `期望 ok:false：${result.text.slice(0, 500)}`);
  assert.equal(result.json.error.code, code);
  assert.equal(typeof result.json.error.message, 'string');
  return result.json.error;
}
