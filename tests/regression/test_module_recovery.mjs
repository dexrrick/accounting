import assert from 'node:assert/strict';
import { saveRecoveryDraft, takeRecoveryDraft } from '../../src/utils/moduleRecovery.ts';

const storage = new Map();
globalThis.window = { sessionStorage: {
  setItem: (key,value) => storage.set(key,value),
  getItem: key => storage.get(key),
  removeItem: key => storage.delete(key)
}};
const question = 'Can software costs be capitalised?';
assert.equal(saveRecoveryDraft(question),true);
const [key,value] = [...storage][0];
assert.deepEqual(Object.keys(JSON.parse(value)),['text','savedAt']);
assert.equal(takeRecoveryDraft(),question);
assert.equal(takeRecoveryDraft(),null);
for (const bad of ['invalid',JSON.stringify({ text:question, savedAt:Date.now()-301000 }),
  JSON.stringify({text:question,savedAt:Date.now()+60000}),JSON.stringify({text:[],savedAt:Date.now()})]) {
  storage.set(key,bad);
  assert.equal(takeRecoveryDraft(),null);
  assert.equal(storage.size,0);
}
Object.defineProperty(window,'sessionStorage',{get(){throw new Error('Storage unavailable');}});
assert.equal(saveRecoveryDraft(question),false);
assert.equal(takeRecoveryDraft(),null);
delete globalThis.window;
console.log('Module recovery draft checks passed');
