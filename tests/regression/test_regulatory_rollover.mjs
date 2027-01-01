import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { TargetDateResolver } from '../../src/retrieval/targetDateResolver.ts';
import { defaultLiveRegulatoryFeedService as feed, LiveRegulatoryFeedService } from '../../src/retrieval/liveRegulatoryFeed.ts';
import { runDueRegulatoryChecks } from '../../src/retrieval/regulatoryUpdateScheduler.ts';

mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T15:59:59Z')});
try {
  assert.equal(TargetDateResolver.CURRENT_SYSTEM_DATE, '2026-12-31');
  mock.timers.tick(1000);
  assert.equal(TargetDateResolver.CURRENT_SYSTEM_DATE, '2027-01-01');
} finally { mock.timers.reset(); }

const retriever = {fetchOfficialSource: async () => ({status:'FETCH_FAILED'})};
const result = await new LiveRegulatoryFeedService().checkForUpdates(retriever,{authorities:['CPF']});
assert.equal(result.syncState,'FETCH_FAILED');
assert.deepEqual(result.incompleteAuthorities,['CPF']);
const service = new LiveRegulatoryFeedService(undefined,undefined,undefined,[
  {authority:'IRAS',checkForUpdates:async () => ({packageId:'candidate',authority:'IRAS'})},
  {authority:'MOM',checkForUpdates:async () => { throw Error('offline'); }}
]);
const partial = await service.checkForUpdates();
assert.deepEqual(partial.incompleteAuthorities,['MOM']);
assert.equal(partial.hasUpdates,true);
assert.equal(partial.syncState,'UPDATE_AVAILABLE');
assert.ok(partial.packages.some(p=>p.packageId==='candidate'));

const checks = [];
const storage = new Map();
const original = feed.checkForUpdates;
const saved = ['window','localStorage'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]);
try {
  globalThis.window = new EventTarget();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>storage.get(key), setItem:(key,value)=>storage.set(key,value)
  }});
  feed.checkForUpdates = async (_,opts) => {
    checks.push(opts.authorities);
    return checks.length===1 ? {syncState:'OFFLINE'} : checks.length===2 ? partial : {syncState:'SYNCED'};
  };
  const start = Date.UTC(2027,0,1);
  for (let h=0;h<4;h++) await runDueRegulatoryChecks(start+h*3600000);
  assert.equal(checks.length,3);
  assert.deepEqual(checks[1],checks[0]);
  assert.deepEqual(checks[2],['MOM']);
} finally {
  feed.checkForUpdates = original;
  for (const [key,descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis,key,descriptor);
    else delete globalThis[key];
  }
}
console.log('Passed Singapore midnight rollover, adapter failure and selective retry checks.');
