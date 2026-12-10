import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Network, Plus, Trash2, X } from "@/components/icons";
import { Badge, Button, Dialog, DialogContent, Field, Input, Select } from "@/components/ui";
import { Cell, CopyButton, Empty, ErrorNote, JsonView, KV, Page, Row, RowActions, RuntimeGate, Table } from "@/components/common";
import { containerName, docker, type ContainerSummary } from "@/lib/api";
import { useAction, useDocker } from "@/lib/hooks";
import { cn, timeAgo } from "@/lib/utils";
import { useApp } from "@/store/app";
import { ContainerChips, LogoWithState } from "@/pages/Containers";

const PROJECT = "com.docker.compose.project";
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const CIDR_RE = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

/** Networks every engine has, and what they mean to someone running containers. */
const BUILTIN: Record<string, string> = {
  bridge: "Containers started without --network join this one. They reach each other by IP only.",
  host: "Shares the VM's network stack. Ports are not isolated, and this is the VM, not your Mac.",
  none: "No networking at all, only loopback.",
  ingress: "Swarm's routing mesh for published service ports.",
  docker_gwbridge: "Connects Swarm overlay networks to the VM's network.",
};

const subnets = (n: any) => (n.IPAM?.Config ?? []).map((c: any) => c.Subnet).filter(Boolean) as string[];

export default function Networks() {
  return (
    <RuntimeGate>
      <NetworkList />
    </RuntimeGate>
  );
}

function NetworkList() {
  const { data, error } = useDocker<any[]>("/networks", []);
  const containers = useDocker<ContainerSummary[]>("/containers/json?all=1", []);
  const info = useDocker<any>("/info", null);
  const ask = useApp((s) => s.ask);
  const { busy, run } = useAction();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const swarm = info.data?.Swarm?.LocalNodeState === "active";

  // The network list has no members: work them out from the containers.
  const members = useMemo(() => {
    const m = new Map<string, ContainerSummary[]>();
    for (const c of containers.data)
      for (const [, n] of Object.entries<any>((c as any).NetworkSettings?.Networks ?? {}))
        if (n.NetworkID) m.set(n.NetworkID, [...(m.get(n.NetworkID) ?? []), c]);
    return m;
  }, [containers.data]);

  const match = (n: any) => !search || `${n.Name} ${n.Driver} ${subnets(n).join(" ")} ${n.Labels?.[PROJECT] ?? ""}`.toLowerCase().includes(search.toLowerCase());
  const own = data.filter((n) => !(n.Name in BUILTIN) && match(n)).sort((a, b) => a.Name.localeCompare(b.Name));
  const system = data.filter((n) => n.Name in BUILTIN && match(n)).sort((a, b) => Object.keys(BUILTIN).indexOf(a.Name) - Object.keys(BUILTIN).indexOf(b.Name));

  const remove = async (n: any) => {
    const m = members.get(n.Id) ?? [];
    if (!(await ask({ title: `Delete network ${n.Name}?`, message: m.length ? `${m.length} container${m.length > 1 ? "s are" : " is"} connected to it (${m.map(containerName).join(", ")}). Docker refuses until they are disconnected or removed.` : "Containers can no longer join it. This can't be undone.", confirmLabel: "Delete", danger: true })))
      return false;
    return run(`rm:${n.Id}`, () => docker.del(`/networks/${n.Id}`), "Network deleted");
  };

  const row = (n: any) => {
    const m = members.get(n.Id) ?? [];
    const builtin = n.Name in BUILTIN;
    const project = n.Labels?.[PROJECT];
    const sn = subnets(n);
    return (
      <Row key={n.Id} onClick={() => setOpen(n.Id)}>
        <Cell className="w-[55%] max-w-0 py-2">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-[30px] shrink-0 items-center justify-center rounded-md border bg-surface-2">
              <Network className={cn("size-3.5", m.length ? "text-primary" : "text-muted")} />
            </span>
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">{n.Name}</span>
                {project && <Badge className="shrink-0">{project}</Badge>}
                {n.Internal && <Badge variant="warning" className="shrink-0">no internet</Badge>}
              </div>
              <div className="truncate text-[11px] text-muted" title={builtin ? BUILTIN[n.Name] : undefined}>
                {builtin ? BUILTIN[n.Name] : <>{n.Driver}{sn.length ? <> · <span className="font-mono">{sn.join(", ")}</span></> : ""} · created {timeAgo(n.Created)}</>}
              </div>
            </div>
          </div>
        </Cell>
        <Cell className="max-w-0 py-2">{m.length ? <ContainerChips items={m.map((c) => ({ c }))} /> : <span className="text-muted">No containers</span>}</Cell>
        <Cell className="w-px py-2">
          <RowActions>
            {!builtin && <Button variant="ghost" size="icon" title="Delete" loading={busy === `rm:${n.Id}`} onClick={() => remove(n)}><Trash2 /></Button>}
          </RowActions>
        </Cell>
      </Row>
    );
  };

  return (
    <Page
      title="Networks"
      subtitle={`${data.length} networks`}
      search={search}
      onSearch={setSearch}
      actions={<Button size="sm" onClick={() => setCreating(true)}><Plus /> Create</Button>}
    >
      <ErrorNote error={error} />
      {own.length + system.length === 0 ? (
        <Empty icon={Network} title="No matching networks" />
      ) : (
        <Table head={["Network", "Containers", ""]}>
          {own.length === 0 && !search && (
            <tr>
              <td colSpan={3} className="px-5 py-4 text-[12px] text-muted">
                No networks of your own yet. Containers on the same network reach each other by name; Compose creates one per project.
              </td>
            </tr>
          )}
          {own.map(row)}
          {system.length > 0 && (
            <tr className="border-b bg-surface/50">
              <td colSpan={3} className="h-8 px-5 text-[11px] font-semibold uppercase tracking-wide text-muted">Built in</td>
            </tr>
          )}
          {system.map(row)}
        </Table>
      )}

      <NetworkDialog id={open} containers={containers.data} onClose={() => setOpen(null)} onRemove={remove} />
      <CreateNetworkDialog open={creating} swarm={swarm} existing={data.map((n) => n.Name)} taken={data.flatMap(subnets)} onClose={() => setCreating(false)} onCreated={(id) => setOpen(id)} />
    </Page>
  );
}

// ---- Details -----------------------------------------------------------------

function NetworkDialog({ id, containers, onClose, onRemove }: { id: string | null; containers: ContainerSummary[]; onClose: () => void; onRemove: (n: any) => Promise<boolean | void> }) {
  const go = useApp((s) => s.go);
  const { busy, run } = useAction();
  const [n, setN] = useState<any>(null);
  const [pick, setPick] = useState("");
  const load = () => id && docker.get(`/networks/${id}`).then(setN).catch(() => {});
  useEffect(() => {
    setN(null);
    setPick("");
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const attached = Object.entries<any>(n?.Containers ?? {});
  const byId = new Map(containers.map((c) => [c.Id, c]));
  const others = containers.filter((c) => !n?.Containers?.[c.Id]);
  const builtin = n && n.Name in BUILTIN;
  const fixed = n && ["host", "none"].includes(n.Name);
  const cfg = n?.IPAM?.Config ?? [];

  const connect = async () => {
    if (!pick || !n) return;
    if (await run("connect", () => docker.post(`/networks/${n.Id}/connect`, { Container: pick }), "Connected")) {
      setPick("");
      load();
    }
  };
  const disconnect = async (cid: string) => {
    if (await run(`dc:${cid}`, () => docker.post(`/networks/${n.Id}/disconnect`, { Container: cid }), "Disconnected")) load();
  };

  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={n?.Name ?? ""}
        description={n ? (builtin ? BUILTIN[n.Name] : `${n.Driver} driver · ${n.Scope} · created ${timeAgo(n.Created)}`) : undefined}
        className="w-[660px]"
        footer={
          <>
            {!builtin && (
              <Button variant="ghost" className="mr-auto text-danger hover:text-danger" disabled={!n} onClick={async () => n && (await onRemove(n)) && onClose()}>
                <Trash2 /> Delete
              </Button>
            )}
            <Button variant="secondary" onClick={onClose}>Done</Button>
          </>
        }
      >
        {n && (
          <div className="space-y-5">
            {cfg.length > 0 && (
              <div className="grid grid-cols-2 gap-3">
                <Fact label="Subnet" value={cfg.map((c: any) => c.Subnet).join(", ")} />
                <Fact label="Gateway" value={cfg.map((c: any) => c.Gateway).filter(Boolean).join(", ") || "—"} />
              </div>
            )}

            <section>
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Connected · {attached.length}</h4>
              <div className="divide-y divide-line/60 rounded-md border bg-bg">
                {attached.map(([cid, a]) => {
                  const c = byId.get(cid);
                  return (
                    <div key={cid} className="flex min-w-0 items-center gap-3 px-3 py-2">
                      {c ? <LogoWithState image={c.Image} state={c.State} size={26} /> : <span className="size-[26px]" />}
                      <button onClick={() => { onClose(); go("containers", `select:${cid}`); }} className="min-w-0 flex-1 truncate text-left text-[12.5px] font-medium hover:text-primary">
                        {a.Name}
                      </button>
                      <span className="selectable shrink-0 font-mono text-[11.5px] text-muted">{a.IPv4Address?.split("/")[0] || "no address"}</span>
                      {!fixed && <Button variant="ghost" size="icon" title="Disconnect" loading={busy === `dc:${cid}`} onClick={() => disconnect(cid)}><X /></Button>}
                    </div>
                  );
                })}
                {!attached.length && <div className="px-3 py-3 text-[12px] text-muted">No running containers are connected. Stopped containers show here once they start.</div>}
                {!fixed && others.length > 0 && (
                  <form className="flex items-center gap-2 px-3 py-2" onSubmit={(e) => { e.preventDefault(); connect(); }}>
                    <Select value={pick} onChange={(e) => setPick(e.target.value)} className="min-w-0 flex-1">
                      <option value="">Connect a container…</option>
                      {others.map((c) => <option key={c.Id} value={c.Id}>{containerName(c)}{c.State !== "running" ? ` (${c.State})` : ""}</option>)}
                    </Select>
                    <Button type="submit" size="sm" variant="secondary" disabled={!pick} loading={busy === "connect"}>Connect</Button>
                  </form>
                )}
              </div>
              {!fixed && <p className="mt-1.5 text-[11.5px] text-muted">{n.Name === "bridge" ? "On the default bridge, containers reach each other by IP only. Use a network of your own to reach them by name." : "Containers here reach each other by name."}</p>}
            </section>

            <section>
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Details</h4>
              <KV
                rows={[
                  ["ID", <span className="flex items-center gap-1 font-mono text-[11.5px]">{n.Id.slice(0, 12)} <CopyButton text={n.Id} label="Network ID" /></span>],
                  ["Internet access", n.Internal ? "None (internal network)" : "Yes"],
                  ["Others can join", n.Attachable ? "Yes, standalone containers can attach" : n.Driver === "overlay" ? "Swarm services only" : "Yes"],
                  ["IPv6", n.EnableIPv6 ? "On" : "Off"],
                  ...(n.Labels?.[PROJECT] ? [["Compose project", n.Labels[PROJECT]] as [string, ReactNode]] : []),
                ]}
              />
            </section>

            <details>
              <summary className="cursor-pointer select-none text-[12px] text-muted hover:text-fg">Raw inspect data</summary>
              <JsonView value={n} className="mt-2" />
            </details>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border bg-bg px-3 py-2.5">
      <div className="text-[11px] text-muted">{label}</div>
      <div className="selectable mt-0.5 font-mono text-[14px] font-medium">{value}</div>
    </div>
  );
}

// ---- Create ------------------------------------------------------------------

function CreateNetworkDialog({ open, swarm, existing, taken, onClose, onCreated }: { open: boolean; swarm: boolean; existing: string[]; taken: string[]; onClose: () => void; onCreated: (id: string) => void }) {
  const { busy, run } = useAction();
  const [name, setName] = useState("");
  const [driver, setDriver] = useState<"bridge" | "overlay">("bridge");
  const [subnet, setSubnet] = useState("");
  const [gateway, setGateway] = useState("");
  const [internal, setInternal] = useState(false);
  const [attachable, setAttachable] = useState(true);
  useEffect(() => {
    if (open) {
      setName("");
      setDriver("bridge");
      setSubnet("");
      setGateway("");
      setInternal(false);
      setAttachable(true);
    }
  }, [open]);

  const n = name.trim();
  const sn = subnet.trim();
  const gw = gateway.trim();
  const problem =
    n && !NAME_RE.test(n) ? "Name: use letters, digits, and . _ - (starting with a letter or digit)." :
    existing.includes(n) ? `A network named ${n} already exists.` :
    sn && !CIDR_RE.test(sn) ? "Subnet must look like 172.30.0.0/16." :
    sn && taken.includes(sn) ? `${sn} is already used by another network.` :
    gw && !IP_RE.test(gw) ? "Gateway must be an IP address like 172.30.0.1." :
    gw && !sn ? "A gateway needs a subnet." : null;

  const cli = [
    "docker network create",
    driver !== "bridge" && `--driver ${driver}`,
    sn && `--subnet ${sn}`,
    gw && `--gateway ${gw}`,
    internal && "--internal",
    driver === "overlay" && attachable && "--attachable",
    n || "<name>",
  ].filter(Boolean).join(" ");

  const create = async () => {
    if (!n || problem) return;
    let id = "";
    const ok = await run("create", async () => {
      const r = await docker.post<{ Id: string }>("/networks/create", {
        Name: n,
        Driver: driver,
        Internal: internal,
        Attachable: driver === "overlay" ? attachable : undefined,
        IPAM: sn ? { Config: [{ Subnet: sn, ...(gw ? { Gateway: gw } : {}) }] } : undefined,
      });
      id = r?.Id ?? "";
    }, "Network created");
    if (ok) {
      onClose();
      if (id) onCreated(id);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Create network"
        description="Containers on the same network can reach each other by name, and stay apart from containers on other networks."
        className="w-[560px]"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={create} loading={busy === "create"} disabled={!n || !!problem}><Plus /> Create network</Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create(); }}>
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="backend" autoComplete="off" spellCheck={false} />
          </Field>

          <div>
            <div className="mb-1.5 text-[12px] font-medium">Kind</div>
            <div className="grid grid-cols-2 gap-2">
              <Choice selected={driver === "bridge"} onClick={() => setDriver("bridge")} title="Bridge" text="For containers on this Mac. The usual choice." />
              <Choice selected={driver === "overlay"} disabled={!swarm} onClick={() => setDriver("overlay")} title="Overlay" text={swarm ? "Spans the nodes of your Swarm." : "Needs Swarm turned on."} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Subnet (optional)" hint="Docker picks a free one if empty."><Input value={subnet} onChange={(e) => setSubnet(e.target.value)} placeholder="172.30.0.0/16" spellCheck={false} /></Field>
            <Field label="Gateway (optional)"><Input value={gateway} onChange={(e) => setGateway(e.target.value)} placeholder="172.30.0.1" disabled={!sn} spellCheck={false} /></Field>
          </div>

          <div className="space-y-2">
            <Toggle checked={internal} onChange={setInternal} title="No internet access" text="Containers can talk to each other but not to the outside." />
            {driver === "overlay" && <Toggle checked={attachable} onChange={setAttachable} title="Let standalone containers join" text="Otherwise only Swarm services can use it." />}
          </div>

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

function Choice({ selected, disabled, onClick, title, text }: { selected: boolean; disabled?: boolean; onClick: () => void; title: string; text: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "rounded-md border bg-bg px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        selected ? "border-primary bg-primary-soft" : "hover:border-primary/40",
      )}
    >
      <div className={cn("text-[12.5px] font-medium", selected && "text-primary")}>{title}</div>
      <div className="mt-0.5 text-[11.5px] text-muted">{text}</div>
    </button>
  );
}

function Toggle({ checked, onChange, title, text }: { checked: boolean; onChange: (v: boolean) => void; title: string; text: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-md border bg-bg px-3 py-2.5">
      <input type="checkbox" className="mt-0.5 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-[12.5px] font-medium">{title}</span>
        <span className="block text-[11.5px] text-muted">{text}</span>
      </span>
    </label>
  );
}
