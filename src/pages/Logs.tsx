import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Circle, Loader2, XCircle } from "@/components/icons";
import { Segmented } from "@/components/ui";
import { CopyButton, Page, TaskLog } from "@/components/common";
import { ImageLogo } from "@/components/ImageLogo";
import { cn, timeAgo } from "@/lib/utils";
import { useApp } from "@/store/app";

type View = "app" | "events" | "tasks";
type Kind = "all" | "container" | "image" | "volume" | "network";

const KIND_COLOR: Record<string, string> = {
  container: "bg-primary-soft text-primary",
  image: "bg-success/12 text-success",
  volume: "bg-warning/12 text-warning",
  network: "bg-surface-2 text-fg/80",
};
const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default function Logs() {
  const [view, setView] = useState<View>("app");
  const appLog = useApp((s) => s.appLog);
  const events = useApp((s) => s.events);
  const tasks = useApp((s) => s.tasks);
  const [search, setSearch] = useState("");
  const errors = appLog.filter((l) => l.level === "error").length;

  return (
    <Page
      title="Logs"
      search={view === "tasks" ? undefined : search}
      onSearch={view === "tasks" ? undefined : setSearch}
      actions={
        <Segmented<View>
          value={view}
          onChange={setView}
          options={[
            { value: "app", label: "Reckod", count: errors || undefined },
            { value: "events", label: "Docker events", count: events.length },
            { value: "tasks", label: "Tasks", count: tasks.length },
          ]}
        />
      }
    >
      {view === "app" && <AppLog search={search} />}
      {view === "events" && <Events search={search} />}
      {view === "tasks" && <Tasks />}
    </Page>
  );
}

/** Reckod's own log: the VM, the engine, local domains, setup. */
function AppLog({ search }: { search: string }) {
  const appLog = useApp((s) => s.appLog);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [follow, setFollow] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  const q = search.toLowerCase();
  const lines = appLog.filter((l) => (!onlyErrors || l.level === "error") && (!q || l.message.toLowerCase().includes(q)));
  const errors = appLog.filter((l) => l.level === "error").length;

  useEffect(() => {
    if (follow) ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [lines.length, follow]);

  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        <Segmented<"all" | "errors">
          value={onlyErrors ? "errors" : "all"}
          onChange={(v) => setOnlyErrors(v === "errors")}
          options={[{ value: "all", label: "Everything", count: appLog.length }, { value: "errors", label: "Errors", count: errors }]}
        />
        <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-muted">
          <input type="checkbox" className="accent-primary" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow
        </label>
        <span className="ml-auto flex items-center gap-1 text-[12px] text-muted">
          Copy {lines.length === appLog.length ? "all" : "shown"} <CopyButton text={lines.map((l) => `${new Date(l.ts).toISOString()} ${l.level.toUpperCase()} ${l.message}`).join("\n")} label="Log" />
        </span>
      </Toolbar>
      <div
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          if (atEnd !== follow) setFollow(atEnd);
        }}
        className="selectable min-h-0 flex-1 overflow-auto bg-bg py-2 font-mono text-[11.5px] leading-relaxed"
      >
        {lines.map((l, i) => (
          <div key={i} className={cn("flex gap-3 border-l-2 px-4", l.level === "error" ? "border-danger bg-danger/5 text-danger" : "border-transparent text-fg/85")}>
            <span className="shrink-0 text-muted">{time(l.ts)}</span>
            <span className="min-w-0 whitespace-pre-wrap break-all">{l.message}</span>
          </div>
        ))}
        {!lines.length && <div className="px-4 py-2 text-muted">{appLog.length ? "No lines match." : "Nothing logged yet."}</div>}
      </div>
    </div>
  );
}

/** What the engine reports as it happens: containers, images, volumes, networks. */
function Events({ search }: { search: string }) {
  const events = useApp((s) => s.events);
  const [kind, setKind] = useState<Kind>("all");
  const q = search.toLowerCase();
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const e of events) c[e.Type] = (c[e.Type] ?? 0) + 1;
    return c;
  }, [events]);
  const shown = events.filter(
    (e) => (kind === "all" || e.Type === kind) && (!q || `${e.Type} ${e.Action} ${e.Actor?.Attributes?.name ?? ""} ${e.Actor?.Attributes?.image ?? ""}`.toLowerCase().includes(q)),
  );

  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        <Segmented<Kind>
          value={kind}
          onChange={setKind}
          options={[
            { value: "all", label: "All", count: events.length },
            { value: "container", label: "Containers", count: counts.container ?? 0 },
            { value: "image", label: "Images", count: counts.image ?? 0 },
            { value: "volume", label: "Volumes", count: counts.volume ?? 0 },
            { value: "network", label: "Networks", count: counts.network ?? 0 },
          ]}
        />
        <span className="ml-auto text-[12px] text-muted">Live from the engine · newest first</span>
      </Toolbar>
      <div className="selectable min-h-0 flex-1 overflow-auto">
        {shown.map((e, i) => {
          const a = e.Actor?.Attributes ?? {};
          const name = a.name ?? e.Actor?.ID?.slice(0, 12);
          const image = e.Type === "container" ? a.image : e.Type === "image" ? a.name : undefined;
          return (
            <div key={i} className="flex items-center gap-3 border-b border-line/60 px-5 py-1.5 text-[12px]">
              <span className="w-[68px] shrink-0 font-mono text-[11px] text-muted">{time((e.timeNano ?? e.time * 1e9) / 1e6)}</span>
              <span className={cn("w-[72px] shrink-0 rounded px-1.5 py-0.5 text-center text-[10.5px] font-medium", KIND_COLOR[e.Type] ?? "bg-surface-2 text-muted")}>{e.Type}</span>
              <span className={cn("w-28 shrink-0 truncate font-mono text-[11.5px]", /die|kill|oom|destroy|delete|remove/.test(e.Action) && "text-danger", /start|create|pull/.test(e.Action) && "text-success")}>{e.Action}</span>
              {image ? <ImageLogo reference={image} size={18} /> : <span className="w-[18px] shrink-0" />}
              <span className="min-w-0 truncate">{name}</span>
              {e.Type === "container" && a.image && <span className="min-w-0 truncate font-mono text-[11px] text-muted">{a.image}</span>}
            </div>
          );
        })}
        {!shown.length && (
          <div className="p-5 text-[12.5px] text-muted">{events.length ? "No events match." : "Engine events show here as they happen: start a container or pull an image to see some."}</div>
        )}
      </div>
    </div>
  );
}

/** Output of everything Reckod ran: VM start, setup, builds, compose, imports. */
function Tasks() {
  const tasks = useApp((s) => s.tasks);
  const list = [
    ...tasks.filter((t) => t.id !== "runtime" && t.id !== "setup"),
    { id: "runtime", title: "Engine (VM)", status: tasks.find((t) => t.id === "runtime")?.status, startedAt: tasks.find((t) => t.id === "runtime")?.startedAt },
    { id: "setup", title: "Setup", status: tasks.find((t) => t.id === "setup")?.status, startedAt: tasks.find((t) => t.id === "setup")?.startedAt },
  ];
  const [task, setTask] = useState<string>(list[0].id);
  return (
    <div className="grid h-full grid-cols-[270px_minmax(0,1fr)]">
      <aside className="space-y-0.5 overflow-auto border-r p-2">
        {list.map((t) => (
          <button
            key={t.id}
            onClick={() => setTask(t.id)}
            className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] hover:bg-surface", task === t.id && "bg-primary-soft hover:bg-primary-soft")}
          >
            {t.status === "running" ? <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" /> : t.status === "ok" ? <CheckCircle2 className="size-3.5 shrink-0 text-success" /> : t.status === "error" ? <XCircle className="size-3.5 shrink-0 text-danger" /> : <Circle className="size-3.5 shrink-0 text-muted" />}
            <span className={cn("min-w-0 flex-1 truncate", task === t.id && "text-primary")}>{t.title}</span>
            {t.startedAt && <span className="shrink-0 text-[11px] text-muted">{timeAgo(new Date(t.startedAt).toISOString())}</span>}
          </button>
        ))}
      </aside>
      <div className="min-h-0 p-4">
        <TaskLog taskId={task} className="h-full" emptyText="Nothing ran yet in this session." />
      </div>
    </div>
  );
}

function Toolbar({ children }: { children: React.ReactNode }) {
  return <div className="flex shrink-0 flex-wrap items-center gap-3 border-b px-5 py-2">{children}</div>;
}
