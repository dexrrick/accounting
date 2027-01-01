import assert from 'node:assert/strict';
import {matchBasicTransaction as match} from '../../src/engine/basicTransactions.ts';
import {validateJournalGroups} from '../../src/verification/journalIntegrity.ts';
const q='The client remitted SGD 180.25 into our bank account towards an existing receivable of SGD 790.';
const groups=match(q).directGroups;
assert.equal(groups.length,1);
assert.deepEqual(groups[0].lines.map(l=>[l.accountName,l.debit,l.credit]),[['Cash at Bank',180.25,0],['Trade Receivables',0,180.25]]);
assert.ok(validateJournalGroups(groups,{rawQuery:q}).isValid);
for(const other of [q.replace('180.25','799'),q.replace('remitted','will remit'),q.replace('our bank','their bank'),
 q.replace('receivable','payable'),q+' Write off the rest.',q.replace('SGD 790','USD 790'),q.replace('remitted','never remitted')])
 assert.ok(!match(other)?.directGroups?.length,other);
