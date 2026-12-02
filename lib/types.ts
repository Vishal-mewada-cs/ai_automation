import type { Category } from "@/config/sources";

export type OpportunityType =
  | "Internship"
  | "Hackathon"
  | "Competition"
  | "Scholarship"
  | "Fellowship"
  | "Open Source";

export type OpportunityMode =
  | "Online"
  | "In-person"
  | "Hybrid"
  | "Remote"
  | "Unknown";

export type SourceStatus = "ok" | "thin" | "failed" | "unused";

export interface RadarRequestInput {
  lookingFor: string;
  profile: string;
  categories?: Category[]; // Empty or undefined means "All"
}

export interface UnderstoodProfile {
  categories: Category[];
  keywords: string[];
  skills: string[];
  level: string;
  location_preference: string;
  search_queries: string[];
}

export interface TinyFishSearchResult {
  position: number;
  title: string;
  snippet: string;
  url: string;
  site_name: string;
  date?: string;
}

export interface TriageChoice {
  url: string;
  reason: string;
}

export interface FetchedPage {
  url: string;
  final_url?: string;
  title: string | null;
  text: string;
}

export interface ExtractedOpportunityRaw {
  title: string;
  organization: string;
  type: OpportunityType;
  mode: OpportunityMode;
  location: string;
  deadline_text: string | null;
  deadline_iso: string | null;
  eligibility: string;
  stipend_or_prize: string | null;
  link: string;
  evidence: string;
  keyword_matches: string[];
  fit_score: number;
  why_it_fits: string;
}

export interface Opportunity extends ExtractedOpportunityRaw {
  sourceName: string;
  closingSoon: boolean;
}

export interface SourceReport {
  name: string;
  url: string;
  domain: string;
  category: Category;
  jsHeavy: boolean;
  status: SourceStatus;
  chars: number;
  opportunitiesCount: number;
}

export type PipelineStepId =
  | "understand"
  | "search"
  | "read"
  | "match"
  | "done";

export type RadarSSEEvent =
  | {
      type: "step";
      step: PipelineStepId;
      message: string;
    }
  | {
      type: "understood";
      data: UnderstoodProfile;
    }
  | {
      type: "reading_pages";
      pages: Array<{ label: string; url: string; status: "reading" | "ok" | "thin" | "failed" }>;
    }
  | {
      type: "result";
      opportunities: Opportunity[];
      sources: SourceReport[];
      stats: {
        queriesCount: number;
        searchResultsCount: number;
        triagedCount: number;
        pagesFetched: number;
        extractedRawCount: number;
        droppedExpiredCount: number;
      };
    }
  | {
      type: "error";
      message: string;
    };
