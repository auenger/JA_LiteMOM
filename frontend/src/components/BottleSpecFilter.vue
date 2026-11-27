<script setup lang="ts">
defineProps<{ modelValue:number[]; specs:Array<{id:number;name:string}>; disabled?:boolean }>()
const emit=defineEmits<{ 'update:modelValue':[value:number[]] }>()
</script>
<template>
  <el-select :model-value="modelValue" multiple filterable clearable collapse-tags collapse-tags-tooltip :disabled="disabled" placeholder="全部瓶子规格" aria-label="筛选瓶子规格" @update:model-value="emit('update:modelValue',$event)">
    <template #header><el-button link type="primary" :disabled="disabled" @click="emit('update:modelValue',specs.map(spec=>spec.id))">全选规格</el-button><el-button link :disabled="disabled" @click="emit('update:modelValue',[])">清空筛选（全部）</el-button></template>
    <el-option v-for="spec in specs" :key="spec.id" :label="spec.name" :value="spec.id" />
  </el-select>
</template>
