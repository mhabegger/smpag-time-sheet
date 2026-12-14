import * as React from "react";
import { AlertTriangle, Check, Loader2, Send } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { canGroup, duration, reviewRows, rowKey } from "@/lib/review";
import type { DayDetail, NonWorkSegment } from "@/lib/types";
import { submitDayToZep } from "@/server/fns";
import { timeToMin, fmtDuration, cn, endMinOf, fmtTime } from "@/lib/utils";
import { LONG_DAY_MIN, LOW_CONFIDENCE } from "@/lib/status";
import type { ProjectTaskOption, SuggestedEntry } from "@/lib/types";
import type { TaskCandidate } from "@/zep/submit-lib";

interface SubmitDialogProps {
  open: boolean;
  onClose: () => void;
  date: string;
  entries: SuggestedEntry[];
  options: ProjectTaskOption[];
  detail: DayDetail;
  nonWork: NonWorkSegment[];
  gapCount: number;
  partialCount: number;
  onEdit: (id: string) => void;
  beforeSubmit: () => Promise<void>;
  onNext?: () => void;
  onSubmitted: () => void;
  /** Apply a task disambiguation pick to the underlying entry. */
  onPickTask?: (id: string, patch: { task: string; subtask?: string }) => void;
}

type Phase = "review" | "submitting" | "done";

/** An entry whose task name matched several ZEP tasks — needs a user pick. */
interface Ambiguity {
  id: string;
  label: string;
  taskName: string;
  candidates: TaskCandidate[];
}


export function SubmitDialog({
  open,
  onClose,
  date,
  entries,
  options,
  detail, nonWork, gapCount, partialCount, onEdit, beforeSubmit, onNext,
  onSubmitted,
  onPickTask,
}: SubmitDialogProps) {
  const rows = React.useMemo(() => reviewRows(detail, entries, nonWork, options),
    [detail, entries, nonWork, options]);
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = JSON.stringify([row.entry.project, row.billable]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const [checked, setChecked] = React.useState<Set<string>>(new Set());
  const editing = React.useRef<Set<string> | null>(null);
  const [phase, setPhase] = React.useState<Phase>("review");
  const [result, setResult] = React.useState<{
    remaining: number;
    submitted: number;
    skipped: { from: string; to: string }[];
    errors: { entry: string; error: string; index?: number; candidates?: TaskCandidate[] }[];
    warnings: string[];
  } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const nextDay = open && phase === "done" && result?.remaining === 0 && gapCount === 0
    ? onNext : undefined;
  React.useEffect(() => {
    if (!nextDay) return;
    const advance = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "n" || event.repeat || event.isComposing ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      nextDay();
    };
    window.addEventListener("keydown", advance, true);
    return () => window.removeEventListener("keydown", advance, true);
  }, [nextDay]);
  const [ambiguities, setAmbiguities] = React.useState<Ambiguity[]>([]);

  React.useEffect(() => {
    if (open) {
      const approvedBefore = editing.current;
      setChecked(prev => new Set(rows.filter(r => !r.blocked && (
        (approvedBefore && prev.has(r.key)) ||
        (r.entry.approved && !approvedBefore?.has(r.key))
      )).map(r => r.key)));
      editing.current = null;
      setPhase("review");
      setResult(null);
      setError(null);
      setAmbiguities([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const rememberSelection = () => {
    editing.current = new Set(rows.filter(r => r.entry.approved).map(r => r.key));
  };
  const closeReview = () => {
    if (phase === "review") rememberSelection();
    onClose();
  };
  const selectedRows = rows.filter(r => !r.blocked && checked.has(r.key));
  const selected = selectedRows.map(r => ({ ...r.entry, billable: r.billable }));
  const billed = selectedRows.reduce((sum, r) => sum + (r.billable ? duration(r.entry) : 0), 0);
  const totalMin = selected.reduce(
    (s, e) => s + Math.max(0, endMinOf(e.to) - timeToMin(e.from)),
    0
  );

  const lowConf = selected.filter((e) => !e.approved && e.confidence < LOW_CONFIDENCE);
  const warnings = [
    detail.unavailable.length > 0 && `${detail.unavailable.join(" and ")} unavailable. Coverage is incomplete.`,
    gapCount > 0 && `Check uncovered activity before moving on (${gapCount}). Close to inspect.`,
    partialCount > 0 && `Check partly covered quarters manually (${partialCount}).`,
    lowConf.length > 0 &&
      `${lowConf.length} selected ${lowConf.length === 1 ? "entry has" : "entries have"} confidence below ${LOW_CONFIDENCE}% (${lowConf
        .map((e) => `${e.from}–${fmtTime(e.to)}`)
        .join(", ")}).`,
    totalMin > LONG_DAY_MIN &&
      `${fmtDuration(totalMin)} is a long day — check that the computer wasn't just left on.`,
  ].filter((w): w is string => !!w);

  const submit = async () => {
    setPhase("submitting");
    setError(null);
    setAmbiguities([]);
    // Snapshot what we send so result.errors[].index maps back to entry ids.
    const sent = selected;
    try {
      // Send the FULL entries as reviewed in this dialog — the server books
      // exactly what is on screen, independent of pending autosaves.
      await beforeSubmit();
      const res = await submitDayToZep({
        data: { date, entries: sent },
      });
      const r = res.result;
      // Name resolution failed → nothing was booked. Stay in review so the
      // user can resolve ambiguous tasks with one click and resubmit.
      if (r.submitted === 0 && r.skipped.length === 0 && r.errors.length > 0) {
        setAmbiguities(
          r.errors.flatMap((er) => {
            const entry = er.index != null ? sent[er.index] : undefined;
            if (!entry || !er.candidates?.length) return [];
            return [
              {
                id: entry.id,
                label: `${entry.from}–${fmtTime(entry.to)} ${entry.project}`,
                taskName: entry.subtask ?? entry.task,
                candidates: er.candidates,
              },
            ];
          })
        );
        const plain = r.errors.filter((er) => !er.candidates?.length);
        if (plain.length > 0)
          setError(plain.map((er) => `✗ ${er.entry}: ${er.error}`).join("\n"));
        setPhase("review");
        return;
      }
      setResult({ ...r, remaining: res.record.suggestions.length });
      setPhase("done");
      onSubmitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("review");
    }
  };

  const pickCandidate = (a: Ambiguity, c: TaskCandidate) => {
    const row = rows.find(r => r.entry.id === a.id);
    const patch = { task: c.task, subtask: c.subtask };
    if (row) setChecked(prev => {
      if (!prev.has(row.key)) return prev;
      const next = new Set(prev);
      next.delete(row.key);
      next.add(rowKey({ ...row.entry, ...patch, approved: false }, row.billable));
      return next;
    });
    onPickTask?.(a.id, patch);
    setAmbiguities((cur) => cur.filter((x) => x.id !== a.id));
  };

  return (
    <Dialog
      open={open}
      onClose={closeReview}
      locked={phase === "submitting"}
      onConfirm={
        phase === "done" ? onClose : selected.length > 0 ? () => void submit() : undefined
      }
      title={
        phase === "done" ? `Submitted — ${date}` : `Submit to ZEP — ${date}`
      }
      className="review-panel max-w-5xl"
    >
      {phase !== "done" && (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1"
            onKeyDown={event => {
              if (event.ctrlKey || event.metaKey || event.altKey || !["j", "k"].includes(event.key)) return;
              const el = document.activeElement?.closest("[data-review-row]");
              const boxes = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>("[data-review-row] input"));
              if (event.key === "k") boxes.reverse();
              const current = boxes.findIndex(box => el?.contains(box));
              boxes.slice(current + 1).find(box => !box.disabled)?.focus();
            }}>
          <p className="mb-3 text-xs text-muted-foreground">
            Check each customer against the activity. Expand notes for evidence. <span className="max-sm:hidden">Tab to a row, then J/K to move and Space to select.</span>
          </p>
          {Array.from(groups, ([group, items]) => {
            const first = items[0];
            const eligible = items.filter(canGroup);
            const all = eligible.every(r => checked.has(r.key));
            const sum = items.reduce((m, r) => m + (checked.has(r.key) && !r.blocked ? duration(r.entry) : 0), 0);
            return (
              <section key={group} className="mb-3 rounded-lg border border-border">
                <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-t-lg bg-secondary px-3 py-2 text-sm max-sm:gap-y-1">
                  <strong>{first.entry.project || "Choose project"}</strong>
                  <span className={first.billable ? "font-semibold text-warn" : "text-muted-foreground"}>
                    {first.billable == null ? "Unknown billing" : first.billable ? "Billable" : "Non-billable"}
                  </span>
                  <span className="ml-auto tabular-nums">{fmtDuration(sum)} selected</span>
                  {eligible.length > 1 && (
                    <Button size="sm" variant="outline" disabled={phase === "submitting"}
                      onClick={() => {
                        const next = new Set(checked);
                        for (const r of eligible) all ? next.delete(r.key) : next.add(r.key);
                        setChecked(next);
                      }}>
                      {all ? "Clear" : "Select"} {eligible.length} routine
                    </Button>
                  )}
                  {first.project?.projectDescription && <div className="w-full text-xs text-muted-foreground">{first.project.projectDescription}</div>}
                </div>
                {items.map(({entry: e, key, evidence, blocked, caution}) => (
                  <div key={key} data-review-row className={cn("flex items-start gap-3 border-t border-border/60 px-3 py-2 text-xs",
                    checked.has(key) && !blocked && "bg-ok/[0.07]")}>
                    <label className="flex cursor-pointer items-center gap-2 whitespace-nowrap tabular-nums max-sm:min-h-11">
                      <input type="checkbox" className="size-4 accent-[var(--primary)] max-sm:size-6"
                        disabled={!!blocked || phase === "submitting"} checked={!blocked && checked.has(key)}
                        onChange={() => toggle(key)} />
                      {e.from}–{fmtTime(e.to)}
                    </label>
                    <span className="w-36 break-words font-medium max-sm:w-auto max-sm:text-right max-sm:text-muted-foreground">{e.subtask ? e.task + " / " + e.subtask : e.task}</span>
                    <details className="group min-w-0 flex-1 break-words max-sm:col-span-full max-sm:row-start-2">
                      <summary className="cursor-pointer">
                        {e.note || "No note"}
                        {caution && <strong className="ml-2 text-warn">{caution}</strong>}
                        <div className="truncate text-muted-foreground group-open:whitespace-normal">{evidence[0]}</div>
                      </summary>
                      {e.reasoning && <p className="my-1 text-info">AI · {e.reasoning}</p>}
                      {evidence.slice(1).map(t => <div key={t} className="text-muted-foreground">{t}</div>)}
                    </details>
                    <button disabled={phase === "submitting"} className="cursor-pointer text-primary hover:underline max-sm:size-11"
                      onClick={() => {
                        rememberSelection();
                        onEdit(e.id);
                      }}>Edit</button>
                  </div>
                ))}
              </section>
            );
          })}
          </div>

          {warnings.length > 0 && phase === "review" && (
            <div className="mt-3 shrink-0 space-y-0.5 rounded-md border border-warn/40 bg-warn/10 p-2 text-sm text-warn max-sm:mt-1 max-sm:max-h-[13dvh] max-sm:overflow-auto max-sm:text-xs">
              {warnings.map((w) => (
                <div key={w} className="flex items-start gap-1.5">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {w}
                </div>
              ))}
            </div>
          )}

          {ambiguities.length > 0 && (
            <div className="mt-3 max-h-48 shrink-0 space-y-2 overflow-y-auto rounded-md border border-warn/40 bg-warn/10 p-2 text-sm">
              <div className="flex items-center gap-1.5 font-medium text-warn">
                <AlertTriangle size={13} /> Nothing was submitted — some task names
                match several ZEP tasks. Pick the intended one, then submit again:
              </div>
              {ambiguities.map((a) => (
                <div key={a.id} className="pl-5">
                  <div className="mb-1 text-xs text-muted-foreground">
                    {a.label} — “{a.taskName}”:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {a.candidates.map((c) => (
                      <Button
                        key={c.path}
                        size="sm"
                        variant="outline"
                        onClick={() => pickCandidate(a, c)}
                      >
                        {c.path}
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {error && (
            <div className="mt-3 max-h-40 shrink-0 overflow-y-auto rounded-md border border-destructive/50 bg-destructive/10 p-2 text-sm whitespace-pre-wrap">
              {error}
            </div>
          )}

          <div className="mt-4 flex shrink-0 items-center justify-between border-t border-border/60 pt-3 max-sm:mt-2 max-sm:flex-col max-sm:gap-2 max-sm:pt-2">
            <div className="text-sm text-muted-foreground">
              {selected.length}/{entries.length} entries · {fmtDuration(billed)} billable ·{" "}
              <span className="font-semibold text-foreground">
                {fmtDuration(totalMin)}
              </span>{" "}
              <span className="max-sm:hidden">→ ZEP on {date}</span>
            </div>
            <div className="flex gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
              <Button variant="secondary" onClick={closeReview} disabled={phase === "submitting"}>
                Back to day
              </Button>
              <Button
                onClick={submit}
                disabled={phase === "submitting" || selected.length === 0}
              >
                {phase === "submitting" ? (
                  <>
                    <Loader2 size={13} className="animate-spin" /> Submitting…
                  </>
                ) : (
                  <>
                    <Send size={13} /> Submit {selected.length} {selected.length === 1 ? "entry" : "entries"}
                    <kbd className="ml-1 rounded bg-black/20 px-1 text-[10px] font-normal opacity-80">
                      Ctrl+↵
                    </kbd>
                  </>
                )}
              </Button>
            </div>
          </div>
        </>
      )}

      {phase === "done" && result && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-ok">
            <Check size={18} />
            <span className="text-lg font-semibold">
              {result.submitted} entries submitted
            </span>
          </div>
          {result.skipped.length > 0 && (
            <div className="text-sm text-warn">
              ⊘ Skipped (overlap with existing ZEP entries):{" "}
              {result.skipped.map((s) => `${s.from}–${fmtTime(s.to)}`).join(", ")}
            </div>
          )}
          {result.errors.length > 0 && (
            <div className="rounded-md border border-destructive/50 bg-destructive/10 p-2 text-sm">
              {result.errors.map((e, i) => (
                <div key={i}>
                  ✗ {e.entry}: {e.error}
                </div>
              ))}
            </div>
          )}
          {result.warnings.length > 0 && (
            <div className="text-xs text-muted-foreground">
              {result.warnings.map((w, i) => (
                <div key={i}>⚠ {w}</div>
              ))}
            </div>
          )}
          {partialCount > 0 && <p className="text-sm text-warn">Partly covered quarters ({partialCount}) still need a manual check.</p>}
          <div className="flex justify-end">
            {result.remaining > 0 || gapCount > 0 ? (
              <Button onClick={onClose}>Continue review · {result.remaining} drafts · {gapCount} gaps</Button>
            ) : (
              <>
                <Button variant="secondary" onClick={onClose}>Close</Button>
                {nextDay && <Button className="ml-2" onClick={nextDay} aria-keyshortcuts="n">
                  Next day → <kbd className="border-current/30 bg-transparent text-inherit">N</kbd>
                </Button>}
              </>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
