import { Component, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { Box, CheckCircle2, Copy, Info, Loader2, Play, Search, XCircle } from "@/components/icons";
import { Button, Dialog, DialogContent, Input } from "@/components/ui";
import { core, openStream } from "@/lib/api";
import { cn, copy, uid } from "@/lib/utils";
import { useApp } from "@/store/app";

// ---- Page chrome -------------------------------------------------------------

export function Page({ title, subtitle, actions, children, search, onSearch }: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  search?: string;
  onSearch?: (v: string) => void;
}) {
  return (
    <div className="flex h-full min-w-0 flex-col">
      <header data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-3 border-b px-5">
        <div data-tauri-drag-region className="min-w-0 flex-1">
          <h1 data-tauri-drag-region className="truncate text-[15px] font-semibold">
            {title}
            {subtitle && <span className="ml-2 text-[12px] font-normal text-muted">{subtitle}</span>}
          </h1>
        </div>
        {onSearch && (
          <div className="relative w-56">
            <Search className="absolute left-2.5 top-2 size-3.5 text-muted" />
            <Input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Search…" className="h-7 pl-8" />
          </div>
        )}
        <div className="flex items-center gap-2">{actions}</div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}

export function StatusDot({ state, className }: { state: string; className?: string }) {
  const color =
    state === "running" ? "bg-success" :
    state === "paused" || state === "starting" || state === "stopping" || state === "restarting" ? "bg-warning" :
    state === "error" || state === "dead" ? "bg-danger" : "bg-muted/50";
  const pulse = ["starting", "stopping", "restarting"].includes(state);
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", color, pulse && "animate-pulse", className)} />;
}

export function Empty({ icon: Icon = Box, title, children }: { icon?: typeof Box; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center">
      <div className="mb-3 rounded-lg border bg-surface p-3">
        <Icon className="size-5 text-muted" />
      </div>
      <p className="text-[13px] font-medium">{title}</p>
      {children && <div className="mt-1 max-w-sm text-[12px] text-muted">{children}</div>}
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="m-4 flex items-start gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] text-danger">
      <XCircle className="mt-0.5 size-3.5 shrink-0" />
      <span className="selectable">{error}</span>
    </div>
  );
}

export function Note({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-start gap-2 rounded-md border bg-primary-soft px-3 py-2 text-[12px] text-fg/90", className)}>
      <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
      <div>{children}</div>
    </div>
  );
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const toast = useApp((s) => s.toast);
  return (
    <button
      title="Copy"
      onClick={(e) => {
        e.stopPropagation();
        copy(text).then(() => toast(`${label ?? "Value"} copied`, "success"));
      }}
      className="rounded p-0.5 text-muted hover:text-primary"
    >
      <Copy className="size-3" />
    </button>
  );
}

/** Wraps a page that needs the engine; offers to start it otherwise. */
export function RuntimeGate({ children }: { children: ReactNode }) {
  const runtime = useApp((s) => s.runtime);
  const setShowSetup = useApp((s) => s.setShowSetup);
  const runTask = useApp((s) => s.runTask);
  if (runtime?.state === "running") return <>{children}</>;
  const busy = runtime?.state === "starting" || runtime?.state === "stopping";
  const needsSetup = runtime?.state === "not-installed" || runtime?.state === "not-created";
  return (
    <div className="flex h-full flex-col items-center justify-center p-8 text-center">
      <div className="mb-4 rounded-xl border bg-surface p-4">
        {busy ? <Loader2 className="size-6 animate-spin text-primary" /> : <Box className="size-6 text-muted" />}
      </div>
      <h2 className="text-[15px] font-semibold">
        {busy ? `Docker runtime is ${runtime?.state}…` : needsSetup ? "Docker runtime is not set up" : "Docker runtime is not running"}
      </h2>
      <p className="mt-1 max-w-md text-[12px] text-muted">
        {runtime?.state === "error" ? runtime.message : needsSetup ? "Run the setup to install the components and create the Linux VM." : "Start the runtime to manage containers, images and more."}
      </p>
      {!busy && (
        <Button
          className="mt-4"
          onClick={() => (needsSetup ? setShowSetup(true) : runTask("Start runtime", () => core.start(), "runtime"))}
        >
          <Play /> {needsSetup ? "Open setup" : "Start runtime"}
        </Button>
      )}
    </div>
  );
}

// ---- Task output ---------------------------------------------------------------

export function TaskLog({ taskId, className, emptyText = "No output yet." }: { taskId: string; className?: string; emptyText?: string }) {
  const task = useApp((s) => s.tasks.find((t) => t.id === taskId));
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [task?.lines.length]);
  return (
    <div className={cn("flex min-h-0 flex-col rounded-md border bg-bg", className)}>
      {task && (
        <div className="flex items-center gap-2 border-b px-3 py-1.5 text-[12px]">
          {task.status === "running" && <Loader2 className="size-3.5 animate-spin text-primary" />}
          {task.status === "ok" && <CheckCircle2 className="size-3.5 text-success" />}
          {task.status === "error" && <XCircle className="size-3.5 text-danger" />}
          <span className="font-medium">{task.title}</span>
          {task.error && <span className="truncate text-danger">— {task.error}</span>}
        </div>
      )}
      <pre ref={ref} className="selectable min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-[11.5px] leading-relaxed text-fg/85">
        {task?.lines.length ? task.lines.join("\n") : <span className="text-muted">{emptyText}</span>}
      </pre>
    </div>
  );
}

// ---- Streaming logs ------------------------------------------------------------

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function LogView({ path, tty, className }: { path: string; tty?: boolean; className?: string }) {
  const [lines, setLines] = useState<{ stream: string; text: string }[]>([]);
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState("");
  const [ended, setEnded] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLines([]);
    setEnded(null);
    let pending: { stream: string; text: string }[] = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      const batch = pending;
      pending = [];
      setLines((prev) => [...prev, ...batch].slice(-5000));
    };
    const close = openStream(uid("logs"), { path, kind: tty ? "raw" : "logs" }, (items) => {
      for (const it of items) {
        for (const t of String(it.text).replace(ANSI, "").split("\n")) if (t) pending.push({ stream: it.stream, text: t });
      }
      if (!raf) raf = requestAnimationFrame(flush);
    }, (err) => setEnded(err ?? "Stream ended"));
    return () => {
      close();
      cancelAnimationFrame(raf);
    };
  }, [path, tty]);

  useEffect(() => {
    if (follow) ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [lines, follow]);

  const shown = useMemo(() => (filter ? lines.filter((l) => l.text.toLowerCase().includes(filter.toLowerCase())) : lines), [lines, filter]);

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter logs…" className="h-7 max-w-xs" />
        <label className="flex items-center gap-1.5 text-[12px] text-muted">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-primary" /> Follow
        </label>
        <Button size="sm" variant="ghost" onClick={() => setLines([])}>Clear</Button>
        <span className="ml-auto text-[11px] text-muted">{ended ? ended : "Live"} · {lines.length} lines</span>
      </div>
      <div ref={ref} className="selectable min-h-0 flex-1 overflow-auto bg-bg p-3 font-mono text-[11.5px] leading-relaxed">
        {shown.length === 0 && <span className="text-muted">No log output.</span>}
        {shown.map((l, i) => (
          <div key={i} className={cn("whitespace-pre-wrap break-all", l.stream === "stderr" ? "text-danger/90" : "text-fg/85")}>{l.text}</div>
        ))}
      </div>
    </div>
  );
}

// ---- Chart -------------------------------------------------------------------

/** Lightweight SVG area chart (no chart library, to keep the bundle small). */
export function AreaChart({ values, max, height = 72, format }: { values: number[]; max?: number; height?: number; format?: (v: number) => string }) {
  const w = 300;
  const top = Math.max(max ?? 0, ...values, 1);
  const pts = values.map((v, i) => [values.length < 2 ? w : (i / (values.length - 1)) * w, height - (v / top) * (height - 4) - 2]);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${w} ${height}`}
        preserveAspectRatio="none"
        className="block w-full"
        style={{ height }}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const i = Math.round(((e.clientX - r.left) / r.width) * (values.length - 1));
          setHover(Math.min(values.length - 1, Math.max(0, i)));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1="0" x2={w} y1={height * f} y2={height * f} stroke="rgb(var(--border))" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
        ))}
        {pts.length > 1 && (
          <>
            <path d={`${line} L${w},${height} L0,${height} Z`} fill="rgb(var(--primary))" opacity="0.12" />
            <path d={line} fill="none" stroke="rgb(var(--primary))" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
          </>
        )}
        {hover !== null && pts[hover] && (
          <line x1={pts[hover][0]} x2={pts[hover][0]} y1="0" y2={height} stroke="rgb(var(--muted))" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      {hover !== null && values[hover] !== undefined && (
        <div className="pointer-events-none absolute right-1 top-1 rounded border bg-surface px-1.5 py-0.5 font-mono text-[11px]">
          {format ? format(values[hover]) : values[hover].toFixed(1)}
        </div>
      )}
    </div>
  );
}

// ---- JSON --------------------------------------------------------------------

export function JsonView({ value, className }: { value: unknown; className?: string }) {
  return (
    <pre className={cn("selectable overflow-auto rounded-md border bg-bg p-3 font-mono text-[11.5px] leading-relaxed text-fg/85", className)}>
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

// ---- Key/value list ----------------------------------------------------------

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-2 text-[12.5px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="selectable min-w-0 break-all">{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---- Global dialogs ----------------------------------------------------------

export function ConfirmDialog() {
  const confirm = useApp((s) => s.confirm);
  const close = useApp((s) => s.closeConfirm);
  return (
    <Dialog open={!!confirm} onOpenChange={(o) => !o && close(false)}>
      {confirm && (
        <DialogContent
          title={confirm.title}
          className="w-[420px]"
          footer={
            <>
              <Button variant="ghost" onClick={() => close(false)}>Cancel</Button>
              <Button variant={confirm.danger ? "danger" : "default"} onClick={() => close(true)} autoFocus>
                {confirm.confirmLabel ?? "Confirm"}
              </Button>
            </>
          }
        >
          <p className="text-[13px] leading-relaxed text-fg/90">{confirm.message}</p>
        </DialogContent>
      )}
    </Dialog>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-80 flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="pointer-events-auto flex items-start gap-2 rounded-md border bg-surface px-3 py-2.5 text-[12.5px] shadow-lg shadow-black/30">
          {t.kind === "success" && <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />}
          {t.kind === "error" && <XCircle className="mt-0.5 size-3.5 shrink-0 text-danger" />}
          {t.kind === "info" && <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />}
          <span className="selectable break-words">{t.message}</span>
        </div>
      ))}
    </div>
  );
}

// ---- Table -------------------------------------------------------------------

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <table className="w-full border-collapse text-[12.5px]">
      <thead className="sticky top-0 z-10 bg-bg">
        <tr className="border-b text-left text-[11px] uppercase tracking-wide text-muted">
          {head.map((h, i) => (
            <th key={i} className="h-8 px-3 font-medium first:pl-5 last:pr-5">{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

export function Row({ children, onClick, selected }: { children: ReactNode; onClick?: () => void; selected?: boolean }) {
  return (
    <tr
      onClick={onClick}
      className={cn("group h-10 border-b border-line/60 hover:bg-surface", onClick && "cursor-pointer", selected && "bg-primary-soft hover:bg-primary-soft")}
    >
      {children}
    </tr>
  );
}

export function Cell({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cn("px-3 first:pl-5 last:pr-5", className)}>{children}</td>;
}

export function RowActions({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-0.5 opacity-60 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
      {children}
    </div>
  );
}

// ---- Error boundary ----------------------------------------------------------

/** Keeps a crash in one page from blanking the whole window. */
export class PageErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <XCircle className="size-6 text-danger" />
        <p className="text-[13px] font-medium">This page hit an error</p>
        <pre className="selectable max-w-xl whitespace-pre-wrap break-all text-[11.5px] text-muted">{String(this.state.error.message || this.state.error)}</pre>
        <Button variant="secondary" size="sm" onClick={() => this.setState({ error: null })}>Try again</Button>
      </div>
    );
  }
}
