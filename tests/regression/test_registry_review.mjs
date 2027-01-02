import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Header } from '../../src/components/Header.tsx';
import { RegistryReview } from '../../src/components/RegistryReview.tsx';
import { DEFAULT_PROVIDER_SETTINGS } from '../../src/types/provider.ts';
import { getAllAuthoritativeSources } from '../../src/standards/unifiedSourceModel.ts';
import { checkLocalIntegrity, compareExcerpts, reviewQueue } from '../../src/standards/registryReview.ts';
import { advisoryDisplay } from '../../src/utils/advisoryDisplay.ts';

const render = (component,props)=>renderToStaticMarkup(React.createElement(component,props));
const header = render(Header,{theme:'dark',fontSize:'large',providerSettings:DEFAULT_PROVIDER_SETTINGS});
assert.doesNotMatch(header,/Verify Registry Integrity|Review Due|View Live Regulatory Registry/);
const records = getAllAuthoritativeSources();
const source = records.find(row=>row.contentHash && row.sourceStatus==='VERIFIED');
const missing = {...source,id:'missing',contentHash:undefined};
const changed = {...source,id:'changed',sourceText:'Changed wording'};
assert.deepEqual(checkLocalIntegrity([source,missing,changed]),{checked:2,skipped:['missing'],mismatches:['changed']});
const active = {...source,validFrom:undefined,validTo:undefined,lastVerifiedDate:'2026-01-01',reviewAuditCycleDays:90};
assert.equal(reviewQueue([active],'2026-04-01').length,0);
assert.equal(reviewQueue([active],'2026-04-02')[0].overdue,true);
const priority = {...active,documentTitle:"Contribution rates"};
assert.equal(reviewQueue([priority],"2026-03-15").length,0);
assert.equal(reviewQueue([priority],"2026-03-15",true)[0].upcoming,true);
const pending = {...active,sourceStatus:'NEEDS_REVIEW'};
assert.equal(reviewQueue([pending],'2026-04-01')[0].overdue,false);
const both=reviewQueue([pending],'2026-04-02');
assert.equal(both.length,1);
assert.match(both[0].reason,/Content needs verification.*interval elapsed/);
assert.deepEqual(compareExcerpts('Pay within 7 days','Pay within 14 days'),{previous:'7',current:'14'});
assert.deepEqual(compareExcerpts('One  day','One day'),{previous:'',current:''});
const queue = reviewQueue(records,'2027-01-02');
const panel = render(RegistryReview,{queue});
assert.match(panel,/Source review queue/);
assert.match(panel,/Open official source/);
assert.match(panel,/Approve.*Reject.*Defer/);
assert.match(panel,/Local decision history/);
const subject='software development expenditure';
const raw=[
  '### Statutory Compliance & Legal Authority','',
  '**Whole-question status:** Evidence is incomplete for one or more material issues.',
  '#### IRAS — Corporate income tax','**Status:** Evidence incomplete',
  '**'+subject+'** (party in scope: Company)',
  '- **Evidence gap:** Available evidence does not establish complete coverage for this issue; supported official guidance remains separately verifiable.',
  '**Whole-question gaps:**','- '+subject+': No reviewed topic was resolved for this issue',
  '**Applicability limitation:** The requested period is not covered.'
].join('\n');
const view=advisoryDisplay(raw).join('\n');
assert.match(view,/couldn’t verify/);
assert.match(view,/requested period is not covered/);
assert.equal(view.split(subject).length,2);
assert.doesNotMatch(view,/Evidence gap|reviewed topic|Whole-question/);
const link='[IRAS](https://www.iras.gov.sg/)';
assert.ok(advisoryDisplay(raw+'\n**Source:** IRAS\n'+link).includes(link));
assert.deepEqual(advisoryDisplay('Check the rate before posting.'),['Check the rate before posting.']);
console.log('Registry and display checks passed',records.length,queue.length,checkLocalIntegrity(records).checked);
