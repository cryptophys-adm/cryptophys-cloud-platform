// #338 (2026-12-02): a restored native deploy frees its commit's dispatch lock, so the Supervisor's bounded retry can
// dispatch it again; the smoke probe waits while /health still serves the previous version's tag, and a failing probe
// records what it saw (status, version.tag, attempts), never the body.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SMOKE_ATTEMPTS, SMOKE_TAG_WAIT_ATTEMPTS, SmokeRunner } from "../../deployment-orchestrator/src/native-smoke.ts";
import { restoredDeployLock } from "../../deployment-orchestrator/src/index.ts";
import { DEPLOY_RETRIES_PER_COMMIT, DEPLOY_RETRY_AFTER_MS } from "../../ai-kernel/src/supervisor.ts";

const SHA = "d4aa91e73432142d84bb3321045260d02a86b1d1";
const TAG = SHA.slice(0, 12);
const OLD = "2c28a5be5d07";
const UNIT = { workflow: "deploy-control-plane.yml" };
const PE = "cryptophys-policy-engine";

test("LK-1. a restored routine failure frees the commit's lock (consensus or recovery); a success, a non-restored or partly restored failure keeps it", () => {
  const failed = { ok: false, restored: true, not_restored: [] as string[] };
  assert.equal(restoredDeployLock(failed, UNIT, SHA, { proposal_id: "cns_1" }), `consensus:deploy-control-plane.yml:${SHA}`);
  assert.equal(restoredDeployLock(failed, UNIT, SHA, { plan_id: "plan_1" }), `recovery:deploy-control-plane.yml:${SHA}`);
  assert.equal(restoredDeployLock({ ok: true, restored: false }, UNIT, SHA, { proposal_id: "cns_1" }), null, "a successful deploy keeps its lock");
  assert.equal(restoredDeployLock({ ok: false, restored: false }, UNIT, SHA, { proposal_id: "cns_1" }), null, "not restored: never retried automatically");
  assert.equal(restoredDeployLock({ ok: false }, UNIT, SHA, { proposal_id: "cns_1" }), null);
  assert.equal(restoredDeployLock({ ok: false, restored: true, not_restored: ["cryptophys-ai-kernel"] }, UNIT, SHA, { proposal_id: "cns_1" }), null, "a Worker left on the new version keeps the lock");
  assert.equal(restoredDeployLock(failed, null, SHA, { proposal_id: "cns_1" }), null);
  assert.equal(restoredDeployLock(failed, UNIT, "not-a-sha", { proposal_id: "cns_1" }), null);
  assert.equal(restoredDeployLock(failed, UNIT, SHA, {}), null, "neither consensus nor a recovery plan");
});

test("LK-2. the release is wired for routine native deploys only (not an identity redeploy, break-glass or destructive), audited, and the retry cap stays in the Supervisor", () => {
  const src = readFileSync(new URL("../../deployment-orchestrator/src/index.ts", import.meta.url), "utf8");
  const at = src.indexOf("const lockToFree = ");
  assert.ok(at > 0);
  const block = src.slice(at - 600, at + 900);
  assert.match(block, /\} else if \(!run\.ok\) \{/, "inside the routine-failure branch (after break-glass, destructive and retire)");
  assert.match(block, /isDeploy && details\.redeploy !== IDENTITY_REDEPLOY \? restoredDeployLock\(/);
  assert.match(block, /event_type: "deployment\.dispatch_lock_released"/);
  assert.match(block, /payload: \{ request_id: r\.request_id, lock: lockToFree, commit_sha: r\.requested_version, reason: run\.reason \?\? null \}/);
  // The bound that keeps a released lock from becoming a loop is unchanged: one hour apart, two retries per commit.
  assert.deepEqual([DEPLOY_RETRY_AFTER_MS, DEPLOY_RETRIES_PER_COMMIT], [3_600_000, 2]);
});

/** workers.dev for one Worker: no service token, 403 (Access); with it, /health answers each listed tag in turn, then the last. */
function fakeEdge(tags: string[], extra: Record<string, unknown> = {}) {
  let n = 0;
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const h = new Headers(init?.headers);
    if (url.pathname.endsWith("/workers/subdomain")) return new Response(JSON.stringify({ success: true, result: { subdomain: "acct" } }), { status: 200 });
    if (!h.get("CF-Access-Client-Id")) return new Response(null, { status: 403 });
    if (url.pathname === "/ready") return new Response(JSON.stringify({ status: "ready", service: PE, production_ready: true, checks: { d1: true } }), { status: 200, headers: { "content-type": "application/json" } });
    calls.push(url.pathname);
    const tag = tags[Math.min(n++, tags.length - 1)];
    const body = { status: "ok", service: PE, environment: "production", contract_version: "v1", version: { id: "v", tag }, secret_note: "never logged", ...extra };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetcher, calls };
}
const runner = (fetcher: typeof fetch) =>
  new SmokeRunner({ CF_ACCESS_CLIENT_ID: "id.access", CF_ACCESS_CLIENT_SECRET: "s", CF_DEPLOY_TOKEN: "t", CF_ACCOUNT_ID: "a" }, fetcher, { delayMs: 0 });

test("SM-1. /health still on the previous tag past the usual attempts: the probe waits for the new tag and passes", async () => {
  const edge = fakeEdge([...Array(SMOKE_ATTEMPTS + 3).fill(OLD), TAG]);
  const r = await runner(edge.fetcher).afterService("control-plane", PE, TAG);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(edge.calls.length, SMOKE_ATTEMPTS + 4);
});

test("SM-2. the tag never arrives: it fails after the bounded wait, recording status, the tag seen and the attempts, never the body", async () => {
  const edge = fakeEdge([OLD]);
  const r = await runner(edge.fetcher).afterService("control-plane", PE, TAG);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.reason, "contract_failed");
  assert.deepEqual(r.seen, { status: 200, tag: OLD, attempts: SMOKE_ATTEMPTS + SMOKE_TAG_WAIT_ATTEMPTS });
  assert.doesNotMatch(JSON.stringify(r), /never logged/);
});

test("SM-3. any other contract failure (right tag, wrong field) fails at the usual attempts, with what it saw", async () => {
  const edge = fakeEdge([TAG], { environment: "staging" });
  const r = await runner(edge.fetcher).afterService("control-plane", PE, TAG);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.deepEqual([r.reason, r.seen], ["contract_failed", { status: 200, tag: TAG, attempts: SMOKE_ATTEMPTS }]);
});

test("SM-4. a failed deploy's audit payload carries the smoke's seen fields (native-deploy runSmoke)", () => {
  const src = readFileSync(new URL("../../deployment-orchestrator/src/native-deploy.ts", import.meta.url), "utf8");
  assert.match(src, /smoke = \{ status: "failed", reason: r\.reason, probe: r\.probe, probes: smokeRan\.length, \.\.\.\(r\.seen \? \{ seen: r\.seen \} : \{\}\) \};/);
});
