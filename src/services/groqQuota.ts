// Groq shares its token quota across classification, synthesis and journal
// calls. Keep cooldowns per transport, without storing credentials or bodies.
const cooldowns = new WeakMap<typeof fetch, number>();

function retryDelay(value: string | null): number {
  if (!value) return 0;
  const delay = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 :
    (/GMT$/i.test(value) ? Date.parse(value) - Date.now() : 0);
  return Number.isFinite(delay) && delay > 0 ? Math.ceil(delay) : 0;
}

// Groq can report exhausted token capacity on a successful response.
// Reset durations are relative (for example 1m2.5s), unlike Retry-After.
function tokenResetDelay(headers: Headers): number {
  if (headers?.get?.('x-ratelimit-remaining-tokens') !== '0') return 0;
  const reset = headers.get('x-ratelimit-reset-tokens')?.trim();
  if (!reset || !/^(?:\d+(?:\.\d+)?(?:ms|s|m|h))+$/.test(reset)) return 0;
  const units: Record<string,number> = {ms:1,s:1000,m:60000,h:3600000};
  let total = 0;
  for (const [,value,unit] of reset.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)) {
    total += Number(value)*units[unit];
  }
  return Number.isSafeInteger(Math.ceil(total)) ? Math.ceil(total) : 0;
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export async function fetchGroq(url: string, init: RequestInit & {signal: AbortSignal},
  budgetMs: number, allowRetry: boolean): Promise<Response> {
  const send = globalThis.fetch;
  const deadline = performance.now() + budgetMs;
  for (let attempt = 0; ; attempt++) {
    init.signal.throwIfAborted();
    // A concurrent response may extend the cooldown while we sleep.
    for (;;) {
      const wait = (cooldowns.get(send) ?? 0) - performance.now();
      if (wait <= 0) break;
      if (wait + 1000 >= deadline - performance.now()) return new Response(null, {status: 429});
      await pause(Math.ceil(wait), init.signal);
    }
    init.signal.throwIfAborted();
    const response = await send.call(globalThis, url, init);
    const delay = Math.max(tokenResetDelay(response.headers),
      response.status === 429 ? retryDelay(response.headers?.get?.('retry-after') ?? null) : 0);
    if (!delay) return response;
    const until = performance.now() + delay;
    cooldowns.set(send, Math.max(until, cooldowns.get(send) ?? 0));
    if (response.status !== 429 || !allowRetry || attempt || until + 1000 >= deadline) return response;
    await response.body?.cancel().catch(() => undefined);
  }
}
