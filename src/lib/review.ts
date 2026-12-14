import type { DayDetail, ProjectTaskOption, SuggestedEntry } from "./types";
import { endMinOf, minToTime, timeToMin, END_OF_DAY } from "./utils";
import { CONFIDENT } from "./status";

type Span = { from: string; to: string };

export function firstOpenDraft(rows: ReturnType<typeof reviewRows>) {
  return rows.find(row => !row.entry.approved)?.entry.id ?? null;
}

export function approveAndAdvance<T extends { id: string; approved?: boolean }>(
  entries: T[], visibleIds: string[], selectedId: string | null, blocked = false
) {
  const index = selectedId === null ? -1 : visibleIds.indexOf(selectedId);
  const nextId = visibleIds[index + 1] ?? visibleIds[index] ?? null;
  // Establish a visible selection before the first approval.
  if (blocked || index < 0 || !entries.some(e => e.id === selectedId && !e.approved))
    return { entries, nextId };
  return {
    entries: entries.map(e => e.id === selectedId ? { ...e, approved: true } : e),
    nextId,
  };
}
export const duration = (s: Span) => endMinOf(s.to) - timeToMin(s.from);
const overlaps = (a: Span, b: Span) =>
  timeToMin(a.from) < endMinOf(b.to) && timeToMin(b.from) < endMinOf(a.to);

type Sources = Pick<DayDetail, "timeline" | "unattended" | "zepEntries" | "unavailable">;

function windows(detail: Sources) {
  return detail.timeline.filter(b => b.activeMin > 0).map(b => ({
    from: b.start,
    to: timeToMin(b.start) + b.minutes === 1440 ? END_OF_DAY : minToTime(timeToMin(b.start) + b.minutes),
    evidence: [...new Set([...b.titles, ...b.context, ...b.topApps])],
  }));
}

// Only offer complete, free quarters. Never infer billable duration from activity.
export function uncovered(detail: Sources, entries: Span[], nonWork: Span[]) {
  const gaps: (Span & { evidence: string[]; partial?: boolean })[] = [];
  if (detail.unavailable.length) return gaps;
  const occupied = [...entries, ...detail.zepEntries, ...detail.unattended, ...nonWork];
  for (const w of windows(detail)) {
    if (duration(w) !== 15 || timeToMin(w.from) % 15) continue;
    const spans = occupied.filter(s => overlaps(s, w));
    if (spans.length) {
      // A partially occupied quarter may contain work, but cannot be drafted safely.
      const start = timeToMin(w.from);
      for (let m = start; m < start + 15; m++) {
        if (!spans.some(s => timeToMin(s.from) <= m && m < endMinOf(s.to))) {
          gaps.push({ ...w, partial: true });
          break;
        }
      }
      continue;
    }
    const last = gaps.at(-1);
    if (last && !last.partial && last.to === w.from) {
      last.to = w.to;
      last.evidence = [...new Set([...last.evidence, ...w.evidence])];
    } else gaps.push(w);
  }
  return gaps;
}

export function reviewRows(detail: Sources, entries: SuggestedEntry[], nonWork: Span[], options: ProjectTaskOption[]) {
  const activity = windows(detail);
  return [...entries].sort((a, b) => timeToMin(a.from) - timeToMin(b.from)).map(entry => {
    const matches = options.filter(o => o.projectName === entry.project &&
      o.taskName === (entry.subtask ?? entry.task));
    const exact = entry.subtask ? matches.filter(o => o.parentName === entry.task) : matches;
    const project = matches[0];
    const billable = entry.billable ?? project?.billable;
    const evidence = [...new Set(activity.filter(w => overlaps(w, entry)).flatMap(w => w.evidence))];
    const blocked = !project ? "Check project / task"
      : project.billableChangeable === false && billable !== project.billable ? "Billing locked • restore default"
      : !/^([01]\d|2[0-3]):(00|15|30|45)$/.test(entry.from) ||
        (entry.to !== END_OF_DAY && !/^([01]\d|2[0-3]):(00|15|30|45)$/.test(entry.to)) ||
        duration(entry) <= 0 ? "Check times"
      : detail.zepEntries.some(z => overlaps(z, entry)) ? "Already overlaps ZEP"
      : null;
    const caution = blocked ?? (exact.length !== 1 ? "Check task parent"
      : detail.unattended.some(s => overlaps(s, entry)) ? "Unattended time"
      : nonWork.some(s => overlaps(s, entry)) ? "Overlaps non-work"
      : entries.some(s => s !== entry && overlaps(s, entry)) ? "Overlapping suggestions"
      : /unclear|unklar/i.test(entry.project) ? "Unclear project"
      : detail.unavailable.length ? "Incomplete sources"
      : !evidence.length ? "No activity signal"
      : entry.billable !== undefined && entry.billable !== project.billable ? "Billing override"
      : entry.confidence < CONFIDENT ? "Check assignment" : null);
    const key = rowKey(entry, billable);
    return { entry, key, project, billable, evidence, blocked, caution };
  });
}

export function rowKey(e: SuggestedEntry, billable?: boolean) {
  return JSON.stringify([e.id, e.from, e.to, e.project, e.task, e.subtask, e.note, billable, !!e.approved]);
}

export function canGroup(row: ReturnType<typeof reviewRows>[number]) {
  return row.billable === false && !row.caution && !row.entry.locked;
}

/** Each save contains the full draft. Only the latest failure needs a retry. */
export function enqueueDraftSave(
  queue: { current: Promise<void> },
  save: () => Promise<void>,
  onFailure: (error: unknown) => void,
) {
  const pending = queue.current.then(save).catch(error => {
    if (queue.current === pending) onFailure(error);
  });
  queue.current = pending;
  return pending;
}

/** A debounce can append another save while an earlier request is in flight. */
export async function flushDraftSaves(
  queue: { current: Promise<void> },
  dirty: { current: boolean },
  enqueue: () => void,
) {
  if (dirty.current) enqueue();
  let pending;
  do {
    pending = queue.current;
    await pending;
  } while (pending !== queue.current);
  if (dirty.current) throw new Error("Save failed. Retry before submitting.");
}
