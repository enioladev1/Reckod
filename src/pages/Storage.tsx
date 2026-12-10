import { useEffect, useState } from "react";
import { Box, Broom, Container, Hammer, HardDrive, Layers, RefreshCw } from "@/components/icons";
import { Button, Card } from "@/components/ui";
import { ErrorNote, Note, Page, RuntimeGate } from "@/components/common";
import { core, docker, type DiskInfo } from "@/lib/api";
import { useAction, useDocker } from "@/lib/hooks";
import { cn, formatBytes } from "@/lib/utils";
import { useApp } from "@/store/app";

export default function Storage() {
  return (
    <RuntimeGate>
      <StorageView />
    </RuntimeGate>
  );
}

const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));

interface Category {
  key: string;
  title: string;
  icon: typeof Box;
  count: number;
  size: number;
  unusedCount: number;
  unused: number;
  unusedLabel: string;
  action: string;
  confirm: string;
  danger?: boolean;
  prune: () => Promise<number>;
}

function StorageView() {
  const df = useDocker<any>("/system/df", null);
  const tick = useApp((s) => s.tick);
  const ask = useApp((s) => s.ask);
  const toast = useApp((s) => s.toast);
  const { busy, run } = useAction();
  const [disk, setDisk] = useState<DiskInfo | null>(null);

  const loadDisk = () => core.disk().then(setDisk).catch(() => setDisk(null));
  useEffect(() => {
    loadDisk();
  }, [tick]);

  const d = df.data;
  const images: any[] = d?.Images ?? [];
  const containers: any[] = d?.Containers ?? [];
  const volumes: any[] = d?.Volumes ?? [];
  const cache: any[] = d?.BuildCache ?? [];
  const sum = (xs: any[], f: (x: any) => number) => xs.reduce((a, x) => a + Math.max(0, f(x) || 0), 0);

  const unusedImages = images.filter((i) => (i.Containers ?? 0) === 0);
  const stopped = containers.filter((c) => c.State !== "running" && c.State !== "paused");
  const unusedVolumes = volumes.filter((v) => (v.UsageData?.RefCount ?? 1) === 0);
  const freeCache = cache.filter((c) => !c.InUse);

  const reclaimed = (r: any) => Number(r?.SpaceReclaimed ?? 0);
  const categories: Category[] = [
    {
      key: "images", title: "Images", icon: Layers,
      count: images.length, size: d?.LayersSize ?? 0,
      unusedCount: unusedImages.length, unused: sum(unusedImages, (i) => i.Size - (i.SharedSize > 0 ? i.SharedSize : 0)),
      unusedLabel: "not used by any container",
      action: "Remove unused",
      confirm: "Removes every image that no container uses. They are pulled or rebuilt again when needed.",
      prune: async () => reclaimed(await docker.post(`/images/prune?filters=${enc({ dangling: ["false"] })}`)),
    },
    {
      key: "containers", title: "Containers", icon: Container,
      count: containers.length, size: sum(containers, (c) => c.SizeRw),
      unusedCount: stopped.length, unused: sum(stopped, (c) => c.SizeRw),
      unusedLabel: "stopped",
      action: "Remove stopped",
      confirm: "Removes all stopped containers and the files they changed. Running containers are not touched.",
      prune: async () => reclaimed(await docker.post("/containers/prune")),
    },
    {
      key: "volumes", title: "Volumes", icon: HardDrive,
      count: volumes.length, size: sum(volumes, (v) => v.UsageData?.Size),
      unusedCount: unusedVolumes.length, unused: sum(unusedVolumes, (v) => v.UsageData?.Size),
      unusedLabel: "not attached to any container",
      action: "Delete unused",
      confirm: "Permanently deletes the data in every volume not attached to a container (including stopped ones that were removed). This cannot be undone.",
      danger: true,
      prune: async () => reclaimed(await docker.post(`/volumes/prune?filters=${enc({ all: ["true"] })}`)),
    },
    {
      key: "cache", title: "Build cache", icon: Hammer,
      count: cache.length, size: sum(cache, (c) => (c.Shared ? 0 : c.Size)),
      unusedCount: freeCache.length, unused: sum(freeCache, (c) => (c.Shared ? 0 : c.Size)),
      unusedLabel: "not in use",
      action: "Clear cache",
      confirm: "Removes cached build layers. The next builds run from scratch.",
      prune: async () => reclaimed(await docker.post("/build/prune?all=true")),
    },
  ];

  const total = categories.reduce((a, c) => a + c.size, 0);
  const totalUnused = categories.reduce((a, c) => a + c.unused, 0);

  /** Prunes, then asks the VM to hand the freed space back to macOS. */
  const prune = async (cats: Category[], withNetworks = false) => {
    let freed = 0;
    for (const c of cats) freed += await c.prune();
    if (withNetworks) await docker.post("/networks/prune");
    await core.trim().catch(() => {});
    toast(`Reclaimed ${formatBytes(freed)}`, "success");
    df.reload();
    // The VM returns freed space to macOS after ~5 s and again after ~30 s.
    setTimeout(loadDisk, 7000);
    setTimeout(loadDisk, 33000);
  };

  const pruneOne = async (c: Category) => {
    if (await ask({ title: QUESTION[c.key], message: c.confirm, confirmLabel: c.action, danger: true })) run(c.key, () => prune([c]));
  };

  const cleanAll = async () => {
    const safe = categories.filter((c) => !c.danger);
    const ok = await ask({
      title: "Clean up unused data?",
      message: "Removes stopped containers, images no container uses, the build cache and unused networks. Volumes (your data) are kept.",
      confirmLabel: "Clean up",
      danger: true,
    });
    if (ok) run("all", () => prune(safe, true));
  };

  return (
    <Page
      title="Storage"
      subtitle="What Docker keeps on disk, and what you can remove"
      actions={
        <>
          <Button variant="ghost" size="icon" title="Refresh" onClick={() => { df.reload(); loadDisk(); }}><RefreshCw /></Button>
          <Button size="sm" loading={busy === "all"} disabled={!!busy || totalUnused === 0} onClick={cleanAll}><Broom /> Clean up unused</Button>
        </>
      }
    >
      <ErrorNote error={df.error} />
      <div className="mx-auto max-w-[1100px] space-y-4 p-5">
        <Card className="p-5">
          <div className="flex flex-wrap gap-x-10 gap-y-4">
            <Figure label="VM disk on this Mac" value={disk ? formatBytes(disk.used) : "—"} sub={disk ? `can grow to ${formatBytes(disk.size)}` : "not created yet"} />
            <Figure label="Docker data" value={formatBytes(total)} sub="images, containers, volumes, cache" />
            <Figure label="Can be removed" value={formatBytes(totalUnused)} sub={totalUnused ? "unused right now" : "nothing unused"} accent={totalUnused > 0} />
          </div>

          {total > 0 && (
            <>
              {/* One segment per kind; its faded part is what nothing uses. */}
              <div className="mt-5 flex h-3 gap-0.5 overflow-hidden rounded-full">
                {categories.filter((c) => c.size > 0).map((c) => {
                  const unusedPct = c.size ? Math.min(100, (c.unused / c.size) * 100) : 0;
                  return (
                    <div key={c.key} className="flex h-full" style={{ width: `${(c.size / total) * 100}%`, minWidth: 4 }} title={`${c.title}: ${formatBytes(c.size)}, ${formatBytes(c.unused)} unused`}>
                      <div className={cn("h-full", COLORS[c.key])} style={{ width: `${100 - unusedPct}%` }} />
                      <div className={cn("h-full opacity-35", COLORS[c.key])} style={{ width: `${unusedPct}%` }} />
                    </div>
                  );
                })}
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted">
                {categories.map((c) => (
                  <span key={c.key} className="flex items-center gap-1.5"><span className={cn("size-2 rounded-sm", COLORS[c.key])} />{c.title}</span>
                ))}
                <span className="ml-auto">Faded = unused</span>
              </div>
            </>
          )}
        </Card>

        <div className="space-y-2">
          {categories.map((c) => (
            <Card key={c.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-surface-2"><c.icon className="size-4 text-muted" /></span>
              <div className="min-w-[160px] flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="text-[13px] font-semibold">{c.title}</span>
                  <span className="text-[12px] tabular-nums text-muted">{formatBytes(c.size)} · {c.count}</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full max-w-[280px] overflow-hidden rounded-full bg-surface-2">
                  <div className="flex h-full" style={{ width: `${total ? Math.max(c.size ? 2 : 0, (c.size / total) * 100) : 0}%` }}>
                    <div className={cn("h-full", COLORS[c.key])} style={{ width: `${c.size ? 100 - (c.unused / c.size) * 100 : 0}%` }} />
                    <div className={cn("h-full opacity-35", COLORS[c.key])} style={{ flex: 1 }} />
                  </div>
                </div>
              </div>
              <div className="w-64 text-right text-[12px]">
                {c.unusedCount > 0 ? (
                  <>
                    <div className="font-medium tabular-nums">{formatBytes(c.unused)} unused</div>
                    <div className="text-[11.5px] text-muted">{c.unusedCount} {c.unusedLabel}</div>
                  </>
                ) : (
                  <span className="text-muted">Nothing unused</span>
                )}
              </div>
              <div className="w-48 text-right">
                <Button size="sm" variant={c.danger ? "danger" : "secondary"} disabled={c.unusedCount === 0 || !!busy} loading={busy === c.key} onClick={() => pruneOne(c)}>
                  {c.action}
                </Button>
              </div>
            </Card>
          ))}
        </div>

        <Note>
          Space freed here goes back to macOS too: the VM disk shrinks a few seconds after a cleanup, and unused space is returned every 15 minutes on its own.
          Volumes hold your data (databases, uploads), so <span className="font-medium">Clean up unused</span> never touches them. Unused networks take no space and are removed with it.
        </Note>
      </div>
    </Page>
  );
}

const QUESTION: Record<string, string> = { images: "Remove unused images?", containers: "Remove stopped containers?", volumes: "Delete unused volumes?", cache: "Clear the build cache?" };
const COLORS: Record<string, string> = { images: "bg-primary", containers: "bg-muted", volumes: "bg-success", cache: "bg-warning" };

function Figure({ label, value, sub, accent }: { label: string; value: string; sub: string; accent?: boolean }) {
  return (
    <div>
      <div className="text-[12px] text-muted">{label}</div>
      <div className={cn("mt-1 font-rounded text-[28px] font-semibold leading-none tracking-tight tabular-nums", accent && "text-primary")}>{value}</div>
      <div className="mt-1 text-[11.5px] text-muted">{sub}</div>
    </div>
  );
}
