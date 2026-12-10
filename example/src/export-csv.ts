import type { Row } from './data'

const COLUMNS: Array<{ key: keyof Row; label: string; format?: (value: Row[keyof Row]) => string }> = [
  { key: 'id', label: 'Order ID' },
  { key: 'customer', label: 'Customer' },
  { key: 'total', label: 'Total (USD)', format: (value) => Number(value).toFixed(2) },
  { key: 'status', label: 'Status', format: (value) => STATUS_LABELS[String(value)] ?? String(value) },
]

const STATUS_LABELS: Record<string, string> = {
  paid: 'Paid in full',
  pending: 'Awaiting payment',
  refunded: 'Refunded to the original payment method',
}

/** Quotes a CSV field when it contains a delimiter, a quote or a line break (RFC 4180). */
export function escapeCsvField(value: string): string {
  if (!/[",\r\n]/.test(value)) return value
  return `"${value.replaceAll('"', '""')}"`
}

export function exportRowsAsCsv(rows: Row[], delimiter = ','): string {
  const header = COLUMNS.map((column) => escapeCsvField(column.label)).join(delimiter)
  const body = rows.map((row) =>
    COLUMNS.map((column) => {
      const value = row[column.key]
      return escapeCsvField(column.format ? column.format(value) : String(value))
    }).join(delimiter),
  )
  return [header, ...body].join('\r\n')
}
