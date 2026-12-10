import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Download, Eraser, Info, Layers, Play, Search, Tag, Trash2, Upload, XCircle } from "@/components/icons";
import { Badge, Button, Dialog, DialogContent, Field, Input, Segmented, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui";
import { Cell, CopyButton, Empty, ErrorNote, JsonView, KV, Page, Row, RowActions, RuntimeGate, Table, TaskLog } from "@/components/common";
import { ImageLogo } from "@/components/ImageLogo";
import { core, docker, openStream, type ContainerSummary } from "@/lib/api";
import { useAction, useDocker } from "@/lib/hooks";
import { cn, enc, formatBytes, shortId, timeAgo, uid } from "@/lib/utils";
import { useApp } from "@/store/app";
import { withTag } from "@/pages/Containers";

interface ImageSummary {
  Id: string;
  RepoTags: string[] | null;
  RepoDigests: string[] | null;
  Size: number;
  Created: number;
  Containers: number;
}

type Use = "all" | "used" | "unused";

export default function Images() {
  return (
    <RuntimeGate>
      <ImageList />
    </RuntimeGate>
  );
}

function ImageList() {
  const { data, error } = useDocker<ImageSummary[]>("/images/json", []);
  const containers = useDocker<ContainerSummary[]>("/containers/json?all=1", []);
  const go = useApp((s) => s.go);
  const ask = useApp((s) => s.ask);
  const intent = useApp((s) => s.intent);
  const clearIntent = useApp((s) => s.clearIntent);
  const { busy, run } = useAction();
  const [search, setSearch] = useState("");
  const [use, setUse] = useState<Use>("all");
  const [pullOpen, setPullOpen] = useState(false);
  const [inspect, setInspect] = useState<ImageSummary | null>(null);
  const [tagging, setTagging] = useState<ImageSummary | null>(null);
  const [pushing, setPushing] = useState<string | null>(null);

  useEffect(() => {
    if (intent === "pull") {
      setPullOpen(true);
      clearIntent();
    }
  }, [intent, clearIntent]);

  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of containers.data) m.set(c.ImageID, (m.get(c.ImageID) ?? 0) + 1);
    return m;
  }, [containers.data]);

  const all = useMemo(() => {
    const out: { img: ImageSummary; repo: string; tag: string }[] = [];
    for (const img of data) {
      const tags = img.RepoTags?.filter((t) => t !== "<none>:<none>") ?? [];
      if (!tags.length) out.push({ img, repo: "<none>", tag: "<none>" });
      for (const t of tags) {
        const i = t.lastIndexOf(":");
        out.push({ img, repo: t.slice(0, i), tag: t.slice(i + 1) });
      }
    }
    return out.sort((a, b) => b.img.Created - a.img.Created);
  }, [data]);
  const used = (r: { img: ImageSummary }) => (usage.get(r.img.Id) ?? 0) > 0;
  const counts = { all: all.length, used: all.filter(used).length, unused: all.filter((r) => !used(r)).length };
  const rows = all
    .filter((r) => (use === "all" ? true : use === "used" ? used(r) : !used(r)))
    .filter((r) => !search || `${r.repo}:${r.tag} ${r.img.Id}`.toLowerCase().includes(search.toLowerCase()));

  const total = data.reduce((a, i) => a + i.Size, 0);

  const remove = async (r: { img: ImageSummary; repo: string; tag: string }) => {
    const ref = r.repo === "<none>" ? r.img.Id : `${r.repo}:${r.tag}`;
    const inUse = usage.get(r.img.Id) ?? 0;
    if (!(await ask({ title: `Remove ${r.repo === "<none>" ? shortId(r.img.Id) : ref}?`, message: inUse ? `This image is used by ${inUse} container(s). Removing it will fail unless those containers are removed first.` : "The image will be deleted from the Reckod engine.", confirmLabel: "Remove", danger: true })))
      return;
    run(`rm:${ref}`, () => docker.del(`/images/${enc(ref)}`), "Image removed");
  };

  return (
    <Page
      title="Images"
      subtitle={`${data.length} images · ${formatBytes(total)}`}
      search={search}
      onSearch={setSearch}
      actions={
        <>
          <Segmented<Use>
            value={use}
            onChange={setUse}
            options={[{ value: "all", label: "All", count: counts.all }, { value: "used", label: "In use", count: counts.used }, { value: "unused", label: "Unused", count: counts.unused }]}
          />
          <Button
            variant="secondary"
            size="sm"
            loading={busy === "prune"}
            title="Remove untagged images no container uses"
            onClick={async () => {
              if (await ask({ title: "Remove untagged images?", message: "Images without a tag that no container uses will be deleted.", confirmLabel: "Remove", danger: true }))
                run("prune", async () => {
                  const r = await docker.post(`/images/prune?filters=${enc(JSON.stringify({ dangling: ["true"] }))}`);
                  useApp.getState().toast(`Freed ${formatBytes(r?.SpaceReclaimed ?? 0)}`, "success");
                });
            }}
          >
            <Eraser /> Clean up
          </Button>
          <Button size="sm" onClick={() => setPullOpen(true)}><Download /> Pull</Button>
        </>
      }
    >
      <ErrorNote error={error} />
      {rows.length === 0 ? (
        <Empty icon={Layers} title={all.length ? "No matching images" : "No images yet"}>
          {!all.length && "Pull an image from Docker Hub or another registry, or build one from a Dockerfile."}
        </Empty>
      ) : (
        <Table head={["Image", "Size", "Used by", ""]}>
          {rows.map((r) => {
            const untagged = r.repo === "<none>";
            const ref = untagged ? r.img.Id : `${r.repo}:${r.tag}`;
            const n = usage.get(r.img.Id) ?? 0;
            return (
              <Row key={`${r.img.Id}-${r.repo}-${r.tag}`} onClick={() => setInspect(r.img)}>
                <Cell className="w-full max-w-0 py-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <ImageLogo reference={r.repo} size={30} />
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={cn("truncate font-medium", untagged && "text-muted")} title={untagged ? undefined : r.repo}>{untagged ? "Untagged" : r.repo}</span>
                        {!untagged && <Badge variant={r.tag === "latest" ? "primary" : "default"} className="max-w-[40%] shrink-0 truncate font-mono">{r.tag}</Badge>}
                      </div>
                      <div className="flex items-center gap-1 text-[11px] text-muted">
                        <span className="font-mono">{shortId(r.img.Id)}</span>
                        <CopyButton text={r.img.Id} label="Image ID" />
                        <span>· created {timeAgo(r.img.Created)}</span>
                      </div>
                    </div>
                  </div>
                </Cell>
                <Cell className="whitespace-nowrap py-2 tabular-nums">{formatBytes(r.img.Size)}</Cell>
                <Cell className="whitespace-nowrap py-2">
                  {n ? <span className="text-success">{n} container{n > 1 ? "s" : ""}</span> : <span className="text-muted">Unused</span>}
                </Cell>
                <Cell className="w-px py-2">
                  <RowActions>
                    <Button variant="ghost" size="icon" title="Run" disabled={untagged} onClick={() => go("containers", `create:${ref}`)}><Play /></Button>
                    <Button variant="ghost" size="icon" title="Tag" onClick={() => setTagging(r.img)}><Tag /></Button>
                    <Button variant="ghost" size="icon" title="Push" disabled={untagged} onClick={() => setPushing(ref)}><Upload /></Button>
                    <Button variant="ghost" size="icon" title="Details" onClick={() => setInspect(r.img)}><Info /></Button>
                    <Button variant="ghost" size="icon" title="Remove" loading={busy === `rm:${ref}`} onClick={() => remove(r)}><Trash2 /></Button>
                  </RowActions>
                </Cell>
              </Row>
            );
          })}
        </Table>
      )}
      <PullDialog open={pullOpen} onClose={() => setPullOpen(false)} />
      <InspectDialog image={inspect} onClose={() => setInspect(null)} />
      <TagDialog image={tagging} onClose={() => setTagging(null)} />
      <PushDialog reference={pushing} onClose={() => setPushing(null)} />
    </Page>
  );
}

// ---- Pull: one field that searches Docker Hub as you type --------------------

const POPULAR = ["nginx", "redis", "postgres", "node", "python", "mysql", "alpine", "ubuntu"];

type Layer = { status: string; current?: number; total?: number };

/** 0..1 for a layer: downloading is the first half, extracting the second. */
function layerDone(l: Layer) {
  if (/^(Pull complete|Already exists)/.test(l.status)) return 1;
  const f = l.total ? Math.min(1, (l.current ?? 0) / l.total) : 0;
  if (l.status === "Downloading") return 0.5 * f;
  if (/^(Verifying|Download complete)/.test(l.status)) return 0.5;
  if (l.status === "Extracting") return 0.5 + 0.5 * f;
  return 0;
}

const stars = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

function PullDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useApp((s) => s.toast);
  const go = useApp((s) => s.go);
  const [ref, setRef] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [layers, setLayers] = useState<Record<string, Layer>>({});
  const [status, setStatus] = useState("");
  const [phase, setPhase] = useState<"idle" | "pulling" | "done" | "error">("idle");
  const [target, setTarget] = useState("");
  const closeRef = useRef<() => void>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => closeRef.current?.(), []);
  // A finished pull is cleared on reopen; a running one keeps showing.
  useEffect(() => {
    if (open && phase !== "pulling") reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const reset = () => {
    setRef("");
    setResults([]);
    setLayers({});
    setStatus("");
    setPhase("idle");
  };

  const term = ref.trim();
  // Names are searched; references with a tag, digest or registry host are not.
  const searchable = term.length >= 2 && !/[:@]/.test(term) && !/^[^/]+\.[^/]+\//.test(term);
  useEffect(() => {
    if (!open || !searchable || phase !== "idle") {
      setResults([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const r: any[] = await docker.get(`/images/search?term=${enc(term)}&limit=15`);
        if (alive) setResults(r.sort((a, b) => Number(b.is_official) - Number(a.is_official) || b.star_count - a.star_count));
      } catch {
        if (alive) setResults([]);
      } finally {
        if (alive) setSearching(false);
      }
    }, 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [term, searchable, open, phase]);

  const pull = (image: string) => {
    const full = withTag(image.trim());
    setTarget(full);
    setPhase("pulling");
    setLayers({});
    setStatus("Connecting to the registry…");
    let err: string | undefined;
    closeRef.current = openStream(uid("pull"), { method: "POST", path: `/images/create?fromImage=${enc(full)}`, kind: "json" }, (items) => {
      setLayers((prev) => {
        const next = { ...prev };
        for (const it of items) {
          if (it.error) err = it.error;
          if (it.id && it.status && !it.status.startsWith("Pulling from")) next[it.id] = { status: it.status, current: it.progressDetail?.current, total: it.progressDetail?.total };
          else if (it.status) setStatus(it.status);
        }
        return next;
      });
    }, (e) => {
      if (e || err) {
        setPhase("error");
        setStatus(e || err || "");
        toast(`Pull failed: ${e || err}`, "error");
      } else {
        setPhase("done");
        toast(`Pulled ${full}`, "success");
      }
    });
  };

  const ids = Object.keys(layers);
  const doneLayers = ids.filter((id) => layerDone(layers[id]) === 1).length;
  const pct = phase === "done" ? 100 : ids.length ? (ids.reduce((a, id) => a + layerDone(layers[id]), 0) / ids.length) * 100 : 0;
  const pick = (name: string) => {
    setRef(name);
    inputRef.current?.focus();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Pull image"
        description="Download from Docker Hub, or any registry you're logged in to."
        className="w-[640px]"
        footer={
          phase === "pulling" ? (
            <Button variant="ghost" onClick={onClose}>Hide</Button>
          ) : phase === "done" ? (
            <>
              <Button variant="ghost" onClick={reset}>Pull another</Button>
              <Button onClick={() => { onClose(); go("containers", `create:${target}`); }}><Play /> Run container</Button>
            </>
          ) : phase === "error" ? (
            <Button variant="ghost" onClick={() => setPhase("idle")}>Back</Button>
          ) : undefined
        }
      >
        {phase === "idle" ? (
          <>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); term && pull(term); }}>
              <div className="relative flex-1">
                <Search className="absolute left-2.5 top-2.5 size-3.5 text-muted" />
                <Input ref={inputRef} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Search, or type a name like redis:7 or ghcr.io/org/app:1.2" className="pl-8" />
              </div>
              <Button type="submit" disabled={!term}><Download /> Pull</Button>
            </form>
            <p className="mt-1.5 text-[11.5px] text-muted">
              {term ? <>Pulls <span className="font-mono text-fg/80">{withTag(term)}</span>. Without a tag, Docker uses <span className="font-mono">latest</span>.</> : "Without a tag, Docker uses latest."}
            </p>

            {!term ? (
              <div className="mt-4">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Popular</div>
                <div className="grid grid-cols-4 gap-2">
                  {POPULAR.map((n) => (
                    <button key={n} onClick={() => pick(n)} className="flex items-center gap-2 rounded-md border bg-bg px-2.5 py-2 text-left text-[12.5px] transition-colors hover:border-primary/40">
                      <ImageLogo reference={n} size={22} />
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            ) : searchable ? (
              <div className="mt-4 max-h-[340px] overflow-auto rounded-md border bg-bg">
                {results.map((r) => (
                  <div key={r.name} className="flex items-center gap-3 border-b border-line/60 px-3 py-2.5 last:border-0">
                    <ImageLogo reference={r.name} size={32} />
                    <button onClick={() => pick(r.name)} className="min-w-0 flex-1 text-left" title="Use this name (add a :tag to pick a version)">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">{r.name}</span>
                        {r.is_official && <Badge variant="primary">Official</Badge>}
                      </div>
                      <div className="truncate text-[11.5px] text-muted">{r.description || "No description"}</div>
                    </button>
                    <span className="shrink-0 text-[11px] tabular-nums text-muted" title={`${r.star_count} stars`}>★ {stars(r.star_count)}</span>
                    <Button size="sm" variant="secondary" onClick={() => pull(r.name)}>Pull</Button>
                  </div>
                ))}
                {!results.length && <div className="p-6 text-center text-[12px] text-muted">{searching ? "Searching Docker Hub…" : `Nothing on Docker Hub matches “${term}”.`}</div>}
              </div>
            ) : null}
          </>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <ImageLogo reference={target} size={40} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-[13px] font-medium">{target}</div>
                <div className={cn("flex items-center gap-1.5 text-[12px]", phase === "error" ? "text-danger" : phase === "done" ? "text-success" : "text-muted")}>
                  {phase === "done" && <CheckCircle2 className="size-3.5" />}
                  {phase === "error" && <XCircle className="size-3.5" />}
                  <span className="break-all">{phase === "done" ? "Pulled and ready to run" : status}</span>
                </div>
              </div>
              {ids.length > 0 && <span className="font-rounded text-[22px] font-semibold tabular-nums">{Math.round(pct)}%</span>}
            </div>
            {phase !== "error" && (
              <div>
                <div className="h-2 overflow-hidden rounded-full bg-surface-2">
                  <div className={cn("h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none", phase === "done" ? "bg-success" : "bg-primary")} style={{ width: `${pct}%` }} />
                </div>
                {ids.length > 0 && <div className="mt-1.5 text-[11.5px] text-muted">{doneLayers} of {ids.length} layers</div>}
              </div>
            )}
            {ids.length > 0 && (
              <div className="max-h-48 space-y-1.5 overflow-auto rounded-md border bg-bg p-3">
                {ids.map((id) => {
                  const l = layers[id];
                  return (
                    <div key={id} className="flex items-center gap-2 font-mono text-[11px]">
                      <span className="w-24 shrink-0 text-muted">{id}</span>
                      <div className="h-1 flex-1 overflow-hidden rounded bg-surface-2">
                        <div className="h-full bg-primary/80 transition-[width]" style={{ width: `${layerDone(l) * 100}%` }} />
                      </div>
                      <span className="w-44 truncate text-right text-muted">{l.status}{l.total && layerDone(l) < 1 ? ` ${formatBytes(l.current ?? 0)} / ${formatBytes(l.total)}` : ""}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---- Details -------------------------------------------------------------------

function InspectDialog({ image, onClose }: { image: ImageSummary | null; onClose: () => void }) {
  const [inspect, setInspect] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  useEffect(() => {
    if (!image) return;
    setInspect(null);
    setHistory([]);
    docker.get(`/images/${image.Id}/json`).then(setInspect).catch(() => {});
    docker.get(`/images/${image.Id}/history`).then(setHistory).catch(() => {});
  }, [image]);
  const name = image?.RepoTags?.[0] ?? shortId(image?.Id);
  const cfg = inspect?.Config ?? {};
  const cmd = [...(cfg.Entrypoint ?? []), ...(cfg.Cmd ?? [])].join(" ");
  const ports = Object.keys(cfg.ExposedPorts ?? {});
  const env: string[] = cfg.Env ?? [];
  return (
    <Dialog open={!!image} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={name} description={`${formatBytes(image?.Size)} · ${image ? shortId(image.Id) : ""}`} className="h-[75vh] w-[760px]">
        <Tabs defaultValue="details" className="flex h-full flex-col">
          <TabsList className="-mx-4 -mt-4 mb-4">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="layers">Layers · {history.length}</TabsTrigger>
            <TabsTrigger value="inspect">Inspect</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="space-y-5">
            {image && (
              <div className="flex items-center gap-3">
                <ImageLogo reference={name} size={44} />
                <div className="min-w-0">
                  <div className="flex flex-wrap gap-1.5">
                    {(image.RepoTags ?? []).filter((t) => t !== "<none>:<none>").map((t) => <Badge key={t} className="font-mono">{t}</Badge>)}
                    {!image.RepoTags?.length && <span className="text-muted">Untagged</span>}
                  </div>
                  {inspect && <div className="mt-1 text-[11.5px] text-muted">{[inspect.Os, inspect.Architecture, inspect.Variant].filter(Boolean).join(" / ")} · created {timeAgo(image.Created)}</div>}
                </div>
              </div>
            )}
            {inspect && (
              <KV
                rows={[
                  ["Runs", <span className="font-mono text-[11.5px]">{cmd || "—"}</span>],
                  ["Working directory", <span className="font-mono text-[11.5px]">{cfg.WorkingDir || "/"}</span>],
                  ["User", cfg.User || "root"],
                  ["Listens on", ports.length ? <span className="font-mono text-[11.5px]">{ports.join(", ")}</span> : "No exposed ports"],
                  ["Size", `${formatBytes(image?.Size)} in ${history.filter((h) => h.Size > 0).length} layers`],
                  ["Digest", <span className="font-mono text-[11px]">{image?.RepoDigests?.[0]?.split("@")[1] ?? "Local only (not from a registry)"}</span>],
                ]}
              />
            )}
            {env.length > 0 && (
              <div>
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Default environment</div>
                <div className="selectable divide-y divide-line/60 rounded-md border bg-bg font-mono text-[11.5px]">
                  {env.map((e) => {
                    const i = e.indexOf("=");
                    return (
                      <div key={e} className="grid grid-cols-[minmax(120px,35%)_1fr] gap-3 px-3 py-1.5">
                        <span className="truncate text-primary">{e.slice(0, i)}</span>
                        <span className="break-all text-fg/80">{e.slice(i + 1)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </TabsContent>
          <TabsContent value="layers">
            <div className="space-y-1">
              {history.map((h, i) => (
                <div key={i} className="flex gap-3 rounded border bg-bg px-3 py-2">
                  <span className={cn("w-16 shrink-0 text-right font-mono text-[11px] tabular-nums", h.Size ? "text-fg" : "text-muted")}>{formatBytes(h.Size)}</span>
                  <span className="selectable min-w-0 break-all font-mono text-[11px]">{h.CreatedBy?.replace(/^\/bin\/sh -c (#\(nop\) )?/, "") || "—"}</span>
                </div>
              ))}
            </div>
          </TabsContent>
          <TabsContent value="inspect">{inspect && <JsonView value={inspect} />}</TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function TagDialog({ image, onClose }: { image: ImageSummary | null; onClose: () => void }) {
  const [value, setValue] = useState("");
  const { busy, run } = useAction();
  useEffect(() => setValue(""), [image]);
  const submit = async () => {
    const full = withTag(value.trim());
    const i = full.lastIndexOf(":");
    const ok = await run("tag", () => docker.post(`/images/${image!.Id}/tag?repo=${enc(full.slice(0, i))}&tag=${enc(full.slice(i + 1))}`), `Tagged ${full}`);
    if (ok) onClose();
  };
  return (
    <Dialog open={!!image} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Tag image"
        description={image?.RepoTags?.[0] ?? shortId(image?.Id)}
        footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={busy === "tag"} disabled={!value.trim()}>Add tag</Button></>}
      >
        <Field label="New reference" hint="e.g. myregistry.com/team/app:1.0">
          <Input value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && value.trim() && submit()} />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

function PushDialog({ reference, onClose }: { reference: string | null; onClose: () => void }) {
  const runTask = useApp((s) => s.runTask);
  const [taskId, setTaskId] = useState<string | null>(null);
  useEffect(() => setTaskId(null), [reference]);
  return (
    <Dialog open={!!reference} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Push ${reference}`}
        description={<>Uses <span className="font-mono">docker push</span> with your existing registry login (<span className="font-mono">docker login</span>) and credential helper.</>}
        className="w-[640px]"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>Close</Button>
            <Button
              onClick={() => {
                const id = uid("push");
                setTaskId(id);
                runTask(`Push ${reference}`, (t) => core.push(t, reference!), id);
              }}
            >
              <Upload /> Push
            </Button>
          </>
        }
      >
        {taskId ? <TaskLog taskId={taskId} className="h-64" /> : <p className="text-[12.5px] text-muted">The image will be uploaded to the registry in its name. Docker Hub images need your Docker ID prefix, e.g. <span className="font-mono">you/app:tag</span>.</p>}
      </DialogContent>
    </Dialog>
  );
}
