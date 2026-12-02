import { config } from "dotenv";
import { resolve } from "path";
import { TRUSTED_SOURCES } from "../config/sources";
import { fetchTinyFish } from "../lib/tinyfish";

config({ path: resolve(process.cwd(), ".env.local") });

async function main() {
  if (!process.env.TINYFISH_API_KEY?.trim()) {
    console.error("Missing TINYFISH_API_KEY in .env.local");
    process.exit(1);
  }

  console.log(`Testing ${TRUSTED_SOURCES.length} trusted sources with TinyFish Fetch...\n`);

  const urls = TRUSTED_SOURCES.map((s) => s.url);
  const { pages, failedUrls } = await fetchTinyFish(urls);

  const rows = TRUSTED_SOURCES.map((source) => {
    if (failedUrls.has(source.url)) {
      return {
        Name: source.name,
        Status: "failed",
        Characters: 0,
        Preview: "(fetch failed)",
      };
    }

    const page = pages.get(source.url);
    const text = page?.text ?? "";
    const chars = text.length;
    const status = chars >= 500 ? "ok" : "thin";
    const preview = text.replace(/\s+/g, " ").trim().slice(0, 120);

    return {
      Name: source.name,
      Status: status,
      Characters: chars,
      Preview: preview,
    };
  });

  console.table(rows);
}

main().catch((err) => {
  console.error("test:sources failed:", err);
  process.exit(1);
});
