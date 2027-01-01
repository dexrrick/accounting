import {readFileSync,writeFileSync} from 'node:fs';
import {reviewAdvice} from './advisoryReview.mjs';
const [input,reviewFile,out]=process.argv.slice(2);
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const data=read(input);
const review=read(reviewFile);
const result=reviewAdvice(data.rows,review.reviews);
result.model=data.model;
result.scope=review.scope;
result.rubric=review.rubric;
writeFileSync(out+'.json',JSON.stringify(result,null,2));
const headers=['id','verdict','markerPass','reason','basis','query','answer','key'];
const csv=[headers,...result.cases.map(row=>headers.map(k=>row[k]??''))];
function quote(v){
  const text=String(v);
  return '"'+(/^\s*[=+@-]/.test(text)?"'":'')+text.replaceAll('"','""')+'"';
}
writeFileSync(out+'.csv','\uFEFF'+csv.map(row=>row.map(quote).join(',')).join('\r\n'));
console.log(result.summary);
