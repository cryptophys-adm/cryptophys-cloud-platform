// #328 (2026-12-01; the owner: "jalankan sesuai rekomendasimu"): a read-only investigation, or an intent whose mode
// nobody stated, never reaches the evolver's code.read / code.propose path. Migration 0095 adds task_mode; the hand-off
// and the intake state it; pickIntent takes only code_change (the cycle tests are in evolver-v5-2026-11-17.test.ts,
// TM-C1..TM-C3); nextActor names the orchestrator for the rest; planTask and writeTask say which rule failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { lastReviewedRecord, migratedDb } from "./harness.ts";
import { TP_SCHEMA, newProposalId, validateTypedProposal, type TypedProposal } from "../src/typed-proposal.ts";
import { destructiveMigration } from "../src/migration-rules.ts";
import { criticalPathReason } from "../src/guard-paths.ts";
import { decideProposal, insertDraft } from "../../ai-kernel/src/proposals.ts";
import { nextActor } from "../../ai-kernel/src/evolution-progress.ts";
import { checkDraft, checkPlan, planTask, writeTask } from "../../ai-kernel/src/evolver.ts";
import { CHATGPT_TOOLS } from "../../ai-kernel/src/chatgpt-mcp.ts";

const read = (rel: string) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-01T18:00:00.000Z");
const OWNER = "owner@example.com";

function task(params: Record<string, unknown> = {}): TypedProposal {
  return {
    schema: TP_SCHEMA as typeof TP_SCHEMA, proposal_id: newProposalId(), kind: "repository_task", title: "Investigate a read spike", rationale: "The Observer saw 6x reads.",
    target: "platform", params: { spec: "Trace the callers; change nothing.", ...params }, measurement: null, origin: { source: "chat", ref: "chatgpt:owner" }, evidence_refs: [], requires: ["owner_confirm"],
  } as TypedProposal;
}
async function confirmed(t: TypedProposal, via?: "chatgpt") {
  const db = migratedDb();
  const r = await insertDraft(db as never, t, OWNER, NOW, via ? { via } : {});
  assert.ok(r.ok, JSON.stringify(r));
  const p = await decideProposal(db as never, OWNER, t.proposal_id, "confirm", null, NOW + 1000) as any;
  const intentId = p.handoff_ref as string;
  const row = (db.raw.prepare("SELECT task_mode, state, target_repo FROM evolution_intents_v2 WHERE intent_id = ?").get(intentId) as any);
  return { p, row: { ...row } };
}

test("TM-1. migration 0095 follows 0094, adds task_mode only (no UPDATE, not destructive), and its CHECK refuses other modes", () => {
  const files = readdirSync(new URL("../../control-plane-migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
  assert.equal(files[files.indexOf("0094_typed_proposals_via.sql") + 1], "0095_evolution_task_mode.sql");
  const sql = read("workers/control-plane-migrations/0095_evolution_task_mode.sql");
  assert.equal(destructiveMigration(sql), false);
  const db = migratedDb();
  const cols = (db.raw.prepare("PRAGMA table_info(evolution_intents_v2)").all() as any[]).map((c) => c.name);
  assert.ok(cols.includes("task_mode"));
  const insert = (mode: string | null) => db.raw.prepare(`INSERT INTO evolution_intents_v2 (intent_id, source, source_ref, target_repo, title, state, created_at, updated_at, task_mode)
    VALUES (?, 'owner', ?, 'platform', 't', 'queued', 'x', 'x', ?)`).run(`int_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, crypto.randomUUID(), mode);
  for (const ok of ["code_change", "read_only", null]) insert(ok);
  assert.throws(() => insert("investigate"), /CHECK constraint/);
});

test("TM-2. the hand-off states the mode: a Console task is a code change; a ChatGPT task keeps its stated mode, or none (the evolver never takes it)", async () => {
  const consoleTask = await confirmed(task());
  assert.deepEqual(consoleTask.row, { task_mode: "code_change", state: "queued", target_repo: "platform" });
  assert.match(consoleTask.p.reason, /queued for the evolver/);
  const chatNoMode = await confirmed(task(), "chatgpt");
  assert.equal(chatNoMode.row.task_mode, null, "the original incident's path: a ChatGPT repository task with no mode");
  assert.match(chatNoMode.p.reason, /with no stated mode: the evolver does not take it/);
  const chatRead = await confirmed(task({ task_mode: "read_only" }), "chatgpt");
  assert.equal(chatRead.row.task_mode, "read_only");
  assert.match(chatRead.p.reason, /queued read-only: the evolver does not take it/);
  assert.equal((await confirmed(task({ task_mode: "code_change" }), "chatgpt")).row.task_mode, "code_change");
  assert.equal((await confirmed(task({ task_mode: "read_only" }))).row.task_mode, "read_only", "the Console may state read_only too");
});

test("TM-3. a repository task's task_mode is code_change or read_only; ChatGPT's task_create offers exactly those", () => {
  assert.deepEqual(validateTypedProposal(task({ task_mode: "investigate" })), ["params.task_mode: code_change or read_only"]);
  assert.deepEqual(validateTypedProposal(task({ task_mode: "read_only" })), []);
  assert.deepEqual(validateTypedProposal(task()), []);
  const t = CHATGPT_TOOLS.find((x) => x.name === "task_create")!;
  assert.ok(t.args.includes("task_mode"));
  assert.deepEqual((t.inputSchema as any).properties.task_mode, { type: "string", enum: ["code_change", "read_only"] });
  assert.match(t.description, /without task_mode the evolver never takes it/);
});

test("TM-4. nextActor: a queued platform intent is the evolver's only as a stated code change; read-only and unstated are the orchestrator's", () => {
  const q = (task_mode?: string | null) => nextActor({ state: "queued", target_repo: "platform", ...(task_mode !== undefined ? { task_mode } : {}) }).next_actor;
  assert.equal(q("code_change"), "evolver");
  assert.equal(q("read_only"), "orchestrator");
  assert.equal(q(null), "orchestrator");
  assert.equal(q(), "evolver", "a caller that does not read task_mode keeps the old answer");
});

test("TM-5. the intake states code_change for platform intents (council and inventory); an external council task has none", () => {
  const src = read("workers/ai-kernel/src/evolution-intake.ts");
  assert.match(src, /t\.target_repo === PLATFORM_REPO \? "code_change" : null/);
  assert.match(src, /VALUES \(\?, 'inventory', \?, \?, \?, \?, \?, \?, 'queued', NULL, NULL, \?, \?, 'code_change'\)/);
  // The evolver's query: only a stated code change, unassigned or the evolver's own.
  const evo = read("workers/ai-kernel/src/evolver.ts");
  assert.match(evo, /WHERE i\.state = 'queued' AND i\.target_repo = 'platform' AND i\.task_mode = 'code_change'\s+AND \(i\.assignee IS NULL OR i\.assignee = \?\)/);
});

test("TM-6. plan and draft diagnostics: the first rule broken, as a short slug, never the output; a valid answer is ok", () => {
  const known = new Set(["workers/a.ts", "workers/a.test.ts"]);
  const cases: Array<[unknown, string]> = [
    [{}, "files_missing"], [{ files: [], approach: "x" }, "files_missing"],
    [{ files: Array.from({ length: 50 }, (_, i) => `workers/f${i}.ts`), approach: "x" }, "files_count"],
    [{ files: ["../etc/passwd"], approach: "x" }, "files_invalid_path"],
    [{ files: ["workers/a.ts"] }, "approach_missing"], [{ files: ["workers/a.ts"], approach: "   " }, "approach_missing"],
    [{ files: ["workers/new.ts"], approach: "add" }, "no_known_path"],
  ];
  for (const [o, slug] of cases) {
    assert.equal(checkPlan(known, o), slug, JSON.stringify(o));
    assert.equal(planTask(known).diagnose!(o), slug);
    assert.equal(planTask(known).validate(o), null);
  }
  const ok = { files: ["workers/a.ts", "workers/a.test.ts"], approach: "Raise a." };
  assert.deepEqual(checkPlan(known, ok), { files: ok.files, approach: "Raise a." });
  assert.equal(planTask(known).diagnose!(ok), "ok");
  const drafts: Array<[unknown, string]> = [
    [{ edits: [{ path: "workers/a.ts", create: "x" }] }, "title_missing"], [{ title: "t" }, "edits_missing"],
    [{ title: "t", edits: Array.from({ length: 100 }, () => ({ path: "workers/a.ts", create: "x" })) }, "edits_count"],
    [{ title: "t", edits: [{ create: "x" }] }, "edit_path_missing"], [{ title: "t", edits: [{ path: "workers/a.ts", find: "a" }] }, "edit_shape"],
  ];
  for (const [o, slug] of drafts) { assert.equal(checkDraft(o), slug, JSON.stringify(o)); assert.equal(writeTask().diagnose!(o), slug); }
  assert.equal(writeTask().diagnose!({ title: "t", edits: [{ path: "workers/a.ts", find: "a", replace: "b" }] }), "ok");
  // Every slug fits AiEngine's diagnose bound (48 characters of [a-z0-9_]).
  for (const s of [...cases, ...drafts].map(([, s]) => s)) assert.match(s, /^[a-z0-9_]{1,48}$/);
});

test("TM-7. the record: evolver.ts and ADR-0014 are guard paths (the owner's click); the ADR-0014 amendment and the SSOT entry", () => {
  assert.equal(criticalPathReason("workers/ai-kernel/src/evolver.ts"), "evolution_guard");
  const adr = readdirSync(new URL("../../../architecture/adr/", import.meta.url)).find((f) => f.startsWith("0014-"))!;
  assert.equal(criticalPathReason(`architecture/adr/${adr}`), "evolution_guard");
  const text = read(`architecture/adr/${adr}`);
  assert.match(text, /### 14\. Amendment 2026-12-01: what an intent asks for \(#328, task_mode\)\n\nOwner, 2026-12-01, on the #328 design: "jalankan sesuai rekomendasimu"/);
  assert.match(lastReviewedRecord(), /evolver task mode, 2026-12-01 \(owner: "jalankan sesuai rekomendasimu"/);
});
