import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Hammer, Lock, Plug, RefreshCw, RotateCw, Trash2, XCircle } from "@/components/icons";
import { Badge, Button, Card, Dialog, DialogContent, Input } from "@/components/ui";
import { CopyButton, Page, StatusDot, TaskLog } from "@/components/common";
import { core, docker, type CliInfo, type Dependency, type DomainsStatus, type Settings as S } from "@/lib/api";
import { refreshDomains, useAction } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { useApp } from "@/store/app";

const SECTIONS: [string, string][] = [
  ["engine", "Engine"],
  ["cli", "Docker CLI"],
  ["domains", "Local domains"],
  ["components", "Components"],
  ["danger", "Danger zone"],
];
const GIB = 1024 ** 3;

export default function Settings() {
  const [active, setActive] = useState("engine");
  const Section = { engine: Engine, cli: CliSection, domains: LocalDomains, components: Components, danger: Danger }[active] ?? Engine;
  return (
    <Page title="Settings">
      <div className="flex h-full">
        <nav className="w-48 shrink-0 space-y-0.5 overflow-auto border-r p-2" aria-label="Settings sections">
          {SECTIONS.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setActive(id)}
              aria-current={active === id ? "page" : undefined}
              className={cn(
                "block w-full rounded-md px-3 py-1.5 text-left text-[12.5px] transition-colors",
                active === id ? "bg-primary-soft font-medium text-primary" : "text-muted hover:bg-surface hover:text-fg",
                id === "danger" && active !== id && "text-danger/80 hover:text-danger",
                id === "danger" && active === id && "bg-danger/10 text-danger",
              )}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-3xl p-6">
            <Section />
          </div>
        </div>
      </div>
    </Page>
  );
}

// ---- Layout pieces -----------------------------------------------------------

function Group({ id, title, description, aside, children }: { id: string; title: string; description?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section id={`settings-${id}`}>
      <div className="mb-4 flex items-end justify-between gap-3">
        <div>
          <h2 className={cn("text-[17px] font-semibold", id === "danger" && "text-danger")}>{title}</h2>
          {description && <p className="mt-0.5 text-[12px] text-muted">{description}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A labelled setting: name and explanation on the left, its control on the right. */
function Row({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3", className)}>
      <div className="min-w-[200px] flex-1">
        <div className="text-[12.5px] font-medium">{label}</div>
        {hint && <div className="mt-0.5 text-[11.5px] text-muted">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors", checked ? "bg-primary" : "bg-surface-2 ring-1 ring-inset ring-line")}
    >
      <span className={cn("absolute left-0 top-0.5 size-4 rounded-full bg-white shadow transition-transform motion-reduce:transition-none", checked ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  );
}

function Slider({ value, min, max, onChange, format, label }: { value: number; min: number; max: number; onChange: (v: number) => void; format: (v: number) => string; label: string }) {
  return (
    <div className="flex w-72 items-center gap-3">
      <input type="range" min={min} max={max} step={1} value={Math.min(value, max)} onChange={(e) => onChange(Number(e.target.value))} className="flex-1 accent-primary" aria-label={label} />
      <span className="w-20 text-right font-rounded text-[13px] font-semibold tabular-nums">{format(value)}</span>
    </div>
  );
}

// ---- Engine --------------------------------------------------------------------

function Engine() {
  const runtime = useApp((s) => s.runtime);
  const runTask = useApp((s) => s.runTask);
  const ask = useApp((s) => s.ask);
  const { busy, run } = useAction();
  const [saved, setSaved] = useState<S | null>(null);
  const [s, setS] = useState<S | null>(null);
  const [diskMin, setDiskMin] = useState(10);

  useEffect(() => {
    core.settings().then((v) => {
      setSaved(v);
      setS(v);
    });
    core.disk().then((d) => d && setDiskMin(Math.ceil(d.size / GIB))).catch(() => {});
  }, [runtime?.state]);

  if (!s || !saved) return <Group id="engine" title="Engine"><Card className="p-4 text-[12px] text-muted">Loading…</Card></Group>;

  const created = runtime && runtime.state !== "not-created" && runtime.state !== "not-installed";
  const running = runtime?.state === "running";
  const hostCpus = runtime?.hostCpus || 8;
  const hostGib = Math.max(2, Math.floor((runtime?.hostMemory || 16 * GIB) / GIB));
  const dirty = JSON.stringify(s) !== JSON.stringify(saved);
  const needsRestart = running && (s.cpus !== saved.cpus || s.memoryGib !== saved.memoryGib || s.diskGib !== saved.diskGib || s.mountHomeWritable !== saved.mountHomeWritable);
  const diskProblem = created && s.diskGib < diskMin ? `The disk can grow, not shrink: at least ${diskMin} GB.` : s.diskGib < 10 ? "At least 10 GB." : null;
  const cacheProblem = s.buildCacheGib > s.diskGib ? "Can't be larger than the disk." : null;

  const save = (restart: boolean) =>
    run("save", async () => {
      await core.saveSettings(s);
      setSaved(s);
      // The cache limit applies now, not at the next restart.
      if (s.buildCacheGib > 0 && running) await docker.post(`/build/prune?max-used-space=${s.buildCacheGib * GIB}`).catch(() => {});
      if (restart) await runTask("Restart runtime", () => core.restart(), "runtime");
    }, restart ? undefined : "Settings saved");

  return (
    <Group id="engine" title="Engine" description="The Linux VM that runs Docker Engine on this Mac.">
      <Card className="divide-y">
        <Row label="CPUs" hint={`This Mac has ${hostCpus}. The VM only uses them while containers are busy.`}>
          <Slider label="CPUs" value={s.cpus} min={1} max={hostCpus} onChange={(cpus) => setS({ ...s, cpus })} format={(v) => `${v} of ${hostCpus}`} />
        </Row>
        <Row
          label="Memory limit"
          hint={s.memoryGib > hostGib * 0.75 ? <span className="text-warning">Close to this Mac's {hostGib} GB; macOS may slow down when containers use it all.</span> : `A ceiling, not a reservation: the VM takes memory only as containers need it. This Mac has ${hostGib} GB.`}
        >
          <Slider label="Memory limit" value={s.memoryGib} min={1} max={hostGib} onChange={(memoryGib) => setS({ ...s, memoryGib })} format={(v) => `${v} GB`} />
        </Row>
        <Row label="Disk size" hint={diskProblem ? <span className="text-danger">{diskProblem}</span> : "Space used on the Mac grows with your data, up to this size."}>
          <NumberField value={s.diskGib} min={created ? diskMin : 10} onChange={(diskGib) => setS({ ...s, diskGib })} unit="GB" bad={!!diskProblem} />
        </Row>
        <Row label="Build cache limit" hint={cacheProblem ? <span className="text-danger">{cacheProblem}</span> : "Older cached build steps are removed past this size. 0 means no limit."}>
          <NumberField value={s.buildCacheGib} min={0} onChange={(buildCacheGib) => setS({ ...s, buildCacheGib })} unit="GB" bad={!!cacheProblem} />
        </Row>
        <Row label="Let containers write to Mac folders" hint={<>Needed for bind mounts like <span className="font-mono">-v $PWD:/app</span> that save files. Off shares them read-only.</>}>
          <Switch label="Let containers write to Mac folders" checked={s.mountHomeWritable} onChange={(mountHomeWritable) => setS({ ...s, mountHomeWritable })} />
        </Row>
        <Row label="Start the engine when Reckod opens">
          <Switch label="Start the engine when Reckod opens" checked={s.startOnLaunch} onChange={(startOnLaunch) => setS({ ...s, startOnLaunch })} />
        </Row>
        <div className="flex flex-wrap items-center gap-2 bg-surface-2/40 px-4 py-2.5">
          <span className="text-[11.5px] text-muted">
            {dirty ? (needsRestart ? "CPU, memory, disk and folder changes take effect when the engine restarts." : "Unsaved changes.") : `Apple Virtualization.framework · macOS ${runtime?.macos} · ${runtime?.arch} · Alpine Linux guest`}
          </span>
          <span className="ml-auto flex gap-2">
            {dirty && <Button size="sm" variant="ghost" onClick={() => setS(saved)}>Revert</Button>}
            {needsRestart ? (
              <>
                <Button size="sm" variant="secondary" disabled={!!diskProblem || !!cacheProblem} loading={busy === "save"} onClick={() => save(false)}>Save for later</Button>
                <Button
                  size="sm"
                  disabled={!!diskProblem || !!cacheProblem}
                  loading={busy === "save"}
                  onClick={async () => {
                    if (await ask({ title: "Save and restart the engine?", message: "Running containers stop for a few seconds. Those with a restart policy come back by themselves.", confirmLabel: "Restart engine" }))
                      save(true);
                  }}
                >
                  <RotateCw /> Save and restart
                </Button>
              </>
            ) : (
              <Button size="sm" disabled={!dirty || !!diskProblem || !!cacheProblem} loading={busy === "save"} onClick={() => save(false)}>Save</Button>
            )}
          </span>
        </div>
      </Card>
    </Group>
  );
}

function NumberField({ value, min, onChange, unit, bad }: { value: number; min: number; onChange: (v: number) => void; unit: string; bad?: boolean }) {
  return (
    <div className="flex w-72 items-center justify-end gap-2">
      <Input type="number" min={min} value={value} onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0))} className={cn("w-24 text-right tabular-nums", bad && "border-danger/60")} />
      <span className="w-6 text-[12px] text-muted">{unit}</span>
    </div>
  );
}

// ---- Docker CLI ----------------------------------------------------------------

function CliSection() {
  const runtime = useApp((s) => s.runtime);
  const { busy, run } = useAction();
  const [cli, setCli] = useState<CliInfo | null>(null);
  const [ping, setPing] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => core.cliInfo().then(setCli).catch(() => {});
  useEffect(() => {
    load();
  }, [runtime?.state]);

  const switchTo = async (name: string) => {
    if (await run(`ctx:${name}`, () => core.useContext(name), `docker now talks to "${name}"`)) load();
  };
  const test = async () => {
    try {
      const v = await docker.get("/version");
      setPing({ ok: true, text: `Docker Engine ${v.Version} (API ${v.ApiVersion}) · ${v.Os}/${v.Arch}` });
    } catch (e) {
      setPing({ ok: false, text: String(e) });
    }
  };
  const onReckod = cli?.current === "reckod";
  const buildsElsewhere = onReckod && cli?.builderContext && cli.builderContext !== "reckod";

  return (
    <Group
      id="cli"
      title="Docker CLI"
      description="Which engine the docker command in your terminal talks to. Reckod's own pages always use Reckod."
      aside={<Button variant="ghost" size="icon" title="Look again" onClick={load}><RefreshCw /></Button>}
    >
      <Card className="divide-y">
        <Row label="docker" hint={cli?.cliPath ? <span className="font-mono">{cli.cliPath}</span> : "Not found on this Mac"}>
          <span className={cn("text-[12.5px]", !cli?.cliPath && "text-warning")}>{cli?.cliPath ? cli.cliVersion : "not installed"}</span>
        </Row>
        <Row label="Compose">
          <span className={cn("text-[12.5px]", !cli?.composeVersion && "text-warning")}>{cli?.composeVersion ?? "not installed"}</span>
        </Row>
        <Row
          label="Builds run on"
          hint={buildsElsewhere ? <span className="text-warning">docker build still goes to {cli?.builderContext}, not Reckod.</span> : "Where docker build and compose --build send their work."}
        >
          <span className="flex items-center gap-2 text-[12.5px]">
            {cli?.builderContext ?? "—"}
            {buildsElsewhere && <Button size="sm" loading={busy === "ctx:reckod"} onClick={() => switchTo("reckod")}><Hammer /> Build with Reckod</Button>}
          </span>
        </Row>
        <div className="px-4 py-3">
          <div className="mb-2 text-[12.5px] font-medium">Engines</div>
          <div className="divide-y divide-line/60 rounded-md border bg-bg">
            {cli?.contexts.map((c) => (
              <div key={c.Name} className={cn("flex items-center gap-3 px-3 py-2", c.Current && "bg-primary-soft/60")}>
                <StatusDot state={c.Error ? "error" : c.Current ? "running" : "exited"} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[12.5px] font-medium">
                    {c.Name === "reckod" ? "Reckod" : c.Name === "desktop-linux" ? "Docker Desktop" : c.Name}
                    {c.Name !== "reckod" && c.Name !== "desktop-linux" ? null : <span className="font-mono text-[11px] font-normal text-muted">{c.Name}</span>}
                    {c.Current && <Badge variant="primary">in use</Badge>}
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted" title={c.Error || c.DockerEndpoint}>{c.Error ? <span className="text-danger">{c.Error}</span> : c.DockerEndpoint}</div>
                </div>
                {!c.Current && (
                  <Button size="sm" variant={c.Name === "reckod" ? "default" : "secondary"} disabled={c.Name === "reckod" && runtime?.state !== "running"} loading={busy === `ctx:${c.Name}`} onClick={() => switchTo(c.Name)}>
                    Use
                  </Button>
                )}
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11.5px] text-muted">
            Switching runs <span className="font-mono">docker context use</span> and can be undone any time. Each engine keeps its own containers, images and volumes; nothing moves or is deleted.
            {cli?.desktopInstalled && <> To bring things over from Docker Desktop, use Import.</>}
          </p>
        </div>
        <Row label="Connection" hint={ping ? <span className={cn("selectable", ping.ok ? "text-success" : "text-danger")}>{ping.text}</span> : <span className="font-mono">{cli?.socket}</span>}>
          <span className="flex items-center gap-1">
            {cli?.socket && <CopyButton text={cli.socket} label="Socket path" />}
            <Button size="sm" variant="secondary" onClick={test}><Plug /> Test</Button>
          </span>
        </Row>
      </Card>
    </Group>
  );
}

// ---- Local domains -------------------------------------------------------------

/** https://<name>.reckod.local for every running container. */
function LocalDomains() {
  const runtime = useApp((s) => s.runtime);
  const runTask = useApp((s) => s.runTask);
  const toast = useApp((s) => s.toast);
  const ask = useApp((s) => s.ask);
  const { busy, run } = useAction();
  const [d, setD] = useState<DomainsStatus | null>(null);
  const load = () => core.domains(true).then(setD).catch(() => setD(null));
  useEffect(() => {
    load();
  }, [runtime?.state]);
  // The router starts a few seconds after setup; look again until it is up.
  useEffect(() => {
    if (!d?.resolver || d.https || runtime?.state !== "running") return;
    const t = setTimeout(load, 3000);
    return () => clearTimeout(t);
  }, [d, runtime?.state]);

  const on = !!d?.resolver && !!d?.trusted;
  const [explain, setExplain] = useState(false);

  const enable = () =>
    run("domains-on", async () => {
      setExplain(false);
      try {
        await core.domainsEnable();
        toast("Local domains are set up", "success");
      } finally {
        await load();
        refreshDomains();
      }
      // The router starts within a few seconds. A VM started by an
      // older Reckod has none: restart it, no need to ask.
      if (useApp.getState().runtime?.state !== "running") return;
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if ((await core.domains(false)).https) return void load();
      }
      toast("Restarting the VM to start the router", "info");
      await runTask("Restart runtime", () => core.restart(), "runtime");
      await load();
      refreshDomains();
    });

  const disable = async () => {
    if (await ask({ title: "Turn off local domains?", message: "Removes the *.reckod.local names and macOS's trust in Reckod's certificate authority. macOS asks for your password.", confirmLabel: "Turn off" }))
      run("domains-off", async () => {
        await core.domainsDisable();
        await load();
        refreshDomains();
      });
  };

  const freePort = async () => {
    const app = d?.https_holder;
    if (!app) return;
    if (
      !(await ask({
        title: `Quit ${app} to use port 443?`,
        message: `${app} is stopped so Reckod can serve https on 443. If ${app} is a background service it stays stopped until you log in again or open ${app}; its settings are not changed.`,
        confirmLabel: `Quit ${app}`,
        danger: true,
      }))
    )
      return;
    run("free-port", async () => {
      const name = await core.domainsFreePort();
      // The router takes the port within 5 seconds; a VM from an
      // older Reckod does not, so it is restarted.
      let got = false;
      for (let i = 0; i < 8 && !got; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        got = (await core.domains(false)).https === 443;
      }
      if (!got) await runTask("Restart runtime", () => core.restart(), "runtime");
      await load();
      refreshDomains();
      toast(`${name} quit; Reckod now uses port 443`, "success");
    });
  };

  const router =
    d?.https
      ? d.https === 443
        ? `Listening on 443 (https) and ${d.http ?? "—"} (http), for this Mac only`
        : `${d.https_holder ?? "Another app"} holds port 443, so https uses ${d.https} for now. Reckod moves to 443 by itself once it's free.`
      : runtime?.state !== "running"
        ? "Starts with the engine"
        : d?.resolver
          ? "Starting…"
          : "Starts after setup";

  return (
    <Group id="domains" title="Local domains" description="Open containers at a real https address, with a certificate your browser trusts.">
      <Card className="divide-y">
        <div className="space-y-2 px-4 py-3.5">
          <div className="grid gap-1.5 font-mono text-[12px] sm:grid-cols-[auto_1fr] sm:gap-x-4">
            <span className="text-fg">https://web.reckod.local</span><span className="font-sans text-[11.5px] text-muted">a container named web</span>
            <span className="text-fg">https://api.shop.reckod.local</span><span className="font-sans text-[11.5px] text-muted">service api of Compose project shop</span>
            <span className="text-fg">https://8080.web.reckod.local</span><span className="font-sans text-[11.5px] text-muted">another port of web</span>
          </div>
        </div>
        <Check ok={!!d?.resolver} label="Names" detail={d?.resolver ? "*.reckod.local points to this Mac" : "Not set up"} />
        <Check ok={!!d?.trusted} label="Certificate" detail={d?.trusted ? "Trusted by macOS, only for reckod.local names" : "Not trusted yet"} />
        <Check ok={!!d?.https} warn={!!d?.https && d.https !== 443} label="Router" detail={router}>
          {d?.https && d.https !== 443 && d.https_holder && (
            <Button variant="secondary" size="sm" loading={busy === "free-port"} onClick={freePort}>Use port 443</Button>
          )}
        </Check>
        <div className="flex flex-wrap items-center gap-2 bg-surface-2/40 px-4 py-2.5">
          <span className="text-[11.5px] text-muted">{on ? "Firefox keeps its own certificate list and may still warn." : "Setting up asks for your Mac password. Reckod explains why first."}</span>
          <span className="ml-auto">
            {on ? (
              <Button variant="ghost" size="sm" loading={busy === "domains-off"} onClick={disable}>Turn off</Button>
            ) : (
              <Button size="sm" loading={busy === "domains-on"} onClick={() => setExplain(true)}>Set up</Button>
            )}
          </span>
        </div>
      </Card>
      <PasswordExplainer open={explain} names={!d?.resolver} cert={!d?.trusted} onCancel={() => setExplain(false)} onContinue={enable} />
    </Group>
  );
}

/** Says why macOS will ask for the password, before it does. */
function PasswordExplainer({ open, names, cert, onCancel, onContinue }: { open: boolean; names: boolean; cert: boolean; onCancel: () => void; onContinue: () => void }) {
  const times = Number(names) + Number(cert);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent
        title="Set up local domains"
        className="w-[460px]"
        footer={
          <>
            <Button variant="ghost" onClick={onCancel}>Cancel</Button>
            <Button onClick={onContinue} autoFocus>Continue</Button>
          </>
        }
      >
        <div className="space-y-4 text-[13px] leading-relaxed">
          <div className="flex gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Lock className="size-4" /></span>
            <p className="text-fg/90">
              macOS will ask for your Mac password{times > 1 ? " twice" : ""}. Changing these settings needs an administrator, so macOS asks you directly: Reckod never sees or stores your password.
            </p>
          </div>
          <ul className="space-y-3">
            {names && (
              <li>
                <p className="font-medium">{times > 1 ? "1. " : ""}Names</p>
                <p className="text-[12.5px] text-muted">
                  So <span className="font-mono text-fg/80">web.reckod.local</span> reaches your container. Reckod adds one small file, <span className="font-mono text-fg/80">/etc/resolver/reckod.local</span>, which only an administrator can create. Other addresses are not affected.
                </p>
              </li>
            )}
            {cert && (
              <li>
                <p className="font-medium">{times > 1 ? "2. " : ""}Certificate</p>
                <p className="text-[12.5px] text-muted">
                  So your browser opens these pages over https without warnings. macOS asks before it trusts Reckod's certificate, which only works for reckod.local names and can't vouch for any other site.
                </p>
              </li>
            )}
          </ul>
          <p className="text-[12px] text-muted">Turn off undoes both. macOS asks for the password again then.</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Check({ ok, warn, label, detail, children }: { ok: boolean; warn?: boolean; label: string; detail: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-2.5 text-[12.5px]">
      {warn ? <AlertTriangle className="size-3.5 shrink-0 text-warning" /> : ok ? <CheckCircle2 className="size-3.5 shrink-0 text-success" /> : <XCircle className="size-3.5 shrink-0 text-muted" />}
      <span className="w-24 shrink-0 font-medium">{label}</span>
      <span className="min-w-0 flex-1 text-[11.5px] text-muted">{detail}</span>
      {children}
    </div>
  );
}

// ---- Components ----------------------------------------------------

function Components() {
  const runtime = useApp((s) => s.runtime);
  const setShowSetup = useApp((s) => s.setShowSetup);
  const [deps, setDeps] = useState<Dependency[]>([]);
  useEffect(() => {
    core.setupCheck().then(setDeps).catch(() => {});
  }, [runtime?.state]);
  const missing = deps.filter((d) => !d.found).length;
  return (
    <Group
      id="components"
      title="Components"
      description={missing ? `${missing} missing. Setup can put them back.` : "Everything Reckod needs is in place."}
      aside={<Button variant="secondary" size="sm" onClick={() => setShowSetup(true)}>Open setup</Button>}
    >
      <Card className="divide-y divide-line/60">
        {deps.map((d) => (
          <div key={d.id} className="flex items-center gap-3 px-4 py-2 text-[12.5px]">
            {d.found ? <CheckCircle2 className="size-3.5 shrink-0 text-success" /> : <XCircle className="size-3.5 shrink-0 text-warning" />}
            <span className="w-36 shrink-0 font-medium">{d.name}</span>
            <span className="selectable min-w-0 truncate font-mono text-[11px] text-muted" title={d.path ?? undefined}>{d.path ?? "missing"}</span>
          </div>
        ))}
      </Card>
    </Group>
  );
}

// ---- Danger zone ---------------------------------------------------------------

function Danger() {
  const runtime = useApp((s) => s.runtime);
  const runTask = useApp((s) => s.runTask);
  const ask = useApp((s) => s.ask);
  const toast = useApp((s) => s.toast);
  const [showUninstall, setShowUninstall] = useState(false);
  const created = runtime && runtime.state !== "not-created" && runtime.state !== "not-installed";
  return (
    <Group id="danger" title="Danger zone">
      <Card className="divide-y border-danger/30">
        <Row label="Reset the engine" hint={<>Deletes the VM and <b className="text-fg">all</b> containers, images, volumes and build cache in it. Docker Desktop and other engines are not touched.</>}>
          <Button
            variant="danger"
            size="sm"
            disabled={!created}
            onClick={async () => {
              if (await ask({ title: "Reset the Reckod engine?", message: "This permanently deletes the VM and all Docker data stored in it. This can't be undone.", confirmLabel: "Delete VM and data", danger: true })) {
                const ok = await runTask("Reset runtime", () => core.reset(), "runtime");
                if (ok) toast("Engine reset", "success");
              }
            }}
          >
            <Trash2 /> Reset engine…
          </Button>
        </Row>
        <Row label="Uninstall Reckod" hint="Hands the docker command back to the engine you used before, stops Reckod's engine, and removes local domains, CLI links and Reckod's PATH line. Your Docker data is kept unless you choose otherwise.">
          <Button variant="danger" size="sm" onClick={() => setShowUninstall(true)}>Uninstall…</Button>
        </Row>
      </Card>
      <UninstallDialog open={showUninstall} onClose={() => setShowUninstall(false)} />
    </Group>
  );
}

/** Confirms, runs the uninstall with its log in view, then offers to quit. */
function UninstallDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const runTask = useApp((s) => s.runTask);
  const [deleteData, setDeleteData] = useState(false);
  const [phase, setPhase] = useState<"ask" | "running" | "done" | "failed">("ask");
  const start = async () => {
    setPhase("running");
    const ok = await runTask("Uninstall Reckod", (t) => core.uninstall(t, deleteData), "uninstall");
    setPhase(ok ? "done" : "failed");
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && phase !== "running" && (setPhase("ask"), onClose())}>
      <DialogContent
        title="Uninstall Reckod"
        description={phase === "ask" ? "Reckod undoes what it set up on this Mac. Docker Desktop and other engines are not touched." : undefined}
        footer={
          phase === "ask" ? (
            <>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button variant="danger" onClick={start}>{deleteData ? "Uninstall and delete data" : "Uninstall"}</Button>
            </>
          ) : phase === "running" ? (
            <Button disabled loading>Uninstalling…</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => (setPhase("ask"), onClose())}>Close</Button>
              <Button onClick={() => core.quit()}>Quit Reckod</Button>
            </>
          )
        }
      >
        {phase === "ask" ? (
          <div className="space-y-3 text-[12.5px]">
            <ul className="space-y-1.5 text-muted">
              {[
                <>Switches the docker command back to the engine you used before, and removes the <span className="font-mono">reckod</span> context</>,
                <>Stops the engine</>,
                <>Removes the <span className="font-mono">*.reckod.local</span> names and certificate trust, if set up (macOS asks for your password)</>,
                <>Removes the <span className="font-mono">docker</span>, Compose and Buildx links Reckod made, and its PATH line in your shell profile</>,
              ].map((t, i) => (
                <li key={i} className="flex gap-2"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-muted" /><span>{t}</span></li>
              ))}
            </ul>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-danger/30 bg-danger/5 p-3">
              <input type="checkbox" className="mt-0.5 accent-danger" checked={deleteData} onChange={(e) => setDeleteData(e.target.checked)} />
              <span>
                Also delete <span className="font-mono">~/.reckod</span>: <b>all</b> images, containers, volumes and build cache stored in Reckod. This can't be undone.
              </span>
            </label>
            <p className="text-muted">Afterwards, quit Reckod and move it to the Trash.</p>
          </div>
        ) : (
          <TaskLog taskId="uninstall" className="h-64" />
        )}
      </DialogContent>
    </Dialog>
  );
}
