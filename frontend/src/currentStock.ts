export type StockZone = 'PENDING' | 'GOOD' | 'BAD' | 'SCRAP' | 'TEMPORARY'

export interface StockReconciliation {
  inbound_registration_difference: number
  outbound_unlinked_difference: number
  ownership_difference: number
  unclassified_registered: number
  ledger_calibration: number
}

export interface CurrentStockRow {
  spec_id: number
  spec_name: string
  quantities: Record<StockZone, number>
  named_total: number
  ledger_total: number
  unreconciled: number
  reconciliation: StockReconciliation
}

export interface CurrentStockSnapshot {
  business_date: string
  generated_at: string
  source_id: number | null
  quantities: Record<StockZone, number>
  named_total: number
  ledger_total: number
  unreconciled: number
  reconciliation: StockReconciliation
  rows: CurrentStockRow[]
}
