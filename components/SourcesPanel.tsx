"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import type { SourceReport, SourceStatus } from "@/lib/types";

const STATUS_DOT: Record<SourceStatus, { color: string; label: string }> = {
  ok: { color: "bg-emerald-500", label: "OK" },
  thin: { color: "bg-amber-500", label: "Thin" },
  failed: { color: "bg-rose-500", label: "Failed" },
  unused: { color: "bg-slate-300 dark:bg-slate-600", label: "Not used" },
};

export function SourcesPanel({ sources }: { sources: SourceReport[] }) {
  const [open, setOpen] = useState(false);

  const okCount = sources.filter((s) => s.status === "ok").length;

  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between px-5 py-4 text-left"
      >
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Sources ({sources.length} trusted portals)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {okCount} returned full content for this search
          </p>
        </div>
        {open ? (
          <ChevronUp className="h-4 w-4 text-slate-500" />
        ) : (
          <ChevronDown className="h-4 w-4 text-slate-500" />
        )}
      </button>

      {open && (
        <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800">
          <div className="mb-3 flex flex-wrap gap-4 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500" /> OK
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-500" /> Thin (&lt;500 chars)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-rose-500" /> Failed
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-slate-300 dark:bg-slate-600" /> Not used
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {sources.map((src) => {
              const dot = STATUS_DOT[src.status];
              return (
                <div
                  key={src.name}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-800/40"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      title={dot.label}
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot.color}`}
                    />
                    <div className="min-w-0">
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 truncate font-medium text-slate-800 hover:text-indigo-600 dark:text-slate-200 dark:hover:text-indigo-400"
                      >
                        <span className="truncate">{src.name}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                      </a>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {src.category}
                        {src.jsHeavy ? " · JS-heavy" : ""}
                      </p>
                    </div>
                  </div>
                  <span className="ml-2 shrink-0 rounded-md bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 shadow-xs dark:bg-slate-900 dark:text-slate-300">
                    {src.opportunitiesCount} found
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
