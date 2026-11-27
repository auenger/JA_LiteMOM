<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import api, { errorMessage } from '../api'
import { has } from '../auth'
import PageHeader from '../components/PageHeader.vue'
import type { ZoneKey } from '../factory/layout'
interface Master { id:number; name:string }
interface Entry { source_id:number|null; spec_id:number|null; zone:ZoneKey|'SCRAP'; quantity:number; included_adjustment_ids?:number[] }
interface Adjustment { id:number; source_id:number; spec_id:number; zone:string; business_date:string; quantity:number }
const zoneNames:Record<ZoneKey,string> = { PENDING:'待检区', GOOD:'良品区', BAD:'不良品区', INBOUND_SCRAP:'入库报废区', INSPECTION_SCRAP:'检测后报废区', TEMPORARY:'暂存区' }
const hasLegacyScrap=computed(()=>entries.value.some(row=>row.zone==='SCRAP'))
const zoneOptions=computed(()=>({...zoneNames,...(hasLegacyScrap.value?{SCRAP:'报废合计（旧配置，请拆分）'}:{})}))
const sources=ref<Master[]>([]), specs=ref<Master[]>([]), entries=ref<Entry[]>([])
const adjustments=ref<Adjustment[]>([])
const adjustmentOptions=(row:Entry)=>adjustments.value.filter(item=>item.source_id===row.source_id && item.spec_id===row.spec_id && item.zone===(row.zone==='SCRAP'?'INBOUND_SCRAP':row.zone))
const anchorDate=ref(''), version=ref(0), loading=ref(false), saving=ref(false), ready=ref(false), error=ref('')
const mapping=ref<{huize?:number;tianshun?:number}>({})
async function load() {
  loading.value=true; error.value=''
  try {
    const {data}=await api.get('/factory-twin/settings')
    sources.value=data.sources; specs.value=data.specs; entries.value=data.entries.map((row:Entry)=>({...row,included_adjustment_ids:row.included_adjustment_ids || []}));adjustments.value=data.adjustments || []
    anchorDate.value=data.anchor_date || ''; version.value=data.version; mapping.value=data.mapping || {}; ready.value=true
    for(const [key,name] of [['huize','惠泽'],['tianshun','天顺']] as const) {
      const matches=sources.value.filter(source=>source.name.includes(name))
      if(!mapping.value[key] && matches.length===1)mapping.value[key]=matches[0]!.id
    }
  } catch(err) {error.value=errorMessage(err); ready.value=false}
  finally {loading.value=false}
}
function add() { entries.value.push({source_id:null,spec_id:null,zone:'PENDING',quantity:0,included_adjustment_ids:[]}) }
async function save() {
  if(!anchorDate.value) anchorDate.value=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})
  if(entries.value.some(row=>!row.source_id || !row.spec_id || !Number.isInteger(row.quantity) || row.quantity<0)) {
    ElMessage.warning('请完整选择客户、规格并填写非负整数数量');return
  }
  const keys=entries.value.map(row=>`${row.source_id}/${row.spec_id}/${row.zone}`)
  if(new Set(keys).size!==keys.length) {ElMessage.warning('同一客户、规格和区域只能配置一次');return}
  if(entries.value.some(row=>row.zone==='SCRAP' && entries.value.some(other=>other.source_id===row.source_id && other.spec_id===row.spec_id && (other.zone==='INBOUND_SCRAP' || other.zone==='INSPECTION_SCRAP')))) {ElMessage.warning('请先移除旧报废合计，再分别配置两类报废区');return}
  if(mapping.value.huize && mapping.value.huize===mapping.value.tianshun) {ElMessage.warning('天顺、惠泽不能关联同一个单位');return}
  saving.value=true;error.value=''
  try {
    const {data}=await api.put('/factory-twin/settings',{anchor_date:anchorDate.value,entries:entries.value,mapping:mapping.value,version:version.value})
    version.value=data.version
    ElMessage.success('配置已保存，填写数量已作为当前库存生效')
  } catch(err) {error.value=errorMessage(err)}
  finally {saving.value=false}
}
onMounted(load)
</script>

<template>
  <div class="twin-settings">
    <PageHeader title="数字孪生配置" description="填写当前正确数量，保存后立即生效，之后按新增业务变化增减。">
      <el-button :loading="loading" :disabled="saving" @click="load">重新加载</el-button>
      <el-button v-if="has('factory_twin:configure')" type="primary" :loading="saving" :disabled="!ready || loading" @click="save">保存配置</el-button>
    </PageHeader>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <section v-loading="loading" class="surface settings-content">
      <el-form label-position="top" :disabled="!ready || saving">
        <div class="settings-fields">
          <el-form-item label="天顺区域对应原供瓶单位"><el-select v-model="mapping.tianshun" clearable placeholder="自动匹配或手动选择"><el-option v-for="source in sources" :key="source.id" :value="source.id" :label="source.name" :disabled="source.id===mapping.huize" /></el-select></el-form-item>
          <el-form-item label="惠泽区域对应原供瓶单位"><el-select v-model="mapping.huize" clearable placeholder="自动匹配或手动选择"><el-option v-for="source in sources" :key="source.id" :value="source.id" :label="source.name" :disabled="source.id===mapping.tianshun" /></el-select></el-form-item>
        </div>
        <el-alert title="待检仅统计待检入库减已抄码；暂存单独统计；入库即报废的瓶子计入入库报废区，抄码或出报告后转报废的计入检测后报废区。" type="info" :closable="false" />
        <el-alert v-if="hasLegacyScrap" title="此处包含旧报废合计基准，已登记的检测后报废保留，其余差额计入入库报废，请核对并拆分。" type="warning" :closable="false" />
        <p class="muted">填写现在确认正确的实际数量。保存后立即按填写数量展示，保存前已发生的入库、出库、抄码和补录不再叠加。后续新增业务按实际净变化增减，撤销恢复对应数量。</p>
        <p class="muted">保存会重新确认所有已配置行的当前数量，包含已发生的历史修账和补录。保留“已含期初补录”用于识别历史补账记录；配置不修改补录或业务库存。</p>
        <div class="entry-toolbar"><h3>当前确认区域数量</h3><el-button @click="add">添加区域数量</el-button></div>
        <el-table :data="entries" empty-text="尚未配置当前数量；未配置区域按业务记录累计。" stripe>
          <el-table-column label="客户（原供瓶单位）" min-width="220"><template #default="{row}"><el-select v-model="row.source_id" filterable placeholder="选择客户"><el-option v-for="source in sources" :key="source.id" :value="source.id" :label="source.name" /></el-select></template></el-table-column>
          <el-table-column label="钢瓶规格" min-width="160"><template #default="{row}"><el-select v-model="row.spec_id" placeholder="选择规格"><el-option v-for="spec in specs" :key="spec.id" :value="spec.id" :label="spec.name || '未填写规格'" /></el-select></template></el-table-column>
          <el-table-column label="仓储区域" min-width="150"><template #default="{row}"><el-select v-model="row.zone"><el-option v-for="(name,key) in zoneOptions" :key="key" :value="key" :label="name" /></el-select></template></el-table-column>
          <el-table-column label="当前数量（只）" width="180"><template #default="{row}"><el-input-number v-model="row.quantity" :min="0" :max="100000000" :precision="0" controls-position="right" /></template></el-table-column>
          <el-table-column label="已含期初补录" min-width="260"><template #default="{row}"><el-select v-model="row.included_adjustment_ids" multiple collapse-tags collapse-tags-tooltip clearable placeholder="仅选择实物已含在期初的历史补录"><el-option v-for="item in adjustmentOptions(row)" :key="item.id" :value="item.id" :label="`${item.business_date} · ${item.quantity} 只 · #${item.id}`" /></el-select></template></el-table-column>
          <el-table-column label="操作" width="80"><template #default="{$index}"><el-button link type="danger" @click="entries.splice($index,1)">移除</el-button></template></el-table-column>
        </el-table>
        <p class="muted">已配置区域＝保存时确认的当前数量＋保存后的业务净变化。再次保存会按本次填写数量重新校准，刷新和跨日不会重复叠加。未配置区域按业务记录累计。配置仅校准数字孪生，不改业务库存和出入库单据。</p>
        <p class="muted">旧数据在变更日志启用前的多次质量变更可能无法完整追溯，历史日期结果需结合原始单据核对。</p>
      </el-form>
    </section>
  </div>
</template>

<style scoped>
.settings-content{padding:24px;margin-top:16px}.settings-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}.settings-fields :deep(.el-select){width:100%}.entry-toolbar{display:flex;justify-content:space-between;align-items:center;margin:24px 0 12px}.entry-toolbar h3{font-size:16px;margin:0}.muted{font-size:13px;line-height:1.8}.twin-settings :deep(.el-alert){margin-bottom:12px}@media(max-width:850px){.settings-fields{grid-template-columns:1fr;gap:0}.settings-content{padding:16px}}
</style>
