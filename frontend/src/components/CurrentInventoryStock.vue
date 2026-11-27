<script setup lang="ts">
import { computed } from 'vue'
import type { CurrentStockSnapshot, StockZone } from '../currentStock'
const props = defineProps<{ snapshot: CurrentStockSnapshot; source: string }>()
const zones: Array<{ key: StockZone; label: string }> = [
  { key: 'PENDING', label: '待检（有编号）' }, { key: 'GOOD', label: '良品' },
  { key: 'BAD', label: '不良品' }, { key: 'SCRAP', label: '报废' }, { key: 'TEMPORARY', label: '暂存（有编号）' },
]
const timeText = computed(() => new Date(props.snapshot.generated_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }))
const detailFormula = computed(() => {
  const detail = props.snapshot.reconciliation
  return `${detail.inbound_registration_difference} − (${detail.outbound_unlinked_difference}) + (${detail.ownership_difference}) + (${detail.unclassified_registered}) + (${detail.ledger_calibration}) = ${props.snapshot.unreconciled}`
})
</script>

<template>
  <section class="surface current-stock" aria-label="当前在库状态汇总">
    <div class="surface-header current-stock-heading"><div><h2>当前在库状态（有编号）</h2><small>{{ source }} · 实时快照 {{ timeText }}，不随上方历史日期区间变化</small></div><el-tag type="info">已出库不计入</el-tag></div>
    <div class="stock-cards">
      <div v-for="item in zones" :key="item.key" :class="['stock-card', `stock-${item.key.toLowerCase()}`]"><span>{{ item.label }}</span><strong class="numeric">{{ snapshot.quantities[item.key] }}</strong></div>
      <div class="stock-card stock-total"><span>有编号在库合计</span><strong class="numeric">{{ snapshot.named_total }}</strong></div>
    </div>
    <div class="stock-explanation">
      <p>有编号在库合计 = 待检 + 良品 + 不良品 + 报废 + 暂存</p>
      <strong class="numeric stock-sum">{{ snapshot.quantities.PENDING }} + {{ snapshot.quantities.GOOD }} + {{ snapshot.quantities.BAD }} + {{ snapshot.quantities.SCRAP }} + {{ snapshot.quantities.TEMPORARY }} = {{ snapshot.named_total }}</strong>
      <p>仅统计原供瓶单位归属、当前未出库的逐瓶记录。质量转换只换分类，不增加合计；报废转换日志不再重复叠加。未编号入库、补录和暂存单据数量尚未归类，不能用差额直接推算待检。</p>
      <div class="stock-comparison"><span>截至 {{ snapshot.business_date }} 单据结余 <b>{{ snapshot.ledger_total }}</b></span><span>有编号在库 <b>{{ snapshot.named_total }}</b></span><span>待核对差额 <b>{{ snapshot.unreconciled }}</b></span></div>
      <p class="numeric">单据结余 − 有编号在库 = {{ snapshot.ledger_total }} − {{ snapshot.named_total }} = {{ snapshot.unreconciled }}</p>
      <el-alert v-if="snapshot.unreconciled !== 0" title="差额尚未完成逐瓶对账，不代表确认的待检数量，也不会自动补库存或修改历史归属。" type="warning" :closable="false" />
      <el-table v-if="snapshot.rows.length" class="stock-spec-table" :data="snapshot.rows" stripe>
        <el-table-column prop="spec_name" label="规格" min-width="130" />
        <el-table-column v-for="item in zones" :key="item.key" :prop="`quantities.${item.key}`" :label="item.label" min-width="130" align="right" />
        <el-table-column prop="named_total" label="有编号在库" min-width="130" align="right" />
        <el-table-column prop="ledger_total" label="当日单据结余" min-width="140" align="right" />
        <el-table-column prop="unreconciled" label="待核对差额" min-width="130" align="right" />
      </el-table>
      <details class="stock-reconciliation"><summary>查看差额来源与对账公式</summary>
        <p>入库与登记差额 − 出库与编号关联差额 + 出库归属关联差额 + 其他登记状态差额 + 盘点/账面校准 = 待核对差额</p>
        <strong class="numeric">{{ detailFormula }}</strong>
        <dl><div><dt>入库与逐瓶登记差额</dt><dd>{{ snapshot.reconciliation.inbound_registration_difference }}</dd></div><div><dt>出库与编号关联差额</dt><dd>{{ snapshot.reconciliation.outbound_unlinked_difference }}</dd></div><div><dt>出库归属关联差额</dt><dd>{{ snapshot.reconciliation.ownership_difference }}</dd></div><div><dt>其他登记状态差额</dt><dd>{{ snapshot.reconciliation.unclassified_registered }}</dd></div><div><dt>盘点/账面校准</dt><dd>{{ snapshot.reconciliation.ledger_calibration }}</dd></div></dl>
        <p>归属关联差额来自“原供瓶单位归属的已出库逐瓶数”与“该单位出库单关联逐瓶数”的差异；这些是核对线索，不是自动补数依据。</p>
      </details>
    </div>
  </section>
</template>

<style scoped>
.current-stock{margin-bottom:16px}.current-stock-heading{align-items:flex-start;flex-wrap:wrap}.current-stock-heading small{display:block;color:var(--ja-muted);line-height:1.6;margin-top:6px}
.stock-cards{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));padding:16px 18px;gap:12px}
.stock-card{padding:12px;background:var(--ja-bg);border-radius:var(--ja-radius);min-width:0}.stock-card span{font-size:12px;color:var(--ja-muted)}.stock-card strong{display:block;margin-top:8px;font-size:24px}
.stock-good strong{color:var(--ja-success)}.stock-bad strong,.stock-scrap strong{color:var(--ja-danger)}.stock-total{background:var(--ja-red-soft)}
.stock-explanation{padding:0 18px 18px;overflow-wrap:anywhere}.stock-explanation p{color:var(--ja-muted);font-size:12px;line-height:1.8}.stock-sum{display:block;font-size:16px}.stock-comparison{display:flex;flex-wrap:wrap;gap:12px 24px;margin-top:14px;font-size:13px}
.stock-spec-table{margin-top:14px;max-width:100%}.stock-reconciliation{margin-top:16px;padding-top:14px;border-top:1px solid var(--ja-line)}.stock-reconciliation summary{cursor:pointer;font-size:13px}.stock-reconciliation dl{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;font-size:12px}.stock-reconciliation dt{color:var(--ja-muted)}.stock-reconciliation dd{margin:5px 0 0}
@media(max-width:1000px){.stock-cards{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:620px){.stock-cards{grid-template-columns:repeat(2,minmax(0,1fr));padding:14px;gap:8px}.stock-explanation{padding:0 14px 14px}.stock-reconciliation dl{grid-template-columns:1fr 1fr}}
</style>
