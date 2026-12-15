// oxlint-disable effecttsgo/node-builtin-import -- a dev-server plugin outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import type { Plugin } from "vite-plus";

import { githubGraphql } from "./forkDotWatches";

// Fork-only: extracts meaningful screenshots & diagrams from GitHub PR descriptions via GraphQL
// `bodyHTML` (which includes pre-signed `private-user-images` JWT URLs for private repos) and
// serves their bytes through a bounded local caching proxy so 5-minute GitHub JWTs never expire.

export interface PullRequestMediaImage {
  /** Stable id derived from the asset URL without ephemeral JWT query params. */
  readonly id: string;
  readonly alt: string;
  /** Local proxy path served by this Vite plugin, e.g. `/__fork/dot-pr-image?...`. */
  readonly proxyUrl: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly role?: "before" | "after" | undefined;
}

export interface PullRequestMediaResponse {
  readonly repo: string;
  readonly number: number;
  readonly images: ReadonlyArray<PullRequestMediaImage>;
  readonly totalImages: number;
}

interface ExtractedRawImage {
  readonly id: string;
  readonly alt: string;
  readonly src: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly role?: "before" | "after" | undefined;
}

interface CachedPrMedia {
  readonly fetchedAt: number;
  readonly updatedAt: string | null;
  readonly images: ReadonlyArray<ExtractedRawImage>;
  readonly totalImages: number;
}

interface CachedImageBytes {
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly cachedAt: number;
}

const MAX_EXTRACTED_IMAGES = 6;
const MEDIA_TTL_MS = 10 * 60_000;
/** GitHub `private-user-images` JWTs expire after 300s; refresh upstream metadata before re-fetching bytes. */
const SIGNED_URL_FRESH_MS = 210_000;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_CACHE_BYTES = 48 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 15_000;

const NOISE_HOSTS = new Set([
  "img.shields.io",
  "shields.io",
  "codecov.io",
  "coveralls.io",
  "badgen.net",
  "badge.fury.io",
  "travis-ci.org",
  "travis-ci.com",
  "circleci.com",
  "david-dm.org",
  "snyk.io",
  "sonarcloud.io",
  "api.codeclimate.com",
  "app.codacy.com",
  "vercel.com",
  "www.netlify.com",
  "github.githubassets.com",
]);

const NOISE_URL_PATTERN =
  /(?:\/badge(?:\.svg|\b)|\/badges\/|\/images\/icons\/emoji\/|\/favicon\b|shields\.io|codecov\.io|camo\.githubusercontent\.com\/.*\?.*badge)/i;
const NOISE_ALT_PATTERN =
  /^(?:build status|coverage|codecov|license|npm version|ci|workflow status|badge|shield|deploy with vercel|netlify status|sonarcloud|quality gate)$/i;

const BEFORE_PREFIX = /^before(?:\s*[:—–-]\s*|\s+|$)/i;
const AFTER_PREFIX = /^after(?:\s*[:—–-]\s*|\s+|$)/i;
const BEFORE_SUFFIX = /(?:\s+|[—–:-]\s*)before$/i;
const AFTER_SUFFIX = /(?:\s+|[—–:-]\s*)after$/i;
const COMBINED_BEFORE_AFTER =
  /\bbefore\b[\s\S]{0,16}(?:\b(?:vs\.?|versus|and)\b|[/→]|->)[\s\S]{0,16}\bafter\b/i;

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function readAttr(tag: string, name: string): string | null {
  const regex = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = regex.exec(tag);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  return raw === undefined ? null : decodeHtmlEntities(raw);
}

function parsePositiveInt(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value.replace(/px$/i, "").trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function detectImageRole(alt: string): "before" | "after" | undefined {
  const trimmed = alt.trim();
  if (!trimmed) return undefined;
  // A single composed "Before vs. After" image is NOT one side of a pair.
  if (COMBINED_BEFORE_AFTER.test(trimmed)) return undefined;
  if (BEFORE_PREFIX.test(trimmed) || BEFORE_SUFFIX.test(trimmed)) return "before";
  if (AFTER_PREFIX.test(trimmed) || AFTER_SUFFIX.test(trimmed)) return "after";
  return undefined;
}

/** Strips ephemeral JWT / signature query params so the image cache key stays stable across refreshes. */
export function stableImageId(src: string): string {
  try {
    const parsed = new URL(src);
    const stable = `${parsed.origin}${parsed.pathname}`;
    return NodeCrypto.createHash("sha256").update(stable).digest("hex").slice(0, 16);
  } catch {
    return NodeCrypto.createHash("sha256").update(src).digest("hex").slice(0, 16);
  }
}

export function isNoiseImage(input: {
  readonly src: string;
  readonly alt: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly className: string | null;
}): boolean {
  const { src, alt, width, height, className } = input;
  if (!/^https?:\/\//i.test(src)) return true;
  if (className && /\b(?:emoji|g-emoji|avatar|octicon)\b/i.test(className)) return true;
  // Tiny icon / tracking pixel / badge height.
  if ((width !== null && width <= 40) || (height !== null && height <= 32)) return true;
  if (NOISE_URL_PATTERN.test(src)) return true;
  if (alt && NOISE_ALT_PATTERN.test(alt.trim())) return true;
  try {
    const parsed = new URL(src);
    const host = parsed.hostname.toLowerCase();
    if (NOISE_HOSTS.has(host)) return true;
    // Skip GitHub avatar thumbnails embedded in PR contributor tables.
    if (host === "avatars.githubusercontent.com") return true;
    if (host === "github.com" && /^\/[^/]+\.png$/i.test(parsed.pathname)) return true;
    // Skip .svg badges on external hosts (keep GitHub user-attachments / private-user-images).
    if (
      /\.svg$/i.test(parsed.pathname) &&
      !host.endsWith("githubusercontent.com") &&
      host !== "github.com"
    ) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

export function extractPullRequestImagesFromHtml(bodyHtml: string): {
  readonly images: ReadonlyArray<ExtractedRawImage>;
  readonly totalImages: number;
} {
  if (!bodyHtml) return { images: [], totalImages: 0 };
  const matches = bodyHtml.match(/<img\b[^>]*>/gi) ?? [];
  const seen = new Set<string>();
  const kept: Array<ExtractedRawImage> = [];

  for (const tag of matches) {
    const src = (
      readAttr(tag, "data-canonical-src") && !readAttr(tag, "src")?.includes("private-user-images")
        ? readAttr(tag, "src")
        : readAttr(tag, "src")
    )?.trim();
    if (!src) continue;
    const alt = (readAttr(tag, "alt") ?? "").trim();
    const width = parsePositiveInt(readAttr(tag, "width"));
    const height = parsePositiveInt(readAttr(tag, "height"));
    const className = readAttr(tag, "class");

    if (isNoiseImage({ src, alt, width, height, className })) continue;

    const id = stableImageId(src);
    if (seen.has(id)) continue;
    seen.add(id);

    const role = detectImageRole(alt);
    kept.push({
      id,
      alt,
      src,
      width,
      height,
      ...(role ? { role } : {}),
    });
  }

  return {
    images: kept.slice(0, MAX_EXTRACTED_IMAGES),
    totalImages: kept.length,
  };
}

export function prMediaProxyUrl(repo: string, number: number, id: string): string {
  const params = new URLSearchParams({
    repo: repo.toLowerCase(),
    number: String(number),
    id,
  });
  return `/__fork/dot-pr-image?${params}`;
}

function toPublicResponse(
  repo: string,
  number: number,
  entry: CachedPrMedia,
): PullRequestMediaResponse {
  return {
    repo,
    number,
    totalImages: entry.totalImages,
    images: entry.images.map((image) => ({
      id: image.id,
      alt: image.alt,
      proxyUrl: prMediaProxyUrl(repo, number, image.id),
      width: image.width,
      height: image.height,
      ...(image.role ? { role: image.role } : {}),
    })),
  };
}

async function fetchPrBodyHtml(
  repo: string,
  number: number,
): Promise<{ readonly bodyHTML: string; readonly updatedAt: string | null }> {
  const [owner, name] = repo.split("/");
  if (!/^[\w.-]+$/.test(owner ?? "") || !/^[\w.-]+$/.test(name ?? "")) {
    throw new Error(`Bad repository ${repo}`);
  }
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`Bad pull request number ${number}`);
  }
  const query = `query {
  rateLimit { limit remaining resetAt cost }
  repository(owner: "${owner}", name: "${name}") {
    pullRequest(number: ${number}) {
      updatedAt
      bodyHTML
    }
  }
}`;
  const data = await githubGraphql<{
    repository: { pullRequest: { updatedAt?: string; bodyHTML?: string } | null } | null;
  }>(query);
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error(`${repo}#${number} not found`);
  return {
    bodyHTML: typeof pr.bodyHTML === "string" ? pr.bodyHTML : "",
    updatedAt: typeof pr.updatedAt === "string" ? pr.updatedAt : null,
  };
}

/** Bounded LRU byte cache for fetched PR images so signed GitHub JWTs never expire on screen. */
class BoundedImageCache {
  private readonly map = new Map<string, CachedImageBytes>();
  private totalBytes = 0;

  get(key: string): CachedImageBytes | undefined {
    const existing = this.map.get(key);
    if (!existing) return undefined;
    // Touch for LRU order.
    this.map.delete(key);
    this.map.set(key, existing);
    return existing;
  }

  set(key: string, entry: CachedImageBytes) {
    if (entry.bytes.byteLength > MAX_IMAGE_BYTES) return;
    const prev = this.map.get(key);
    if (prev) {
      this.totalBytes -= prev.bytes.byteLength;
      this.map.delete(key);
    }
    this.map.set(key, entry);
    this.totalBytes += entry.bytes.byteLength;
    while (this.totalBytes > MAX_CACHE_BYTES && this.map.size > 1) {
      const oldestKey = this.map.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldest) this.totalBytes -= oldest.bytes.byteLength;
    }
  }
}

export function forkPrMediaPlugin(): Plugin {
  const mediaCache = new Map<string, { at: number; promise: Promise<CachedPrMedia> }>();
  const byteCache = new BoundedImageCache();
  const inFlightImages = new Map<string, Promise<CachedImageBytes>>();

  const readPrMedia = (
    repo: string,
    number: number,
    forceFresh = false,
  ): Promise<CachedPrMedia> => {
    const normalizedRepo = repo.toLowerCase();
    const key = `${normalizedRepo}#${number}`;
    const cached = mediaCache.get(key);
    const maxAge = forceFresh ? SIGNED_URL_FRESH_MS : MEDIA_TTL_MS;
    if (cached && Date.now() - cached.at < maxAge) return cached.promise;

    const promise = fetchPrBodyHtml(normalizedRepo, number)
      .then(({ bodyHTML, updatedAt }) => {
        const extracted = extractPullRequestImagesFromHtml(bodyHTML);
        return {
          fetchedAt: Date.now(),
          updatedAt,
          images: extracted.images,
          totalImages: extracted.totalImages,
        };
      })
      .catch((error) => {
        mediaCache.delete(key);
        throw error;
      });
    mediaCache.set(key, { at: Date.now(), promise });
    return promise;
  };

  const fetchImageBytes = async (
    repo: string,
    number: number,
    id: string,
  ): Promise<CachedImageBytes> => {
    const cacheKey = `${repo.toLowerCase()}#${number}:${id}`;
    const cached = byteCache.get(cacheKey);
    if (cached) return cached;

    const pending = inFlightImages.get(cacheKey);
    if (pending) return pending;

    const work = (async () => {
      let media = await readPrMedia(repo, number, false);
      let image = media.images.find((entry) => entry.id === id);
      if (!image) {
        media = await readPrMedia(repo, number, true);
        image = media.images.find((entry) => entry.id === id);
      }
      if (!image) throw new Error("Image not found on pull request");

      const tryFetch = async (url: string): Promise<Response> => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
        try {
          return await fetch(url, {
            signal: controller.signal,
            redirect: "follow",
            headers: {
              Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8",
            },
          });
        } finally {
          clearTimeout(timer);
        }
      };

      let upstream = await tryFetch(image.src);
      // GitHub's signed JWTs live 5 minutes; if expired (401/403), re-fetch `bodyHTML` once for a fresh JWT.
      if (upstream.status === 401 || upstream.status === 403) {
        mediaCache.delete(`${repo.toLowerCase()}#${number}`);
        media = await readPrMedia(repo, number, true);
        const refreshed = media.images.find((entry) => entry.id === id);
        if (!refreshed) throw new Error("Image no longer present on pull request");
        upstream = await tryFetch(refreshed.src);
      }
      if (!upstream.ok) {
        throw new Error(`Upstream image returned ${upstream.status}`);
      }
      const contentType = upstream.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      if (!contentType.startsWith("image/")) {
        throw new Error(`Unexpected content-type: ${contentType || "unknown"}`);
      }
      const contentLength = Number(upstream.headers.get("content-length") ?? 0);
      if (contentLength > MAX_IMAGE_BYTES) {
        throw new Error("Image exceeds maximum cache size");
      }
      const buffer = Buffer.from(await upstream.arrayBuffer());
      if (buffer.byteLength > MAX_IMAGE_BYTES) {
        throw new Error("Image exceeds maximum cache size");
      }
      const entry: CachedImageBytes = {
        bytes: buffer,
        contentType,
        cachedAt: Date.now(),
      };
      byteCache.set(cacheKey, entry);
      return entry;
    })().finally(() => {
      inFlightImages.delete(cacheKey);
    });

    inFlightImages.set(cacheKey, work);
    return work;
  };

  return {
    name: "t3code-fork:pr-media",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__fork/dot-pr-media.json", (request, response) => {
        const send = (body: unknown, code = 200) => {
          response.statusCode = code;
          response.setHeader("content-type", "application/json");
          response.setHeader("cache-control", "no-store");
          response.end(JSON.stringify(body));
        };
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const repo = (query.get("repo") ?? "").trim();
        const number = Number(query.get("number"));
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(number) || number <= 0) {
          return send({ error: "Expected repo=owner/name&number=N" }, 400);
        }
        void readPrMedia(repo, number)
          .then((entry) => send(toPublicResponse(repo.toLowerCase(), number, entry)))
          .catch(() => send({ error: "Unavailable" }, 502));
      });

      server.middlewares.use("/__fork/dot-pr-image", (request, response) => {
        const query = new URL(request.url ?? "/", "http://local").searchParams;
        const repo = (query.get("repo") ?? "").trim();
        const number = Number(query.get("number"));
        const id = (query.get("id") ?? "").trim();
        if (
          !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
          !Number.isInteger(number) ||
          number <= 0 ||
          !/^[0-9a-f]{8,32}$/.test(id)
        ) {
          response.statusCode = 400;
          response.setHeader("content-type", "text/plain");
          response.end("Bad image request");
          return;
        }
        void fetchImageBytes(repo, number, id)
          .then((entry) => {
            response.statusCode = 200;
            response.setHeader("content-type", entry.contentType);
            response.setHeader("content-length", String(entry.bytes.byteLength));
            response.setHeader("cache-control", "public, max-age=3600, immutable");
            response.setHeader("x-content-type-options", "nosniff");
            response.end(entry.bytes);
          })
          .catch(() => {
            response.statusCode = 502;
            response.setHeader("content-type", "text/plain");
            response.end("Image unavailable");
          });
      });
    },
  };
}
