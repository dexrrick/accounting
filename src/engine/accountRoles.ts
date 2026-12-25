// Use the same receivable vocabulary for proposed events and later turns.
export function isReceivableAccount(name: string): boolean {
  const lower = name.toLowerCase();
  return ['due from', 'receivable', 'debtor', 'unpaid'].some(term => lower.includes(term));
}

// General expense records are persisted with the settlement account name.
// Resolve legacy records as well as new entries through the same chart.
export function expenseCreditAccount(name: string) {
  if (name === 'Trade Payables') return { name, code: '2000', category: 'LIABILITY' } as const;
  if (name === 'Credit Card Payable') return { name, code: '2050', category: 'LIABILITY' } as const;
  return { name, code: name === 'Petty Cash' || name === 'Cash' ? '1000' : '1010', category: 'ASSET' } as const;
}
