// CG1b (owner 2026-11-28: "ya versi penuh"; ADR-0017 amendment 2026-11-28): report_detail, the eighth ChatGPT tool.
// One allowed report in full, every credential redacted (never refused), identities and hostnames kept; any other kind
// and an unknown id answer the same not_found; 32 KB an answer, paged; an audit row with keys and sizes only; no writes.
// The credentials below are assembled at run time so that no file in the repository carries one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { APPROVER_EMAIL, baseEnv, call, migratedDb, req, signAccessJwt } from "./harness.ts";
import kernel from "../../ai-kernel/src/index.ts";
import { evaluatePolicy } from "../../policy-engine/src/index.ts";
import { CALL_EVENT, REPORT_DETAIL_MAX_BYTES } from "../../ai-kernel/src/chatgpt-mcp.ts";
import { REDACTED, redactSecrets, redactText } from "../src/secret-redact.ts";

type Db = ReturnType<typeof migratedDb>;
const CHATGPT_AUD = "chatgpt-connector-aud";
const OWNER_CG = await signAccessJwt({ aud: [CHATGPT_AUD], email: APPROVER_EMAIL });
const rows = (db: Db, sql: string, ...a: unknown[]) => (db.raw.prepare(sql).all(...(a as never[])) as any[]).map((r) => ({ ...r }));

function setup() {
  const db = migratedDb();
  const policy = {
    evaluate: async (r: { subject: string; action: string; resource: string; context: Record<string, unknown> }) => {
      const d = await evaluatePolicy(db as never, r.action, r.resource, r.context as never);
      return { ...d, decision_id: `dec_${crypto.randomUUID()}` };
    },
  };
  const env = baseEnv("cryptophys-ai-kernel", db, { APPROVER_IDENTITIES: APPROVER_EMAIL, CHATGPT_ACCESS_AUD: CHATGPT_AUD, POLICY: policy });
  return { db, env };
}
let rpcId = 0;
async function tool(env: unknown, name: string, args: Record<string, unknown> = {}) {
  const r = await call(kernel, env, req("POST", "/mcp/chatgpt", { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }, OWNER_CG));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const res = r.body.result;
  return { raw: res.content[0].text as string, body: JSON.parse(res.content[0].text), isError: res.isError as boolean };
}
const calls = (db: Db) => rows(db, "SELECT actor, outcome, payload_json FROM audit_events WHERE event_type = ? ORDER BY rowid", CALL_EVENT).map((e) => ({ ...e, payload: JSON.parse(e.payload_json) }));
function insertReport(db: Db, id: string, kind: string, body: unknown, subject = "Weekly platform digest") {
  db.raw.prepare("INSERT INTO agent_reports (report_id, agent_id, kind, severity, subject, body_json, ai_status, decision_id, created_at) VALUES (?, 'supervisor', ?, 'warning', ?, ?, 'deterministic', NULL, '2026-11-28T08:00:00.000Z')")
    .run(id, kind, subject, typeof body === "string" ? body : JSON.stringify(body));
}

// Credentials, assembled at run time.
const j = (...p: string[]) => p.join("");
const S = {
  openai: j("sk", "-", "proj", "-", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"),
  ghp: j("gh", "p_", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"),
  pat: j("github", "_pat_", "11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOP"),
  slack: j("xo", "xb-", "1234567890-0987654321-AbCdEfGhIjKlMnOp"),
  aws: j("AK", "IA", "ABCDEFGHIJKLMNOP"),
  jwt: j("ey", "JhbGciOiJSUzI1NiJ9", ".", "ey", "JzdWIiOiJvd25lciJ9", ".", "c2lnbmF0dXJlLXZhbHVlLWhlcmU"),
  pem: j("-----BEGIN ", "RSA PRIVATE", " KEY-----\nMIIEowIBAAKCAQEAexamplekeybody\nAnotherLineOfKey\n-----END ", "RSA PRIVATE", " KEY-----"),
  bearer: j("Bearer ", "opaqueAccessValue", "1234567890"),
  cookie: j("session=", "cookieValue", "9876543210; Path=/"),
  password: j("hunter", "2-", "correct-horse"),
  store: j("oauth", "-store-", "value-0001"),
  amz: j("https://bucket.s3.amazonaws.com/obj.tar?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=", "AK", "IAEXAMPLE", "&X-Amz-Signature=", "feedface5151cafe"),
  sig: j("https://files.cryptophys.work/dl?file=a.zip&sig=", "SIGVALUE123", "&expires=1"),
  tok: j("https://hooks.cryptophys.work/cb?token=", "TOKVALUE456"),
};
const IDENTITY = "ops@cryptophys.work";
const HOST = "cryptophys-ai-kernel.cryptophys.work";
const ACCOUNT = "0123456789abcdef0123456789abcdef";

test("CG1b-1. a seeded report in full: every credential redacted, the rest (identity, hostname, account, findings) kept", async () => {
  const { db, env } = setup();
  insertReport(db, "rpt_digest_1", "audit_digest", {
    findings: [{ title: "Denied calls by an identity", actor: IDENTITY, host: HOST, account_id: ACCOUNT, detail: `the caller sent ${S.openai} and ${S.ghp}` }],
    evidence: { log: `Authorization: ${S.bearer}\nCookie: ${S.cookie}\nSet-Cookie: ${S.cookie}`, headers: { authorization: S.bearer, "set-cookie": S.cookie } },
    diagnostics: { password: S.password, api_key: S.slack, private_key: S.pem, github_token: S.pat, OAUTH_STORE: { k: S.store }, secrets_store: S.store, note: `api_key=${S.aws} and jwt ${S.jwt}`, token_count: 1234, input_tokens: 99, secret_name: "TELEGRAM_BOT_TOKEN" },
    refs: [S.amz, S.sig, S.tok, `https://${HOST}/v1/proposals?state=draft`],
    recommendations: ["Rotate the key", `remove the PEM ${S.pem}`],
  });
  db.raw.prepare("INSERT INTO agent_report_acknowledgements (report_id, acknowledged_by, reason, acknowledged_at) VALUES ('rpt_digest_1', ?, 'seen and handled', '2026-11-28T09:00:00.000Z')").run(IDENTITY);
  const r = await tool(env, "report_detail", { report_id: "rpt_digest_1" });
  assert.equal(r.isError, false, r.raw);
  for (const [name, v] of Object.entries(S)) {
    const probe = name === "amz" ? "feedface5151cafe" : name === "sig" ? "SIGVALUE123" : name === "tok" ? "TOKVALUE456" : name === "bearer" ? "opaqueAccessValue" : name === "cookie" ? "cookieValue" : name === "pem" ? "examplekeybody" : v;
    assert.ok(!r.raw.includes(probe), `${name} leaked`);
  }
  assert.ok(!r.raw.includes("AnotherLineOfKey") && !r.raw.includes("AKIAEXAMPLE"));
  const rep = r.body.report;
  assert.deepEqual([rep.report_id, rep.kind, rep.severity, rep.agent_id, rep.subject, rep.created_at], ["rpt_digest_1", "audit_digest", "warning", "supervisor", "Weekly platform digest", "2026-11-28T08:00:00.000Z"]);
  assert.deepEqual(rep.acknowledgement, { acknowledged_by: IDENTITY, reason: "seen and handled", acknowledged_at: "2026-11-28T09:00:00.000Z" });
  const f = rep.body.findings[0];
  assert.deepEqual([f.title, f.actor, f.host, f.account_id], ["Denied calls by an identity", IDENTITY, HOST, ACCOUNT], "identity, hostname and account are not credentials");
  assert.equal(rep.body.diagnostics.password, REDACTED);
  assert.equal(rep.body.diagnostics.OAUTH_STORE, REDACTED);
  assert.equal(rep.body.diagnostics.github_token, REDACTED);
  assert.deepEqual([rep.body.diagnostics.token_count, rep.body.diagnostics.input_tokens, rep.body.diagnostics.secret_name], [1234, 99, "TELEGRAM_BOT_TOKEN"], "a count and a secret's name are not secrets");
  assert.equal(rep.body.refs[0], `https://bucket.s3.amazonaws.com/obj.tar?${REDACTED}`);
  assert.equal(rep.body.refs[1], `https://files.cryptophys.work/dl?file=a.zip&sig=${REDACTED}&expires=1`);
  assert.equal(rep.body.refs[3], `https://${HOST}/v1/proposals?state=draft`);
  assert.ok(rep.body.evidence.log.startsWith(`Authorization: ${REDACTED}`));
  assert.equal(rep.body.recommendations[0], "Rotate the key");
  assert.ok(r.body.redactions >= 15);
  assert.deepEqual([r.body.truncated, r.body.next_offset, r.body.offset], [false, null, 0]);
});

test("CG1b-2. the redactor alone: never throws, keeps plain text, and redacts in keys, nested arrays and deep values", () => {
  assert.deepEqual(redactText("all quiet on host a.cryptophys.work for ops@cryptophys.work"), { text: "all quiet on host a.cryptophys.work for ops@cryptophys.work", redactions: 0 });
  const deep: any = {}; let cur = deep; for (let i = 0; i < 40; i += 1) { cur.next = {}; cur = cur.next; } cur.v = S.ghp;
  const out = JSON.stringify(redactSecrets({ [S.ghp]: 1, list: [[[S.openai]]], deep }).value);
  assert.ok(!out.includes(S.ghp) && !out.includes(S.openai));
  assert.equal(redactSecrets("not json at all " + S.aws).value, `not json at all ${REDACTED}`);
});

test("CG1b-3. only the allowed kinds: xauusd, signal and HUD reports, and an unknown id, answer the identical not_found", async () => {
  const { db, env } = setup();
  insertReport(db, "rpt_x1", "xauusd_digest", { entry: 4012.5 });
  insertReport(db, "rpt_s1", "signal_digest", { s: 1 });
  insertReport(db, "rpt_h1", "hud_digest", { h: 1 });
  insertReport(db, "rpt_ok", "knowledge_audit", { ok: true });
  const answers = [];
  for (const id of ["rpt_x1", "rpt_s1", "rpt_h1", "rpt_nope"]) answers.push(await tool(env, "report_detail", { report_id: id }));
  for (const a of answers) {
    assert.equal(a.isError, true);
    assert.deepEqual(a.body, { error: "not_found", message: "no such report" });
  }
  assert.equal(new Set(answers.map((a) => a.raw)).size, 1, "byte-identical");
  const ev = calls(db);
  assert.deepEqual(ev.map((e) => [e.outcome, e.payload.reason, e.payload.kind ?? null]), Array(4).fill(["refused", "not_found", null]), "the audit does not tell the two apart either");
  assert.equal((await tool(env, "report_detail", { report_id: "rpt_ok" })).body.report.body.ok, true);
  // Shape and offset are validated before any read.
  for (const args of [{ report_id: "tp_0000000000000000" }, { report_id: "rpt_" }, { report_id: "rpt_a'b" }, { report_id: 5 }, {}, { report_id: "rpt_ok", offset: -1 }, { report_id: "rpt_ok", offset: 1.5 }, { report_id: "rpt_ok", offset: "0" }]) {
    const r = await tool(env, "report_detail", args);
    assert.deepEqual([r.isError, r.body.error], [true, "invalid_argument"], JSON.stringify(args));
  }
  assert.equal((await tool(env, "report_detail", { report_id: "rpt_ok", bogus: 1 })).body.error, "unknown_argument");
});

test("CG1b-4. the 32 KB cap: a large report comes in pages that join back to the redacted report", async () => {
  const { db, env } = setup();
  const items = Array.from({ length: 400 }, (_, i) => ({ i, note: `finding ${i} — naïve “quoted” text ünïcödé ${"x".repeat(150)}`, key: i === 123 ? S.ghp : null }));
  insertReport(db, "rpt_big", "platform_digest", { findings: items });
  let offset: number | null = 0, joined = "", pages = 0;
  while (offset !== null) {
    const r = await tool(env, "report_detail", offset === 0 ? { report_id: "rpt_big" } : { report_id: "rpt_big", offset });
    assert.equal(r.isError, false, r.raw.slice(0, 200));
    assert.ok(Buffer.byteLength(r.raw) <= REPORT_DETAIL_MAX_BYTES, `page ${pages} is ${Buffer.byteLength(r.raw)} bytes`);
    assert.equal(r.body.offset, offset);
    assert.equal(r.body.truncated, r.body.next_offset !== null);
    joined += r.body.chunk;
    offset = r.body.next_offset;
    pages += 1;
  }
  assert.ok(pages >= 3, `${pages} pages`);
  const rep = JSON.parse(joined);
  assert.equal(rep.body.findings.length, 400);
  assert.equal(rep.body.findings[7].note, items[7].note);
  assert.ok(!joined.includes(S.ghp));
  assert.equal((await tool(env, "report_detail", { report_id: "rpt_big", offset: Buffer.byteLength(joined) })).body.error, "invalid_argument", "past the end");
  const tr = calls(db).filter((e) => e.outcome === "succeeded").map((e) => e.payload.truncated);
  assert.deepEqual([tr.at(0), tr.at(-1)], [true, false]);
});

test("CG1b-5. the audit row: tool, report id, kind, bytes, truncated and outcome, never the body; nothing else is written", async () => {
  const { db, env } = setup();
  insertReport(db, "rpt_a1", "platform_digest", { findings: [{ title: "Distinctive body words", detail: S.ghp }] });
  const tables = rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'audit_events'").map((t) => t.name as string);
  const snapshot = () => tables.map((t) => JSON.stringify(rows(db, `SELECT * FROM "${t}"`))).join("\n");
  const before = snapshot();
  const auditBefore = rows(db, "SELECT COUNT(*) AS n FROM audit_events")[0].n;
  const r = await tool(env, "report_detail", { report_id: "rpt_a1" });
  assert.equal(r.isError, false);
  assert.equal(snapshot(), before, "no table but the audit ledger changes");
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM audit_events")[0].n, auditBefore + 1, "one audit row a call");
  const [e] = calls(db);
  assert.deepEqual([e.actor, e.outcome, e.payload.tool, e.payload.report_id, e.payload.kind, e.payload.truncated, e.payload.bytes], [APPROVER_EMAIL, "succeeded", "report_detail", "rpt_a1", "platform_digest", false, Buffer.byteLength(r.raw)]);
  assert.deepEqual(e.payload.arg_keys, ["report_id"]);
  assert.equal(e.payload.via, "chatgpt");
  assert.ok(typeof e.payload.decision_id === "string" && e.payload.decision_id.startsWith("dec_"), "the Policy Engine decided it");
  const all = JSON.stringify(rows(db, "SELECT * FROM audit_events"));
  assert.ok(!all.includes("Distinctive body words") && !all.includes(S.ghp), "the body never reaches the audit");
});

test("CG1b-6. a non-null value under a credential field is redacted, numbers included; booleans and look-alike counts stay (review 2026-11-28)", async () => {
  const { redactSecrets } = await import("../src/secret-redact.ts");
  const out = redactSecrets({ password: 123456, api_key: 42, pin: 1234, otp: "000111", token_count: 7, input_tokens: 9, has_token: true, secret_name: "MY_SECRET" });
  const v = out.value as Record<string, unknown>;
  assert.deepEqual([v.password, v.api_key, v.pin, v.otp], ["[redacted]", "[redacted]", "[redacted]", "[redacted]"]);
  assert.deepEqual([v.token_count, v.input_tokens, v.has_token, v.secret_name], [7, 9, true, "MY_SECRET"]);
  assert.equal(out.redactions, 4);
});
