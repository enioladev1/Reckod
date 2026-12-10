import { useCallback, useEffect, useRef, useState } from "react";
import { core, docker, type DomainsStatus } from "@/lib/api";
import { useApp } from "@/store/app";

/**
 * Fetches a Docker API path, and refetches when Docker events arrive
 * (event-driven; no interval polling).
 */
export function useDocker<T = any>(path: string | null, initial: T) {
  const tick = useApp((s) => s.tick);
  const running = useApp((s) => s.runtime?.state === "running");
  const [data, setData] = useState<T>(initial);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!path || !running) {
      setLoading(false);
      return;
    }
    const n = ++seq.current;
    try {
      const d = await docker.get<T>(path);
      if (n === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (n === seq.current) setError(String(e));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [path, running]);

  useEffect(() => {
    reload();
  }, [reload, tick]);

  return { data, error, loading, reload };
}

/** Runs an action with toast feedback. */
export function useAction() {
  const toast = useApp((s) => s.toast);
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>, success?: string) => {
      setBusy(key);
      try {
        await fn();
        if (success) toast(success, "success");
        return true;
      } catch (e) {
        toast(String(e), "error");
        return false;
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );
  return { busy, run };
}

// Local domains status, shared by every page that shows container URLs.
let domainsNow: DomainsStatus | null = null;
const domainsSubs = new Set<(d: DomainsStatus | null) => void>();
export async function refreshDomains() {
  try {
    domainsNow = await core.domains(false);
  } catch {
    domainsNow = null;
  }
  domainsSubs.forEach((f) => f(domainsNow));
}

/** Cheap (a file read): refreshed on mount and every 10 s while shown. */
export function useDomains() {
  const [d, setD] = useState(domainsNow);
  useEffect(() => {
    domainsSubs.add(setD);
    refreshDomains();
    const t = setInterval(refreshDomains, 10_000);
    return () => {
      domainsSubs.delete(setD);
      clearInterval(t);
    };
  }, []);
  return d;
}
