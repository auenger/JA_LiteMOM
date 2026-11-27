# 良品库盘点实现记录

实现任务 PRO-8（c0249254-4a42-4ecc-a14c-66dc2b887801），设计 PRO-7，需求 PRO-6。2026-10-23；基于当前工作区（含用户已有未提交、未跟踪代码），没有提交、推送、部署或访问生产数据。

## 实际交付

- `backend/app/api.py` 新增 `GET /api/good-stocktaking`；`schemas.py` 新增窄响应类型。一次求上海业务日并调用一次既有 `stock_at`；只取非空原归属/规格的 GOOD 正结余，相当于逐组负值取零后去掉零行。不再次叠加补录，不使用抄码客户、检验单客户或快捷出库子集。批量读取档案，包含停用项，缺名用 ID 兜底；排序固定，数量超 JS 安全范围明确 500；成功响应 `Cache-Control: no-store`。
- `GoodStocktakingView.vue` 独立页面、`router.ts` 路由和 `menu.ts` 入口，三处沿用 `bottle_zones:view`；`types.ts` 定义快照。保留既有页面、菜单顺序和所有用户修改。
- `goodStocktaking.ts` 提供原始字符串校验、稳定行键、差异、BigInt 精确汇总、完整响应校验和 CSV；页面双 ID 筛选、20 行默认分页、跨筛选/分页内存草稿。CSV 使用当前筛选全部行与冻结快照，BOM/CRLF/引号转义/文本公式防护，区分 0 和空值；隐藏行非法输入也禁止导出。
- 加载、空、错误、403、旧账面刷新失败分别呈现；401 沿用既有 Axios 登录跳转。刷新有任意非空草稿先确认，失败保留旧快照/输入并禁录入导出，成功整体替换并清空。卸载取消请求及使旧响应失效；身份 ID 改变清空草稿。无后端实盘存储，无新增依赖、迁移或库存算法修改。
- `README.md` 增加入口、口径、权限及草稿说明；新增后端聚焦测试与 `frontend/tests/good-stocktaking.mjs` / `test:good-stocktaking` 脚本。package-lock 原有用户改动保持，本次无依赖变更。

## 已执行验证

| 命令 | 退出码/实际结果 |
| --- | --- |
| `.venv/bin/python -m pytest backend/tests/test_good_stocktaking.py -q` | 0；3 passed in 17.57s |
| `.venv/bin/python -m pytest backend/tests/test_inventory_ledger.py backend/tests/test_inventory_reconciliation.py backend/tests/test_quick_outbound_quality_selection.py -q` | 0；13 passed in 55.64s |
| `npm ci --prefix frontend` | 0；added 211 packages |
| `npm run build --prefix frontend` | 0；最终 vue-tsc 与 Vite 通过（1819 modules，built in 58.37s）；现有大 chunk 提示保留 |
| `npm run test:good-stocktaking --prefix frontend` | 0；纯函数边界/CSV独立解析与浏览器交互通过（45 行、仅 GET、0 pageerror、0 未预期 API） |
| `git diff --check` | 0；无空白错误 |

首次构建误在 npm ci 尚未完成时开始，退出 127（vue-tsc 尚未安装）；安装完成后重新构建成功。后端权限测试初版发送空请求体返回 422，已改用有效库存调整请求体验证真实 403。浏览器脚本初版选择器按链接/外层 input 编写，与既有组件 DOM 不符，修正后重跑；等待下拉可见选项和点击工具栏前归位滚动后脚本稳定通过。这些失败未作为通过证据。

## 库存与只读证据（真实算法、隔离数据）

仅复用 `test_material_daily.setup` 的内存 SQLite/StaticPool、独立 FastAPI app、get_db override，不导入应用启动逻辑、不连接业务库。固定 api.china_today / factory_twin.today 为 2056-10-23，再构造数据。

甲单位：8 只当日逐瓶良品 + 1 只 UTC 15:59:59（上海当日）良品 + 补录 5 − 无编号生效出库 4 = 10。乙单位 4。甲抄码客户与有效检验单客户设为乙仍归甲；另一个甲瓶已按乙客户出库，其数量仅扣一次。负库存单位原始 −2，不产生正账面行。待检/不良品/暂存/报废、未来补录和编码、UTC 16:00（上海次日）、草稿/作废入库关联瓶均不加入 GOOD；草稿/作废/未来出库不扣 GOOD。

实际接口返回甲 10、乙 4，停用甲和停用规格仍存在；与 `bottle_outbound_availability(source_id)` 的 10/4、`/bottle-zones` 全局 14 及规格 14 一致。检验单关联不扣库存。

种子完成后对 Base.metadata 全部表的所有列值/行数做排序快照，并挂 SQL 哨兵，仅允许 SELECT/PRAGMA。读取新接口、availability、既有 zones 后，全部表前后相同，哨兵未发现写语句；包含库存、归属、价格、单据、覆盖值、历史表。认证另移除 current_user override，使用真实本地测试 JWT：无/无效 token 401，无权限 403，仅查看权限 200，库存调整和日盘点写接口仍 403。

缺档案名称兜底和超安全整数 500 为 adapter 级伪造余额测试，明确与上述真实 stock_at 证据分开，不声称用 adapter mock 证明库存算法。

## AC 追踪与限制

| AC | 本轮证据与待 Stage 4 补验 |
| --- | --- |
| AC-01 | 隔离真实鉴权 401/403/200、原写接口拒绝；浏览器仅查看权限菜单/直达路由通过，无权隐藏入口并重定向，旧自定义菜单中的原库存入口仍可见。原日/月及质量页面入口代码保留；未逐页实际验收全部旧入口。 |
| AC-02 | 上述真实隔离种子、手算与既有良品汇总对照通过；完整出入库组合、逐瓶编辑撤销链可在 Stage 4 扩展。 |
| AC-03 | 真实负结余/停用档案/空结果通过；缺档案兜底为 adapter 测试。同名档案、同名不同 ID 页面操作未全量验证。 |
| AC-04 | 纯函数验证空、空格、0、前导零、最大安全整数及负/小数/abc/NaN/Infinity/指数/越界；响应重复键和不安全数量失败。真实浏览器全部输入边界需 Stage 4 逐项执行。 |
| AC-05 | 纯函数 10/4/3/2 对 12/0/3/空的汇总为 19、已盘 3、盈 2、亏 4；两个最大安全整数合计 18014398509481982 精确。 |
| AC-06 | 45 行模拟快照验证跨页与归属筛选，隐藏非法输入阻止导出；规格和 AND 组合、同名 ID 等待 Stage 4 扩展。 |
| AC-07 | 纯函数 CSV 使用独立解析器验证中文/逗号/双引号/换行/公式前缀/BOM/CRLF/零空/数字负差异；实际按钮 Blob 经独立解析，45 行全部导出，包含 0/空/公式名和同一快照时间。 |
| AC-08 | 实现单请求、requestId/AbortController；慢请求、500、403、重复键畸形响应、空结果已通过浏览器故障注入测试。真正断网/超时、卸载迟响应与极端竞态尚未实际测试。 |
| AC-09 | 刷新确认取消、失败旧账面禁用、重试清空、浏览器刷新丢失已通过浏览器测试。离开返回、切换用户、跨标签页仍需 Stage 4 实测。 |
| AC-10 | 真实隔离库全表前后对照及 SQL 哨兵通过；前端请求记录与上述库存证据分开。未执行真实前后端完整浏览器联调。 |

## 演示证据与下一阶段

`evidence/good-stocktaking-mock.png` 为独立页面虚构模拟数据截图，账面 60、已盘 3、盈 2、亏 4，不能证明真实库存口径。`evidence/page-mock.csv` 为实际按钮生成的 CSV（45 数据行 + 表头）；`evidence/browser-requests.json` 为浏览器实际请求记录（无凭证，全部 GET）。截图已人工工具查看，采用虚构数据且页面边界说明可见。交付评论通过附件传递证据，不以本机路径代替文件交付。

Stage 4 必须读取六份输入及本文件，实际运行本地/隔离测试，写 verification-report.md、acceptance-summary.md，并保存且附回至少一张独立页面截图供演示。明确区分真实库存算法/只读证据、页面模拟数据和真实联调，未跑或受阻项不能写通过。全量后端/Word 报告用例本轮未跑，不使用生产模板补齐。

单请求页面快照沿用 stock_at 多条 SELECT 的既有事务语义，未引入可串行化冻结/锁库，不承诺并发写入下严格同一时点视图；本期不做负库存审计，不支持新增零账面盘盈行或后端保存。CLI 状态更新遇已知服务端冲突（退出 1），未反复重试，状态由操作者在 App 核查，不推进 SOP/Gate。

后续任务已实际创建：PRO-9「良品库盘点｜本地测试与验收」（c2638ebc-0b02-46b4-9bb1-974fd08185ef），status=todo、assignee=null、parent=null，绑定同一 Run 的 Stage 4（64f717bf-13e9-442f-b1a1-0c7dea5faea9），创建退出码 0。已附本实现记录；未手工推进 Gate。本轮 Vite 已停止（SIGINT，退出 130），浏览器脚本 finally 已关闭 Chrome，无待收集测试结果。
