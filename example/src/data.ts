export interface Row {
  id: number
  customer: string
  total: number
  status: 'paid' | 'pending' | 'refunded'
}

export const rows: Row[] = [
  { id: 1001, customer: 'Ada Lovelace', total: 129.5, status: 'paid' },
  { id: 1002, customer: 'Grace Hopper', total: 42, status: 'pending' },
  { id: 1003, customer: 'Alan Turing', total: 310.25, status: 'paid' },
  { id: 1004, customer: 'Katherine Johnson', total: 18.99, status: 'refunded' },
]
