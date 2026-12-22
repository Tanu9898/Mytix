/**
 * Lets a page intercept browser back/forward before the Next.js router acts on it.
 * Window popstate listeners run in the order they were added, so this one is installed from
 * instrumentation-client.ts, ahead of the router's own.
 */
type BackGuard = (event: PopStateEvent) => void;

let current: BackGuard | null = null;

export function installBackGuard() {
  window.addEventListener('popstate', (event) => current?.(event));
}

/** Registers the active guard and returns its cleanup. */
export function setBackGuard(guard: BackGuard) {
  current = guard;
  return () => {
    if (current === guard) current = null;
  };
}
