/**
 * Unattended stretches: the machine stays "active" (no lock, keep-awake
 * tools, agents writing into a window) although nobody is at it.
 *
 * ManicTime names every screenshot `..._{seqId}_{changeFlag}.jpg`: flag 1 =
 * captured because the foreground window changed (someone at the machine),
 * flag 0 = the once-a-minute timer shot. A long run of timer-only shots means
 * no one switched windows — the screen may still change by itself (an agent
 * printing output), which is why pixel comparison alone doesn't catch it.
 * No screenshots at all = ManicTime wasn't capturing (locked/away), which it
 * already counts as inactive, so such gaps end a run.
 */
import { readdir } from "fs/promises";
import { normalize, resolve } from "path";
import { getEnv } from "../config/env.js";

export interface UnattendedRange {
  from: string; // "HH:mm"
  to: string; // "HH:mm", "24:00" = end of day
  minutes: number;
}

/** Minimum length of a timer-only run to count as unattended. */
export function unattendedThreshold(): number {
  const n = Number(process.env.TIMESHEET_UNATTENDED_MIN);
  return Number.isFinite(n) && n >= 15 ? n : 60;
}

/** Max spacing of timer shots inside one run (they come every minute). */
const MAX_SHOT_GAP_MIN = 3;

const hhmm = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Shot minute-of-day + change flag for one day, sorted by time. */
async function dayShots(date: string): Promise<{ min: number; changed: boolean }[]> {
  const dir = resolve(normalize(resolve(getEnv().MANICTIME_SCREENSHOTS_PATH)), date);
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return [];
  }
  const shots: { min: number; changed: boolean }[] = [];
  for (const f of files) {
    if (f.endsWith(".thumbnail.jpg")) continue;
    const m = f.match(/^\d{4}-\d{2}-\d{2}_(\d{2})-(\d{2})-(\d{2})_.*_(\d)\.jpg$/);
    if (!m) continue;
    shots.push({ min: +m[1] * 60 + +m[2] + +m[3] / 60, changed: m[4] === "1" });
  }
  return shots.sort((a, b) => a.min - b.min);
}

/** [a,b) minus every interval in `cut` (all in minutes). */
function subtract(a: number, b: number, cut: [number, number][]): [number, number][] {
  let parts: [number, number][] = [[a, b]];
  for (const [c, d] of cut) {
    parts = parts.flatMap(([x, y]): [number, number][] =>
      d <= x || c >= y
        ? [[x, y]]
        : ([
            [x, Math.min(y, c)],
            [Math.max(x, d), y],
          ] as [number, number][]).filter(([p, q]) => q > p)
    );
  }
  return parts;
}

/**
 * Stretches of at least `threshold` minutes with only timer screenshots,
 * snapped inward to the 15-min grid. `meetings` (minutes) are cut out: a long
 * call in one window is real work even without window switches.
 */
export async function findUnattended(
  date: string,
  meetings: [number, number][] = [],
  threshold = unattendedThreshold()
): Promise<UnattendedRange[]> {
  const shots = await dayShots(date);
  const runs: [number, number][] = [];
  let start: number | null = null;
  let prev = -Infinity;
  const close = (end: number) => {
    if (start !== null && end > start) runs.push([start, end]);
    start = null;
  };
  for (const s of shots) {
    if (start !== null && s.min - prev > MAX_SHOT_GAP_MIN) close(prev + 1);
    if (s.changed) close(s.min);
    else if (start === null) start = s.min;
    prev = s.min;
  }
  close(Math.min(24 * 60, prev + 1));

  const out: UnattendedRange[] = [];
  for (const [a, b] of runs) {
    for (const [x, y] of subtract(a, b, meetings)) {
      // a run starting in the day's first minute continues from the night before
      const from = x < 1 ? 0 : Math.ceil(x / 15) * 15;
      const to = y >= 24 * 60 - 1 ? 24 * 60 : Math.floor(y / 15) * 15;
      if (to - from >= threshold)
        out.push({ from: hhmm(from), to: hhmm(to), minutes: to - from });
    }
  }
  return out;
}

/** Busy, timed calendar events as minute intervals (for `findUnattended`). */
export function meetingIntervals(
  events: { from: string; to: string; allDay: boolean; showAs: string }[]
): [number, number][] {
  const toMin = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
  return events
    .filter((e) => !e.allDay && e.showAs !== "free")
    .map((e) => [toMin(e.from), e.to === "23:59" ? 24 * 60 : toMin(e.to)]);
}
