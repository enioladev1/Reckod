import { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { FileCode2, FolderOpen, HardDrive, Hammer, Network, Play, RotateCw, ScrollText, Square, Trash2, X } from "@/components/icons";
import { Button, Dialog, DialogContent, Textarea } from "@/components/ui";
import { Empty, ErrorNote, LogView, Note, Page, RuntimeGate, StatusDot, TaskLog } from "@/components/common";
import { ImageLogo } from "@/components/ImageLogo";
import { LocalLink, LogoWithState, PortLinks } from "@/pages/Containers";
import { containerName, core, type ContainerSummary, type Settings } from "@/lib/api";
import { useDocker } from "@/lib/hooks";
import { cn, uid } from "@/lib/utils";
import { useApp } from "@/store/app";

interface Project {
  name: string;
  workingDir: string;
  files: string[];
  containers: ContainerSummary[];
  saved: boolean;
}

const L = {
  project: "com.docker.compose.project",
  dir: "com.docker.compose.project.working_dir",
  files: "com.docker.compose.project.config_files",
  service: "com.docker.compose.service",
};

/** Matches `docker compose`'s default project name for a folder. */
const projectNameFor = (file: string) => (file.split("/").slice(-2, -1)[0] ?? "app").toLowerCase().replace(/[^a-z0-9_-]/g, "");
const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");
const stateOf = (p: Project) => {
  const up = p.containers.filter((c) => c.State === "running").length;
  return { up, state: up === 0 ? "exited" : up === p.containers.length ? "running" : "paused" };
};

export default function Compose() {
  return (
    <RuntimeGate>
      <ComposeProjects />
    </RuntimeGate>
  );
}

function ComposeProjects() {
  const { data, error } = useDocker<ContainerSummary[]>(`/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label: [L.project] }))}`, []);
  const toast = useApp((s) => s.toast);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    core.settings().then(setSettings);
  }, []);

  const projects = useMemo(() => {
    const map = new Map<string, Project>();
    for (const c of data) {
      const name = c.Labels[L.project];
      const p = map.get(name) ?? { name, workingDir: c.Labels[L.dir] ?? "", files: (c.Labels[L.files] ?? "").split(",").filter(Boolean), containers: [], saved: false };
      p.containers.push(c);
      map.set(name, p);
    }
    for (const f of settings?.composeFiles ?? []) {
      const existing = [...map.values()].find((p) => p.files.includes(f));
      if (existing) existing.saved = true;
      else {
        const name = projectNameFor(f);
        if (!map.has(name)) map.set(name, { name, workingDir: f.slice(0, f.lastIndexOf("/")), files: [f], containers: [], saved: true });
      }
    }
    for (const p of map.values()) p.containers.sort((a, b) => (a.Labels[L.service] ?? "").localeCompare(b.Labels[L.service] ?? ""));
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [data, settings]);
  const sel = projects.find((p) => p.name === selected) ?? projects[0];

  const openProject = async () => {
    const file = await open({ multiple: false, directory: false, filters: [{ name: "Compose file", extensions: ["yml", "yaml"] }] });
    if (typeof file === "string") {
      try {
        setSettings(await core.composeAdd(file));
        setSelected(projectNameFor(file));
      } catch (e) {
        toast(String(e), "error");
      }
    }
  };

  return (
    <Page title="Compose" subtitle={`${projects.length} project${projects.length === 1 ? "" : "s"}`} actions={<Button size="sm" onClick={openProject}><FolderOpen /> Open compose file</Button>}>
      <ErrorNote error={error} />
      {!sel ? (
        <Empty icon={FileCode2} title="No Compose projects yet">
          <div className="space-y-3">
            <p>Open a <span className="font-mono">compose.yaml</span> to run it from here. Projects started with <span className="font-mono">docker compose up</span> in a terminal show up on their own.</p>
            <Button size="sm" onClick={openProject}><FolderOpen /> Open compose file</Button>
          </div>
        </Empty>
      ) : (
        <div className="grid h-full grid-cols-[250px_minmax(0,1fr)]">
          <aside className="space-y-1 overflow-auto border-r p-2">
            {projects.map((p) => {
              const { up, state } = stateOf(p);
              const images = [...new Set(p.containers.map((c) => c.Image))];
              return (
                <button
                  key={p.name}
                  onClick={() => setSelected(p.name)}
                  className={cn("w-full rounded-md px-3 py-2.5 text-left transition-colors", p.name === sel.name ? "bg-primary-soft" : "hover:bg-surface")}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <StatusDot state={state} />
                    <span className={cn("truncate text-[13px] font-medium", p.name === sel.name && "text-primary")}>{p.name}</span>
                    <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted">{p.containers.length ? `${up}/${p.containers.length}` : "off"}</span>
                  </div>
                  <div className="mt-0.5 truncate pl-4 font-mono text-[11px] text-muted">{tilde(p.workingDir) || "folder unknown"}</div>
                  {images.length > 0 && (
                    <div className="mt-1.5 flex gap-1 pl-4">
                      {images.slice(0, 6).map((i) => <ImageLogo key={i} reference={i} size={18} />)}
                      {images.length > 6 && <span className="text-[11px] text-muted">+{images.length - 6}</span>}
                    </div>
                  )}
                </button>
              );
            })}
          </aside>
          <ProjectView key={sel.name} p={sel} onForget={async () => setSettings(await core.composeForget(sel.files[0]))} />
        </div>
      )}
    </Page>
  );
}

// ---- One project -------------------------------------------------------------

function ProjectView({ p, onForget }: { p: Project; onForget: () => void }) {
  const runTask = useApp((s) => s.runTask);
  const toast = useApp((s) => s.toast);
  const ask = useApp((s) => s.ask);
  const go = useApp((s) => s.go);
  const tasks = useApp((s) => s.tasks);
  const networks = useDocker<any[]>("/networks", []);
  const volumes = useDocker<{ Volumes: any[] | null }>("/volumes", { Volumes: [] });
  const [task, setTask] = useState<{ id: string; label: string } | null>(null);
  const [envFile, setEnvFile] = useState<{ file: string; content: string } | null>(null);
  const [logs, setLogs] = useState<ContainerSummary | null>(null);
  const { up, state } = stateOf(p);
  const controllable = p.files.length > 0;
  const running = task && tasks.find((t) => t.id === task.id)?.status === "running";
  const nets = networks.data.filter((n) => n.Labels?.[L.project] === p.name);
  const vols = (volumes.data.Volumes ?? []).filter((v) => v.Labels?.[L.project] === p.name);

  const action = (act: string, label: string, service?: string) => {
    const id = uid("compose");
    setTask({ id, label: `${label}${service ? ` ${service}` : ""}` });
    runTask(`${label} ${p.name}${service ? `/${service}` : ""}`, (t) => core.composeRun(t, p.files, p.name, act, service), id).then((ok) => ok && toast(`${label}: ${p.name} done`, "success"));
  };
  const down = async () => {
    if (await ask({ title: `Take down ${p.name}?`, message: "Its containers and networks are removed. Named volumes, and the data in them, are kept.", confirmLabel: "Take down", danger: true }))
      action("down", "Down");
  };
  const editEnv = async () => {
    try {
      setEnvFile({ file: p.files[0], content: await core.envRead(p.files[0]) });
    } catch (e) {
      toast(String(e), "error");
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <div className="min-h-0 flex-1 space-y-6 overflow-auto p-5">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5">
              <StatusDot state={state} className="size-2.5" />
              <h2 className="selectable truncate text-[17px] font-semibold">{p.name}</h2>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-5 text-[12px] text-muted">
              <span>{p.containers.length ? `${up} of ${p.containers.length} running` : "Not running"}</span>
              {p.files[0] && (
                <button onClick={() => revealItemInDir(p.files[0]).catch((e) => toast(String(e), "error"))} className="flex min-w-0 items-center gap-1 font-mono text-[11.5px] hover:text-fg" title="Show in Finder">
                  <FolderOpen className="size-3 shrink-0" />
                  <span className="truncate">{tilde(p.files[0])}</span>
                </button>
              )}
            </div>
          </div>
          {controllable && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant={up === p.containers.length && up > 0 ? "secondary" : "default"} disabled={!!running} onClick={() => action("up", "Up")} title="Create and start every service (docker compose up -d)"><Play /> Up</Button>
              <Button size="sm" variant="secondary" disabled={!!running || up === 0} onClick={() => action("stop", "Stop")}><Square /> Stop</Button>
              <Button size="sm" variant="secondary" disabled={!!running || up === 0} onClick={() => action("restart", "Restart")}><RotateCw /> Restart</Button>
              <Button size="sm" variant="secondary" disabled={!!running} onClick={() => action("rebuild", "Rebuild")} title="Rebuild images, then up"><Hammer /> Rebuild</Button>
              <Button size="sm" variant="ghost" className="text-danger hover:text-danger" disabled={!!running || !p.containers.length} onClick={down} title="Remove containers and networks (docker compose down)"><Trash2 /> Down</Button>
            </div>
          )}
        </div>

        {!controllable && (
          <Note>This project was started from a terminal and Reckod can't see its compose file. Open the file with <span className="font-medium">Open compose file</span> to control it from here.</Note>
        )}

        <section>
          <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Services · {p.containers.length}</h4>
          {p.containers.length ? (
            <div className="divide-y divide-line/60 rounded-lg border bg-surface">
              {p.containers.map((c) => {
                const service = c.Labels[L.service];
                return (
                  <div key={c.Id} className="group flex min-w-0 items-center gap-3 px-3.5 py-2.5">
                    <LogoWithState image={c.Image} state={c.State} size={32} />
                    <button onClick={() => go("containers", `select:${c.Id}`)} className="min-w-0 flex-[1.2] text-left" title="Open container">
                      <div className="truncate text-[13px] font-medium">{service}</div>
                      <div className="truncate font-mono text-[11px] text-muted">{c.Image.startsWith("sha256:") ? containerName(c) : c.Image}</div>
                    </button>
                    <div className="hidden min-w-0 flex-1 flex-col items-start gap-1 md:flex">
                      <PortLinks ports={c.Ports} />
                      <LocalLink c={c} />
                    </div>
                    <span className="w-28 shrink-0 truncate text-[12px] text-muted" title={c.Status}>{c.Status}</span>
                    <div className="flex shrink-0 gap-0.5 opacity-60 group-hover:opacity-100">
                      <Button variant="ghost" size="icon" title="Logs" onClick={() => setLogs(c)}><ScrollText /></Button>
                      {controllable && <Button variant="ghost" size="icon" title={`Restart ${service}`} disabled={!!running} onClick={() => action("restart", "Restart", service)}><RotateCw /></Button>}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed px-4 py-6 text-center text-[12.5px] text-muted">
              Nothing created yet. Press <span className="font-medium text-fg">Up</span> to pull images and start the services.
            </div>
          )}
        </section>

        <div className="grid gap-4 md:grid-cols-2">
          <Resource title="Networks" icon={Network} items={nets.map((n) => n.Name)} empty="None yet" onOpen={() => go("networks")} />
          <Resource title="Volumes" icon={HardDrive} items={vols.map((v) => v.Name)} empty="No named volumes" onOpen={() => go("volumes")} />
        </div>

        {controllable && (
          <section className="flex flex-wrap items-center gap-2 border-t pt-4">
            <Button size="sm" variant="secondary" onClick={editEnv}>Edit .env</Button>
            {p.saved && <Button size="sm" variant="ghost" onClick={onForget} title="Remove from this list. Nothing is deleted."><X /> Forget project</Button>}
            <span className="ml-auto text-[11.5px] text-muted">The <span className="font-mono">docker compose</span> CLI keeps working on this project too.</span>
          </section>
        )}
      </div>

      {task && (
        <div className="relative h-56 shrink-0 border-t p-3">
          <TaskLog taskId={task.id} className="h-full" />
          <Button variant="ghost" size="icon" className="absolute right-4 top-3.5" title="Hide output" onClick={() => setTask(null)}><X /></Button>
        </div>
      )}

      <Dialog open={!!envFile} onOpenChange={(o) => !o && setEnvFile(null)}>
        {envFile && (
          <DialogContent
            title="Edit .env"
            description={<span className="font-mono">{tilde(envFile.file.replace(/[^/]+$/, ".env"))}</span>}
            className="w-[640px]"
            footer={
              <>
                <span className="mr-auto text-[11.5px] text-muted">Changes apply on the next Up.</span>
                <Button variant="ghost" onClick={() => setEnvFile(null)}>Cancel</Button>
                <Button
                  onClick={async () => {
                    try {
                      await core.envWrite(envFile.file, envFile.content);
                      toast(".env saved. Press Up to apply it.", "success");
                      setEnvFile(null);
                    } catch (e) {
                      toast(String(e), "error");
                    }
                  }}
                >
                  Save
                </Button>
              </>
            }
          >
            <Textarea rows={14} value={envFile.content} onChange={(e) => setEnvFile({ ...envFile, content: e.target.value })} placeholder="KEY=value" className="font-mono text-[12px]" spellCheck={false} />
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={!!logs} onOpenChange={(o) => !o && setLogs(null)}>
        {logs && (
          <DialogContent title={`${logs.Labels[L.service] ?? containerName(logs)} logs`} className="h-[75vh] w-[860px] [&>div:nth-child(2)]:p-0">
            <LogView className="h-full" path={`/containers/${logs.Id}/logs?follow=1&stdout=1&stderr=1&tail=500`} />
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function Resource({ title, icon: Icon, items, empty, onOpen }: { title: string; icon: typeof Network; items: string[]; empty: string; onOpen: () => void }) {
  return (
    <section>
      <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{title} · {items.length}</h4>
      {items.length ? (
        <div className="flex flex-wrap gap-1.5">
          {items.map((n) => (
            <button key={n} onClick={onOpen} className="flex max-w-full items-center gap-1.5 rounded-md border bg-surface px-2 py-1 text-[12px] hover:border-primary/40">
              <Icon className="size-3 shrink-0 text-muted" />
              <span className="truncate font-mono text-[11.5px]">{n}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-[12px] text-muted">{empty}</p>
      )}
    </section>
  );
}
