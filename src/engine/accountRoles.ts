// Use the same receivable vocabulary for proposed events and later turns.
export function isReceivableAccount(name: string): boolean {
  const lower = name.toLowerCase();
  return ['due from', 'receivable', 'debtor', 'unpaid'].some(term => lower.includes(term));
}
