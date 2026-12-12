# GameVault — PS5 电玩店 ERP

单店、中文、**零第三方依赖**的电玩店经营系统：前台开台计时结算、后台数据管理、游戏/主机/账号库存、
成本与利润核算。数据存单个 SQLite 文件，`npm start` 即用，断网可用。

![经营看板](docs/screenshots/dashboard.png)

## 运行

```bash
npm start            # = node server/main.js，默认 http://127.0.0.1:5180
npm run seed         # 生成演示数据（--reset 清库重建）
npm test             # = node --test（275 项，含 UI 冒烟）
npm run backup       # 备份 data/gamevault.db（VACUUM INTO）
```

不需要 `npm install`：只用 Node.js 标准库（`node:sqlite` / `node:http` / `node:test`），
要求 Node ≥ 22（开发环境 26.14）。

环境变量：`PORT`（默认 5180）、`HOST`（默认 127.0.0.1）、`DB_FILE`（默认 `data/gamevault.db`）、
`TZ`（默认 `Asia/Shanghai`）。

## 功能

- **前台**：开台（房间 + 多台主机/服务 + 游戏实体/数字 + 加量手柄 + 商品）、实时报价、
  加钟/关明细、结算（会员折扣/手动优惠/储值支付/找零）、取消、营业记录、交班对账。
- **计费**：按小时计价；`ROUND_HALF_THEN_HOUR` 规则——超过半小时不足一小时按一小时、
  半小时以内按半小时；最低 60 分钟可配；加量手柄按小时加价；房费按房间小时价；
  所有单价在开台时快照，之后改价不影响历史单。
- **后台**：店铺、房间、服务、商品、游戏、主机资产、游戏账号、主机-账号绑定、会员储值、费用。
- **库存**：游戏按“实体/数字”分别记数；开台扣减、关台恢复；数字游戏只能由绑定了对应账号的主机游玩；
  数字库存可与账号授权一键对账。
- **财务**：商品成本（销售时快照）、主机月折旧、游戏月摊销、运营费用、毛利/经营利润、
  日结、收入构成与按日趋势。
- **合规**：开台须确认“已提示未成年人规则/已成年”；储值充值不计收入、消费才确认收入；
  写操作审计留痕；账号不存密码，不提供账号出租功能。

## 页面

| 页面 | 截图 |
|---|---|
| 看板 | ![看板](docs/screenshots/dashboard.png) |
| 前台开台/进行中 | ![前台](docs/screenshots/front.png) |
| 营业记录/交班 | ![营业记录](docs/screenshots/orders.png) |
| 基础数据 | ![基础数据](docs/screenshots/admin.png) |
| 库存与设备 | ![库存设备](docs/screenshots/inventory.png) |
| 财务 | ![财务](docs/screenshots/finance.png) |
| 会员 | ![会员](docs/screenshots/members.png) |

## 文档

- 需求基线：`docs/REQ-001.md`　架构：`docs/ARCH.md`　行业研究：`docs/RESEARCH.md`
- 原始愿望：`WISH.md`　覆盖矩阵：`specs/WISH-COVERAGE.md`　交付报告：`docs/DELIVERY.md`
- 节点契约与证据：`refs/dsh/**`（以 refs 为唯一契约状态源；master 是集成后的交付快照）

## 数据与备份

数据在单个 SQLite 文件（WAL 模式）。备份 = 停止服务后复制该文件，或执行 `npm run backup`
生成带时间戳副本；`data/` 不入 Git。
