import { createLimiter } from "@/lib/concurrency";
import type { FetchedPage, TinyFishSearchResult } from "@/lib/types";

const SEARCH_ENDPOINT = "https://api.search.tinyfish.ai";
const FETCH_ENDPOINT = "https://api.fetch.tinyfish.ai";

const SEARCH_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 150_000;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const RETRY_429_DELAY_MS = 3_000;
const MAX_FETCH_BATCH_SIZE = 10;

// Global limiter: max 4 parallel TinyFish API calls across search + fetch
const tinyFishLimiter = createLimiter(4);

// In-memory 30-minute page cache keyed by URL
const fetchCache = new Map<string, { page: FetchedPage; expiresAt: number }>();

let hasLoggedFirstSearchResponse = false;

export class TinyFishError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "TinyFishError";
    this.status = status;
  }
}

export function mapTinyFishStatusError(status: number): string {
  if (status === 401 || status === 403) return "Your API key looks wrong";
  if (status === 402) return "Daily free limit reached";
  if (status === 429) return "Too many requests, wait a minute";
  return `TinyFish returned an unexpected error (${status})`;
}

function getTinyFishApiKey(): string {
  const key = process.env.TINYFISH_API_KEY?.trim();
  if (!key) {
    throw new TinyFishError("Your API key looks wrong", 401);
  }
  return key;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const attempt = async (): Promise<Response> => {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof TinyFishError) throw err;
      console.error("[TinyFish] Network or timeout error:", url, err);
      throw new TinyFishError("Couldn't reach TinyFish");
    }
  };

  let res = await attempt();
  if (res.status === 429) {
    console.warn("[TinyFish] Hit 429 rate limit; retrying once after 3s...");
    await sleep(RETRY_429_DELAY_MS);
    res = await attempt();
  }

  if (!res.ok) {
    throw new TinyFishError(mapTinyFishStatusError(res.status), res.status);
  }

  return res;
}

export interface SearchTinyFishParams {
  query: string;
  location?: string;
  language?: string;
  after_date?: string;
  include_domains?: string[];
  exclude_domains?: string[];
}

export async function searchTinyFish(
  params: SearchTinyFishParams
): Promise<TinyFishSearchResult[]> {
  const apiKey = getTinyFishApiKey();

  const qs = new URLSearchParams();
  qs.set("query", params.query);
  qs.set("location", params.location ?? "IN");
  qs.set("language", params.language ?? "en");
  if (params.after_date) qs.set("after_date", params.after_date);
  if (params.include_domains && params.include_domains.length > 0) {
    qs.set("include_domains", params.include_domains.join(","));
  }
  if (params.exclude_domains && params.exclude_domains.length > 0) {
    qs.set("exclude_domains", params.exclude_domains.join(","));
  }

  const requestUrl = `${SEARCH_ENDPOINT}?${qs.toString()}`;

  return tinyFishLimiter(async () => {
    const res = await fetchWithRetry(
      requestUrl,
      {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
        },
      },
      SEARCH_TIMEOUT_MS
    );

    const data = (await res.json()) as {
      results?: TinyFishSearchResult[];
      [key: string]: unknown;
    };

    if (!hasLoggedFirstSearchResponse) {
      hasLoggedFirstSearchResponse = true;
      console.log(
        "[TinyFish] Raw first search response:",
        JSON.stringify(data, null, 2)
      );
    }

    return Array.isArray(data.results) ? data.results : [];
  });
}

export interface FetchBatchResult {
  pages: Map<string, FetchedPage>;
  failedUrls: Set<string>;
}

/**
 * Fetches URLs using TinyFish Fetch in batches of max 10, with a 30-minute in-memory cache.
 * Failed URLs returned in `errors` are recorded in `failedUrls` and never throw.
 */
export async function fetchTinyFish(urls: string[]): Promise<FetchBatchResult> {
  const apiKey = getTinyFishApiKey();
  const uniqueUrls = Array.from(new Set(urls.filter(Boolean)));
  const pages = new Map<string, FetchedPage>();
  const failedUrls = new Set<string>();
  const now = Date.now();

  const uncached: string[] = [];
  for (const url of uniqueUrls) {
    const cached = fetchCache.get(url);
    if (cached && cached.expiresAt > now) {
      pages.set(url, cached.page);
    } else {
      if (cached) fetchCache.delete(url);
      uncached.push(url);
    }
  }

  if (uncached.length > 0) {
    console.log(
      `[TinyFish Fetch] Fetching ${uncached.length} uncached URL(s) (${uniqueUrls.length - uncached.length} served from 30m cache)`
    );
  } else if (uniqueUrls.length > 0) {
    console.log(
      `[TinyFish Fetch] All ${uniqueUrls.length} URL(s) served from 30m cache`
    );
  }

  // Split into batches of max 10
  const batches: string[][] = [];
  for (let i = 0; i < uncached.length; i += MAX_FETCH_BATCH_SIZE) {
    batches.push(uncached.slice(i, i + MAX_FETCH_BATCH_SIZE));
  }

  await Promise.all(
    batches.map((batch) =>
      tinyFishLimiter(async () => {
        const res = await fetchWithRetry(
          FETCH_ENDPOINT,
          {
            method: "POST",
            headers: {
              "X-API-Key": apiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ urls: batch }),
          },
          FETCH_TIMEOUT_MS
        );

        const data = (await res.json()) as {
          results?: Array<{
            url?: string;
            final_url?: string;
            title?: string | null;
            text?: string | null;
          }>;
          errors?: Array<{ url?: string; error?: string } | string>;
        };

        const returnedUrls = new Set<string>();

        if (Array.isArray(data.results)) {
          for (const item of data.results) {
            const targetUrl = item.url || item.final_url;
            if (!targetUrl) continue;
            const page: FetchedPage = {
              url: targetUrl,
              final_url: item.final_url,
              title: item.title ?? null,
              text: typeof item.text === "string" ? item.text : "",
            };
            returnedUrls.add(targetUrl);
            pages.set(targetUrl, page);
            fetchCache.set(targetUrl, {
              page,
              expiresAt: Date.now() + CACHE_TTL_MS,
            });
          }
        }

        if (Array.isArray(data.errors)) {
          for (const errItem of data.errors) {
            const errUrl =
              typeof errItem === "string" ? errItem : errItem?.url;
            if (errUrl) {
              failedUrls.add(errUrl);
            }
          }
        }

        // Any URL in batch neither in results nor errors is marked failed
        for (const reqUrl of batch) {
          if (!returnedUrls.has(reqUrl) && !failedUrls.has(reqUrl)) {
            failedUrls.add(reqUrl);
          }
        }
      })
    )
  );

  return { pages, failedUrls };
}
