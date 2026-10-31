import * as React from "react";
import { AlertTriangle, Check, Loader2, Send } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
  onSubmitted,
  onPickTask,
}: SubmitDialogProps) {
  const validPairs = React.useMemo(
    () => new Set(options.map((o) => `${o.projectName} ${o.taskName}`)),
    [options]
  );
  const isValid = (e: SuggestedEntry) =>
    validPairs.has(`${e.project} ${e.subtask ?? e.task}`);

  const [checked, setChecked] = React.useState<Set<string>>(new Set());
  const [phase, setPhase] = React.useState<Phase>("review");
  const [result, setResult] = React.useState<{
    submitted: number;
    skipped: { from: string; to: string }[];
    errors: { entry: string; error: string; index?: number; candidates?: TaskCandidate[] }[];
    warnings: string[];
  } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [ambiguities, setAmbiguities] = React.useState<Ambiguity[]>([]);

  React.useEffect(() => {
    if (open) {
      // Default selection: approved & valid entries; if none are approved yet,
      // fall back to the valid entries the analyzer was confident about —
      // low-confidence rows must be ticked deliberately.
      const approvedValid = entries.filter((e) => e.approved && isValid(e));
      const base =
        approvedValid.length > 0
          ? approvedValid
          : entries.filter((e) => isValid(e) && e.confidence >= LOW_CONFIDENCE);
      setChecked(new Set(base.map((e) => e.id)));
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

  const selected = entries.filter((e) => checked.has(e.id));
  const totalMin = selected.reduce(
    (s, e) => s + Math.max(0, endMinOf(e.to) - timeToMin(e.from)),
    0
  );

  const unreviewed = selected.filter((e) => !e.approved);
  const lowConf = selected.filter((e) => !e.approved && e.confidence < LOW_CONFIDENCE);
  const warnings = [
    unreviewed.length > 0 &&
      `${unreviewed.length} of ${selected.length} selected entries are not approved yet.`,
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
      setResult(r);
      setPhase("done");
      onSubmitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("review");
    }
  };

  const pickCandidate = (a: Ambiguity, c: TaskCandidate) => {
    onPickTask?.(a.id, { task: c.task, subtask: c.subtask });
    setAmbiguities((cur) => cur.filter((x) => x.id !== a.id));
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      locked={phase === "submitting"}
      onConfirm={
        phase === "done" ? onClose : selected.length > 0 ? () => void submit() : undefined
      }
      title={
        phase === "done" ? `Submitted — ${date}` : `Submit to ZEP — ${date}`
      }
      className="max-w-4xl"
    >
      {phase !== "done" && (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <table className="w-full text-sm">
            <tbody>
              {entries.map((e) => {
                const valid = isValid(e);
                const low = !e.approved && e.confidence < LOW_CONFIDENCE;
                return (
                  <tr
                    key={e.id}
                    className={cn(
                      "[&>td]:border-b [&>td]:border-border/50 [&>td]:py-1.5",
                      low && "bg-warn/[0.08]",
                      !checked.has(e.id) && "opacity-45"
                    )}
                  >
                    <td className="w-8">
                      <input
                        type="checkbox"
                        checked={checked.has(e.id)}
                        disabled={!valid}
                        onChange={() => toggle(e.id)}
                        className="size-4 accent-[var(--primary)] cursor-pointer"
                      />
                    </td>
                    <td className="w-28 whitespace-nowrap tabular-nums">
                      {e.from}–{fmtTime(e.to)}
                    </td>
                    <td className="w-64 pr-2">
                      <div className="truncate font-medium">{e.project}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {e.subtask ? `${e.task} / ${e.subtask}` : e.task}
                        {e.billable !== undefined &&
                          (e.billable ? " · billable" : " · non-bill")}
                      </div>
                    </td>
                    <td className="pr-2 text-xs text-muted-foreground">
                      <div className="line-clamp-2">{e.note}</div>
                      {low && e.reasoning && (
                        <div className="mt-0.5 line-clamp-2 text-warn/90" title={e.reasoning}>
                          {e.reasoning}
                        </div>
                      )}
                      {!valid && (
                        <span className="mt-0.5 inline-flex items-center gap-1 text-bad">
                          <AlertTriangle size={11} /> unknown project/task — fix in the
                          table first
                        </span>
                      )}
                    </td>
                    <td className="w-16 text-right whitespace-nowrap">
                      {e.approved && (
                        <Check size={12} className="mr-1 inline text-ok" aria-label="approved" />
                      )}
                      <Badge
                        variant={
                          e.confidence >= 75 ? "ok" : e.confidence >= 45 ? "warn" : "bad"
                        }
                      >
                        {e.confidence}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>

          {warnings.length > 0 && phase === "review" && (
            <div className="mt-3 shrink-0 space-y-0.5 rounded-md border border-warn/40 bg-warn/10 p-2 text-sm text-warn">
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

          <div className="mt-4 flex shrink-0 items-center justify-between border-t border-border/60 pt-3">
            <div className="text-sm text-muted-foreground">
              {selected.length} entries ·{" "}
              <span className="font-semibold text-foreground">
                {fmtDuration(totalMin)}
              </span>{" "}
              → ZEP on {date}
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={onClose} disabled={phase === "submitting"}>
                Cancel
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
                    <Send size={13} /> Submit {selected.length} entries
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
          <div className="flex justify-end">
            <Button onClick={onClose}>Close</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
