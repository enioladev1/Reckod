import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { invoke } from "@tauri-apps/api/core";
import { onKeyed } from "@/lib/api";
import { uid } from "@/lib/utils";
import { useApp } from "@/store/app";

/**
 * Real PTY-backed terminal. With `container`, runs `docker exec -it`;
 * otherwise opens the user's shell with DOCKER_HOST set to Reckod's engine.
 */
export function Terminal({ container }: { container?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const theme = useApp((s) => s.theme);
  const [exited, setExited] = useState(false);
  const [session, setSession] = useState(0);

  useEffect(() => {
    if (!ref.current) return;
    setExited(false);
    const dark = theme === "dark";
    const term = new XTerm({
      fontFamily: '"SF Mono", Menlo, monospace',
      fontSize: 12,
      cursorBlink: true,
      allowProposedApi: false,
      theme: dark
        ? { background: "#0B1120", foreground: "#E2E8F0", cursor: "#38BDF8", selectionBackground: "#38BDF855" }
        : { background: "#F8FAFC", foreground: "#0F172A", cursor: "#0284C7", selectionBackground: "#0284C733" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(ref.current);
    fit.fit();

    const id = uid("pty");
    const offData = onKeyed("pty-data", id, (p) => term.write(p.data));
    const offExit = onKeyed("pty-exit", id, () => {
      term.write("\r\n\x1b[90m[process exited]\x1b[0m\r\n");
      setExited(true);
    });
    invoke("pty_open", { id, container: container ?? null, cols: term.cols, rows: term.rows }).catch((e) => {
      term.write(`\x1b[31m${e}\x1b[0m\r\n`);
      setExited(true);
    });
    const input = term.onData((data) => invoke("pty_write", { id, data }).catch(() => {}));
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        invoke("pty_resize", { id, cols: term.cols, rows: term.rows }).catch(() => {});
      } catch {}
    });
    ro.observe(ref.current);
    term.focus();

    return () => {
      ro.disconnect();
      input.dispose();
      offData();
      offExit();
      invoke("pty_close", { id });
      term.dispose();
    };
  }, [container, theme, session]);

  return (
    <div className="relative h-full min-h-0 bg-bg">
      <div ref={ref} className="h-full" />
      {exited && (
        <button onClick={() => setSession((n) => n + 1)} className="absolute right-3 top-3 rounded border bg-surface px-2 py-1 text-[12px] text-primary hover:bg-surface-2">
          Reconnect
        </button>
      )}
    </div>
  );
}
