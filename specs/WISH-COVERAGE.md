# Wish Coverage（generation 1）

> 每个 WISH 行必须有可执行的验收例；G4 由 `node_governance` 记录，证据在 G6。
> WISH 来源：`WISH.md`；REQ：`docs/REQ-001.md`；节点契约：`refs/dsh/nodes/**`。

| WISH | REQ | 节点 | 验收例（可执行） | 证据 |
|---|---|---|---|---|
| W-01 店铺数据 | FR-01 | core, api, ui.admin | `PUT /api/store {name:'测试店',address:'A路1号'}` 后 `GET /api/store` 返回新值；刷新页面仍显示 | G6 |
| W-02 房间数据 | FR-02, PR-3 | core, pricing, api, ui.admin | 新建“四人包”，`hourly_price_cents=8000`；91 分钟的单房费 = 16000 分（计费 120 分钟） | G6 |
| W-03 服务数据 | FR-03, PR-1..6 | core, pricing, api, ui.admin | 服务 6000 分/小时、含 1 手柄、加手柄 1000 分/小时；91 分钟 + 2 手柄 → 时间 12000 + 手柄 2000 = 14000 分 | G6 |
| W-04 商品数据 | FR-04 | core, api, ui.admin | 可乐售价 500/成本 200，卖 2 个：订单 +1000 分，商品库存 -2，成本核算 400 分 | G6 |
| W-05 商单多服务 | FR-10..13, PR-4 | pricing, orders, api, ui.op | 一张单含 2 条服务（各 6000 分/2 小时）+ 1 条房费（8000 分/2 小时）+ 2 瓶饮料（500）→ 小计 41000 分 | G6 |
| W-06 游戏库存 | FR-05, PR-6 | core, orders, api, ui.admin | 实体 G 共 3 张：开台后可用 2，关台后可用 3；数字 H 共 2 份，超卖开台返回 `E_STOCK_INSUFFICIENT` | G6 |
| W-07 主机-账号-数字游戏 | FR-06..08 | core, orders, api, ui.admin | 主机 C 绑定账号 A（A 拥有数字游戏 H）→ `GET /api/consoles/C/games` 含 H 且可开台；解绑后开台返回 `E_GAME_NOT_PLAYABLE` | G6 |
| W-08 游戏账号 | FR-07, FR-21 | core, api, ui.admin | 新建账号 A 并授权 2 个数字游戏；`POST /api/inventory/reconcile` 后数字库存总数 = 2，产生 1 条 ADJUST 流水 | G6 |
| W-09 前台经营记录 | FR-09..16 | orders, api, ui.op | 开台→关台→结算后，`GET /api/orders?date=今天` 返回 SETTLED 单，金额/明细与结算响应一致 | G6 |
| W-10 后台商品管理 | FR-04, FR-06 | api, ui.admin | 修改服务单价后，已结算单金额不变；新开单按新价，且订单行保存旧/新单价快照 | G6 |
| W-11 成本核算 | FR-17 | core, finance, api, ui.admin | 主机购入 400000 分、折旧 36 月、残值 0 → 月折旧 11111 分；`GET /api/finance/costs` 明细一致 | G6 |
| W-12 利润核算 | FR-18 | finance, api, ui.admin | 期间收入 20000、商品成本 3000、游戏摊销 2000、折旧 2000、费用 5000 → 毛利 15000、经营利润 8000 分 | G6 |
| W-13 计费明细/规则 | §5 PR-1..6 | pricing, orders, ui.op | 61 分钟按 90 分钟计费；90 分钟按 90 分钟；120 分钟按 120 分钟；30 分钟按 30 分钟；0 分钟 0；最低 60 分钟时 10 分钟按 60 | G6 |
| W-14 库存同步 | FR-21 | orders, api, ui.admin | 开台用掉 1 张实体碟后 `GET /api/game-stock` 的 `in_use_qty=1`、可用 2；关台后 `in_use_qty=0`、可用 3 | G6 |
| W-15 合规/储值 | FR-09, FR-13, FR-20 | core, orders, api, ui.op | 会员充 10000 分：收入不变、余额 10000；用储值消费 3000：余额 7000、收入 +3000；未勾选成年确认开台返回 `E_VALIDATION` | G6 |
| W-16 成本参数可配置 | FR-06, FR-17 | core, finance | 主机购入价从 400000 改为 600000（36 月）→ 月折旧 11111 → 16666 分，利润表随之变化 | G6 |
| W-17 经营效率 | FR-15, FR-16, FR-19, FR-25 | orders, finance, api, ui.op | 现金单 30000 分、交班清点 29000 → 差异 -1000 分；审计日志可查到该班次的结算动作 | G6 |
| W-18 可用性 | FR-22..24, NFR-1..8 | core, api, ui.op, ui.admin | 新目录 `npm start`（无 `npm install`）可启动；断网刷新页面可用；`node --test` 275 项全绿 | G6 |

## 证据索引（G6，2026-12-12）

- core：`refs/dsh/evidence/gamevault.core/1/G6`
- pricing：`refs/dsh/evidence/gamevault.pricing/2/G6`
- orders：`refs/dsh/evidence/gamevault.orders/1/G6`
- finance：`refs/dsh/evidence/gamevault.finance/1/G6`
- api：`refs/dsh/evidence/gamevault.api/1/G6`
- contracts：`refs/dsh/evidence/gamevault.contracts/1/G6`
- ui.op：`refs/dsh/evidence/gamevault.ui.op/3/G6`
- ui.admin：`refs/dsh/evidence/gamevault.ui.admin/1/G6`
- 根节点 G6：`refs/dsh/evidence/gamevault/2/G6`；G4（CIR + Wish Coverage + coverage）：`refs/dsh/evidence/gamevault/2/G4`
- ui.core：blocked（GAF 0.1.1-alpha.0 verifier checkout 死锁），见 `refs/dsh/ccr/gamevault.ui.core/1` 与 `docs/DELIVERY.md` §4。
- 说明：`node_governance` 记录 17 行（W-06 与 W-14 合并为“库存与使用后同步”一行）；本表保留 18 行便于逐条验收。
