export interface InventoryBalanceFormula {
  opening: number
  inbound: number
  outbound: number
  adjustment: number
  closing: number
}

export function inventoryFormulaText(formula?: InventoryBalanceFormula): string {
  return formula ? `${formula.opening} + ${formula.inbound} − ${formula.outbound} + (${formula.adjustment}) = ${formula.closing}` : ''
}
