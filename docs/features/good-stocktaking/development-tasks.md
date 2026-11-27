# 良品库盘点实现清单

来源：PRO-7（a59baa5c-16a4-4196-87f4-df0f96316f87），需求 PRO-6。按 development-design.md 实现最小可交付版本。本文件是一个实现 Task 内的顺序清单，不自动派发多个子任务。跨阶段任务在描述互相引用，不建立 parent，也不以子任务 stage 代替 SOP stage。

## 输入与边界

先读 AGENTS.md、本目录 requirements.md、source-index.md、open-questions.md、development-design.md、本文件和 test-plan.md，核对 git status 与相关 diff。保留全部既有改动，仅修改必要文件，不提交、不推送、不部署、不读取或改写生产数据。库存计算、质量、归属、价格、单据和盘点覆盖值均不在写入范围，无数据库迁移和新增依赖。若代码已演进先复核函数，不以行号覆盖当前实现。

## 顺序步骤及追踪归属

下表为每项需求的主要实现归属；其他步骤提供集成支持，不重复实现同一库存算法。

| 步骤 | 目标/必要文件 | 依赖与完成条件 | 主责需求与验收 |
| --- | --- | --- | --- |
| I-1 只读数据 | api.py 新 GET /good-stocktaking；schemas.py 响应类型；types.ts 前端快照类型；新增 backend/tests/test_good_stocktaking.py | 先复核 stock_at、availability 和鉴权；一次计算业务日、完整 GOOD 分组、负值取零、大于零行、批量查含停用档案名称；无写入。用隔离库证明补录/出库/归属口径及权限，不用 mock 替代库存证据 | REQ-02、03、04、05、10；AC-01～03、10 |
| I-2 核对页面 | 新 GoodStocktakingView.vue；menu.ts、router.ts 最小增量；新 goodStocktaking.ts 放输入校验/派生/CSV 纯函数 | 依赖 I-1 契约；独立入口、双 ID 筛选、稳定键、分页、原始文本校验、有效差异、BigInt 汇总；按设计冻结快照和内存草稿。展示独立空/失败、刷新确认、竞态保护和丢失提示 | REQ-01、06、07、08、11、12；AC-01、04～06、08、09 |
| I-3 CSV 与边界 | goodStocktaking.ts、GoodStocktakingView.vue；frontend/tests/good-stocktaking.mjs；package.json 添加聚焦脚本（确有需要再改锁文件） | 依赖 I-2；CSV 同 filteredRows/同快照、时间字段、零/空、中文与特殊字符、公式防护；全局无效草稿及加载/失败/空结果禁用；覆盖跨页、隐藏输入和刷新失败 | REQ-09；AC-06～09 |
| I-4 集成验证与交接 | backend/tests/test_good_stocktaking.py、前端聚焦脚本；本目录 implementation-notes.md；必要时 README.md 简述新入口/限制 | 依赖 I-1～3；落实 test-plan.md 的库存写入哨兵与快照前后对照，构建及相关既有库存回归；记录实际测试和未跑项。验证不修改业务数据；真实创建 Stage 4 未分配 todo Task | REQ-13；AC-10，并集成复核 AC-01～09 |

I-1→I-2→I-3→I-4 为同一执行者的内部依赖，不能并行覆盖 api.py 等已有修改。无需实现后端实盘保存、历史盘点查询、手动添加零账面行、审批或负库存审计。

## 实现 Task 的交接契约

本阶段完成设计后真实创建一个未分配、todo 的「良品库盘点｜实现独立核对页面」Task。引用设计任务 PRO-7 及上述七份输入，绑定 Project `ded9215c-55ec-4456-a084-a3446f34c891`、Run `d4b3f40d-8231-427d-bed2-34d42f450af6`、Stage 3 `3ca17504-74ea-40d6-a6f9-060dfb5d62a3`。不传 assignee 或 parent，不自行启动，不推进 Gate。任务标识以 CLI 创建后的最终评论为准。

实现者完成后写 implementation-notes.md：实际文件与行为变化、逐项 AC 的聚焦测试证据、命令/退出码、现有改动兼容、未跑及受阻项、无生产操作声明。不能只给计划或把模拟数据验证当库存口径通过。

随后真实创建一个未分配、todo 的「良品库盘点｜本地测试与验收」Task，描述引用实现 Task 编号及七份输入、implementation-notes.md；使用 `--description-file`，文件写在项目目录内。绑定同一 Project、Run，Stage 4 `64f717bf-13e9-442f-b1a1-0c7dea5faea9`；不设置 parent，不指派/启动。若创建失败如实交接，不重复盲建。

Stage 4 按 test-plan.md 和 AC-01～AC-10 做本地/隔离验收，同目录生成 verification-report.md 与 acceptance-summary.md。逐项记录操作、结果、证据及限制；未跑项不得写通过。只做授权范围内工作，不提交、不推送、不部署，不手工推进 SOP 或通过人工 Gate。CLI 状态更新如遇已知旧服务端版本冲突，不反复重试，由操作者在 App 核查。
