// Electron's `t3code://app` custom-frontend proxy rejects every non-GET request with 404.
// Discover Vite's live HTTP origin via a signed GET `/__fork/origin.json` and POST directly to it.

const DESKTOP_PROTOCOLS = new Set(["t3code:", "t3code-dev:"]);
const ORIGIN_ENDPOINT = "/__fork/origin.json";

let cachedOrigin: string | null = null;
let inflightOrigin: Promise<string | null> | null = null;

function validHttpOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = URL.parse(value.trim());
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  return parsed.origin;
}

export function resetForkOriginCacheForTest() {
  cachedOrigin = null;
  inflightOrigin = null;
}

export async function resolveForkPostUrl(
  path: string,
  options?: {
    readonly protocol?: string;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<string> {
  if (!path.startsWith("/__fork/")) return path;
  const protocol =
    options?.protocol ?? (typeof window !== "undefined" ? window.location.protocol : "");
  if (!DESKTOP_PROTOCOLS.has(protocol)) return path;

  if (cachedOrigin) return `${cachedOrigin}${path}`;
  const fetcher = options?.fetchImpl ?? fetch;
  inflightOrigin ??= (async () => {
    try {
      const response = await fetcher(ORIGIN_ENDPOINT);
      if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
      const body = (await response.json()) as { origin?: unknown };
      const origin = validHttpOrigin(body.origin);
      if (origin) cachedOrigin = origin;
      return origin;
    } catch {
      return null;
    } finally {
      inflightOrigin = null;
    }
  })();

  const origin = await inflightOrigin;
  return origin ? `${origin}${path}` : path;
}

export async function forkPost(
  path: string,
  body: unknown,
  options?: {
    readonly actionHeader?: boolean;
    readonly protocol?: string;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<Response> {
  const url = await resolveForkPostUrl(path, options);
  const fetcher = options?.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(options?.actionHeader === false ? {} : { "x-fork-action": "1" }),
  };
  try {
    return await fetcher(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (cachedOrigin && url.startsWith(cachedOrigin)) {
      cachedOrigin = null;
    }
    throw error;
  }
}

export async function forkDelete(
  path: string,
  options?: {
    readonly actionHeader?: boolean;
    readonly protocol?: string;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<Response> {
  const url = await resolveForkPostUrl(path, options);
  const fetcher = options?.fetchImpl ?? fetch;
  const headers: Record<string, string> =
    options?.actionHeader === false ? {} : { "x-fork-action": "1" };
  try {
    return await fetcher(url, {
      method: "DELETE",
      headers,
    });
  } catch (error) {
    if (cachedOrigin && url.startsWith(cachedOrigin)) {
      cachedOrigin = null;
    }
    throw error;
  }
}
