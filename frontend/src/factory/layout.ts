export type StockZoneKey = 'PENDING' | 'GOOD' | 'BAD' | 'SCRAP' | 'TEMPORARY'
export type ScrapZoneKey = 'INBOUND_SCRAP' | 'INSPECTION_SCRAP'
export type ZoneKey = Exclude<StockZoneKey, 'SCRAP'> | ScrapZoneKey
export interface FactoryArea { id: string; name: string; x: number; z: number; w: number; d: number; color: string; owner?: 'huize' | 'tianshun'; zone?: ZoneKey; equipment?: string }
// Schematic square floor: compact processing west, larger customer storage east.
const tianshun = '#4e9c87', huize = '#568fc1'
export const areas: FactoryArea[] = [
  { id:'hz-pending',name:'惠泽待检区',x:27,z:-30,w:16,d:10,color:huize,owner:'huize',zone:'PENDING' },
  { id:'ts-pending',name:'天顺待检区',x:8,z:-30,w:16,d:10,color:tianshun,owner:'tianshun',zone:'PENDING' },
  { id:'ts-scrap',name:'天顺检测后报废区',x:8,z:6,w:16,d:10,color:tianshun,owner:'tianshun',zone:'INSPECTION_SCRAP' },
  { id:'ts-temp',name:'天顺暂存区',x:8,z:30,w:16,d:10,color:tianshun,owner:'tianshun',zone:'TEMPORARY' },
  { id:'ts-bad',name:'天顺不良品区',x:8,z:-6,w:16,d:10,color:tianshun,owner:'tianshun',zone:'BAD' },
  { id:'ts-good',name:'天顺良品区',x:8,z:-18,w:16,d:10,color:tianshun,owner:'tianshun',zone:'GOOD' },
  { id:'hz-good',name:'惠泽良品区',x:27,z:-18,w:16,d:10,color:huize,owner:'huize',zone:'GOOD' },
  { id:'hz-bad',name:'惠泽不良品区',x:27,z:-6,w:16,d:10,color:huize,owner:'huize',zone:'BAD' },
  { id:'hz-scrap',name:'惠泽检测后报废区',x:27,z:6,w:16,d:10,color:huize,owner:'huize',zone:'INSPECTION_SCRAP' },
  { id:'hz-temp',name:'惠泽暂存区',x:27,z:30,w:16,d:10,color:huize,owner:'huize',zone:'TEMPORARY' },
  { id:'ts-inbound-scrap',name:'天顺入库报废区',x:8,z:18,w:16,d:10,color:tianshun,owner:'tianshun',zone:'INBOUND_SCRAP' },
  { id:'hz-inbound-scrap',name:'惠泽入库报废区',x:27,z:18,w:16,d:10,color:huize,owner:'huize',zone:'INBOUND_SCRAP' },
  { id:'warehouse',name:'仓库',x:-26,z:30,w:16,d:10,color:'#8a98a7',equipment:'rack' },
  { id:'furnace',name:'炉体 · 300℃',x:-30,z:-16,w:4,d:10,color:'#c58a59',equipment:'utility' },
  { id:'load',name:'上瓶 / 扒残',x:-26,z:-30,w:12,d:3,color:'#7a98ac',equipment:'conveyor' },
  { id:'rust',name:'除锈',x:-30,z:4,w:3,d:4,color:'#7a98ac',equipment:'cnc' },
  { id:'water',name:'水压试验',x:-30,z:14,w:3,d:4,color:'#7a98ac',equipment:'inspection' },
  { id:'oil',name:'喷油',x:-20,z:-20,w:3,d:3,color:'#7a98ac',equipment:'workstation' },
  { id:'coat',name:'涂粉',x:-20,z:-9,w:3,d:4,color:'#7a98ac',equipment:'cnc' },
  { id:'dry',name:'烘炉',x:-20,z:3,w:3,d:5,color:'#c58a59',equipment:'utility' },
  { id:'code',name:'抄码',x:-20,z:14,w:3,d:3,color:'#7a98ac',equipment:'workstation' },
  { id:'valve',name:'装阀',x:-8,z:-25,w:3,d:3,color:'#7a98ac',equipment:'press' },
  { id:'stamp',name:'印字',x:-8,z:-14,w:3,d:3,color:'#7a98ac',equipment:'laser' },
  { id:'tight',name:'气密',x:-8,z:-3,w:3,d:3,color:'#7a98ac',equipment:'inspection' },
  { id:'sleeve',name:'护套',x:-8,z:9,w:3,d:3,color:'#7a98ac',equipment:'packaging' },
  { id:'finish',name:'结束',x:-8,z:21,w:3,d:3,color:'#7a98ac',equipment:'conveyor' },
]
