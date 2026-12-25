// A debit on a bank statement reduces the entity's bank asset. Only
// bind a direction when the statement describes the entity's own account.
export function bankStatementSide(text: string): 'CREDIT' | 'DEBIT' | undefined {
  const movement = /^\s*(?:(?:the|our|my)\s+)?(?:bank(?: account)?|business account)\s+(debited|credited|is down|is up)\b/i.exec(text);
  if (!movement) return;
  return ['debited', 'is down'].includes(movement[1].toLowerCase()) ? 'CREDIT' : 'DEBIT';
}

export const paymentAction = '(?:paid|remitted|transferred|settled|deposited|disbursed|spent)';
const paymentAspect = '(?:(?:has|have|had|just|already|in\\s+fact|[a-z]+ly)\\s+){0,3}';
export const inferExpectedCashSide = (text: string): 'CREDIT' | 'DEBIT' | undefined => {
  const statement = bankStatementSide(text);
  if (statement) return statement;
  // Bind direction to the payer's verb phrase or an affirmative monetary
  // receipt before considering the generic vocabulary of the transaction.
  const customerRole = /\b(?:customer|client|debtor|buyer|tenant|shareholder|subscriber)s?\b/gi;
  const payerVerbPhrase = `${paymentAspect}${paymentAction}\\b`;
  const afterCustomerRole = new RegExp(`^\\s+${payerVerbPhrase}|^\\s+([^\\n,;:!?]{1,60}?)\\s+${payerVerbPhrase}`, 'i');
  const customerRoles = [...text.matchAll(customerRole)];
  const customerPayment = customerRoles.some(role => {
    const phrase = afterCustomerRole.exec(text.slice(role.index + role[0].length));
    if (!phrase) return false;
    // A legal name may follow the counterparty's role. Conjunctions,
    // pronouns and other intervening clauses do not identify that payer.
    return !phrase[1] || phrase[1].split(/\s+/).every(word =>
      /^(?:[\p{Lu}\p{Lt}\p{Nd}][\p{L}\p{M}\p{Nd}'’.-]*|&)$/u.test(word) ||
      /^(?:pte\.?|ltd\.?|llp\.?|llc\.?|inc\.?)$/i.test(word));
  });
  const entityPayment = new RegExp(`\\b(?:we|i|(?:the|our)\\s+(?:company|business))\\s+${payerVerbPhrase}`, 'i').test(text);
  // Document or goods receipts are not evidence of a cash inflow.
  const monetaryReceipt = /\b(?:received|collected)\s+(?:sgd(?=\s*\d)|s?\$|\d|(?:(?:a|the|our)\s+)?(?:(?:membership|subscription|service)\s+fees?|payment|cash|funds|money|monies|transfer|deposit|proceeds|refund|settlement|remittance)\b)/i.test(text);
  if (customerPayment || monetaryReceipt) return entityPayment ? undefined : 'DEBIT';
  if (entityPayment) return 'CREDIT';
  const hasOutflow = /\b(?:paid|pay|paying|remitted|remit|spent|spend|disbursed|bought|purchased|purchase|expense|membership|fee|fees|rent|utilities|supplier|vendor|settled\s+(?:the\s+)?(?:supplier|payable|bill|expense))\b/i.test(text);
  const hasInflow = /\b(?:sold|sell|proceeds|revenue|sales\s+income|refund\s+received)\b/i.test(text);
  if (customerRoles.length > 0 && hasOutflow && !/^\s*(?:paid|remitted|spent|disbursed)\b/i.test(text)) return undefined;
  if (hasOutflow && !hasInflow) return 'CREDIT';
  if (hasInflow && !hasOutflow) return 'DEBIT';
  return undefined;
};
