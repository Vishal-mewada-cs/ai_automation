import { NextRequest } from "next/server";
import { GeminiError } from "@/lib/gemini";
import { runRadarPipeline } from "@/lib/radar-pipeline";
import { TinyFishError } from "@/lib/tinyfish";
import type { RadarRequestInput, RadarSSEEvent } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function toFriendlyErrorMessage(err: unknown): string {
  if (err instanceof TinyFishError || err instanceof GeminiError) {
    return err.message;
  }
  if (err instanceof Error) {
    const lower = err.message.toLowerCase();
    if (lower.includes("401")) return "Your API key looks wrong";
    if (lower.includes("429")) return "Too many requests, wait a minute";
    if (lower.includes("402")) return "Daily free limit reached";
    if (lower.includes("fetch") || lower.includes("network") || lower.includes("timeout")) {
      return "Couldn't reach TinyFish";
    }
    return err.message;
  }
  return "Something went wrong while searching for opportunities.";
}

export async function POST(req: NextRequest) {
  let body: RadarRequestInput;
  try {
    body = (await req.json()) as RadarRequestInput;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid request body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const lookingFor = body.lookingFor?.trim();
  const profile = body.profile?.trim() ?? "";

  if (!lookingFor) {
    return new Response(
      JSON.stringify({ error: "Please tell us what you are looking for." }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: RadarSSEEvent) => {
        const chunk = `data: ${JSON.stringify(event)}\n\n`;
        controller.enqueue(encoder.encode(chunk));
      };

      try {
        if (!process.env.TINYFISH_API_KEY?.trim() || !process.env.GEMINI_API_KEY?.trim()) {
          emit({
            type: "error",
            message: "Your API key looks wrong",
          });
          controller.close();
          return;
        }

        await runRadarPipeline(
          {
            lookingFor,
            profile,
            categories: body.categories,
          },
          emit
        );
      } catch (err) {
        console.error("[/api/radar] Pipeline error:", err);
        emit({
          type: "error",
          message: toFriendlyErrorMessage(err),
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
