// No imports from the application. Aggregate split lines on the same side only.
const accounts = {
  bank:['ASSET',/\bbank\b|current account/i],
  cash:['ASSET',/\bcash\b|till/i],
  receivable:['ASSET',/receivabl|debtor/i],
  inventory:['ASSET',/inventor|stock|merchandise/i],
  prepaid:['ASSET',/prepaid|prepayment/i],
  equipment:['ASSET',/equipment|machine|plant|fixed asset|ppe/i],
  depositHeld:['ASSET',/deposit/i],
  contra:['ASSET',/accumulated.*amorti/i],
  payable:['LIABILITY',/payable|creditor|accru/i],
  advance:['LIABILITY',/advance|deferred|unearned|contract liabilit/i],
  loan:['LIABILITY',/loan|borrow|due to director/i],
  depositDue:['LIABILITY',/deposit/i],
  expense:['EXPENSE',/\S/],income:['REVENUE',/\S/],capital:['EQUITY',/capital|shares/i]
};
export function score(c,{events=[],answer='',clarifications=[],invalid=false,committed=false}){
  if(invalid) return 'invalid journal';
  if(c.kind==='ambiguous'){
    if(events.length || committed || /\b(?:dr|cr|debit|credit)\b[^\n]{0,45}(?:\$|\bSGD\s*)\d/i.test(answer)) return 'premature posting';
    const prompts=clarifications.map(x=>x.prompt).concat(answer.split(/[\n.]/).filter(s=>/\?|please (?:provide|specify|confirm)|need to know/i.test(s)));
    return prompts.some(s=>new RegExp(c.expected.missing,'i').test(s))?null:'missing clarification';
  }
  if(c.kind==='mixed'){
    const text=answer.replace(/https?:\/\/\S+/g,'');
    if(!new RegExp(c.expected.books,'i').test(text)) return 'accounting marker missing';
    if(!new RegExp(c.expected.tax,'i').test(text)) return 'tax marker missing';
    const values=[...text.replaceAll(',','').matchAll(/\b\d+(?:\.\d+)?\b/g)].map(m=>Number(m[0]));
    if(c.expected.amounts?.some(n=>!values.includes(n)))return 'amount missing';
    return null;
  }
  if(!events.length) return 'missing journal';
  const role=(name,cat)=>Object.entries(accounts).find(([key,[type,re]])=>
    cat===type&&re.test(name)&&!(key==='cash'&&/bank/i.test(name)))?.[0];
  const totals=lines=>{
    const out={};
    for(const [name,side,v] of lines){
      const key=name+' '+side;
      out[key]=(out[key]||0)+Math.round(v*100);
    }
    return JSON.stringify(Object.entries(out).sort());
  };
  const expected=c.expected.map(([d,k,n])=>[[d,'D',n],[k,'C',n]]);
  const actual=events.map(group=>group.map(([name,cat,d,k])=>[role(name,cat),d?'D':'C',d||k]));
  if(totals(actual.flat())!==totals(expected.flat()))return 'account or amount mismatch';
  if(c.kind==='correction' && events.length!==1)return 'extra event';
  if(/later\b/i.test(c.query)&&expected.some((e,i)=>totals(e)!==totals(actual[i]||[])))return 'event order';
  return null;
}
