# GameVault — PS5 电玩店 ERP

单店、中文、零第三方依赖的电玩店经营系统：前台开台计时结算、后台数据管理、成本与利润核算。

- 需求：`docs/REQ-001.md`　架构：`docs/ARCH.md`　研究：`docs/RESEARCH.md`
- 原始愿望：`WISH.md`　覆盖矩阵：`specs/WISH-COVERAGE.md`
- 节点契约：`refs/dsh/nodes/**`（以 refs 为唯一状态源）

## 运行

```bash
npm start            # = node server/main.js，默认 http://127.0.0.1:5180
npm run seed         # 生成演示数据（--reset 可清库重建）
npm test             # = node --test
npm run backup       # 备份 data/gamevault.db
```

不需要 `npm install`：运行时只用 Node.js 标准库（`node:sqlite` / `node:http` / `node:test`），
要求 Node ≥ 22（开发环境 26）。

环境变量：`PORT`（默认 5180）、`DB_FILE`（默认 `data/gamevault.db`）、`TZ`（默认 `Asia/Shanghai`）。

## 功能

- 前台：开台（房间 + 多台主机/服务 + 游戏实体/数字 + 手柄 + 商品）、实时计价、加钟/关台、
  结算（会员折扣/手动优惠/储值支付）、取消、营业记录、交班对账。
- 后台：店铺、房间、服务、商品、游戏、主机、游戏账号、主机-账号绑定、会员储值、费用。
- 库存：游戏按“实体/数字”分别记数；开台扣减、关台恢复；数字游戏只能由绑定了对应账号的主机游玩；
  数字库存可与账号授权一键对账。
- 财务：商品成本（销售时快照）、主机月折旧、游戏月摊销、运营费用、毛利/经营利润、日结与销售构成。
- 合规：开台须确认已提示未成年人规则；储值充值不计收入、消费才确认收入；审计日志留痕。

## 数据与备份

数据在单个 SQLite 文件 `data/gamevault.db`（WAL 模式）。备份 = 先停止服务，再复制该文件
（或用 `npm run backup` 生成带时间戳的副本）。

## 测试

`node --test` 覆盖计费规则、库存同步、储值、成本利润与 HTTP 端到端流程。详见 `docs/ARCH.md`。
