import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Container, Download, FileCode2, Hammer, HardDrive, Layers, Loader2, Moon, Network, PieChart, Overview as OverviewIcon, ScrollText, Settings as SettingsIcon, Sun, SquareTerminal, Workflow, X, type Icon,
} from "@/components/icons";
import { ConfirmDialog, PageErrorBoundary, StatusDot, Toasts } from "@/components/common";
import { Terminal } from "@/components/LazyTerminal";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import { listen } from "@tauri-apps/api/event";
import { core, docker } from "@/lib/api";
import { useApp, type Page } from "@/store/app";
import Overview from "@/pages/Overview";
import Containers from "@/pages/Containers";
import Images from "@/pages/Images";
import Volumes from "@/pages/Volumes";
import Networks from "@/pages/Networks";
import Compose from "@/pages/Compose";
import Swarm from "@/pages/Swarm";
import Builds from "@/pages/Builds";
import Storage from "@/pages/Storage";
import Import from "@/pages/Import";
import Logs from "@/pages/Logs";
import Settings from "@/pages/Settings";
import Setup from "@/pages/Setup";

const NAV: { id: Page; label: string; icon: Icon }[] = [
  { id: "overview", label: "Overview", icon: OverviewIcon },
  { id: "containers", label: "Containers", icon: Container },
  { id: "images", label: "Images", icon: Layers },
  { id: "volumes", label: "Volumes", icon: HardDrive },
  { id: "networks", label: "Networks", icon: Network },
  { id: "compose", label: "Compose", icon: FileCode2 },
  { id: "swarm", label: "Swarm", icon: Workflow },
  { id: "builds", label: "Builds", icon: Hammer },
  { id: "storage", label: "Storage", icon: PieChart },
  { id: "import", label: "Import", icon: Download },
  { id: "logs", label: "Logs", icon: ScrollText },
  { id: "settings", label: "Settings", icon: SettingsIcon },
];

const PAGES: Record<Page, () => React.JSX.Element> = {
  overview: Overview,
  containers: Containers,
  images: Images,
  volumes: Volumes,
  networks: Networks,
  compose: Compose,
  swarm: Swarm,
  builds: Builds,
  storage: Storage,
  import: Import,
  logs: Logs,
  settings: Settings,
};

const STATE_LABEL: Record<string, string> = {
  running: "Running",
  stopped: "Stopped",
  starting: "Starting",
  stopping: "Stopping",
  error: "Error",
  "not-created": "Not set up",
  "not-installed": "Not installed",
};

type Counts = Partial<Record<Page, ReactNode>>;

/**
 * Live sidebar counts. Refreshed only when the engine reports a change
 * (the /events stream drives `tick`), at most once a second; nothing polls.
 */
function useCounts(): Counts {
  const tick = useApp((s) => s.tick);
  const running = useApp((s) => s.runtime?.state === "running");
  const [counts, setCounts] = useState<Counts>({});
  const last = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!running) {
      setCounts({});
      return;
    }
    const load = async () => {
      pending.current = null;
      last.current = Date.now();
      try {
        const [cs, imgs, vols, nets, info] = await Promise.all([
          docker.get<any[]>("/containers/json?all=1"),
          docker.get<any[]>("/images/json"),
          docker.get<any>("/volumes"),
          docker.get<any[]>("/networks"),
          docker.get<any>("/info"),
        ]);
        const up = cs.filter((c) => c.State === "running").length;
        const projects = new Set(cs.map((c) => c.Labels?.["com.docker.compose.project"]).filter(Boolean));
        const swarm = info?.Swarm?.LocalNodeState === "active";
        setCounts({
          containers: (
            <span title={`${up} running of ${cs.length}`}>
              {up > 0 && <span className="text-success">{up}</span>}
              {up > 0 && "/"}
              {cs.length}
            </span>
          ),
          images: imgs.length,
          volumes: (vols?.Volumes ?? []).length,
          networks: nets.length,
          compose: projects.size || undefined,
          swarm: swarm ? (info.Swarm.Nodes ? `${info.Swarm.Nodes} node${info.Swarm.Nodes > 1 ? "s" : ""}` : "on") : undefined,
        });
      } catch {
        /* engine busy or restarting: keep the last numbers */
      }
    };
    const wait = 1000 - (Date.now() - last.current);
    if (wait <= 0) load();
    else if (!pending.current) pending.current = setTimeout(load, wait);
  }, [tick, running]);

  useEffect(() => () => {
    if (pending.current) clearTimeout(pending.current);
  }, []);

  // Build records come from BuildKit through the docker CLI, which costs a
  // process: refreshed on engine changes at most every 5 s, and re-checked
  // every 5 s only while a build is running.
  const [builds, setBuilds] = useState<{ total: number; running: number } | null>(null);
  const lastBuilds = useRef(0);
  const buildTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A build just started (seen by the VM helper): look now, not in 5 s.
  const [activity, setActivity] = useState(0);
  useEffect(() => {
    const off = listen("build-activity", () => {
      lastBuilds.current = 0;
      if (buildTimer.current) clearTimeout(buildTimer.current);
      buildTimer.current = null;
      setTimeout(() => setActivity(Date.now()), 500);
    });
    return () => {
      off.then((f) => f());
    };
  }, []);
  useEffect(() => {
    if (!running) {
      setBuilds(null);
      return;
    }
    const load = async () => {
      buildTimer.current = null;
      lastBuilds.current = Date.now();
      const h = await core.buildHistory().catch(() => null);
      if (!h) return;
      const r = h.filter((b) => b.status === "Running").length;
      setBuilds({ total: h.length, running: r });
      if (r > 0 && !buildTimer.current) buildTimer.current = setTimeout(load, 3000);
    };
    const wait = 5000 - (Date.now() - lastBuilds.current);
    if (wait <= 0) load();
    else if (!buildTimer.current) buildTimer.current = setTimeout(load, wait);
  }, [tick, running, activity]);
  useEffect(() => () => {
    if (buildTimer.current) clearTimeout(buildTimer.current);
  }, []);

  if (!builds || builds.total === 0) return counts;
  return {
    ...counts,
    builds: (
      <span className="flex items-center gap-1" title={builds.running ? `${builds.running} running` : undefined}>
        {builds.running > 0 && <Loader2 className="size-3 text-primary" />}
        {builds.total}
      </span>
    ),
  };
}

function Sidebar() {
  const counts = useCounts();
  const page = useApp((s) => s.page);
  const setPage = useApp((s) => s.setPage);
  const runtime = useApp((s) => s.runtime);
  const theme = useApp((s) => s.theme);
  const toggleTheme = useApp((s) => s.toggleTheme);
  const setTerminalOpen = useApp((s) => s.setTerminalOpen);
  const state = runtime?.state ?? "stopped";

  return (
    <aside className="flex w-[208px] shrink-0 flex-col border-r bg-surface">
      {/* Space for the macOS traffic lights (overlay title bar). */}
      <div data-tauri-drag-region className="flex h-12 items-center justify-end px-2">
        <Button variant="ghost" size="icon" onClick={toggleTheme} title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} aria-label="Toggle light and dark mode">
          {theme === "dark" ? <Sun /> : <Moon />}
        </Button>
      </div>
      <div data-tauri-drag-region className="flex items-center gap-2 px-4 pb-4">
        <img src="/logo.svg" alt="" className="size-6" draggable={false} />
        <span className="text-[14px] font-semibold tracking-tight">Reckod</span>
      </div>
      <nav className="flex-1 space-y-0.5 px-2">
        {NAV.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setPage(id)}
            className={cn(
              "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted hover:bg-surface-2 hover:text-fg",
              page === id && "bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary",
            )}
          >
            <Icon className="size-4" />
            <span className="flex-1 text-left">{label}</span>
            {counts[id] !== undefined && <span className="text-[11px] tabular-nums text-muted">{counts[id]}</span>}
          </button>
        ))}
      </nav>
      <div className="space-y-2 border-t p-3">
        <button onClick={() => setPage("settings")} className="flex w-full items-center gap-2 rounded-md border bg-bg px-2.5 py-2 text-left hover:border-primary/40">
          <StatusDot state={state} />
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium">Engine {STATE_LABEL[state] ?? state}</div>
            <div className="truncate text-[11px] text-muted">
              {runtime ? `Virtualization.fw · macOS ${runtime.macos}` : "…"}
            </div>
          </div>
        </button>
        <Button variant="ghost" size="sm" className="w-full" onClick={() => setTerminalOpen(true)} title="Open terminal (docker CLI → Reckod)">
          <SquareTerminal /> Terminal
        </Button>
      </div>
    </aside>
  );
}

function TerminalDrawer() {
  const open = useApp((s) => s.terminalOpen);
  const setOpen = useApp((s) => s.setTerminalOpen);
  if (!open) return null;
  return (
    <div className="flex h-[300px] shrink-0 flex-col border-t bg-bg">
      <div className="flex h-8 items-center justify-between border-b px-3 text-[12px]">
        <span className="text-muted">
          Terminal — <span className="font-mono">docker</span> commands target the Reckod engine
        </span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => core.openTerminalApp()}>Open in Terminal.app</Button>
          <Button variant="ghost" size="icon" onClick={() => setOpen(false)}><X /></Button>
        </div>
      </div>
      <div className="min-h-0 flex-1"><Terminal /></div>
    </div>
  );
}

export default function App() {
  const page = useApp((s) => s.page);
  const runtime = useApp((s) => s.runtime);
  const refreshRuntime = useApp((s) => s.refreshRuntime);
  const showSetup = useApp((s) => s.showSetup);
  const setShowSetup = useApp((s) => s.setShowSetup);

  useEffect(() => {
    refreshRuntime().then(() => {
      const st = useApp.getState().runtime?.state;
      if (st === "not-installed" || st === "not-created") setShowSetup(true);
    });
  }, [refreshRuntime, setShowSetup]);

  const Current = PAGES[page];

  if (!runtime) return <div data-tauri-drag-region className="h-full bg-bg" />;

  return (
    <div className="flex h-full">
      {showSetup ? (
        <Setup onClose={() => setShowSetup(false)} />
      ) : (
        <>
          <Sidebar />
          <main className="flex min-w-0 flex-1 flex-col">
            <div className="min-h-0 flex-1">
              <PageErrorBoundary key={page}>
                <Current />
              </PageErrorBoundary>
            </div>
            <TerminalDrawer />
          </main>
        </>
      )}
      <ConfirmDialog />
      <Toasts />
    </div>
  );
}
