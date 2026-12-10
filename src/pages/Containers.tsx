import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Box, ChevronDown, ChevronRight, Container as ContainerIcon, ExternalLink, FileCode2, HardDrive, Lock, Network, Pause, Play, Plus, RotateCw, Square, SquareTerminal, Trash2, X } from "@/components/icons";
import { Badge, Button, Dialog, DialogContent, Field, Input, Segmented, Select, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from "@/components/ui";
import { AreaChart, Cell, CopyButton, Empty, ErrorNote, JsonView, KV, LogView, Page, Row, RowActions, RuntimeGate, StatusDot, Table } from "@/components/common";
import { Terminal } from "@/components/LazyTerminal";
import { ImageLogo } from "@/components/ImageLogo";
import { containerName, core, docker, localUrl, mainPort, openStream, type ContainerSummary } from "@/lib/api";
import { useAction, useDocker, useDomains } from "@/lib/hooks";
import { cn, enc, formatBytes, shortId, uid } from "@/lib/utils";
import { useApp } from "@/store/app";

type Filter = "all" | "running" | "stopped";

export default function Containers() {
  return (
    <RuntimeGate>
      <ContainerList />
    </RuntimeGate>
  );
}

export function PortLinks({ ports }: { ports: ContainerSummary["Ports"] }) {
  const seen = new Set<string>();
  const published = ports.filter((p) => p.PublicPort && !seen.has(`${p.PublicPort}/${p.Type}`) && seen.add(`${p.PublicPort}/${p.Type}`));
  if (!published.length) return <span className="text-muted">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {published.map((p) => (
        <button
          key={`${p.PublicPort}/${p.Type}`}
          onClick={(e) => {
            e.stopPropagation();
            if (p.Type === "tcp") openLink(`http://localhost:${p.PublicPort}`);
          }}
          className="inline-flex items-center gap-1 rounded bg-primary-soft px-1.5 py-0.5 font-mono text-[11px] text-primary hover:underline"
          title={p.Type === "tcp" ? `Open http://localhost:${p.PublicPort}` : undefined}
        >
          {p.PublicPort}:{p.PrivatePort}
          {p.Type === "tcp" && <ExternalLink className="size-2.5" />}
        </button>
      ))}
    </div>
  );
}

const openLink = (url: string) => openUrl(url).catch((err) => useApp.getState().toast(`Could not open the browser: ${err}`, "error"));

/** The container's https://<name>.reckod.local link (when local domains are set up). */
export function LocalLink({ c, port, full }: { c: ContainerSummary; port?: number; full?: boolean }) {
  const d = useDomains();
  const url = localUrl(c, d, port);
  if (!url) return null;
  const shown = url.replace(/^https:\/\//, "");
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        openLink(url);
      }}
      title={`Open ${url}`}
      className={`inline-flex min-w-0 max-w-full items-center gap-1 font-mono text-[11px] text-primary hover:underline ${full ? "" : "truncate"}`}
    >
      <Lock className="size-3 shrink-0" />
      <span className="truncate">{shown}</span>
    </button>
  );
}

/** Start/stop/etc. buttons shared by list rows and the detail header. */
export function useContainerActions() {
  const ask = useApp((s) => s.ask);
  const { busy, run } = useAction();
  const act = (c: { Id: string; name: string }, action: "start" | "stop" | "restart" | "pause" | "unpause") =>
    run(`${c.Id}:${action}`, () => docker.post(`/containers/${c.Id}/${action}`));
  const remove = async (c: { Id: string; name: string; running: boolean }) => {
    if (!(await ask({ title: `Remove ${c.name}?`, message: c.running ? "The container is running and will be force-stopped and removed. This cannot be undone." : "The container will be removed. This cannot be undone.", confirmLabel: "Remove", danger: true })))
      return false;
    return run(`${c.Id}:rm`, () => docker.del(`/containers/${c.Id}?force=true`), `${c.name} removed`);
  };
  return { busy, act, remove };
}

const PROJECT = "com.docker.compose.project";
const SERVICE = "com.docker.compose.service";

type Health = "healthy" | "unhealthy" | "starting";
const healthOf = (status: string): Health | null =>
  /\(healthy\)/.test(status) ? "healthy" : /\(unhealthy\)/.test(status) ? "unhealthy" : /health: starting/.test(status) ? "starting" : null;
/** "Up 3 hours (healthy)" → "Up 3 hours": health is shown as its own badge. */
/** Images run by ID show the short ID instead of the 71-character digest. */
const imageLabel = (image: string) => (image.startsWith("sha256:") ? shortId(image) : image);
const statusText = (status: string) => status.replace(/\s*\((healthy|unhealthy|health: starting)\)/, "");

function HealthBadge({ health }: { health: Health | null }) {
  if (!health) return null;
  return <Badge variant={health === "healthy" ? "success" : health === "unhealthy" ? "danger" : "warning"}>{health === "starting" ? "checking health" : health}</Badge>;
}

/** The image's logo with the container's state as a dot on its corner. */
export function LogoWithState({ image, state, size = 30 }: { image: string; state: string; size?: number }) {
  return (
    <span className="relative shrink-0">
      <ImageLogo reference={image} size={size} />
      <StatusDot state={state} className="absolute -bottom-0.5 -right-0.5 size-2.5 ring-2 ring-bg" />
    </span>
  );
}

/** Containers as small logo + name chips; each opens its container. */
export function ContainerChips({ items, max = 2 }: { items: { c: ContainerSummary; title?: string }[]; max?: number }) {
  const go = useApp((s) => s.go);
  const shown = items.slice(0, max);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {shown.map(({ c, title }) => (
        <button
          key={c.Id}
          onClick={(e) => {
            e.stopPropagation();
            go("containers", `select:${c.Id}`);
          }}
          className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md border bg-bg py-0.5 pl-0.5 pr-2 text-[12px] hover:border-primary/40"
          title={title ?? containerName(c)}
        >
          <LogoWithState image={c.Image} state={c.State} size={18} />
          <span className="truncate">{containerName(c)}</span>
        </button>
      ))}
      {items.length > shown.length && <span className="text-[11.5px] text-muted">+{items.length - shown.length}</span>}
    </div>
  );
}

interface Group {
  key: string;
  project: string | null;
  items: ContainerSummary[];
}

function ContainerList() {
  const { data, error } = useDocker<ContainerSummary[]>("/containers/json?all=1", []);
  const intent = useApp((s) => s.intent);
  const clearIntent = useApp((s) => s.clearIntent);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const { busy, act, remove } = useContainerActions();

  useEffect(() => {
    if (intent?.startsWith("create")) {
      setCreating(intent.split(":")[1] ?? "");
      clearIntent();
    } else if (intent?.startsWith("select:")) {
      setSelected(intent.slice(7));
      clearIntent();
    }
  }, [intent, clearIntent]);

  const counts = { all: data.length, running: data.filter((c) => c.State === "running").length, stopped: data.filter((c) => c.State !== "running").length };
  const rows = useMemo(
    () =>
      data
        .filter((c) => (filter === "all" ? true : filter === "running" ? c.State === "running" : c.State !== "running"))
        .filter((c) => !search || `${containerName(c)} ${c.Image} ${c.Id} ${c.Labels?.[PROJECT] ?? ""}`.toLowerCase().includes(search.toLowerCase())),
    [data, filter, search],
  );
  // Compose projects first (by name), then standalone containers (newest first).
  const groups = useMemo<Group[]>(() => {
    const by = new Map<string, ContainerSummary[]>();
    for (const c of rows) {
      const p = c.Labels?.[PROJECT] ?? "";
      by.set(p, [...(by.get(p) ?? []), c]);
    }
    const projects = [...by.entries()]
      .filter(([p]) => p)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([p, items]) => ({ key: p, project: p, items: items.sort((a, b) => containerName(a).localeCompare(containerName(b))) }));
    const solo = by.get("");
    return solo ? [...projects, { key: "", project: null, items: solo.sort((a, b) => b.Created - a.Created) }] : projects;
  }, [rows]);
  const sel = data.find((c) => c.Id === selected);
  const compact = !!sel;
  const cols = compact ? 2 : 4;
  const grouped = groups.some((g) => g.project);

  const toggle = (key: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      n.has(key) ? n.delete(key) : n.add(key);
      return n;
    });
  const groupAct = (items: ContainerSummary[], action: "start" | "stop") =>
    Promise.all(items.filter((c) => (action === "stop" ? c.State === "running" : c.State !== "running")).map((c) => act({ Id: c.Id, name: containerName(c) }, action)));

  const row = (c: ContainerSummary, inGroup: boolean) => {
    const name = containerName(c);
    const running = c.State === "running";
    const health = healthOf(c.Status);
    const k = (a: string) => busy === `${c.Id}:${a}`;
    return (
      <Row key={c.Id} onClick={() => setSelected(c.Id)} selected={selected === c.Id}>
        <Cell className={cn("max-w-0 py-2", compact ? "w-full" : "w-[50%]", inGroup && "first:pl-11")}>
          <div className="flex min-w-0 items-center gap-2.5" title={compact ? statusText(c.Status) : undefined}>
            <LogoWithState image={c.Image} state={health === "unhealthy" ? "error" : c.State} />
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">{name}</span>
                <HealthBadge health={health} />
              </div>
              <div className="truncate font-mono text-[11px] text-muted" title={c.Image}>{imageLabel(c.Image)}</div>
            </div>
          </div>
        </Cell>
        {!compact && (
          <Cell className="w-[50%] max-w-0 py-2">
            <div className="flex min-w-0 flex-col items-start gap-1">
              <PortLinks ports={c.Ports} />
              <LocalLink c={c} />
            </div>
          </Cell>
        )}
        {!compact && <Cell className="whitespace-nowrap py-2 text-muted">{statusText(c.Status)}</Cell>}
        <Cell className="w-px py-2">
          <RowActions>
            {running ? (
              <>
                <Button variant="ghost" size="icon" title="Stop" loading={k("stop")} onClick={() => act({ Id: c.Id, name }, "stop")}><Square /></Button>
                <Button variant="ghost" size="icon" title="Restart" loading={k("restart")} onClick={() => act({ Id: c.Id, name }, "restart")}><RotateCw /></Button>
                {!compact && <Button variant="ghost" size="icon" title="Pause" onClick={() => act({ Id: c.Id, name }, "pause")}><Pause /></Button>}
              </>
            ) : c.State === "paused" ? (
              <Button variant="ghost" size="icon" title="Unpause" onClick={() => act({ Id: c.Id, name }, "unpause")}><Play /></Button>
            ) : (
              <Button variant="ghost" size="icon" title="Start" loading={k("start")} onClick={() => act({ Id: c.Id, name }, "start")}><Play /></Button>
            )}
            <Button variant="ghost" size="icon" title="Remove" loading={k("rm")} onClick={async () => (await remove({ Id: c.Id, name, running })) && selected === c.Id && setSelected(null)}><Trash2 /></Button>
          </RowActions>
        </Cell>
      </Row>
    );
  };

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1">
        <Page
          title="Containers"
          subtitle={`${counts.running} running`}
          search={search}
          onSearch={setSearch}
          actions={
            <>
              <Segmented<Filter>
                value={filter}
                onChange={setFilter}
                options={[{ value: "all", label: "All", count: counts.all }, { value: "running", label: "Running", count: counts.running }, { value: "stopped", label: "Stopped", count: counts.stopped }]}
              />
              <Button size="sm" onClick={() => setCreating("")}><Plus /> Create</Button>
            </>
          }
        >
          <ErrorNote error={error} />
          {rows.length === 0 ? (
            <Empty icon={ContainerIcon} title={data.length ? "No matching containers" : "No containers yet"}>
              {!data.length && <>Create one here, or run <span className="font-mono">docker run -d -p 8080:80 nginx</span> in a terminal.</>}
            </Empty>
          ) : (
            <Table head={compact ? ["Name", ""] : ["Name", "Reach", "Status", ""]}>
              {groups.map((g) => {
                if (!grouped) return g.items.map((c) => row(c, false));
                const open = !collapsed.has(g.key);
                const up = g.items.filter((c) => c.State === "running").length;
                return (
                  <Fragment key={g.key || "standalone"}>
                    <tr className="border-b bg-surface/50">
                      <td colSpan={cols} className="h-9 px-5">
                        <div className="flex items-center gap-2">
                          <button onClick={() => toggle(g.key)} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={open}>
                            {open ? <ChevronDown className="size-3.5 text-muted" /> : <ChevronRight className="size-3.5 text-muted" />}
                            {g.project ? <FileCode2 className="size-3.5 text-primary" /> : <Box className="size-3.5 text-muted" />}
                            <span className="truncate text-[12.5px] font-semibold">{g.project ?? "Standalone"}</span>
                            <span className="shrink-0 text-[11.5px] text-muted">{up} of {g.items.length} running</span>
                          </button>
                          {g.project && (
                            <RowActions>
                              {up < g.items.length && <Button variant="ghost" size="icon" title={`Start ${g.project}`} onClick={() => groupAct(g.items, "start")}><Play /></Button>}
                              {up > 0 && <Button variant="ghost" size="icon" title={`Stop ${g.project}`} onClick={() => groupAct(g.items, "stop")}><Square /></Button>}
                            </RowActions>
                          )}
                        </div>
                      </td>
                    </tr>
                    {open && g.items.map((c) => row(c, true))}
                  </Fragment>
                );
              })}
            </Table>
          )}
        </Page>
      </div>
      {sel && <ContainerDetail key={sel.Id} summary={sel} onClose={() => setSelected(null)} />}
      <CreateContainerDialog image={creating} onClose={() => setCreating(null)} onCreated={(id) => setSelected(id)} />
    </div>
  );
}

// ---- Detail panel ----------------------------------------------------------

const TABS: [string, string][] = [
  ["overview", "Overview"],
  ["logs", "Logs"],
  ["terminal", "Terminal"],
  ["stats", "Stats"],
  ["network", "Network"],
  ["mounts", "Mounts"],
  ["inspect", "Inspect"],
];

function ContainerDetail({ summary, onClose }: { summary: ContainerSummary; onClose: () => void }) {
  const { data: c, error } = useDocker<any>(`/containers/${summary.Id}/json`, null);
  const { busy, act, remove } = useContainerActions();
  const name = containerName(summary);
  const running = summary.State === "running";
  const health = healthOf(summary.Status);
  const project = summary.Labels?.[PROJECT];
  const service = summary.Labels?.[SERVICE];
  const [tab, setTab] = useState("overview");
  const k = (a: string) => busy === `${summary.Id}:${a}`;

  return (
    <div className="flex w-[52%] min-w-[460px] max-w-[760px] flex-col border-l bg-surface">
      <div data-tauri-drag-region className="shrink-0 border-b px-4 py-3">
        <div className="flex items-center gap-2.5">
          <LogoWithState image={summary.Image} state={health === "unhealthy" ? "error" : summary.State} size={32} />
          <h2 className="selectable min-w-0 flex-1 truncate text-[15px] font-semibold">{name}</h2>
          {running ? (
            <>
              <Button variant="secondary" size="sm" loading={k("restart")} onClick={() => act({ Id: summary.Id, name }, "restart")}><RotateCw /> Restart</Button>
              <Button variant="secondary" size="sm" loading={k("stop")} onClick={() => act({ Id: summary.Id, name }, "stop")}><Square /> Stop</Button>
            </>
          ) : (
            <Button size="sm" loading={k("start") || k("unpause")} onClick={() => act({ Id: summary.Id, name }, summary.State === "paused" ? "unpause" : "start")}><Play /> Start</Button>
          )}
          <Button variant="ghost" size="icon" title="Remove" loading={k("rm")} onClick={async () => (await remove({ Id: summary.Id, name, running })) && onClose()}><Trash2 /></Button>
          <Button variant="ghost" size="icon" title="Close" onClick={onClose}><X /></Button>
        </div>
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pl-[42px] text-[11.5px] text-muted">
          <span className="text-fg/80">{statusText(summary.Status)}</span>
          <HealthBadge health={health} />
          <span className="selectable min-w-0 truncate font-mono" title={summary.Image}>{imageLabel(summary.Image)}</span>
          <span className="flex items-center gap-1 font-mono">{shortId(summary.Id)} <CopyButton text={summary.Id} label="Container ID" /></span>
          {project && <span className="flex items-center gap-1"><FileCode2 className="size-3" />{service ? `${project} / ${service}` : project}</span>}
        </div>
      </div>
      <ErrorNote error={error} />
      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabsList>
          {TABS.map(([v, label]) => (
            <TabsTrigger key={v} value={v}>{label}</TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview" className="overflow-auto">{c && <OverviewTab c={c} summary={summary} />}</TabsContent>
        <TabsContent value="logs" className="flex flex-col">
          {tab === "logs" && c && <LogView className="flex-1" tty={c.Config.Tty} path={`/containers/${summary.Id}/logs?follow=1&stdout=1&stderr=1&tail=1000`} />}
        </TabsContent>
        <TabsContent value="terminal" className="flex flex-col">
          {running ? (
            <>
              <div className="flex items-center justify-between border-b px-3 py-1.5 text-[12px] text-muted">
                <span className="font-mono">docker exec -it {name} sh</span>
                <Button variant="ghost" size="sm" onClick={() => core.openTerminalApp(summary.Id)}><SquareTerminal /> Open in Terminal.app</Button>
              </div>
              <div className="min-h-0 flex-1">{tab === "terminal" && <Terminal container={summary.Id} />}</div>
            </>
          ) : (
            <Empty icon={SquareTerminal} title="Container is not running">Start it to open a shell.</Empty>
          )}
        </TabsContent>
        <TabsContent value="stats" className="overflow-auto">
          {running ? tab === "stats" && <StatsPanel id={summary.Id} /> : <Empty title="Container is not running">Start it to see live usage.</Empty>}
        </TabsContent>
        <TabsContent value="network" className="overflow-auto">{c && <NetworkTab c={c} />}</TabsContent>
        <TabsContent value="mounts" className="overflow-auto">{c && <MountsTab c={c} />}</TabsContent>
        <TabsContent value="inspect" className="overflow-auto p-4">{c && <JsonView value={c} />}</TabsContent>
      </Tabs>
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted">{title}</h4>
        {aside}
      </div>
      {children}
    </section>
  );
}

const when = (t?: string) => (!t || t.startsWith("0001") ? null : t);
const SECRET = /(PASS|SECRET|TOKEN|KEY|PRIVATE|CREDENTIAL|AUTH)/i;

function OverviewTab({ c, summary }: { c: any; summary: ContainerSummary }) {
  const [reveal, setReveal] = useState(false);
  const env: [string, string][] = (c.Config.Env ?? []).map((e: string) => {
    const i = e.indexOf("=");
    return i < 0 ? [e, ""] : [e.slice(0, i), e.slice(i + 1)];
  });
  const hidden = env.some(([k]) => SECRET.test(k));
  const started = when(c.State.StartedAt);
  const finished = when(c.State.FinishedAt);
  const policy = c.HostConfig.RestartPolicy;
  const cmd = [...(c.Config.Entrypoint ?? []), ...(c.Config.Cmd ?? [])].join(" ");

  return (
    <div className="space-y-6 p-4">
      <Section title="Reach">
        <Reach c={c} summary={summary} />
      </Section>
      <Section title="Process">
        <KV
          rows={[
            ["Command", <span className="font-mono text-[11.5px]">{cmd || "—"}</span>],
            ["Working directory", <span className="font-mono text-[11.5px]">{c.Config.WorkingDir || "/"}</span>],
            ["User", c.Config.User || "root"],
            ["Hostname", <span className="font-mono text-[11.5px]">{c.Config.Hostname}</span>],
          ]}
        />
      </Section>
      <Section title="Lifecycle">
        <KV
          rows={[
            ["Created", new Date(c.Created).toLocaleString()],
            ["Started", started ? new Date(started).toLocaleString() : "Never"],
            ...(!c.State.Running && finished ? [["Stopped", `${new Date(finished).toLocaleString()} · exit code ${c.State.ExitCode}${c.State.OOMKilled ? " · out of memory" : ""}`] as [string, ReactNode]] : []),
            ["Restart policy", policy?.Name && policy.Name !== "no" ? `${policy.Name}${policy.MaximumRetryCount ? ` (up to ${policy.MaximumRetryCount})` : ""}` : "Never restart"],
            ...(c.RestartCount ? [["Restarts", String(c.RestartCount)] as [string, ReactNode]] : []),
          ]}
        />
      </Section>
      <Section
        title={`Environment · ${env.length}`}
        aside={hidden && <button onClick={() => setReveal((v) => !v)} className="text-[11.5px] text-primary hover:underline">{reveal ? "Hide secrets" : "Show secrets"}</button>}
      >
        {env.length ? (
          <div className="selectable divide-y divide-line/60 rounded-md border bg-bg font-mono text-[11.5px]">
            {env.map(([k, v], i) => (
              <div key={`${k}${i}`} className="grid grid-cols-[minmax(120px,38%)_1fr] gap-3 px-3 py-1.5">
                <span className="truncate text-primary" title={k}>{k}</span>
                <span className="break-all text-fg/80">{SECRET.test(k) && !reveal ? "••••••••" : v || <span className="text-muted">empty</span>}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[12px] text-muted">No environment variables.</p>
        )}
      </Section>
    </div>
  );
}

/** How to get to the container from the Mac: its https name and published ports. */
function Reach({ c, summary }: { c: any; summary: ContainerSummary }) {
  const domains = useDomains();
  const https = localUrl(summary, domains);
  const ports = Object.entries<any>(c.NetworkSettings.Ports ?? {}).sort(([a], [b]) => parseInt(a) - parseInt(b));
  if (!https && !ports.length) return <p className="text-[12px] text-muted">This container doesn't listen on any port.</p>;
  return (
    <div className="divide-y divide-line/60 rounded-md border bg-bg text-[12px]">
      {https && <div className="px-3 py-2"><LocalUrls c={summary} /></div>}
      {ports.map(([p, bindings]) => {
        const hosts = [...new Set<string>((bindings ?? []).map((b: any) => b.HostPort))];
        const tcp = p.endsWith("/tcp");
        return (
          <div key={p} className="flex items-center gap-3 px-3 py-2">
            <span className="w-24 shrink-0 font-mono text-[11.5px] text-muted">{p}</span>
            {hosts.length ? (
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {hosts.map((h) =>
                  tcp ? (
                    <button key={h} onClick={() => openLink(`http://localhost:${h}`)} className="inline-flex items-center gap-1 font-mono text-[11.5px] text-primary hover:underline">
                      localhost:{h} <ExternalLink className="size-2.5" />
                    </button>
                  ) : (
                    <span key={h} className="font-mono text-[11.5px]">localhost:{h}</span>
                  ),
                )}
              </div>
            ) : (
              <span className="text-muted">Not published to the Mac</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function NetworkTab({ c }: { c: any }) {
  const nets = Object.entries<any>(c.NetworkSettings.Networks ?? {});
  if (!nets.length) return <Empty icon={Network} title="No networks">Network mode: {c.HostConfig.NetworkMode || "none"}</Empty>;
  return (
    <div className="space-y-3 p-4">
      {nets.map(([net, n]) => {
        const names = [...new Set<string>([...(n.DNSNames ?? []), ...(n.Aliases ?? [])])].filter((a) => !c.Id.startsWith(a));
        return (
          <div key={net} className="rounded-md border bg-bg">
            <div className="flex items-center justify-between gap-3 border-b px-3 py-2">
              <span className="flex items-center gap-2 font-medium"><Network className="size-3.5 text-muted" />{net}</span>
              <span className="selectable font-mono text-[12px]">{n.IPAddress || "no address"}</span>
            </div>
            <div className="p-3">
              <KV rows={[["Gateway", n.Gateway || "—"], ["MAC address", n.MacAddress || "—"], ["Reachable as", names.join(", ") || "—"]]} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function MountsTab({ c }: { c: any }) {
  const go = useApp((s) => s.go);
  if (!c.Mounts.length) return <Empty icon={HardDrive} title="No mounts">Data written inside this container is lost when it's removed.</Empty>;
  return (
    <div className="p-4">
      <ul className="divide-y divide-line/60 rounded-md border bg-bg">
        {c.Mounts.map((m: any) => (
          <li key={m.Destination} className="px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <Badge variant="primary">{m.Type}</Badge>
              <span className="selectable truncate font-mono text-[12px]">{m.Destination}</span>
              <span className="ml-auto shrink-0 text-[11px] text-muted">{m.RW ? "read-write" : "read-only"}</span>
            </div>
            <div className="mt-1 truncate pl-0.5 text-[11.5px] text-muted">
              from{" "}
              {m.Type === "volume" ? (
                <button onClick={() => go("volumes")} className="font-mono text-primary hover:underline">{m.Name}</button>
              ) : (
                <span className="selectable font-mono">{m.Source}</span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatsPanel({ id }: { id: string }) {
  const [cpu, setCpu] = useState<number[]>([]);
  const [mem, setMem] = useState<number[]>([]);
  const [last, setLast] = useState<any>(null);

  useEffect(() => {
    return openStream(uid("stats"), { path: `/containers/${id}/stats?stream=1`, kind: "json" }, (items) => {
      for (const s of items) {
        const cpuDelta = s.cpu_stats.cpu_usage.total_usage - (s.precpu_stats.cpu_usage?.total_usage ?? 0);
        const sysDelta = s.cpu_stats.system_cpu_usage - (s.precpu_stats.system_cpu_usage ?? 0);
        const ncpu = s.cpu_stats.online_cpus || 1;
        const pct = sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * ncpu * 100 : 0;
        const used = (s.memory_stats.usage ?? 0) - (s.memory_stats.stats?.inactive_file ?? 0);
        setCpu((v) => [...v, pct].slice(-60));
        setMem((v) => [...v, used].slice(-60));
        setLast({ ...s, pct, used, ncpu });
      }
    });
  }, [id]);

  const net = last ? Object.values<any>(last.networks ?? {}).reduce((a, n) => ({ rx: a.rx + n.rx_bytes, tx: a.tx + n.tx_bytes }), { rx: 0, tx: 0 }) : null;
  const blk = last?.blkio_stats?.io_service_bytes_recursive ?? [];
  const io = blk.reduce((a: any, b: any) => ({ r: a.r + (b.op.toLowerCase() === "read" ? b.value : 0), w: a.w + (b.op.toLowerCase() === "write" ? b.value : 0) }), { r: 0, w: 0 });
  const limit = last?.memory_stats.limit ?? 0;

  return (
    <div className="space-y-3 p-4">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2.5 rounded-md border bg-bg p-3">
          <Figure label="CPU" value={last ? last.pct.toFixed(1) : "–"} unit={last ? `% of ${last.ncpu * 100}%` : "%"} />
          <Bar pct={last ? last.pct / last.ncpu : 0} />
          <AreaChart values={cpu} max={last ? last.ncpu * 100 : 100} height={48} format={(v) => `${v.toFixed(1)}%`} />
        </div>
        <div className="space-y-2.5 rounded-md border bg-bg p-3">
          <Figure label="Memory" value={last ? formatBytes(last.used) : "–"} unit={limit ? `of ${formatBytes(limit)}` : ""} />
          <Bar pct={limit ? (last.used / limit) * 100 : 0} />
          <AreaChart values={mem} max={limit || undefined} height={48} format={(v) => formatBytes(v)} />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Small label="Network" lines={net ? [`${formatBytes(net.rx)} in`, `${formatBytes(net.tx)} out`] : ["–"]} />
        <Small label="Disk" lines={[`${formatBytes(io.r)} read`, `${formatBytes(io.w)} written`]} />
        <Small label="Processes" lines={[String(last?.pids_stats?.current ?? "–")]} />
      </div>
    </div>
  );
}

function Figure({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[12px] font-medium text-muted">{label}</span>
      <span className="flex items-baseline gap-1.5">
        <span className="font-rounded text-[22px] font-semibold leading-none tracking-tight tabular-nums">{value}</span>
        <span className="text-[11.5px] text-muted">{unit}</span>
      </span>
    </div>
  );
}

function Bar({ pct }: { pct: number }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
      <div className="h-full rounded-full bg-primary transition-[width] duration-700 ease-out motion-reduce:transition-none" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </div>
  );
}

function Small({ label, lines }: { label: string; lines: string[] }) {
  return (
    <div className="rounded-md border bg-bg p-3">
      <div className="text-[11.5px] text-muted">{label}</div>
      {lines.map((l) => (
        <div key={l} className="mt-1 font-mono text-[12px] tabular-nums">{l}</div>
      ))}
    </div>
  );
}

// ---- Create dialog ---------------------------------------------------------

/** Adds ":latest" when the reference has no tag or digest. */
export function withTag(ref: string) {
  const last = ref.split("/").pop() ?? "";
  return last.includes(":") || ref.includes("@") ? ref : `${ref}:latest`;
}

function parseLines(s: string) {
  return s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
}

function CreateContainerDialog({ image: initialImage, onClose, onCreated }: { image: string | null; onClose: () => void; onCreated: (id: string) => void }) {
  const toast = useApp((s) => s.toast);
  const [image, setImage] = useState("");
  const [name, setName] = useState("");
  const [ports, setPorts] = useState("");
  const [env, setEnv] = useState("");
  const [volumes, setVolumes] = useState("");
  const [cmd, setCmd] = useState("");
  const [restart, setRestart] = useState("no");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (initialImage !== null) {
      setImage(initialImage);
      setName("");
      setPorts("");
      setEnv("");
      setVolumes("");
      setCmd("");
      setRestart("no");
    }
  }, [initialImage]);

  const submit = async () => {
    try {
      if (!image.trim()) throw new Error("Image is required");
      if (name && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) throw new Error("Invalid container name");
      const ExposedPorts: Record<string, {}> = {};
      const PortBindings: Record<string, { HostPort: string }[]> = {};
      for (const p of parseLines(ports)) {
        const m = p.match(/^(\d+):(\d+)(\/(tcp|udp))?$/);
        if (!m) throw new Error(`Invalid port mapping "${p}" (use host:container, e.g. 8080:80)`);
        const key = `${m[2]}/${m[4] ?? "tcp"}`;
        ExposedPorts[key] = {};
        PortBindings[key] = [...(PortBindings[key] ?? []), { HostPort: m[1] }];
      }
      const Env = env.split("\n").map((l) => l.trim()).filter(Boolean);
      for (const e of Env) if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(e)) throw new Error(`Invalid environment variable "${e}" (use KEY=value)`);
      const Binds = parseLines(volumes);
      for (const b of Binds) if (!/^[^:]+:\/[^:]*(:(ro|rw))?$/.test(b)) throw new Error(`Invalid volume "${b}" (use volume-or-/host/path:/container/path)`);
      const body = {
        Image: image.trim(),
        Env,
        ExposedPorts,
        Cmd: cmd.trim() ? cmd.trim().split(/\s+/) : undefined,
        HostConfig: { PortBindings, Binds, RestartPolicy: { Name: restart } },
      };
      const ref = withTag(image.trim());
      const create = () => docker.post<{ Id: string }>(`/containers/create${name ? `?name=${enc(name)}` : ""}`, body);
      let res: { Id: string };
      setBusy("Creating…");
      try {
        res = await create();
      } catch (e) {
        if (!/No such image/i.test(String(e))) throw e;
        setBusy(`Pulling ${ref}…`);
        await new Promise<void>((resolve, reject) => {
          let err: string | undefined;
          openStream(uid("pull"), { method: "POST", path: `/images/create?fromImage=${enc(ref)}`, kind: "json" }, (items) => {
            for (const it of items) if (it.error) err = it.error;
          }, (e) => (e || err ? reject(new Error(e || err)) : resolve()));
        });
        setBusy("Creating…");
        res = await create();
      }
      setBusy("Starting…");
      await docker.post(`/containers/${res.Id}/start`);
      toast("Container started", "success");
      onCreated(res.Id);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={initialImage !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Create container"
        description="Creates and starts a container on the Reckod engine. Missing images are pulled automatically."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={submit} loading={!!busy}>{busy ?? "Create and start"}</Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="Image"><Input value={image} onChange={(e) => setImage(e.target.value)} placeholder="nginx:alpine" /></Field>
          <Field label="Name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-web" /></Field>
          <Field label="Ports" hint="host:container, comma separated"><Input value={ports} onChange={(e) => setPorts(e.target.value)} placeholder="8080:80" /></Field>
          <Field label="Restart policy">
            <Select value={restart} onChange={(e) => setRestart(e.target.value)} className="w-full">
              <option value="no">no</option>
              <option value="always">always</option>
              <option value="unless-stopped">unless-stopped</option>
              <option value="on-failure">on-failure</option>
            </Select>
          </Field>
          <div className="col-span-2"><Field label="Command (optional)"><Input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="overrides the image CMD" /></Field></div>
          <div className="col-span-2"><Field label="Environment" hint="One KEY=value per line"><Textarea rows={3} value={env} onChange={(e) => setEnv(e.target.value)} placeholder="NODE_ENV=production" /></Field></div>
          <div className="col-span-2"><Field label="Volumes" hint="volume-name:/path or /host/path:/path[:ro], one per line"><Textarea rows={2} value={volumes} onChange={(e) => setVolumes(e.target.value)} placeholder="data:/var/lib/data" /></Field></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The main https name, then one per other TCP port. */
function LocalUrls({ c }: { c: ContainerSummary }) {
  const main = mainPort(c);
  const others = [...new Set(c.Ports.filter((p) => p.Type === "tcp" && p.PrivatePort !== main).map((p) => p.PrivatePort))].sort((a, b) => a - b);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex min-w-0 items-center gap-2"><LocalLink c={c} full /><span className="shrink-0 text-[11px] text-muted">→ {main}</span></span>
      {others.map((p) => (
        <span key={p} className="flex min-w-0 items-center gap-2"><LocalLink c={c} port={p} full /><span className="shrink-0 text-[11px] text-muted">→ {p}</span></span>
      ))}
    </div>
  );
}
