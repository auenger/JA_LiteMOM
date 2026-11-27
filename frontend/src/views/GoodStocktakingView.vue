<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import api, { errorMessage } from '../api'
import { auth, has } from '../auth'
import PageHeader from '../components/PageHeader.vue'
import TablePagination from '../components/TablePagination.vue'
import { csvFilename, parseCount, result, rowKey, stocktakingCsv, summarize, validateSnapshot } from '../goodStocktaking'
import type { GoodStocktakingSnapshot } from '../types'

const snapshot = ref<GoodStocktakingSnapshot | null>(null)
const state = ref<'loading' | 'ready' | 'error'>('loading')
const error = ref('')
const drafts = reactive(new Map<string, string>())
const sourceId = ref<number | ''>(''), specId = ref<number | ''>('')
const page = ref(1), pageSize = ref(20)
const confirming = ref(false)
let requestId = 0, mounted = true, controller: AbortController | undefined
const rows = computed(() => snapshot.value?.rows || [])
const sources = computed(() => [...new Map(rows.value.map(row => [row.source_id, { id: row.source_id, name: row.source_name, active: row.source_active }])).values()])
const specs = computed(() => [...new Map(rows.value.map(row => [row.spec_id, { id: row.spec_id, name: row.spec_name, active: row.spec_active }])).values()])
const filteredRows = computed(() => rows.value.filter(row => (sourceId.value === '' || row.source_id === sourceId.value) && (specId.value === '' || row.spec_id === specId.value)))
const pageRows = computed(() => filteredRows.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value))
const totals = computed(() => summarize(filteredRows.value, drafts))
const invalidCount = computed(() => [...drafts.values()].filter(raw => parseCount(raw).kind === 'invalid').length)
const canEdit = computed(() => state.value === 'ready' && has('bottle_zones:view'))
const exportReason = computed(() => !has('bottle_zones:view') ? '无查看权限' : state.value === 'loading' ? '正在加载账面，暂不能导出' : state.value === 'error' ? '账面读取失败，请重试后导出' : invalidCount.value ? `有 ${invalidCount.value} 项输入无效（含隐藏行），请清空筛选并更正` : !filteredRows.value.length ? '当前条件无数据，不能导出' : '')
watch([sourceId, specId], () => { page.value = 1 })
async function load() {
  const id = ++requestId
  controller?.abort()
  controller = new AbortController()
  state.value = 'loading'
  error.value = ''
  try {
    const response = await api.get('/good-stocktaking', { signal: controller.signal })
    const next = validateSnapshot(response.data)
    if (!mounted || id !== requestId) return
    snapshot.value = next
    drafts.clear()
    if (!next.rows.some(row => row.source_id === sourceId.value)) sourceId.value = ''
    if (!next.rows.some(row => row.spec_id === specId.value)) specId.value = ''
    page.value = 1
    state.value = 'ready'
  } catch (cause: unknown) {
    if (!mounted || id !== requestId) return
    const status = (cause as { response?: { status?: number } }).response?.status
    error.value = status === 403 ? '无查看权限，请联系管理员' : status === 401 ? '登录已失效，请重新登录' : errorMessage(cause)
    state.value = 'error'
  }
}
async function refresh() {
  if (state.value === 'loading' || confirming.value) return
  if ([...drafts.values()].some(raw => raw.trim())) {
    confirming.value = true
    const identity = requestId
    try { await ElMessageBox.confirm('刷新将清空本轮实盘并重新加载账面', '刷新账面', { confirmButtonText: '确认刷新', cancelButtonText: '取消', type: 'warning' }) }
    catch { return }
    finally { confirming.value = false }
    if (!mounted || identity !== requestId) return
  }
  await load()
}
function download() {
  if (exportReason.value || !snapshot.value) return
  const blob = new Blob([stocktakingCsv(snapshot.value, filteredRows.value, drafts)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = csvFilename(snapshot.value)
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
watch(() => auth.user?.id, () => {
  ++requestId
  controller?.abort()
  drafts.clear()
  snapshot.value = null
  if (auth.user && has('bottle_zones:view')) void load()
  else { state.value = 'error'; error.value = '登录身份已变化，请重新登录或确认权限' }
})
onMounted(load)
onBeforeUnmount(() => { mounted = false; ++requestId; controller?.abort(); drafts.clear() })
</script>

<template>
  <div class="good-stocktaking">
    <PageHeader title="良品库盘点" description="按库存归属单位与规格核对当前良品账面">
      <el-button :disabled="state === 'loading' || confirming" @click="refresh">{{ state === 'error' ? '重试读取账面' : '刷新账面' }}</el-button>
      <el-button class="export-csv" type="primary" :disabled="Boolean(exportReason)" @click="download">导出当前结果 CSV</el-button>
    </PageHeader>
    <el-alert title="仅盘点核对，不调整库存。账面含剩余无编号良品补录，按归属/规格负结余取零；不代表负库存审计。草稿仅本页有效，离开或浏览器刷新后丢失。库存不锁定，账面为本次加载结果。" type="info" :closable="false" />
    <p v-if="snapshot" class="snapshot-time">{{ state === 'error' ? '旧账面，刷新失败。' : '' }}账面业务日：{{ snapshot.business_date }} · 加载时间：{{ snapshot.generated_at }}</p>
    <el-alert v-if="state === 'error'" :title="`账面读取失败：${error}`" type="error" :closable="false" />
    <p v-if="state === 'loading'" role="status">正在加载账面…</p>
    <section class="surface stocktaking-body">
      <div class="filters">
        <el-select v-model="sourceId" class="source-filter" :value-on-clear="''" clearable filterable placeholder="全部库存归属单位" aria-label="库存归属单位">
          <el-option v-for="item in sources" :key="item.id" :value="item.id" :label="`${item.name} #${item.id}${item.active === false ? '（停用）' : ''}`" />
        </el-select>
        <el-select v-model="specId" class="spec-filter" :value-on-clear="''" clearable filterable placeholder="全部钢瓶规格" aria-label="钢瓶规格">
          <el-option v-for="item in specs" :key="item.id" :value="item.id" :label="`${item.name} #${item.id}${item.active === false ? '（停用）' : ''}`" />
        </el-select>
        <el-button @click="sourceId = ''; specId = ''">清空筛选</el-button>
      </div>
      <p v-if="exportReason" class="export-reason">{{ exportReason }}</p>
      <div v-if="state === 'ready'" class="totals" role="status">
        <span>账面合计 <b>{{ totals.book }}</b> 只</span><span>已盘点 <b>{{ totals.counted }}</b> 项</span><span>盘盈 <b>{{ totals.surplus }}</b> 只</span><span>盘亏 <b>{{ totals.shortage }}</b> 只</span>
      </div>
      <el-table v-if="snapshot" :data="pageRows" :row-key="rowKey" stripe :empty-text="rows.length ? '当前筛选无结果' : '当前无良品库存'">
        <el-table-column label="库存归属单位" min-width="190"><template #default="{ row }">{{ row.source_name }} <small>#{{ row.source_id }}{{ row.source_active === false ? '（停用）' : '' }}</small></template></el-table-column>
        <el-table-column label="钢瓶规格" min-width="160"><template #default="{ row }">{{ row.spec_name }} <small>#{{ row.spec_id }}{{ row.spec_active === false ? '（停用）' : '' }}</small></template></el-table-column>
        <el-table-column prop="book_quantity" label="账面数量（只）" min-width="130" align="right" />
        <el-table-column label="实盘数量（只）" min-width="220"><template #default="{ row }">
          <el-input :model-value="drafts.get(rowKey(row)) || ''" :data-key="rowKey(row)" :aria-label="`实盘 ${row.source_name} ${row.spec_name}`" inputmode="numeric" placeholder="未盘点" :disabled="!canEdit" @update:model-value="drafts.set(rowKey(row), $event)" />
          <small v-if="result(row, drafts.get(rowKey(row))).kind === 'invalid'" class="input-error">请输入非负安全整数（最大 9007199254740991）</small>
        </template></el-table-column>
        <el-table-column label="差异（只）" min-width="120" align="right"><template #default="{ row }">{{ result(row, drafts.get(rowKey(row))).difference === null ? '—' : (result(row, drafts.get(rowKey(row))).difference! > 0 ? '+' : '') + result(row, drafts.get(rowKey(row))).difference }}</template></el-table-column>
        <el-table-column label="盘点状态" min-width="110"><template #default="{ row }">{{ result(row, drafts.get(rowKey(row))).status }}</template></el-table-column>
      </el-table>
      <TablePagination v-if="snapshot" :page="page" :page-size="pageSize" :total="filteredRows.length" @change="(next, size) => { page = next; pageSize = size }" />
    </section>
  </div>
</template>

<style scoped>
.stocktaking-body{margin-top:16px;overflow:hidden}.filters,.totals{display:flex;flex-wrap:wrap;gap:16px;padding:18px}.filters .el-select{width:260px;max-width:100%}.totals{border-block:1px solid var(--ja-line)}.totals b{font-size:20px;margin:0 6px}.snapshot-time,.export-reason{color:var(--ja-muted);font-size:13px}.export-reason{padding:0 18px}.input-error{display:block;color:var(--el-color-danger);line-height:1.5}small{color:var(--ja-muted)}
</style>
