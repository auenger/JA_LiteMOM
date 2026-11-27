<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import api, { errorMessage } from '../api'
import { has } from '../auth'
import { areas, type ZoneKey, type StockZoneKey, type ScrapZoneKey } from '../factory/layout'
import { createFactoryScene } from '../factory/scene'
interface Stock { quantities:Record<StockZoneKey,number>; scrap_quantities:Record<ScrapZoneKey,number> }
interface SpecStock extends Stock { spec_id:number|null; spec_name:string; total:number }
interface Source extends Stock { id:number; name:string; specs:SpecStock[] }
interface Snapshot { business_date:string; scrap_quantities:Record<ScrapZoneKey,number>; mapping?:{huize?:number;tianshun?:number}; warnings?:string[]; anchor_date?:string; generated_at:string; basis:string; sources:Source[]; totals:Record<StockZoneKey,number>; specs:SpecStock[] }
let requestSequence=0
const host=ref<HTMLElement>()
const snapshot=ref<Snapshot|null>(null)
const loading=ref(false), error=ref(''), modelError=ref(''), selected=ref<string|null>(null)
const expanded=ref(false), panel=ref<HTMLElement>()
let previousOverflow='', returnFocus:HTMLElement|null=null
function toggleExpanded() {
  if(!expanded.value)returnFocus=document.activeElement as HTMLElement
  expanded.value=!expanded.value
}
watch(expanded,value=>{
  if(value) {previousOverflow=document.body.style.overflow;document.body.style.overflow='hidden'}
  else {document.body.style.overflow=previousOverflow;returnFocus?.focus()}
})
function fullscreenKey(event:KeyboardEvent) {
  if(!expanded.value)return
  if(event.key==='Escape') {event.preventDefault();expanded.value=false}
  if(event.key==='Tab') {
    const nodes=Array.from(panel.value?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],select,input:not([disabled]),summary') || []).filter(node=>node.getClientRects().length)
    const first=nodes[0],last=nodes[nodes.length-1]
    if(event.shiftKey && document.activeElement===first) {event.preventDefault();last?.focus()}
    else if(!event.shiftKey && document.activeElement===last) {event.preventDefault();first?.focus()}
    else if(!panel.value?.contains(document.activeElement)) {event.preventDefault();first?.focus()}
  }
}
const mapping=ref<{huize?:number;tianshun?:number}>({})
const zoneNames:Record<ZoneKey,string>={PENDING:'待检',GOOD:'良品',BAD:'不良品',INBOUND_SCRAP:'入库报废',INSPECTION_SCRAP:'检测后报废',TEMPORARY:'暂存'}
function quantityFor(stock:Stock,zone:ZoneKey) {
  return zone==='INBOUND_SCRAP' || zone==='INSPECTION_SCRAP' ? stock.scrap_quantities[zone] : stock.quantities[zone]
}
function totalFor(zone:ZoneKey) {
  if(!snapshot.value)return 0
  return zone==='INBOUND_SCRAP' || zone==='INSPECTION_SCRAP' ? snapshot.value.scrap_quantities[zone] : snapshot.value.totals[zone]
}
let scene:ReturnType<typeof createFactoryScene>|undefined
let timer:ReturnType<typeof setInterval>|undefined
let disposed=false
const detail=computed(()=>areas.find(a=>a.id===selected.value))
const sourceFor=(owner:'huize'|'tianshun')=>snapshot.value?.sources.find(s=>s.id===mapping.value[owner])
const countFor=(id:string)=>{
  if(error.value)return '数据不可用'
  if(!snapshot.value)return '加载中'
  const area=areas.find(a=>a.id===id)!
  const source=area.owner?sourceFor(area.owner):undefined
  return area.zone && source?`${quantityFor(source,area.zone).toLocaleString('zh-CN')} 只`:'未关联'
}
const updated=computed(()=>snapshot.value?new Date(snapshot.value.generated_at).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—')
function specRowsFor(id:string) {
  const area=areas.find(a=>a.id===id)
  if(!area?.owner || !area.zone || error.value)return []
  const zone=area.zone
  return (sourceFor(area.owner)?.specs || []).filter(spec=>quantityFor(spec,zone)!==0)
    .map(spec=>({id:spec.spec_id,name:spec.spec_name,quantity:quantityFor(spec,zone)}))
}
const selectedSpecs=computed(()=>selected.value?specRowsFor(selected.value):[])
function select(id:string|null,top=false) {selected.value=id;scene?.focus(id,top)}
function syncLabels(){scene?.update(Object.fromEntries(areas.filter(a=>a.zone).map(a=>[a.id,{
  count:countFor(a.id),specs:specRowsFor(a.id).map(spec=>`${spec.name} · ${spec.quantity.toLocaleString('zh-CN')} 只`),
}])))}
watch([mapping,snapshot,error],syncLabels,{deep:true})
async function load() {
  const request=++requestSequence
  loading.value=true
  try {
    const {data}=await api.get<Snapshot>('/factory-twin')
    if(disposed || request!==requestSequence)return
    snapshot.value=data;error.value=''
    if(data.mapping)mapping.value={...data.mapping}
    for(const [key,name] of [['huize','惠泽'],['tianshun','天顺']] as const) {
      if(mapping.value[key] && !data.sources.some(s=>s.id===mapping.value[key]))delete mapping.value[key]
      if(!mapping.value[key]) {const matches=data.sources.filter(s=>s.name.includes(name));if(matches.length===1)mapping.value[key]=matches[0].id}
    }
  } catch(err){if(!disposed && request===requestSequence)error.value=errorMessage(err)}
  finally {if(request===requestSequence)loading.value=false}
}
function refreshWhenVisible() {if(!document.hidden)void load()}
onMounted(()=>{
  document.addEventListener('keydown',fullscreenKey)
  document.addEventListener('visibilitychange',refreshWhenVisible)
  try {scene=createFactoryScene(host.value!,id=>select(id));syncLabels()}
  catch {modelError.value='当前浏览器无法显示三维模型，请使用下方区域列表查看库存。'}
  void load()
  timer=setInterval(()=>{if(!document.hidden)void load()},60000)
})
onBeforeUnmount(()=>{document.removeEventListener('keydown',fullscreenKey);document.removeEventListener('visibilitychange',refreshWhenVisible);if(expanded.value)document.body.style.overflow=previousOverflow;disposed=true;if(timer)clearInterval(timer);scene?.dispose()})
</script>

<template>
  <Teleport to="body" :disabled="!expanded">
  <section ref="panel" class="factory-twin" :class="{'is-expanded':expanded}" :role="expanded ? 'dialog' : undefined" :aria-modal="expanded ? true : undefined" aria-label="锦安特种设备数字孪生">
    <header class="twin-heading">
      <div><span class="twin-kicker">JIN AN · FACTORY DIGITAL TWIN</span><h2>锦安特种设备 <span>数字孪生</span></h2><p>钢瓶检验车间 · 点击区域聚焦，拖动旋转，滚轮缩放</p></div>
      <div class="twin-actions"><el-button class="twin-expand" size="small" :aria-expanded="expanded" @click="toggleExpanded">{{ expanded ? '关闭全屏' : '全屏查看' }}</el-button><router-link v-if="has('factory_twin:configure')" to="/factory-twin-settings">区域关联与数量基准</router-link><span>{{ error ? '更新失败' : `库存更新 ${updated}` }}</span><el-button size="small" :loading="loading" @click="load">刷新库存</el-button><el-button size="small" @click="select(null)">全厂视角</el-button><el-button size="small" @click="select(null,true)">俯视布局</el-button></div>
    </header>
    <div class="twin-body">
      <div class="twin-stage">
        <div ref="host" class="twin-canvas" />
        <div v-if="modelError" class="model-fallback" role="status">{{ modelError }}</div>
        <div class="scene-caption"><strong>{{ detail?.name || '全厂总览' }}</strong><span>{{ detail?.zone ? countFor(detail.id) : '工艺布局示意' }}</span></div>
        <div class="scene-note">设备与钢瓶为示意模型 · 传送带钢瓶循环演示</div>
      </div>
      <aside class="twin-sidebar">
        <div class="inventory-heading"><span>{{ snapshot?.business_date || '' }} 当前实时库存</span><b>{{ error || !snapshot ? '—' : Object.values(snapshot.totals).reduce((a,b)=>a+b,0).toLocaleString('zh-CN') }} <small>只</small></b></div>
        <div class="twin-totals"><div v-for="(name,key) in zoneNames" :key="key"><span>{{ name }}</span><strong>{{ error || !snapshot ? '—' : totalFor(key).toLocaleString('zh-CN') }}</strong></div></div>
        <section v-if="snapshot && !error" class="spec-stock" aria-label="全厂按规格库存">
          <h3>全厂按规格统计</h3>
          <dl v-if="snapshot.specs?.length"><div v-for="spec in snapshot.specs" :key="spec.spec_id ?? 'unspecified'"><dt>{{ spec.spec_name }}</dt><dd>{{ spec.total.toLocaleString('zh-CN') }} <small>只</small></dd></div></dl>
          <p v-else>暂无仓储数量</p>
        </section>
        <section v-if="detail?.owner && detail.zone" class="selected-stock" aria-label="所选区域按规格库存" role="status">
          <h3>{{ detail.name }} · 规格明细</h3>
          <p>{{ sourceFor(detail.owner)?.name || '请先关联原供瓶单位' }} · {{ countFor(detail.id) }}</p>
          <dl v-if="selectedSpecs.length"><div v-for="spec in selectedSpecs" :key="spec.id ?? 'unspecified'"><dt>{{ spec.name }}</dt><dd>{{ spec.quantity.toLocaleString('zh-CN') }} <small>只</small></dd></div></dl>
          <p v-else-if="!error && sourceFor(detail.owner)">该区域暂无仓储数量</p>
        </section>
        <p class="inventory-basis">{{ snapshot?.basis || '正在读取仓储数量…' }}</p>
        <el-alert v-if="snapshot?.warnings?.length && !error" :title="snapshot.warnings.join('；')" type="warning" :closable="false" />
        <el-alert v-if="error" :title="error" type="error" :closable="false" />
        <details class="source-mapping"><summary>区域与原供瓶单位关联</summary><label v-for="(name,key) in {huize:'惠泽区域',tianshun:'天顺区域'}" :key="key">{{ name }}<select v-model="mapping[key]" :aria-label="name+'原供瓶单位'"><option :value="undefined">请选择单位</option><option v-for="source in snapshot?.sources || []" :key="source.id" :value="source.id" :disabled="source.id === mapping[key==='huize'?'tianshun':'huize']">{{ source.name }}</option></select></label><p>此处临时调整关联；在配置页面可永久保存。不修改库存归属。</p></details>
        <p class="inventory-basis">全厂合计含所有单位；地图仅展示已关联区域。</p>
        <div class="area-list" aria-label="厂区区域"><button v-for="area in areas.filter(a=>a.zone || a.id==='warehouse')" :key="area.id" :aria-pressed="selected===area.id" @click="select(area.id)"><i :style="{background:area.color}" /><span>{{ area.name }}</span><strong>{{ area.zone ? countFor(area.id) : '查看' }}</strong><div v-if="area.zone && !error" class="area-specs"><span v-for="spec in specRowsFor(area.id)" :key="spec.id ?? 'unspecified'">{{ spec.name }} · {{ spec.quantity.toLocaleString('zh-CN') }} 只</span></div></button></div>
        <details class="equipment-list"><summary>检验流水线</summary><button v-for="area in areas.filter(a=>a.equipment && a.id!=='warehouse')" :key="area.id" :aria-pressed="selected===area.id" @click="select(area.id)">{{ area.name }}</button></details>
        <div v-if="detail" class="area-detail" role="status"><strong>{{ detail.name }}</strong><p v-if="detail.owner">{{ sourceFor(detail.owner)?.name || '请先关联原供瓶单位' }} · {{ countFor(detail.id) }}</p><p v-else>工艺位置示意，尚未接入设备遥测或物料库位数据。</p></div>
      </aside>
    </div>
  </section>
  </Teleport>
</template>

<style scoped>
.factory-twin{margin-bottom:20px;border:1px solid #cfdbd8;border-radius:12px;overflow:hidden;background:#f5f8f7;color:#253e3c}.twin-heading{display:flex;justify-content:space-between;align-items:center;gap:20px;padding:22px 24px;border-bottom:1px solid #d5dfdc}.twin-kicker{font-size:10px;letter-spacing:2px;color:#65827d}.twin-heading h2{font-size:23px;margin:7px 0;font-weight:650;letter-spacing:1px}.twin-heading h2 span{font-weight:400;color:#65827d;font-size:17px;margin-left:10px}.twin-heading p{font-size:12px;margin:0;color:#6d817d}.twin-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.twin-actions>span{font-size:11px;color:#6d817d;width:100%;text-align:right}.twin-actions .el-button+.el-button{margin-left:0}.twin-body{display:grid;grid-template-columns:minmax(0,1fr) 270px}.twin-stage{position:relative;min-width:0;overflow:hidden}.twin-canvas{height:auto;aspect-ratio:1;min-height:690px;width:100%;touch-action:none}.twin-canvas :deep(canvas){display:block}.scene-caption{position:absolute;top:18px;left:20px;pointer-events:none}.scene-caption strong,.scene-caption span{display:block}.scene-caption strong{font-size:14px}.scene-caption span{font-size:12px;color:#647d76;margin-top:5px}.scene-note{position:absolute;bottom:15px;left:18px;font-size:10px;color:#657a74;pointer-events:none}.twin-sidebar{padding:20px 16px;border-left:1px solid #d5dfdc;max-height:1000px;overflow:auto}.inventory-heading>span{font-size:12px;color:#627c74}.inventory-heading>b{display:block;font-size:32px;font-variant-numeric:tabular-nums;margin:8px 0 15px}.inventory-heading small{font-size:12px;font-weight:400}.twin-totals{display:flex;gap:10px;flex-wrap:wrap}.twin-totals>div{flex:1;min-width:55px}.twin-totals span{display:block;font-size:10px;color:#6d817d}.twin-totals strong{display:block;margin-top:5px;font-size:16px}.inventory-basis,.source-mapping p,.area-detail p{font-size:11px;line-height:1.7;color:#6d817d}.source-mapping{margin:15px 0}.source-mapping summary,.equipment-list summary{font-size:12px;cursor:pointer;padding:8px 0}.source-mapping label{display:block;font-size:11px;margin-top:8px}.source-mapping select{width:100%;padding:7px;margin-top:5px;border:1px solid #c9d7d1;border-radius:4px;background:#fff;color:#253e3c}.area-list{border-top:1px solid #d5dfdc;padding-top:10px}.area-list button{display:flex;align-items:center;width:100%;border:0;background:transparent;padding:10px 5px;gap:7px;text-align:left;color:inherit;font:inherit;font-size:11px;cursor:pointer;border-radius:4px}.area-list button:hover,.area-list button[aria-pressed=true]{background:#deebe5}.area-list i{width:6px;height:6px;border-radius:2px;flex-shrink:0}.area-list strong{margin-left:auto;font-size:11px}.equipment-list button{border:1px solid #d5dfdc;background:#fff;margin:3px;padding:5px;cursor:pointer;color:#425e57;border-radius:3px}.area-detail{margin-top:14px;border-top:1px solid #d5dfdc;padding-top:12px;font-size:12px}.model-fallback{position:absolute;inset:35% 10% auto;padding:20px;background:#fff;border-radius:8px;line-height:1.8}.twin-canvas :deep(.factory-label){font-family:inherit;font-size:10px;color:#294a43;background:#fffffff0;border:1px solid #b7cec5;border-radius:5px;padding:5px 8px;text-align:center;box-shadow:0 3px 10px #284c4010;white-space:nowrap;pointer-events:none}.twin-canvas :deep(.factory-label strong){display:block;font-size:15px;color:#25634f;margin-top:3px}.twin-canvas :deep(.factory-label.is-selected){border:2px solid #36775b;background:#edfff5}
.spec-stock,.selected-stock{margin-top:16px;padding-top:12px;border-top:1px solid #d5dfdc}.spec-stock h3,.selected-stock h3{font-size:12px;font-weight:600;margin:0 0 8px}.spec-stock dl,.selected-stock dl{margin:0}.spec-stock dl>div,.selected-stock dl>div{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:5px 0;font-size:12px}.spec-stock dt,.selected-stock dt{min-width:0;overflow-wrap:anywhere}.spec-stock dd,.selected-stock dd{margin:0;white-space:nowrap;font-weight:600;font-variant-numeric:tabular-nums}.spec-stock small,.selected-stock small{font-size:10px;font-weight:400}.spec-stock p,.selected-stock p{font-size:11px;line-height:1.7;color:#6d817d}.selected-stock{background:#e6f1eb;padding:12px;border:1px solid #c7ddd0;border-radius:5px}.twin-canvas :deep(.factory-spec-label){display:block;text-align:left;font-size:10px;font-weight:400;color:#46685d;line-height:1.6;border-top:1px solid #d5dfdc;padding-top:4px;margin-top:4px;max-width:180px;white-space:normal;overflow-wrap:anywhere}.twin-canvas :deep(.factory-spec-label span){display:block}
@media(min-width:1700px){.twin-sidebar{max-height:1100px}}@media(max-width:1000px){.twin-body{grid-template-columns:1fr}.twin-sidebar{max-height:none;border-left:0;border-top:1px solid #d5dfdc}.area-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.twin-canvas{height:760px;min-height:0;aspect-ratio:auto}.twin-heading{align-items:flex-start;flex-direction:column}.twin-actions>span{text-align:left;width:auto}.twin-totals{max-width:500px}}@media(max-width:600px){.twin-heading{padding:16px}.twin-heading h2{font-size:20px}.twin-heading h2 span{display:block;margin:6px 0 0;font-size:15px}.twin-canvas{height:580px;min-height:0}.area-list{grid-template-columns:1fr}.twin-canvas :deep(.factory-label){font-size:8px;padding:3px}.twin-canvas :deep(.factory-label strong){font-size:11px}}
</style>

<style scoped>
.area-list button{flex-wrap:wrap}.area-specs{width:100%;padding-left:13px;color:#627c74;font-size:10px;line-height:1.7}.area-specs:empty{display:none}.area-specs span{display:block}.twin-actions>a{font-size:12px;color:#25634f}.twin-canvas :deep(.factory-label){min-width:100px;border-top:3px solid var(--owner-color,#b7cec5)}.twin-canvas :deep(.factory-label strong){color:var(--owner-color,#25634f)}
@media(max-width:600px){.twin-canvas :deep(.factory-label){min-width:70px;max-width:110px}.twin-canvas :deep(.factory-spec-label){font-size:9px;line-height:1.4}}
</style>

<style scoped>
.factory-twin.is-expanded{position:fixed;inset:12px;z-index:2100;margin:0;display:flex;flex-direction:column;box-shadow:0 0 0 20px #10242199,0 16px 80px #10242155}.is-expanded .twin-heading{flex-shrink:0;padding:14px 22px}.is-expanded .twin-body{flex:1;min-height:0}.is-expanded .twin-stage{height:100%}.is-expanded .twin-canvas{height:100%;min-height:0;aspect-ratio:auto}.is-expanded .twin-sidebar{max-height:none;min-height:0}.is-expanded .twin-expand{background:#25634f;color:white;border-color:#25634f}
@media(max-width:1000px){.factory-twin.is-expanded{inset:6px}.is-expanded .twin-sidebar{display:none}.is-expanded .twin-heading{padding:12px;gap:10px}.is-expanded .twin-heading p,.is-expanded .twin-kicker{display:none}.is-expanded .twin-heading h2{font-size:16px;margin:0}.is-expanded .twin-heading h2 span{display:inline;font-size:13px;margin-left:8px}.is-expanded .twin-actions>span{display:none}.is-expanded .scene-note{font-size:9px}}
</style>
