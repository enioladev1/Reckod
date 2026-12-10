import { lazy, Suspense } from "react";

// xterm.js is the heaviest dependency; load it only when a terminal opens.
const Impl = lazy(() => import("./Terminal").then((m) => ({ default: m.Terminal })));

export function Terminal(props: { container?: string }) {
  return (
    <Suspense fallback={null}>
      <Impl {...props} />
    </Suspense>
  );
}
