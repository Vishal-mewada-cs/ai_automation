# Opportunity Radar

**Opportunity Radar** helps Indian college students discover **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs matched to their profile using live web data.

It combines:
- **TinyFish Search & Fetch APIs** to search and extract live content from 20 curated Indian and global student portals.
- **Google Gemini (`@google/genai`)** with structured JSON output to understand your profile, triage promising URLs, and extract only open/upcoming opportunities with fit scores and personalized explanations.
- **Server-Sent Events (SSE)** in Next.js App Router to stream real-time progress to the UI.

---

## Setup (4 Steps)

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Add your API keys to `.env.local`**
   Copy `.env.example` to `.env.local` and fill in your keys:
   ```bash
   cp .env.example .env.local
   ```
   ```env
   TINYFISH_API_KEY=your_tinyfish_api_key_here
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-2.5-flash
   ```

3. **Test the 20 trusted sources**
   ```bash
   npm run test:sources
   ```
   This fetches all 20 source URLs via TinyFish Fetch and prints a table with status (`ok`, `thin`, or `failed`), character count, and a 120-character preview.

4. **Start the development server**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Adding or Removing Sources

All 20 curated portals live in [`config/sources.ts`](config/sources.ts). Each entry has:

```ts
{
  name: "Devfolio",
  url: "https://devfolio.co/hackathons",
  domain: "devfolio.co",
  category: "Hackathons",
  jsHeavy: false,
}
```

Add, edit, or remove entries in `TRUSTED_SOURCES` to customize which portals are searched and fetched.

> **Note on `jsHeavy` sources:** Portals marked `jsHeavy: true` (such as Unstop, Kaggle, DoraHacks, Hack2skill, and Buddy4Study) rely heavily on client-side JavaScript rendering and may return thin text (`< 500` characters) with TinyFish Fetch. These sources are strong candidates for the **TinyFish Agent API** (`/v1/automation/run-sse`) in a future version.
