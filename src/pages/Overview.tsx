import { useEffect, useState, type ReactNode } from "react";
import { Container as ContainerIcon, Download, FileCode2, Hammer, Layers, Play, Plus, RotateCw, Square, SquareTerminal } from "@/components/icons";
import { Button, Card } from "@/components/ui";
import { AreaChart, StatusDot, Page } from "@/components/common";
import { LocalLink, LogoWithState, PortLinks } from "@/pages/Containers";
import { containerName, core, type ContainerSummary } from "@/lib/api";
import { useDocker } from "@/lib/hooks";
import { cn, formatBytes } from "@/lib/utils";
import { useApp, type Page as PageId } from "@/store/app";

const SAMPLES = 60;
const GIB = 1024 ** 3;

export default function Overview() {
  const runtime = useApp((s) => s.runtime);
  const runTask = useApp((s) => s.runTask);
  const ask = useApp((s) => s.ask);
  const state = runtime?.state ?? "stopped";
  const running = state === "running";
  const busy = state === "starting" || state === "stopping";

  const info = useDocker<any>("/info", null);
  const version = useDocker<any>("/version", null);
  const df = useDocker<any>("/system/df", null);
  const nets = useDocker<any[]>("/networks", []);
  const live = useDocker<ContainerSummary[]>("/containers/json", []);
  const [cpu, setCpu] = useState<number[]>([]);
  const [mem, setMem] = useState<number[]>([]);
  const [appMem, setAppMem] = useState(0);
  const [disk, setDisk] = useState<number | null>(null);

  // Host-side usage of the VM, sampled only while this page is open.
  useEffect(() => {
    let alive = true;
    const sample = async () => {
      const m = await core.metrics();
      if (!alive) return;
      setCpu((v) => [...v, m.vmCpu].slice(-SAMPLES));
      setMem((v) => [...v, m.vmRss].slice(-SAMPLES));
      setAppMem(m.appRss);
      const d = await core.disk().catch(() => null);
      if (alive) setDisk(d ? d.used : null);
    };
    sample();
    const t = setInterval(sample, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const i = running ? info.data : null;
  const restart = () => runTask("Restart runtime", () => core.restart(), "runtime");
  const stop = async () => {
    if (await ask({ title: "Stop the engine?", message: "Running containers stop and the VM shuts down. Containers with a restart policy come back on the next start.", confirmLabel: "Stop engine", danger: true }))
      runTask("Stop runtime", () => core.stop(), "runtime");
  };
  const start = () => runTask("Start runtime", () => core.start(), "runtime");

  return (
    <Page
      title="Overview"
      actions={
        running ? (
          <>
            <Button variant="secondary" size="sm" disabled={busy} onClick={restart}><RotateCw /> Restart</Button>
            <Button variant="secondary" size="sm" disabled={busy} onClick={stop}><Square /> Stop</Button>
          </>
        ) : null
      }
    >
      <div className="mx-auto max-w-[1180px] space-y-4 p-5">
        <EnginePanel
          state={state}
          message={runtime?.message}
          engine={running && version.data?.Version ? `Docker Engine ${version.data.Version}` : null}
          os={i?.OperatingSystem}
          kernel={i?.KernelVersion}
          cores={i?.NCPU}
          limit={i?.MemTotal}
          cpu={cpu}
          mem={mem}
          appMem={appMem}
          busy={busy}
          onStart={start}
        />

        {running ? (
          <>
            <Ledger info={i} networks={nets.data.length} />
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
              <RunningNow containers={live.data} />
              <DiskPanel df={df.data} disk={disk} />
            </div>
            <Shortcuts />
          </>
        ) : (
          !busy && (
            <p className="px-1 text-[12.5px] text-muted">
              Start the engine to run containers. It boots in a few seconds and only uses the memory your containers need.
            </p>
          )
        )}
      </div>
    </Page>
  );
}

// ---- Engine panel ---------------------------------------------------------

function EnginePanel(p: {
  state: string;
  message?: string;
  engine: string | null;
  os?: string;
  kernel?: string;
  cores?: number;
  limit?: number;
  cpu: number[];
  mem: number[];
  appMem: number;
  busy: boolean;
  onStart: () => void;
}) {
  const running = p.state === "running";
  const headline =
    p.state === "running" ? "Engine running" :
    p.state === "starting" ? "Starting engine" :
    p.state === "stopping" ? "Stopping engine" :
    p.state === "error" ? "Engine stopped with an error" :
    p.state === "not-installed" ? "Setup needed" : "Engine stopped";
  const facts = running ? [p.engine, p.os, p.kernel && `Linux ${p.kernel.split("-")[0]}`].filter(Boolean).join("  ·  ") : p.message || "Apple Virtualization.framework";
  const cpuNow = p.cpu[p.cpu.length - 1] ?? 0;
  const memNow = p.mem[p.mem.length - 1] ?? 0;

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-3 border-b px-5 py-3.5">
        <StatusDot state={p.state} className="size-2.5" />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold">{headline}</div>
          <div className="selectable truncate text-[11.5px] text-muted">{facts}</div>
        </div>
        {!running && (
          <Button size="sm" disabled={p.busy || p.state === "not-installed"} loading={p.busy} onClick={p.onStart}>
            <Play /> Start engine
          </Button>
        )}
      </div>

      <div className={cn("grid md:grid-cols-2", !running && "opacity-40")}>
        <div className="space-y-3 p-5 md:border-r">
          <MeterHead label="CPU" value={running ? (cpuNow / 100).toFixed(1) : "0"} unit={`of ${p.cores ?? "–"} cores`} />
          <CoreCells used={running ? cpuNow / 100 : 0} cores={p.cores ?? 0} />
          <AreaChart values={p.cpu} max={(p.cores ?? 1) * 100} height={40} format={(v) => `${(v / 100).toFixed(2)} cores`} />
        </div>
        <div className="space-y-3 p-5">
          <MeterHead label="Memory on this Mac" value={running ? formatGb(memNow) : "0"} unit={p.limit ? `of ${formatGb(p.limit)} GB limit` : "GB"} />
          <MemoryRuler used={running ? memNow : 0} limit={p.limit ?? 0} />
          <AreaChart values={p.mem} max={p.limit} height={40} format={(v) => formatBytes(v)} />
          <div className="text-[11px] text-muted">
            The limit is a ceiling, not a reservation: the VM takes memory only as containers use it. Reckod itself: {formatBytes(p.appMem)}.
          </div>
        </div>
      </div>
    </Card>
  );
}

function MeterHead({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[12px] font-medium text-muted">{label}</span>
      <span className="flex items-baseline gap-1.5">
        <span className="font-rounded text-[28px] font-semibold leading-none tracking-tight tabular-nums">{value}</span>
        <span className="text-[12px] text-muted">{unit}</span>
      </span>
    </div>
  );
}

/** One cell per virtual CPU, each filled by how much of a core is in use. */
function CoreCells({ used, cores }: { used: number; cores: number }) {
  const n = Math.max(1, Math.min(cores || 1, 32));
  return (
    <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(n, 16)}, minmax(0, 1fr))` }} role="img" aria-label={`${used.toFixed(1)} of ${cores} cores in use`}>
      {Array.from({ length: n }, (_, k) => {
        const fill = Math.max(0, Math.min(1, used - k));
        return (
          <div key={k} className="relative h-8 overflow-hidden rounded-md border bg-surface-2">
            <div
              className="absolute inset-y-0 left-0 bg-primary/80 transition-[width] duration-700 ease-out motion-reduce:transition-none"
              style={{ width: `${fill * 100}%` }}
            />
            <span className="absolute bottom-0.5 right-1.5 font-mono text-[9.5px] text-muted">{k + 1}</span>
          </div>
        );
      })}
    </div>
  );
}

/** The VM's footprint on a ruler marked in GB, up to the memory limit. */
function MemoryRuler({ used, limit }: { used: number; limit: number }) {
  const gb = Math.max(1, Math.round(limit / GIB));
  const step = gb <= 16 ? 1 : gb <= 32 ? 2 : 4;
  const ticks = Array.from({ length: Math.floor(gb / step) + 1 }, (_, k) => k * step);
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div>
      <div className="relative h-8 overflow-hidden rounded-md border bg-surface-2">
        <div className="absolute inset-y-0 left-0 bg-primary/80 transition-[width] duration-700 ease-out motion-reduce:transition-none" style={{ width: `${pct}%` }} />
        {ticks.slice(1, -1).map((t) => (
          <span key={t} className="absolute inset-y-0 w-px bg-bg/60" style={{ left: `${(t / gb) * 100}%` }} />
        ))}
      </div>
      <div className="relative mt-1 h-3 font-mono text-[9.5px] text-muted">
        {ticks.map((t, k) => (
          <span
            key={t}
            className={cn("absolute", k === 0 ? "" : k === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2")}
            style={{ left: `${(t / gb) * 100}%` }}
          >
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

const formatGb = (b: number) => (b / GIB).toFixed(b >= 10 * GIB ? 0 : 1);

// ---- What's here ------------------------------------------------------------

/** The engine's contents in one line; every figure opens its page. */
function Ledger({ info, networks }: { info: any; networks: number }) {
  const go = useApp((s) => s.go);
  const swarm = info?.Swarm?.LocalNodeState === "active";
  const items: { page: PageId; text: ReactNode }[] = [
    { page: "containers", text: <><Fig>{info?.ContainersRunning ?? 0}</Fig> of <Fig>{info?.Containers ?? 0}</Fig> containers running</> },
    { page: "images", text: <><Fig>{info?.Images ?? 0}</Fig> images</> },
    { page: "networks", text: <><Fig>{networks}</Fig> networks</> },
    { page: "swarm", text: swarm ? <>Swarm: <Fig>{info?.Swarm?.Nodes ?? 1}</Fig> node{(info?.Swarm?.Nodes ?? 1) > 1 ? "s" : ""}</> : <>Swarm off</> },
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-1 px-1 text-[12.5px] text-muted">
      {items.map((it, k) => (
        <span key={it.page} className="flex items-center gap-1">
          {k > 0 && <span className="px-1 text-line">·</span>}
          <button onClick={() => go(it.page)} className="rounded px-1 py-0.5 hover:bg-surface-2 hover:text-fg">{it.text}</button>
        </span>
      ))}
    </div>
  );
}

const Fig = ({ children }: { children: ReactNode }) => <span className="font-semibold text-fg tabular-nums">{children}</span>;

function RunningNow({ containers }: { containers: ContainerSummary[] }) {
  const go = useApp((s) => s.go);
  const list = [...containers].sort((a, b) => b.Created - a.Created);
  const shown = list.slice(0, 8);
  return (
    <Card className="min-w-0">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <span className="text-[12.5px] font-semibold">Running now</span>
        <button onClick={() => go("containers")} className="text-[12px] text-primary hover:underline">All containers</button>
      </div>
      {shown.length === 0 ? (
        <div className="flex flex-col items-start gap-2 px-4 py-6 text-[12.5px] text-muted">
          Nothing is running.
          <Button size="sm" variant="secondary" onClick={() => go("containers", "create")}><Plus /> New container</Button>
        </div>
      ) : (
        <ul>
          {shown.map((c) => {
            const project = c.Labels?.["com.docker.compose.project"];
            const service = c.Labels?.["com.docker.compose.service"];
            return (
              <li key={c.Id} className="flex min-w-0 items-center gap-3 border-b px-4 py-2.5 last:border-0 hover:bg-surface-2/60">
                <LogoWithState image={c.Image} state={c.State} size={28} />
                <button onClick={() => go("containers", `select:${c.Id}`)} className="min-w-0 flex-1 text-left">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[12.5px] font-medium">{containerName(c)}</span>
                    {project && <span className="shrink-0 rounded bg-surface-2 px-1.5 font-mono text-[10.5px] text-muted">{service ? `${project}/${service}` : project}</span>}
                  </div>
                  <div className="truncate text-[11px] text-muted">{c.Image} · {c.Status}</div>
                </button>
                <div className="hidden min-w-0 max-w-[45%] flex-col items-end gap-1 sm:flex">
                  <PortLinks ports={c.Ports} />
                  <LocalLink c={c} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {list.length > shown.length && (
        <button onClick={() => go("containers")} className="w-full border-t px-4 py-2 text-left text-[12px] text-muted hover:text-fg">
          {list.length - shown.length} more running
        </button>
      )}
    </Card>
  );
}

/** What Docker's data is made of, and what the disk image takes on the Mac. */
function DiskPanel({ df, disk }: { df: any; disk: number | null }) {
  const go = useApp((s) => s.go);
  const sum = (xs: any[] | undefined, f: (x: any) => number) => (xs ?? []).reduce((a, x) => a + Math.max(0, f(x) || 0), 0);
  const parts = [
    { label: "Images", value: df?.LayersSize ?? 0, color: "bg-primary" },
    { label: "Volumes", value: sum(df?.Volumes, (v) => v.UsageData?.Size), color: "bg-success" },
    { label: "Build cache", value: sum(df?.BuildCache, (b) => b.Size), color: "bg-warning" },
    { label: "Containers", value: sum(df?.Containers, (c) => c.SizeRw), color: "bg-muted" },
  ];
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <Card className="flex flex-col">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <span className="text-[12.5px] font-semibold">Disk</span>
        <button onClick={() => go("storage")} className="text-[12px] text-primary hover:underline">Free up space</button>
      </div>
      <div className="space-y-3 p-4">
        <div className="flex items-baseline gap-1.5">
          <span className="font-rounded text-[24px] font-semibold leading-none tracking-tight tabular-nums">{disk === null ? "–" : formatBytes(disk)}</span>
          <span className="text-[12px] text-muted">on this Mac</span>
        </div>
        <div className="flex h-2 overflow-hidden rounded-full bg-surface-2">
          {total > 0 && parts.map((p) => <div key={p.label} className={p.color} style={{ width: `${(p.value / total) * 100}%` }} title={`${p.label}: ${formatBytes(p.value)}`} />)}
        </div>
        <dl className="space-y-1.5 text-[12px]">
          {parts.map((p) => (
            <div key={p.label} className="flex items-center gap-2">
              <span className={cn("size-2 rounded-sm", p.color)} />
              <dt className="flex-1 text-muted">{p.label}</dt>
              <dd className="font-mono text-[11.5px] tabular-nums">{df ? formatBytes(p.value) : "–"}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Card>
  );
}

function Shortcuts() {
  const go = useApp((s) => s.go);
  const setTerminalOpen = useApp((s) => s.setTerminalOpen);
  const items: { icon: typeof Plus; label: string; run: () => void }[] = [
    { icon: SquareTerminal, label: "Terminal", run: () => setTerminalOpen(true) },
    { icon: ContainerIcon, label: "New container", run: () => go("containers", "create") },
    { icon: Layers, label: "Pull image", run: () => go("images", "pull") },
    { icon: Hammer, label: "Build image", run: () => go("builds") },
    { icon: FileCode2, label: "Compose", run: () => go("compose") },
    { icon: Download, label: "Import from Docker Desktop", run: () => go("import") },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((s) => (
        <Button key={s.label} variant="secondary" size="sm" onClick={s.run}>
          <s.icon /> {s.label}
        </Button>
      ))}
    </div>
  );
}
