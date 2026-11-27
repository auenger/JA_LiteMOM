<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import api, { errorMessage } from '../api'
import { has } from '../auth'
import type { Bottle, BottleSource, BottleSpec } from '../types'
import EmptyState from '../components/EmptyState.vue'
import GameIcon from '../components/GameIcon.vue'
import PageHeader from '../components/PageHeader.vue'
import StatusTag from '../components/StatusTag.vue'
import TablePagination from '../components/TablePagination.vue'
import ScrapReports from '../components/ScrapReports.vue'

const rows = ref<Bottle[]>([])
const sources = ref<BottleSource[]>([])
const specs = ref<BottleSpec[]>([])
const loading = ref(false)
const copying = ref(false)
const loadFailed = ref(false)
const sourceFilter = ref<number | undefined>()
const zone = ref<'GOOD' | 'BAD' | 'SCRAP' | 'REPORT'>('GOOD')
const scrapReported = ref('pending')
const reportDialog = ref(false)
const reportRows = ref<Bottle[]>([])
const reportFilters = ref<ReturnType<typeof filterParams> | null>(null)
const reportLoading = ref(false)
const reportSaving = ref(false)
const reportsTab = ref<InstanceType<typeof ScrapReports>>()
const query = ref('')
const returnedFilter = ref<string>('')
const outboundFilter = ref('')
const dateRange = ref<[string, string] | null>(null)
const page = ref(1)
const pageSize = ref(20)
const total = ref(0)
const dialog = ref(false)
const selected = ref<Bottle | null>(null)
const form = reactive({ zone: 'BAD' as 'GOOD' | 'BAD' | 'SCRAP', note: '', returned_to_customer: true })
function filterParams() {
  return { zone: zone.value, scrap_reported: zone.value === 'SCRAP' && scrapReported.value ? scrapReported.value === 'reported' : undefined, include_outbound: zone.value !== 'GOOD', is_outbound: zone.value !== 'GOOD' && outboundFilter.value ? outboundFilter.value === 'outbound' : undefined, source_id: zone.value === 'GOOD' ? undefined : sourceFilter.value, returned_to_customer: zone.value === 'BAD' && returnedFilter.value ? returnedFilter.value === 'yes' : undefined, body_code: query.value.trim() || undefined, date_from: dateRange.value?.[0], date_to: dateRange.value?.[1] }
}
const appliedFilters = ref<ReturnType<typeof filterParams> | null>(null)
let loadSequence = 0

async function load() {
  if (zone.value === 'REPORT') { ++loadSequence; loading.value = false; await reportsTab.value?.load(); return }
  const sequence = ++loadSequence
  const params = filterParams()
  loading.value = true
  loadFailed.value = false
  try {
    const [records, options] = await Promise.all([api.get('/bottles', { params: { ...params, page: page.value, page_size: pageSize.value } }), api.get('/options')])
    if (sequence !== loadSequence) return
    rows.value = records.data.items; total.value = records.data.total; sources.value = options.data.sources; specs.value = options.data.specs
    appliedFilters.value = params
  } catch (err) { if (sequence === loadSequence) { loadFailed.value = true; ElMessage.error(errorMessage(err)) } } finally { if (sequence === loadSequence) loading.value = false }
}
function search() { page.value = 1; load() }
function resetFilters() { dateRange.value = null; returnedFilter.value = ''; outboundFilter.value = ''; sourceFilter.value = undefined; query.value = ''; scrapReported.value = 'pending'; search() }
function changeZone(value: 'GOOD' | 'BAD' | 'SCRAP' | 'REPORT') { zone.value = value; returnedFilter.value = ''; if (value === 'GOOD') { sourceFilter.value = undefined; outboundFilter.value = '' }; search() }
async function previewReport() {
  const params = filterParams()
  if (!params.source_id || !params.date_from || !params.date_to) { ElMessage.warning('请选择抄码时间区间和供瓶单位'); return }
  if (params.scrap_reported !== false) { ElMessage.warning('请切换为“未出报告”后查询'); return }
  reportLoading.value = true
  try {
    const bottles: Bottle[] = []
    let expectedTotal = 0
    for (let next = 1; next === 1 || bottles.length < expectedTotal; next++) {
      const { data } = await api.get('/bottles', { params: { ...params, page: next, page_size: 100 } })
      if (next === 1) expectedTotal = data.total
      if (data.total !== expectedTotal || (!data.items.length && bottles.length < expectedTotal)) throw new Error('查询结果已变化，请重新查询')
      bottles.push(...data.items)
    }
    if (!bottles.length) { ElMessage.warning('当前条件没有尚未出报告的报废瓶'); return }
    if (bottles.length !== expectedTotal || new Set(bottles.map(b => b.id)).size !== expectedTotal) throw new Error('查询结果已变化，请重新查询')
    reportRows.value = bottles; reportFilters.value = params; reportDialog.value = true
  } catch (err) { ElMessage.error(errorMessage(err)) }
  finally { reportLoading.value = false }
}
async function createReport() {
  if (!reportFilters.value || reportSaving.value) return
  reportSaving.value = true
  try {
    await api.post('/scrap-reports', { source_id: reportFilters.value.source_id, date_from: reportFilters.value.date_from, date_to: reportFilters.value.date_to, body_code: reportFilters.value.body_code, is_outbound: reportFilters.value.is_outbound, expected_bottle_ids: reportRows.value.map(b => b.id) }, { timeout: 60000 })
    ElMessage.success('报废报告已生成，可在报废报告页下载 Word')
    reportDialog.value = false; changeZone('REPORT')
  } catch (err) { ElMessage.error(errorMessage(err)) }
  finally { reportSaving.value = false }
}
function openChange(row: Bottle, target: 'GOOD' | 'BAD' | 'SCRAP') { selected.value = row; form.zone = target; form.note = ''; form.returned_to_customer = target === 'BAD'; dialog.value = true }
function targetName() { return form.zone === 'GOOD' ? '良品' : form.zone === 'BAD' ? '不良品' : '报废' }
async function submit() {
  if (!selected.value) return
  try { await api.put(`/bottles/${selected.value.id}/status`, form); ElMessage.success(form.zone === 'SCRAP' ? '已转为报废，报废库存增加 1' : `已转入${targetName()}库`); dialog.value = false; await load() } catch (err) { ElMessage.error(errorMessage(err)) }
}
function pageChanged(nextPage: number, nextSize: number) { page.value = nextPage; pageSize.value = nextSize; load() }
function sourceName(id: number) { return sources.value.find((item) => item.id === id)?.name || `单位 #${id}` }
function specName(id: number) { return specs.value.find((item) => item.id === id)?.name || `规格 #${id}` }
async function copyResults() {
  if (loading.value || copying.value || loadFailed.value || !appliedFilters.value || !total.value) return
  const params = { ...appliedFilters.value }
  const sourceLabels = new Map(sources.value.map((item) => [item.id, item.name]))
  const sourceLabel = (id: number) => sourceLabels.get(id) || `单位 #${id}`
  const clean = (value: string | undefined | null) => value?.replace(/[\r\n]+/g, ' ').trim() || '-'
  copying.value = true
  try {
    const bottles: Bottle[] = []
    let expectedTotal = 0
    for (let nextPage = 1; nextPage === 1 || bottles.length < expectedTotal; nextPage++) {
      const { data } = await api.get('/bottles', { params: { ...params, page: nextPage, page_size: 100 } })
      if (nextPage === 1) expectedTotal = data.total
      if (data.total !== expectedTotal || (!data.items.length && bottles.length < expectedTotal)) throw new Error('查询结果已变化，请重新查询后复制')
      bottles.push(...data.items)
    }
    if (!bottles.length) { ElMessage.warning('当前查询没有可复制的瓶子'); return }
    if (bottles.length !== expectedTotal || new Set(bottles.map((bottle) => bottle.id)).size !== expectedTotal) throw new Error('查询结果已变化，请重新查询后复制')
    const customers = params.source_id ? sourceLabel(params.source_id) : [...new Set(bottles.map((bottle) => sourceLabel(bottle.source_id)))].join('、')
    const period = params.date_from || params.date_to ? `${params.date_from || '不限'} 至 ${params.date_to || '不限'}` : '全部日期'
    const lines = bottles.map((bottle) => clean(bottle.body_code))
    const text = [params.zone === 'BAD' ? '不良品瓶子信息' : '报废瓶子信息', `客户（供瓶单位）：${clean(customers)}`, `时间区间（抄码日期）：${period}`, `出库状态：${params.is_outbound === true ? '仅已出库' : params.is_outbound === false ? '仅在库' : '全部（含已出库）'}`, `数量：${bottles.length} 只`, ...(params.body_code ? [`瓶身编号筛选：${clean(params.body_code)}`] : []), '', ...lines].join('\n')
    try { await navigator.clipboard.writeText(text) } catch {
      const textarea = document.createElement('textarea')
      textarea.value = text; textarea.style.position = 'fixed'; textarea.style.opacity = '0'; textarea.setAttribute('readonly', '')
      document.body.appendChild(textarea)
      try { textarea.select(); if (!document.execCommand('copy')) throw new Error('复制失败，请检查浏览器剪贴板权限后重试') } finally { textarea.remove() }
    }
    ElMessage.success(`已复制全部 ${bottles.length} 只瓶子信息`)
  } catch (err) { ElMessage.error(errorMessage(err)) } finally { copying.value = false }
}
async function undoCoding(row: Bottle) {
  try {
    await ElMessageBox.confirm(`确认撤销瓶身编号“${row.body_code}”的抄码？该瓶会从良品库和抄码记录中移除，待抄码余量加回 1。`, '撤销抄码', { type: 'warning' })
    await api.delete(`/bottles/${row.id}/coding`)
    ElMessage.success('抄码已撤销，待抄码余量已恢复')
    await load()
  } catch (err: any) { if (err !== 'cancel') ElMessage.error(errorMessage(err)) }
}
onMounted(load)
</script>

<template>
  <div class="quality-page">
    <PageHeader title="质量分类库" description="集中查看良品、不良品和报废瓶，并按权限调整质量状态。"><el-button @click="load"><GameIcon name="refresh" />刷新</el-button></PageHeader>
    <section class="surface quality-surface">
      <form class="inventory-filters" @submit.prevent="search">
        <div class="filter-mode-row">
          <div class="filter-mode-field">
            <span class="filter-label">库存类型</span>
            <el-radio-group :model-value="zone" aria-label="库存类型" @change="changeZone">
              <el-radio-button value="GOOD">良品库</el-radio-button>
              <el-radio-button value="BAD">不良品库</el-radio-button>
              <el-radio-button value="SCRAP">报废库</el-radio-button>
              <el-radio-button value="REPORT">报废报告</el-radio-button>
            </el-radio-group>
          </div>
          <span v-if="zone !== 'REPORT'" class="filter-total">共 <strong>{{ total }}</strong> 条记录</span>
        </div>
        <div v-if="zone !== 'REPORT'" class="filter-grid" :class="{ 'has-source-filter': zone !== 'GOOD' }">
          <label class="filter-field date-filter">
            <span class="filter-label">抄码日期</span>
            <el-date-picker v-model="dateRange" type="daterange" value-format="YYYY-MM-DD" range-separator="至" start-placeholder="开始日期" end-placeholder="结束日期" clearable />
          </label>
          <label v-if="zone === 'BAD'" class="filter-field returned-filter">
            <span class="filter-label">退还客户</span>
            <el-select v-model="returnedFilter" clearable placeholder="全部状态" @change="search">
              <el-option label="退还客户：是" value="yes" />
              <el-option label="退还客户：否" value="no" />
            </el-select>
          </label>
          <label v-if="zone !== 'GOOD'" class="filter-field source-filter">
            <span class="filter-label">供瓶单位</span>
            <el-select v-model="sourceFilter" filterable clearable placeholder="全部供瓶单位" @change="search"><el-option v-for="item in sources" :key="item.id" :label="item.name" :value="item.id" /></el-select>
          </label>
          <label class="filter-field code-filter">
            <span class="filter-label">瓶身编号</span>
            <el-input v-model="query" clearable placeholder="输入瓶身编号" @keyup.enter="search"><template #prefix><GameIcon name="search" /></template></el-input>
          </label>
          <label v-if="zone !== 'GOOD'" class="filter-field outbound-filter">
            <span class="filter-label">出库状态</span>
            <el-select v-model="outboundFilter" clearable placeholder="全部（含已出库）" @change="search"><el-option label="仅在库" value="stock" /><el-option label="仅已出库" value="outbound" /></el-select>
          </label>
          <div class="filter-actions">
            <el-button type="primary" native-type="submit"><GameIcon name="search" />查询</el-button>
            <el-button @click="resetFilters">重置</el-button>
            <el-button v-if="zone !== 'GOOD'" :loading="copying" :disabled="loading || loadFailed || !total" @click="copyResults">快捷复制</el-button>
            <el-button v-if="zone === 'SCRAP' && has('inspection:create')" type="danger" :loading="reportLoading" :disabled="loading || reportSaving || !total || scrapReported !== 'pending'" @click="previewReport">出报废报告</el-button>
          </div>
          <label v-if="zone === 'SCRAP'" class="filter-field"><span class="filter-label">报废报告状态</span><el-select v-model="scrapReported" @change="search"><el-option label="未出报告" value="pending" /><el-option label="已出报告" value="reported" /><el-option label="全部" value="" /></el-select></label>
        </div>
      </form>
      <ScrapReports v-if="zone === 'REPORT'" ref="reportsTab" :sources="sources" />
      <template v-else>
      <div v-if="zone !== 'GOOD'" class="return-summary">当前条件共 {{ total }} 条记录，默认包含按出库前质量状态归类的已出库钢瓶，并非当前在库数量。已出库记录只读。<template v-if="zone === 'BAD'">退还客户标识仅用于统计，历史未标记记录不计入“是 / 否”筛选。</template></div>
      <el-table v-if="rows.length" v-loading="loading" class="desktop-quality-table" :data="rows" stripe>
        <el-table-column prop="body_code" label="瓶身编号" min-width="170"><template #default="{ row }"><strong class="numeric">{{ row.body_code }}</strong></template></el-table-column>
        <el-table-column prop="coding_date" label="抄码日期" width="115" />
        <el-table-column prop="manufacture_date" label="生产日期" width="115"><template #default="{ row }">{{ row.manufacture_date || '-' }}</template></el-table-column>
        <el-table-column label="供瓶单位" min-width="160"><template #default="{ row }">{{ sourceName(row.source_id) }}</template></el-table-column>
        <el-table-column label="瓶子规格" width="130"><template #default="{ row }">{{ specName(row.spec_id) }}</template></el-table-column>
        <el-table-column prop="coded_by_name" label="抄码人员" width="120" />
        <el-table-column label="状态" width="95"><template #default="{ row }"><StatusTag :status="row.zone" /></template></el-table-column>
        <el-table-column label="检验单" width="135"><template #default="{ row }"><el-tag v-if="row.inspection_document_status === 'INSPECTED'" type="success" size="small">已检验</el-tag><span v-else class="muted">未生成</span></template></el-table-column>
        <el-table-column v-if="zone === 'BAD'" label="退还客户" width="110"><template #default="{ row }"><el-tag v-if="row.returned_to_customer === true" type="warning">是</el-tag><span v-else>{{ row.returned_to_customer === false ? '否' : '未标记' }}</span></template></el-table-column>
        <el-table-column prop="inspection_note" label="状态备注" min-width="160"><template #default="{ row }">{{ row.inspection_note || '-' }}</template></el-table-column>
        <el-table-column v-if="zone === 'SCRAP'" label="报废报告" width="110"><template #default="{ row }"><el-tag :type="row.scrap_report_id ? 'success' : 'info'">{{ row.scrap_report_id ? '已出报告' : '未出报告' }}</el-tag></template></el-table-column>
        <el-table-column label="操作" width="270" fixed="right"><template #default="{ row }"><span v-if="row.zone === 'OUTBOUND'" class="muted">已出库，不可修改</span><span v-else-if="row.inspection_document_status === 'INSPECTED'" class="muted">检验资料已锁定</span><template v-else><template v-if="row.zone === 'GOOD' && has('inspection:create')"><el-button link type="danger" @click="openChange(row, 'BAD')">转为不良品</el-button><el-button link type="danger" @click="openChange(row, 'SCRAP')">转为报废</el-button></template><template v-if="row.zone === 'BAD' && has('inspection:create')"><el-button link type="success" @click="openChange(row, 'GOOD')">转为良品</el-button><el-button link type="danger" @click="openChange(row, 'SCRAP')">转为报废</el-button></template><el-button v-if="row.zone === 'SCRAP' && has('inspection:create')" link type="success" @click="openChange(row, 'GOOD')">转回良品</el-button><el-button v-if="row.zone === 'GOOD' && has('coding:delete')" link type="danger" @click="undoCoding(row)">撤销抄码</el-button></template></template></el-table-column>
      </el-table>
      <div v-if="rows.length" v-loading="loading" class="mobile-quality-list">
        <article v-for="row in rows" :key="row.id" class="quality-record">
          <div class="quality-record-heading">
            <div><span>瓶身编号</span><strong class="numeric">{{ row.body_code }}</strong></div>
            <StatusTag :status="row.zone" />
          </div>
          <dl class="quality-record-details">
            <div><dt>抄码日期</dt><dd>{{ row.coding_date }}</dd></div>
            <div><dt>生产日期</dt><dd>{{ row.manufacture_date || '-' }}</dd></div>
            <div><dt>供瓶单位</dt><dd>{{ sourceName(row.source_id) }}</dd></div>
            <div><dt>瓶子规格</dt><dd>{{ specName(row.spec_id) }}</dd></div>
            <div><dt>抄码人员</dt><dd>{{ row.coded_by_name }}</dd></div>
            <div><dt>检验单</dt><dd><el-tag v-if="row.inspection_document_status === 'INSPECTED'" type="success" size="small">已检验</el-tag><span v-else>未生成</span></dd></div>
            <div v-if="zone === 'BAD'"><dt>退还客户</dt><dd>{{ row.returned_to_customer === true ? '是' : row.returned_to_customer === false ? '否' : '未标记' }}</dd></div>
            <div v-if="row.inspection_note" class="record-note"><dt>状态备注</dt><dd>{{ row.inspection_note }}</dd></div>
            <div v-if="zone === 'SCRAP'"><dt>报废报告</dt><dd>{{ row.scrap_report_id ? '已出报告' : '未出报告' }}</dd></div>
          </dl>
          <div class="mobile-record-actions">
            <span v-if="row.zone === 'OUTBOUND'" class="muted">已出库，不可修改</span>
            <span v-else-if="row.inspection_document_status === 'INSPECTED'" class="muted">检验资料已锁定</span>
            <template v-else>
              <el-button v-if="row.zone === 'GOOD' && has('inspection:create')" plain type="danger" @click="openChange(row, 'BAD')">转为不良品</el-button>
              <el-button v-if="row.zone === 'GOOD' && has('inspection:create')" plain type="danger" @click="openChange(row, 'SCRAP')">转为报废</el-button>
              <template v-if="row.zone === 'BAD' && has('inspection:create')">
                <el-button plain type="success" @click="openChange(row, 'GOOD')">转为良品</el-button>
                <el-button plain type="danger" @click="openChange(row, 'SCRAP')">转为报废</el-button>
              </template>
              <el-button v-if="row.zone === 'GOOD' && has('coding:delete')" plain type="danger" @click="undoCoding(row)">撤销抄码</el-button>
              <el-button v-if="row.zone === 'SCRAP' && has('inspection:create')" plain type="success" @click="openChange(row, 'GOOD')">转回良品</el-button>
            </template>
          </div>
        </article>
      </div>
      <EmptyState v-else :title="loading ? '正在加载' : `当前${zone === 'GOOD' ? '良品库' : zone === 'BAD' ? '不良品库' : '报废库'}没有记录`" />
      <TablePagination :page="page" :page-size="pageSize" :total="total" @change="pageChanged" />
      </template>
    </section>
    <el-dialog v-model="reportDialog" title="生成报废报告" width="min(1000px, 95vw)" :close-on-click-modal="!reportSaving" :show-close="!reportSaving">
      <template v-if="reportFilters">
        <p>供瓶单位：{{ sourceName(reportFilters.source_id!) }}；抄码日期：{{ reportFilters.date_from }} 至 {{ reportFilters.date_to }}；共 {{ reportRows.length }} 只。</p>
        <el-alert title="将生成全部查询结果（包含其他分页），报告日期为今天。有效报告占用的瓶子不能重复出报告，撤销后可重新生成；有效报告可重复下载。" type="warning" :closable="false" />
        <el-table :data="reportRows" max-height="420" stripe><el-table-column type="index" label="序号" width="65" /><el-table-column prop="body_code" label="瓶身编号" min-width="160" /><el-table-column prop="manufacture_date" label="生产日期" width="115" /><el-table-column prop="manufacturer" label="生产厂家" min-width="160" /><el-table-column label="规格" width="100"><template #default="{ row }">{{ specName(row.spec_id) }}</template></el-table-column><el-table-column prop="coding_date" label="抄码日期" width="115" /></el-table>
      </template>
      <template #footer><el-button :disabled="reportSaving" @click="reportDialog = false">取消</el-button><el-button type="danger" :loading="reportSaving" @click="createReport">确认生成 {{ reportRows.length }} 只报废报告</el-button></template>
    </el-dialog>
    <el-dialog v-model="dialog" :title="selected?.zone === 'SCRAP' && form.zone === 'GOOD' ? '转回良品' : `转为${targetName()}`" width="520px"><div v-if="selected" class="change-summary"><strong class="numeric">{{ selected.body_code }}</strong><StatusTag :status="selected.zone" /></div><el-form label-position="top"><el-form-item v-if="form.zone === 'BAD'" label="是否退还客户"><el-radio-group v-model="form.returned_to_customer"><el-radio :value="false">否</el-radio><el-radio :value="true">是</el-radio></el-radio-group><div class="return-help">仅记录标识，不办理出库或扣减库存。</div></el-form-item><el-form-item label="状态备注"><el-input v-model="form.note" type="textarea" :rows="3" placeholder="选填，记录本次状态调整原因" /></el-form-item><el-alert :title="form.zone === 'SCRAP' ? '确认后该钢瓶将进入报废库，对应客户和规格的报废库存增加 1。' : selected?.zone === 'SCRAP' ? '确认后该钢瓶将转回良品库，对应客户和规格的报废库存减少 1。' : `确认后该钢瓶将进入${targetName()}库。`" type="warning" :closable="false" /></el-form><template #footer><el-button @click="dialog = false">取消</el-button><el-button :type="form.zone === 'SCRAP' ? 'danger' : 'primary'" @click="submit">确认调整</el-button></template></el-dialog>
  </div>
</template>

<style scoped>
.quality-surface{overflow:hidden}
.inventory-filters{padding:16px 18px;border-bottom:1px solid var(--ja-line);background:#fbfbfc}
.filter-mode-row{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:16px;padding-bottom:16px;border-bottom:1px solid #eceef1}
.filter-mode-field,.filter-field{display:grid;gap:7px;min-width:0}
.filter-mode-field :deep(.el-radio-group){width:max-content}
.filter-label{color:#565b64;font-size:12px;font-weight:600;line-height:1.35}
.filter-total{padding-bottom:7px;color:var(--ja-muted);font-size:12px;white-space:nowrap}
.filter-total strong{color:var(--ja-text);font-size:14px;font-variant-numeric:tabular-nums}
.filter-grid{display:grid;grid-template-columns:minmax(260px,320px) minmax(240px,1fr) auto;gap:12px;align-items:end}
.filter-grid.has-source-filter{grid-template-columns:repeat(3,minmax(0,1fr))}
.filter-grid.has-source-filter .filter-actions{justify-content:flex-end;grid-column:-2/-1}
.filter-grid :deep(.el-date-editor),.filter-grid :deep(.el-select),.filter-grid :deep(.el-input){width:100%;min-width:0}
.filter-grid :deep(.el-input__wrapper),.filter-grid :deep(.el-select__wrapper),.filter-grid :deep(.el-date-editor){min-height:38px}
.filter-actions{display:flex;align-items:center;gap:8px}
.filter-actions :deep(.el-button){min-width:76px;min-height:38px;margin-left:0;white-space:nowrap}
.return-summary{margin:14px 18px;padding:10px 12px;color:#606266;background:#f6f7f8;border-radius:var(--ja-control-radius);font-size:12px;line-height:1.6}
.return-help{width:100%;font-size:12px;color:#909399}
.change-summary{display:flex;justify-content:space-between;padding:12px 14px;margin-bottom:14px;background:#f6f7f8;border-radius:var(--ja-radius)}
.mobile-quality-list{display:none}
@media(max-width:1100px){
  .filter-grid,.filter-grid.has-source-filter{grid-template-columns:repeat(2,minmax(0,1fr))}
  .filter-actions{justify-content:flex-end}
}
@media(max-width:760px){
  .desktop-quality-table{display:none}
  .mobile-quality-list{display:grid;padding:0 14px 14px;background:#f6f7f8}
  .quality-record{overflow:hidden;margin-top:12px;background:#fff;border:1px solid var(--ja-line);border-radius:var(--ja-control-radius);box-shadow:0 1px 3px rgba(19,23,31,.04)}
  .quality-record-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:14px;border-bottom:1px solid var(--ja-line)}
  .quality-record-heading>div{display:grid;gap:4px;min-width:0}
  .quality-record-heading span,.quality-record-details dt{color:var(--ja-muted);font-size:11px}
  .quality-record-heading strong{overflow-wrap:anywhere;color:var(--ja-ink);font-size:15px}
  .quality-record-details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 16px;margin:0;padding:14px}
  .quality-record-details>div{min-width:0}
  .quality-record-details dt{margin-bottom:3px}
  .quality-record-details dd{margin:0;overflow-wrap:anywhere;color:var(--ja-text);font-size:13px}
  .quality-record-details .record-note{grid-column:1/-1}
  .mobile-record-actions{display:flex;gap:8px;padding:12px 14px;border-top:1px solid var(--ja-line)}
  .mobile-record-actions :deep(.el-button){flex:1;min-height:38px;margin:0}
  .mobile-record-actions>.muted{padding:5px 0;font-size:12px}
}
@media(max-width:620px){
  .inventory-filters{padding:14px}
  .filter-mode-row{align-items:stretch;flex-direction:column;margin-bottom:14px;padding-bottom:14px}
  .filter-mode-field :deep(.el-radio-group){display:grid;grid-template-columns:1fr 1fr;width:100%}
  .filter-mode-field :deep(.el-radio-button),.filter-mode-field :deep(.el-radio-button__inner){width:100%}
  .filter-mode-field :deep(.el-radio-button__inner){display:flex;align-items:center;justify-content:center;min-height:40px}
  .filter-total{align-self:flex-end;padding:0}
  .filter-grid,.filter-grid.has-source-filter{grid-template-columns:1fr;gap:13px}
  .filter-grid :deep(.el-input__wrapper),.filter-grid :deep(.el-select__wrapper),.filter-grid :deep(.el-date-editor){min-height:44px}
  .filter-actions{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);width:100%;padding-top:2px}
  .filter-actions :deep(.el-button){width:100%;min-height:44px}
  .has-source-filter .filter-actions :deep(.el-button:last-child){grid-column:1/-1}
  .return-summary{margin:12px 14px}
}
</style>
