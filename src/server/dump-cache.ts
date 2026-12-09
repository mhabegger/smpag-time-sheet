/**
 * ManicTime day-dump cache, shared by the day view and the analyzer so an
 * analysis started from an open day doesn't re-query ManicTime (~3 s).
 * Past days are immutable; today gets a short TTL.
 */

import { format } from "date-fns";
import { getDayActivities } from "./manictime.js";
import type { Dump } from "../manictime/timeline-lib.js";

interface DumpCacheEntry {
  at: number;
  fetchedOn: string; // "today" at fetch time — a dump fetched on its own day is partial
  dump: Dump;
}
const g = globalThis as {
  __tsDumpCache?: Map<string, DumpCacheEntry>;
  __tsDumpInflight?: Map<string, Promise<Dump>>;
};
const dumpCache = (g.__tsDumpCache ??= new Map<string, DumpCacheEntry>());
// Concurrent callers for the same day (day view + analysis) share one fetch.
const inflight = (g.__tsDumpInflight ??= new Map<string, Promise<Dump>>());

/** Drop a day's cached dump so the next load re-queries ManicTime. */
export function invalidateDayDump(date: string): void {
  dumpCache.delete(date);
}

export async function getDayDump(date: string): Promise<Dump> {
  const today = format(new Date(), "yyyy-MM-dd");
  const cached = dumpCache.get(date);
  const fresh =
    cached &&
    (date === today
      ? Date.now() - cached.at < 60_000
      : cached.fetchedOn !== date); // partial snapshot from the day itself → refetch
  if (cached && fresh) return cached.dump;

  let p = inflight.get(date);
  if (!p) {
    p = getDayActivities(date)
      .then((dump) => {
        dumpCache.set(date, { at: Date.now(), fetchedOn: today, dump });
        // simple LRU cap
        while (dumpCache.size > 12) {
          const oldest = dumpCache.keys().next().value;
          if (oldest === undefined) break;
          dumpCache.delete(oldest);
        }
        return dump;
      })
      .finally(() => inflight.delete(date));
    inflight.set(date, p);
  }
  return p;
}
