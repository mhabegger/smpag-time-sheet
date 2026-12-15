import * as React from "react";
import {
  createFileRoute,
  Link,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { addDays, format, parseISO } from "date-fns";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  SlidersHorizontal,
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  Check,
  EyeOff,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
} from "lucide-react";
import {
  fetchDay,
  fetchOptions,
  queueAnalysis,
  recheckManicTime,
  addRecurringMemory,
  saveDayContext,
  saveDayEntries,
  setDayIgnored,
} from "@/server/fns";
import { useHotkeys } from "@/lib/hotkeys";
import { findRecurringRuleCandidate } from "@/lib/recurring";
import { fmtDuration, timeToMin, cn, endMinOf, fmtTime } from "@/lib/utils";
import { STATUS_META } from "@/lib/status";
import { approveAndAdvance, duration, enqueueDraftSave, firstOpenDraft, flushDraftSaves, reviewRows, uncovered } from "@/lib/review";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/input";
import { DayTimeline } from "@/components/day-timeline";
import { CalendarConnect } from "@/components/calendar-connect";
import { EntryTable } from "@/components/entry-table";
import { ChatEdit } from "@/components/chat-edit";
import {
  useDayThumbnails,
  ScreenshotViewer,
  type ShotRange,
} from "@/components/screenshots";
import { SubmitDialog } from "@/components/submit-dialog";
import { HelpDialog } from "@/components/help-dialog";
import { TierSelector, useModelTier } from "@/components/tier-selector";
import { useProjectRefresh } from "@/components/use-project-refresh";
import { useQueueWatch } from "@/components/use-queue-watch";
import type {
  ChatRef,
  NonWorkSegment,
  ScreenshotThumb,
  SuggestedEntry,
} from "@/lib/types";

export const Route = createFileRoute("/day/$date")({
  validateSearch: (s: Record<string, unknown>): { review?: string } => ({
    review: typeof s.review === "string" && /^\d{4}-\d\d-\d\d(,\d{4}-\d\d-\d\d){0,30}$/.test(s.review)
      && s.review.split(",").every(date => Number.isFinite(parseISO(date).getTime()))
      ? s.review : undefined,
  }),
  loader: async ({ params }) => {
    const [detail, options] = await Promise.all([
      fetchDay({ data: { date: params.date } }),
      fetchOptions({ data: { date: params.date } }).catch(() => []),
    ]);
    return { detail, options };
  },
  component: function DayRoute() {
    const { date } = Route.useParams();
    return <DayView key={date} />;
  },
});

function subscribePhone(cb: () => void) {
  const media = window.matchMedia("(max-width: 639px)");
  media.addEventListener("change", cb);
  return () => media.removeEventListener("change", cb);
}

function DayView() {
  const { detail, options } = Route.useLoaderData();
  const phone = React.useSyncExternalStore(subscribePhone,
    () => window.matchMedia("(max-width: 639px)").matches, () => false);
  const [toolsOpen, setToolsOpen] = React.useState(false);
  const [selectedPanel, setPanel] = React.useState<"context" | "timeline" | "chat" | "gaps" | null>("timeline");
  const showTools = () => {
    setToolsOpen(true);
    requestAnimationFrame(() => document.querySelector("[data-chat-edit]")?.scrollIntoView({block:"center"}));
  };
  const { date } = Route.useParams();
  const router = useRouter();
  const navigate = useNavigate();
  const [tier, setTier] = useModelTier();
  const { refreshing: projRefreshing, run: runProjectRefresh } = useProjectRefresh();

  const record = detail.record;
  const analyzing = record.status === "analyzing";

  // ---- local editable state (reset when analysis / submit changes the record) ----
  const resetKey = `${date}|${record.analysis?.analyzedAt ?? "none"}|${record.submitResult?.submittedAt ?? "none"}`;
  const [entries, setEntries] = React.useState<SuggestedEntry[]>(record.suggestions);
  const [nonWork, setNonWork] = React.useState<NonWorkSegment[]>(record.nonWork);
  const [context, setContext] = React.useState(record.context ?? "");
  const [dismissedRecurringRule, setDismissedRecurringRule] = React.useState<string | null>(null);
  const [savedRecurringRule, setSavedRecurringRule] = React.useState<string | null>(null);
  const [recurringMemoryMessage, setRecurringMemoryMessage] = React.useState<string | null>(null);
  const [rememberingRule, setRememberingRule] = React.useState(false);
  const lastResetKey = React.useRef(resetKey);
  if (lastResetKey.current !== resetKey) {
    lastResetKey.current = resetKey;
    setEntries(record.suggestions);
    setNonWork(record.nonWork);
    setContext(record.context ?? "");
  }
  React.useEffect(() => {
    setDismissedRecurringRule(null);
    setSavedRecurringRule(null);
    setRecurringMemoryMessage(null);
  }, [date]);

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const { review } = Route.useSearch();
  const queue = review?.split(",") ?? [];
  const position = queue.indexOf(date);
  const next = position >= 0 ? queue[position + 1] : undefined;
  const nextDay = next ? () => navigate({ to: "/day/$date", params: { date: next }, search: { review } }) : undefined;
  const [chatBusy, setChatBusy] = React.useState(false);
  const [submitOpen, setSubmitOpen] = React.useState(false);
  const [editFromReview, setEditFromReview] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (next) void router.preloadRoute({ to: "/day/$date", params: { date: next }, search: { review } })
      .catch(() => {}); // Navigation can retry a failed preload.
  }, [next, review, router]);
  const gaps = React.useMemo(() => uncovered(detail, entries, nonWork), [detail, entries, nonWork]);
  const rows = React.useMemo(() => phone ? [] : reviewRows(detail, entries, nonWork, options),
    [phone, detail, entries, nonWork, options]);
  // Initialize the cursor once per queued day. Editing and filtering own it afterwards.
  const startedReview = React.useRef(false);
  React.useEffect(() => {
    if (position < 0) {
      startedReview.current = false;
      return;
    }
    if (startedReview.current || analyzing || window.matchMedia("(max-width: 639px)").matches) return;
    startedReview.current = true;
    const id = firstOpenDraft(rows);
    if (!id) return;
    setSelectedId(id);
    requestAnimationFrame(() => document.querySelector(`[data-entry-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "nearest" }));
  }, [position, analyzing, rows]);
  const cautions = new Map(rows.map(r => [r.entry.id, r.caution]));
  const blockedIds = new Set(rows.filter(r => r.blocked).map(r => r.entry.id));
  const focusEntry = (id: string) => {
    setSubmitOpen(false);
    setSelectedId(id);
    requestAnimationFrame(() => document.querySelector(`[data-entry-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "center" }));
  };
  const [helpOpen, setHelpOpen] = React.useState(false);
  const [openShot, setOpenShot] = React.useState<ScreenshotThumb | null>(null);

  // Height of the sticky header, so the pinned chat box sits right below it
  // (the header wraps to two rows on narrow windows).
  const stickyHeaderRef = React.useRef<HTMLDivElement>(null);
  const [stickyHeaderH, setStickyHeaderH] = React.useState(88);
  React.useLayoutEffect(() => {
    const el = stickyHeaderRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStickyHeaderH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [phone, toolsOpen]);
  const [shotRange, setShotRange] = React.useState<ShotRange | null>(null);
  const [refs, setRefs] = React.useState<ChatRef[]>([]);
  const contextRef = React.useRef<HTMLTextAreaElement>(null);

  const refedEntryIds = React.useMemo(
    () => new Set(refs.filter((r) => r.kind === "entry").map((r) => r.id)),
    [refs]
  );
  const refedGaps = React.useMemo(
    () =>
      new Set(
        refs.filter((r) => r.kind === "gap").map((r) => `${r.from}-${r.to}`)
      ),
    [refs]
  );
  const toggleEntryRef = (e: SuggestedEntry) =>
    setRefs((cur) =>
      cur.some((r) => r.kind === "entry" && r.id === e.id)
        ? cur.filter((r) => !(r.kind === "entry" && r.id === e.id))
        : [
            ...cur,
            {
              kind: "entry",
              id: e.id,
              label: `${e.from}–${fmtTime(e.to)} ${e.project.replace(/^26__/, "")}`,
            },
          ]
    );
  const toggleGapRef = (from: string, to: string) =>
    setRefs((cur) =>
      cur.some((r) => r.kind === "gap" && r.from === from && r.to === to)
        ? cur.filter((r) => !(r.kind === "gap" && r.from === from && r.to === to))
        : [...cur, { kind: "gap", from, to, label: `gap ${from}–${to}` }]
    );

  const thumbs = useDayThumbnails(detail.screenshots);

  // ---- debounced autosave of entry edits (flushed on unmount / day change) ----
  const dirtyRef = React.useRef(false);
  const latestRef = React.useRef({ date, entries, nonWork });
  latestRef.current = { date, entries, nonWork };
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const saving = React.useRef(Promise.resolve());
  const trySave = React.useCallback(
    (d: string, e: SuggestedEntry[], nw: NonWorkSegment[]) =>
      enqueueDraftSave(
        saving,
        async () => {
          await saveDayEntries({ data: { date: d, suggestions: e, nonWork: nw } });
          setSaveError(null);
        },
        (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[autosave] failed for ${d}:`, err);
          // Re-mark dirty only while still on the same day — the flushes and
          // the retry button then resend the current edits.
          if (latestRef.current.date === d) dirtyRef.current = true;
          setSaveError(`Saving ${d} failed: ${msg}`);
        }
      ),
    []
  );
  React.useEffect(() => {
    if (!dirtyRef.current) return;
    const t = setTimeout(() => {
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      void trySave(date, entries, nonWork);
    }, 700);
    return () => {
      clearTimeout(t);
      if (dirtyRef.current && latestRef.current.date !== date) {
        dirtyRef.current = false;
        void trySave(date, entries, nonWork);
      }
    };
  }, [entries, nonWork, date, trySave]);
  React.useEffect(
    () => () => {
      if (dirtyRef.current) {
        dirtyRef.current = false;
        const { date: d, entries: e, nonWork: nw } = latestRef.current;
        void trySave(d, e, nw);
      }
    },
    [trySave]
  );
  const retrySave = () => {
    dirtyRef.current = false;
    const { date: d, entries: e, nonWork: nw } = latestRef.current;
    void trySave(d, e, nw);
  };

  const flushEdits = async () => {
    await flushDraftSaves(saving, dirtyRef, retrySave);
    if (latestRef.current.entries !== entries || latestRef.current.nonWork !== nonWork)
      throw new Error("Draft changed. Review your selection before submitting.");
  };
  const changeEntries = (next: SuggestedEntry[]) => {
    dirtyRef.current = true;
    setEntries(next);
  };
  const changeNonWork = (next: NonWorkSegment[]) => {
    dirtyRef.current = true;
    setNonWork(next);
  };

  // ---- polling while analyzing: reload once this day leaves the queue ----
  useQueueWatch(
    analyzing,
    "queued",
    (q) => (q.running.includes(date) || q.pending.includes(date) ? "queued" : "done"),
    () => router.invalidate()
  );

  const [autoRefresh, setAutoRefresh] = React.useState(false);
  React.useEffect(() => {
    if (!autoRefresh || !detail.isToday) return;
    const t = setInterval(() => router.invalidate(), 5 * 60_000);
    return () => clearInterval(t);
  }, [autoRefresh, detail.isToday, router]);

  const gotoDay = (delta: number) => {
    const next = format(addDays(parseISO(date), delta), "yyyy-MM-dd");
    if (next > format(new Date(), "yyyy-MM-dd")) return;
    navigate({ to: "/day/$date", params: { date: next } });
  };

  // Ctrl/Cmd+← / → = previous / next day. Skipped while typing in a text
  // field (word-jump there) and while a dialog (e.g. screenshots) is open.
  const gotoDayRef = React.useRef(gotoDay);
  gotoDayRef.current = gotoDay;
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (document.querySelector("[role='dialog']")) return;
      const el = e.target as HTMLElement | null;
      const typing =
        el?.isContentEditable ||
        el?.tagName === "TEXTAREA" ||
        (el?.tagName === "INPUT" &&
          !["checkbox", "radio", "button"].includes((el as HTMLInputElement).type));
      if (typing) return;
      e.preventDefault();
      gotoDayRef.current(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const saveContextNow = async () => {
    if ((record.context ?? "") !== context)
      await saveDayContext({ data: { date, context } });
  };

  const recurringCandidate = React.useMemo(
    () => findRecurringRuleCandidate(context),
    [context]
  );
  const showRecurringSuggestion =
    recurringCandidate &&
    recurringCandidate !== dismissedRecurringRule &&
    recurringCandidate !== savedRecurringRule;
  const rememberRecurringRule = async () => {
    if (!recurringCandidate || rememberingRule) return;
    setRememberingRule(true);
    try {
      const result = await addRecurringMemory({ data: { rule: recurringCandidate } });
      setSavedRecurringRule(recurringCandidate);
      setRecurringMemoryMessage(
        result.added
          ? "Added to local recurring rules. It will be considered on matching future days."
          : "This rule is already stored in local recurring rules."
      );
    } finally {
      setRememberingRule(false);
    }
  };

  const [starting, setStarting] = React.useState(false);
  const analyze = async () => {
    if (starting || analyzing) return;
    setStarting(true); // instant feedback — the record status update lags a beat
    try {
      await saveContextNow();
      await queueAnalysis({ data: { dates: [date], tier } });
      await router.invalidate();
    } finally {
      setStarting(false);
    }
  };

  const [rechecking, setRechecking] = React.useState(false);
  const [recheckedAt, setRecheckedAt] = React.useState<string | null>(null);
  React.useEffect(() => setRecheckedAt(null), [date]);
  const recheck = async () => {
    if (rechecking) return;
    setRechecking(true);
    try {
      await recheckManicTime({ data: { date } });
      await router.invalidate({ sync: true });
      setRecheckedAt(format(new Date(), "HH:mm:ss"));
    } finally {
      setRechecking(false);
    }
  };

  const toggleIgnore = async () => {
    await setDayIgnored({ data: { date, ignored: record.status !== "ignored" } });
    router.invalidate();
  };

  const visibleIds = () => Array.from(
    document.querySelectorAll<HTMLElement>("[data-entry-id]"), el => el.dataset.entryId!
  );
  const approveCurrent = () => {
    const result = approveAndAdvance(entries, visibleIds(), selectedId, selectedId !== null && blockedIds.has(selectedId));
    if (result.entries !== entries) changeEntries(result.entries);
    const { nextId } = result;
    setSelectedId(nextId);
    if (nextId && nextId !== selectedId) requestAnimationFrame(() => {
      const row = document.querySelector(`[data-entry-id="${CSS.escape(nextId)}"][data-current="true"]`);
      row?.scrollIntoView({ block: "nearest" });
      // Focus the trigger so Enter opens search and N can still advance.
      row?.querySelector<HTMLButtonElement>("[data-project-picker] button")?.focus({ preventScroll: true });
    });
  };

  // j / k move the row cursor through the rows currently shown (follows the
  // "needs attention" filter, since it walks the rendered table).
  const moveSelection = (dir: 1 | -1) => {
    const ids = visibleIds();
    if (ids.length === 0) return;
    const idx = selectedId ? ids.indexOf(selectedId) : -1;
    const next =
      idx === -1 ? ids[dir === 1 ? 0 : ids.length - 1] : ids[Math.max(0, Math.min(ids.length - 1, idx + dir))];
    setSelectedId(next);
    document
      .querySelector(`[data-entry-id="${next}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const toggleSelectedApproval = () => {
    if (!selectedId) return;
    if (blockedIds.has(selectedId) && !entries.find(e => e.id === selectedId)?.approved) return;
    changeEntries(
      entries.map((x) => (x.id === selectedId ? { ...x, approved: !x.approved } : x))
    );
  };

  useHotkeys({
    j: () => moveSelection(1),
    k: () => moveSelection(-1),
    // only with a row cursor, so Space still scrolls the page otherwise
    ...(selectedId ? { " ": () => toggleSelectedApproval() } : {}),
    "[": () => gotoDay(-1),
    "]": () => gotoDay(1),
    a: () => void analyze(),
    c: () => {
      setPanel("context");
      requestAnimationFrame(() => contextRef.current?.focus());
    },
    "/": () => {
      setPanel("chat");
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("[data-chat-edit] textarea")?.focus());
    },
    s: () => entries.length > 0 && !chatBusy && !analyzing && !starting && setSubmitOpen(true),
    n: (event) => { if (!event.repeat) approveCurrent(); },
    e: () => (document.querySelector("[data-add-entry]") as HTMLButtonElement | null)?.click(),
    x: () => void toggleIgnore(),
    g: () => navigate({ to: "/", search: { month: date.slice(0, 7) } }),
    "shift+?": () => setHelpOpen(true),
  }, !phone);

  const meta = STATUS_META[record.status];
  const zepMin = detail.zepEntries.reduce(
    (s, z) => s + Math.max(0, endMinOf(z.to) - timeToMin(z.from)),
    0
  );

  // Everything reviewed = there are entries and all of them are approved.
  const allReviewed = entries.length > 0 && entries.every((e) => e.approved);
  const revealTools = toolsOpen || (!entries.length && !detail.zepEntries.length);
  const approved = entries.filter(e => e.approved).length;
  const hasChat = entries.length > 0 || !!record.analysis;
  const panel = (selectedPanel === "gaps" && !gaps.length) || (selectedPanel === "chat" && !hasChat)
    ? "timeline" : selectedPanel;
  const showContext = phone || panel === "context";
  const metrics = [
    ["Active", detail.unavailable.includes("Activity") ? "Unavailable" : fmtDuration(detail.activeMinutes)],
    ["Draft time", fmtDuration(rows.reduce((sum, r) => sum + Math.max(0, duration(r.entry) || 0), 0))],
    ["Billable drafts", rows.some(r => r.billable == null) ? "Unresolved" :
      fmtDuration(rows.reduce((sum, r) => sum + (r.billable ? Math.max(0, duration(r.entry) || 0) : 0), 0))],
    ["In ZEP", detail.unavailable.includes("ZEP") ? "Unavailable" : fmtDuration(zepMin)],
  ];

  return (
    <div
      className={cn(
        "min-h-screen transition-colors",
        allReviewed && "bg-ok/[0.06]"
      )}
    >
      {!phone && <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground sm:hidden">
        <Loader2 className="animate-spin" size={18}/> Opening {format(parseISO(date),"EEE, d MMM")}…
      </div>}
      <div
        className={cn(
          "day-view mx-auto max-w-[1700px] p-6 max-sm:p-0 max-sm:pb-28",
          !phone && "max-sm:hidden",
          allReviewed && "ring-1 ring-inset ring-ok/20"
        )}
      >
      {phone && <>
        <nav className="phone-nav">
          <Link to="/" search={{ month: date.slice(0,7) }} aria-label="Monthly overview"><CalendarDays size={21}/></Link>
          <button aria-label="Previous day" onClick={() => gotoDay(-1)} disabled={chatBusy}><ChevronLeft size={20}/></button>
          <div><strong>{format(parseISO(date), "EEE, d MMM")}</strong>
            <span>{position >= 0 ? `Day ${position+1} of ${queue.length}` : format(parseISO(date),"yyyy")}</span>
          </div>
          <button aria-label="Next day" onClick={() => gotoDay(1)} disabled={chatBusy || detail.isToday}><ChevronRight size={20}/></button>
          <button aria-label="Day tools" aria-expanded={toolsOpen} onClick={() => setToolsOpen(!toolsOpen)}><SlidersHorizontal size={20}/></button>
        </nav>
        {(record.error || analyzing || chatBusy || record.status === "ignored") &&
          <p className="phone-warning">{record.error || (chatBusy ? "Applying chat changes…" : meta.label)}</p>}
        {nextDay && <button className="phone-queue" disabled={chatBusy} onClick={nextDay}>
          Next in review · {format(parseISO(next!), "EEE, d MMM")} <ChevronRight size={14}/>
        </button>}
      </>}
      <div className={!phone ? "contents" : revealTools ? "phone-tools" : "hidden"}>
      {/* header + meta strip stay pinned to the top while scrolling */}
      <div
        ref={stickyHeaderRef}
        className="sticky top-0 z-40 -mx-6 mb-4 border-b border-border/60 bg-background/95 px-6 pb-2 pt-3 backdrop-blur max-sm:static max-sm:mx-0 max-sm:px-0 max-sm:pt-0 max-sm:backdrop-blur-none"
      >
      <header className="mb-2 flex flex-wrap items-center gap-3 max-sm:justify-between max-sm:gap-1">
        <Link
          to="/"
          search={{ month: date.slice(0, 7) }}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={14} /> Dashboard
        </Link>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" onClick={() => gotoDay(-1)} title="Previous day ([ or Ctrl+←)">
            <ChevronLeft size={16} />
          </Button>
          <h1 className="min-w-56 text-center text-lg font-semibold tabular-nums max-sm:min-w-0 max-sm:text-base">
            <span className="max-sm:hidden">{format(parseISO(date), "EEEE, d MMM yyyy")}</span>
            <span className="sm:hidden">{format(parseISO(date), "EEE, d MMM yyyy")}</span>
          </h1>
          <Button variant="ghost" size="icon" onClick={() => gotoDay(1)} title="Next day (] or Ctrl+→)">
            <ChevronRight size={16} />
          </Button>
        </div>
        <Badge
          variant={
            record.status === "submitted"
              ? "ok"
              : record.status === "analyzed" || record.status === "partial"
                ? "warn"
                : record.status === "error" || record.status === "missing"
                  ? "bad"
                  : record.status === "analyzing"
                    ? "info"
                    : "default"
          }
        >
          {analyzing && <Loader2 size={11} className="animate-spin" />}
          {meta.label}
        </Badge>
        {saveError && (
          <button
            onClick={retrySave}
            title={saveError}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-destructive/50 bg-destructive/10 px-2 py-0.5 text-xs text-bad hover:bg-destructive/20"
          >
            <AlertTriangle size={11} /> unsaved edits — click to retry
          </button>
        )}

        <div className="ml-auto flex items-center gap-2 max-sm:mt-2 max-sm:w-full max-sm:flex-wrap">
          <TierSelector tier={tier} onChange={setTier} />
          {detail.isToday && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="size-3.5 accent-[var(--primary)]"
              />
              auto-refresh
            </label>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={projRefreshing}
            onClick={() => runProjectRefresh(date.slice(0, 7), () => router.invalidate())}
            title="Re-fetch ZEP projects & tasks and reload"
          >
            <RefreshCw size={13} className={cn(projRefreshing && "animate-spin")} />
            {projRefreshing && <span className="ml-1">Updating…</span>}
          </Button>
          <Button variant="outline" size="sm" onClick={toggleIgnore} title="Ignore day (x)">
            <EyeOff size={13} />
            {record.status === "ignored" ? "Un-ignore" : "Ignore"}
          </Button>
          <Button
            size="sm"
            onClick={analyze}
            variant={!phone && entries.length ? "secondary" : "default"}
            disabled={analyzing || starting}
            title="Analyze (a)"
          >
            {analyzing || starting ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Sparkles size={13} />
            )}
            {starting ? "Starting…" : record.analysis ? "Re-analyze" : "Analyze"}
          </Button>
          <Button
            size="sm"
            className="h-9 px-4 text-sm max-sm:hidden"
            disabled={entries.length === 0 || chatBusy || analyzing || starting}
            onClick={() => setSubmitOpen(true)}
            title="Open the final ZEP confirmation (S)"
          >
            <Send size={13} /> Submit to ZEP…
          </Button>
        </div>
      </header>

      {/* meta strip */}
      {!phone && <div className="desktop-metrics">
        {metrics.map(([label, value]) => <div key={label}>{label}<strong>{value}</strong></div>)}
        <div>Approved<strong>{approved} / {entries.length}</strong>
          <div className="mt-1 h-1 rounded-full bg-secondary"><div className="h-full rounded-full bg-primary"
            style={{width: (entries.length ? approved / entries.length * 100 : 0) + "%"}}/></div>
        </div>
      </div>}
      </div>
      {!phone && <div className="desktop-tabs mb-3">
        {(["timeline", "context", "chat", "gaps"] as const).map(key => {
          if ((key === "chat" && !hasChat) || (key === "gaps" && !gaps.length)) return null;
          const labels = {timeline: "Activity & calendar", context: context.trim() ? "Context •" : "Context",
            chat: "Edit with AI", gaps: `${gaps.length} active ${gaps.length === 1 ? "gap" : "gaps"}`};
          return <button key={key} aria-expanded={key === "context" ? showContext : key === "chat" && refs.length > 0 || panel === key}
            className={key === "gaps" ? "text-warn" : ""} onClick={() => setPanel(panel === key ? null : key)}>
            {labels[key]}</button>;
        })}
        {record.analysis?.partialUntil && <span className="ml-auto text-xs text-warn">Analyzed until {record.analysis.partialUntil}</span>}
      </div>}
      <div className={cn("mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground", !phone && panel !== "timeline" && "hidden")}>
        <span>
          Active:{" "}
          <span className="font-medium text-foreground">{fmtDuration(detail.activeMinutes)}</span>
          {detail.activeSpans.length > 0 && (
            <span
              title={detail.activeSpans.map((s) => `${s.from}–${s.to}`).join("\n")}
            >
              {" "}
              ({detail.activeSpans
                .slice(0, 3)
                .map((s) => `${s.from}–${s.to}`)
                .join(", ")}
              {detail.activeSpans.length > 3 && `, +${detail.activeSpans.length - 3} more`})
            </span>
          )}
        </span>
        {detail.unattendedMinutes > 0 && (
          <span
            className="text-muted-foreground/80"
            title={`No window switches for a long stretch — machine left on, not counted as active:\n${detail.unattended
              .map((u) => `${u.from}–${u.to}`)
              .join("\n")}`}
          >
            Unattended:{" "}
            <span className="font-medium text-foreground/80">
              {fmtDuration(detail.unattendedMinutes)}
            </span>{" "}
            not counted
          </span>
        )}
        <span>
          In ZEP:{" "}
          <span className={cn("font-medium", zepMin > 0 ? "text-ok" : "text-foreground")}>
            {fmtDuration(zepMin)}
          </span>
        </span>
        {record.analysis && (
          <span>
            Analyzed {format(new Date(record.analysis.analyzedAt), "MMM d HH:mm")} ·{" "}
            {record.analysis.model}
            {record.analysis.partialUntil && ` · covers until ${record.analysis.partialUntil}`}
          </span>
        )}
      </div>

      {!phone && position >= 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border bg-card px-3 py-2 text-sm">
          <strong>Day {position + 1} of {queue.length}</strong>
          <span className="text-muted-foreground">
            {entries.length > approved && <>Check the highlighted draft. <kbd>N</kbd> approves it and moves down. </>}
            Approving keeps drafts local.
          </span>
          {nextDay && <Button className="ml-auto" size="sm" variant="outline" disabled={chatBusy} onClick={nextDay}>
            Next day · {format(parseISO(next!), "EEE, d MMM")} →
          </Button>}
        </div>
      )}
      {detail.unavailable.length > 0 && (
        <p className="mb-3 text-sm text-warn">{detail.unavailable.join(" and ")} unavailable. Coverage is incomplete.</p>
      )}
      {!phone && panel === "gaps" && gaps.length > 0 && (
        <section className="mb-4 rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm">
          <strong className="text-warn">{gaps.length} active {gaps.length === 1 ? "gap" : "gaps"}</strong>
          <span className="ml-2 text-muted-foreground">Check for missed work. Activity alone does not establish billable time.</span>
          {gaps.map(g => (
            <div key={g.from} className="mt-2 flex items-center gap-3">
              <span className="tabular-nums">{g.from}–{fmtTime(g.to)}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={g.evidence.join("\n")}>{g.evidence.join(" · ")}</span>
              {g.partial ? <span className="text-xs text-warn">Partly covered · check times</span> :
              <Button variant="outline" size="sm" disabled={analyzing || chatBusy} onClick={() => {
                const id = crypto.randomUUID();
                changeEntries([...entries, { id, from: g.from, to: g.to, project: "", task: "", note: "", confidence: 100, locked: true }]);
                focusEntry(id);
              }}>+ Draft</Button>}
            </div>
          ))}
        </section>
      )}
      {record.error && (
        <div className="mb-4 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm whitespace-pre-wrap">
          {record.error}
        </div>
      )}

      {record.analysis?.summary && (phone || panel === "timeline") && (
        <p className="mb-4 rounded-md border border-border bg-card/60 p-3 text-sm text-muted-foreground">
          {record.analysis.summary}
        </p>
      )}

      {!phone && allReviewed && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-ok/40 bg-ok/10 p-3 text-sm">
          <Check size={16} className="text-ok" />
          <span className="font-medium text-ok">
            All {entries.length} entries reviewed.
          </span>
          <span className="text-muted-foreground">
            {gaps.length > 0 && "Check active gaps for missed work. "}Press <kbd>S</kbd> to open the final ZEP confirmation.
          </span>
        </div>
      )}

      {/* context notes */}
      <section className={cn("mb-5", !showContext && "hidden")}>
        <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Context for this day{" "}
          <span className="font-normal normal-case opacity-70">
            — tell the analyzer what it can't see (customer visits, meetings, vacation…). Saved on blur; used on next analyze. <kbd>c</kbd>
          </span>
        </label>
        <Textarea
          ref={contextRef}
          rows={2}
          value={context}
          placeholder='e.g. "09:00-12:00 on-site at CH Media with S. Handke (P80133 / 1.2)" or "afternoon off"'
          onChange={(e) => setContext(e.target.value)}
          onBlur={() => void saveContextNow()}
          onKeyDown={(e) => {
            if (e.key === "Escape") (e.target as HTMLTextAreaElement).blur();
          }}
        />
        {showRecurringSuggestion && (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-primary/35 bg-primary/10 px-3 py-2 text-sm">
            <BookmarkPlus size={15} className="text-primary" />
            <span className="text-muted-foreground">
              This sounds recurring: <span className="text-foreground">“{recurringCandidate}”</span>
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={rememberingRule}
              onClick={() => void rememberRecurringRule()}
            >
              {rememberingRule ? "Adding…" : "Add to recurring rules"}
            </Button>
            <button
              type="button"
              className="text-xs text-muted-foreground underline hover:text-foreground"
              onClick={() => setDismissedRecurringRule(recurringCandidate)}
            >
              Not now
            </button>
          </div>
        )}
        {savedRecurringRule === recurringCandidate && (
          <p className="mt-2 text-xs text-ok">
            {recurringMemoryMessage}
          </p>
        )}
      </section>

      {/* timeline */}
      <div hidden={!phone && panel !== "timeline"}>
      {detail.timeline.length === 0 ? (
        <section className="mb-5">
          <div className="flex flex-wrap items-center gap-3 rounded-md border border-dashed border-border bg-card/60 p-4 text-sm text-muted-foreground">
            <span>No ManicTime activity recorded for this day.</span>
            <Button
              variant="secondary"
              size="sm"
              disabled={rechecking}
              onClick={() => void recheck()}
              title="Re-query ManicTime for this day (bypasses the cached result)"
            >
              <RefreshCw size={13} className={cn(rechecking && "animate-spin")} />
              {rechecking ? "Checking ManicTime…" : "Check ManicTime again"}
            </Button>
            {recheckedAt && !rechecking && (
              <span className="text-xs text-warn">
                Re-checked at {recheckedAt} — ManicTime still reports no activity for this day.
              </span>
            )}
          </div>
          {/* Meetings away from the computer still show up here. */}
          {detail.calendar.events.length > 0 && (
            <div className="mt-3">
              <DayTimeline
                timeline={detail.timeline}
                unattended={detail.unattended}
                entries={entries}
                nonWork={nonWork}
                zepEntries={detail.zepEntries}
                calendar={detail.calendar.events}
              />
            </div>
          )}
          <CalendarConnect calendar={detail.calendar} onConnected={() => void router.invalidate()} />
        </section>
      ) : (
        <section className="mb-5">
          <DayTimeline
            calendar={detail.calendar.status === "ok" ? detail.calendar.events : undefined}
            timeline={detail.timeline}
            unattended={detail.unattended}
            entries={entries}
            nonWork={nonWork}
            zepEntries={detail.zepEntries}
            selectedId={selectedId}
            onSelectEntry={(id) => {
              setSelectedId(id);
              document
                .querySelector(`[data-entry-id="${id}"]`)
                ?.scrollIntoView({ block: "center", behavior: "smooth" });
            }}
          />
          <CalendarConnect calendar={detail.calendar} onConnected={() => void router.invalidate()} />
        </section>
      )}

      {/* chat-to-edit */}
      </div>
      {(entries.length > 0 || record.analysis) && (
        <section
          className={cn("mb-5", !phone && refs.length > 0 && "sticky z-30",
            !phone && panel !== "chat" && !refs.length && !chatBusy && "hidden")}
          style={refs.length > 0 ? { top: stickyHeaderH + 8 } : undefined}
        >
          <ChatEdit
            onBusy={setChatBusy}
            date={date}
            entries={entries}
            nonWork={nonWork}
            refs={refs}
            tier={tier}
            onRemoveRef={(ref) =>
              setRefs((cur) =>
                cur.filter((r) =>
                  r.kind === "entry" && ref.kind === "entry"
                    ? r.id !== ref.id
                    : r.kind === "gap" && ref.kind === "gap"
                      ? !(r.from === ref.from && r.to === ref.to)
                      : true
                )
              )
            }
            onResult={(r) => {
              if (!phone) setPanel("chat");
              dirtyRef.current = true;
              setEntries(r.entries);
              setNonWork(r.nonWork);
              setRefs([]); // references consumed
            }}
          />
        </section>
      )}

      {phone && entries.length > 0 && <button className="phone-main w-full" onClick={() => setToolsOpen(false)}>Back to entries</button>}
      </div>
      {/* suggestions editor */}
      <section className="mb-5">
        {!phone && entries.length === 0 && !analyzing && (
          <div className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            No suggestions yet.{" "}
            <button className="text-primary underline cursor-pointer" onClick={analyze}>
              Analyze this day
            </button>{" "}
            or add entries manually.
          </div>
        )}
        {analyzing && entries.length === 0 ? (
          <div className="flex items-center gap-2 rounded-md border border-border p-6 text-sm text-muted-foreground">
            <Loader2 size={14} className="animate-spin" /> Analyzing — fetching ManicTime data,
            OCR-ing screenshots and classifying…
          </div>
        ) : (
          <EntryTable
            cautions={cautions}
            blockedIds={blockedIds}
            phone={phone ? {detail, gaps, busy:chatBusy || analyzing || starting, viewingShot:!!openShot,
              saveError, retry:retrySave, showTools, next:nextDay, editFromReview} : undefined}
            onSubmit={chatBusy || analyzing || starting ? undefined : () => setSubmitOpen(true)}
            entries={entries}
            zepEntries={detail.zepEntries}
            nonWork={nonWork}
            options={options}
            screenshots={detail.screenshots}
            thumbs={thumbs}
            onOpenShot={(s, range) => {
              setShotRange(range);
              setOpenShot(s);
            }}
            selectedId={selectedId}
            onSelect={id => { setEditFromReview(null); setSelectedId(id); }}
            onChange={changeEntries}
            onNonWorkChange={changeNonWork}
            refedEntryIds={refedEntryIds}
            refedGaps={refedGaps}
            onToggleEntryRef={toggleEntryRef}
            onToggleGapRef={toggleGapRef}
          />
        )}
      </section>

      <SubmitDialog
        key={date}
        detail={detail}
        nonWork={nonWork}
        gapCount={gaps.filter(g => !g.partial).length}
        partialCount={gaps.filter(g => g.partial).length}
        onEdit={id => { setEditFromReview(id); focusEntry(id); }}
        beforeSubmit={flushEdits}
        onNext={nextDay}
        open={submitOpen}
        onClose={() => setSubmitOpen(false)}
        date={date}
        entries={entries}
        options={options}
        onSubmitted={() => router.invalidate()}
        onPickTask={(id, patch) =>
          changeEntries(
            entries.map((e) =>
              e.id === id ? { ...e, ...patch, locked: true, approved: false } : e
            )
          )
        }
      />
      <ScreenshotViewer
        shots={detail.screenshots}
        thumbs={thumbs}
        current={openShot}
        range={shotRange}
        onClose={() => setOpenShot(null)}
        onNavigate={setOpenShot}
      />
      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      </div>
    </div>
  );
}
