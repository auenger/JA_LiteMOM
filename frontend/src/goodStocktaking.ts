import type { GoodStocktakingRow, GoodStocktakingSnapshot } from './types'

export const rowKey = (row: GoodStocktakingRow) => `${row.source_id}:${row.spec_id}`
export function parseCount(raw = ''): { kind: 'empty' | 'invalid' | 'valid'; value?: number } {
  const text = raw.trim()
  if (!text) return { kind: 'empty' }
  const value = Number(text)
  return /^\d+$/.test(text) && Number.isSafeInteger(value) && value >= 0
    ? { kind: 'valid', value } : { kind: 'invalid' }
}
export function result(row: GoodStocktakingRow, raw = '') {
  const count = parseCount(raw)
  const difference = count.kind === 'valid' ? count.value! - row.book_quantity : null
  const status = count.kind === 'invalid' ? '输入无效' : difference === null ? '未盘点' : difference > 0 ? '盘盈' : difference < 0 ? '盘亏' : '相符'
  return { ...count, difference, status }
}
export function summarize(rows: GoodStocktakingRow[], drafts: Map<string, string>) {
  let book = 0n, surplus = 0n, shortage = 0n, counted = 0
  for (const row of rows) {
    book += BigInt(row.book_quantity)
    const value = result(row, drafts.get(rowKey(row)))
    if (value.difference !== null) {
      counted++
      if (value.difference > 0) surplus += BigInt(value.difference)
      if (value.difference < 0) shortage -= BigInt(value.difference)
    }
  }
  return { book: String(book), counted, surplus: String(surplus), shortage: String(shortage) }
}
export function validateSnapshot(data: unknown): GoodStocktakingSnapshot {
  const snapshot = data as GoodStocktakingSnapshot
  const date = snapshot?.business_date
  const generated = snapshot?.generated_at
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date ||
      typeof generated !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?\+08:00$/.test(generated) || !Number.isFinite(Date.parse(generated)) || !Array.isArray(snapshot.rows)) throw new Error('账面响应格式无效，请重试或联系管理员')
  const keys = new Set<string>()
  for (const row of snapshot.rows) {
    if (!row || !Number.isSafeInteger(row.source_id) || !Number.isSafeInteger(row.spec_id) ||
        !Number.isSafeInteger(row.book_quantity) || row.book_quantity <= 0 ||
        typeof row.source_name !== 'string' || !row.source_name.trim() || typeof row.spec_name !== 'string' || !row.spec_name.trim() ||
        ![true, false, null].includes(row.source_active) || ![true, false, null].includes(row.spec_active) || keys.has(rowKey(row))) throw new Error('账面行数据无效或重复，请联系管理员')
    keys.add(rowKey(row))
  }
  return snapshot
}
const safeText = (text: string) => /^[\t\r\n]|^[\s\x00-\x1f]*[=+\-@]/.test(text) ? `'${text}` : text
const csvField = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`
export function stocktakingCsv(snapshot: GoodStocktakingSnapshot, rows: GoodStocktakingRow[], drafts: Map<string, string>) {
  if (!rows.length || [...drafts.values()].some(raw => parseCount(raw).kind === 'invalid')) throw new Error('无数据或存在非法输入，不能导出')
  const header = ['库存归属单位ID', '库存归属单位', '规格ID', '钢瓶规格', '账面数量', '实盘数量', '差异', '盘点状态', '账面业务日', '账面加载时间']
  const records = rows.map(row => {
    const value = result(row, drafts.get(rowKey(row)))
    return [row.source_id, safeText(row.source_name), row.spec_id, safeText(row.spec_name), row.book_quantity,
      value.value ?? '', value.difference ?? '', value.status, snapshot.business_date, snapshot.generated_at]
  })
  return '\ufeff' + [header, ...records].map(record => record.map(csvField).join(',')).join('\r\n') + '\r\n'
}
export function csvFilename(snapshot: GoodStocktakingSnapshot) {
  return `良品库盘点_${snapshot.generated_at.slice(0, 10).replace(/-/g, '')}_${snapshot.generated_at.slice(11, 19).replace(/:/g, '')}.csv`
}
