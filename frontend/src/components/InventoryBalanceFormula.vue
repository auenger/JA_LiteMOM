<script setup lang="ts">
import { inventoryFormulaText, type InventoryBalanceFormula } from '../inventoryFormula'
defineProps<{ formula?: InventoryBalanceFormula }>()
</script>

<template>
  <section v-if="formula" class="surface balance-formula" aria-label="结余计算公式">
    <h2>所选历史区间：单据结余计算公式</h2>
    <p>期末结余 = 期初结余 + 区间入库 − 区间出库 + 盘点调整</p>
    <strong class="numeric">{{ inventoryFormulaText(formula) }}</strong>
    <div class="formula-values"><span>期初 {{ formula.opening }}</span><span>入库 {{ formula.inbound }}</span><span>出库 {{ formula.outbound }}</span><span>盘点调整 {{ formula.adjustment }}</span><span>期末 {{ formula.closing }}</span></div>
    <small>按已生效单据的公司归属统计；抄码及质量状态变化不重复扣减。盘点调整包含日/月盘点和月末汇总校准。负差额保留，不自动归零。下方分项为历史单据分类；实时不良品、报废数量见上方在库汇总，不能再次叠加到单据结余中。</small>
    <el-alert v-if="formula.closing < 0" title="当前存在负结余，请核对历史单据及盘点记录；系统不自动补库存。" type="warning" :closable="false" />
  </section>
</template>

<style scoped>
.balance-formula{padding:16px 18px;margin-bottom:16px;overflow-wrap:anywhere}
.balance-formula h2{margin:0;font-size:15px}.balance-formula p{margin:8px 0;color:var(--ja-muted);font-size:13px}
.balance-formula strong{display:block;font-size:20px}.formula-values{display:flex;flex-wrap:wrap;gap:8px 20px;margin:10px 0;font-size:13px}
.balance-formula small{display:block;color:var(--ja-muted);line-height:1.7}.balance-formula :deep(.el-alert){margin-top:12px}
</style>
