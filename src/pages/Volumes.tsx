import { useEffect, useMemo, useState } from "react";
import { Eraser, HardDrive, Plus, Trash2 } from "@/components/icons";
import { Badge, Button, Dialog, DialogContent, Field, Input, Segmented, Textarea } from "@/components/ui";
import { Cell, CopyButton, Empty, ErrorNote, JsonView, KV, Page, Row, RowActions, RuntimeGate, Table } from "@/components/common";
import { containerName, docker, type ContainerSummary } from "@/lib/api";
import { useAction, useDocker } from "@/lib/hooks";
import { cn, enc, formatBytes, timeAgo } from "@/lib/utils";
import { useApp } from "@/store/app";
import { ContainerChips, LogoWithState } from "@/pages/Containers";

interface Volume {
  Name: string;
  Driver: string;
  CreatedAt: string;
  Labels: Record<string, string> | null;
  Mountpoint: string;
  Scope: string;
  Options: Record<string, string> | null;
}

interface Use {
  container: ContainerSummary;
  destination: string;
  rw: boolean;
}

type Filter = "all" | "used" | "unused";

const PROJECT = "com.docker.compose.project";
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
/** Volumes Docker made for a container's VOLUME without a name: 64 hex characters. */
const anonymous = (v: Volume) => "com.docker.volume.anonymous" in (v.Labels ?? {}) || /^[0-9a-f]{64}$/.test(v.Name);

export default function Volumes() {
  return (
    <RuntimeGate>
      <VolumeList />
    </RuntimeGate>
  );
}

function VolumeList() {
  const { data, error } = useDocker<{ Volumes: Volume[] | null }>("/volumes", { Volumes: [] });
  const df = useDocker<any>("/system/df?type=volume", null);
  const containers = useDocker<ContainerSummary[]>("/containers/json?all=1", []);
  const ask = useApp((s) => s.ask);
  const toast = useApp((s) => s.toast);
  const { busy, run } = useAction();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const uses = useMemo(() => {
    const m = new Map<string, Use[]>();
    for (const c of containers.data)
      for (const mt of (c.Mounts ?? []) as any[])
        if (mt.Type === "volume" && mt.Name) m.set(mt.Name, [...(m.get(mt.Name) ?? []), { container: c, destination: mt.Destination, rw: mt.RW !== false }]);
    return m;
  }, [containers.data]);
  const sizes = useMemo(() => {
    const m = new Map<string, number>();
    for (const v of df.data?.Volumes ?? []) if (v.UsageData?.Size >= 0) m.set(v.Name, v.UsageData.Size);
    return m;
  }, [df.data]);

  const all = data.Volumes ?? [];
  const used = (v: Volume) => (uses.get(v.Name)?.length ?? 0) > 0;
  const counts = { all: all.length, used: all.filter(used).length, unused: all.filter((v) => !used(v)).length };
  const volumes = all
    .filter((v) => (filter === "all" ? true : filter === "used" ? used(v) : !used(v)))
    .filter((v) => !search || `${v.Name} ${v.Labels?.[PROJECT] ?? ""}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => Date.parse(b.CreatedAt) - Date.parse(a.CreatedAt));
  const total = [...sizes.values()].reduce((a, b) => a + b, 0);
  const largest = Math.max(1, ...sizes.values());

  const remove = async (v: Volume) => {
    const u = uses.get(v.Name) ?? [];
    if (u.length) return toast(`${v.Name} is used by ${u.map((x) => containerName(x.container)).join(", ")}. Remove those containers first.`, "error");
    const size = sizes.get(v.Name);
    if (await ask({ title: `Delete volume ${label(v)}?`, message: `The volume and its data${size ? ` (${formatBytes(size)})` : ""} will be deleted. This can't be undone.`, confirmLabel: "Delete", danger: true }))
      return run(`rm:${v.Name}`, () => docker.del(`/volumes/${enc(v.Name)}`), "Volume deleted");
    return false;
  };

  return (
    <Page
      title="Volumes"
      subtitle={`${all.length} volumes${sizes.size ? ` · ${formatBytes(total)}` : ""}`}
      search={search}
      onSearch={setSearch}
      actions={
        <>
          <Segmented<Filter>
            value={filter}
            onChange={setFilter}
            options={[{ value: "all", label: "All", count: counts.all }, { value: "used", label: "In use", count: counts.used }, { value: "unused", label: "Unused", count: counts.unused }]}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={!counts.unused}
            loading={busy === "prune"}
            onClick={async () => {
              if (await ask({ title: `Delete ${counts.unused} unused volume${counts.unused === 1 ? "" : "s"}?`, message: "Every volume no container uses will be deleted with its data. This can't be undone.", confirmLabel: "Delete unused", danger: true }))
                run("prune", async () => {
                  const r = await docker.post(`/volumes/prune?filters=${enc(JSON.stringify({ all: ["true"] }))}`);
                  toast(`Deleted ${r?.VolumesDeleted?.length ?? 0} volumes, freed ${formatBytes(r?.SpaceReclaimed ?? 0)}`, "success");
                });
            }}
          >
            <Eraser /> Delete unused
          </Button>
          <Button size="sm" onClick={() => setCreating(true)}><Plus /> Create</Button>
        </>
      }
    >
      <ErrorNote error={error} />
      {volumes.length === 0 ? (
        <Empty icon={HardDrive} title={all.length ? "No matching volumes" : "No volumes yet"}>
          {!all.length && <>Volumes keep container data when containers are removed. Create one here, or mount one with <span className="font-mono">-v data:/data</span>.</>}
        </Empty>
      ) : (
        <Table head={["Volume", "Size", "Used by", ""]}>
          {volumes.map((v) => {
            const u = uses.get(v.Name) ?? [];
            const size = sizes.get(v.Name);
            const project = v.Labels?.[PROJECT];
            return (
              <Row key={v.Name} onClick={() => setOpen(v.Name)}>
                <Cell className="w-[55%] max-w-0 py-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-[30px] shrink-0 items-center justify-center rounded-md border bg-surface-2">
                      <HardDrive className={cn("size-3.5", u.length ? "text-primary" : "text-muted")} />
                    </span>
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={cn("truncate font-medium", anonymous(v) && "font-mono text-[12px]")} title={v.Name}>{label(v)}</span>
                        {anonymous(v) && <Badge>anonymous</Badge>}
                        {project && <Badge className="shrink-0">{project}</Badge>}
                      </div>
                      <div className="text-[11px] text-muted">created {timeAgo(v.CreatedAt)}{v.Driver !== "local" ? ` · ${v.Driver}` : ""}</div>
                    </div>
                  </div>
                </Cell>
                <Cell className="w-36 py-2">
                  {size === undefined ? (
                    <span className="text-muted">{df.data ? "—" : "…"}</span>
                  ) : (
                    <div className="space-y-1">
                      <div className="tabular-nums">{formatBytes(size)}</div>
                      <div className="h-1 w-24 overflow-hidden rounded-full bg-surface-2">
                        <div className="h-full rounded-full bg-primary/70" style={{ width: `${Math.max(size ? 3 : 0, (size / largest) * 100)}%` }} />
                      </div>
                    </div>
                  )}
                </Cell>
                <Cell className="max-w-0 py-2">
                  {u.length ? <ContainerChips items={u.map((x) => ({ c: x.container, title: `${containerName(x.container)} → ${x.destination}` }))} /> : <span className="text-muted">Unused</span>}
                </Cell>
                <Cell className="w-px py-2">
                  <RowActions>
                    <Button variant="ghost" size="icon" title="Delete" loading={busy === `rm:${v.Name}`} onClick={() => remove(v)}><Trash2 /></Button>
                  </RowActions>
                </Cell>
              </Row>
            );
          })}
        </Table>
      )}

      <CreateVolumeDialog open={creating} existing={all.map((v) => v.Name)} onClose={() => setCreating(false)} onCreated={(n) => setOpen(n)} />
      <VolumeDialog name={open} uses={open ? uses.get(open) ?? [] : []} size={open ? sizes.get(open) : undefined} onClose={() => setOpen(null)} onRemove={remove} />
    </Page>
  );
}

const label = (v: Volume) => (anonymous(v) ? v.Name.slice(0, 12) : v.Name);

// ---- Details -----------------------------------------------------------------

function VolumeDialog({ name, uses, size, onClose, onRemove }: { name: string | null; uses: Use[]; size?: number; onClose: () => void; onRemove: (v: Volume) => Promise<boolean | void> }) {
  const go = useApp((s) => s.go);
  const [v, setV] = useState<Volume | null>(null);
  useEffect(() => {
    setV(null);
    if (name) docker.get<Volume>(`/volumes/${enc(name)}`).then(setV).catch(() => {});
  }, [name]);
  const labels = Object.entries(v?.Labels ?? {});
  const options = Object.entries(v?.Options ?? {});

  return (
    <Dialog open={!!name} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={name ? (v && anonymous(v) ? `Anonymous volume ${label(v)}` : name) : ""}
        description={v ? `${v.Driver} driver · created ${timeAgo(v.CreatedAt)}` : undefined}
        className="w-[640px]"
        footer={
          <>
            <Button variant="ghost" className="mr-auto text-danger hover:text-danger" disabled={!v || uses.length > 0} title={uses.length ? "Remove the containers using it first" : undefined} onClick={async () => v && (await onRemove(v)) && onClose()}>
              <Trash2 /> Delete
            </Button>
            <Button variant="secondary" onClick={onClose}>Done</Button>
          </>
        }
      >
        {v && (
          <div className="space-y-5">
            <div className="flex items-baseline gap-2">
              <span className="font-rounded text-[26px] font-semibold leading-none tracking-tight tabular-nums">{size === undefined ? "—" : formatBytes(size)}</span>
              <span className="text-[12px] text-muted">of data</span>
            </div>

            <section>
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Used by</h4>
              {uses.length ? (
                <ul className="divide-y divide-line/60 rounded-md border bg-bg">
                  {uses.map((u) => (
                    <li key={u.container.Id}>
                      <button onClick={() => { onClose(); go("containers", `select:${u.container.Id}`); }} className="flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left hover:bg-surface-2/60">
                        <LogoWithState image={u.container.Image} state={u.container.State} size={26} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-medium">{containerName(u.container)}</span>
                          <span className="block truncate font-mono text-[11px] text-muted">mounted at {u.destination}</span>
                        </span>
                        <span className="shrink-0 text-[11px] text-muted">{u.rw ? "read-write" : "read-only"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12px] text-muted">No container uses this volume. Mount it with <span className="font-mono text-fg/80">-v {name}:/data</span>.</p>
              )}
            </section>

            <section>
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Details</h4>
              <KV
                rows={[
                  ["Name", <span className="flex items-center gap-1 font-mono text-[11.5px]"><span className="break-all">{v.Name}</span><CopyButton text={v.Name} label="Volume name" /></span>],
                  ["Location in the VM", <span className="font-mono text-[11.5px]">{v.Mountpoint}</span>],
                  ["Created", new Date(v.CreatedAt).toLocaleString()],
                  ...(options.length ? [["Driver options", <span className="font-mono text-[11.5px]">{options.map(([k, x]) => `${k}=${x}`).join(", ")}</span>] as [string, React.ReactNode]] : []),
                ]}
              />
            </section>

            {labels.length > 0 && (
              <section>
                <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Labels · {labels.length}</h4>
                <div className="selectable divide-y divide-line/60 rounded-md border bg-bg font-mono text-[11.5px]">
                  {labels.map(([k, x]) => (
                    <div key={k} className="grid grid-cols-[minmax(140px,45%)_1fr] gap-3 px-3 py-1.5">
                      <span className="truncate text-primary" title={k}>{k}</span>
                      <span className="break-all text-fg/80">{x}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <details className="group">
              <summary className="cursor-pointer select-none text-[12px] text-muted hover:text-fg">Raw inspect data</summary>
              <JsonView value={v} className="mt-2" />
            </details>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---- Create ------------------------------------------------------------------

function CreateVolumeDialog({ open, existing, onClose, onCreated }: { open: boolean; existing: string[]; onClose: () => void; onCreated: (name: string) => void }) {
  const { busy, run } = useAction();
  const [name, setName] = useState("");
  const [labels, setLabels] = useState("");
  useEffect(() => {
    if (open) {
      setName("");
      setLabels("");
    }
  }, [open]);

  const n = name.trim();
  const labelLines = labels.split("\n").map((l) => l.trim()).filter(Boolean);
  const badLabel = labelLines.find((l) => !/^[^=\s]+=/.test(l));
  // Docker returns the existing volume for a taken name instead of failing.
  const problem =
    n && !NAME_RE.test(n) ? "Use letters, digits, and . _ - (starting with a letter or digit)." :
    existing.includes(n) ? `A volume named ${n} already exists.` :
    badLabel ? `“${badLabel}” isn't key=value.` : null;
  const cli = `docker volume create${labelLines.map((l) => ` --label ${l.includes(" ") ? `"${l}"` : l}`).join("")}${n ? ` ${n}` : ""}`;

  const create = async () => {
    if (problem) return;
    let created = n;
    const ok = await run("create", async () => {
      const r = await docker.post<{ Name: string }>("/volumes/create", {
        Name: n || undefined,
        Labels: Object.fromEntries(labelLines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])),
      });
      created = r?.Name ?? n;
    }, "Volume created");
    if (ok) {
      onClose();
      if (created) onCreated(created);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Create volume"
        description="A volume stores data outside a container, so it survives when the container is removed or rebuilt."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={create} loading={busy === "create"} disabled={!!problem}><Plus /> Create volume</Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create(); }}>
          <Field label="Name" hint={problem && n ? undefined : "Leave empty and Docker picks a random name."}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="app-data" className={cn(problem && n && "border-danger/60")} autoComplete="off" spellCheck={false} />
            {problem && (n || badLabel) && <p className="mt-1 text-[11.5px] text-danger">{problem}</p>}
          </Field>
          <Field label="Labels (optional)" hint="One key=value per line, to tag volumes for your own scripts or filters.">
            <Textarea rows={2} value={labels} onChange={(e) => setLabels(e.target.value)} placeholder="team=web" spellCheck={false} />
          </Field>
          <div className="rounded-md border bg-bg p-3">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Same as</div>
            <div className="flex items-center gap-2 font-mono text-[11.5px]">
              <span className="selectable min-w-0 flex-1 break-all">{cli}</span>
              <CopyButton text={cli} label="Command" />
            </div>
            <div className="mt-2 text-[11.5px] text-muted">
              Mount it in a container with <span className="font-mono text-fg/80">-v {n || "app-data"}:/data</span>
            </div>
          </div>
          <button type="submit" hidden />
        </form>
      </DialogContent>
    </Dialog>
  );
}
