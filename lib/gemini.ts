import { GoogleGenAI } from "@google/genai";
import { CATEGORIES, type Category } from "@/config/sources";
import type {
  ExtractedOpportunityRaw,
  TinyFishSearchResult,
  TriageChoice,
  UnderstoodProfile,
} from "@/lib/types";

export class GeminiError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "GeminiError";
    this.status = status;
  }
}

function getGeminiClient(): { ai: GoogleGenAI; model: string } {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiError("Your API key looks wrong", 401);
  }
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
  return {
    ai: new GoogleGenAI({ apiKey }),
    model,
  };
}

function isTransientOverload(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded")
  );
}

function isRateLimit(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes("429") || msg.includes("resource_exhausted");
}

function mapGeminiError(err: unknown): GeminiError {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();

  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid")
  ) {
    return new GeminiError("Your API key looks wrong", 401);
  }
  if (lower.includes("429") || lower.includes("resource_exhausted")) {
    return new GeminiError("Too many requests, wait a minute", 429);
  }
  if (lower.includes("402") || lower.includes("quota")) {
    return new GeminiError("Daily free limit reached", 402);
  }
  if (isTransientOverload(err)) {
    return new GeminiError(
      "Gemini is temporarily busy due to high demand. Please try again in a few seconds.",
      503
    );
  }
  return new GeminiError(`Gemini request failed: ${msg}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let lastWorkingModel: string | null = null;

async function generateJson<T>(prompt: string): Promise<T> {
  const { ai, model } = getGeminiClient();
  const candidates = [
    ...(lastWorkingModel ? [lastWorkingModel] : []),
    model,
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-flash-lite-latest",
  ];
  const uniqueModels = Array.from(new Set(candidates));

  let lastErr: unknown;
  for (const activeModel of uniqueModels) {
    try {
      const response = await ai.models.generateContent({
        model: activeModel,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
        },
      });

      const text = response.text?.trim();
      if (!text) {
        throw new Error("Empty response from Gemini");
      }

      lastWorkingModel = activeModel;
      return JSON.parse(text) as T;
    } catch (err) {
      lastErr = err;
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      const isNotFound = msg.includes("404") || msg.includes("not_found");

      if (isNotFound || isTransientOverload(err) || isRateLimit(err)) {
        const reason = isNotFound ? "404" : isRateLimit(err) ? "429" : "503";
        console.warn(`[Gemini] ${activeModel} returned ${reason}; switching to next model...`);
        await sleep(isRateLimit(err) ? 2000 : 500);
        continue;
      }

      if (err instanceof GeminiError) throw err;
      throw mapGeminiError(err);
    }
  }

  throw mapGeminiError(lastErr);
}

export async function understandUser(
  lookingFor: string,
  profile: string,
  selectedCategories: Category[] | undefined,
  todayIso: string
): Promise<UnderstoodProfile> {
  const categoryHint =
    selectedCategories && selectedCategories.length > 0
      ? `The user specifically selected these categories: ${selectedCategories.join(", ")}. Restrict "categories" to a subset of these.`
      : `Choose the most relevant categories from: ${CATEGORIES.join(", ")}.`;

  const prompt = `You are helping an Indian college student find currently open opportunities.
Today's date is ${todayIso}.

User's request ("What are you looking for?"):
${lookingFor}

User's profile ("About you"):
${profile || "Not provided"}

${categoryHint}

Return a single JSON object with this exact shape:
{
  "categories": ["...from: ${CATEGORIES.join(" | ")}"],
  "keywords": ["5 to 8 specific keywords, e.g. machine learning, NLP, Python, stipend"],
  "skills": ["extracted technical or domain skills"],
  "level": "1st year | 2nd year | 3rd year | final year | graduate",
  "location_preference": "remote | <city> | any",
  "search_queries": ["5 short, specific search queries combining keywords with opportunity words like 'internship apply', 'hackathon registration open', 'scholarship 2026-27 last date', 'fellowship 2027 apply'"]
}`;

  const result = await generateJson<UnderstoodProfile>(prompt);

  const validCategories = (result.categories || []).filter((c): c is Category =>
    (CATEGORIES as readonly string[]).includes(c)
  );

  return {
    categories:
      selectedCategories && selectedCategories.length > 0
        ? selectedCategories
        : validCategories.length > 0
          ? validCategories
          : [...CATEGORIES],
    keywords: Array.isArray(result.keywords) ? result.keywords.slice(0, 8) : [],
    skills: Array.isArray(result.skills) ? result.skills : [],
    level: result.level || "graduate",
    location_preference: result.location_preference || "any",
    search_queries: Array.isArray(result.search_queries)
      ? result.search_queries.slice(0, 5)
      : [],
  };
}

export async function triageSearchResults(
  results: TinyFishSearchResult[],
  keywords: string[],
  todayIso: string
): Promise<TriageChoice[]> {
  if (results.length === 0) return [];

  const compact = results.map((r) => ({
    title: r.title,
    snippet: r.snippet,
    url: r.url,
    date: r.date ?? null,
  }));

  const prompt = `Today's date is ${todayIso}.
Target keywords: ${keywords.join(", ")}

Below are web search results. Pick up to 8 of the most promising URLs that look like a SPECIFIC opportunity page or a LIVE listing page.
REJECT listicles ("top 10", "best", "how to", "tips"), news recaps, winners/results pages, and anything clearly past its date.

Search results:
${JSON.stringify(compact, null, 2)}

Return a JSON array of at most 8 objects:
[
  { "url": "https://...", "reason": "short reason why this looks like a live/specific opportunity page" }
]`;

  const choices = await generateJson<TriageChoice[]>(prompt);
  if (!Array.isArray(choices)) return [];
  return choices
    .filter((c) => typeof c?.url === "string" && c.url.startsWith("http"))
    .slice(0, 8);
}

export async function extractOpportunitiesFromPage(params: {
  text: string;
  url: string;
  sourceName: string;
  todayIso: string;
  keywords: string[];
  profile: string;
}): Promise<ExtractedOpportunityRaw[]> {
  const truncatedText = params.text.slice(0, 20_000);

  const prompt = `Today's date is ${params.todayIso}.
Source name: ${params.sourceName}
Page URL: ${params.url}
User keywords: ${params.keywords.join(", ")}
User profile: ${params.profile || "Indian college student"}

Extract ONLY real, specific opportunities that are currently open or upcoming as of today (${params.todayIso}).
Ignore ads, navigation, and expired items. If the page only shows past dates or the program is between cycles, return an empty array [].
NEVER invent or guess deadlines.

Return a JSON array (max 10 items) with this exact schema per item:
[
  {
    "title": "Opportunity title",
    "organization": "Host organization or company",
    "type": "Internship | Hackathon | Competition | Scholarship | Fellowship | Open Source",
    "mode": "Online | In-person | Hybrid | Remote | Unknown",
    "location": "City/Country or Remote or Online",
    "deadline_text": "Exact deadline text from page or null",
    "deadline_iso": "YYYY-MM-DD or null",
    "eligibility": "One-line eligibility summary",
    "stipend_or_prize": "Stipend/prize text or null",
    "link": "Specific opportunity URL if present in the page, otherwise ${params.url}",
    "evidence": "Short quote from the page showing the deadline or open status",
    "keyword_matches": ["subset of user keywords matched"],
    "fit_score": 8,
    "why_it_fits": "One sentence written directly to the student explaining why this fits"
  }
]

Page text:
${truncatedText}`;

  try {
    const items = await generateJson<ExtractedOpportunityRaw[]>(prompt);
    if (!Array.isArray(items)) return [];
    return items.slice(0, 10);
  } catch (err) {
    // Re-throw auth/quota errors so the pipeline can surface friendly messages
    if (err instanceof GeminiError && err.status && [401, 402].includes(err.status)) {
      throw err;
    }
    console.warn(`[Gemini Extract] Skipping ${params.url} after error:`, err);
    return [];
  }
}
