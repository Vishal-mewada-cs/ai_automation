import {
  CATEGORIES,
  TRUSTED_SOURCES,
  type Category,
  type TrustedSource,
} from "@/config/sources";
import { mapWithConcurrency } from "@/lib/concurrency";
import {
  extractOpportunitiesFromPage,
  triageSearchResults,
  understandUser,
} from "@/lib/gemini";
import { fetchTinyFish, searchTinyFish } from "@/lib/tinyfish";
import type {
  FetchedPage,
  Opportunity,
  RadarRequestInput,
  RadarSSEEvent,
  SourceReport,
  SourceStatus,
  TinyFishSearchResult,
} from "@/lib/types";

const EXCLUDED_SOCIAL_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "youtube.com",
  "reddit.com",
  "pinterest.com",
  "quora.com",
  "medium.com",
];

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function getDateDaysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function toSlug(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function resolveSourceName(
  url: string,
  sources: TrustedSource[]
): string {
  const host = getHostname(url);
  const match = sources.find(
    (s) => host === s.domain || host.endsWith(`.${s.domain}`)
  );
  if (match) return match.name;
  return host || "Web";
}

function isValidIsoDate(val: string | null | undefined): val is string {
  if (!val || typeof val !== "string") return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

function isWithinDays(deadlineIso: string, todayIso: string, days: number): boolean {
  const d = new Date(`${deadlineIso}T00:00:00Z`).getTime();
  const t = new Date(`${todayIso}T00:00:00Z`).getTime();
  if (Number.isNaN(d) || Number.isNaN(t)) return false;
  const diffDays = (d - t) / (1000 * 60 * 60 * 24);
  return diffDays >= 0 && diffDays <= days;
}

function normalizeKey(title: string, org: string): string {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  return `${norm(title)}::${norm(org)}`;
}

function infoRichnessScore(opp: Opportunity): number {
  let score = 0;
  if (opp.deadline_iso) score += 3;
  if (opp.deadline_text) score += 1;
  if (opp.stipend_or_prize) score += 2;
  if (opp.eligibility) score += 1;
  if (opp.evidence) score += 1;
  if (opp.location && opp.location !== "Unknown") score += 1;
  return score;
}

export async function runRadarPipeline(
  input: RadarRequestInput,
  emit: (event: RadarSSEEvent) => void
): Promise<void> {
  const todayIso = getTodayIso();
  const afterDateIso = getDateDaysAgoIso(60);

  const selectedCategories: Category[] | undefined =
    input.categories && input.categories.length > 0
      ? input.categories.filter((c): c is Category =>
          (CATEGORIES as readonly string[]).includes(c)
        )
      : undefined;

  // STEP 1: UNDERSTAND (Gemini)
  emit({
    type: "step",
    step: "understand",
    message: "Understanding your profile and generating targeted queries...",
  });

  let understood;
  try {
    understood = await understandUser(
      input.lookingFor,
      input.profile,
      selectedCategories,
      todayIso
    );
  } catch (err) {
    if (err instanceof Error && err.message.includes("Your API key looks wrong")) {
      throw err;
    }
    console.warn("[Step 1 - Understand] Gemini unavailable, using deterministic keyword fallback:", err);
    const stopWords = new Set(["for", "and", "the", "with", "that", "this", "from", "paid", "year", "btech", "student", "students", "looking", "want", "find", "open", "india", "indian"]);
    const rawTokens = `${input.lookingFor} ${input.profile}`
      .toLowerCase()
      .replace(/[^a-z0-9+/ ]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !stopWords.has(w));
    const keywords = Array.from(new Set(rawTokens)).slice(0, 7);
    const baseQuery = input.lookingFor.trim();
    understood = {
      categories:
        selectedCategories && selectedCategories.length > 0
          ? selectedCategories
          : [...CATEGORIES],
      keywords: keywords.length > 0 ? keywords : ["internship", "hackathon"],
      skills: keywords,
      level: "3rd year",
      location_preference: baseQuery.toLowerCase().includes("remote") ? "remote" : "any",
      search_queries: [
        `${baseQuery} apply 2026`,
        `${baseQuery} registration open`,
        `${keywords.slice(0, 3).join(" ")} internship apply`,
        `${keywords.slice(0, 3).join(" ")} hackathon 2026`,
        `${keywords.slice(0, 3).join(" ")} scholarship fellowship 2026`,
      ],
    };
  }

  console.log("[Step 1 - Understand] Keywords:", understood.keywords);
  console.log("[Step 1 - Understand] Categories:", understood.categories);
  console.log("[Step 1 - Understand] Search queries:", understood.search_queries);

  emit({ type: "understood", data: understood });

  // Determine active sources for the selected/understood categories
  const activeCategories = new Set<Category>(understood.categories);
  const activeSources = TRUSTED_SOURCES.filter((s) =>
    activeCategories.has(s.category)
  );
  const activeDomains = Array.from(new Set(activeSources.map((s) => s.domain)));

  // STEP 2: GATHER (A: Keyword search + open-web search, B: Source listing pages) in parallel
  emit({
    type: "step",
    step: "search",
    message: `Searching ${activeSources.length} trusted sites and the web...`,
  });

  const runSearchGather = async (): Promise<TinyFishSearchResult[]> => {
    const queries = understood.search_queries.slice(0, 5);
    const trustedSearches = queries.map((q) =>
      searchTinyFish({
        query: q,
        location: "IN",
        language: "en",
        after_date: afterDateIso,
        include_domains: activeDomains,
      }).catch((err) => {
        console.warn(`[Step 2A] Trusted search failed for "${q}":`, err);
        // Re-throw fatal auth/quota/rate errors
        if (err?.status && [401, 402, 429].includes(err.status)) throw err;
        return [] as TinyFishSearchResult[];
      })
    );

    const bestQuery = queries[0] || input.lookingFor;
    const openWebSearch = searchTinyFish({
      query: bestQuery,
      location: "IN",
      language: "en",
      after_date: afterDateIso,
      exclude_domains: EXCLUDED_SOCIAL_DOMAINS,
    }).catch((err) => {
      console.warn(`[Step 2A] Open-web search failed for "${bestQuery}":`, err);
      if (err?.status && [401, 402, 429].includes(err.status)) throw err;
      return [] as TinyFishSearchResult[];
    });

    const allArrays = await Promise.all([...trustedSearches, openWebSearch]);
    const combined = allArrays.flat();

    // Dedupe by URL, max 3 URLs per domain
    const seenUrls = new Set<string>();
    const domainCounts = new Map<string, number>();
    const deduped: TinyFishSearchResult[] = [];

    for (const item of combined) {
      if (!item?.url || seenUrls.has(item.url)) continue;
      const host = getHostname(item.url);
      const count = domainCounts.get(host) ?? 0;
      if (count >= 3) continue;
      seenUrls.add(item.url);
      domainCounts.set(host, count + 1);
      deduped.push(item);
    }

    console.log(
      `[Step 2A - Search] Raw results: ${combined.length}, deduped (max 3/domain): ${deduped.length}`
    );
    return deduped;
  };

  const prepareListingAndInternshalaUrls = async (): Promise<{
    listingUrls: string[];
    internshalaKeywordUrls: string[];
  }> => {
    const listingUrls = activeSources.map((s) => s.url);
    const internshalaActive = activeSources.some(
      (s) => s.domain === "internshala.com"
    );
    const internshalaKeywordUrls: string[] = [];

    if (internshalaActive && understood.keywords.length > 0) {
      const top2 = understood.keywords.slice(0, 2);
      for (const kw of top2) {
        const slug = toSlug(kw);
        if (slug) {
          internshalaKeywordUrls.push(
            `https://internshala.com/internships/${slug}-internship/`
          );
        }
      }
    }

    return { listingUrls, internshalaKeywordUrls };
  };

  const [searchResults, { listingUrls, internshalaKeywordUrls }] =
    await Promise.all([runSearchGather(), prepareListingAndInternshalaUrls()]);

  // STEP 3: TRIAGE SEARCH RESULTS (Gemini)
  let triaged: Array<{ url: string; reason: string }> = [];
  try {
    triaged = await triageSearchResults(
      searchResults,
      understood.keywords,
      todayIso
    );
  } catch (err) {
    console.warn("[Step 3 - Triage] Gemini unavailable, using heuristic URL triage:", err);
    const rejectRe = /top-\d+|best-|how-to|tips|winners|results|recap/i;
    triaged = searchResults
      .filter((r) => r.url && !rejectRe.test(r.url) && !rejectRe.test(r.title))
      .slice(0, 8)
      .map((r) => ({ url: r.url, reason: "Heuristic fallback selection" }));
  }
  console.log(
    `[Step 3 - Triage] Selected ${triaged.length} URLs:`,
    triaged.map((t) => `${t.url} -> ${t.reason}`)
  );

  // STEP 4: FETCH (listing pages + Internshala keyword URLs + triaged URLs)
  const allUrlsToFetch = Array.from(
    new Set([
      ...listingUrls,
      ...internshalaKeywordUrls,
      ...triaged.map((t) => t.url),
    ])
  );

  emit({
    type: "step",
    step: "read",
    message: `Reading ${allUrlsToFetch.length} live pages...`,
  });

  emit({
    type: "reading_pages",
    pages: allUrlsToFetch.map((url) => ({
      label: resolveSourceName(url, TRUSTED_SOURCES),
      url,
      status: "reading",
    })),
  });

  const { pages: fetchedPages, failedUrls } = await fetchTinyFish(allUrlsToFetch);

  // Build page status map and emit updated page pills
  const pageStatusMap = new Map<string, "ok" | "thin" | "failed">();
  for (const url of allUrlsToFetch) {
    if (failedUrls.has(url)) {
      pageStatusMap.set(url, "failed");
      console.log(`[Step 4 - Fetch] FAILED: ${url}`);
    } else {
      const page = fetchedPages.get(url);
      const len = page?.text?.length ?? 0;
      const status = len >= 500 ? "ok" : "thin";
      pageStatusMap.set(url, status);
      console.log(`[Step 4 - Fetch] ${status.toUpperCase()} (${len} chars): ${url}`);
    }
  }

  emit({
    type: "reading_pages",
    pages: allUrlsToFetch.map((url) => ({
      label: resolveSourceName(url, TRUSTED_SOURCES),
      url,
      status: pageStatusMap.get(url) ?? "failed",
    })),
  });

  // Filter pages eligible for extraction
  // For Internshala keyword URLs, ignore if failed or thin (< 500 chars)
  const internshalaSet = new Set(internshalaKeywordUrls);
  const pagesToExtract: Array<{ page: FetchedPage; sourceName: string }> = [];

  for (const url of allUrlsToFetch) {
    const page = fetchedPages.get(url);
    if (!page) continue;
    if (internshalaSet.has(url) && page.text.length < 500) {
      continue;
    }
    if (page.text.trim().length < 500) {
      continue;
    }
    pagesToExtract.push({
      page,
      sourceName: resolveSourceName(url, TRUSTED_SOURCES),
    });
  }

  // STEP 5: EXTRACT AND MATCH (Gemini, max 4 parallel)
  emit({
    type: "step",
    step: "match",
    message: `Matching opportunities across ${pagesToExtract.length} pages...`,
  });

  const extractedPerPage = await mapWithConcurrency(
    pagesToExtract,
    4,
    async ({ page, sourceName }) => {
      const rawItems = await extractOpportunitiesFromPage({
        text: page.text,
        url: page.url,
        sourceName,
        todayIso,
        keywords: understood.keywords,
        profile: input.profile,
      });

      console.log(
        `[Step 5 - Extract] ${sourceName} (${page.url}) -> ${rawItems.length} item(s)`
      );

      return rawItems.map((item) => ({
        ...item,
        sourceName,
        link: item.link && item.link.startsWith("http") ? item.link : page.url,
        deadline_iso: isValidIsoDate(item.deadline_iso)
          ? item.deadline_iso.trim()
          : null,
        keyword_matches: Array.isArray(item.keyword_matches)
          ? item.keyword_matches
          : [],
        fit_score:
          typeof item.fit_score === "number"
            ? Math.max(1, Math.min(10, Math.round(item.fit_score)))
            : 5,
      }));
    }
  );

  const allExtracted = extractedPerPage.flat();

  // STEP 6: VALIDATE AND RANK (in code, not AI)
  let droppedExpiredCount = 0;
  const validOpportunities: Opportunity[] = [];

  for (const item of allExtracted) {
    if (item.deadline_iso && item.deadline_iso < todayIso) {
      droppedExpiredCount++;
      continue;
    }

    const closingSoon = item.deadline_iso
      ? isWithinDays(item.deadline_iso, todayIso, 7)
      : false;

    validOpportunities.push({
      ...item,
      closingSoon,
    });
  }

  console.log(
    `[Step 6 - Validate] Extracted: ${allExtracted.length}, Dropped expired: ${droppedExpiredCount}, Remaining: ${validOpportunities.length}`
  );

  // Dedupe by normalized title + organization, keeping the richer one
  const dedupedMap = new Map<string, Opportunity>();
  for (const opp of validOpportunities) {
    const key = normalizeKey(opp.title, opp.organization);
    const existing = dedupedMap.get(key);
    if (
      !existing ||
      infoRichnessScore(opp) > infoRichnessScore(existing) ||
      (infoRichnessScore(opp) === infoRichnessScore(existing) &&
        opp.fit_score > existing.fit_score)
    ) {
      dedupedMap.set(key, opp);
    }
  }

  // Sort by fit_score desc, then nearest deadline_iso (nulls last)
  const ranked = Array.from(dedupedMap.values())
    .sort((a, b) => {
      if (b.fit_score !== a.fit_score) {
        return b.fit_score - a.fit_score;
      }
      if (a.deadline_iso && b.deadline_iso) {
        return a.deadline_iso.localeCompare(b.deadline_iso);
      }
      if (a.deadline_iso) return -1;
      if (b.deadline_iso) return 1;
      return 0;
    })
    .slice(0, 30);

  // Count opportunities per source name
  const oppCountBySource = new Map<string, number>();
  for (const opp of ranked) {
    oppCountBySource.set(
      opp.sourceName,
      (oppCountBySource.get(opp.sourceName) ?? 0) + 1
    );
  }

  // Build status report for all 20 sources
  const sourcesReport: SourceReport[] = TRUSTED_SOURCES.map((source) => {
    const isActive = activeCategories.has(source.category);
    let status: SourceStatus = "unused";
    let chars = 0;

    if (isActive) {
      if (failedUrls.has(source.url)) {
        status = "failed";
      } else {
        const p = fetchedPages.get(source.url);
        chars = p?.text?.length ?? 0;
        status = chars >= 500 ? "ok" : "thin";
      }
    }

    return {
      name: source.name,
      url: source.url,
      domain: source.domain,
      category: source.category,
      jsHeavy: source.jsHeavy,
      status,
      chars,
      opportunitiesCount: oppCountBySource.get(source.name) ?? 0,
    };
  });

  emit({
    type: "result",
    opportunities: ranked,
    sources: sourcesReport,
    stats: {
      queriesCount: understood.search_queries.length,
      searchResultsCount: searchResults.length,
      triagedCount: triaged.length,
      pagesFetched: allUrlsToFetch.length,
      extractedRawCount: allExtracted.length,
      droppedExpiredCount,
    },
  });

  emit({
    type: "step",
    step: "done",
    message: `Found ${ranked.length} open opportunities.`,
  });
}
