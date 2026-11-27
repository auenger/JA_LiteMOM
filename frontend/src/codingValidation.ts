export function codingYearMismatch(bodyCode: string, manufactureDate?: string | null): boolean {
  const code = bodyCode.trim()
  const dateDigits = (manufactureDate || '').replace(/\D/g, '')
  return code.length === 12 && dateDigits.length >= 6 && code.slice(3, 5) !== dateDigits.slice(2, 4)
}
