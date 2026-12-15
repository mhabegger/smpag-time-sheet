import { test } from "node:test";
import assert from "node:assert/strict";
import { approveAndAdvance, canGroup, enqueueDraftSave, firstOpenDraft, flushDraftSaves, reviewRows, uncovered } from "../src/lib/review";
import type { SuggestedEntry, ProjectTaskOption, DayDetail } from "../src/lib/types";

test("N approves only the highlighted draft and advances in visible order", () => {
  const entries = ["a", "b", "c"].map(id => ({ id, approved: false }));
  const visible = ["a", "c"];
  for (const selected of [null, "b"]) {
    assert.deepEqual(approveAndAdvance(entries, visible, selected), { entries, nextId: "a" });
  }
  const first = approveAndAdvance(entries, visible, "a");
  assert.deepEqual(approveAndAdvance(entries, visible, "a", true), { entries, nextId: "c" });
  assert.equal(first.nextId, "c");
  assert.deepEqual(first.entries.map(e => e.approved), [true, false, false]);
  assert.deepEqual(approveAndAdvance(first.entries, visible, "a"), first);
  const last = approveAndAdvance(first.entries, visible, "c");
  assert.equal(last.nextId, "c");
  assert.deepEqual(last.entries.map(e => e.approved), [true, false, true]);
});

test("only a failure of the latest queued draft blocks submission", async () => {
  for (const failLast of [false, true]) {
    const queue = { current: Promise.resolve() };
    const dirty = { current: false };
    const failures: unknown[] = [];
    const fail = (err: unknown) => {
      dirty.current = true;
      failures.push(err);
    };
    enqueueDraftSave(queue, async () => { if (!failLast) throw new Error("old"); }, fail);
    enqueueDraftSave(queue, async () => { if (failLast) throw new Error("latest"); }, fail);
    const flush = flushDraftSaves(queue, dirty, () => assert.fail("unexpected retry"));
    if (failLast) await assert.rejects(flush, /Save failed/);
    else await flush;
    assert.deepEqual(failures.map(String), failLast ? ["Error: latest"] : []);
  }
});

test("submission waits for a save appended during the flush", async () => {
  const order: string[] = [];
  const queue = { current: Promise.resolve() };
  const dirty = { current: true };
  const flush = flushDraftSaves(queue, dirty, () => {
    dirty.current = false;
    queue.current = queue.current.then(() => { order.push("first"); });
  }).then(() => { order.push("submit"); });
  queue.current = queue.current.then(async () => {
    await Promise.resolve();
    order.push("second");
  });
  await flush;
  assert.deepEqual(order, ["first", "second", "submit"]);
  queue.current = Promise.resolve().then(() => { dirty.current = true; });
  await assert.rejects(flushDraftSaves(queue, dirty, () => {}), /Save failed/);
});

const entry: SuggestedEntry = {
  id: "a", from: "08:00", to: "08:15", project: "A", task: "T", note: "Work", confidence: 95,
};
const option: ProjectTaskOption = { projectName: "A", taskName: "T", taskPath: "A / T", billable: false };
test("only unchanged time ranges keep approval after ZEP reconciliation", async () => {
  const { uncoveredParts } = await import("../src/server/service");
  const draft = { ...entry, approved: true, to: "09:00" };
  const booking = { id: 1, from: "08:15", to: "08:30", project: "B", task: "U", billable: false, note: null };
  assert.deepEqual(uncoveredParts(draft, []), [draft]);
  assert.deepEqual(uncoveredParts(draft, [booking]).map(e => [e.from, e.to, e.approved]),
    [["08:00", "08:15", false], ["08:30", "09:00", false]]);
});
const detail: Pick<DayDetail, "timeline" | "unattended" | "zepEntries" | "unavailable"> = {
  unattended: [], zepEntries: [], unavailable: [],
  timeline: ["07:30", "07:45", "08:00", "08:15", "08:30", "23:45"].map(start =>
    ({ start, minutes: 15, activeMin: 8, titles: ["Ticket"], topApps: [], context: [] })),
};
test("queued review highlights the earliest unapproved draft without approving it", () => {
  const drafts = [
    { ...entry, id: "later", from: "08:30", to: "08:45" },
    { ...entry, approved: true },
    { ...entry, id: "check", from: "08:15", to: "08:30", task: "" },
  ];
  const rows = reviewRows(detail, drafts, [], [option]);
  assert.equal(firstOpenDraft(rows), "check");
  assert.deepEqual(drafts.map(d => !!d.approved), [false, true, false]);
  assert.equal(firstOpenDraft(rows.filter(r => r.entry.approved)), null);
  assert.equal(firstOpenDraft([]), null);
});

test("grouping requires routine non-billable work with activity", () => {
  const row = (patch: Partial<SuggestedEntry>, options = [option]) =>
    reviewRows(detail, [{ ...entry, ...patch }], [], options)[0];
  assert.ok(canGroup(row({})));
  assert.ok(!canGroup(row({ confidence: 79 })));
  assert.ok(!canGroup(row({ subtask: "T", task: "missing" })));
  assert.ok(row({ billable: true }, [{ ...option, billableChangeable: false }]).blocked);
  assert.ok(row({ to: "24:00" }).blocked);
  assert.ok(row({ from: "oops" }).blocked);
  assert.notEqual(row({}).key, row({ approved: true }).key);
  assert.ok(!canGroup(reviewRows(detail, [entry, { ...entry, id: "b" }], [], [option])[0]));
  for (const patch of [{ billable: true }, { locked: true }, { confidence: 69 }, { task: "unknown" },
    { from: "09:00", to: "09:15" }, { to: "08:00" }]) assert.ok(!canGroup(row(patch)));
  assert.ok(!canGroup(row({}, [option, option])));
  assert.ok(!canGroup(row({}, [{ ...option, billable: true }])));
  assert.ok(!canGroup(row({ billable: false }, [{ ...option, billable: true }])));
  assert.ok(!canGroup(reviewRows(detail, [entry], [entry], [option])[0]));
  assert.ok(!canGroup(reviewRows({ ...detail, unavailable: ["ZEP"] }, [entry], [], [option])[0]));
  assert.notEqual(row({}).key, row({ note: "Changed" }).key);
  assert.notEqual(row({}).key, row({}, [{ ...option, billable: true }]).key);
});
test("gaps include day edges and exclude ZEP, private, unattended and draft windows", () => {
  const sources = { ...detail, zepEntries: [{ ...entry, id: 1, billable: true }],
    unattended: [{ from: "08:15", to: "08:25", minutes: 10 }] };
  assert.ok(reviewRows(sources, [entry], [], [option])[0].blocked);
  assert.deepEqual(uncovered(sources, [], [{ from: "08:30", to: "08:45" }]), [
    { from: "07:30", to: "08:00", evidence: ["Ticket"] },
    { from: "08:15", to: "08:30", evidence: ["Ticket"], partial: true },
    { from: "23:45", to: "23:59", evidence: ["Ticket"] },
  ]);
  assert.deepEqual(uncovered(detail, [{ from: "07:30", to: "23:59" }], []), []);
  assert.deepEqual(uncovered({ ...detail, unavailable: ["ZEP"] }, [], []), []);
  const partial = { ...sources, zepEntries: [{ ...sources.zepEntries[0], to: "08:05" }] };
  assert.ok(uncovered(partial, [], []).some(g => g.from === "08:00" && g.partial));
  assert.ok(!uncovered(partial, [{ from: "08:05", to: "08:15" }], []).some(g => g.from === "08:00"));
});

test("ZEP billing permissions and task parents are exact", async () => {
  process.env.ZEP_TOKEN = "test";
  process.env.ZEP_INSTANCE = "test";
  process.env.ZEP_EMPLOYEE_ID = "test";
  const { resolveEntry } = await import("../src/zep/submit-lib");
  const store = (name: string) => ({
    getProjects: () => [{ id: 1, name: "A", default_billability: { name } }],
    getTasks: () => [{ id: 2, name: "Parent" }, { id: 3, name: "T", parent_id: 2 }],
  }) as unknown as Parameters<typeof resolveEntry>[0];
  const input = { ...entry, task: "Parent", subtask: "T", date: "2026-01-01", billable: true };
  assert.throws(() => resolveEntry(store(""), { ...input, task: "Paren" }), /does not belong/);
  assert.equal(resolveEntry(store("Not billable, user can change the flag"), input).input.billable, true);
  assert.equal(resolveEntry(store("Not billable, user can not change the flag"), input).input.billable, false);
  assert.equal(resolveEntry(store("Fakturierbar, durch den Mitarbeiter nicht änderbar"),
    { ...input, billable: false }).input.billable, true);
});
