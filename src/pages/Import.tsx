import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowRightLeft, CheckCircle2, Download, HardDrive, Loader2, RefreshCw } from "@/components/icons";
import { Badge, Button, Card } from "@/components/ui";
import { Empty, Page, RuntimeGate, StatusDot, TaskLog } from "@/components/common";
import { ImageLogo } from "@/components/ImageLogo";
import { containerName, core, type ImportInventory } from "@/lib/api";
import { cn, formatBytes, uid } from "@/lib/utils";
import { useApp } from "@/store/app";

export default function Import() {
  return (
    <RuntimeGate>
      <ImportView />
    </RuntimeGate>
  );
}

const PROJECT = "com.docker.compose.project";

function ImportView() {
  const runTask = useApp((s) => s.runTask);
  const toast = useApp((s) => s.toast);
  const [inv, setInv] = useState<ImportInventory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [containers, setContainers] = useState<Set<string>>(new Set());
  const [images, setImages] = useState<Set<string>>(new Set());
  const [volumes, setVolumes] = useState<Set<string>>(new Set());
  const [start, setStart] = useState(true);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [waitingForDesktop, setWaitingForDesktop] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      setInv(await core.importInventory());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);
  // After "Open Docker Desktop": look again every 3 s for up to 2 minutes.
  useEffect(() => {
    if (!waitingForDesktop || inv?.source) return setWaitingForDesktop(false);
    let n = 0;
    const t = setInterval(async () => {
      const next = await core.importInventory().catch(() => null);
      if (next?.source || ++n > 40) {
        clearInterval(t);
        if (next) setInv(next);
        setWaitingForDesktop(false);
      }
    }, 3000);
    return () => clearInterval(t);
  }, [waitingForDesktop]);

  const has = useMemo(
    () => ({
      containers: new Set(inv?.existing.containers ?? []),
      images: new Set(inv?.existing.images ?? []),
      tags: new Set(inv?.existing.tags ?? []),
      volumes: new Set(inv?.existing.volumes ?? []),
    }),
    [inv],
  );
  // Image IDs differ between image stores, so tags count too.
  const imageHere = (i: ImportInventory["images"][number]) => has.images.has(i.Id) || !!i.RepoTags?.some((t) => has.tags.has(t));
  const imageList = useMemo(() => (inv?.images ?? []).filter((i) => i.RepoTags?.some((t) => t !== "<none>:<none>")), [inv]);
  const total = containers.size + images.size + volumes.size;

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, key: string) => {
    const next = new Set(set);
    next.has(key) ? next.delete(key) : next.add(key);
    setter(next);
  };

  const importNow = async () => {
    const id = uid("import");
    setTaskId(id);
    setRunning(true);
    const ok = await runTask(
      `Import ${total} item${total === 1 ? "" : "s"} from Docker Desktop`,
      (t) => core.importRun(t, { containers: [...containers], images: [...images], volumes: [...volumes], start }),
      id,
    );
    setRunning(false);
    if (ok) {
      toast("Import finished", "success");
      setContainers(new Set());
      setImages(new Set());
      setVolumes(new Set());
    }
    load();
  };

  if (loading && !inv) {
    return (
      <Page title="Import" subtitle="from Docker Desktop">
        <div className="flex items-center gap-2 p-6 text-[12.5px] text-muted"><Loader2 className="size-4 animate-spin" /> Looking for Docker Desktop…</div>
      </Page>
    );
  }

  const parts = [
    containers.size && `${containers.size} container${containers.size === 1 ? "" : "s"}`,
    images.size && `${images.size} image${images.size === 1 ? "" : "s"}`,
    volumes.size && `${volumes.size} volume${volumes.size === 1 ? "" : "s"}`,
  ].filter(Boolean);

  return (
    <Page title="Import" subtitle="from Docker Desktop" actions={<Button variant="ghost" size="icon" title="Look again" onClick={load}><RefreshCw /></Button>}>
      {error && <div className="p-5 text-[12.5px] text-danger">{error}</div>}
      {!inv?.source ? (
        <Empty icon={Download} title="Docker Desktop isn't running">
          <p className="max-w-md">Reckod reads your containers, images and volumes through Docker Desktop's engine, so it needs to be running while you import. Nothing in it is changed.</p>
          <Button
            className="mt-4"
            loading={waitingForDesktop}
            onClick={async () => {
              try {
                await core.importOpenDesktop();
                setWaitingForDesktop(true);
              } catch (e) {
                toast(String(e), "error");
              }
            }}
          >
            {waitingForDesktop ? "Waiting for Docker Desktop…" : "Open Docker Desktop"}
          </Button>
        </Empty>
      ) : (
        <div className="flex min-h-full flex-col">
          <div className="mx-auto w-full max-w-[1000px] flex-1 space-y-4 p-5">
            <Card className="flex items-start gap-4 p-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-surface-2"><ArrowRightLeft className="size-4 text-primary" /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-semibold">Connected to Docker Desktop</span>
                  <Badge variant="success">Engine {inv.source.version}</Badge>
                </div>
                <ul className="mt-2 grid gap-x-6 gap-y-1 text-[12px] text-muted md:grid-cols-2">
                  <Point>Docker Desktop is only read; it stays as it is.</Point>
                  <Point>Containers are recreated with the same settings, images, volumes and networks.</Point>
                  <Point>Volumes are copied with their data, owners and links.</Point>
                  <Point>Anything already in Reckod under the same name is left alone.</Point>
                </ul>
                <p className="mt-2 text-[11.5px] text-muted">Files changed inside a container but outside its volumes are not copied.</p>
              </div>
            </Card>

            <Section
              title="Containers"
              count={inv.containers.length}
              selected={containers.size}
              selectable={inv.containers.filter((c) => !has.containers.has(containerName(c))).map((c) => c.Id)}
              onAll={(ids) => setContainers(new Set(ids))}
            >
              {inv.containers.map((c) => {
                const name = containerName(c);
                const done = has.containers.has(name);
                return (
                  <Item key={c.Id} checked={containers.has(c.Id)} disabled={done} onChange={() => toggle(containers, setContainers, c.Id)}>
                    <ImageLogo reference={c.Image} size={26} />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">{name}</span>
                        {c.Labels?.[PROJECT] && <Badge className="shrink-0">{c.Labels[PROJECT]}</Badge>}
                      </span>
                      <span className="block truncate font-mono text-[11px] text-muted">{c.Image}</span>
                    </span>
                    <span className={cn("flex w-20 shrink-0 items-center justify-end gap-1.5 text-[11.5px]", c.State === "running" ? "text-success" : "text-muted")}>
                      <StatusDot state={c.State} />{c.State}
                    </span>
                    <Here done={done} />
                  </Item>
                );
              })}
            </Section>

            <Section
              title="Images"
              count={imageList.length}
              selected={images.size}
              selectable={imageList.filter((i) => !imageHere(i)).map((i) => i.RepoTags![0])}
              onAll={(ids) => setImages(new Set(ids))}
            >
              {imageList.map((i) => {
                const tag = i.RepoTags![0];
                const done = imageHere(i);
                return (
                  <Item key={i.Id} checked={images.has(tag)} disabled={done} onChange={() => toggle(images, setImages, tag)}>
                    <ImageLogo reference={tag} size={26} />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {tag}
                      {i.RepoTags!.length > 1 && <span className="ml-1.5 text-[11px] font-normal text-muted">+{i.RepoTags!.length - 1} tags</span>}
                    </span>
                    <span className="w-20 shrink-0 text-right text-[11.5px] tabular-nums text-muted">{formatBytes(i.Size)}</span>
                    <Here done={done} />
                  </Item>
                );
              })}
            </Section>

            <Section
              title="Volumes"
              count={inv.volumes.length}
              selected={volumes.size}
              selectable={inv.volumes.filter((v) => !has.volumes.has(v.Name) && v.Driver === "local").map((v) => v.Name)}
              onAll={(ids) => setVolumes(new Set(ids))}
            >
              {inv.volumes.map((v) => {
                const done = has.volumes.has(v.Name);
                const size = v.UsageData?.Size;
                return (
                  <Item key={v.Name} checked={volumes.has(v.Name)} disabled={done || v.Driver !== "local"} onChange={() => toggle(volumes, setVolumes, v.Name)}>
                    <span className="flex size-[26px] shrink-0 items-center justify-center rounded-md border bg-surface-2"><HardDrive className="size-3.5 text-muted" /></span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={v.Name}>{v.Name}</span>
                    {v.Labels?.[PROJECT] && <Badge className="shrink-0">{v.Labels[PROJECT]}</Badge>}
                    {v.Driver !== "local" && <Badge variant="warning" className="shrink-0">{v.Driver} driver</Badge>}
                    <span className="w-20 shrink-0 text-right text-[11.5px] tabular-nums text-muted">{size != null && size >= 0 ? formatBytes(size) : ""}</span>
                    <Here done={done} />
                  </Item>
                );
              })}
            </Section>

            {taskId && (
              <div>
                <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Import log</h4>
                <TaskLog taskId={taskId} className="max-h-80" />
              </div>
            )}
          </div>

          <div className="sticky bottom-0 border-t bg-surface/95 backdrop-blur">
            <div className="mx-auto flex w-full max-w-[1000px] flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
              <label className="flex cursor-pointer items-center gap-2 text-[12.5px]">
                <input type="checkbox" className="accent-primary" checked={start} onChange={(e) => setStart(e.target.checked)} />
                Start the ones running in Docker Desktop
              </label>
              <span className="ml-auto text-[12px] text-muted">{parts.length ? parts.join(", ") : "Pick what to bring over"}</span>
              <Button disabled={!total || running} loading={running} onClick={importNow}>
                <Download /> {total ? `Import ${total}` : "Import"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}

function Point({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-1.5">
      <CheckCircle2 className="mt-0.5 size-3 shrink-0 text-success" />
      <span>{children}</span>
    </li>
  );
}

function Here({ done }: { done: boolean }) {
  return <span className="w-20 shrink-0 text-right">{done && <Badge variant="success">In Reckod</Badge>}</span>;
}

/** A list with a select-all checkbox in its header. */
function Section({ title, count, selected, selectable, onAll, children }: { title: string; count: number; selected: number; selectable: string[]; onAll: (ids: string[]) => void; children: ReactNode }) {
  const all = selectable.length > 0 && selected >= selectable.length;
  const some = selected > 0 && !all;
  return (
    <Card>
      <div className="flex items-center gap-3 border-b px-3.5 py-2.5">
        {selectable.length > 0 && (
          <input
            type="checkbox"
            className="accent-primary"
            checked={all}
            ref={(el) => {
              if (el) el.indeterminate = some;
            }}
            onChange={() => onAll(all ? [] : selectable)}
            aria-label={`Select all ${title.toLowerCase()}`}
          />
        )}
        <span className="text-[12.5px] font-semibold">{title}</span>
        <span className="text-[12px] text-muted">{selected ? `${selected} of ${selectable.length} selected` : count}</span>
        {selectable.length === 0 && count > 0 && <span className="ml-auto flex items-center gap-1 text-[11.5px] text-success"><CheckCircle2 className="size-3.5" /> All in Reckod</span>}
      </div>
      {count === 0 ? <div className="px-3.5 py-3 text-[12px] text-muted">None in Docker Desktop.</div> : <div className="max-h-80 overflow-auto">{children}</div>}
    </Card>
  );
}

function Item({ checked, disabled, onChange, children }: { checked: boolean; disabled?: boolean; onChange: () => void; children: ReactNode }) {
  return (
    <label className={cn("flex min-w-0 items-center gap-3 border-b border-line/60 px-3.5 py-2 text-[12.5px] last:border-0", disabled ? "opacity-55" : "cursor-pointer hover:bg-surface-2/60")}>
      <input type="checkbox" className="accent-primary" checked={checked && !disabled} disabled={disabled} onChange={onChange} />
      {children}
    </label>
  );
}
