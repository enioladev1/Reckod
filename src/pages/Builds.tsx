import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, CheckCircle2, FolderOpen, Hammer, Loader2, RefreshCw, Trash2, XCircle } from "@/components/icons";
import { Badge, Button, Dialog, DialogContent, Field, Input } from "@/components/ui";
import { CopyButton, Empty, Page, RuntimeGate } from "@/components/common";
import { BuildSteps } from "@/components/BuildLog";
import { core, docker, onKeyed, type BuildRecord } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { cn, timeAgo, uid } from "@/lib/utils";
import { useApp } from "@/store/app";

export default function Builds() {
  return (
    <RuntimeGate>
      <BuildsView />
    </RuntimeGate>
  );
}

const secsOf = (h: BuildRecord) => (h.completed_at ? (new Date(h.completed_at).getTime() - new Date(h.created_at).getTime()) / 1000 : null);
const duration = (s: number) => (s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);
const dayOf = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
};

function StatusIcon({ status, className }: { status: string; className?: string }) {
  const s = status.toLowerCase();
  if (s === "running") return <Loader2 className={cn("size-3.5 shrink-0 animate-spin text-primary", className)} />;
  if (s === "completed" || s === "ok") return <CheckCircle2 className={cn("size-3.5 shrink-0 text-success", className)} />;
  if (s === "canceled") return <AlertTriangle className={cn("size-3.5 shrink-0 text-warning", className)} />;
  return <XCircle className={cn("size-3.5 shrink-0 text-danger", className)} />;
}

function BuildsView() {
  const allTasks = useApp((s) => s.tasks);
  const tasks = useMemo(() => allTasks.filter((t) => t.id.startsWith("build-")), [allTasks]);
  const runTask = useApp((s) => s.runTask);
  const ask = useApp((s) => s.ask);
  const toast = useApp((s) => s.toast);
  const { busy, run } = useAction();
  const [current, setCurrent] = useState<string | null>(tasks[0]?.id ?? null);
  const tick = useApp((s) => s.tick);
  const [history, setHistory] = useState<BuildRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedLog, setPickedLog] = useState<string[]>([]);
  const [pickedState, setPickedState] = useState<{ status: string; error?: string } | null>(null);
  const [following, setFollowing] = useState(false);
  const [showBuild, setShowBuild] = useState(false);

  // BuildKit's own history: builds from the app, the CLI and Compose alike,
  // newest first. A build that appears while the page is open is opened.
  const known = useRef<Set<string> | null>(null);
  const loadHistory = () =>
    core
      .buildHistory()
      .then((h) => {
        h = [...h].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        setHistory(h);
        setLoaded(true);
        const seen = known.current;
        known.current = new Set(h.map((b) => b.ref));
        if (!seen) {
          // First look: show the latest build unless one from this page is open.
          if (h[0] && !useApp.getState().tasks.some((t) => t.id.startsWith("build-") && t.status === "running")) setPicked((p) => p ?? h[0].ref);
          return;
        }
        const fresh = h.find((b) => !seen.has(b.ref));
        if (fresh) {
          setCurrent(null);
          setPicked(fresh.ref);
        }
      })
      .catch(() => setLoaded(true));

  // The VM helper sees every build start: look at once, and again shortly
  // after in case BuildKit records it a moment later.
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const off = listen("build-activity", () => {
      loadHistory();
      timers.push(setTimeout(loadHistory, 700), setTimeout(loadHistory, 2000));
    });
    return () => {
      off.then((f) => f());
      timers.forEach(clearTimeout);
    };
  }, []);

  // Readable titles: Compose builds show the folder compose ran in (from the
  // project's containers) and the service; others the repo or folder name.
  const [meta, setMeta] = useState<Record<string, { project?: string; service?: string }>>({});
  const [dirs, setDirs] = useState<Record<string, string>>({});
  useEffect(() => {
    const ids = history.slice(0, 50).map((h) => h.ref.split("/").pop()!).filter((id) => !(id in meta));
    if (ids.length) core.buildMeta(ids).then((m) => setMeta((old) => ({ ...old, ...m }))).catch(() => {});
  }, [history]);
  useEffect(() => {
    docker
      .get<any[]>("/containers/json?all=1")
      .then((cs) => {
        const d: Record<string, string> = {};
        for (const c of cs) {
          const p = c.Labels?.["com.docker.compose.project"];
          const wd = c.Labels?.["com.docker.compose.project.working_dir"];
          if (p && wd) d[p] = wd.replace(/\/+$/, "").split("/").pop() || p;
        }
        setDirs(d);
      })
      .catch(() => {});
  }, [tick]);
  const titleOf = (h: BuildRecord) => {
    const m = meta[h.ref.split("/").pop()!];
    if (m?.project) return { title: dirs[m.project] ?? m.project, service: m.service };
    const n = (h.name || h.ref.split("/").pop() || "").replace(/\/+$/, "");
    return { title: n.split("/").pop()!.replace(/\.git$/, ""), service: undefined };
  };
  useEffect(() => {
    loadHistory();
  }, [tick, allTasks]);
  const anyRunning = history.some((h) => h.status === "Running");
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(loadHistory, 2000);
    return () => clearInterval(t);
  }, [anyRunning]);
  // Streams the picked build's log; live while the build runs.
  useEffect(() => {
    if (!picked) return;
    const id = picked.split("/").pop()!;
    setPickedLog([]);
    setPickedState(null);
    setFollowing(true);
    let buf: string[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const add = buf;
      buf = [];
      setPickedLog((l) => [...l, ...add].slice(-5000));
    };
    const offLine = onKeyed("build-log", id, (p) => {
      buf.push(p.line);
      if (!timer) timer = setTimeout(flush, 100);
    });
    const offEnd = onKeyed("build-log-end", id, () => {
      flush();
      setFollowing(false);
      core.buildInspect(id).then(setPickedState).catch(() => {});
      loadHistory();
    });
    core.buildLogsFollow(id).catch((e) => setPickedLog([String(e)]));
    return () => {
      offLine();
      offEnd();
      if (timer) clearTimeout(timer);
      core.buildLogsStop();
    };
  }, [picked]);

  const removeBuilds = async (refs: string[] | "all") => {
    const all = refs === "all";
    const ok = await ask({
      title: all ? "Delete all build records?" : "Delete this build record?",
      message: "Removes the build's log and details from the history. Images and build cache are kept.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    run("rm", async () => {
      if (picked && (all || refs.includes(picked))) setPicked(null);
      await core.buildRemove(all ? [] : refs.map((r) => r.split("/").pop()!), all);
      await loadHistory();
    });
  };

  const build = (b: { context: string; dockerfile: string; tag: string; noCache: boolean }) => {
    setShowBuild(false);
    const id = uid("build");
    setCurrent(id);
    setPicked(null);
    runTask(`Build ${b.tag || b.context.split("/").pop()}`, (t) => core.build(t, b.context, b.dockerfile || null, b.tag, b.noCache), id).then(
      (ok) => ok && toast(`Built ${b.tag || "image"}`, "success"),
    );
  };

  // History grouped by day, newest first.
  const days = useMemo(() => {
    const out: { day: string; items: BuildRecord[] }[] = [];
    for (const h of history.slice(0, 50)) {
      const day = dayOf(h.created_at);
      const last = out[out.length - 1];
      if (last?.day === day) last.items.push(h);
      else out.push({ day, items: [h] });
    }
    return out;
  }, [history]);
  const pickedRecord = history.find((x) => x.ref === picked);
  const sessionOnly = tasks.filter((t) => t.status !== "ok" || !picked);

  if (loaded && !history.length && !tasks.length)
    return (
      <Page title="Builds" actions={<Button size="sm" onClick={() => setShowBuild(true)}><Hammer /> Build image</Button>}>
        <Empty icon={Hammer} title="No builds yet">
          <div className="space-y-3">
            <p>Every build on Reckod shows here with its steps, timing and cache use: from this app, <span className="font-mono">docker build</span> and <span className="font-mono">docker compose build</span>.</p>
            <Button size="sm" onClick={() => setShowBuild(true)}><Hammer /> Build image</Button>
          </div>
        </Empty>
        <BuildDialog open={showBuild} onClose={() => setShowBuild(false)} onBuild={build} />
      </Page>
    );

  return (
    <Page
      title="Builds"
      subtitle={anyRunning ? "building…" : `${history.length} recent`}
      actions={
        <>
          <Button variant="ghost" size="icon" title="Refresh" onClick={loadHistory}><RefreshCw /></Button>
          {history.length > 0 && (
            <Button variant="ghost" size="sm" loading={busy === "rm"} disabled={anyRunning} onClick={() => removeBuilds("all")} title={anyRunning ? "Wait for running builds to finish" : "Delete every build record"}>
              <Trash2 /> Clear history
            </Button>
          )}
          <Button size="sm" onClick={() => setShowBuild(true)}><Hammer /> Build image</Button>
        </>
      }
    >
      <div className="grid h-full grid-cols-[minmax(260px,320px)_minmax(0,1fr)]">
        <aside className="min-w-0 overflow-auto border-r py-2">
          {sessionOnly.length > 0 && (
            <div className="mb-2 px-2">
              <div className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Started here</div>
              {sessionOnly.map((t) => (
                <button
                  key={t.id}
                  onClick={() => { setCurrent(t.id); setPicked(null); }}
                  className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] hover:bg-surface", !picked && current === t.id && "bg-primary-soft hover:bg-primary-soft")}
                >
                  <StatusIcon status={t.status === "ok" ? "completed" : t.status} />
                  <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  <span className="shrink-0 text-[11px] text-muted">{timeAgo(new Date(t.startedAt).toISOString())}</span>
                </button>
              ))}
            </div>
          )}
          {days.map((d) => (
            <div key={d.day} className="mb-2 px-2">
              <div className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted">{d.day}</div>
              {d.items.map((h) => {
                const t = titleOf(h);
                const secs = secsOf(h);
                const total = h.total_steps ?? 0;
                const done = h.completed_steps ?? 0;
                const running = h.status === "Running";
                return (
                  <div
                    key={h.ref}
                    role="button"
                    tabIndex={0}
                    onClick={() => setPicked(h.ref)}
                    onKeyDown={(e) => e.key === "Enter" && setPicked(h.ref)}
                    className={cn("group flex w-full cursor-default items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-surface", picked === h.ref && "bg-primary-soft hover:bg-primary-soft")}
                  >
                    <StatusIcon status={h.status} className="mt-0.5" />
                    <span className="min-w-0 flex-1" title={h.name}>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className={cn("truncate text-[12.5px] font-medium", picked === h.ref && "text-primary")}>{t.title}</span>
                        {t.service && <span className="shrink-0 rounded bg-surface-2 px-1 font-mono text-[10.5px] text-fg/80">{t.service}</span>}
                      </span>
                      {running ? (
                        <span className="mt-1 block h-1 overflow-hidden rounded-full bg-surface-2">
                          <span className="block h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${total ? (done / total) * 100 : 5}%` }} />
                        </span>
                      ) : (
                        <span className="block truncate text-[11px] text-muted">
                          {secs !== null ? duration(secs) : "—"}
                          {total ? ` · ${total} steps` : ""}
                          {h.cached_steps ? ` · ${Math.round((h.cached_steps / Math.max(1, total)) * 100)}% cached` : ""}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 shrink-0 text-[11px] text-muted group-hover:hidden">{new Date(h.created_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
                    {!running && (
                      <button
                        title="Delete build record"
                        className="hidden rounded p-0.5 text-muted hover:bg-danger/10 hover:text-danger group-hover:block"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeBuilds([h.ref]);
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </aside>

        <div className="flex min-h-0 min-w-0 flex-col">
          {picked ? (
            <>
              <BuildHeader
                title={pickedRecord ? titleOf(pickedRecord) : { title: "Build" }}
                record={pickedRecord}
                status={following ? "running" : pickedState?.status ?? pickedRecord?.status.toLowerCase() ?? ""}
                error={pickedState?.error}
                log={pickedLog}
              />
              <BuildSteps lines={pickedLog} live={following} className="flex-1" />
            </>
          ) : (
            <AppBuildLog taskId={current} />
          )}
        </div>
      </div>
      <BuildDialog open={showBuild} onClose={() => setShowBuild(false)} onBuild={build} />
    </Page>
  );
}

/** Title, outcome and the build's numbers: time, steps, cache reuse. */
function BuildHeader({ title, record, status, error, log }: { title: { title: string; service?: string }; record?: BuildRecord; status: string; error?: string; log: string[] }) {
  const running = status === "running";
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const secs = record ? (secsOf(record) ?? (running ? (now - new Date(record.created_at).getTime()) / 1000 : null)) : null;
  const total = record?.total_steps ?? 0;
  const cached = record?.cached_steps ?? 0;
  const label =
    running ? "Building" :
    status === "completed" ? "Completed" :
    status === "canceled" ? "Canceled" :
    status ? "Failed" : "";
  return (
    <div className="shrink-0 border-b px-5 py-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <StatusIcon status={status || "running"} className="size-4" />
        <h2 className="min-w-0 truncate text-[16px] font-semibold">{title.title}</h2>
        {title.service && <Badge className="shrink-0 font-mono">{title.service}</Badge>}
        <span className={cn("shrink-0 text-[12px]", status === "completed" ? "text-success" : running ? "text-primary" : status === "canceled" ? "text-warning" : "text-danger")}>{label}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1 text-[11.5px] text-muted">
          {record && <span title={new Date(record.created_at).toLocaleString()}>{timeAgo(record.created_at)}</span>}
          {log.length > 0 && <CopyButton text={log.join("\n")} label="Build log" />}
        </span>
      </div>
      {status === "canceled" && <p className="mt-1.5 text-[12px] text-muted">The client stopped it, for example with Ctrl-C or by stopping a compose run.</p>}
      {error && status !== "completed" && status !== "canceled" && <p className="selectable mt-1.5 break-all font-mono text-[11.5px] text-danger">{error}</p>}
      {record && (
        <div className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
          <Stat label={running ? "Elapsed" : "Took"} value={secs !== null ? duration(secs) : "—"} />
          <Stat label="Steps" value={total ? `${record.completed_steps ?? 0}/${total}` : "—"} />
          <Stat label="From cache" value={total ? `${Math.round((cached / total) * 100)}%` : "—"} hint={total ? `${cached} of ${total} steps reused` : undefined} />
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="text-[11px] text-muted">{label}</div>
      <div className="font-rounded text-[20px] font-semibold leading-tight tracking-tight tabular-nums">{value}</div>
    </div>
  );
}

/** A build started from this page, shown as steps like the others. */
function AppBuildLog({ taskId }: { taskId: string | null }) {
  const task = useApp((s) => s.tasks.find((t) => t.id === taskId));
  if (!task) return <Empty icon={Hammer} title="Pick a build">Its steps, timing and output show here.</Empty>;
  return (
    <>
      <div className="shrink-0 border-b px-5 py-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <StatusIcon status={task.status === "ok" ? "completed" : task.status} className="size-4" />
          <h2 className="min-w-0 truncate text-[16px] font-semibold">{task.title}</h2>
          {task.lines.length > 0 && <span className="ml-auto"><CopyButton text={task.lines.join("\n")} label="Build log" /></span>}
        </div>
        {task.error && <p className="selectable mt-1.5 break-all font-mono text-[11.5px] text-danger">{task.error}</p>}
      </div>
      <BuildSteps lines={task.lines} live={task.status === "running"} className="flex-1" />
    </>
  );
}

// ---- Build dialog ----------------------------------------------------------------

const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");

function BuildDialog({ open: isOpen, onClose, onBuild }: { open: boolean; onClose: () => void; onBuild: (b: { context: string; dockerfile: string; tag: string; noCache: boolean }) => void }) {
  const [context, setContext] = useState("");
  const [dockerfile, setDockerfile] = useState("");
  const [tag, setTag] = useState("");
  const [noCache, setNoCache] = useState(false);

  const ctx = context.trim();
  const t = tag.trim();
  // The image name (after any registry host, before :version) must be lowercase.
  const imageName = t.split("/").slice(-1)[0].split(":")[0];
  const problem = t && (/\s/.test(t) || !/^[a-z0-9]+([._-][a-z0-9]+)*$/.test(imageName)) ? "Use lowercase letters, digits and . _ - in the name, like myapp:1.0." : null;
  const df = dockerfile.trim();
  const cli = ["docker build", df && `-f ${tilde(df)}`, t && `-t ${t}`, noCache && "--no-cache", ctx ? tilde(ctx) : "<folder>"].filter(Boolean).join(" ");

  const pickFolder = async () => {
    const d = await open({ directory: true, defaultPath: ctx || undefined });
    if (typeof d === "string") {
      setContext(d);
      if (!t) setTag(`${(d.split("/").pop() ?? "app").toLowerCase().replace(/[^a-z0-9._-]/g, "-")}:latest`);
    }
  };
  const submit = () => {
    if (!ctx || problem) return;
    onBuild({ context: ctx, dockerfile: df, tag: t, noCache });
  };

  return (
    <Dialog open={isOpen} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Build an image"
        description="Builds the Dockerfile in a folder, like docker build. Steps and timing show as it runs."
        className="w-[560px]"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={submit} disabled={!ctx || !!problem}><Hammer /> Build</Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div>
            <div className="mb-1.5 text-[12px] font-medium">Folder</div>
            <button
              type="button"
              onClick={pickFolder}
              className={cn("flex w-full items-center gap-3 rounded-md border px-3 py-3 text-left transition-colors hover:border-primary/40", ctx ? "bg-bg" : "border-dashed")}
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-2"><FolderOpen className="size-4 text-primary" /></span>
              {ctx ? (
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium">{ctx.split("/").pop()}</span>
                  <span className="block truncate font-mono text-[11px] text-muted">{tilde(ctx)}</span>
                </span>
              ) : (
                <span>
                  <span className="block text-[13px] font-medium">Choose a folder…</span>
                  <span className="block text-[11.5px] text-muted">The project with the Dockerfile. Everything in it is sent to the build.</span>
                </span>
              )}
            </button>
          </div>
          <Field label="Tag" hint="Name the result so you can run or push it. Empty leaves it untagged.">
            <Input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="myapp:latest" spellCheck={false} />
          </Field>
          <Field label="Dockerfile (optional)" hint="Defaults to Dockerfile in the folder.">
            <div className="flex gap-1.5">
              <Input value={dockerfile} onChange={(e) => setDockerfile(e.target.value)} placeholder="Dockerfile" spellCheck={false} />
              <Button type="button" variant="secondary" size="icon" className="h-8 w-8 shrink-0" title="Choose file" onClick={async () => {
                const f = await open({ defaultPath: ctx || undefined });
                if (typeof f === "string") setDockerfile(f);
              }}><FolderOpen /></Button>
            </div>
          </Field>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md border bg-bg px-3 py-2.5">
            <input type="checkbox" className="mt-0.5 accent-primary" checked={noCache} onChange={(e) => setNoCache(e.target.checked)} />
            <span>
              <span className="block text-[12.5px] font-medium">Build from scratch</span>
              <span className="block text-[11.5px] text-muted">Ignore the build cache and run every step again. Slower.</span>
            </span>
          </label>
          {problem && <p className="text-[11.5px] text-danger">{problem}</p>}
          <div className="rounded-md border bg-bg p-3">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Same as</div>
            <div className="flex items-center gap-2 font-mono text-[11.5px]">
              <span className="selectable min-w-0 flex-1 break-all">{cli}</span>
              <CopyButton text={cli} label="Command" />
            </div>
          </div>
          <button type="submit" hidden />
        </form>
      </DialogContent>
    </Dialog>
  );
}
