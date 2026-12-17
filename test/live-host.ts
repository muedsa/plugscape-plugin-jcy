import type {
  MockHost,
  MockHostOptions,
  MockRequest,
  MockResponse,
} from "@plugscape/testing";
import { createMockHost } from "@plugscape/testing";

const LIVE_TIMEOUT_MS = 30_000;

async function liveHttp(request: MockRequest): Promise<MockResponse> {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body as BodyInit | undefined,
    redirect: request.redirect,
    cache: "no-store",
    signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
  });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  return {
    status: response.status,
    headers,
    body: new Uint8Array(await response.arrayBuffer()),
    finalUrl: response.url,
  };
}

/** 只有显式设置 JCY_LIVE=1 才会用到：mock 宿主 + 真实 HTTP。 */
export function createLiveHost(options: MockHostOptions = {}): MockHost {
  return createMockHost({ ...options, http: liveHttp });
}
