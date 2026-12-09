import * as React from "react";
import { fetchQueue } from "@/server/fns";
import type { QueueStatus } from "@/lib/types";

/**
 * While `active`, poll the (cheap, in-memory) analysis queue status and call
 * `onChange` only when `select(queue)` changes — instead of reloading the whole
 * page every few seconds. A full reload re-queries ManicTime + ZEP and re-reads
 * every day file, which competes with the running analyses.
 *
 * `initial` is the selected value the page's current data reflects, so a
 * change that happened before the first poll is still noticed.
 */
export function useQueueWatch(
  active: boolean,
  initial: string,
  select: (q: QueueStatus) => string,
  onChange: () => void | Promise<void>
) {
  const latest = React.useRef({ select, onChange });
  latest.current = { select, onChange };

  React.useEffect(() => {
    if (!active) return;
    let prev = initial;
    let stopped = false;
    const t = setInterval(async () => {
      let q: QueueStatus;
      try {
        q = await fetchQueue();
      } catch {
        return; // transient — try again next tick
      }
      if (stopped) return;
      const next = latest.current.select(q);
      if (next === prev) return;
      prev = next;
      await latest.current.onChange();
    }, 2500);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [active, initial]);
}

/** Queue fingerprint: which days are running/pending and how many errors. */
export function queueKey(q: QueueStatus): string {
  return `${[...q.running].sort().join(",")}|${[...q.pending].sort().join(",")}|${q.recentErrors.length}`;
}
