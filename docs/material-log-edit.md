# 原材料出入库日志编辑

`/material-daily-logs` 支持编辑业务日期、本条入库变动、本条出库变动和更正说明，并查看编辑历史。原材料、单位、原操作人、原操作时间及原操作前后数量保留，不伪造历史操作信息。

每条日志对应一次日数量调整，**本条变动量不是当天总数量**。例如某日入库数量先从 0 改为 10，再从 10 改为 15，两条日志分别代表 +10 和 +5。把第一条移到次日并改成 +12，原日保留后续 +5，次日增加 +12，当前总库存增加 2。减少日入库或日出库的历史调整用负变动量表示。

日期更正会把本条有效变动从原日期扣除、加入目标日期。目标日已有记录时累加，保留其他日志和已生效单据。只改日期不改变当前总库存，但会影响日期间的结余；数量更正按新旧净变动的差额调整库存和换算库存。不修改采购、出入库单据或历史价格。

保存前会校验原日期、目标日期的日入库与日出库数量非负，以及全部受影响日期的结余和当前库存非负。库存不足、日数量为负、精度或范围错误时，整个操作回退，原记录及库存保持原状。材料停用后禁止编辑。被修改日期的日录入版本同步递增，防止旧日录入页面覆盖更正结果。

编辑同时要求 `material_daily_logs:view` 和 `material_daily:update`。仅有日志查询权限的用户可查看原记录和编辑历史，不能编辑；接口执行同样的校验。编辑沿用现有权限，无权限迁移或自动扩大授权。

原日志保存在 `material_daily_logs`，新增只追加的 `material_daily_log_corrections` 保存每次日期、数量、说明的修改前后快照、编辑人、编辑时间和编辑后总库存。列表和日期筛选使用最新有效日期，原操作后总库存仍显示原历史快照。业务操作时间排序沿用原日志 ID 倒序。保存无变化不会新增编辑历史；并发编辑与旧版本重复提交返回 409，防止重复调整库存。

启动时沿用 `Base.metadata.create_all` 创建更正历史表，不修改旧日志表列或已有数据。更正与日期汇总、库存调整在一个事务内提交。

验证（隔离数据库）：

```bash
DATABASE_URL=sqlite:////tmp/litemom-material-log-edit-tests.db .venv/bin/python -m pytest backend/tests/test_material_log_edit.py backend/tests/test_material_daily.py backend/tests/test_user_permissions.py -q
cd frontend
npm run build
node tests/material-log-edit.mjs
```

浏览器用例拦截 API 并使用虚构数据，需要本地前端服务和 Chrome；可通过 `TEST_BASE_URL`、`CHROME_PATH` 指定。不要在生产环境运行会新增材料或修改库存的浏览器用例。
