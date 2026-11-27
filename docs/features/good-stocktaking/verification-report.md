# 良品库盘点 Stage 4 独立验收报告

任务 PRO-9；Run `d4b3f40d-8231-427d-bed2-34d42f450af6`，Stage 4。验收日期 2026-10-23（Asia/Shanghai）。结论：**pass，提交人工 Gate 审核**。本报告不是人工批准，也不代表发布完成。

## 基线与执行边界

完整读取本目录七份输入：requirements、source-index、open-questions、development-design、development-tasks、test-plan、implementation-notes。任务 metadata 为 `{}`，评论线程扫描为 `[]`，无需要展开的讨论。Stage 3 已由操作者放行，以交接范围执行；未创建下一阶段或子任务。

进入时先检查 `git status --short`，工作区有大量既有修改和未跟踪实现。本轮未修改业务源码、数据库算法、权限规则或七份输入；新增独立验收脚本、报告及虚构数据证据。运行原有脚本会更新本目录原有模拟截图、CSV 和请求记录。没有 commit、push、deploy，没有连接生产库、启动 `backend.app.main` 初始化、读取生产模板或删除私有文件。

环境为本机 Python 3.9 虚拟环境、Node 22.13、Vite 6.4.3、Google Chrome / puppeteer-core。数据库使用测试 fixture 自建 `sqlite://` + StaticPool 内存库，独立 FastAPI app，覆盖 get_db；真实联调移除 current_user override，使用真实 JWT 和数据库普通用户。Vite 仅监听 `127.0.0.1:5189`，代理到本轮 `127.0.0.1:18765` 隔离服务；未代理现有业务服务。

## 实际命令和结果

以下均为本轮真实执行结果，未将前序记录当作本轮通过证据。浏览器命令运行时有上述本地 Vite。

| 命令（从仓库根执行） | 退出码与实际结果 |
| --- | --- |
| `.venv/bin/python -m pytest backend/tests/test_good_stocktaking.py backend/tests/test_inventory_ledger.py backend/tests/test_inventory_reconciliation.py backend/tests/test_quick_outbound_quality_selection.py -q` | 0；16 passed，55.68s |
| `npm ci --prefix frontend` | 0；added 211 packages |
| `npm run build --prefix frontend` | 0；vue-tsc 与 Vite 通过，1819 modules，53.30s；保留现有大 chunk 提示 |
| `TEST_BASE_URL=http://127.0.0.1:5189 npm run test:good-stocktaking --prefix frontend` | 0；纯计算/独立 CSV 解析、45 行页面交互、权限、500/403/畸形/空、刷新恢复通过；0 pageerror、0 未预期 API、全部 GET |
| `DATABASE_URL=sqlite:// STAGE4_BROWSER=1 TEST_BASE_URL=http://127.0.0.1:5189 .venv/bin/python -m pytest backend/tests/test_good_stocktaking_acceptance.py -q` | 最终完整执行 0；2 passed，55.36s；真实 HTTP→页面→CSV、47 表快照和旧入口读取通过；两条 uvicorn/websockets 弃用提示 |
| `DATABASE_URL=sqlite:// .venv/bin/python -m pytest backend/tests/test_good_stocktaking_acceptance.py::test_document_matrix_and_monthly_denial -q` | 0；1 passed，18.47s；补强后的按 ID 入库矩阵、两类报废补录、月度写入拒绝通过 |
| `TEST_BASE_URL=http://127.0.0.1:5189 node frontend/tests/good-stocktaking-acceptance.mjs` | 0；逐项记录见 `stage4-extra-browser.json`；实际断网、15 秒超时、迟响应、换用户及草稿生命周期通过 |
| `git diff --check` | 0 |

本轮补充脚本调试过程中有失败，未计作通过：种子最初误用 Bottle.unit_price，改为模型实际字段 inspection_price；Puppeteer waitForFunction 参数位置错误；下拉/确认框尚未关闭就继续操作导致选择错误或刷新仍被 confirming 阻止，改为实际点击并等待动画结束；用带 token 的 `/login` 做离开场景触发既有路由回退，改为有效的原库存路由。最后的代码与上述通过结果对应，没有修改业务预期来消除失败，也未发现需要修复的业务实现缺陷。

## 真实库存种子与手算

库存证据来自真实 stock_at，页面模拟的 10/4 不参与本节结论。

1. 原有聚焦隔离种子：固定 api.china_today 和 factory_twin.today 为虚构 `2056-10-23`，构造甲 8 只当日逐瓶良品、UTC 15:59:59 的 1 只当日良品、GOOD 补录 5、已生效无编号出库 4，手算 `8+1+5−4=10`；乙 4。甲的 coding_customer 和有效检验单客户均设乙，原归属仍甲。另一个已出库甲瓶按乙客户出库，验证有编号出库不会再扣无编号余量。负结余单位原始 −2，不生成行；最终甲 10、乙 4，全局 14，按规格 14，与 availability(source_id) 和 `/bottle-zones` 一致。
2. 排除项：PENDING/BAD/TEMPORARY/SCRAP、未来编码、UTC 16:00 上海次日编码、未来补录、DRAFT/VOID 入库关联瓶、DRAFT/VOID/未来出库。停用甲与停用规格仍列出；有效检验单关联不扣 GOOD，无检验单 GOOD 仍在账面。
3. 新增入库矩阵每个状态采用不同 spec_id，独立断言 `(source_id,spec_id)`：POSTED 当日关联良品 1；DRAFT、VOID、POSTED 未来关联瓶均 0。入库行同时有报废数量；另加 TEMPORARY 与 INSPECTION 两种报废补录各 7，GOOD 行集不变。没有用总量相互抵消来判断通过。
4. 真实联调另建独立种子：甲 8 只良品 + 补录 5 − 已生效匿名出库 3 = 10，乙 4；甲抄码客户及检验单客户为乙，甲与规格停用。12 只瓶的 inspection_price 为 13.25；非空日覆盖值 731、月覆盖值 947。普通用户仅 `bottle_zones:view`，真实认证后加载页面，录入 12/0，CSV 输出差异 2/−4；导出沿用接口的同一 generated_at。

虚构业务日固定在 2056 年，用于未来/历史场景；generated_at 使用运行机器实际带 +08:00 的时间，两者语义不同。截图上可同时看到这两个字段。

## AC 逐项结论

| AC / REQ | 操作、期望及实际 | 结论与证据 |
| --- | --- | --- |
| AC-01 / REQ-01、10 | 只查看用户真实 JWT GET 200，可录数并导出；无 token/无效 token 401、无权限 403；模拟浏览器验证菜单和直接路由守卫、旧自定义菜单补入新入口。另用具有四项查看权限的普通用户真实加载钢瓶库存、质量分类库、日/月盘点，API 均 200，标题存在，无错误 alert | 通过。原后端/浏览器聚焦脚本、real 脚本、`stage4-legacy-entries.json`；旧入口仅做读取冒烟，不声称全部旧业务功能验收 |
| AC-02 / REQ-02、03、05 | 上述 stock_at 隔离种子，逐组手算 10/4、全局 14；原归属不随抄码/检验客户变化；剩余补录、单据有效性、未来日期、编号出库扣一次和检验关联均符合既有算法。入库状态矩阵按独立 ID 验证 | 通过。`test_good_stocktaking.py`、新增 acceptance 后端测试、`stage4-real-snapshot.json`。未用模拟接口证明库存 |
| AC-03 / REQ-04、05 | 真实 −2 组去掉，不侵蚀正余额；停用档案保留、真实成功空集。缺档案名称/安全上限为明确的 adapter 测试。同名不同 ID 在虚构页面快照中分别选择，未合并；页面负值取零/非审计说明可见 | 通过。真实后端、adapter 分层测试、extra 浏览器、独立截图。名称 unique 约束未被破坏 |
| AC-04 / REQ-06 | 浏览器 el-input 逐个输入空、空格、0、000、12、−1、1.5、abc、NaN、Infinity、1e3、9007199254740991/2；原文保持，合法/未盘/无效状态与禁导出一致；清空回未盘点。重复键、不安全数量、非法时间/空名称响应均失败，不显示部分汇总 | 通过。原纯函数测试、extra 逐项 checkpoints；后端超安全范围返回明确 500 |
| AC-05 / REQ-07 | 10/4/3/2 对 12/0/3/空，差异 2/−4/0/空；已盘 3、盈 2、亏 4；无效值不计有效统计。浏览器渲染两个最大安全整数之和 `18014398509481982` | 通过。原纯函数/浏览器、extra BigInt 检查；真实联调另外证明 10/4 对 12/0 |
| AC-06 / REQ-08 | 45 行、默认 20 行分页；source 和 spec 各自按 ID、AND、清空及无命中；同名单位/规格分开选择，6:2 的 9 不串到 5:1。筛选/跨页保留原草稿；规格 1 筛选的 25 行 CSV 覆盖两页且不含规格 2；筛选不发 GET | 通过。原浏览器、extra checkpoints 与请求记录 |
| AC-07 / REQ-09 | 原脚本独立 CSV 解析校验 10 列、45 数据行、零/空、差异数字、同一日期/时间、BOM、CRLF、中文逗号引号换行及公式前缀；真实按钮 CSV 另外解析 2 行真实库存。隐藏非法行、无命中、空、加载和失败禁导出；直接调用 handler 在 error 状态也不能生成 Blob | 通过。原脚本、extra、real 脚本、`page-mock.csv` 与 `stage4-real.csv`，两种数据源明确分开 |
| AC-08 / REQ-11 | 原浏览器覆盖慢加载、500、403、畸形重复键、空和重试；补验实际 transport abort、Axios 15000ms timeout；错误时无 totals、禁导出。卸载 held 请求后释放迟响应，旧组件不恢复；401 清 token 并进入登录；坏时间/越界数量/混入坏行不产生部分成功 | 通过。原脚本、extra 请求记录及 checkpoints；超时实际等待约 15 秒，没有缩短产品 timeout |
| AC-09 / REQ-12 | 0/有效/非法/隐藏草稿刷新均需确认；取消无 GET、值和时间保留；确认成功清空并替换，失败保留旧值和旧时间且禁编辑导出，重试才恢复；筛选 ID 存在保留、不存在清空。刷新浏览器、离开返回、退出重进、同组件换用户清空；双标签互不共享 | 通过。原脚本、extra、真实联调确认取消/成功；截图可见完整边界文案 |
| AC-10 / REQ-10、13 | 真实后端聚焦全表快照和写哨兵；真实 HTTP 登录、页面录数/刷新/CSV、旧入口读取后，47 表行数及所有列值前后相同，185 次 SELECT/PRAGMA、0 写语句。非空价格、单据、日/月覆盖值与事件历史被实际覆盖。页面所有请求仅 GET，真实普通用户库存调整、日/月写接口仍 403 | 通过。`stage4-db-readonly.json`、`stage4-real-requests.json`、两个后端测试文件。认证 POST 在 Node 登录准备阶段，真实页面流程无业务写请求 |

REQ-01～REQ-13 均由上表追踪；REQ-11/12 的失败恢复和草稿边界与库存证明分别执行，没有以构建通过代替业务验收。

## 证据索引与复现

新增可复现脚本：`backend/tests/test_good_stocktaking_acceptance.py`（含隔离服务生命周期）、`frontend/tests/good-stocktaking-real.mjs`、`frontend/tests/good-stocktaking-acceptance.mjs`。真实联调需使用命令表中的 STAGE4_BROWSER=1；默认普通 pytest 不启动浏览器，该联调用例会明确 skip，本轮 opt-in 执行无跳过。Vite 启动命令：`API_PROXY_TARGET=http://127.0.0.1:18765 npm run dev --prefix frontend -- --host 127.0.0.1 --port 5189 --strictPort`。端口冲突应先另选空闲端口并同步代理/测试配置，不能连接现有业务服务。

| 文件（本目录 evidence/，最终以附件交付） | 用途与真实性 |
| --- | --- |
| `stage4-real-isolated.png` | 独立「良品库盘点」页面；醒目标记虚构隔离数据库种子、真实 API / stock_at、非生产；已使用图像工具查看 |
| `stage4-real.csv`、`stage4-real-snapshot.json` | 真实隔离库存的页面按钮导出与同次接口完整响应；不含凭证 |
| `stage4-db-readonly.json` | 47 表行数索引、所有列值相同、185 读取、0 写语句 |
| `stage4-real-requests.json`、`stage4-real-browser.log`、`stage4-legacy-entries.json` | 真实 HTTP 浏览器请求路径/方法、成功输出、旧入口结果；不含 token |
| `stage4-extra-browser.json` | 原始输入、ID 筛选、超时/断网/身份与生命周期等独立实际操作检查点和全部 GET 记录；页面数据为模拟 |
| `good-stocktaking-mock.png`、`page-mock.csv`、`browser-requests.json` | 本轮重跑原脚本得到的 45 行虚构模拟证据，只证明页面与 CSV，不是库存证明 |

## 限制和建议人工结论

建议人工 Gate 接受本期轻量、只读盘点核对功能。本轮自动化结论 pass，不替代操作者审核，也没有推进 SOP。

- 没有运行完整 backend/tests 或所有历史页面写操作回归；已运行设计要求的库存、归属、补录消费等聚焦回归。Word/报告模板功能不在本次改动范围，未访问生产模板、未用生产模板补齐，也不声称全量测试通过。
- stock_at 多 SELECT 仍沿用现有事务语义，没有测试或保证并发写入下可串行化时点冻结；设计明确不锁库，该项不属于本期验收承诺。页面导出的是已成功加载的冻结结果。
- 同名与缺档案场景分别是页面 mock / adapter 证据；真实名称 unique 约束和库存算法没有为了测试被改动。没有声称该项 mock 能证明真实库存。
- 页面草稿只存在组件内存，不保存后端，不支持新增零账面组合、不做负库存审计或多用户协作；测试结果不扩大这些边界。
- CLI 将状态更新为 in_progress 时出现已知 revision 冲突（退出 1），已按交接要求只尝试一次；不再反复更新状态。交付后请操作者在 App 核查状态并作人工审核，未自批 Gate。

浏览器均由脚本 finally 关闭；隔离 FastAPI 由测试 finally 停止并 join。完成后停止本轮 Vite，不留下待收集的测试或服务结果。
