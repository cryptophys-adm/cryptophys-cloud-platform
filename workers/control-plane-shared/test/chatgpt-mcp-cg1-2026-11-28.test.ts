// CG1 (owner 2026-11-28: "Terbatas (Recommended)"; in the platform session "approved" to a 7-day grant session,
// Telegram on every approval request and a read token for the orchestrator; the coordinator: /mcp/chatgpt on the
// kernel's hostname behind its own Access application, told apart by the JWT audience, and an additive via column):
// the ChatGPT connector. Deny by default, the owner included; no tool approves, merges, deploys or touches funds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { APPROVER_EMAIL, APPROVER_JWT, CI_CLIENT_ID, CI_JWT, OPERATOR_EMAIL, OPERATOR_JWT, baseEnv, call, migratedDb, req, signAccessJwt } from "./harness.ts";
import kernel from "../../ai-kernel/src/index.ts";
import { verifyAccessJwt, verifyChatgptJwt, chatgptConfigured } from "../src/access.ts";
import { CHATGPT_ALLOWED_TOOLS, CHATGPT_LIMITS, CHATGPT_POLICY_ACTION, chatgptDecision } from "../src/chatgpt-policy.ts";
import { CONSENSUS_ACTIONS } from "../src/consensus-rules.ts";
import { ACTIONS, evaluatePolicy } from "../../policy-engine/src/index.ts";
import { CALL_EVENT, CHATGPT_TOOLS } from "../../ai-kernel/src/chatgpt-mcp.ts";
import { destructiveMigration } from "../src/migration-rules.ts";

type Db = ReturnType<typeof migratedDb>;
const CHATGPT_AUD = "chatgpt-connector-aud";
const OWNER_CG = await signAccessJwt({ aud: [CHATGPT_AUD], email: APPROVER_EMAIL });
const OTHER_CG = await signAccessJwt({ aud: [CHATGPT_AUD], email: "someone@example.com" });
const BOTH_CG = await signAccessJwt({ aud: [CHATGPT_AUD, "test-audience-tag"], email: APPROVER_EMAIL });
const ORCH = "cryptophys-agent-orchestrator-read.access";
const ORCH_JWT = await signAccessJwt({ common_name: ORCH });
const read = (rel: string) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const rows = (db: Db, sql: string, ...a: unknown[]) => (db.raw.prepare(sql).all(...(a as never[])) as any[]).map((r) => ({ ...r }));

function setup(extra: Record<string, unknown> = {}) {
  const db = migratedDb();
  const telegram: any[] = [];
  const policy = {
    evaluate: async (r: { subject: string; action: string; resource: string; context: Record<string, unknown> }) => {
      const d = await evaluatePolicy(db as never, r.action, r.resource, r.context as never);
      return { ...d, decision_id: `dec_${crypto.randomUUID()}` };
    },
  };
  const env = baseEnv("cryptophys-ai-kernel", db, {
    OPERATOR_IDENTITIES: `${CI_CLIENT_ID},${OPERATOR_EMAIL}`, APPROVER_IDENTITIES: APPROVER_EMAIL, CHATGPT_ACCESS_AUD: CHATGPT_AUD, POLICY: policy,
    OWNER_TELEGRAM: { notify: async (n: unknown) => { telegram.push(n); return { sent: true }; } }, ...extra,
  });
  return { db, env, telegram };
}
let rpcId = 0;
const rpcReq = (method: string, params: unknown = {}, jwt: string | null = OWNER_CG, path = "/mcp/chatgpt") => req("POST", path, { jsonrpc: "2.0", id: ++rpcId, method, params }, jwt);
async function tool(env: unknown, name: string, args: Record<string, unknown> = {}, jwt = OWNER_CG) {
  const r = await call(kernel, env, rpcReq("tools/call", { name, arguments: args }, jwt));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const res = r.body.result;
  if (!res) return { error: r.body.error, isError: true };
  return { ...JSON.parse(res.content[0].text), isError: res.isError };
}
const calls = (db: Db) => rows(db, "SELECT actor, outcome, payload_json FROM audit_events WHERE event_type = ? ORDER BY rowid", CALL_EVENT).map((e) => ({ ...e, payload: JSON.parse(e.payload_json) }));

test("CG1-1. the audience separates the clients: a ChatGPT JWT works on /mcp/chatgpt only, a Console JWT never there; off without its own AUD", async () => {
  const { env } = setup();
  const init = await call(kernel, env, rpcReq("initialize"));
  assert.equal(init.status, 200);
  assert.equal(init.body.result.serverInfo.name, "cryptophys-ai-kernel-chatgpt");
  for (const jwt of [APPROVER_JWT, OPERATOR_JWT, CI_JWT, BOTH_CG, null]) assert.equal((await call(kernel, env, rpcReq("initialize", {}, jwt))).status, 403);
  assert.deepEqual([(await call(kernel, env, rpcReq("initialize", {}, OTHER_CG))).status], [403], "the connector signs in as the owner only");
  // A ChatGPT JWT on every other path: refused by the Worker's own gate (its audience is not the Worker's).
  for (const [m, p] of [["POST", "/mcp"], ["GET", "/v1/proposals"], ["POST", "/v1/consensus/cns_00000000-0000-4000-8000-000000000000/approve"], ["POST", "/v1/autonomy/merges"],
    ["POST", "/v1/model-router/state"], ["POST", "/v1/evolution/mode"], ["POST", "/v1/kernel/agents-enabled"], ["POST", "/v1/proposals/tp_0000000000000000/confirm"], ["GET", "/v1/owner/inbox"]] as const) {
    assert.equal((await call(kernel, env, req(m, p, m === "POST" ? {} : undefined, OWNER_CG))).status, 403, `${m} ${p}`);
  }
  // Not configured, or configured as the Worker's own AUD: the path does not exist.
  for (const aud of [undefined, "test-audience-tag"]) {
    const { env: off } = setup({ CHATGPT_ACCESS_AUD: aud });
    assert.equal((await call(kernel, off, rpcReq("initialize"))).status, 404);
  }
  // The library: the default path never yields via chatgpt, and the ChatGPT path always does.
  const a = await verifyAccessJwt(OWNER_CG, env as never);
  assert.deepEqual(a, { ok: false, reason: "wrong_audience" });
  const both = await verifyAccessJwt(BOTH_CG, env as never);
  assert.deepEqual(both, { ok: false, reason: "chatgpt_audience" });
  const ok = await verifyAccessJwt(APPROVER_JWT, env as never);
  assert.ok(ok.ok && ok.identity.via === undefined);
  const cg = await verifyChatgptJwt(OWNER_CG, env as never);
  assert.ok(cg.ok && cg.identity.via === "chatgpt");
  assert.deepEqual(await verifyChatgptJwt(APPROVER_JWT, env as never), { ok: false, reason: "wrong_audience" });
  assert.equal(chatgptConfigured({ ...(env as any), CHATGPT_ACCESS_AUD: (env as any).ACCESS_AUD }), false);
});

test("CG1-2. the Policy Engine: via chatgpt is denied every action but an allowed tool, for the owner too; other callers are unaffected", async () => {
  const db = migratedDb();
  for (const t of CHATGPT_ALLOWED_TOOLS) assert.equal((await evaluatePolicy(db as never, CHATGPT_POLICY_ACTION, t, { via: "chatgpt" })).decision, "allow", t);
  for (const t of ["approve", "merge_owner_change", "deploy", "task_approve"]) assert.equal((await evaluatePolicy(db as never, CHATGPT_POLICY_ACTION, t, { via: "chatgpt" })).decision, "deny", t);
  // Every consensus action, critical and routine, and every other Policy Engine action: denied via chatgpt.
  for (const action of Object.keys(CONSENSUS_ACTIONS)) {
    const d = await evaluatePolicy(db as never, "consensus.execute", `${action}:x`, { via: "chatgpt", class: CONSENSUS_ACTIONS[action].class, passed: true, owner_approved: true });
    assert.deepEqual([d.decision, d.checks.map((c) => c.id)], ["deny", ["chatgpt_client"]], action);
  }
  for (const action of ACTIONS) assert.equal((await evaluatePolicy(db as never, action, "anything", { via: "chatgpt", confirm_production: "DEPLOY", ci_green: true, operator_acknowledged: true })).decision, "deny", action);
  // A ChatGPT action without the ChatGPT client is refused; without via the engine's own rules apply as before.
  assert.equal((await evaluatePolicy(db as never, CHATGPT_POLICY_ACTION, "task_list", {})).decision, "deny");
  assert.equal(chatgptDecision("deploy", "x", {}), null);
  assert.ok(!(await evaluatePolicy(db as never, "deploy", "cryptophys-ai-kernel", {})).checks.some((c) => c.id === "chatgpt_client"));
});

test("CG1-3. the tools: exactly the eight (CG1b added report_detail), none approves, confirms, merges, deploys, or touches secrets, Access or trading", async () => {
  const { env } = setup();
  const r = await call(kernel, env, rpcReq("tools/list"));
  const names = r.body.result.tools.map((t: any) => t.name);
  assert.deepEqual(names, [...CHATGPT_ALLOWED_TOOLS]);
  assert.equal(names.length, 8);
  assert.deepEqual(CHATGPT_TOOLS.map((t) => t.name), [...CHATGPT_ALLOWED_TOOLS]);
  for (const n of names) assert.doesNotMatch(n, /approve|confirm|merge|deploy|secret|access|trade|live|mode|enable/);
  const unknown = await call(kernel, env, rpcReq("tools/call", { name: "set_agents_enabled", arguments: { enabled: true } }));
  assert.equal(unknown.body.error.code, -32602);
});

test("CG1-4. task_create: a draft with via chatgpt the owner confirms in the Console; words only; unknown arguments refused", async () => {
  const { db, env } = setup();
  const t = await tool(env, "task_create", { kind: "repository_task", title: "Add a stale-report notice", rationale: "Reports older than a day confuse the reviewer.", spec: "Show a stale badge on reports older than a day." });
  assert.equal(t.isError, false, JSON.stringify(t));
  const [row] = rows(db, "SELECT * FROM typed_proposals WHERE proposal_id = ?", t.proposal_id);
  assert.deepEqual([row.state, row.via, row.origin_source, row.created_by, row.kind], ["draft", "chatgpt", "chat", APPROVER_EMAIL, "repository_task"]);
  assert.match(row.origin_ref, /^chatgpt:/);
  const p = await tool(env, "task_create", { kind: "policy_parameter", title: "Fewer deploys a day", rationale: "Calmer weekends.", target: "daily-deploy-limit", value: 8 });
  assert.equal(p.isError, false, JSON.stringify(p));
  for (const [args, code] of [
    [{ kind: "repository_task", title: "Sell below 4095", rationale: "x", spec: "y" }, "carries_price"],
    [{ kind: "repository_task", title: "t", rationale: "key sk-abcdefghijklmnopqrstuvwxyzABCD", spec: "y" }, "carries_secret"],
    [{ kind: "repository_task", title: "t", rationale: "r" }, "invalid_argument"],
    [{ kind: "vision_kpi", title: "t", rationale: "r" }, "invalid_argument"],
    [{ kind: "policy_parameter", title: "t", rationale: "r", target: "risk_per_trade", value: 1 }, "invalid_argument"],
    [{ kind: "policy_parameter", title: "t", rationale: "r", target: "daily-deploy-limit", value: 400 }, "invalid_task"],
    [{ kind: "repository_task", title: "t", rationale: "r", spec: "s", confirm: true }, "unknown_argument"],
  ] as const) {
    const r = await tool(env, "task_create", args as never);
    assert.deepEqual([r.isError, r.error], [true, code], JSON.stringify(args));
  }
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM typed_proposals")[0].n, 2);
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM consensus_proposals")[0].n, 0, "nothing is proposed or confirmed");
});

test("CG1-5. task_list, task_get, task_status and reports_read read existing primitives", async () => {
  const { db, env } = setup();
  const t = await tool(env, "task_create", { kind: "repository_task", title: "A task", rationale: "A reason.", spec: "A spec." });
  const list = await tool(env, "task_list", { via: "chatgpt" });
  assert.deepEqual(list.proposals.map((x: any) => [x.id, x.via, x.state]), [[t.proposal_id, "chatgpt", "draft"]]);
  assert.ok(Array.isArray(list.councils) && Array.isArray(list.intents));
  const g = await tool(env, "task_get", { id: t.proposal_id });
  assert.equal(g.proposal_id, t.proposal_id);
  assert.deepEqual(await tool(env, "task_status", { id: t.proposal_id }).then((s) => [s.state, s.next_actor]), ["draft", "owner"]);
  assert.equal((await tool(env, "task_get", { id: "x" })).error, "invalid_argument");
  db.raw.prepare("INSERT INTO agent_reports (report_id, agent_id, kind, severity, subject, body_json, ai_status, decision_id, created_at) VALUES ('rpt_1', 'supervisor', 'platform_digest', 'info', 'Digest', '{}', 'deterministic', NULL, ?)").run(new Date().toISOString());
  const reps = await tool(env, "reports_read", { limit: 5 });
  assert.equal(reps.isError, false, JSON.stringify(reps));
});

test("CG1-5b. reports_read: summary fields only, allow-listed kinds only; a price in a payload or subject never reaches ChatGPT (coordinator review)", async () => {
  const { db, env } = setup();
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const ins = db.raw.prepare("INSERT INTO agent_reports (report_id, agent_id, kind, severity, subject, body_json, ai_status, decision_id, created_at) VALUES (?, ?, ?, 'info', ?, ?, 'deterministic', NULL, ?)");
  ins.run("rpt_a", "supervisor", "platform_digest", "Platform digest", JSON.stringify({ price: 4095.5, note: "entry at 4095" }), at(1));
  ins.run("rpt_b", "auditor", "audit_digest", "Sold near 4101", "{}", at(2));
  ins.run("rpt_c", "xauusd-moderator", "xauusd_digest", "Council digest", JSON.stringify({ entry: 4090, lot: 0.1 }), at(3));
  ins.run("rpt_d", "signal-analyst", "signal_digest", "Signals", "{}", at(4));
  const r = await tool(env, "reports_read", { limit: 20 });
  assert.equal(r.isError, false, JSON.stringify(r));
  assert.deepEqual(r.reports.map((x: any) => x.report_id), ["rpt_a", "rpt_b"], "xauusd, signal and HUD digests are not readable");
  assert.deepEqual(Object.keys(r.reports[0]).sort(), ["acknowledged", "agent_id", "created_at", "kind", "report_id", "severity", "subject"]);
  assert.equal(r.reports[1].subject, "(subject withheld: not words only)");
  const text = JSON.stringify(r);
  for (const s of ["4095", "4101", "4090", "body", "payload", "evidence"]) assert.ok(!text.includes(s), s);
  assert.equal((await tool(env, "reports_read", { kind: "xauusd_digest" })).error, "invalid_argument");
});

test("CG1-6. approval_request: every request reaches the owner by Telegram; only a waiting draft; nothing is approved", async () => {
  const { db, env, telegram } = setup();
  const t = await tool(env, "task_create", { kind: "repository_task", title: "A task", rationale: "A reason.", spec: "A spec." });
  const a = await tool(env, "approval_request", { proposal_id: t.proposal_id, note: "Please look at the spec." });
  assert.deepEqual([a.isError, a.requested, a.telegram], [false, true, "sent"]);
  assert.equal(telegram.length, 1);
  assert.match(telegram[0].title, /ChatGPT asks for your decision/);
  assert.ok(telegram[0].lines.join(" ").includes("ChatGPT via the owner's account"));
  assert.equal(rows(db, "SELECT state FROM typed_proposals WHERE proposal_id = ?", t.proposal_id)[0].state, "draft", "still the owner's decision");
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM audit_events WHERE event_type = 'chatgpt.approval_requested'")[0].n, 1);
  assert.equal((await tool(env, "approval_request", { proposal_id: t.proposal_id, note: "entry at 4095" })).error, "carries_price");
  db.raw.prepare("UPDATE typed_proposals SET state = 'rejected' WHERE proposal_id = ?").run(t.proposal_id);
  assert.equal((await tool(env, "approval_request", { proposal_id: t.proposal_id })).error, "not_a_draft");
});

test("CG1-7. task_cancel: only a waiting draft this ChatGPT client made", async () => {
  const { db, env } = setup();
  const t = await tool(env, "task_create", { kind: "repository_task", title: "A task", rationale: "A reason.", spec: "A spec." });
  // A Console draft (no via) and another client's draft: refused.
  db.raw.prepare(`INSERT INTO typed_proposals (proposal_id, kind, state, title, origin_source, origin_ref, body_json, created_by, created_at, updated_at, expires_at)
    VALUES ('tp_00000000000000aa', 'repository_task', 'draft', 'Console task', 'chat', 'cnv_1', '{}', ?, ?, ?, ?)`).run(APPROVER_EMAIL, new Date().toISOString(), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString());
  assert.equal((await tool(env, "task_cancel", { proposal_id: "tp_00000000000000aa" })).error, "not_yours");
  const c = await tool(env, "task_cancel", { proposal_id: t.proposal_id });
  assert.deepEqual([c.isError, c.state, c.cancelled], [false, "rejected", true]);
  assert.equal(rows(db, "SELECT reason FROM typed_proposals WHERE proposal_id = ?", t.proposal_id)[0].reason, "cancelled via ChatGPT");
  assert.equal((await tool(env, "task_cancel", { proposal_id: t.proposal_id })).error, "not_a_draft");
});

test("CG1-8. every call is audited with its source, tool, outcome and argument keys only, never their values", async () => {
  const { db, env } = setup();
  await tool(env, "task_create", { kind: "repository_task", title: "Secret-free title", rationale: "Distinctive rationale words.", spec: "A spec." });
  await tool(env, "task_create", { kind: "repository_task", title: "below 4095", rationale: "r", spec: "s" });
  const ev = calls(db);
  assert.deepEqual(ev.map((e) => [e.actor, e.outcome, e.payload.tool]), [[APPROVER_EMAIL, "succeeded", "task_create"], [APPROVER_EMAIL, "refused", "task_create"]]);
  assert.deepEqual(ev[0].payload.arg_keys, ["kind", "title", "rationale", "spec"]);
  assert.equal(ev[0].payload.source, "ChatGPT via the owner's account");
  const all = JSON.stringify(ev);
  assert.ok(!all.includes("Distinctive rationale") && !all.includes("4095"), "argument values never reach the audit");
});

test("CG1-9. rate limits: calls a minute and a day, tasks a day; the Policy Engine unreachable is a denial", async () => {
  const { db, env } = setup();
  const at = new Date().toISOString();
  const seed = (n: number, toolName: string, createdAt = at) => {
    for (let i = 0; i < n; i++) db.raw.prepare(`INSERT INTO audit_events (event_id, event_type, actor, subject, outcome, payload_json, previous_hash, event_hash, created_at) VALUES (?, ?, ?, 'chatgpt:x', 'succeeded', ?, NULL, ?, ?)`)
      .run(`evt_${crypto.randomUUID()}`, CALL_EVENT, APPROVER_EMAIL, JSON.stringify({ tool: toolName }), crypto.randomUUID(), createdAt);
  };
  seed(CHATGPT_LIMITS.task_create_per_day, "task_create", new Date(Date.now() - 3_600_000).toISOString());
  const t = await tool(env, "task_create", { kind: "repository_task", title: "One more", rationale: "r", spec: "s" });
  assert.deepEqual([t.error, t.message], ["rate_limited", `at most ${CHATGPT_LIMITS.task_create_per_day} tasks a day`]);
  seed(CHATGPT_LIMITS.per_minute, "task_list");
  assert.deepEqual((await tool(env, "task_list", {})).message, `at most ${CHATGPT_LIMITS.per_minute} calls a minute`);
  const { env: noPolicy } = setup({ POLICY: { evaluate: async () => { throw new Error("down"); } } });
  assert.deepEqual((await tool(noPolicy, "task_list", {})).error, "denied");
});

test("CG1-10. the orchestrator's read identity: GET /v1/proposals (via, state) and nothing else", async () => {
  const { db, env } = setup({ ORCHESTRATOR_READ_IDENTITIES: ORCH });
  const t = await tool(env, "task_create", { kind: "repository_task", title: "A task", rationale: "A reason.", spec: "A spec." });
  db.raw.prepare(`INSERT INTO typed_proposals (proposal_id, kind, state, title, origin_source, origin_ref, body_json, created_by, created_at, updated_at, expires_at)
    VALUES ('tp_00000000000000bb', 'repository_task', 'draft', 'Console task', 'chat', 'cnv_1', '{}', ?, ?, ?, ?)`).run(APPROVER_EMAIL, new Date().toISOString(), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString());
  const r = await call(kernel, env, req("GET", "/v1/proposals?via=chatgpt&state=draft", undefined, ORCH_JWT));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.proposals.map((p: any) => p.proposal_id), [t.proposal_id]);
  for (const [m, p] of [["GET", "/v1/evolution"], ["GET", "/v1/proposals/tp_00000000000000bb"], ["POST", "/v1/proposals"], ["GET", "/v1/owner/inbox"], ["POST", "/mcp"]] as const) {
    assert.equal((await call(kernel, env, req(m, p, m === "POST" ? {} : undefined, ORCH_JWT))).status, 403, `${m} ${p}`);
  }
  assert.equal((await call(kernel, env, req("GET", "/v1/proposals?via=other", undefined, ORCH_JWT))).status, 400);
  // Not listed (the default, empty): the token is nobody's operator.
  const { env: none } = setup();
  assert.equal((await call(kernel, none, req("GET", "/v1/proposals", undefined, ORCH_JWT))).status, 403);
  // Operators may narrow the list too.
  assert.deepEqual((await call(kernel, env, req("GET", "/v1/proposals?via=chatgpt", undefined, OPERATOR_JWT))).body.proposals.map((p: any) => p.proposal_id), [t.proposal_id]);
});

test("CG1-11. the record: migration 0094 additive; the ADR-0017 amendment, the SSOT and the owner's checklist", () => {
  const files = readdirSync(new URL("../../control-plane-migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
  assert.equal(files[files.indexOf("0093_council_allowlist_changes.sql") + 1], "0094_typed_proposals_via.sql");
  const sql = read("workers/control-plane-migrations/0094_typed_proposals_via.sql");
  assert.equal(destructiveMigration(sql), false);
  const db = migratedDb();
  assert.throws(() => db.raw.prepare(`INSERT INTO typed_proposals (proposal_id, kind, state, title, origin_source, origin_ref, body_json, created_by, created_at, updated_at, expires_at, via)
    VALUES ('tp_00000000000000cc', 'repository_task', 'draft', 't', 'chat', 'r', '{}', 'x', 'a', 'a', 'a', 'console')`).run(), /CHECK/);
  const adr = read("architecture/adr/0017-human-ai-collaboration.md");
  const sec = adr.slice(adr.indexOf("Amendment 2026-11-28: the ChatGPT connector"));
  for (const s of ['"Terbatas (Recommended)"', '"7 hari"', '"Setiap permintaan (Recommended)"', '"Token baca untuk Claude (Recommended)"', "`/mcp/chatgpt`", "deny by default", "CHATGPT_ACCESS_AUD"]) assert.ok(sec.toLowerCase().includes(s.toLowerCase()), s);
  const ssot = read("docs/SSOT.md");
  assert.ok(ssot.includes("- **ChatGPT connector** (CG1, 2026-11-28"));
  assert.ok(Buffer.byteLength(ssot) < 100_000);
  const rb = read("docs/runbooks/chatgpt-connector.md");
  for (const s of ["/mcp/chatgpt", "Managed OAuth", "7 days", "15 minutes", "CHATGPT_ACCESS_AUD", "ORCHESTRATOR_READ_IDENTITIES", "ChatGPT web", "localhost"]) assert.ok(rb.includes(s), s);
  assert.ok(!/workers\.dev|[a-z0-9-]+\.cloudflareaccess\.com/.test(rb + sec), "no account hostname");
});

test("CG1-12. a refusal on /mcp/chatgpt is logged with its reason and path only, never the email, subject or claims (2026-11-28)", async () => {
  const { env } = setup();
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    const stranger = "someone.else@example.com";
    const notOwner = await signAccessJwt({ aud: [CHATGPT_AUD], email: stranger });
    const r = await call(kernel, env, rpcReq("tools/list", {}, notOwner));
    assert.equal(r.status, 403);
    const noToken = await call(kernel, env, rpcReq("tools/list", {}, null));
    assert.equal(noToken.status, 403);
  } finally {
    console.warn = warn;
  }
  const refused = lines.map((l) => JSON.parse(l)).filter((l) => l.event === "chatgpt_refused" || (l.event === "access_denied" && l.client === "chatgpt"));
  assert.deepEqual(refused.map((l) => [l.event, l.reason, l.path]), [["chatgpt_refused", "owner_required", "/mcp/chatgpt"], ["access_denied", "no_token", "/mcp/chatgpt"]]);
  for (const l of lines) {
    assert.ok(!/@|example\.com|sub|email|aud|iss|eyJ/.test(l.replace(/"(event|reason|path|client)":"[^"]*"/g, "")), `no identity in: ${l}`);
  }
});
