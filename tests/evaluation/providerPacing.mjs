import { setTimeout as wait } from 'node:timers/promises';

// Install once per evaluation process, below provider retries and SDK calls.
export function pacedFetch(fetchImpl, onDispatch = () => {}) {
  const queues = new Map([
    ['generativelanguage.googleapis.com', 'gemini'],
    ['api.groq.com', 'groq']
  ].map(([host, provider]) => [host, { provider, next: 0, tail: Promise.resolve() }]));
  return async (request, ...args) => {
    const queue = queues.get(new URL(request.url ?? request).hostname);
    if (!queue) return fetchImpl(request, ...args);
    const signal = args[0]?.signal ?? request.signal;
    let response;
    const slot = queue.tail.then(async () => {
      while (performance.now() < queue.next) {
        await wait(Math.ceil(queue.next - performance.now()), undefined, { signal });
      }
      signal?.throwIfAborted();
      onDispatch(queue.provider, Date.now());
      queue.next = performance.now() + (queue.provider === 'groq' ? 6400 : 5100);
      response = fetchImpl(request, ...args);
    });
    queue.tail = slot.catch(() => {});
    await slot;
    return response;
  };
}
