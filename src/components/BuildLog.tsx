import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, Circle, Loader2, XCircle } from "@/components/icons";
import { cn } from "@/lib/utils";

export type StepState = "running" | "done" | "cached" | "error" | "canceled" | "stopped";

export interface Step {
  n: number;
  title: string;
  state: StepState;
  seconds?: number;
  lines: string[];
}

const HEAD = /^#(\d+) (.*)$/;

/**
 * Groups BuildKit's plain progress output into steps. Each `#N` line belongs
 * to step N: the first one is its title, `#N DONE 1.2s` / `CACHED` / `ERROR`
 * / `CANCELED` its outcome, the rest its output. Lines without a `#N` prefix
 * (the final error summary) go to a trailing "Summary" step.
 */
export function parseBuildLog(lines: string[], live: boolean): Step[] {
  const steps = new Map<number, Step>();
  const order: Step[] = [];
  const summary: string[] = [];
  for (const raw of lines) {
    const m = HEAD.exec(raw);
    if (!m) {
      if (raw.trim()) summary.push(raw);
      continue;
    }
    const n = Number(m[1]);
    const rest = m[2];
    let s = steps.get(n);
    if (!s) {
      s = { n, title: rest, state: "running", lines: [] };
      steps.set(n, s);
      order.push(s);
      continue;
    }
    const done = /^DONE ([\d.]+)s$/.exec(rest);
    if (done) {
      s.state = "done";
      s.seconds = Number(done[1]);
    } else if (rest === "CACHED") {
      s.state = "cached";
    } else if (rest.startsWith("ERROR")) {
      s.state = "error";
      s.lines.push(rest);
    } else if (rest === "CANCELED") {
      s.state = "canceled";
    } else {
      // "#22 5.218 npm warn …": drop BuildKit's elapsed-time column.
      s.lines.push(rest.replace(/^\d+\.\d+ /, ""));
    }
  }
  if (!live) for (const s of order) if (s.state === "running") s.state = "stopped";
  if (summary.length) order.push({ n: -1, title: "Summary", state: summary.some((l) => /error/i.test(l)) ? "error" : "done", lines: summary });
  return order;
}

function StateIcon({ state }: { state: StepState }) {
  if (state === "running") return <Loader2 className="size-3.5 shrink-0 text-primary" />;
  if (state === "done") return <CheckCircle2 className="size-3.5 shrink-0 text-success" />;
  if (state === "cached") return <CheckCircle2 className="size-3.5 shrink-0 text-muted" />;
  if (state === "error") return <XCircle className="size-3.5 shrink-0 text-danger" />;
  if (state === "canceled") return <AlertTriangle className="size-3.5 shrink-0 text-warning" />;
  return <Circle className="size-3.5 shrink-0 text-muted" />;
}

/** A build log as collapsible steps; failed steps open by themselves. */
export function BuildSteps({ lines, live, className }: { lines: string[]; live: boolean; className?: string }) {
  const steps = useMemo(() => parseBuildLog(lines, live), [lines, live]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const ref = useRef<HTMLDivElement>(null);

  // Open failed steps automatically, and keep following new steps while live.
  useEffect(() => {
    const failed = steps.filter((s) => s.state === "error").map((s) => s.n);
    if (failed.length) setOpen((o) => (failed.every((n) => o.has(n)) ? o : new Set([...o, ...failed])));
  }, [steps]);
  useEffect(() => {
    if (live) ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [steps.length, live]);

  const toggle = (n: number) =>
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });

  if (!steps.length) return <div className={cn("p-3 text-[12px] text-muted", className)}>Loading build log…</div>;

  const cached = steps.filter((s) => s.state === "cached").length;
  // Where the time went: each finished step gets a bar against the slowest.
  const slowest = Math.max(0, ...steps.map((s) => s.seconds ?? 0));
  const total = steps.filter((s) => s.n >= 0).length;
  return (
    <div ref={ref} className={cn("min-h-0 overflow-auto", className)}>
      {cached > 0 && (
        <div className="border-b px-3 py-1.5 text-[11.5px] text-muted">
          <span className="font-medium text-primary">{cached}</span> of {total} steps reused from the build cache
        </div>
      )}
      {steps.map((s) => {
        const isOpen = open.has(s.n);
        const canOpen = s.lines.length > 0;
        return (
          <div key={s.n} className="border-b last:border-0">
            <button
              onClick={() => canOpen && toggle(s.n)}
              className={cn("flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px]", canOpen ? "hover:bg-surface-2" : "cursor-default")}
            >
              <ChevronRight className={cn("size-3 shrink-0 text-muted transition-transform", isOpen && "rotate-90", !canOpen && "invisible")} />
              <StateIcon state={s.state} />
              {s.n >= 0 && <span className="w-7 shrink-0 font-mono text-[11px] text-muted">#{s.n}</span>}
              <span className={cn("min-w-0 flex-1 truncate font-mono text-[12px]", s.state === "error" && "text-danger")} title={s.title}>
                {s.title}
              </span>
              {s.state === "cached" ? (
                <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-[10.5px] font-medium text-primary" title="Reused from the build cache">cached</span>
              ) : (
                <span className="flex shrink-0 items-center gap-2">
                  {s.seconds !== undefined && slowest >= 1 && (
                    <span className="hidden h-1 w-16 overflow-hidden rounded-full bg-surface-2 sm:block" title={`${Math.round((s.seconds / slowest) * 100)}% of the slowest step`}>
                      <span className="block h-full rounded-full bg-primary/60" style={{ width: `${Math.max(2, (s.seconds / slowest) * 100)}%` }} />
                    </span>
                  )}
                  <span className="w-12 text-right font-mono text-[11px] tabular-nums text-muted">
                    {s.seconds !== undefined ? `${s.seconds.toFixed(1)}s` : s.state === "running" ? "running" : ""}
                  </span>
                </span>
              )}
            </button>
            {isOpen && (
              <pre className="selectable mx-3 mb-2 max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-surface p-2.5 font-mono text-[11.5px] leading-relaxed text-fg/85">
                {s.lines.join("\n")}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
}
