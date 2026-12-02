// Audit #335 follow-up: Tier-0 agent_observe via POST /mcp records hash-chained audit events (keys only, never values)
// and enforces per-minute rate limiting (MCP_OBSERVE_LIMIT_PER_MIN) per Access identity.
import { test } from "node:test";
import assert from "node:assert/strict";
import { APPROVER_EMAIL, APPROVER_JWT, CI_CLIENT_ID, OPERATOR_EMAIL, baseEnv, call, migratedDb, req, signAccessJwt } from "./harness.ts";
import { appendAuditEvent, verifyAuditChain } from "../src/audit.ts";
import kernel from "../../ai-kernel/src/index.ts";
import { MCP_OBSERVE_LIMIT_PER_MIN } from "../../ai-kernel/src/mcp.ts";

const EXTERNAL_CLIENT_ID = "mt5-ro-observer.access";
const EXTERNAL_JWT = await signAccessJwt({ common_name: EXTERNAL_CLIENT_ID });
const TARGET_AGENT = "platform-api";

async function setup() {
  const db = migratedDb();
  const env = baseEnv("cryptophys-ai-kernel", db, {
    OPERATOR_IDENTITIES: `${CI_CLIENT_ID},${OPERATOR_EMAIL},${APPROVER_EMAIL}`,
    APPROVER_IDENTITIES: APPROVER_EMAIL,
  });
  // Register external principal for non-kernel agent via Owner route
  const bindRes = await call(kernel, env, req("POST", `/v1/agents/${TARGET_AGENT}/principals`, {
    access_identity: EXTERNAL_CLIENT_ID,
    confirm: `PRINCIPAL ${TARGET_AGENT}`,
  }, APPROVER_JWT));
  assert.equal(bindRes.status, 201);
  return { db, env };
}

let rpcSeq = 0;
function observeRpc(env: unknown, capability = "platform.observe", input: Record<string, unknown> = {}) {
  return call(kernel, env, req("POST", "/mcp", {
    jsonrpc: "2.0",
    id: ++rpcSeq,
    method: "tools/call",
    params: { name: "agent_observe", arguments: { capability, input } },
  }, EXTERNAL_JWT));
}

test("MT5-MCP #335: agent_observe records hash-chained mcp.agent_observe audit event with keys only (no secret values)", async () => {
  const { db, env } = await setup();
  const res = await observeRpc(env, "platform.observe", { window: "1h", secret_hint: "DO_NOT_LOG_VALUE" });
  assert.equal(res.status, 200);
  const rpc = res.body as any;
  assert.equal(Boolean(rpc?.result?.isError), false);

  const rows = db.raw.prepare("SELECT event_type, actor, subject, outcome, payload_json FROM audit_events WHERE event_type = 'mcp.agent_observe'").all() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor, EXTERNAL_CLIENT_ID);
  assert.equal(rows[0].subject, "platform.observe");
  assert.equal(rows[0].outcome, "succeeded");
  const payload = JSON.parse(rows[0].payload_json);
  assert.deepEqual(payload.input_keys, ["secret_hint", "window"]);
  assert.doesNotMatch(rows[0].payload_json, /DO_NOT_LOG_VALUE/);

  const chain = await verifyAuditChain(db as never);
  assert.equal(chain.valid, true);
});

test("MT5-MCP #335: agent_observe enforces per-minute rate limit at MCP_OBSERVE_LIMIT_PER_MIN", async () => {
  const { db, env } = await setup();
  assert.equal(MCP_OBSERVE_LIMIT_PER_MIN, 60);

  for (let i = 0; i < MCP_OBSERVE_LIMIT_PER_MIN; i++) {
    await appendAuditEvent(db as never, {
      event_type: "mcp.agent_observe",
      actor: EXTERNAL_CLIENT_ID,
      subject: "platform.observe",
      outcome: "succeeded",
      payload: { agent_id: TARGET_AGENT, input_keys: [] },
    });
  }

  const denied = await observeRpc(env, "platform.observe", {});
  assert.equal(denied.status, 200);
  const body = denied.body as any;
  assert.equal(body?.result?.isError, true);
  const parsed = JSON.parse(body.result.content[0].text);
  assert.equal(parsed.outcome, "denied");
  assert.equal(parsed.reason, "rate_limited");
  assert.equal(parsed.limit_per_min, MCP_OBSERVE_LIMIT_PER_MIN);

  const limitedRow = db.raw.prepare("SELECT outcome FROM audit_events WHERE event_type = 'mcp.agent_observe' AND outcome = 'rate_limited'").get() as any;
  assert.equal(limitedRow?.outcome, "rate_limited");
  // Review (2026-12-02): further refused calls in the same minute stay refused and add no audit row.
  for (let i = 0; i < 5; i++) {
    const again = JSON.parse(((await observeRpc(env, "platform.observe", {})).body as any).result.content[0].text);
    assert.equal(again.reason, "rate_limited");
  }
  const refusedRows = db.raw.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE event_type = 'mcp.agent_observe' AND outcome = 'rate_limited'").get() as any;
  assert.equal(refusedRows.n, 1, "one refusal row a minute per identity");
  const chain = await verifyAuditChain(db as never);
  assert.equal(chain.valid, true);
});
