import { DEFAULT_PROVIDER_SETTINGS } from '../../src/types/provider.ts';
import assert from 'node:assert/strict';
import { measureAsset } from '../../src/engine/assetMeasurement.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import cases from '../evaluation/adviceCases.mjs';

for (const example of cases.filter(c=>/^advice-(stock|impairment|discount|disposal|lease|warranty)-/.test(c.id))) {
  const result = await processAccountingQuery(example.query,null,'SFRS_I');
  for (const pattern of example.expect) assert.match(result.messageText,pattern,example.id);
  assert.equal(result.scenarioState.directGroups?.length ?? 0,0);
}
assert.match(measureAsset('Inventory cost SGD 515. NRV SGD 600.'),/write-down is SGD 0.00/);
assert.match(measureAsset('IAS 16 equipment sold for $375 net. Carrying amount $408.'),/loss of SGD 33.00/);
assert.match(measureAsset('IAS 36 value in use $620. Carrying value $600. Fair value less costs of disposal $770.'),/770.00.+loss is SGD 0.00/);
assert.match(measureAsset('Equipment list price $100.05 less 10% trade discount. No other costs.'),/90\.05/);
for(const q of [
  'Inventory cost $500. NRV $250 or $240.',
  'Inventory cost USD 300. NRV SGD 150.',
  'Inventory cost $500. NRV $400. Journal entries?',
  'Inventory cost $50 per unit. NRV $30.',
  'Equipment carrying amount $80 sold for $120 before costs.',
  'Equipment list price $500 less 10% trade discount plus installation.',
  'IAS 36 carrying amount $900. Value in use $740.'
]) assert.equal(measureAsset(q),undefined,q);

assert.match(measureAsset('Inventory cost SGD 115. NRV SGD 80.', 'IFRS'),/^IAS 2 /);
for (const bad of ['Inventory cost $120. NRV -$80.', 'Inventory cost $120 for 2 items. NRV $80.',
  'IAS 36 inventory cost $120. NRV $80.', 'Inventory cost $120. NRV $80 or 60.']) {
  assert.equal(measureAsset(bad),undefined,bad);
}
const {renderStructuredOfflineResponse} = await import('../../src/services/geminiService.ts');
const fallback = renderStructuredOfflineResponse({
  scenarioType:'UNRECOGNIZED', rawQuery:'Equipment carrying amount SGD 850 sold for SGD 725 net.',
  directGroups:[],missingFields:[],functionalCurrency:'SGD'
}, 'IFRS', 'rate limit', {classification:{primaryDomain:'ACCOUNTING',authorities:[],domains:[],topicIds:[]}});
assert.match(fallback.messageText,/Calculated locally/);
assert.match(fallback.messageText,/IAS 16.+loss of SGD 125\.00/);

const previousFetch=globalThis.fetch;
try {
  const issue={subject:'Inventory valuation',population:'COMPANY',domain:'ACCOUNTING',
    governingAuthorities:['ACCOUNTING_STANDARDS'],contextualAuthorities:[],operation:'CALCULATE',
    mappedTopicIds:[],evidenceRequirement:'CASE_FACTS',confidence:0.99};
  const interpretation={schemaVersion:2,jurisdiction:['Singapore'],authorityCandidates:issue.governingAuthorities,
    contextualAuthorities:[],domain:issue.domain,population:issue.population,primarySubject:issue.subject,
    concepts:[{concept:'inventory',role:'PRIMARY'}],requestedOperation:issue.operation,
    factsExplicitlyProvided:['cost SGD 515','NRV SGD 400'],confidence:0.99,issues:[issue]};
  let calls=0;
  globalThis.fetch=async(url)=>{
    calls++;
    const data={candidates:[{content:{parts:[{text:JSON.stringify(interpretation)}]}}]};
    return String(url).includes('streamGenerateContent') ? new Response('data: '+JSON.stringify(data)+'\n') : Response.json(data);
  };
  const result=await processAccountingQuery('IAS 2 inventory cost SGD 515. NRV SGD 400. What is the write-down?',null,'IFRS',{...DEFAULT_PROVIDER_SETTINGS,activeProvider:'gemini',gemini:{apiKey:'synthetic-test-gemini',model:'gemini-3.5-flash-lite'}});
  assert.equal(result.answerPath,'ASSET_MEASUREMENT');
  assert.match(result.messageText,/IAS 2.*115\.00/);
  assert.deepEqual(result.scenarioState.directGroups,[]);
  assert.equal(calls,1);
} finally { globalThis.fetch=previousFetch; }

// A provider cooldown can still leave useful accounting references.
// They must never create a posting or claim to resolve the user's case.
const groq = {...DEFAULT_PROVIDER_SETTINGS,activeProvider:'groq',freeProviderKeys:{groq:'synthetic-test-key'}};
let requests=0;
try {
  globalThis.fetch=async(url)=>{
    if (new URL(url).hostname !== "api.groq.com") return new Response(null,{status:404});
    requests++;
    return new Response('',{status:429,headers:{'retry-after':'864'}});
  };
  for (const c of cases.filter(c=>/^advice-(credit|warranty|returns|fx|estimate|borrowing)-/.test(c.id))) {
    const result=await processAccountingQuery(c.query,null,'SFRS_I',groq);
    assert.equal(result.answerPath,'LOCAL_ACCOUNTING_REFERENCE',c.id);
    assert.equal(result.advisoryFailureStatus,'RATE_LIMIT',c.id);
    assert.equal(result.scenarioState.isComplete,false);
    assert.deepEqual(result.scenarioState.directGroups,[]);
    assert.match(result.messageText,/general guidance/i);
    for (const pattern of c.expect) assert.match(result.messageText,pattern,c.id);
  }
  assert.equal(requests,1);
} finally { globalThis.fetch=previousFetch; }
