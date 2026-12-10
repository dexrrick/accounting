import { handleOfficialSourceProxyRequest, OFFICIAL_SOURCE_PROXY_PATH } from '../retrieval/officialSourceProxy';
import { handleGeminiProxyRequest, type GeminiProxyEnvironment } from './geminiProxy';

interface WorkerEnvironment extends GeminiProxyEnvironment {
  ASSETS: { fetch(request: Request): Promise<Response> };
  OFFICIAL_SOURCE_RATE_LIMITER: { limit(input: { key: string }): Promise<{ success: boolean }> };
}

export default {
  async fetch(request: Request, environment: WorkerEnvironment): Promise<Response> {
    const requestUrl = new URL(request.url);
    if (requestUrl.pathname.startsWith('/api/gemini/')) {
      return handleGeminiProxyRequest(request, environment);
    }
    if (requestUrl.pathname === OFFICIAL_SOURCE_PROXY_PATH) {
      const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await environment.OFFICIAL_SOURCE_RATE_LIMITER.limit({ key: clientIp });
      if (!success) {
        return Response.json({ error: { message: 'Official source rate limit exceeded.' } }, {
          status: 429,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
        });
      }
      return handleOfficialSourceProxyRequest(request);
    }
    return environment.ASSETS.fetch(request);
  }
};
