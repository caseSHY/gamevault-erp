/**
 * API 路由装配：把各 handler 模块导出的 routes(db) 拼成一个 core router。
 * app.js 只依赖本文件，不直接引用具体 handler 模块（spec Internal）。
 */
import { createRouter } from '../http/router.js';
import * as accounts from './handlers/accounts.js';
import * as consoles from './handlers/consoles.js';
import * as exportHandlers from './handlers/exports.js';
import * as finance from './handlers/finance.js';
import * as gameStock from './handlers/gameStock.js';
import * as games from './handlers/games.js';
import * as inventory from './handlers/inventory.js';
import * as members from './handlers/members.js';
import * as orders from './handlers/orders.js';
import * as products from './handlers/products.js';
import * as reports from './handlers/reports.js';
import * as rooms from './handlers/rooms.js';
import * as services from './handlers/services.js';
import * as shifts from './handlers/shifts.js';
import * as store from './handlers/store.js';
import * as system from './handlers/system.js';

/** 注册顺序：系统/主数据 → 设备/库存 → 会员/订单/交班 → 财务/报表/导出。 */
const MODULES = [
  system,
  store,
  rooms,
  services,
  products,
  games,
  gameStock,
  inventory,
  consoles,
  accounts,
  members,
  orders,
  shifts,
  finance,
  reports,
  exportHandlers,
];

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{match: Function}}
 */
export function buildRouter(db) {
  const routes = [];
  for (const module of MODULES) routes.push(...module.routes(db));
  return createRouter(routes);
}
