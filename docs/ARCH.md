# ARCH — GameVault 电玩店 ERP（generation 1）

> 状态：**frozen**。本文是系统级架构契约；每个节点的实现契约在 `refs/dsh/nodes/<id>/**`。
> 需求基线：`docs/REQ-001.md`。研究依据：`docs/RESEARCH.md`。
>
> **勘误（2026-12-12，generation 1，不改变语义）**：① 计费示例按 CCR `gamevault.pricing/1` 修正
> （90 分钟 → 90 分钟；91 分钟 → 120 分钟；手柄费按计费分钟折算）；② 订单表名统一为
> `orders` / `order_lines`（与 core 节点的 DDL 契约一致），`stock_movement` 增加 `field` 列。

## 1. 技术决策

| 决策 | 选择 | 理由 / 被否方案 |
|---|---|---|
| 运行时 | Node.js ≥ 22（本机 26.14） | 本机可用、标准库足够 |
| 依赖 | **零第三方依赖** | 断网可用、免构建、供应链风险低；`express/sqlite3` 等被否 |
| 数据库 | **`node:sqlite`（内置 SQLite）** | 单文件、事务、WAL；已实测 Node 26 可用 |
| 服务端 | `node:http` + 自写小路由 | 路由面小；框架依赖被否 |
| 前端 | 静态 ES Module SPA，无构建、无 CDN | 改完刷新即生效；保证断网可用 |
| 测试 | `node:test` + `node:assert/strict` | 标准库；无需安装 |
| 金额 | 整数**分**（`*_cents`） | 避免浮点误差；前端格式化 |
| 时间 | epoch 毫秒（`*_at`）；营业日按 `store.timezone` 计算 `YYYY-MM-DD` | 跨日单归属清晰 |
| 部署 | 单进程、单店；`npm start`（即 `node server/main.js`），默认端口 5180 | 门店收银机/笔记本直接跑 |

**运行事实**：端口 `PORT`（默认 5180）；数据库 `data/gamevault.db`（WAL）；静态根 `web/`；
时区默认 `Asia/Shanghai`；`node scripts/seed.js` 生成演示数据；`node --test` 跑全部测试。

## 2. 运行时结构

```
浏览器 (web/ SPA)
   │  fetch /api/* , 静态资源
   ▼
server/main.js ──► server/app.js（http.Server 组合）
   ├─ /api/*  → server/api/index.js（路由表→handler）→ services/orders|finance, db/repos
   ├─ 其他    → server/http/static.js（web/ 静态文件）
   └─ db      → server/db/index.js（node:sqlite, WAL, FK, 事务）
data/gamevault.db
```

请求信封：成功 `{ "ok": true, "data": ... }`；失败 `{ "ok": false, "error": { "code": "...", "message": "...", "details": ... } }`。
错误码：`E_VALIDATION`(400) `E_NOT_FOUND`(404) `E_CONFLICT`(409) `E_INVALID_STATE`(409)
`E_STOCK_INSUFFICIENT`(409) `E_GAME_NOT_PLAYABLE`(409) `E_MEMBER_BALANCE`(409)
`E_METHOD_NOT_ALLOWED`(405) `E_INTERNAL`(500)。

## 3. 仓库布局（文件所有者 = 节点）

```
package.json                     core
server/config.js                 core     # PORT, DB_FILE, TZ, APP_VERSION
server/lib/{errors,money,time,validate,id,http}.js   core
server/http/{static,router,respond}.js               core
server/db/index.js               core     # openDatabase/applySchema/withTransaction/nowMs
server/db/schema.sql             core
server/db/repos/*.js             core     # 所有表的数据访问（无业务编排）
server/domain/pricing.js          pricing # 纯函数计费引擎
server/services/orders.js         orders  # 开台/追加/关台/结算/取消/报价
server/services/inventory.js      orders  # 库存同步/可玩性/对账
server/services/finance.js        finance # 折旧/摊销/成本/利润
server/services/reports.js        finance # 看板/销售构成
server/api/index.js, handlers/*   api     # 路由与校验、错误映射
server/app.js, server/main.js     api     # http 组合与启动
scripts/seed.js, scripts/backup.js core
test/{db,lib,http}/**             core
test/pricing/**                   pricing
test/orders/**                    orders
test/finance/**                   finance
test/{api,e2e}/**                 api
web/index.html, web/css/app.css   ui.core
web/js/{app,api,ui}.js            ui.core
web/js/pages/dashboard.js         ui.core
web/js/pages/{front,orders}.js    ui.op
web/js/pages/{admin,inventory,members,finance}.js  ui.admin
docs/** , specs/** , README.md    A1（架构，不经节点）
```

## 4. 模块接口契约（跨节点 import 的精确面）

### 4.1 core → 全系统

```js
// server/db/index.js
openDatabase({ file })            // → DatabaseSync；自动 PRAGMA journal_mode=WAL, foreign_keys=ON, busy_timeout=5000
applySchema(db)                   // 幂等建表 + schema_meta.version = '1'
withTransaction(db, fn)           // BEGIN IMMEDIATE / COMMIT / ROLLBACK，fn 返回值透传
nowMs()                           // Date.now()
// server/lib/time.js
businessDate(epochMs, timeZone='Asia/Shanghai') // 'YYYY-MM-DD'
startOfBusinessDay(dateStr, timeZone)           // → epoch ms
monthRange(year, month)                          // → {from:'YYYY-MM-DD', to:'YYYY-MM-DD', days}
parseDurationMinutes(start_at, end_at)           // 非负整分钟
// server/lib/money.js
fenToYuan(cents) / yuanToFen(yuan)
prorateCents(hourly_cents, minutes)              // Math.round(h*m/60)
// server/lib/validate.js
v.int(v, {min,max,default}) v.str(v,{min,max,default,enum,required}) v.bool(v,{default})
v.dateStr(v) v.isoMs(v) v.array(v) v.oneOf(v, list)
// server/lib/errors.js
class AppError extends Error { constructor(code, message, details) }
notFound(msg), conflict(msg), invalidState(msg), validation(msg, details)
// server/http/router.js
createRouter(routes) // routes=[{method, path:'/api/rooms/:id', handler(ctx)}]
// ctx = { req, res, params, query, body, db, actor, method, path }
// server/http/static.js
serveStatic(req, res, {root:'web', fallback:'index.html'})
// server/http/respond.js
ok(res, data, status=200) / fail(res, err)
```

### 4.2 所有 repo 的约定（core 提供，orders/api 消费）

- 每个函数第一个参数是 `db`；返回值是**纯数据**（数据库行对象，snake_case），不做业务编排。
- `list*` 返回数组；`get*` 找不到返回 `undefined`（由调用方抛 `E_NOT_FOUND`）。
- `create*/update*` 不校验业务规则（由 service/api 层做）；数据库约束负责最后一道防线。
- 命名：`listRooms(db, {status} = {})`、`getRoom(db, id)`、`createRoom(db, input)`、
  `updateRoom(db, id, patch)`、`deleteRoom(db, id)`、`countRoomRefs(db, id)`。
- 特殊：`db/repos/gameStock.js` 的 `adjustGameStock(db, {game_id, edition, field:'total'|'in_use', delta, reason, ref_type, ref_id, note, actor})`
  必须原子更新对应字段、写 `stock_movement`（含 `field` 与 `qty_after`），并禁止负库存；数字库存对账为 `reconcileDigitalTotals(db,{actor,dry_run})`；
  `db/repos/account.js` 的 `bindAccount(db, {console_id, account_id, actor})` 负责唯一性约束与解绑旧账号；
  `db/repos/member.js` 的 `addMemberTxn(db, {member_id, kind, amount_cents, order_id, note, actor})`
  必须原子改余额、写流水、返回 `{ balance_after_cents }`，余额不得为负。

### 4.3 pricing（纯函数，无 IO）

```js
billMinutes({ start_at, end_at, policy='ROUND_HALF_THEN_HOUR', min_bill_minutes=0 })
  // → { duration_minutes, billed_minutes }
quoteServiceLine({ service, start_at, end_at, controller_count })
  // → { duration_minutes, billed_minutes, time_amount_cents, controller_amount_cents, amount_cents }
quoteRoomLine({ room, start_at, end_at })
  // → { duration_minutes, billed_minutes, amount_cents }
quoteProductLine({ product, quantity })
  // → { quantity, unit_price_cents, unit_cost_cents, amount_cents }
memberDiscount(subtotal_cents, discount_permille)   // → discount_cents
orderTotals({ lines, member_discount_permille=1000, manual_discount_cents=0 })
  // → { subtotal_cents, discount_cents, total_cents }
```
规则见 `REQ-001 §5`（PR-1..6）。实现必须与测试一一对应；非法输入抛 `TypeError`。

### 4.4 orders（业务编排）

```js
createOrder(db, { room_id, member_id?, customer_name?, customer_phone?, adult_confirmed,
                  operator, note?, start_at?, services:[{service_id, console_id?, game_id?,
                  edition?, controller_count?, start_at?}], products?:[{product_id, quantity}] })
addServiceLine(db, order_id, input)        // 同 services[] 单项
addProductLine(db, order_id, {product_id, quantity})
closeLine(db, order_id, line_id, {end_at, actor})
deleteLine(db, order_id, line_id, {actor})
closeOrder(db, order_id, {end_at, actor})
settleOrder(db, order_id, {payment_method, paid_cents?, manual_discount_cents?, member_id?, operator, note?})
cancelOrder(db, order_id, {reason, actor})
getOrderDetail(db, order_id)               // order + lines（含 service/game/product 名称）
listOrders(db, {status, from, to, room_id, member_id, q, limit, offset})
quote(db, input)                           // 不落库，返回与 createOrder 相同结构的价格预览
```
关键不变量：开台/关台必须与库存、主机状态、订单行状态在同一事务；价格快照写入行；
`order.subtotal/discount/total` 在结算时按 `orderTotals` 重算；已结算/已取消单不可再改。

### 4.5 finance（只读计算 + 费用）

```js
profitReport(db, {from, to})   // { from,to, revenue_cents, revenue_by_kind:{service,room,product},
                               //   cogs_cents, game_amortization_cents, gross_profit_cents,
                               //   console_depreciation_cents, expense_cents, operating_profit_cents,
                               //   gross_margin, operating_margin, days:[{date,revenue_cents,profit_cents}] }
costDetail(db, {from, to})     // { consoles:[{id,code,monthly_depreciation_cents,months_in_range}],
                               //   games:[{game_title, edition, monthly_amortization_cents,months_in_range}],
                               //   product_cogs:[...], expenses:[...] }
dailyReport(db, {date})        // 日结：单量、收入构成、支付方式、售出小时、商品销售、现金应缴
salesBreakdown(db, {from, to}) // 按服务/房间/商品/游戏/支付方式汇总
dashboard(db)                  // 今日指标 + 进行中 + 空闲主机 + 低库存 + 会员数
```

### 4.6 api（HTTP 面）

- 路由表见 §6；handler 位置 `server/api/handlers/<域>.js`，导出 `register(router)` 或具名函数。
- `server/app.js` 导出 `createApp({ db, webRoot }) → http.Server`（不监听）；
  `server/main.js` 监听端口并在 SIGINT 关闭 db。
- 所有写接口：校验 → service/repo → 写审计 → 响应；错误统一 `fail()`。
- 列表分页：`limit`（默认 100，最大 500）、`offset`（默认 0）。

### 4.7 ui.core（前端壳）→ ui.op / ui.admin

```html
<!-- web/index.html: <div id="app">，加载 ./js/app.js -->
```
```js
// web/js/api.js
api.get(path, query?) / api.post(path, body?) / api.put(path, body?) / api.patch(path, body?)
api.del(path) / api.quote(payload)   // 失败抛 Error(message) 且带 err.code
// web/js/ui.js
el(tag, attrs?, ...children)  table({columns, rows, empty, onRowClick})  modal({title, body, actions})
toast(msg, type='info')  openForm({title, fields, values, onSubmit})  confirmDialog(msg)
fmtMoney(cents)  fmtTime(ms)  fmtDuration(minutes)  badge(text, tone)  addStyle(css)
```
- 页面契约：`export default { title, async mount(root) }`；shell 按路由动态 import：
  `#/`→`./pages/dashboard.js`、`#/front`→`./pages/front.js`、`#/orders`→`./pages/orders.js`、
  `#/admin`→`./pages/admin.js`、`#/inventory`→`./pages/inventory.js`、`#/members`→`./pages/members.js`、
  `#/finance`→`./pages/finance.js`。缺失模块时 shell 显示“页面模块未安装”，不得白屏。
- 前端不得复制计费算法；价格预览一律调用 `api.quote`。

## 5. 数据模型（契约级）

> 完整 DDL 由 `gamevault.core` 在 `server/db/schema.sql` 实现；列名不可随意漂移。
> 所有表：金额 `*_cents INTEGER`，时间 epoch ms `INTEGER`，主键 `id TEXT`（uuid），
> 主数据带 `status TEXT`、`created_at INTEGER`、`updated_at INTEGER`。

| 表 | 关键列 | 约束 |
|---|---|---|
| `store` | id='default', name, address, city, phone, open_time, close_time, timezone, room_fee_enabled | 单行 |
| `room` | name, room_type(HALL/PRIVATE_2/PRIVATE_4/VIP), capacity, hourly_price_cents, status, sort_no | name 唯一 |
| `service` | name, console_type(PS5/PS5_PRO/XBOX_SERIES/SWITCH), play_mode(DISC/DIGITAL/BOTH), hourly_price_cents, extra_controller_price_cents, included_controllers, billing_policy, min_bill_minutes, status | name 唯一 |
| `product` | name, category(DRINK/SNACK/OTHER), price_cents, cost_cents, stock_qty, unit, status | stock_qty ≥ 0 |
| `game` | title, platform, publisher, status | (title, platform) 唯一 |
| `game_stock` | game_id, edition(PHYSICAL/DIGITAL), total_qty, in_use_qty, cost_cents, amortize_months, list_price_cents, acquired_at | UNIQUE(game_id, edition)；0≤in_use≤total |
| `stock_movement` | game_id, edition, field(total/in_use), delta, qty_after, reason, ref_type, ref_id, note, actor, created_at | 只增不改 |
| `console` | code 唯一, model, room_id, status(AVAILABLE/IN_USE/MAINTENANCE/RETIRED), purchase_price_cents, purchase_date, depreciation_months, residual_cents | code 唯一 |
| `game_account` | platform, account_email, display_name, region, status | 不存密码 |
| `account_game` | account_id, game_id, license_type(PURCHASE/PS_PLUS/TRIAL), status, acquired_at | UNIQUE(account_id,game_id) |
| `console_account` | console_id, account_id, since, active | 部分唯一：一台主机仅一个 active；一个账号仅一台 active |
| `member` | name, phone 唯一, level, discount_permille, balance_cents, total_recharge_cents, total_spent_cents, status | balance ≥ 0 |
| `member_txn` | member_id, kind(RECHARGE/CONSUME/REFUND/ADJUST), amount_cents, balance_after_cents, order_id, note, actor | 只增不改 |
| `orders` | order_no 唯一, room_id, member_id, customer_name, customer_phone, adult_confirmed, status(OPEN/SETTLED/CANCELLED), opened_at, closed_at, business_date, subtotal_cents, discount_cents, total_cents, paid_cents, payment_method, operator, note | status 只能前进 |
| `order_lines` | order_id, seq, kind(SERVICE/ROOM/PRODUCT), service_id, room_id, console_id, game_id, edition, product_id, start_at, end_at, duration_minutes, billed_minutes, hourly_price_cents, controller_count, controller_hourly_cents, quantity, unit_price_cents, unit_cost_cents, amount_cents, status(OPEN/CLOSED/CANCELLED) | 金额/单价快照 |
| `expense` | expense_date, category(RENT/SALARY/UTILITY/MARKETING/MAINTENANCE/OTHER), amount_cents, note | |
| `shift` | operator, opened_at, closed_at, opening_cash_cents, expected_cash_cents, counted_cash_cents, difference_cents, status(OPEN/CLOSED) | 同时至多一个 OPEN |
| `audit_log` | at, actor, action, entity, entity_id, detail_json, note | 只增不改 |
| `schema_meta` | key, value | version |

索引：`orders(business_date,status)`、`order_lines(order_id)`、`order_lines(status)`、`stock_movement(game_id,edition)`、
`audit_log(at)`、`member_txn(member_id)`、`console_account(console_id,active)`。

## 6. HTTP API 契约

**系统**：`GET /api/health`、`GET /api/meta`、`GET /api/dashboard`。

**基础数据**（GET 列表 / POST 新建 / PUT 更新 / DELETE 删除；被引用时删除返回 409 `E_CONFLICT`）：
`/api/store`(仅 GET/PUT)、`/api/rooms`、`/api/services`、`/api/products`、`/api/games`。

**库存与设备**：
`GET /api/game-stock?q=&edition=&low_only=`、`PUT /api/game-stock`（upsert {game_id, edition, total_qty, cost_cents, amortize_months, acquired_at}）、
`POST /api/game-stock/:id/adjust`（{delta, note}）、`GET /api/game-stock/:id/movements`、
`GET /api/inventory/consistency`、`POST /api/inventory/reconcile`、
`/api/consoles` CRUD、`POST /api/consoles/:id/bind-account`（{account_id}）、`POST /api/consoles/:id/unbind`、
`GET /api/consoles/:id/games`（该主机可玩的数字游戏）、
`/api/accounts` CRUD、`GET|POST /api/accounts/:id/games`、`DELETE /api/accounts/:id/games/:gameId`。

**会员**：`/api/members` CRUD、`GET /api/members/:id`、`GET /api/members/:id/transactions`、
`POST /api/members/:id/recharge`（{amount_cents, method, note}）、`POST /api/members/:id/refund`（{amount_cents, note}）。

**商单**：`GET /api/orders?status=&from=&to=&room_id=&member_id=&q=`、`POST /api/orders`、`GET /api/orders/:id`、
`POST /api/orders/:id/lines/service`、`POST /api/orders/:id/lines/product`、
`POST /api/orders/:id/lines/:lineId/close`、`DELETE /api/orders/:id/lines/:lineId`、
`POST /api/orders/:id/close`、`POST /api/orders/:id/settle`、`POST /api/orders/:id/cancel`、`POST /api/quote`。

**交班**：`GET /api/shifts`、`GET /api/shifts/current`、`POST /api/shifts/open`、`POST /api/shifts/:id/close`。

**财务**：`GET /api/finance/profit?from=&to=`、`GET /api/finance/daily?date=`、`GET /api/finance/costs?from=&to=`、
`/api/expenses` CRUD。

**报表/导出**：`GET /api/reports/sales?from=&to=`、`GET /api/audit?limit=&entity=&action=`、
`GET /api/export/orders.csv?from=&to=`、`GET /api/export/audit.csv`。

## 7. 节点分解（8 个实现节点 + 1 个根）

```mermaid
graph TD
  R[gamevault 根] --> C[core]
  R --> P[pricing]
  R --> O[orders]
  R --> F[finance]
  R --> A[api]
  R --> UC[ui.core]
  R --> UO[ui.op]
  R --> UA[ui.admin]
  P --> O
  C --> O
  C --> F
  C --> A
  P --> A
  O --> A
  F --> A
  UC --> UO
  UC --> UA
```

| 节点 | 交付 | 写作用域 |
|---|---|---|
| `gamevault.core` | Node 骨架、SQLite schema/迁移、全部 repo、lib、静态服务、seed/backup、core 测试 | `package.json` `server/config.js` `server/lib/**` `server/http/**` `server/db/**` `scripts/**` `test/{db,lib,http}/**` |
| `gamevault.pricing` | 纯计费引擎 + 穷举测试 | `server/domain/**` `test/pricing/**` |
| `gamevault.orders` | 开台/追加/关台/结算/取消/报价、库存同步、对账、订单测试 | `server/services/orders.js` `server/services/inventory.js` `test/orders/**` |
| `gamevault.finance` | 折旧/摊销/商品成本/费用/利润/日结/看板/销售构成 + 测试 | `server/services/finance.js` `server/services/reports.js` `test/finance/**` |
| `gamevault.api` | HTTP 路由/校验/错误映射/启动、API 与 E2E 测试 | `server/main.js` `server/app.js` `server/api/**` `test/{api,e2e}/**` |
| `gamevault.ui.core` | SPA 壳、API client、UI 组件、样式、看板页 | `web/index.html` `web/css/app.css` `web/js/app.js` `web/js/api.js` `web/js/ui.js` `web/js/pages/dashboard.js` |
| `gamevault.ui.op` | 前台开台/进行中/结算、营业记录/交班页 | `web/js/pages/front.js` `web/js/pages/orders.js` |
| `gamevault.ui.admin` | 基础数据/库存设备/会员/财务页 | `web/js/pages/{admin,inventory,members,finance}.js` |

**集成顺序（依赖决定）**：`pricing` + `core` →（integrate）→ `orders` → `finance` →（integrate）→
`api` →（integrate）→ `ui.core` → `ui.op` + `ui.admin` →（integrate）→ 根 → V4 验证。

## 8. 门禁与证据

| Gate | 证据 | 产生方式 |
|---|---|---|
| G0/G1 | 根/子节点 spec 冻结 + 创建事务 | `node_create` |
| G3 | 工作树 + scope 标记 | `node_work_start` + `node_scope` |
| G4 | CIR（概念一致性）+ Wish Coverage（每行含验收例）+ 覆盖证明 | `node_governance` / `node_decompose` |
| G5/G6 | 子节点 work ref + M2 自测证据；V4 独立验证 | `node_dispatch`、`node_integrate` |
| G7 | 发布标签与 bundle（仅当 `release.enabled=true` 且 stage 允许） | `node_release` |

**验证基线（V4 必跑）**：`node --test`；`node scripts/seed.js --reset`；启动后：
`/api/health` 200；开台→关台→结算 E2E；利润接口数字与手工计算一致；断网刷新 UI 可用；
浏览器控制台无报错（如环境允许截图）。

## 9. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| `node:sqlite` 行为差异（null-prototype、BigInt） | JSON/断言异常 | core 统一用 `JSON` 可序列化行；金额/时间都在安全整数内；测试覆盖 |
| 跨节点接口漂移 | 集成失败 | §4 冻结函数名/字段名；api 只做薄封装；集成后跑全量测试 |
| 前端无构建导致模块缺失白屏 | 影响验收 | shell 对 import 失败降级提示；ui.core 先集成 |
| 计费边界（30/31 分钟、跨日、最低消费） | 收错钱 | pricing 穷举测试 + E2E 固定用例 |
| 储值当收入 | 利润虚高/合规风险 | 充值不计收入；结算才计收入；测试断言 |
| 日期时区 | 营业日错 | 统一 `businessDate()`；跨日 E2E |
