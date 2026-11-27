<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import api, { errorMessage } from '../api'
import { auth, has } from '../auth'
import type { BottleSource } from '../types'
import TablePagination from './TablePagination.vue'

defineProps<{ sources: BottleSource[] }>()
interface ScrapReport {
  id: number; report_no: string; source_name: string; date_from: string; date_to: string
  report_date: string; quantity: number; creator_name: string; created_at: string
  filters: { body_code?: string; is_outbound?: boolean | null }
  status: 'ACTIVE' | 'VOID'; voided_by_name?: string; voided_at?: string
}
const rows = ref<ScrapReport[]>([])
const loading = ref(false)
const source = ref<number>()
const dates = ref<[string, string] | null>(null)
const status = ref('')
const mutating = ref(false)
const page = ref(1)
const pageSize = ref(20)
const total = ref(0)
const detail = ref<any>(null)
const detailVisible = ref(false)
const downloading = ref<number>()
let sequence = 0
async function load() {
  const current = ++sequence
  loading.value = true
  try {
    const { data } = await api.get('/scrap-reports', { params: { source_id: source.value, date_from: dates.value?.[0], date_to: dates.value?.[1], status: status.value || undefined, page: page.value, page_size: pageSize.value } })
    if (current !== sequence) return
    rows.value = data.items; total.value = data.total
    const last = Math.max(1, Math.ceil(total.value / pageSize.value))
    if (page.value > last) { page.value = last; await load() }
  } catch (err) { if (current === sequence) ElMessage.error(errorMessage(err)) }
  finally { if (current === sequence) loading.value = false }
}
function search() { page.value = 1; load() }
function pageChanged(next: number, size: number) { page.value = next; pageSize.value = size; load() }
async function showDetail(row: ScrapReport) {
  try { detail.value = (await api.get(`/scrap-reports/${row.id}`)).data; detailVisible.value = true }
  catch (err) { ElMessage.error(errorMessage(err)) }
}
async function download(row: ScrapReport) {
  downloading.value = row.id
  try {
    const { data } = await api.get(`/scrap-reports/${row.id}/word`, { responseType: 'blob' })
    const url = URL.createObjectURL(data)
    const link = document.createElement('a'); link.href = url; link.download = `报废报告-${row.source_name}-${row.report_no}.docx`; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (err) { ElMessage.error(errorMessage(err)) }
  finally { downloading.value = undefined }
}
async function voidReport(row: ScrapReport) {
  if (mutating.value) return
  mutating.value = true
  try {
    await ElMessageBox.confirm(`确认撤销报废报告“${row.report_no}”？将释放这份报告的 ${row.quantity} 只瓶子，它们可重新出报告；不改变瓶子的质量状态、库存和归属。原报告及明细仍保留。`, '撤销报废报告', { type: 'warning', confirmButtonText: '确认撤销', cancelButtonText: '取消' })
    await api.post(`/scrap-reports/${row.id}/void`)
    ElMessage.success('报废报告已撤销，相关瓶子的报告占用已解除')
    await load()
  } catch (err) { if (err !== 'cancel' && err !== 'close') ElMessage.error(errorMessage(err)) }
  finally { mutating.value = false }
}
async function deleteReport(row: ScrapReport) {
  if (mutating.value) return
  mutating.value = true
  try {
    await ElMessageBox.confirm(`确认彻底删除已撤销报告“${row.report_no}”？报告记录、历史明细和 Word 存档将永久删除，不能恢复；不会删除瓶子或影响它们后来生成的新报告。`, '彻底删除报废报告', { type: 'warning', confirmButtonText: '彻底删除', cancelButtonText: '取消' })
    await api.delete(`/scrap-reports/${row.id}`)
    ElMessage.success('已撤销的报废报告已彻底删除')
    await load()
  } catch (err) { if (err !== 'cancel' && err !== 'close') ElMessage.error(errorMessage(err)) }
  finally { mutating.value = false }
}
onMounted(load)
defineExpose({ load })
</script>

<template>
  <div class="scrap-reports">
    <form class="report-filters" @submit.prevent="search">
      <el-date-picker v-model="dates" type="daterange" value-format="YYYY-MM-DD" range-separator="至" start-placeholder="抄码开始日期" end-placeholder="抄码结束日期" />
      <el-select v-model="source" filterable clearable placeholder="全部供瓶单位"><el-option v-for="item in sources" :key="item.id" :value="item.id" :label="item.name" /></el-select>
      <el-select v-model="status" clearable placeholder="全部报告状态"><el-option label="有效" value="ACTIVE" /><el-option label="已撤销" value="VOID" /></el-select>
      <el-button type="primary" native-type="submit">查询报告</el-button>
    </form>
    <p class="muted">按报告记录的抄码时间区间查询（区间相交即显示）。有效报告占用的瓶子不可重复生成；撤销后可重新出报告。已撤销报告保留历史明细，只有已撤销报告才能彻底删除。</p>
    <el-table v-loading="loading" :data="rows" stripe>
      <el-table-column prop="report_no" label="报告编号" min-width="245" />
      <el-table-column prop="source_name" label="供瓶单位" min-width="180" />
      <el-table-column label="抄码时间区间" min-width="210"><template #default="{ row }">{{ row.date_from }} 至 {{ row.date_to }}</template></el-table-column>
      <el-table-column prop="report_date" label="报告日期" width="120" />
      <el-table-column prop="quantity" label="数量（只）" width="100" />
      <el-table-column prop="creator_name" label="生成人员" width="120" />
      <el-table-column label="状态" width="110"><template #default="{ row }"><el-tag :type="row.status === 'VOID' ? 'info' : 'success'">{{ row.status === 'VOID' ? '已撤销' : '有效' }}</el-tag></template></el-table-column>
      <el-table-column label="撤销信息" min-width="190"><template #default="{ row }">{{ row.voided_by_name || '—' }}<div v-if="row.voided_at" class="muted">{{ new Date(`${row.voided_at}Z`).toLocaleString('zh-CN', { hour12: false }) }}</div></template></el-table-column>
      <el-table-column label="操作" width="250" fixed="right"><template #default="{ row }"><el-button link type="primary" :disabled="mutating" @click="showDetail(row)">明细</el-button><el-button v-if="row.status !== 'VOID'" link type="primary" :disabled="mutating" :loading="downloading === row.id" @click="download(row)">下载 Word</el-button><el-button v-if="row.status !== 'VOID' && has('inspection:delete')" link type="danger" :disabled="mutating || downloading !== undefined" @click="voidReport(row)">撤销</el-button><el-button v-if="row.status === 'VOID' && auth.user?.is_superadmin" link type="danger" :disabled="mutating" @click="deleteReport(row)">彻底删除</el-button></template></el-table-column>
    </el-table>
    <TablePagination :page="page" :page-size="pageSize" :total="total" @change="pageChanged" />
    <el-dialog v-model="detailVisible" class="scrap-report-detail" title="报废报告明细" width="min(1000px, 95vw)">
      <template v-if="detail">
        <p>{{ detail.report_no }} · {{ detail.source_name }} · {{ detail.quantity }} 只</p>
        <el-alert v-if="detail.status === 'VOID'" title="此报告已撤销，以下是原报告的历史明细，已不占用这些瓶子。" type="info" :closable="false" />
        <p class="muted">抄码日期：{{ detail.date_from }} 至 {{ detail.date_to }}；报告日期：{{ detail.report_date }}。瓶号筛选：{{ detail.filters.body_code || '全部' }}；出库状态：{{ detail.filters.is_outbound === true ? '仅已出库' : detail.filters.is_outbound === false ? '仅在库' : '全部' }}。</p>
        <el-table :data="detail.items" max-height="480" stripe><el-table-column prop="sequence" label="序号" width="65" /><el-table-column prop="body_code" label="瓶身编号" min-width="160" /><el-table-column prop="manufacture_date" label="生产日期" width="115" /><el-table-column prop="manufacturer" label="生产厂家" min-width="160" /><el-table-column prop="spec_name" label="规格" width="100" /><el-table-column prop="coding_date" label="抄码日期" width="115" /><el-table-column prop="inspection_note" label="备注" min-width="150" /></el-table>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.scrap-reports{padding:16px 18px}.report-filters{display:flex;flex-wrap:wrap;gap:12px}.report-filters :deep(.el-select){width:220px}.report-filters :deep(.el-date-editor){max-width:100%}.muted{font-size:12px;line-height:1.7}
</style>
