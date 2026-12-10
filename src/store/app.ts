import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { core, onKeyed, warmBuses, type LogEntry, type RuntimeStatus } from "@/lib/api";
import { uid } from "@/lib/utils";

export type Page = "overview" | "containers" | "images" | "volumes" | "networks" | "compose" | "swarm" | "builds" | "storage" | "import" | "logs" | "settings";

export interface Task {
  id: string;
  title: string;
  lines: string[];
  status: "running" | "ok" | "error";
  error?: string;
  startedAt: number;
}

export interface Toast {
  id: string;
  kind: "info" | "success" | "error";
  message: string;
}

interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

interface AppState {
  page: Page;
  setPage: (p: Page) => void;
  /** Optional intent passed when navigating (e.g. open "create container"). */
  intent: string | null;
  go: (p: Page, intent?: string) => void;
  clearIntent: () => void;

  theme: "dark" | "light";
  toggleTheme: () => void;

  runtime: RuntimeStatus | null;
  refreshRuntime: () => Promise<void>;
  showSetup: boolean;
  setShowSetup: (v: boolean) => void;

  /** Bumped (debounced) on Docker events; data hooks refetch on change. */
  tick: number;
  events: any[];
  appLog: LogEntry[];

  tasks: Task[];
  runTask: (title: string, fn: (taskId: string) => Promise<void>, id?: string) => Promise<boolean>;

  toasts: Toast[];
  toast: (message: string, kind?: Toast["kind"]) => void;

  confirm: ConfirmRequest | null;
  ask: (r: Omit<ConfirmRequest, "resolve">) => Promise<boolean>;
  closeConfirm: (ok: boolean) => void;

  terminalOpen: boolean;
  setTerminalOpen: (v: boolean) => void;
}

const savedTheme = (localStorage.getItem("theme") as "dark" | "light") || "dark";
document.documentElement.classList.toggle("dark", savedTheme === "dark");

export const useApp = create<AppState>((set, get) => ({
  page: "overview",
  setPage: (page) => set({ page }),
  intent: null,
  go: (page, intent) => set({ page, intent: intent ?? null }),
  clearIntent: () => set({ intent: null }),

  theme: savedTheme,
  toggleTheme: () => {
    const theme = get().theme === "dark" ? "light" : "dark";
    localStorage.setItem("theme", theme);
    document.documentElement.classList.toggle("dark", theme === "dark");
    set({ theme });
  },

  runtime: null,
  refreshRuntime: async () => {
    const runtime = await core.status();
    const prev = get().runtime;
    set({ runtime });
    if (prev?.state !== runtime.state && runtime.state === "running") set({ tick: get().tick + 1 });
  },
  showSetup: false,
  setShowSetup: (showSetup) => set({ showSetup }),

  tick: 0,
  events: [],
  appLog: [],

  tasks: [],
  runTask: async (title, fn, id = uid("task")) => {
    const task: Task = { id, title, lines: [], status: "running", startedAt: Date.now() };
    set({ tasks: [task, ...get().tasks.filter((t) => t.id !== id)].slice(0, 50) });
    const patch = (p: Partial<Task>) => set({ tasks: get().tasks.map((t) => (t.id === id ? { ...t, ...p } : t)) });
    const off = onKeyed("task-line", id, (p) => {
      const t = get().tasks.find((t) => t.id === id);
      if (t) patch({ lines: [...t.lines, p.line].slice(-3000) });
    });
    try {
      await fn(id);
      patch({ status: "ok" });
      return true;
    } catch (e) {
      patch({ status: "error", error: String(e) });
      get().toast(`${title} failed: ${e}`, "error");
      return false;
    } finally {
      off();
    }
  },

  toasts: [],
  toast: (message, kind = "info") => {
    const id = uid("toast");
    set({ toasts: [...get().toasts, { id, kind, message }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), kind === "error" ? 7000 : 3500);
  },

  confirm: null,
  ask: (r) => new Promise((resolve) => set({ confirm: { ...r, resolve } })),
  closeConfirm: (ok) => {
    get().confirm?.resolve(ok);
    set({ confirm: null });
  },

  terminalOpen: false,
  setTerminalOpen: (terminalOpen) => set({ terminalOpen }),
}));

/** Wire backend events into the store once at startup. */
export function initEvents() {
  const s = useApp.getState;
  let timer: ReturnType<typeof setTimeout> | undefined;
  listen<any>("docker-event", (e) => {
    const ev = e.payload;
    useApp.setState({ events: [ev, ...s().events].slice(0, 300) });
    // exec_* events fire constantly from health checks; they never change lists.
    if (typeof ev.Action === "string" && ev.Action.startsWith("exec_")) return;
    clearTimeout(timer);
    timer = setTimeout(() => useApp.setState({ tick: s().tick + 1 }), 250);
  });
  listen("runtime-changed", () => s().refreshRuntime());
  listen<LogEntry>("app-log", (e) => useApp.setState({ appLog: [...s().appLog, e.payload].slice(-1000) }));
  core.appLogs().then((appLog) => useApp.setState({ appLog }));
  warmBuses();
}
