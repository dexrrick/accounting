import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SafeChatAnswer} from '../../src/components/SafeChatAnswer.tsx';
import {UNIFIED_SOURCE_REGISTRY} from '../../src/standards/unifiedSourceModel.ts';
import {thresholdGuidance} from '../../src/services/thresholdGuidance.ts';
import {DeterministicSemanticExtractor} from '../../src/services/transactionUnderstandingService.ts';
import {RequestProfiler} from '../../src/services/telemetry.ts';
import {isAiFirstAdvisoryEligible} from '../../src/services/aiFirstAdvisory.ts';

function evidence(sourceRecordId, authority, supportKind) {
  const record = UNIFIED_SOURCE_REGISTRY[sourceRecordId];
  return {sourceRecordId,authority,supportKind,canonicalUrl:record.officialSourceUrl,verifiedQuote:record.sourceText};
}
const gst = evidence('IRAS_GST_COMPULSORY_REGISTRATION_TIMELINE','IRAS','REVIEWED_EDITORIAL_SUMMARY');
const acra = evidence('ACRA_REVIEWED_SMALL_COMPANY_AUDIT','ACRA','EXACT_SOURCE_QUOTE');
const question = 'Must our company register for GST if taxable turnover is ';
const explain = (amount,source=gst) => thresholdGuidance(question+amount+'?', 'CHECK_ELIGIBILITY',source);
assert.match(explain('S$1,000,000'), /equals/);
assert.match(explain('SGD 1.35 million'), /1,350,000.00 exceeds/);
assert.match(explain('SGD 950k'), /is below/);
for (const amount of ['USD 1500000','SGD 1 million or SGD 2 million','SGD 2 billion','SGD 1 million in 2023','about SGD 1 million','SGD 100000 monthly']) {
  assert.equal(explain(amount), undefined, amount);
}
for (const mismatch of [{verifiedQuote:gst.verifiedQuote.slice(1)},{canonicalUrl:'https://invalid.example/'},{needsSemanticSupport:true},{targetDate:'1990-01-01'}]) {
  assert.equal(explain('SGD 2 million',{...gst,...mismatch}),undefined);
}
const rule = thresholdGuidance('Explain the small company audit exemption','EXPLAIN_RULE',acra);
assert.match(rule,/must be a private company/);
assert.match(rule,/including foreign entities/);
assert.match(rule,/newly incorporated/);
assert.equal(thresholdGuidance('Do we qualify?', 'CHECK_ELIGIBILITY',acra),undefined);
const html = renderToStaticMarkup(React.createElement(SafeChatAnswer,{
  text:rule+'\n| <script> | [unsafe](https://evil.example/) |',trustedLinks:[]
}));
assert.match(html,/<table/);
assert.match(html,/&lt;script&gt;/);
assert.doesNotMatch(html,/<script|href=/);
const fallback = renderToStaticMarkup(React.createElement(SafeChatAnswer,{
  text:'- Salary: A taxonomy topic remained unresolved because no validated requested issue claimed it.\n- Salary: A requested issue was not assigned to a supported topic',
  trustedLinks:[]
}));
assert.doesNotMatch(fallback,/taxonomy|requested issue/);
assert.equal(fallback.match(/Salary/g)?.length,1);
const url = 'https://www.mom.gov.sg/employment-practices';
const link = '[Employment practices](' + url + ')';
const renderChat = text => renderToStaticMarkup(React.createElement(SafeChatAnswer,{
  text, trustedLinks:[{title:'Employment practices',url}]
}));
const sourceLines = [
  '### Statutory Compliance & Legal Authority','','**Whole-question status:** General guidance.',
  '#### MOM — Employment','**Source:** Employment practices (live external)',
  '- **Verified official source excerpt** (supports leave): First passage',
  '- **Verified official source excerpt** (supports overtime): Second passage',
  '- Official source: ' + link,
  '**Applicability limitation:** Check coverage before calculating pay.'
];
const grouped = renderChat(sourceLines.join('\n'));
assert.doesNotMatch(grouped,/verified official source excerpt/i);
assert.match(grouped,/First passage.*href=.*<details.*Second passage.*<\/details>.*Check coverage/);
assert.doesNotMatch(grouped,/<details open/);
const explained = renderChat([...sourceLines.slice(0,4),'- **MOM rule explanation:** Rule text '+link,...sourceLines.slice(4)].join('\n'));
assert.match(explained,/Rule text.*<details.*First passage.*Second passage/);
const exclusions = renderChat(['The definition does not include —','(a) First','(b) Second','(c) Third '+link,
  '### Conditions and unresolved points','- Confirm the total.'].join('\n\n'));
assert.match(exclusions,/Check the 3 exclusions.*Third.*<\/details>.*href=.*What to confirm.*Confirm the total/);
assert.doesNotMatch(renderChat('(a) One\n(b) Two\n(c) Three'),/<details/);
assert.doesNotMatch(renderChat(sourceLines.join('\n').replace(url,'https://evil.example/')),/href=/);

const extractor = new DeterministicSemanticExtractor();
assert.notEqual(extractor.extract(question+'SGD 2 million?').transactionType,'share_capital_issuance');
assert.equal(extractor.extract('Our company issued ordinary shares').transactionType,'share_capital_issuance');
assert.equal(isAiFirstAdvisoryEligible('Under CPF Board guidance, what are wages?', 'sample-key-123456',false,null),false);
const profiler = new RequestProfiler('test');
for (const stage of ['question_understanding','grounded_synthesis','claim_verification']) {
  profiler.recordGeminiCall({durationMs:10});
  profiler.recordLlmUsage(stage,{provider:'gemini',inputTokens:100,outputTokens:50});
}
profiler.recordLlmUsage('claim_verification',{provider:'groq',inputTokens:40,outputTokens:20});
const result = profiler.finalize();
assert.deepEqual([result.gemini_call_count,result.gemini_input_tokens,result.gemini_output_tokens,result.gemini_request_ms],[3,300,150,30]);

// Exercise both turns together. Only the semantic interpretation is mocked,
// leaving routing, source admission, arithmetic and display to the application.
const {processAccountingQuery} = await import('../../src/services/geminiService.ts');
const {DEFAULT_PROVIDER_SETTINGS} = await import('../../src/types/provider.ts');
const provider = {...DEFAULT_PROVIDER_SETTINGS,activeProvider:'gemini',
  gemini:{model:'gemini-3.5-flash-lite',apiKey:'mock-api-key-only'}};
const original = globalThis.fetch;
const history = [];
let prior = null;
try {
  for (const [text,authority,domain,subject,operation,related,expected] of [
    [question+'SGD 1.35 million?', 'IRAS','IRAS_GST','GST registration requirement',
      'CHECK_ELIGIBILITY','taxable turnover',/1,350,000.00 exceeds/],
    ['Explain the ACRA small company audit exemption under Section 205C.',
      'ACRA','ACRA_CORPORATE','small company audit exemption under Section 205C',
      'EXPLAIN_RULE','small company criteria',/50 employees or fewer/]
  ]) {
    const facts = authority === 'IRAS' ? ['taxable turnover is SGD 1.35 million'] : [];
    const semantic = {
      schemaVersion:2, jurisdiction:['Singapore'], authorityCandidates:[authority],
      contextualAuthorities:[],domain,population:'COMPANY',primarySubject:subject,
      concepts:[{concept:subject,role:'PRIMARY'},{concept:related,role:'RELATED'}],
      requestedOperation:operation,factsExplicitlyProvided:facts,confidence:0.95,
      issues:[{subject,population:'COMPANY',domain,governingAuthorities:[authority],
        contextualAuthorities:[],operation,mappedTopicIds:[],confidence:0.95,
        evidenceRequirement:facts.length?'AUTHORITATIVE_SOURCE_AND_CASE_FACTS':'AUTHORITATIVE_SOURCE'}]
    };
    let calls=0;
    globalThis.fetch=async url=>{
      if (!String(url).includes('generativelanguage.googleapis.com')) return new Response('',{status:404});
      calls++;
      return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(semantic)}]}}]});
    };
    history.push({sender:'user',text,id:String(history.length),timestamp:new Date()});
    const response=await processAccountingQuery(text,prior,'SFRS_I',provider,undefined,history.slice());
    prior=response.scenarioState;
    assert.match(response.messageText,expected);
    assert.equal(calls,1);
    assert.equal(response.answerPath,'VERIFIED_SOURCE_GUIDANCE');
    assert.equal(response.synthesisVerification,undefined);
    assert.equal(response.sourceFormattingVerification.providerCalls,0);
    assert.ok(response.sourceFormattingVerification.claims[0].admittedPassageIds.length);
    assert.equal(prior.officialAnswerLinks.length,1);
    assert.equal(prior.directGroups?.length??0,0);
    history.push({sender:'assistant',text:response.messageText,id:String(history.length),timestamp:new Date()});
  }
} finally {
  globalThis.fetch=original;
}
console.log('Advisory quality checks passed');
