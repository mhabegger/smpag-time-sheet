import * as React from "react";
import { ArrowRight, Check, ChevronLeft, ChevronRight, CircleAlert, Pencil, LockKeyhole,
  Plus, Scissors, Trash2, Merge, MessageSquarePlus, Image as Photo, CheckCircle2 } from "lucide-react";
import type { DayDetail, SuggestedEntry } from "@/lib/types";
import { duration, reviewRows, type uncovered } from "@/lib/review";
import { END_OF_DAY, fmtDuration, fmtTime, minToTime } from "@/lib/utils";
import type { EntryTableProps } from "./entry-table";
import { EntryThumbs, shotsInRange } from "./screenshots";
import { Dialog } from "./ui/dialog";
import { Combobox } from "./combobox";

export interface PhoneDay {
  detail: DayDetail;
  gaps: ReturnType<typeof uncovered>;
  busy: boolean;
  viewingShot: boolean;
  editFromReview?: string | null;
  saveError: string | null;
  retry: () => void;
  showTools: () => void;
  next?: () => void;
}

type Props = EntryTableProps & {
  phone: PhoneDay;
  add: () => void;
  create: (from: string, to: string) => void;
  update: (id: string, patch: Partial<SuggestedEntry>, opts?: { noAutoLock: boolean }) => void;
  split: (id: string) => void;
  merge: (id: string) => void;
  remove: (id: string) => void;
};
type Row = ReturnType<typeof reviewRows>[number];
const projectName = (s: string) => s.replace(/^\d\d__/, "") || "Choose project";
const color = (s: string) => s.includes("deliver.media") ? "#80aaff" : s.includes("SMPAG") ? "#ff908c" :
  ["#bfabff", "#69dec6", "#ffbd74", "#73d7fc"][Array.from(s).reduce((n, c) => n + c.charCodeAt(0), 0) % 4];
const quarters = Array.from({length: 97}, (_, i) => i === 96 ? END_OF_DAY : minToTime(i * 15));
const minutes = (e: SuggestedEntry) => Math.max(0, duration(e)) || 0;

export function PhoneEntries(p: Props) {
  const { entries, nonWork, options, selectedId, onSelect, phone, update } = p;
  const { detail, busy, gaps } = phone;
  const [tab, setTab] = React.useState("All");
  const rows = React.useMemo(() => reviewRows(detail, entries, nonWork, options), [detail, entries, nonWork, options]);
  const approved = rows.filter(r => r.entry.approved && !r.blocked);
  const pending = rows.filter(r => !r.entry.approved || r.blocked);
  const check = pending.filter(r => r.caution || r.billable);
  const total = rows.reduce((s, r) => s + minutes(r.entry), 0);
  const bill = rows.reduce((s, r) => s + (r.billable ? minutes(r.entry) : 0), 0);
  const booked = detail.zepEntries.reduce((s, z) => s + duration(z), 0);
  const selected = rows.find(r => r.entry.id === selectedId);
  const visible = tab === "Check" ? check : tab === "Open" ? pending : rows;
  const toggle = (r: Row) => update(r.entry.id, { approved: !r.entry.approved }, { noAutoLock: true });
  const [showBooked, setShowBooked] = React.useState(false);
  const approve = (r: Row) => {
    toggle(r);
    const next = visible.find(x => x.entry.from >= r.entry.from && x !== r && !x.entry.approved);
    onSelect(!r.entry.approved && next ? next.entry.id : null);
  };
  const quickReview = (r: Row) => {
    if (r.entry.approved || (!r.billable && !r.caution)) toggle(r);
    else onSelect(r.entry.id);
  };
  const filter = (name: string, count: number) => (
    <button aria-pressed={tab === name} onClick={() => setTab(name)}>
      {name} <span>{count}</span>
    </button>
  );
  return (
    <div className="phone-entries">
      <div className="phone-totals">
        <div><small>Draft time</small><strong>{fmtDuration(total)}</strong></div>
        <div><small>Billable</small><strong>{fmtDuration(bill)}</strong></div>
        <div><small>In ZEP</small><strong>{fmtDuration(booked)}</strong></div>
      </div>
      {total > 0 && <div className="phone-strip" aria-hidden>
        {rows.map(({entry:e}) => <i key={e.id} style={{flex: minutes(e), background: color(e.project)}} />)}
      </div>}
      <div className="phone-tabs">
        {filter("All", rows.length)}{filter("Open", pending.length)}{filter("Check", check.length)}{filter("Gaps", gaps.length)}
      </div>
      {detail.unavailable.length > 0 && <p className="phone-warning">{detail.unavailable.join(" and ")} unavailable. Coverage is incomplete.</p>}
      {tab === "Gaps" ? <>
        <p className="phone-hint">Active time outside your drafts and ZEP. Check the evidence before adding work.</p>
        {gaps.map(g => <div className="phone-gap" key={g.from}>
          <div className="flex items-center justify-between gap-2">
            <strong>{g.from} – {fmtTime(g.to)}</strong>
            {g.partial ? <span className="text-warn">Partly covered</span> :
              <button disabled={busy} onClick={() => { setTab("All"); p.create(g.from, g.to); }}>+ Add draft</button>}
          </div>
          <details><summary>{g.evidence[0] || "Activity"}</summary>{g.evidence.slice(1).map(t => <p key={t}>{t}</p>)}</details>
          <button onClick={() => { p.onToggleGapRef(g.from,g.to); phone.showTools(); }}>Reference in chat</button>
        </div>)}
        {gaps.length === 0 && !detail.unavailable.length && <p className="phone-hint">No uncovered activity found.</p>}
      </> : <>
        {tab === "Check" && check.length > 0 && <p className="phone-hint">Billable entries and uncertain assignments. Tap a row to check its activity.</p>}
        {visible.map((r) => {
          const e = r.entry;
          const sensitive = !e.approved && (r.billable || r.caution);
          return <article key={e.id} data-entry-id={e.id} className="phone-row" data-approved={!!e.approved && !r.blocked}>
            <button className="phone-row-body" onClick={() => onSelect(e.id)}>
              <span className="phone-time">{e.from}<small>{fmtDuration(minutes(e))}</small></span>
              <span className="phone-copy">
                <span className="phone-project"><i style={{background:color(e.project)}} />{projectName(e.project)}</span>
                <span className="phone-task">{e.subtask || e.task || "Choose task"}</span>
                <span className="phone-note">{e.note || "Add a note"}</span>
                {(r.billable || r.blocked || (r.caution && !e.approved)) && <span className="phone-flags">
                  {r.billable && <b>Billable</b>}
                  {(r.blocked || (r.caution && !e.approved)) && <span>{r.caution}</span>}
                </span>}
              </span>
            </button>
            <button className="phone-mark" disabled={busy} onClick={() => quickReview(r)}
              aria-label={`${e.approved ? "Unapprove" : sensitive ? "Inspect" : "Approve"} ${e.from} ${e.project}`}>
              {e.approved && !r.blocked ? <CheckCircle2 size={25} /> : sensitive || r.blocked ?
                <ChevronRight size={21} /> : <span/>}
            </button>
          </article>;
        })}
        {!visible.length && <p className="phone-hint">{busy ? "Working on this day…" : !rows.length ? "No drafts for this day." : "Nothing left in this view."}</p>}
        {tab === "All" && nonWork.length > 0 && <details className="phone-away">
          <summary>Breaks &amp; away time · {nonWork.length}</summary>
          {nonWork.map((s,i) => <div key={i} className="phone-gap">
            <strong>{s.from} – {fmtTime(s.to)} · {s.kind}</strong>
            <p>{s.note}</p>
            <button disabled={busy} onClick={() => { if (window.confirm("Remove this classification?")) p.onNonWorkChange(nonWork.filter((_,j) => i !== j)); }}>Remove classification</button>
          </div>)}
        </details>}
        {tab === "All" && detail.zepEntries.length > 0 && <>
          <button className="phone-booked" onClick={() => setShowBooked(!showBooked)} aria-expanded={showBooked}>
            <LockKeyhole size={15}/> {detail.zepEntries.length} in ZEP · {fmtDuration(booked)} <ChevronRight size={16}/>
          </button>
          {showBooked && detail.zepEntries.map(z => <div className="phone-gap" key={z.id}>
            <strong>{z.from} – {fmtTime(z.to)} · {z.project}</strong>
            <p>{z.task} · {z.billable ? "Billable" : "Non-billable"}</p>{z.note}
          </div>)}
        </>}
      </>}
      <footer className="phone-bar">
        <button className="phone-add" aria-label="Add entry" data-add-entry disabled={busy} onClick={() => { setTab("All"); p.add(); }}><Plus size={21}/></button>
        <div className="phone-progress"><strong>{approved.length} of {rows.length}</strong><small>Approved</small></div>
        {phone.saveError ? <button className="phone-main" onClick={phone.retry}>Retry save</button> :
          !rows.length && phone.next ? <button className="phone-main" disabled={busy} onClick={phone.next}>Next day <ArrowRight size={18}/></button> :
          <button className="phone-main" disabled={busy} onClick={rows.length ? p.onSubmit : phone.showTools}>
            {busy ? "Working…" : rows.length ? "Review" : "Day tools"} <ArrowRight size={18}/>
          </button>}
      </footer>
      {selected && !phone.viewingShot && <Editor key={selected.entry.id} p={p} row={selected} rows={rows}
        onClose={() => onSelect(null)} approve={() => approve(selected)} />}
    </div>
  );
}

function Editor({ p, row, rows, onClose, approve }: {
  p: Props; row: Row; rows: Row[]; onClose: () => void; approve: () => void;
}) {
  const { entry: e, evidence, blocked, caution } = row;
  const [editing, setEditing] = React.useState(!!blocked || p.phone.editFromReview === e.id);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const index = rows.indexOf(row);
  const shots = shotsInRange(p.screenshots, e.from, e.to);
  const edit = (patch: Partial<SuggestedEntry>) => p.update(e.id, patch);
  const projects = new Map(p.options.map(o => [o.projectName, o]));
  const project = projects.get(e.project);
  const tasks = p.options.filter(o => o.projectName === e.project);
  const next = rows[index + 1]?.entry;
  const canMerge = next && next.from === e.to && e.project === next.project &&
    e.task === next.task && e.subtask === next.subtask && row.billable === rows[index + 1].billable;
  const field = (key: "from" | "to") => (
    <label>{key === "from" ? "Start" : "End"}
      <select value={e[key]} onChange={ev => edit({ [key]: ev.target.value })}>
        {quarters.slice(key === "from" ? 0 : 1, key === "from" ? -1 : undefined).map(t =>
          <option key={t} value={t}>{fmtTime(t)}</option>)}
      </select>
    </label>
  );
  const billable = e.billable ?? project?.billable;
  return <Dialog open onClose={onClose} className="phone-editor" title={`Entry ${index + 1} of ${rows.length}`}>
    <div className="phone-editor-scroll">
      <div className="phone-step">
        <button disabled={!index} onClick={() => p.onSelect(rows[index-1].entry.id)} aria-label="Previous entry"><ChevronLeft/></button>
        <strong>{e.from} – {fmtTime(e.to)} · {fmtDuration(minutes(e))}</strong>
        <button disabled={!next} onClick={() => p.onSelect(next.id)} aria-label="Next entry"><ChevronRight/></button>
      </div>
      {caution && <div className="phone-warning"><CircleAlert size={16}/>{caution}</div>}
      {!editing ? <div className="phone-inspect">
        <div className="flex items-center justify-between gap-2">
          <strong>{e.project}</strong>
          <button onClick={() => setEditing(true)}><Pencil size={15}/> Edit</button>
        </div>
        <p>{project?.projectDescription}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className={billable ? "text-warn" : "text-primary"}>{billable == null ? "Billing unknown" : billable ? "Billable" : "Non-billable"}</span>
          <span>·</span>{e.task}{e.subtask && " / " + e.subtask}
        </div>
        <div className="mt-3 whitespace-pre-wrap text-base">{e.note || "No note"}</div>
      </div> : <fieldset disabled={p.phone.busy}>
        <div className="grid grid-cols-2 gap-3">{field("from")}{field("to")}</div>
        <div>Project
          <Combobox placeholder="Choose project" value={e.project} invalid={!project}
            options={Array.from(projects, ([value,o]) => ({value, label:value, hint:o.projectDescription}))}
            onChange={value => { if (value !== e.project) edit({ project:value, task:"", subtask:undefined, billable:undefined }); }}/>
          {project?.projectDescription && <p>{project.projectDescription}</p>}
        </div>
        <div>Task
          <Combobox placeholder="Choose task" invalid={!row.project}
            value={e.subtask ? e.task+" / "+e.subtask : e.task}
            options={tasks.map((o,i) => ({value:String(i), label:o.parentName ? o.parentName+" / "+o.taskName : o.taskName, hint:o.taskDescription}))}
            onChange={value => {
              const task = tasks[Number(value)];
              edit({task:task.parentName || task.taskName, subtask:task.parentName ? task.taskName : undefined});
            }}/>
        </div>
        <label>Note<textarea rows={3} value={e.note} onChange={ev => edit({note:ev.target.value})} /></label>
        {project && <label className="phone-bill">Billable {project.billableChangeable === false && <LockKeyhole size={14}/>}
          <input type="checkbox" checked={!!billable} disabled={project.billableChangeable === false && billable === project.billable}
            onChange={ev => edit({ billable:ev.target.checked })} />
        </label>}
        <button type="button" onClick={() => setEditing(false)}>Done editing</button>
      </fieldset>}
      <section className="phone-evidence">
        <strong><Photo size={16}/> Activity {shots.length > 0 && `· ${shots.length} screenshots`}</strong>
        {shots.length > 0 && <EntryThumbs shots={shots} thumbs={p.thumbs} onOpen={s=>p.onOpenShot(s,{from:e.from,to:e.to})}/>}
        {evidence.slice(0,2).map(t=><p key={t}>{t}</p>)}
        {evidence.length > 2 && <details><summary>Show {evidence.length-2} more</summary>{evidence.slice(2).map(t=><p key={t}>{t}</p>)}</details>}
        {e.reasoning && <p>AI · {e.reasoning}</p>}
      </section>
      {editing && <div className="phone-actions">
        <button disabled={p.phone.busy} onClick={() => { if (!p.refedEntryIds.has(e.id)) p.onToggleEntryRef(e); onClose(); p.phone.showTools(); }}><MessageSquarePlus/>Chat</button>
        <button disabled={p.phone.busy || minutes(e)<30} onClick={() => p.split(e.id)}><Scissors/>Split</button>
        {canMerge && <button disabled={p.phone.busy} onClick={() => p.merge(e.id)}><Merge/>Merge next</button>}
        <button disabled={p.phone.busy} onClick={() => setConfirmDelete(true)}><Trash2/>Delete</button>
      </div>}
    </div>
    <div className="phone-editor-footer">
      {confirmDelete ? <>
        <button onClick={() => setConfirmDelete(false)}>Cancel</button>
        <button className="phone-main danger" disabled={p.phone.busy} onClick={() => {p.remove(e.id); onClose();}}>Delete {e.from} entry</button>
      </> : <>
        <button onClick={onClose}>Back to day</button>
        {p.phone.saveError ? <button className="phone-main" onClick={p.phone.retry}>Retry save</button> :
          <button className="phone-main" disabled={p.phone.busy || (!!blocked && !e.approved)} onClick={approve}>
            <Check size={18}/>{e.approved ? "Unapprove" : "Approve"}
          </button>}
      </>}
    </div>
  </Dialog>;
}
