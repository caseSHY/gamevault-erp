# DELIVERY — GameVault 电玩店 ERP（generation 1 / 根节点 generation 2）

> 公开仓库说明：本文件是 GAF 开发机上的交付报告。公开仓库只包含**物化后的集成快照**，
> 不包含 `refs/dsh/**`（GAF 契约与证据的权威状态源）。下文引用的 evidence ref 位于开发机本地；
> 公开读者请以 `docs/DELIVERY.md` 的摘要与 `node --test` / UI smoke 复跑结果为准。

| 项 | 值 |
|---|---|
| 交付时间 | 2026-12-12 |
| 交付物 | 集成树 `refs/dsh/work/gamevault/1`（已物化到 master 工作树） |
| 根节点 | `gamevault@2`：**verified / active**（G1、G3、G4、G6） |
| 需求基线 | `docs/REQ-001.md`（冻结 generation 1 + 勘误） |
| 架构 | `docs/ARCH.md`（冻结 generation 1 + 勘误） |
| 研究 | `docs/RESEARCH.md`（2022–2026 公开报道，检索于 2026-12） |
| 测试 | `node --test`：**275 项，0 失败** |
| 运行 | `npm start` → http://127.0.0.1:5180 （无 npm install，零第三方依赖） |

## 1. 一句话结论

从“PS5 电玩店 ERP”的愿望出发，完成了需求/架构冻结、8 个实现节点的契约化开发与独立验证、
根节点集成与再验证；系统可单机运行，覆盖**开台计时→多服务计费→库存同步→结算→交班→成本/利润**的完整闭环，
并通过 275 项自动测试与浏览器渲染检查。

## 2. 验证证据

| 节点 | 交付 | 证据 |
|---|---|---|
| `gamevault.core` | SQLite schema/迁移、repo、lib、静态服务、seed/backup | `refs/dsh/evidence/gamevault.core/1/G6`（92 tests） |
| `gamevault.pricing` | 纯计费引擎（时长取整/手柄/房费/折扣/合计） | `refs/dsh/evidence/gamevault.pricing/2/G6`（86 tests，含 CCR 修正确认） |
| `gamevault.orders` | 商单生命周期、库存同步、数字可玩性、对账、报价 | `refs/dsh/evidence/gamevault.orders/1/G6`（31 files） |
| `gamevault.finance` | 折旧/摊销/商品成本/费用/利润/日结/看板/销售构成 | `refs/dsh/evidence/gamevault.finance/1/G6`（26 tests） |
| `gamevault.api` | 76 条路由、错误映射、CSV、启动组合 | `refs/dsh/evidence/gamevault.api/1/G6`（34 tests，含 E2E-1..4） |
| `gamevault.contracts` | A1 文档勘误同步（表名/字段/计费示例） | `refs/dsh/evidence/gamevault.contracts/1/G6` |
| `gamevault.ui.op` | SPA 壳、组件库、看板、前台、营业记录、UI harness | `refs/dsh/evidence/gamevault.ui.op/3/G6`（Chrome dump-dom + API 冒烟） |
| `gamevault.ui.admin` | 基础数据、库存设备、会员、财务页、后台 harness | `refs/dsh/evidence/gamevault.ui.admin/1/G6` |
| `gamevault`（根） | 集成、G4 CIR/Wish Coverage/覆盖证明、G6 | `refs/dsh/evidence/gamevault/2/G6` |

**关键 E2E 数字（自动断言）**：
- E2E-1：6000 分/小时、加手柄 1000 分/小时、91 分钟、1 个加量手柄 + 商品 500 分 → **14500 分**。
- E2E-2：2 台服务 × 2 小时 + 房费 8000/小时 × 2 小时 + 2×500 → **41000 分**。
- E2E-3：实体库存 3 → 开台可用 2 → 关台 3；数字游戏未绑定账号 → 409 `E_GAME_NOT_PLAYABLE`。
- E2E-4：充值 10000 分不计收入；储值消费 3000 分 → 收入 3000、余额 7000。
- 交班：现金 30000 分、清点 29000 → 差异 **-1000 分**。

**演示数据（seed）**：5 个房间、4 个服务、6 个商品、6 个游戏（7 条库存）、6 台主机、3 个账号、
3 个会员、3 条费用；`npm run seed -- --reset` 可重建。

## 3. 研究结论如何进入产品

| 研究信号（2022–2026） | 产品落地 |
|---|---|
| 2026 年 PS5/PS5 Pro 多轮涨价、缺货（国行最高 +700 元，Pro 被炒至万元级） | 主机按资产建模：购入价/购入日/折旧月数/残值可编辑；财务按直线法计提，参数改后报表随之变化 |
| 《未成年人网络保护条例》2024 施行；“租号/买号绕开防沉迷”被点名 | 开台必须确认已提示未成年人规则/已成年；账号不存密码；只做“店内主机授权”，不提供账号出租 |
| 预付卡/储值监管收紧（2024–2026 多轮） | 储值=预收款负债：充值不计收入、消费才确认收入；余额/流水/退款可追溯 |
| 正版光盘销售涉及出版物经营资质 | 系统只做“店内使用/库存”，不做光盘零售出库；边界写入 `docs/REQ-001.md` §9 |
| 实体店收入=计时/包间+手柄+饮品+会员+赛事 | 服务+房费+手柄+商品+会员折扣+交班/日结，一次结算全部计入 |

## 4. 已知限制与开放项（诚实记录）

1. **`gamevault.ui.core` 为 blocked（工具链问题，非产品缺陷）**：GAF 0.1.1-alpha.0 的 `node_verify`
   失败会保留 `.dsh/verify/gamevault.ui.core/1`，而 guard 禁止 agent 清理，导致该节点无法重验。
   A1 决策由 `gamevault.ui.op` 承接壳与看板职责；该 CCR（`refs/dsh/ccr/gamevault.ui.core/1`）
   由 A1 自己提交，按“不得自审”规则**仍为 open**，需要第二个 A1/GAF 会话裁决（或人工清理 checkout 后重验）。
   这不影响已交付系统：壳/前台/营业记录由 ui.op 的 G6 覆盖。
2. **发布门 G7 关闭**：`gaf.release.yaml` 为 `enabled: false`、`stage: trial`，因此没有发布标签/bundle。
   本交付以集成树 + master 快照交付；如要发版需 C2/A1 审批后开启。
3. **主机列表不内联当前账号**：`GET /api/consoles` 未返回 `account_id`，后台“当前账号”列显示“—”，
   需点“可玩游戏”查看绑定效果。数据关系已强制且可验证，属展示层待改进（需 API+UI 新 generation）。
4. **单店/无登录**：首版不做多店、账号权限、线上支付、团购核销、实名接口；操作以 `operator` 留痕。
5. **数字游戏的商用合规**：系统只支持“店内主机授权”建模；PSN/Xbox 条款是否允许门店商用仍需店主确认。
6. **会员 `total_spent_cents` 只累计储值消费**；全渠道消费按订单 `member_id` 汇总（报表口径）。
7. **OPEN 单金额是估算**：列表/详情里的 `subtotal/total` 按当前时刻估算，结算时以关台快照精算。
8. **UI 冒烟依赖本机 Chrome**（固定 macOS 路径）；无 Chrome 时浏览器检查标记 skipped，不影响后端测试。
9. **备份需人工/计划任务**：`npm run backup` 可生成一致副本，但未内置定时器。

## 5. 后续路线（建议）

1. 多店/连锁与角色权限（新 generation，数据模型已留 `store` 单行扩展位）。
2. 预约/排队、扫码点单、交接班打印、会员等级自动折扣。
3. API 返回主机当前账号 + 库存可用性实时刷新；把“可玩游戏”内联到主机表。
4. 财务报表导出 Excel/CSV、费用预算与月度对比。
5. 主机/游戏采购与二手碟出入库（需出版物经营资质评估）。

## 6. 如何复核

```bash
cd <repo>
node --test                       # 275 项
node test/ui/smoke.mjs            # 看板/前台/营业记录 + 开台→结算→日结（自动起服务）
node test/ui/smoke-admin.mjs      # 后台 4 页 + 主数据/会员/费用/绑定/库存 API
npm run seed -- --reset && npm start
# 打开 http://127.0.0.1:5180
```

契约状态以 `refs/dsh/**` 为准：`node_status` 可列出所有节点；证据 ref 见上表。
master 分支是集成树的交付快照（含截图与本文档）。
