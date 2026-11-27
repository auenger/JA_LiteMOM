# 良品库盘点来源索引

关联需求任务：PRO-6（541941a9-8795-4c5e-b082-3821c5dda9dc）；下一阶段：PRO-7（a59baa5c-16a4-4196-87f4-df0f96316f87）。整理日期：2026-10-23（Asia/Shanghai）。证据基于当前工作区，包括大量已有未提交/未跟踪文件；行号仅供定位，后续应按函数名复核。

| 来源 | 证据与作用 | 需求追踪 |
| --- | --- | --- |
| Task PRO-6 描述 | 明确 Stage 1 只读代码、输出三份文档、轻量核对不调整库存；真实创建 Stage 2 未分配 todo 任务，跨阶段无父子关系，操作者审核 Gate | 全部及阶段交接 |
| 附件《良品库盘点-原始需求.md》，ID `01a16452-4a4a-7169-b54e-ff11fb967727`，1516 字节 | 通过认证 CLI 下载并读取；目标、独立入口、账面与实盘、非负整数、差异、至少一种筛选、CSV、异常状态；草稿由设计决定 | REQ-01～03,06～13 |
| Task 评论/metadata | 本轮读取 roots-only summary 为 `[]`，metadata 为 `{}`，无补充讨论可展开 | 无额外来源假设 |
| `AGENTS.md`（仓库级） | 保留用户改动、原归属与抄码客户区分、库存一致性、前后端鉴权、隔离库测试、禁止擅自生产操作和提交敏感文件 | REQ-02,10,13 |
| `README.md` 功能概览及日/月盘点说明 | 钢瓶库存、质量库、日/月单据结余口径不同；快捷抄码默认进入良品；日/月覆盖值与当前质量库不等同 | REQ-01,03,04,13 |
| `backend/app/models.py:370` `Bottle` | 原归属 `source_id`、抄码客户 `coding_customer_id`、规格、区域、出库关联、良品业务日期独立存在 | REQ-02,03 |
| `backend/app/models.py:874` `BottleInventoryAdjustment`；`:938` `BottleDailyInventoryOverride` | 现有补录和日盘点覆盖属于库存业务数据，不作为本期实盘存储 | REQ-03,13 |
| `backend/app/api.py:1858` `bottle_outbound_availability` | 调用当前日 `stock_at`，按 owner/spec/zone 统计，GOOD 展示量取非负；保留 balance 字段；可按 source_id 过滤 | REQ-02～04 |
| `backend/app/factory_twin.py:159` `stock_at` | 当前工作区的底层库存计算，按原 owner/spec/zone 汇总；包含有效单据、质量变化和调整；后续复用时必须保留这些既有规则 | REQ-03,04,13 |
| `backend/app/api.py:1957` `manual_quality_stock` | 计算分归属/规格的剩余补录数量，扣减已生效出库消费，不能遗漏无编号良品 | REQ-03 |
| `backend/app/api.py:1920` 附近 `quick_outbound_stock`；`:2077` 快捷出库 availability | 快捷出库有有效检验单等额外可出库限制，不能把这类可出库子集当良品账面 | REQ-03,04 |
| `backend/app/api.py:4505` 附近 `/bottle-zones` | `bottle_zones:view` 鉴权；全局良品数量含补录，按规格库存来自库存汇总；逐瓶分页是另一数据集。当前参数没有 source_id 分组输出 | REQ-02～05,10,11 |
| `backend/app/api.py:202` `/options` | 已登录即可查询业务选项，但只返回启用的单位/规格，不适合用来穷举有历史余额的分组 | REQ-05,10,11 |
| `frontend/src/views/BottleZonesView.vue:38` 及模板 | 当前钢瓶库存页面请求 `/bottle-zones`，提示良品含无编号补录；库存补录/扣减是超级管理员操作，本期不调用 | REQ-01,03,13 |
| `backend/app/inventory_reconciliation.py`；`frontend/src/currentStock.ts` | current_stock 的 GOOD 是有编号且未关联出库的逐瓶数量；与含补录的库存汇总不同 | REQ-03,04 |
| `frontend/src/menu.ts:49`；`frontend/src/router.ts:82` 附近；`frontend/src/auth.ts`；`backend/app/permissions.py:29` | 独立菜单/路由权限、`has()` 与后端权限目录，可复用现有 `bottle_zones:view`；目前无良品库盘点专属权限 | REQ-01,10 |
| `backend/tests/test_inventory_ledger.py` | 原归属、单据结余、负数、质量历史只读等既有回归参考 | AC-02,03,10 |
| `backend/tests/test_inventory_reconciliation.py` | 验证有编号快照、原归属和单据账面差异，不能误用该快照作为本期总良品数量 | AC-02,03 |
| `backend/tests/test_quick_outbound_quality_selection.py` | 归属/规格、补录消费、单据撤销及不同质量池的既有回归参考 | AC-02,10 |

本阶段只读上述代码和测试，没有执行业务测试、构建或连接数据库。测试文件是行为参考，不代表本轮验证通过。没有浏览或下载生产数据，没有读取私有 Word 模板。
