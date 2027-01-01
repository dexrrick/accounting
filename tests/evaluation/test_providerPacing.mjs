import assert from 'node:assert/strict';
import { pacedFetch } from './providerPacing.mjs';

const times = { gemini: [], groq: [] };
const request = pacedFetch(async () => new Response('', {status:429}),
  provider => times[provider].push(performance.now()));
const controller = new AbortController();
const urls = ['https://generativelanguage.googleapis.com/', 'https://api.groq.com/'];
await Promise.all(urls.map(async url => {
  const first = request(url);
  const cancelled = request(url, { signal:controller.signal });
  const retry = request(new URL(url));
  controller.abort();
  await assert.rejects(cancelled, {name:'AbortError'});
  assert.equal((await first).status,429);
  assert.equal((await retry).status,429);
}));
for (const starts of Object.values(times)) {
  assert.equal(starts.length,2);
  assert.ok(starts[1]-starts[0]>=5100);
}
