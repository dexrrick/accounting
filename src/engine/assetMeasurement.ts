import { defaultTransactionUnderstandingService as facts, hasForeignCurrencyMention,
  hasUnresolvedMonetaryAmount } from '../services/transactionUnderstandingService';

// Pure measurement only. Every input must have a local label and all prices
// must be consumed. Never use the order of amounts to assign economic roles.
export function measureAsset(query: string, framework: 'SFRS_I' | 'IFRS' = 'SFRS_I'): string | undefined {
  if (/[−-]\s*(?:S?\$|SGD)|(?:S?\$|SGD)\s*[-−]|\(\s*(?:SGD|S?\$)/i.test(query) ||
      hasForeignCurrencyMention(query) || hasUnresolvedMonetaryAmount(query) ||
      /\b(?:journal|debit|credit|tax|gst|revalued|revaluation|reversal|exchange|except|not|either|between|approximate|per unit|each|annually|instalments?)\b/i.test(query)) return;
  const prices = facts.extractExplicitMonetaryMentionsSync(query);
  if (!prices.length || prices.length > 3 || prices.some(p => p.currency !== 'SGD' ||
      p.start < 0 || !Number.isSafeInteger(p.valueCents) || p.valueCents <= 0)) return;
  // A second unlabeled number might be a quantity, a prior value or
  // another price. Exclude the standard and a single discount rate only.
  const residual = prices.reduceRight((text, p) => text.slice(0,p.start)+' '+text.slice(p.end),query)
    .replace(/\b(?:IAS\s*|SFRS\(I\)\s*1-)(?:2|16|36)\b/gi,'')
    .replace(/\b\d{1,2}(?:\.\d{1,2})?% trade discount\b/i,'');
  if (/\d/.test(residual)) return;
  const inputs = new Map<string,number>();
  for (const [i,p] of prices.entries()) {
    const before = query.slice(i ? prices[i-1].end : 0,p.start).trim();
    const after = query.slice(p.end,prices[i+1]?.start).trim();
    const labels = [
      [/\b(?:inventory|stock) cost$/i.test(before),'cost'],
      [/\b(?:NRV|net realisable value|net realizable value)$/i.test(before),'nrv'],
      [/\bexpected sale proceeds$/i.test(before),'sale'],
      [/^(?:necessary )?selling costs?\b/i.test(after) && /\bless$/i.test(before),'selling'],
      [/\b(?:carrying(?: amount| value)?|net book value(?: at disposal)?|on (?:the )?books at)$/i.test(before),'book'],
      [/\bvalue in use$/i.test(before),'use'],
      [/\bfair value less (?:costs of disposal|disposal costs)$/i.test(before) ||
        (/\bcould fetch$/i.test(before) && /^net\b/i.test(after)),'fair'],
      [/\bnet (?:sale |disposal )?proceeds$/i.test(before) ||
        (/\bsold for$/i.test(before) && /^(?:net|after costs)\b/i.test(after)),'net'],
      [/\b(?:list price|invoice shows)$/i.test(before),'list'],
      [/\bless$/i.test(before) && /^trade discount\b/i.test(after),'discount']
    ] as const;
    const matches = labels.filter(([ok])=>ok);
    if (matches.length !== 1 || inputs.has(matches[0][1])) return;
    inputs.set(matches[0][1],p.valueCents);
  }
  const money = (cents:number) => 'SGD ' + (cents/100).toLocaleString('en-SG',{minimumFractionDigits:2,maximumFractionDigits:2});
  const {cost,nrv,sale,selling,book,use,fair,net,list,discount} = Object.fromEntries(inputs);
  const explicit = [...query.matchAll(/\b(IAS\s*|SFRS\(I\)\s*1-)(\d+)\b/gi)];
  const id = cost ? 2 : use ? 36 : 16;
  if (explicit.some(m => Number(m[2]) !== id)) return;
  const ifrs = /\b(?:IAS|IFRS)\b/i.test(query) || (framework === 'IFRS' && !/\bSFRS\(I\)/i.test(query));
  const standard = (id:number) => ifrs ? 'IAS '+id : 'SFRS(I) 1-'+id;
  if (list && /\b(?:equipment|machine|machinery|PPE|IAS 16)\b/i.test(query) &&
      /\b(?:no other costs|nothing else payable)\b/i.test(query)) {
    const rate = /\b(?:less|before) (?:a )?(\d{1,2}(?:\.\d{1,2})?)% trade discount\b/i.exec(query);
    if (rate && inputs.size === 1 && query.split('%').length === 2) {
      const bp = BigInt(Math.round(Number(rate[1])*100));
      const value = Number((BigInt(list)*(10000n-bp)+5000n)/10000n);
      return standard(16)+' initial cost is '+money(value)+' after deducting the '+rate[1]+'% trade discount from '+money(list)+'.';
    }
    if (discount && discount < list && inputs.size === 2 && !query.includes('%'))
      return standard(16)+' initial cost is '+money(list-discount)+' after deducting '+money(discount)+' from '+money(list)+'.';
  }
  if (query.includes('%')) return;
  if (cost && ((nrv && inputs.size===2) || (sale && selling && inputs.size===3 && sale>=selling))) {
    const value = nrv ?? (sale-selling);
    return standard(2)+' measures inventory at the lower of cost ('+money(cost)+') and net realisable value ('+money(value)+'). Carry inventory at '+money(Math.min(cost,value))+'. The write-down is '+money(Math.max(0,cost-value))+'.';
  }
  if (book && use && fair && inputs.size===3) {
    const value=Math.max(use,fair);
    return standard(36)+' recoverable amount is '+money(value)+', the higher of value in use ('+money(use)+') and fair value less costs of disposal ('+money(fair)+'). Against a carrying amount of '+money(book)+', the impairment loss is '+money(Math.max(0,book-value))+'.';
  }
  if (book && net && inputs.size===2 && /\b(?:equipment|machine|machinery|PPE|IAS 16)\b/i.test(query))
    return standard(16)+' disposal result in profit or loss is '+(net===book?'neither a gain nor a loss':(net>book?'a gain of ':'a loss of ')+money(Math.abs(net-book)))+'. Net proceeds of '+money(net)+' less carrying amount of '+money(book)+'.';
}
