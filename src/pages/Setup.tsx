import { useEffect, useState } from "react";
import { ArrowRightLeft, CheckCircle2, ChevronRight, Circle, Download, Loader2, Play, Terminal as TermIcon, XCircle } from "@/components/icons";
import { Button, Card, Segmented } from "@/components/ui";
import { TaskLog } from "@/components/common";
import { core, type CliInfo, type Dependency, type Settings } from "@/lib/api";
import { useApp } from "@/store/app";
import { cn } from "@/lib/utils";

type Step = 1 | 2 | 3;
const STEPS: [Step, string][] = [
  [1, "Command-line tools"],
  [2, "Engine"],
  [3, "Terminal"],
];
const GIB = 1024 ** 3;

/** First-run wizard, one step at a time: tools → engine → docker CLI context. */
export default function Setup({ onClose }: { onClose: () => void }) {
  const runtime = useApp((s) => s.runtime);
  const runTask = useApp((s) => s.runTask);
  const toast = useApp((s) => s.toast);
  const go = useApp((s) => s.go);
  const [deps, setDeps] = useState<Dependency[]>([]);
  const [installing, setInstalling] = useState(false);
  const [cli, setCli] = useState<CliInfo | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [settings, setSettings] = useState<Settings | null>(null);

  const refresh = async () => {
    setDeps(await core.setupCheck());
    setCli(await core.cliInfo());
  };
  useEffect(() => {
    refresh();
    core.settings().then(setSettings);
  }, []);

  const missing = deps.filter((d) => !d.found);
  const fixable = missing.filter((d) => d.installable);
  const blocked = missing.filter((d) => !d.installable);
  const toolsDone = deps.length > 0 && missing.length === 0;
  const vmReady = runtime?.state === "running";
  const cliDone = cli?.current === "reckod";
  const starting = runtime?.state === "starting";
  const done: Record<Step, boolean> = { 1: toolsDone, 2: vmReady, 3: cliDone };

  useEffect(() => {
    if (toolsDone && step === 1) setStep(vmReady ? 3 : 2);
  }, [toolsDone, vmReady, step]);

  const installAll = async () => {
    setInstalling(true);
    await runTask("Install components", async () => {
      for (const d of fixable) await core.setupInstall(d.id);
    }, "setup");
    setInstalling(false);
    await refresh();
  };

  const startVm = async () => {
    if (settings) {
      try {
        await core.saveSettings(settings);
      } catch (e) {
        return toast(String(e), "error");
      }
    }
    const ok = await runTask("Start Linux VM", () => core.start(), "runtime");
    if (ok) {
      toast("The engine is running", "success");
      setStep(3);
      refresh();
    }
  };

  const useReckod = async () => {
    try {
      await core.useContext("reckod");
      toast("docker now talks to Reckod", "success");
      refresh();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const hostCpus = runtime?.hostCpus || 4;
  const hostGib = Math.floor((runtime?.hostMemory || 8 * GIB) / GIB);
  const memOptions = [1, 2, 4, 8].filter((v) => v <= Math.max(2, hostGib / 2));
  const cpuOptions = [1, 2, 4, 8].filter((v) => v <= hostCpus);

  return (
    <div className="flex h-full w-full flex-col overflow-auto">
      <div data-tauri-drag-region className="h-10 shrink-0" />
      <div className="mx-auto w-full max-w-[560px] flex-1 px-6 pb-10">
        <div className="flex flex-col items-center text-center">
          <img src="/logo.svg" className="size-14" alt="" />
          <h1 className="mt-3 text-[21px] font-semibold tracking-tight">Welcome to Reckod</h1>
          <p className="mt-1 text-[12.5px] text-muted">Docker on your Mac in three steps. Everything is bundled, so nothing is downloaded.</p>
        </div>

        <ol className="mt-7 flex items-center justify-center gap-2" aria-label="Setup steps">
          {STEPS.map(([n, label], i) => {
            const reachable = n <= step || done[n] || (n === 2 && toolsDone) || (n === 3 && vmReady);
            return (
              <li key={n} className="flex items-center gap-2">
                {i > 0 && <span className={cn("h-px w-8", done[(n - 1) as Step] ? "bg-success/60" : "bg-line")} />}
                <button
                  disabled={!reachable}
                  onClick={() => setStep(n)}
                  aria-current={step === n ? "step" : undefined}
                  className={cn(
                    "flex items-center gap-2 rounded-full border px-3 py-1 text-[12px] transition-colors disabled:cursor-default",
                    step === n ? "border-primary bg-primary-soft text-primary" : done[n] ? "border-success/40 text-fg" : "text-muted",
                  )}
                >
                  {done[n] ? <CheckCircle2 className="size-3.5 text-success" /> : <span className="flex size-4 items-center justify-center rounded-full border border-current text-[10px] font-semibold">{n}</span>}
                  {label}
                </button>
              </li>
            );
          })}
        </ol>

        <Card className="mt-5 overflow-hidden">
          {step === 1 && (
            <StepBody
              title="Docker command-line tools"
              text="Reckod links the official docker, Compose and Buildx it ships with, so they work in your terminal. Existing files are never replaced."
            >
              <ul className="divide-y divide-line/60 rounded-md border bg-bg">
                {deps.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 px-3 py-2.5">
                    {d.found ? <CheckCircle2 className="size-4 shrink-0 text-success" /> : d.installable ? <Circle className="size-4 shrink-0 text-muted" /> : <XCircle className="size-4 shrink-0 text-danger" />}
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] font-medium">{d.name}</div>
                      <div className="truncate font-mono text-[11px] text-muted" title={d.path ?? d.description}>{d.found ? d.path : d.description}</div>
                    </div>
                    {!d.found && d.installable && <span className="shrink-0 text-[11px] text-muted">will be linked</span>}
                  </li>
                ))}
                {!deps.length && <li className="flex items-center gap-2 px-3 py-3 text-[12px] text-muted"><Loader2 className="size-3.5 animate-spin" /> Checking…</li>}
              </ul>
              {blocked.length > 0 && <p className="text-[12px] text-danger">{blocked.map((d) => d.description).join(". ")}.</p>}
              <Output id="setup" show={installing} />
              <Footer>
                {toolsDone ? (
                  <Button onClick={() => setStep(2)}>Continue <ChevronRight /></Button>
                ) : (
                  <Button onClick={installAll} loading={installing} disabled={blocked.length > 0 || !fixable.length}>
                    <Download /> Link {fixable.length} tool{fixable.length === 1 ? "" : "s"}
                  </Button>
                )}
              </Footer>
            </StepBody>
          )}

          {step === 2 && (
            <StepBody
              title="Start the engine"
              text="A small Linux VM with Docker Engine runs on Apple's own virtualization. The first start takes a few seconds."
            >
              {settings && (
                <div className="divide-y divide-line/60 rounded-md border bg-bg">
                  <Choice label="Memory limit" hint={`This Mac has ${hostGib} GB. The VM only takes what containers use.`}>
                    <Segmented value={String(settings.memoryGib)} onChange={(v) => setSettings({ ...settings, memoryGib: Number(v) })} options={memOptions.map((v) => ({ value: String(v), label: `${v} GB` }))} />
                  </Choice>
                  <Choice label="CPUs" hint={`This Mac has ${hostCpus}. Idle CPUs cost nothing.`}>
                    <Segmented value={String(settings.cpus)} onChange={(v) => setSettings({ ...settings, cpus: Number(v) })} options={cpuOptions.map((v) => ({ value: String(v), label: String(v) }))} />
                  </Choice>
                </div>
              )}
              <p className="text-[11.5px] text-muted">2 GB suits builds and Compose projects. The disk ({settings?.diskGib ?? "—"} GB) only uses Mac space as data is written. All of this can change later in Settings.</p>
              <Output id="runtime" show={starting} />
              <Footer back={() => setStep(1)}>
                {vmReady ? (
                  <Button onClick={() => setStep(3)}>Continue <ChevronRight /></Button>
                ) : (
                  <Button onClick={startVm} loading={starting}><Play /> {starting ? "Starting…" : "Start engine"}</Button>
                )}
              </Footer>
            </StepBody>
          )}

          {step === 3 && (
            <StepBody
              title="Use Reckod from your terminal"
              text={<>Point the <span className="font-mono text-fg">docker</span> command at Reckod, so <span className="font-mono text-fg">docker run</span> and <span className="font-mono text-fg">docker compose</span> use this engine.</>}
            >
              <div className="flex items-center gap-3 rounded-md border bg-bg px-3 py-3">
                {cliDone ? <CheckCircle2 className="size-4 shrink-0 text-success" /> : <TermIcon className="size-4 shrink-0 text-muted" />}
                <div className="min-w-0 flex-1 text-[12.5px]">
                  {cliDone ? (
                    <span>docker now talks to Reckod.</span>
                  ) : (
                    <>
                      <div>docker currently talks to <span className="font-mono">{cli?.current ?? "—"}</span>.</div>
                      <div className="text-[11.5px] text-muted">You can switch back any time in Settings. Nothing is moved or deleted.</div>
                    </>
                  )}
                </div>
                {!cliDone && <Button size="sm" onClick={useReckod}>Use Reckod</Button>}
              </div>
              {cli?.desktopInstalled && (
                <button
                  onClick={() => { onClose(); go("import"); }}
                  className="flex w-full items-center gap-3 rounded-md border bg-bg px-3 py-3 text-left hover:border-primary/40"
                >
                  <ArrowRightLeft className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] font-medium">Bring things over from Docker Desktop</span>
                    <span className="block text-[11.5px] text-muted">Copy containers, images and volumes. Docker Desktop is left as it is.</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted" />
                </button>
              )}
              <Footer back={() => setStep(2)}>
                <Button onClick={onClose}>Open Reckod</Button>
              </Footer>
            </StepBody>
          )}
        </Card>

        <div className="mt-4 flex items-center justify-between text-[11.5px] text-muted">
          <span>Reckod keeps its data in <span className="font-mono">~/.reckod</span> and never changes Docker Desktop.</span>
          <button onClick={onClose} className="shrink-0 hover:text-fg">Skip for now</button>
        </div>
      </div>
    </div>
  );
}

function StepBody({ title, text, children }: { title: string; text: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-4 p-5">
      <div>
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{text}</p>
      </div>
      {children}
    </div>
  );
}

function Footer({ back, children }: { back?: () => void; children: React.ReactNode }) {
  return (
    <div className="-mx-5 -mb-5 flex items-center gap-2 border-t bg-surface-2/40 px-5 py-3">
      {back && <Button variant="ghost" size="sm" onClick={back}>Back</Button>}
      <span className="ml-auto flex gap-2">{children}</span>
    </div>
  );
}

function Choice({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
      <div className="min-w-[180px] flex-1">
        <div className="text-[12.5px] font-medium">{label}</div>
        <div className="text-[11.5px] text-muted">{hint}</div>
      </div>
      {children}
    </div>
  );
}

/** The step's output: its last line while running, the full log on demand. */
function Output({ id, show }: { id: string; show: boolean }) {
  const task = useApp((s) => s.tasks.find((t) => t.id === id));
  const [open, setOpen] = useState(false);
  if (!task) return null;
  const failed = task.status === "error";
  const last = task.lines[task.lines.length - 1];
  // A failed step shows its log until hidden; others only on request.
  const shown = failed ? !open : open;
  return (
    <div className="space-y-2">
      <div className={cn("flex items-center gap-2 text-[12px]", failed ? "text-danger" : "text-muted")}>
        {task.status === "running" ? <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" /> : failed ? <XCircle className="size-3.5 shrink-0" /> : <CheckCircle2 className="size-3.5 shrink-0 text-success" />}
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{failed ? task.error ?? "Failed" : last ?? (show ? "Working…" : "Done")}</span>
        <button onClick={() => setOpen((o) => !o)} className="shrink-0 text-primary hover:underline">{shown ? "Hide details" : "Details"}</button>
      </div>
      {shown && <TaskLog taskId={id} className="h-48" />}
    </div>
  );
}
