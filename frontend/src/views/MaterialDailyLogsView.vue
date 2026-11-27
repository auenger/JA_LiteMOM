<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import api, { errorMessage } from '../api'
import { has } from '../auth'
import PageHeader from '../components/PageHeader.vue'
import TablePagination from '../components/TablePagination.vue'
interface Log {
  id: number; business_date: string; material_name: string; unit: string; operator_name: string
  created_at: string; old_inbound: string; inbound: string; old_outbound: string; outbound: string; balance_after: string
  original_business_date: string; inbound_change: string; outbound_change: string; edit_version: number; note: string
  edited_by_name?: string; edited_at?: string
}
interface Correction { id: number; old_business_date: string; business_date: string; old_inbound_change: string; inbound_change: string; old_outbound_change: string; outbound_change: string; old_note: string; note: string; balance_after: string; operator_name: string; created_at: string }
const router = useRouter()
const filters = reactive({ date_from: '', date_to: '', query: '' })
let applied = { ...filters }
const rows = ref<Log[]>([]), loading = ref(false), failure = ref('')
const page = ref(1), pageSize = ref(20), total = ref(0)
const editing = ref<Log | null>(null), editVisible = ref(false), saving = ref(false)
const editForm = reactive({ business_date: '', inbound_change: 0 as number | undefined, outbound_change: 0 as number | undefined, note: '' })
const historyVisible = ref(false), historyLoading = ref(false), corrections = ref<Correction[]>([])
const number = (value: string | number) => Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
const time = (value: string) => new Date(`${value}Z`).toLocaleString('zh-CN', { hour12: false })
let requestId = 0
async function load() {
  const id = ++requestId
  loading.value = true; failure.value = ''; rows.value = []
  try {
    const { data } = await api.get('/material-daily/logs/list', { params: {
      date_from: applied.date_from || undefined, date_to: applied.date_to || undefined,
      query: applied.query || undefined, page: page.value, page_size: pageSize.value,
    } })
    if (id !== requestId) return
    rows.value = data.items; total.value = data.total
    const lastPage = Math.max(1, Math.ceil(total.value / pageSize.value))
    if (page.value > lastPage) { page.value = lastPage; await load() }
  } catch (err) {
    if (id === requestId) { failure.value = errorMessage(err); total.value = 0 }
  } finally { if (id === requestId) loading.value = false }
}
function search() {
  if (filters.date_from && filters.date_to && filters.date_from > filters.date_to) {
    ElMessage.warning('开始日期不能晚于结束日期'); return
  }
  applied = { ...filters }; page.value = 1; load()
}
function reset() { Object.assign(filters, { date_from: '', date_to: '', query: '' }); search() }
function pageChanged(next: number, size: number) { page.value = next; pageSize.value = size; load() }
function openEdit(log: Log) {
  editing.value = { ...log }
  Object.assign(editForm, { business_date: log.business_date, inbound_change: Number(log.inbound_change), outbound_change: Number(log.outbound_change), note: log.note || '' })
  editVisible.value = true
}
async function saveEdit() {
  if (!editing.value || saving.value) return
  if (!editForm.business_date || !Number.isFinite(editForm.inbound_change) || !Number.isFinite(editForm.outbound_change)) { ElMessage.warning('请填写业务日期和有效的变动数量'); return }
  saving.value = true
  try {
    await api.put(`/material-daily/logs/${editing.value.id}`, { ...editForm, edit_version: editing.value.edit_version })
    ElMessage.success('出入库日志已更正，日期汇总和库存已同步')
    editVisible.value = false; await load()
  } catch (err) { ElMessage.error(errorMessage(err)) }
  finally { saving.value = false }
}
async function showHistory(log: Log) {
  historyLoading.value = true
  try { corrections.value = (await api.get(`/material-daily/logs/${log.id}/corrections`)).data.items; historyVisible.value = true }
  catch (err) { ElMessage.error(errorMessage(err)) }
  finally { historyLoading.value = false }
}
onMounted(load)
</script>
<template>
  <div>
    <PageHeader title="出入库日志" description="查看原材料出入库变更记录，支持更正业务日期和本条变动数量，保留原操作与编辑历史。">
      <el-button v-if="has('material_daily:view')" @click="router.push('/material-daily')">返回出入库管理</el-button>
    </PageHeader>
    <section class="surface">
      <form class="surface-header log-filters" @submit.prevent="search">
        <label>业务日期从<el-date-picker v-model="filters.date_from" type="date" value-format="YYYY-MM-DD" placeholder="不限开始日期" :editable="false" /></label>
        <label>至<el-date-picker v-model="filters.date_to" type="date" value-format="YYYY-MM-DD" placeholder="不限结束日期" :editable="false" /></label>
        <el-input v-model="filters.query" class="search-input" placeholder="搜索原材料名称" clearable :maxlength="120" />
        <el-button type="primary" native-type="submit">查询</el-button><el-button @click="reset">重置</el-button>
      </form>
      <el-alert v-if="failure" :title="failure" type="error" show-icon :closable="false" />
      <el-table v-loading="loading" :data="rows" stripe row-key="id" empty-text="暂无符合条件的出入库变更记录">
        <el-table-column label="业务日期" width="135"><template #default="{ row }">{{ row.business_date }}<div v-if="row.business_date !== row.original_business_date" class="muted">原：{{ row.original_business_date }}</div></template></el-table-column>
        <el-table-column label="操作时间" min-width="180"><template #default="{ row }">{{ time(row.created_at) }}</template></el-table-column>
        <el-table-column prop="operator_name" label="操作人" min-width="110" />
        <el-table-column prop="material_name" label="原材料" min-width="160" />
        <el-table-column label="本条入库变动" min-width="185"><template #default="{ row }"><strong>{{ number(row.inbound_change) }} {{ row.unit }}</strong><div class="muted">原记录：{{ number(row.old_inbound) }} → {{ number(row.inbound) }}</div></template></el-table-column>
        <el-table-column label="本条出库变动" min-width="185"><template #default="{ row }"><strong>{{ number(row.outbound_change) }} {{ row.unit }}</strong><div class="muted">原记录：{{ number(row.old_outbound) }} → {{ number(row.outbound) }}</div></template></el-table-column>
        <el-table-column label="原操作后总库存" min-width="150" align="right"><template #default="{ row }">{{ number(row.balance_after) }} {{ row.unit }}</template></el-table-column>
        <el-table-column label="更正说明" min-width="180"><template #default="{ row }">{{ row.note || '—' }}<div v-if="row.edited_at" class="muted">{{ row.edited_by_name }} · {{ time(row.edited_at) }}</div></template></el-table-column>
        <el-table-column v-if="has('material_daily:update') || rows.some(row => row.edit_version)" label="操作" width="150" fixed="right"><template #default="{ row }"><el-button v-if="has('material_daily:update')" link type="primary" :disabled="saving" @click="openEdit(row)">编辑</el-button><el-button v-if="row.edit_version" link type="primary" :loading="historyLoading" @click="showHistory(row)">编辑历史</el-button></template></el-table-column>
      </el-table>
      <TablePagination :page="page" :page-size="pageSize" :total="total" @change="pageChanged" />
    </section>
    <el-dialog v-model="editVisible" class="material-log-edit" title="编辑出入库日志" width="min(560px, 95vw)" :close-on-click-modal="!saving" :close-on-press-escape="!saving" :show-close="!saving">
      <template v-if="editing">
        <p><strong>{{ editing.material_name }}</strong>（{{ editing.unit }}）</p>
        <p class="muted">原操作：{{ editing.operator_name }} · {{ time(editing.created_at) }}。原操作信息保留。</p>
        <el-form label-position="top">
          <el-form-item label="业务日期" required><el-date-picker v-model="editForm.business_date" type="date" value-format="YYYY-MM-DD" :clearable="false" :disabled="saving" /></el-form-item>
          <div class="quantity-fields">
            <el-form-item label="本条入库变动" required><el-input-number v-model="editForm.inbound_change" aria-label="本条入库变动" :precision="2" :controls="false" :disabled="saving" /></el-form-item>
            <el-form-item label="本条出库变动" required><el-input-number v-model="editForm.outbound_change" aria-label="本条出库变动" :precision="2" :controls="false" :disabled="saving" /></el-form-item>
          </div>
          <p class="muted">这是本条记录的变动量，不是当天总数量。正数增加对应的日入库／出库，负数减少；原记录的修改前后数值保留。</p>
          <el-form-item label="更正说明"><el-input v-model="editForm.note" type="textarea" :rows="3" maxlength="500" show-word-limit :disabled="saving" placeholder="例如：业务日期录错，改为实际收发日期" /></el-form-item>
        </el-form>
        <el-alert title="保存会同步原日期和目标日期的汇总及后续结余；造成负数量或库存不足时不能保存。" type="warning" :closable="false" />
      </template>
      <template #footer><el-button :disabled="saving" @click="editVisible = false">取消</el-button><el-button type="primary" :loading="saving" @click="saveEdit">保存更正</el-button></template>
    </el-dialog>
    <el-dialog v-model="historyVisible" class="material-log-history" title="出入库日志编辑历史" width="min(1100px, 95vw)">
      <el-table :data="corrections" stripe max-height="500"><el-table-column label="编辑时间" min-width="180"><template #default="{ row }">{{ time(row.created_at) }}</template></el-table-column><el-table-column prop="operator_name" label="编辑人" width="110" /><el-table-column label="业务日期（前 → 后）" min-width="220"><template #default="{ row }">{{ row.old_business_date }} → {{ row.business_date }}</template></el-table-column><el-table-column label="入库变动（前 → 后）" min-width="160"><template #default="{ row }">{{ number(row.old_inbound_change) }} → {{ number(row.inbound_change) }}</template></el-table-column><el-table-column label="出库变动（前 → 后）" min-width="160"><template #default="{ row }">{{ number(row.old_outbound_change) }} → {{ number(row.outbound_change) }}</template></el-table-column><el-table-column label="更正说明（前 → 后）" min-width="190"><template #default="{ row }">{{ row.old_note || '—' }} → {{ row.note || '—' }}</template></el-table-column><el-table-column label="编辑后总库存" min-width="140"><template #default="{ row }">{{ number(row.balance_after) }}</template></el-table-column></el-table>
    </el-dialog>
  </div>
</template>
<style scoped>
.log-filters { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.log-filters label { display: flex; align-items: center; gap: 8px; color: var(--ja-muted); }
.log-filters :deep(.el-date-editor) { width: 170px; }
.quantity-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.quantity-fields :deep(.el-input-number) { width: 100%; }
.muted { font-size: 12px; line-height: 1.7; }
@media (max-width: 760px) {
  .log-filters label { width: 100%; justify-content: space-between; }
  .log-filters :deep(.el-date-editor) { flex: 1; max-width: 240px; }
}
</style>
