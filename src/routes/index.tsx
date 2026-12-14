import * as React from "react";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { addMonths, format, parseISO, subMonths } from "date-fns";
import {
  Check,
  Clock3,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Play,
  SlidersHorizontal,
  RotateCw,
  Sparkles,
  X,
} from "lucide-react";
import { clearQueueErrors, fetchMonth, queueAnalysis, setDayIgnored } from "@/server/fns";
import { STATUS_META } from "@/lib/status";
import { fmtDuration, cn } from "@/lib/utils";
import { useHotkeys } from "@/lib/hotkeys";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { HelpDialog } from "@/components/help-dialog";
import { TierSelector, useModelTier } from "@/components/tier-selector";
import { useProjectRefresh } from "@/components/use-project-refresh";
import { useQueueWatch, queueKey } from "@/components/use-queue-watch";
import type { DayOverview } from "@/lib/types";

export const Route = createFileRoute("/")({
  validateSearch: (s: Record<string, unknown>): { month?: string } => ({
    month: typeof s.month === "string" ? s.month : undefined,
  }),
  loaderDeps: ({ search }) => ({ month: search.month }),
  loader: ({ deps }) => fetchMonth({ data: { month: deps.month } }),
  component: Dashboard,
});

const MONTH_FMT = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" });
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Dashboard() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const navigate = useNavigate();
  const [tier, setTier] = useModelTier();
  const [helpOpen, setHelpOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [showOptions, setShowOptions] = React.useState(false);
  const [onlyOpen, setOnlyOpen] = React.useState(false);
  const { refreshing: projRefreshing, run: runProjectRefresh } = useProjectRefresh();
  const [selected, setSelected] = React.useState<string>(
    data.days[data.days.length - 1]?.date ?? data.monthStart
  );

  // Days picked for a batch (re-)analysis: checkbox, Ctrl+click, Shift+click
  // for a range, or Space on the keyboard-highlighted day.
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [lastPicked, setLastPicked] = React.useState<string | null>(null);
  // Keep selection mode active even after the last day is unchecked.
  const picking = lastPicked !== null || picked.size > 0;
  const clearSelection = () => {
    setPicked(new Set());
    setLastPicked(null);
  };
  const togglePick = (date: string, range = false) => {
    const anchor = lastPicked;
    setPicked((cur) => {
      const next = new Set(cur);
      if (range && anchor) {
        const dates = data.days.map((d) => d.date);
        const [a, b] = [dates.indexOf(anchor), dates.indexOf(date)].sort((x, y) => x - y);
        if (a >= 0) for (const d of dates.slice(a, b + 1)) next.add(d);
      } else if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
    setLastPicked(date);
  };

  // Keep selection valid when the month changes
  React.useEffect(() => {
    if (!data.days.some((d) => d.date === selected)) {
      setSelected(data.days[data.days.length - 1]?.date ?? data.monthStart);
    }
    clearSelection();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.month]);

  const queueActive = data.queue.running.length > 0 || data.queue.pending.length > 0;
  // Reload the month only when a queued day starts/finishes, not every tick.
  useQueueWatch(queueActive, queueKey(data.queue), queueKey, () => router.invalidate());

  const missing = data.days.filter(
    (d) => d.status === "missing" || d.status === "error"
  );

  const gotoMonth = (delta: number) => {
    const next = format(
      delta < 0 ? subMonths(parseISO(data.monthStart), 1) : addMonths(parseISO(data.monthStart), 1),
      "yyyy-MM"
    );
    navigate({ to: "/", search: { month: next } });
  };

  const activateDay = (date: string, event?: React.MouseEvent) => {
    setSelected(date);
    if (picking || event?.ctrlKey || event?.metaKey || event?.shiftKey) {
      togglePick(date, event?.shiftKey);
      return;
    }
    void navigate({ to: "/day/$date", params: { date } });
  };

  const analyze = async (dates: string[]) => {
    if (dates.length === 0) return;
    setBusy(true);
    try {
      await queueAnalysis({ data: { dates, tier } });
      await router.invalidate();
    } finally {
      setBusy(false);
    }
  };

  const readyToReview = data.days.filter((d) => d.status === "analyzed").map((d) => d.date);
  const openDays = data.days.filter(d => !["submitted", "ignored", "empty"].includes(d.status));
  const reanalyzePicked = async () => {
    const dates = data.days.map((d) => d.date).filter((d) => picked.has(d));
    await analyze(dates);
    clearSelection();
  };

  const moveSelection = (delta: number) => {
    const idx = data.days.findIndex((d) => d.date === selected);
    const next = data.days[Math.max(0, Math.min(data.days.length - 1, idx + delta))];
    if (next) {
      setSelected(next.date);
      document
        .querySelector(`[data-date="${next.date}"]`)
        ?.scrollIntoView({ block: "nearest" });
    }
  };

  useHotkeys({
    arrowleft: () => moveSelection(-1),
    arrowright: () => moveSelection(1),
    arrowup: () => moveSelection(-7),
    arrowdown: () => moveSelection(7),
    enter: () => activateDay(selected),
    " ": () => togglePick(selected),
    a: () => analyze([selected]),
    "shift+a": () => analyze(missing.map((d) => d.date)),
    "[": () => gotoMonth(-1),
    "]": () => data.hasNext && gotoMonth(1),
    x: async () => {
      const day = data.days.find((d) => d.date === selected);
      if (!day) return;
      await setDayIgnored({ data: { date: selected, ignored: day.status !== "ignored" } });
      router.invalidate();
    },
    "shift+?": () => setHelpOpen(true),
  });

  const monthLabel = MONTH_FMT.format(parseISO(data.monthStart));
  // Shared scale for the per-day bars: the month's largest active OR ZEP total.
  const maxMinutes = Math.max(
    60,
    ...data.days.map((d) => Math.max(d.activeMinutes, d.zepMinutes))
  );
  const padStart = data.days[0]?.weekday ?? 0;

  return (
    <div className="dashboard mx-auto max-w-[1440px] p-6 max-sm:p-4">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-4 max-sm:mb-1">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight"><Clock3 className="text-primary max-sm:hidden"/>Timesheet</h1>
          <p className="mt-0.5 text-sm text-muted-foreground max-sm:hidden">
            Analyzer: {data.llmBackend}
          </p>
        </div>
        <button aria-label="Analysis settings" className="grid place-items-center text-primary sm:hidden" aria-expanded={showOptions} onClick={() => setShowOptions(!showOptions)}><SlidersHorizontal size={20}/></button>
        <div className={cn("flex items-center gap-2 max-sm:w-full", !showOptions && "max-sm:hidden")}>
          <TierSelector tier={tier} onChange={setTier} />
          <Button
            variant="secondary"
            size="sm"
            disabled={projRefreshing}
            onClick={() => runProjectRefresh(data.month, () => router.invalidate())}
            title="Re-fetch ZEP projects & tasks from the server and reload"
          >
            <RotateCw size={13} className={cn(projRefreshing && "animate-spin")} />
            {projRefreshing ? "Updating projects…" : "Refresh"}
          </Button>
        </div>
      </header>

      {/* month navigation */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 max-sm:mb-2 max-sm:[&>button]:w-full">
        <div className="flex flex-wrap items-center gap-1 max-sm:w-full max-sm:justify-between">
          <Button variant="ghost" size="icon" onClick={() => gotoMonth(-1)} title="Previous month ([)">
            <ChevronLeft size={18} />
          </Button>
          <h2 className="min-w-44 text-center text-lg font-semibold">{monthLabel}</h2>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => gotoMonth(1)}
            disabled={!data.hasNext}
            title="Next month (])"
          >
            <ChevronRight size={18} />
          </Button>
          {queueActive && (
            <Badge variant="info" className="ml-2">
              <Loader2 size={11} className="animate-spin" />
              {data.queue.running.length > 0
                ? `analyzing ${data.queue.running.map((d) => d.slice(5)).join(", ")}`
                : "queued"}
              {data.queue.pending.length > 0 && ` +${data.queue.pending.length}`}
            </Badge>
          )}
        </div>
        <Button
          size="sm"
          disabled={busy || missing.length === 0}
          className="sm:bg-secondary sm:text-foreground sm:hover:bg-accent max-sm:rounded-xl max-sm:bg-secondary max-sm:text-foreground max-sm:text-sm max-sm:disabled:hidden"
          onClick={() => analyze(missing.map((d) => d.date))}
          title={`Queue analysis for every un-booked day in ${monthLabel} using the ${tier} model`}
        >
          <Play size={13} /> Analyze {missing.length} missing in {monthLabel.split(" ")[0]}
        </Button>
      </div>

      {/* per-month stats */}
      <div className="month-stats mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Missing" value={String(data.stats.missing)} tone="bad" />
        <Stat label="Partially booked" value={String(data.stats.partial)} tone="warn" />
        <Stat label="Ready to review" value={String(data.stats.analyzed)} tone="warn" />
        <Stat label="Unbooked time" value={fmtDuration(data.stats.unbookedMin)} tone="info" />
      </div>

      {data.queue.recentErrors.length > 0 && (
        <div className="mb-5 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="font-medium">Recent analysis errors</div>
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                await clearQueueErrors();
                await router.invalidate();
              }}
              title="Remove these messages"
            >
              <X size={13} /> Dismiss
            </Button>
          </div>
          {data.queue.recentErrors.slice(0, 3).map((e, i) => (
            <div key={`${e.date}-${i}`} className="mt-1 text-muted-foreground">
              {e.date}: {e.error.slice(0, 200)}
            </div>
          ))}
        </div>
      )}

      {/* batch selection */}
      <div className="mb-3 flex min-h-8 flex-wrap items-center gap-2 text-sm">
        {picking ? (
          <>
            <span className="font-medium">{picked.size} selected</span>
            <Button
              size="sm"
              disabled={busy || picked.size === 0}
              onClick={() => void reanalyzePicked()}
              title={`Re-analyze the selected days with the ${tier} model. Approved and pinned rows are kept; other suggestions are replaced.`}
            >
              <Sparkles size={13} /> Re-analyze {picked.size} selected
            </Button>
            <Button variant="ghost" size="sm" onClick={clearSelection}>
              <X size={13} /> Clear
            </Button>
            <span className="text-xs text-muted-foreground">Click days to select or deselect. Clear to open a day.</span>
          </>
        ) : (
          <span className="text-xs text-muted-foreground max-sm:hidden">
            Select with Ctrl + click or Shift + click to re-analyze days.
          </span>
        )}
        {!picking && readyToReview.length > 0 && (
          <Button size="sm" className="xl:hidden max-sm:w-full max-sm:rounded-xl max-sm:text-base max-sm:font-semibold" onClick={() => navigate({
            to: "/day/$date", params: { date: readyToReview[0] },
            search: { review: readyToReview.join(",") },
          })}>
            <Play size={13} /> Review {readyToReview.length} {readyToReview.length === 1 ? "day" : "days"}
          </Button>
        )}
        {readyToReview.length > 0 && (
          <Button
            variant="secondary"
            size="sm"
            className={cn("ml-auto", !showOptions && "max-sm:hidden")}
            onClick={() => setPicked(new Set([...picked, ...readyToReview]))}
            title="Add every yellow “ready to review” day of this month to the selection"
          >
            <Check size={13} /> Select all ready to review ({readyToReview.length})
          </Button>
        )}
      </div>

      {/* calendar */}
      <div className="phone-tabs sm:hidden">
        <button aria-pressed={!onlyOpen} onClick={() => setOnlyOpen(false)}>All days <span>{data.days.length}</span></button>
        <button aria-pressed={onlyOpen} onClick={() => setOnlyOpen(true)}>To do <span>{openDays.length}</span></button>
      </div>
      {onlyOpen && !openDays.length && <p className="phone-hint sm:hidden">No days left to review.</p>}
      <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_19rem] xl:items-start xl:gap-6">
      <div className={cn("month-list grid grid-cols-7 gap-1.5 max-sm:grid-cols-1 max-sm:[&>div]:hidden", onlyOpen && "only-open", (showOptions || picking) && "selecting")}>
        {WEEKDAYS.map((w) => (
          <div key={w} className="pb-1 text-center text-[11px] font-medium text-muted-foreground/70">
            {w}
          </div>
        ))}
        {Array.from({ length: padStart }).map((_, i) => (
          <div key={`pad${i}`} />
        ))}
        {data.days.map((d) => (
          <DayCell
            key={d.date}
            day={d}
            selected={d.date === selected}
            picked={picked.has(d.date)}
            picking={picking}
            onTogglePick={(range) => togglePick(d.date, range)}
            maxMinutes={maxMinutes}
            onActivate={event => activateDay(d.date, event)}
            onSelect={() => setSelected(d.date)}
          />
        ))}
      </div>
      <aside className="hidden rounded-2xl border bg-card p-4 xl:block">
        <h2 className="flex items-center justify-between font-semibold">To do <span className="text-sm text-muted-foreground">{openDays.length} / {data.days.length} days</span></h2>
        <div className="my-4 h-1.5 overflow-hidden rounded-full bg-secondary">
          <div className="h-full bg-primary" style={{width: data.days.length ? (100 - 100 * openDays.length / data.days.length) + "%" : 0}}/>
        </div>
        {!picking && readyToReview.length > 0 && <Button className="mb-3 h-10 w-full" onClick={() => navigate({
          to: "/day/$date", params: {date: readyToReview[0]}, search: {review: readyToReview.join(",")},
        })}>Start review · {readyToReview.length} {readyToReview.length === 1 ? "day" : "days"} <ChevronRight size={16}/></Button>}
        {!openDays.length && <p className="text-sm text-muted-foreground">No open days this month.</p>}
        <div className="max-h-[29rem] divide-y overflow-auto">
          {openDays.map(day => <button key={day.date} className="flex w-full cursor-pointer items-center gap-3 py-3 text-left hover:bg-secondary aria-pressed:bg-primary/10"
            aria-pressed={picking ? picked.has(day.date) : undefined} onClick={event => activateDay(day.date, event)}>
            <i className={cn("size-2 rounded-full", STATUS_META[day.status].dotClass)}/>
            <span className="text-sm font-medium">{format(parseISO(day.date), "EEE, d MMM")}
              <span className="block text-xs text-muted-foreground">{dayLabel[day.status]}</span>
            </span>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">{fmtDuration(day.activeMinutes)} active</span>
            {picking ? <span className="size-4 rounded border text-primary">{picked.has(day.date) && <Check size={14}/>}</span>
              : <ChevronRight size={14} className="text-muted-foreground"/>}
          </button>)}
        </div>
      </aside>
      </div>
      {data.days.length === 0 && (
        <p className="py-10 text-center text-sm text-muted-foreground">
          No tracked activity in {monthLabel}.
        </p>
      )}

      <footer className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-4 text-xs text-muted-foreground">
        {(["missing", "partial", "analyzed", "submitted", "analyzing", "ignored", "empty"] as const).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span className={cn("h-2.5 w-2.5 rounded-full", STATUS_META[s].dotClass)} />
            {STATUS_META[s].label}
          </span>
        ))}
        <span className="ml-auto">
          {picking ? "Click a day to toggle selection" : "Click a day to open"} · <kbd>?</kbd> shortcuts
        </span>
      </footer>

      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "ok" | "warn" | "bad" | "info";
}) {
  const toneClass = { ok: "text-ok", warn: "text-warn", bad: "text-bad", info: "text-info" }[tone];
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className={cn("text-xl font-semibold", toneClass)}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

const dayLabel = { analyzed: "Review", partial: "Partial", empty: "Off", ignored: "Ignored",
  submitted: "In ZEP", missing: "Missing", analyzing: "Analyzing", error: "Failed" };

function DayCell({
  day,
  selected,
  picked,
  picking,
  onTogglePick,
  maxMinutes,
  onActivate,
  onSelect,
}: {
  day: DayOverview;
  selected: boolean;
  picked: boolean;
  /** Selection mode shows every checkbox. */
  picking: boolean;
  onTogglePick: (range: boolean) => void;
  maxMinutes: number;
  onActivate: React.MouseEventHandler<HTMLButtonElement>;
  onSelect: () => void;
}) {
  const meta = STATUS_META[day.status];
  return (
    <button
      data-date={day.date}
      data-status={day.status}
      onClick={onActivate}
      onMouseEnter={onSelect}
      title={`${day.date} — ${meta.label}\nActive ${fmtDuration(day.activeMinutes)} · ZEP ${fmtDuration(day.zepMinutes)}${
        day.unattendedMinutes > 0
          ? `\nUnattended ${fmtDuration(day.unattendedMinutes)} (machine left on) not counted`
          : ""
      }`}
      className={cn(
        "group flex h-24 cursor-pointer select-none flex-col rounded-md p-2 text-left transition-all max-sm:h-auto max-sm:flex-row max-sm:items-center max-sm:gap-3 max-sm:py-2",
        meta.cellClass,
        selected && "outline outline-2 outline-ring",
        picked && "ring-2 ring-primary"
      )}
    >
      <div className="flex items-start justify-between max-sm:flex-row-reverse max-sm:items-center">
        <span className="flex items-center gap-1.5 text-sm font-semibold max-sm:w-16">
          <span className="sm:hidden">{format(parseISO(day.date), "EEE")}</span>
          {format(parseISO(day.date), "d")}
          {day.hasContext && (
            <span className="h-1.5 w-1.5 rounded-full bg-info" title="Has context notes" />
          )}
        </span>
        <span
          role="checkbox"
          aria-checked={picked}
          aria-label={`Select ${day.date} for re-analysis`}
          title="Select for batch re-analysis (Ctrl+click / Space)"
          onClick={(e) => {
            e.stopPropagation();
            onTogglePick(e.shiftKey);
          }}
          className={cn(
            "flex size-4 items-center justify-center rounded border transition-opacity max-sm:mr-2 max-sm:size-8 max-sm:opacity-100",
            picked
              ? "border-primary bg-primary text-primary-foreground opacity-100"
              : "border-muted-foreground/50 bg-background/40",
            !picked && (picking ? "opacity-70" : "opacity-0 group-hover:opacity-70")
          )}
        >
          {picked && <Check size={11} strokeWidth={3} />}
        </span>
      </div>
      <span className="hidden items-center gap-1.5 text-xs sm:flex">
        <i className={cn("size-1.5 rounded-full", meta.dotClass)}/>{dayLabel[day.status]}
      </span>
      <span className="flex flex-1 items-center gap-2 text-[13px] sm:hidden">
        <i className={cn("size-2 shrink-0 rounded-full", meta.dotClass)}/>
        {day.status === "analyzed" ? "Ready" : day.status === "partial" ? "Partial" : day.status === "empty" ? "Off" : meta.label.split(" — ")[0]}
      </span>
      <div className="mt-auto text-[10px] leading-tight text-muted-foreground max-sm:my-auto max-sm:text-right max-sm:text-xs">
        {day.activeMinutes >= 15 && <div>{fmtDuration(day.activeMinutes)} active</div>}
        {day.zepMinutes > 0 && (
          <div className="text-ok/80">{fmtDuration(day.zepMinutes)} in ZEP</div>
        )}
      </div>
      {(day.activeMinutes > 0 || day.zepMinutes > 0) && (
        <div className="mt-1 flex flex-col gap-0.5 max-sm:hidden" aria-hidden>
          <Bar minutes={day.activeMinutes} max={maxMinutes} className="bg-muted-foreground/60" />
          <Bar minutes={day.zepMinutes} max={maxMinutes} className="bg-ok" />
        </div>
      )}
    </button>
  );
}

/** Thin horizontal bar, length proportional to minutes / max (month scale). */
function Bar({ minutes, max, className }: { minutes: number; max: number; className: string }) {
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-white/5">
      <div
        className={cn("h-full rounded-full", className)}
        style={{ width: `${Math.min(100, (minutes / max) * 100)}%` }}
      />
    </div>
  );
}
