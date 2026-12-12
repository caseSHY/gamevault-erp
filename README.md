# GameVault — PS5 电玩店 ERP

> **实验声明**：本仓库是 **DeepSeek Harness** 的 **GAF（Git-native Agent Federation）插件
> `0.1.1-alpha.0`** 的一次**实验性开发产物**，不是生产级 ERP。
> 整个项目由该插件下的 A1（架构）/ M2（实现）/ V4（独立验证）三类 agent 按
> `WISH → REQ → ARCH → 节点契约 → 实现 → 独立验证 → 集成` 的流程生成。
> GAF 的权威状态在开发机本地 `refs/dsh/**`，公开仓库只包含**物化后的集成快照**。
> 实验目的：验证「意图 → 冻结契约 → 多 agent 实现 → 证据化验收」这条链路能否完整跑通。

单店、中文、**零第三方依赖**的电玩店经营系统：前台开台计时结算、后台数据管理、游戏/主机/账号库存、
成本与利润核算。数据存单个 SQLite 文件，`npm start` 即用，断网可用。

![经营看板](docs/screenshots/dashboard.png)

## 许愿提示词（原文）

下面这段就是驱动整个项目的原始 WISH，未做改写：

```text
搭建一个具备数据库的简单的特化的电玩店erp系统：
1.可以编辑经营店铺数据（地点，等）
2.可以编辑经营房间数据（房型，价格等）
3.可以编辑经营服务数据（游戏机类型，每小时单价/手柄加量，每小时单价等）
4.可以编辑经营商品数据（饮料类型，每个单价等）
5.一个商单可以有多个服务增加。最后根据设置的经营数据计算收费。
增加：游戏库存数据（实体，数字，个数）游戏机和库存关系数据（游戏机账号-数字游戏情况。）
游戏账号数据（和数字游戏息息相关）
以上是我能想到的要求。
另外请查询ps5电玩店2022-2026年相关的文字内容思考补充成一个完整的店铺经营系统。
具备前台经营记录，后台商品管理，最好还有成本核算和利润核算的页面。
基本信息：游戏机类型，游戏选择（正版碟，数字版）【需要在使用后同步，让自己知道剩余库存】，开始时间，结束时间，经过时长，每小时单价：游玩价格（超过半小时不足一小时按一小时计算）
（增加一个手柄每小时增加xxx元，可选）、（饮料销售xxx类型，xxx单价每个，销售个数）
按照以上愿望整理需求，分析需求，调查需求后完成开发。
```

愿望如何被翻译成需求、又落到哪些节点，见 [`docs/REQ-001.md`](docs/REQ-001.md)、
[`docs/ARCH.md`](docs/ARCH.md) 与 [`specs/WISH-COVERAGE.md`](specs/WISH-COVERAGE.md)。
提示词另存于 [`docs/WISH-PROMPT.md`](docs/WISH-PROMPT.md)。

## 这个仓库是怎么来的

1. **WISH**（上面的提示词）+ 行业研究（[`docs/RESEARCH.md`](docs/RESEARCH.md)，2022–2026 公开报道）。
2. A1 冻结需求（[`docs/REQ-001.md`](docs/REQ-001.md)）与架构（[`docs/ARCH.md`](docs/ARCH.md)），
   拆成 9 个节点并冻结每个节点的 `spec.md`/`scope.json`。
3. M2 在独立 worktree 里实现，V4 用节点自己的验收 harness 独立验证，A1 逐个集成。
4. 根节点再做一次全量验证（`node --test`，275 项），并记录 CIR / Wish Coverage / coverage 证明。
5. 公开仓库是集成树的物化快照；开发机本地 `refs/dsh/**` 才是 GAF 的权威状态。

**节点**：`core`（DB/repo/lib/静态服务）、`pricing`（纯计费引擎）、`orders`（商单/库存同步）、
`finance`（成本/利润）、`api`（HTTP 面）、`ui.op`（壳/看板/前台/营业记录）、
`ui.admin`（基础数据/库存/会员/财务）、`contracts`（文档勘误）、`ui.core`（因工具链死锁未通过，壳职责由 ui.op 承接）。

**已知实验缺陷**：GAF 0.1.1-alpha.0 的 `node_verify` 失败会保留 verifier checkout，而 guard 禁止
agent 清理，导致 `gamevault.ui.core` 被永久 blocked；这属于插件工具链问题，不是产品缺陷。
完整记录见 [`docs/DELIVERY.md`](docs/DELIVERY.md) §4。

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

- 原始愿望：[`WISH.md`](WISH.md) / [`docs/WISH-PROMPT.md`](docs/WISH-PROMPT.md)
- 需求基线：[`docs/REQ-001.md`](docs/REQ-001.md)　架构：[`docs/ARCH.md`](docs/ARCH.md)
- 行业研究：[`docs/RESEARCH.md`](docs/RESEARCH.md)　覆盖矩阵：[`specs/WISH-COVERAGE.md`](specs/WISH-COVERAGE.md)
- 交付与证据摘要：[`docs/DELIVERY.md`](docs/DELIVERY.md)

## 数据与备份

数据在单个 SQLite 文件（WAL 模式）。备份 = 停止服务后复制该文件，或执行 `npm run backup`
生成带时间戳副本；`data/` 不入 Git。演示数据可用 `npm run seed -- --reset` 重建。

## 公开仓库说明与许可

- 本仓库是**实验产物**，包含 AI agent 生成的代码与文档；请勿直接用于真实收银/财务场景。
- 开发机本地的 `refs/dsh/**`（GAF 契约与证据）**未随仓库公开**；公开的是集成后的代码快照，
  证据摘要见 `docs/DELIVERY.md`。
- 仓库暂未声明开源许可证（All rights reserved）。如需复用，请先联系作者
  [@caseSHY](https://github.com/caseSHY)。
