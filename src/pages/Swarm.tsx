import { useEffect, useMemo, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, Crown, LogOut, Minus, Plus, Rocket, ScrollText, Server, Trash2, Workflow, X } from "@/components/icons";
import { Badge, Button, Card, Dialog, DialogContent, Field, Input, Segmented } from "@/components/ui";
import { CopyButton, ErrorNote, KV, LogView, Note, Page, RuntimeGate, StatusDot, TaskLog } from "@/components/common";
import { ImageLogo } from "@/components/ImageLogo";
import { core, docker } from "@/lib/api";
import { useAction, useDocker } from "@/lib/hooks";
import { cn, enc, shortId, timeAgo, uid } from "@/lib/utils";
import { useApp } from "@/store/app";
import { withTag } from "@/pages/Containers";

const STACK = "com.docker.stack.namespace";
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const imageOf = (s: any) => (s.Spec.TaskTemplate.ContainerSpec.Image as string).split("@")[0];

export default function Swarm() {
  return (
    <RuntimeGate>
      <SwarmView />
    </RuntimeGate>
  );
}

function SwarmView() {
  const info = useDocker<any>("/info", null);
  const state = info.data?.Swarm?.LocalNodeState as string | undefined;
  if (!info.data) return <Page title="Swarm"><ErrorNote error={info.error} /></Page>;
  if (state === "active" && info.data.Swarm.ControlAvailable) return <SwarmDashboard info={info.data} />;
  if (state === "active") return <WorkerView />;
  return <SwarmInit state={state ?? "inactive"} error={info.data?.Swarm?.Error} />;
}

// ---- Not in a Swarm ----------------------------------------------------------

function SwarmInit({ state, error }: { state: string; error?: string }) {
  const { busy, run } = useAction();
  const [advanced, setAdvanced] = useState(false);
  const [advertise, setAdvertise] = useState("");
  const [join, setJoin] = useState({ token: "", addr: "" });
  const pending = state === "pending";
  return (
    <Page title="Swarm" subtitle={pending ? "joining…" : "off"}>
      <div className="mx-auto max-w-3xl space-y-5 p-6">
        <div className="flex items-start gap-4">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border bg-surface"><Workflow className="size-5 text-primary" /></span>
          <div>
            <h2 className="text-[17px] font-semibold">Run services with Docker Swarm</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              Swarm keeps a set number of copies of each service running, restarts them when they fail, and rolls out updates one by one.
              Deploy a Compose file as a <span className="text-fg">stack</span>, or create single services. The <span className="font-mono">docker service</span> and <span className="font-mono">docker stack</span> commands work too.
            </p>
          </div>
        </div>
        <ErrorNote error={error || null} />
        <div className="grid gap-3 md:grid-cols-2">
          <Card className="flex flex-col p-4">
            <h3 className="text-[13.5px] font-semibold">Start a Swarm here</h3>
            <p className="mt-1 text-[12px] text-muted">This engine becomes the manager of a one-node Swarm, ready for local work.</p>
            {advanced ? (
              <div className="mt-3">
                <Field label="Advertise address" hint="The address other nodes use to reach this one. Empty picks the VM's.">
                  <Input value={advertise} onChange={(e) => setAdvertise(e.target.value)} placeholder="192.168.64.2" spellCheck={false} />
                </Field>
              </div>
            ) : (
              <button onClick={() => setAdvanced(true)} className="mt-2 self-start text-[12px] text-primary hover:underline">Set advertise address…</button>
            )}
            <div className="flex-1" />
            <Button className="mt-4 w-full" loading={busy === "init"} onClick={() => run("init", () => docker.post("/swarm/init", { ListenAddr: "0.0.0.0:2377", AdvertiseAddr: advertise.trim() || undefined }), "Swarm started")}>
              <Workflow /> Start Swarm
            </Button>
          </Card>
          <Card className="flex flex-col p-4">
            <h3 className="text-[13.5px] font-semibold">Join another Swarm</h3>
            <p className="mt-1 text-[12px] text-muted">Get a token on a manager with <span className="font-mono">docker swarm join-token worker</span>.</p>
            <div className="mt-3 space-y-2.5">
              <Field label="Join token"><Input value={join.token} onChange={(e) => setJoin({ ...join, token: e.target.value })} placeholder="SWMTKN-1-…" spellCheck={false} /></Field>
              <Field label="Manager address"><Input value={join.addr} onChange={(e) => setJoin({ ...join, addr: e.target.value })} placeholder="10.0.0.5:2377" spellCheck={false} /></Field>
            </div>
            <Button
              variant="secondary"
              className="mt-4 w-full"
              disabled={!join.token.trim() || !join.addr.trim()}
              loading={busy === "join"}
              onClick={() => run("join", () => docker.post("/swarm/join", { ListenAddr: "0.0.0.0:2377", RemoteAddrs: [join.addr.trim()], JoinToken: join.token.trim() }), "Joined the Swarm")}
            >
              Join Swarm
            </Button>
          </Card>
        </div>
        <Note>The Reckod VM is private to this Mac, so other machines can only join it if ports 2377, 7946 and 4789/udp are forwarded to it. A one-node Swarm needs nothing extra.</Note>
      </div>
    </Page>
  );
}

function WorkerView() {
  const ask = useApp((s) => s.ask);
  const { busy, run } = useAction();
  return (
    <Page title="Swarm" subtitle="worker">
      <div className="mx-auto flex max-w-md flex-col items-center p-10 text-center">
        <span className="flex size-11 items-center justify-center rounded-xl border bg-surface"><Server className="size-5 text-muted" /></span>
        <h2 className="mt-3 text-[15px] font-semibold">This engine is a worker</h2>
        <p className="mt-1 text-[12.5px] text-muted">It runs tasks the managers give it. Services and nodes are managed from a manager node.</p>
        <Button
          variant="danger"
          className="mt-5"
          loading={busy === "leave"}
          onClick={async () => {
            if (await ask({ title: "Leave the Swarm?", message: "This node leaves the cluster. The managers move its tasks to other nodes.", confirmLabel: "Leave", danger: true }))
              run("leave", () => docker.post("/swarm/leave"), "Left the Swarm");
          }}
        >
          <LogOut /> Leave Swarm
        </Button>
      </div>
    </Page>
  );
}

// ---- Manager -------------------------------------------------------------------

function SwarmDashboard({ info }: { info: any }) {
  const swarm = useDocker<any>("/swarm", null);
  const nodes = useDocker<any[]>("/nodes", []);
  const services = useDocker<any[]>("/services?status=true", []);
  const tasks = useDocker<any[]>("/tasks", []);
  const ask = useApp((s) => s.ask);
  const runTask = useApp((s) => s.runTask);
  const { busy, run } = useAction();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [stackTask, setStackTask] = useState<string | null>(null);
  const [stackFile, setStackFile] = useState<string | null>(null);

  const stacks = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of services.data) {
      const ns = s.Spec.Labels?.[STACK];
      if (ns) m.set(ns, (m.get(ns) ?? 0) + 1);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [services.data]);

  // Failures still relevant: the service exists and wants the task running.
  const failed = tasks.data
    .filter((t) => ["failed", "rejected"].includes(t.Status?.State) && services.data.some((s) => s.ID === t.ServiceID))
    .sort((a, b) => Date.parse(b.UpdatedAt) - Date.parse(a.UpdatedAt))
    .slice(0, 5);
  const runningTasks = tasks.data.filter((t) => t.Status?.State === "running").length;
  const wanted = services.data.reduce((a, s) => a + (s.ServiceStatus?.DesiredTasks ?? 0), 0);
  const ready = nodes.data.filter((n) => n.Status?.State === "ready").length;

  const nodeName = (id: string) => nodes.data.find((n) => n.ID === id)?.Description?.Hostname ?? shortId(id);
  const svcName = (id: string) => services.data.find((s) => s.ID === id)?.Spec?.Name ?? shortId(id);

  const scale = (svc: any, replicas: number) =>
    replicas >= 0 &&
    run(`scale:${svc.ID}`, async () => {
      const cur = await docker.get(`/services/${svc.ID}`);
      await docker.post(`/services/${svc.ID}/update?version=${cur.Version.Index}`, { ...cur.Spec, Mode: { Replicated: { Replicas: replicas } } });
    });
  const removeService = async (s: any) => {
    if (!(await ask({ title: `Remove service ${s.Spec.Name}?`, message: "All its copies are stopped and removed.", confirmLabel: "Remove", danger: true }))) return false;
    return run(`rm:${s.ID}`, () => docker.del(`/services/${s.ID}`), "Service removed");
  };
  const removeStack = async (name: string) => {
    if (!(await ask({ title: `Remove stack ${name}?`, message: "Its services, networks, configs and secrets are removed. Volumes are kept.", confirmLabel: "Remove", danger: true }))) return;
    const id = uid("stack");
    setStackTask(id);
    runTask(`Remove stack ${name}`, (t) => core.stackRm(t, name), id);
  };
  const deploy = (file: string, name: string) => {
    const id = uid("stack");
    setStackTask(id);
    runTask(`Deploy stack ${name}`, (t) => core.stackDeploy(t, file, name), id);
  };

  const sel = services.data.find((s) => s.ID === selected);

  return (
    <Page
      title="Swarm"
      subtitle={`${info.Swarm.Nodes} node${info.Swarm.Nodes > 1 ? "s" : ""} · ${info.Swarm.Managers} manager${info.Swarm.Managers > 1 ? "s" : ""}`}
      actions={
        <>
          <Button
            variant="ghost"
            size="sm"
            className="text-danger hover:text-danger"
            loading={busy === "leave"}
            onClick={async () => {
              if (await ask({ title: "Leave and end the Swarm?", message: "This node is the manager, so leaving removes every service and stack it manages. Containers started with docker run are not affected.", confirmLabel: "Leave Swarm", danger: true }))
                run("leave", () => docker.post("/swarm/leave?force=true"), "Left the Swarm");
            }}
          >
            <LogOut /> Leave
          </Button>
          <Button variant="secondary" size="sm" onClick={async () => {
            const file = await open({ filters: [{ name: "Compose file", extensions: ["yml", "yaml"] }] });
            if (typeof file === "string") setStackFile(file);
          }}><Rocket /> Deploy stack</Button>
          <Button size="sm" onClick={() => setCreating(true)}><Plus /> Create service</Button>
        </>
      }
    >
      <div className="flex h-full">
        <div className="min-w-0 flex-1 overflow-auto">
          <div className="space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-x-1 gap-y-1 px-1 text-[12.5px] text-muted">
              <Fig>{ready}</Fig>&nbsp;of&nbsp;<Fig>{nodes.data.length}</Fig>&nbsp;node{nodes.data.length === 1 ? "" : "s"} ready
              <Dot />
              <Fig>{services.data.length}</Fig>&nbsp;service{services.data.length === 1 ? "" : "s"}{stacks.length ? <>&nbsp;in&nbsp;<Fig>{stacks.length}</Fig>&nbsp;stack{stacks.length === 1 ? "" : "s"}</> : null}
              <Dot />
              <Fig>{runningTasks}</Fig>&nbsp;of&nbsp;<Fig>{wanted}</Fig>&nbsp;copies running
              {failed.length > 0 && <><Dot /><span className="font-medium text-danger">{failed.length} recent failure{failed.length > 1 ? "s" : ""}</span></>}
            </div>

            {failed.length > 0 && (
              <Card className="border-danger/30">
                <div className="flex items-center gap-2 border-b border-danger/20 px-4 py-2.5 text-[12.5px] font-semibold text-danger"><AlertTriangle className="size-3.5" /> Recent failures</div>
                <ul className="divide-y divide-line/60">
                  {failed.map((t) => (
                    <li key={t.ID} className="flex min-w-0 items-center gap-3 px-4 py-2 text-[12px]">
                      <button onClick={() => setSelected(t.ServiceID)} className="shrink-0 font-medium hover:text-primary">{svcName(t.ServiceID)}.{t.Slot ?? shortId(t.NodeID)}</button>
                      <span className="min-w-0 flex-1 truncate text-danger" title={t.Status.Err}>{t.Status.Err || t.Status.State}</span>
                      <span className="shrink-0 text-muted">{timeAgo(t.UpdatedAt)}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            <div className={cn("grid gap-4", !sel && "lg:grid-cols-[minmax(0,1fr)_300px]")}>
              <Card className="min-w-0">
                <div className="border-b px-4 py-2.5 text-[12.5px] font-semibold">Services</div>
                {services.data.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 px-4 py-8 text-center text-[12.5px] text-muted">
                    No services yet. Create one, or deploy a Compose file as a stack.
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => setCreating(true)}><Plus /> Create service</Button>
                    </div>
                  </div>
                ) : (
                  <ul className="divide-y divide-line/60">
                    {services.data
                      .slice()
                      .sort((a, b) => a.Spec.Name.localeCompare(b.Spec.Name))
                      .map((s) => (
                        <ServiceRow
                          key={s.ID}
                          s={s}
                          selected={selected === s.ID}
                          scaling={busy === `scale:${s.ID}`}
                          onOpen={() => setSelected(selected === s.ID ? null : s.ID)}
                          onScale={(n) => scale(s, n)}
                        />
                      ))}
                  </ul>
                )}
              </Card>

              <div className={cn("space-y-4", sel && "grid gap-4 space-y-0 md:grid-cols-2")}>
                <Card>
                  <div className="border-b px-4 py-2.5 text-[12.5px] font-semibold">Nodes</div>
                  <ul className="divide-y divide-line/60">
                    {nodes.data.map((n) => (
                      <li key={n.ID} className="flex items-center gap-2.5 px-4 py-2.5">
                        <StatusDot state={n.Status.State === "ready" ? "running" : "error"} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 truncate text-[12.5px] font-medium">
                            {n.Description.Hostname}
                            {n.ManagerStatus?.Leader && <Crown className="size-3 shrink-0 text-warning" />}
                          </div>
                          <div className="truncate text-[11px] text-muted">
                            {n.ManagerStatus?.Leader ? "leader" : n.Spec.Role}
                            {n.Spec.Availability !== "active" ? ` · ${n.Spec.Availability}` : ""} · Engine {n.Description.Engine.EngineVersion}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </Card>
                <Card>
                  <div className="border-b px-4 py-2.5 text-[12.5px] font-semibold">Stacks</div>
                  {stacks.length === 0 ? (
                    <p className="px-4 py-3 text-[12px] text-muted">None deployed. Use Deploy stack with a Compose file.</p>
                  ) : (
                    <ul className="divide-y divide-line/60">
                      {stacks.map(([name, count]) => (
                        <li key={name} className="group flex items-center gap-2 px-4 py-2">
                          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{name}</span>
                          <span className="text-[11px] text-muted">{count} service{count === 1 ? "" : "s"}</span>
                          <Button variant="ghost" size="icon" title="Remove stack" className="opacity-60 group-hover:opacity-100" onClick={() => removeStack(name)}><Trash2 /></Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
                {swarm.data && <JoinCard swarm={swarm.data} info={info} />}
              </div>
            </div>

            {stackTask && (
              <div className="relative">
                <TaskLog taskId={stackTask} className="h-48" />
                <Button variant="ghost" size="icon" className="absolute right-1 top-0.5" title="Hide output" onClick={() => setStackTask(null)}><X /></Button>
              </div>
            )}
          </div>
        </div>
        {sel && (
          <ServicePanel
            key={sel.ID}
            s={sel}
            tasks={tasks.data.filter((t) => t.ServiceID === sel.ID)}
            nodeName={nodeName}
            onClose={() => setSelected(null)}
            onRemove={async () => (await removeService(sel)) && setSelected(null)}
          />
        )}
      </div>

      <CreateServiceDialog open={creating} existing={services.data.map((s) => s.Spec.Name)} onClose={() => setCreating(false)} onCreated={(id) => setSelected(id)} />
      <DeployStackDialog file={stackFile} existing={stacks.map(([n]) => n)} onClose={() => setStackFile(null)} onDeploy={deploy} />
    </Page>
  );
}

const Fig = ({ children }: { children: ReactNode }) => <span className="font-semibold tabular-nums text-fg">{children}</span>;
const Dot = () => <span className="px-1.5 text-line">·</span>;

/** One cell per wanted copy, filled when that copy runs. */
function Replicas({ running, desired }: { running: number; desired: number }) {
  const n = Math.min(desired, 16);
  return (
    <div className="flex items-center gap-1" title={`${running} of ${desired} running`}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={cn("size-2.5 rounded-[3px] transition-colors", i < running ? "bg-success" : "border border-line bg-surface-2")} />
      ))}
      {desired > n && <span className="text-[11px] text-muted">+{desired - n}</span>}
      {desired === 0 && <span className="text-[11px] text-muted">scaled to 0</span>}
    </div>
  );
}

function ServiceRow({ s, selected, scaling, onOpen, onScale }: { s: any; selected: boolean; scaling: boolean; onOpen: () => void; onScale: (n: number) => void }) {
  const desired = s.Spec.Mode?.Replicated?.Replicas as number | undefined;
  const running = s.ServiceStatus?.RunningTasks ?? 0;
  const want = s.ServiceStatus?.DesiredTasks ?? desired ?? 0;
  const stack = s.Spec.Labels?.[STACK];
  const ports = (s.Endpoint?.Ports ?? []) as any[];
  const updating = s.UpdateStatus?.State && !["completed", "rollback_completed"].includes(s.UpdateStatus.State);
  return (
    <li onClick={onOpen} className={cn("flex min-w-0 cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-surface-2/60", selected && "bg-primary-soft hover:bg-primary-soft")}>
      <span className="relative shrink-0">
        <ImageLogo reference={imageOf(s)} size={30} />
        <StatusDot state={want === 0 ? "exited" : running >= want ? "running" : "starting"} className="absolute -bottom-0.5 -right-0.5 size-2.5 ring-2 ring-bg" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium">{s.Spec.Name}</span>
          {stack && <Badge className="shrink-0">{stack}</Badge>}
          {updating && <Badge variant="warning" className="shrink-0">{s.UpdateStatus.State.replace("_", " ")}</Badge>}
        </div>
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted">
          <span className="truncate font-mono">{imageOf(s)}</span>
          {ports.map((p) => <span key={`${p.PublishedPort}/${p.Protocol}`} className="shrink-0 rounded bg-primary-soft px-1 font-mono text-primary">{p.PublishedPort}:{p.TargetPort}</span>)}
        </div>
      </div>
      <div className="hidden w-36 shrink-0 sm:block"><Replicas running={running} desired={want} /></div>
      {desired !== undefined ? (
        <div className="flex shrink-0 items-center rounded-md border bg-bg" onClick={(e) => e.stopPropagation()}>
          <Button variant="ghost" size="icon" title="One fewer" disabled={desired === 0 || scaling} onClick={() => onScale(desired - 1)}><Minus /></Button>
          <span className="w-6 text-center text-[12.5px] tabular-nums">{desired}</span>
          <Button variant="ghost" size="icon" title="One more" disabled={scaling} onClick={() => onScale(desired + 1)}><Plus /></Button>
        </div>
      ) : (
        <Badge className="shrink-0" title="One copy on every node">global</Badge>
      )}
    </li>
  );
}

// ---- Service panel -------------------------------------------------------------

function ServicePanel({ s, tasks, nodeName, onClose, onRemove }: { s: any; tasks: any[]; nodeName: (id: string) => string; onClose: () => void; onRemove: () => void }) {
  const [logs, setLogs] = useState(false);
  const desired = s.Spec.Mode?.Replicated?.Replicas;
  const ports = (s.Endpoint?.Ports ?? []) as any[];
  const spec = s.Spec.TaskTemplate.ContainerSpec;
  const sorted = tasks.slice().sort((a, b) => (a.DesiredState === "running" ? 0 : 1) - (b.DesiredState === "running" ? 0 : 1) || Date.parse(b.UpdatedAt) - Date.parse(a.UpdatedAt)).slice(0, 30);
  return (
    <div className="flex w-[44%] min-w-[400px] max-w-[620px] flex-col border-l bg-surface">
      <div className="shrink-0 border-b px-4 py-3">
        <div className="flex items-center gap-2.5">
          <ImageLogo reference={imageOf(s)} size={32} />
          <div className="min-w-0 flex-1">
            <h2 className="selectable truncate text-[15px] font-semibold">{s.Spec.Name}</h2>
            <div className="truncate font-mono text-[11px] text-muted">{imageOf(s)}</div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setLogs(true)}><ScrollText /> Logs</Button>
          <Button variant="ghost" size="icon" title="Remove service" onClick={onRemove}><Trash2 /></Button>
          <Button variant="ghost" size="icon" title="Close" onClick={onClose}><X /></Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4">
        <KV
          rows={[
            ["Copies", desired !== undefined ? `${s.ServiceStatus?.RunningTasks ?? 0} of ${desired} running` : `One on every node (${s.ServiceStatus?.RunningTasks ?? 0} running)`],
            ["Ports", ports.length ? <span className="font-mono text-[11.5px]">{ports.map((p) => `${p.PublishedPort} → ${p.TargetPort}/${p.Protocol}`).join(", ")}</span> : "None published"],
            ["Command", <span className="font-mono text-[11.5px]">{[...(spec.Command ?? []), ...(spec.Args ?? [])].join(" ") || "Image default"}</span>],
            ["Stack", s.Spec.Labels?.[STACK] ?? "—"],
            ["Created", `${new Date(s.CreatedAt).toLocaleString()}`],
            ["Last updated", timeAgo(s.UpdatedAt)],
            ["ID", <span className="flex items-center gap-1 font-mono text-[11.5px]">{shortId(s.ID)} <CopyButton text={s.ID} label="Service ID" /></span>],
          ]}
        />
        <section>
          <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Copies · {tasks.length}</h4>
          <div className="divide-y divide-line/60 rounded-md border bg-bg">
            {sorted.map((t) => {
              const st = t.Status.State;
              const bad = ["failed", "rejected"].includes(st);
              return (
                <div key={t.ID} className={cn("px-3 py-2 text-[12px]", t.DesiredState !== "running" && "opacity-60")}>
                  <div className="flex items-center gap-2">
                    <StatusDot state={st === "running" ? "running" : bad ? "error" : ["preparing", "starting", "assigned", "pending"].includes(st) ? "starting" : "exited"} />
                    <span className="font-medium">#{t.Slot ?? shortId(t.NodeID)}</span>
                    <span className="text-muted">on {nodeName(t.NodeID)}</span>
                    <span className={cn("ml-auto", bad ? "text-danger" : "text-muted")}>{st}</span>
                    <span className="w-24 text-right text-muted">{timeAgo(t.UpdatedAt)}</span>
                  </div>
                  {t.Status.Err && <div className="mt-1 break-all pl-4 text-[11.5px] text-danger">{t.Status.Err}</div>}
                </div>
              );
            })}
            {!tasks.length && <div className="px-3 py-3 text-[12px] text-muted">No copies yet.</div>}
          </div>
          <p className="mt-1.5 text-[11.5px] text-muted">Faded rows are old copies Swarm replaced; it keeps a few for history.</p>
        </section>
      </div>
      <Dialog open={logs} onOpenChange={setLogs}>
        <DialogContent title={`${s.Spec.Name} logs`} className="h-[75vh] w-[860px] [&>div:nth-child(2)]:p-0">
          <LogView className="h-full" path={`/services/${enc(s.ID)}/logs?follow=1&stdout=1&stderr=1&tail=500&details=0`} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function JoinCard({ swarm, info }: { swarm: any; info: any }) {
  const [role, setRole] = useState<"Worker" | "Manager">("Worker");
  const addr = info.Swarm.RemoteManagers?.[0]?.Addr ?? `${info.Swarm.NodeAddr}:2377`;
  const cmd = `docker swarm join --token ${swarm.JoinTokens[role]} ${addr}`;
  return (
    <Card>
      <div className="flex items-center justify-between border-b px-4 py-2 text-[12.5px] font-semibold">
        Add a node
        <Segmented<"Worker" | "Manager"> value={role} onChange={setRole} options={[{ value: "Worker", label: "Worker" }, { value: "Manager", label: "Manager" }]} />
      </div>
      <div className="space-y-2 p-4">
        <p className="text-[11.5px] text-muted">Run this on the other machine:</p>
        <div className="flex items-center gap-1.5 rounded-md border bg-bg px-2.5 py-2 font-mono text-[11px]">
          <span className="min-w-0 flex-1 truncate" title={cmd}>{cmd}</span>
          <CopyButton text={cmd} label="Join command" />
        </div>
        <p className="text-[11px] text-muted">Needs ports 2377, 7946 and 4789/udp forwarded to the Reckod VM. Swarm started {timeAgo(swarm.CreatedAt)}.</p>
      </div>
    </Card>
  );
}

// ---- Create service ------------------------------------------------------------

function CreateServiceDialog({ open, existing, onClose, onCreated }: { open: boolean; existing: string[]; onClose: () => void; onCreated: (id: string) => void }) {
  const { busy, run } = useAction();
  const [name, setName] = useState("");
  const [image, setImage] = useState("nginx:alpine");
  const [mode, setMode] = useState<"replicated" | "global">("replicated");
  const [replicas, setReplicas] = useState(1);
  const [ports, setPorts] = useState("");
  useEffect(() => {
    if (open) {
      setName("");
      setImage("nginx:alpine");
      setMode("replicated");
      setReplicas(1);
      setPorts("");
    }
  }, [open]);

  const n = name.trim();
  const img = image.trim();
  const portList = ports.split(",").map((p) => p.trim()).filter(Boolean);
  const badPort = portList.find((p) => !/^\d{1,5}:\d{1,5}(\/(tcp|udp))?$/.test(p));
  const problem =
    n && !NAME_RE.test(n) ? "Name: use letters, digits, and . _ - (starting with a letter or digit)." :
    existing.includes(n) ? `A service named ${n} already exists.` :
    badPort ? `“${badPort}” isn't published:target, like 8080:80.` : null;
  const cli = [
    "docker service create",
    n && `--name ${n}`,
    mode === "global" ? "--mode global" : replicas !== 1 && `--replicas ${replicas}`,
    ...portList.map((p) => `-p ${p}`),
    img ? withTag(img) : "<image>",
  ].filter(Boolean).join(" ");

  const create = async () => {
    if (!n || !img || problem) return;
    let id = "";
    const ok = await run("create", async () => {
      const r = await docker.post<{ ID: string }>("/services/create", {
        Name: n,
        TaskTemplate: { ContainerSpec: { Image: withTag(img) } },
        Mode: mode === "global" ? { Global: {} } : { Replicated: { Replicas: replicas } },
        EndpointSpec: {
          Ports: portList.map((p) => {
            const [pair, proto] = p.split("/");
            const [pub, tgt] = pair.split(":").map(Number);
            return { PublishedPort: pub, TargetPort: tgt, Protocol: proto ?? "tcp" };
          }),
        },
      });
      id = r?.ID ?? "";
    }, "Service created");
    if (ok) {
      onClose();
      if (id) onCreated(id);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Create service"
        description="Swarm keeps the copies you ask for running, and replaces any that stop."
        className="w-[560px]"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={create} loading={busy === "create"} disabled={!n || !img || !!problem}><Plus /> Create service</Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create(); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="web" autoComplete="off" spellCheck={false} /></Field>
            <Field label="Image">
              <div className="relative">
                <span className="absolute left-1.5 top-1/2 -translate-y-1/2"><ImageLogo reference={img || "?"} size={20} /></span>
                <Input value={image} onChange={(e) => setImage(e.target.value)} className="pl-8" spellCheck={false} />
              </div>
            </Field>
          </div>
          <div className="flex items-end gap-4">
            <div>
              <div className="mb-1.5 text-[12px] font-medium">Copies</div>
              <Segmented<"replicated" | "global"> value={mode} onChange={setMode} options={[{ value: "replicated", label: "A set number" }, { value: "global", label: "One per node" }]} />
            </div>
            {mode === "replicated" && (
              <div className="flex items-center rounded-md border bg-bg">
                <Button type="button" variant="ghost" size="icon" disabled={replicas === 0} onClick={() => setReplicas((r) => Math.max(0, r - 1))}><Minus /></Button>
                <span className="w-8 text-center text-[13px] font-medium tabular-nums">{replicas}</span>
                <Button type="button" variant="ghost" size="icon" onClick={() => setReplicas((r) => r + 1)}><Plus /></Button>
              </div>
            )}
          </div>
          <Field label="Published ports (optional)" hint="published:target, comma separated, e.g. 8080:80. Any node answers on the published port.">
            <Input value={ports} onChange={(e) => setPorts(e.target.value)} placeholder="8080:80" spellCheck={false} />
          </Field>
          {problem && <p className="text-[11.5px] text-danger">{problem}</p>}
          <SameAs cli={cli} />
          <button type="submit" hidden />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeployStackDialog({ file, existing, onClose, onDeploy }: { file: string | null; existing: string[]; onClose: () => void; onDeploy: (file: string, name: string) => void }) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (file) setName((file.split("/").slice(-2, -1)[0] ?? "stack").toLowerCase().replace(/[^a-z0-9_-]/g, ""));
  }, [file]);
  const n = name.trim();
  const problem = n && !/^[a-z0-9][a-z0-9_-]*$/.test(n) ? "Use lowercase letters, digits, _ and -." : null;
  const cli = `docker stack deploy -c ${file?.replace(/^\/Users\/[^/]+/, "~") ?? ""} ${n || "<name>"}`;
  const deploy = () => {
    if (!file || !n || problem) return;
    onDeploy(file, n);
    onClose();
  };
  return (
    <Dialog open={!!file} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Deploy stack"
        description="Runs every service in the Compose file on the Swarm. Deploying again to the same name updates it in place."
        className="w-[560px]"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={deploy} disabled={!n || !!problem}><Rocket /> {existing.includes(n) ? "Update stack" : "Deploy"}</Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); deploy(); }}>
          <Field label="Stack name" hint={existing.includes(n) ? `${n} is already deployed; its services will be updated.` : "Prefixes every service, network and volume of the stack."}>
            <Input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
          </Field>
          {problem && <p className="text-[11.5px] text-danger">{problem}</p>}
          <SameAs cli={cli} />
          <button type="submit" hidden />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SameAs({ cli }: { cli: string }) {
  return (
    <div className="rounded-md border bg-bg p-3">
      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Same as</div>
      <div className="flex items-center gap-2 font-mono text-[11.5px]">
        <span className="selectable min-w-0 flex-1 break-all">{cli}</span>
        <CopyButton text={cli} label="Command" />
      </div>
    </div>
  );
}
