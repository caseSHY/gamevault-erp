/**
 * 进程入口：读取配置 → 打开数据库并建表 → 启动 HTTP 服务。
 * `npm start` 即 `node server/main.js`；SIGINT/SIGTERM 优雅关闭（server → db → exit 0）。
 * 不自动 seed：无店铺数据时仅提示运行 `npm run seed`。
 */
import { loadConfig } from './config.js';
import { applySchema, openDatabase } from './db/index.js';
import { getStore } from './db/repos/store.js';
import { createApp } from './app.js';

const config = loadConfig();
const host = process.env.HOST ?? config.host ?? '127.0.0.1';

const db = openDatabase({ file: config.dbFile });
applySchema(db);

const server = createApp({ db, webRoot: config.webRoot });
server.listen(config.port, host, () => {
  console.log(
    `GameVault ERP http://${host}:${config.port}  db=${config.dbFile}  version=${config.appVersion}`,
  );
  if (!getStore(db)) {
    console.log('提示：未检测到店铺数据，请先运行 npm run seed');
  }
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`收到 ${signal}，正在关闭…`);
  server.close(() => {
    try {
      db.close();
    } finally {
      process.exit(0);
    }
  });
  // 兜底：有长连接时 2 秒后强制退出，避免挂死。
  setTimeout(() => {
    try {
      db.close();
    } catch {
      // 已关闭则忽略
    }
    process.exit(0);
  }, 2000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
