// Thin typed bridge to the Rust core. All Docker calls go to the real Engine
// API through the Unix socket the Rust side owns.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type RuntimeState = "not-installed" | "not-created" | "stopped" | "starting" | "running" | "stopping" | "error";

export interface RuntimeStatus {
  state: RuntimeState;
  message: string;
  vmType: string;
  macos: number;
  arch: string;
  socket: string;
  hostCpus: number;
  /** Bytes. */
  hostMemory: number;
}

export interface Settings {
  cpus: number;
  memoryGib: number;
  diskGib: number;
  mountHomeWritable: boolean;
  startOnLaunch: boolean;
  composeFiles: string[];
  /** BuildKit cache limit in GiB; 0 = no limit. */
  buildCacheGib: number;
}

export interface BuildRecord {
  ref: string;
  name: string;
  status: string;
  created_at: string;
  completed_at?: string;
  total_steps?: number;
  completed_steps?: number;
  cached_steps?: number;
  error?: string;
}

export interface DiskInfo {
  path: string;
  size: number;
  used: number;
}

export interface Dependency {
  id: string;
  name: string;
  description: string;
  found: boolean;
  path?: string;
  installable: boolean;
}

export interface CliInfo {
  cliPath?: string;
  cliVersion?: string;
  composeVersion?: string;
  contexts: { Name: string; Current: boolean; Description: string; DockerEndpoint: string; Error?: string }[];
  current?: string;
  desktopInstalled: boolean;
  desktopRunning: boolean;
  reckodContext: boolean;
  socket: string;
  socketExists: boolean;
  builder?: string;
  builderContext?: string;
}

export interface Metrics {
  vmRss: number;
  vmCpu: number;
  appRss: number;
}

export interface LogEntry {
  ts: number;
  level: "info" | "error";
  message: string;
}

// ---- Docker Engine API -----------------------------------------------------

export const docker = {
  get: <T = any>(path: string) => invoke<T>("docker_request", { method: "GET", path }),
  post: <T = any>(path: string, body?: unknown) => invoke<T>("docker_request", { method: "POST", path, body: body ?? null }),
  del: <T = any>(path: string) => invoke<T>("docker_request", { method: "DELETE", path }),
};

export interface ContainerSummary {
  Id: string;
  Names: string[];
  Image: string;
  ImageID: string;
  Command: string;
  Created: number;
  State: string;
  Status: string;
  Ports: { IP?: string; PrivatePort: number; PublicPort?: number; Type: string }[];
  Labels: Record<string, string>;
  Mounts: { Type: string; Name?: string; Source: string; Destination: string }[];
}

export const containerName = (c: ContainerSummary) => (c.Names?.[0] ?? c.Id.slice(0, 12)).replace(/^\//, "");

// ---- Local domains (https://<name>.reckod.local) ----------------------------

export interface DomainsStatus { resolver: boolean; trusted: boolean | null; https: number | null; http: number | null; https_holder: string | null; suffix: string }

/** A name as a DNS label, as the router reads it. */
export const dnsLabel = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/^-+|-+$/g, "");

/** The container's local name: `<service>.<project>` for Compose, else its name. */
export function localName(c: ContainerSummary) {
  const svc = c.Labels?.["com.docker.compose.service"], proj = c.Labels?.["com.docker.compose.project"];
  return svc && proj ? `${dnsLabel(svc)}.${dnsLabel(proj)}` : dnsLabel(containerName(c));
}

/** The port `<name>.reckod.local` leads to: lowest published, else lowest exposed, else 80. */
export function mainPort(c: ContainerSummary) {
  const tcp = c.Ports.filter((p) => p.Type === "tcp");
  const pub = tcp.filter((p) => p.PublicPort).map((p) => p.PrivatePort);
  const all = tcp.map((p) => p.PrivatePort);
  return pub.length ? Math.min(...pub) : all.length ? Math.min(...all) : 80;
}

/** `https://[<port>.]<name>.reckod.local[:port]`, or null when names are not set up. */
export function localUrl(c: ContainerSummary, d: DomainsStatus | null, port?: number) {
  if (!d?.resolver || !d.https || c.State !== "running") return null;
  const name = localName(c);
  if (!name) return null;
  const prefix = port && port !== mainPort(c) ? `${port}.` : "";
  return `https://${prefix}${name}.${d.suffix}${d.https === 443 ? "" : `:${d.https}`}`;
}

// ---- Import from Docker Desktop -----------------------------------------------

export interface ImportInventory {
  source: { name: string; version: string; socket: string } | null;
  containers: ContainerSummary[];
  images: { Id: string; RepoTags: string[] | null; Size: number; Created: number }[];
  volumes: { Name: string; Driver: string; Labels: Record<string, string> | null; UsageData?: { Size: number } | null }[];
  existing: { containers?: string[]; images?: string[]; tags?: string[]; volumes?: string[] };
}

// ---- Rust commands ---------------------------------------------------------

export const core = {
  status: () => invoke<RuntimeStatus>("runtime_status"),
  start: () => invoke<void>("runtime_start"),
  stop: () => invoke<void>("runtime_stop"),
  restart: () => invoke<void>("runtime_restart"),
  reset: () => invoke<void>("runtime_reset"),
  metrics: () => invoke<Metrics>("runtime_metrics"),
  disk: () => invoke<DiskInfo | null>("runtime_disk"),
  trim: () => invoke<void>("runtime_trim"),
  imageLogo: (reference: string) => invoke<string | null>("image_logo", { reference }),
  domains: (full = false) => invoke<DomainsStatus>("domains_status", { full }),
  domainsEnable: () => invoke<void>("domains_enable"),
  domainsDisable: () => invoke<void>("domains_disable"),
  domainsFreePort: () => invoke<string>("domains_free_port"),
  importInventory: () => invoke<ImportInventory>("import_inventory"),
  importRun: (task: string, selection: { containers: string[]; images: string[]; volumes: string[]; start: boolean }) => invoke<void>("import_run", { task, selection }),
  importOpenDesktop: () => invoke<void>("import_open_desktop"),
  uninstall: (task: string, deleteData: boolean) => invoke<void>("uninstall_run", { task, deleteData }),
  quit: () => invoke<void>("app_quit"),
  buildHistory: () => invoke<BuildRecord[]>("build_history"),
  buildLogsFollow: (id: string) => invoke<void>("build_logs_follow", { id }),
  buildLogsStop: () => invoke<void>("build_logs_stop"),
  buildInspect: (id: string) => invoke<{ status: string; error?: string }>("build_inspect", { id }),
  buildRemove: (ids: string[], all = false) => invoke<void>("build_remove", { ids, all }),
  buildMeta: (ids: string[]) => invoke<Record<string, { project?: string; service?: string }>>("build_meta", { ids }),
  setupCheck: () => invoke<Dependency[]>("setup_check"),
  setupInstall: (id: string) => invoke<void>("setup_install", { id }),
  settings: () => invoke<Settings>("settings_get"),
  saveSettings: (settings: Settings) => invoke<void>("settings_save", { settings }),
  cliInfo: () => invoke<CliInfo>("cli_info"),
  useContext: (name: string) => invoke<void>("context_use", { name }),
  composeRun: (task: string, files: string[], project: string, action: string, service?: string) =>
    invoke<void>("compose_run", { task, files, project, action, service: service ?? null }),
  composeAdd: (file: string) => invoke<Settings>("compose_add", { file }),
  composeForget: (file: string) => invoke<Settings>("compose_forget", { file }),
  envRead: (file: string) => invoke<string>("compose_env_read", { file }),
  envWrite: (file: string, content: string) => invoke<void>("compose_env_write", { file, content }),
  build: (task: string, context: string, dockerfile: string | null, tag: string, noCache: boolean) =>
    invoke<void>("image_build", { task, context, dockerfile, tag, noCache }),
  push: (task: string, reference: string) => invoke<void>("image_push", { task, reference }),
  stackDeploy: (task: string, file: string, name: string) => invoke<void>("stack_deploy", { task, file, name }),
  stackRm: (task: string, name: string) => invoke<void>("stack_rm", { task, name }),
  openTerminalApp: (container?: string) => invoke<void>("open_terminal_app", { container: container ?? null }),
  appLogs: () => invoke<LogEntry[]>("app_logs"),
};

// ---- Event fan-out ---------------------------------------------------------
// One Tauri listener per event name, dispatched to per-id handlers.

type Handler = (payload: any) => void;
const buses = new Map<string, Map<string, Handler>>();

function bus(event: string, key: string) {
  if (!buses.has(event)) {
    buses.set(event, new Map());
    listen<any>(event, (e) => {
      const map = buses.get(event)!;
      const id = typeof e.payload === "string" ? e.payload : (e.payload?.id ?? e.payload?.task);
      map.get(id)?.(e.payload);
      map.get("*")?.(e.payload);
    });
  }
  return { set: (h: Handler) => buses.get(event)!.set(key, h), remove: () => buses.get(event)!.delete(key) };
}

export function onKeyed(event: string, id: string, handler: Handler): () => void {
  const b = bus(event, id);
  b.set(handler);
  return b.remove;
}

/** Opens a streaming Docker API request. Returns a function that closes it. */
export function openStream(
  id: string,
  opts: { path: string; method?: string; body?: unknown; kind: "json" | "logs" | "raw" },
  onItems: (items: any[]) => void,
  onEnd?: (error?: string) => void,
): () => void {
  const offData = onKeyed("stream-data", id, (p) => onItems(p.items));
  const offEnd = onKeyed("stream-end", id, (p) => {
    offData();
    offEnd();
    onEnd?.(p.error ?? undefined);
  });
  invoke("stream_start", { id, method: opts.method ?? "GET", path: opts.path, body: opts.body ?? null, kind: opts.kind });
  return () => {
    offData();
    offEnd();
    invoke("stream_stop", { id });
  };
}

/** Registers the shared listeners up front so early events are not missed. */
export function warmBuses() {
  for (const e of ["task-line", "stream-data", "stream-end", "pty-data", "pty-exit", "build-log", "build-log-end"]) bus(e, "__warm");
}
