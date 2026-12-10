import { useEffect, useState } from "react";
import { core } from "@/lib/api";
import { Box } from "@/components/icons";
import { cn } from "@/lib/utils";

// One lookup per name for the whole session; the backend caches on disk.
const cache = new Map<string, Promise<string | null>>();

/** The repository part of a reference: "redis:7" → "redis", "ghcr.io/org/app:1" → "ghcr.io/org/app". */
export function repoOf(ref: string) {
  const r = ref.split("@")[0];
  const i = r.lastIndexOf(":");
  return i > r.lastIndexOf("/") ? r.slice(0, i) : r;
}

function lookup(repo: string) {
  let p = cache.get(repo);
  if (!p) {
    p = core.imageLogo(repo).catch(() => null);
    cache.set(repo, p);
  }
  return p;
}

/**
 * The Docker Hub logo of an official image, else a plain image icon.
 * Logos sit on white: many are dark artwork.
 */
export function ImageLogo({ reference, size = 28, className }: { reference: string; size?: number; className?: string }) {
  const repo = repoOf(reference);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setSrc(null);
    if (repo && repo !== "<none>" && !repo.startsWith("sha256")) lookup(repo).then((s) => alive && setSrc(s));
    return () => {
      alive = false;
    };
  }, [repo]);
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md border", src ? "bg-white" : "bg-surface-2", className)}
      style={{ width: size, height: size }}
      aria-hidden
    >
      {src ? (
        <img src={src} alt="" className="size-full object-contain p-[12%]" draggable={false} />
      ) : (
        <span className="flex" style={{ width: size * 0.5, height: size * 0.5 }}><Box className="size-full text-muted" /></span>
      )}
    </span>
  );
}
