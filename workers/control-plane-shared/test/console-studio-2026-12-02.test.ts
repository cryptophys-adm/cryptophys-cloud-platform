// #339 WP-1 (2026-12-02; the owner ratified the Studio work package, relayed by the coordinator): the Console's Studio
// with a read-only Ecosystem Explorer. #/studio opens it in the shell, #/studio/full full-bleed; it composes five existing
// GET routes and writes nothing; each node's desired (registry) and observed (a fresh drift probe) values carry their
// source and time; a source that fails is unread, never empty; /console/studio is a 302 behind the Console gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FRESH_MS, STUDIO_SOURCES, buildTopology, fieldText, groupOf, layout, readSources, sameVersion, type SourceId, type SourceRead,
} from "../../console/ui/src/lib/studio.ts";
import { UI_ROUTES } from "../../console/src/ui/routes.ts";
import consoleWorker, { SERVICE_BINDINGS, STUDIO_PATH } from "../../console/src/index.ts";
import { APPROVER_EMAIL, CI_CLIENT_ID, OPERATOR_EMAIL, OPERATOR_JWT, OUTSIDER_JWT, accessEnv, lastReviewedRecord, signAccessJwt } from "./harness.ts";

const ROOT = new URL("../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, ROOT), "utf8");
const UI = "workers/console/ui/src/";
const NOW = Date.parse("2026-12-02T08:00:00.000Z");
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
const SHA = "dd6eb72c0ffee0000000000000000000000000aa";

/** Seeded answers of the five sources: one organ per state, plus Aether and Omega. */
function seeded(): Record<SourceId, unknown> {
  const probe = (version_tag: string | null, healthy = true) => ({ reachable: healthy, healthy, version_tag, error: healthy ? null : "timeout" });
  return {
    "registry.services": { services: [
      { service_id: "cryptophys-ai-kernel", display_name: "AI Kernel", status: "healthy", desired_version: SHA, updated_at: at(30) },
      { service_id: "cryptophys-platform-api", status: "healthy", desired_version: "153708a9ac4c", updated_at: at(20) },
      { service_id: "cryptophys-forge", status: "degraded", desired_version: "aaaaaaaaaaaa", updated_at: at(10) },
      { service_id: "xauusd-omega", status: "healthy", desired_version: null, updated_at: at(10) },
      { service_id: "cryptophys-aether", status: "healthy", desired_version: "bcfd7ac50d8a", updated_at: at(5) },
      { service_id: "cryptophys-console", status: "healthy", desired_version: SHA, updated_at: at(5) },
    ] },
    "drift.list": { services: [
      { service_id: "cryptophys-ai-kernel", drifted: false, streak: 2, observed_at: at(300), last_seen_at: at(4), evidence: { reasons: [], probe: probe(SHA.slice(0, 12)) } },
      { service_id: "cryptophys-platform-api", drifted: true, streak: 2, observed_at: at(60), last_seen_at: at(4), evidence: { reasons: ["version_mismatch"], probe: probe("2c28a5be5d07") } },
      { service_id: "cryptophys-forge", drifted: true, streak: 2, observed_at: at(60), last_seen_at: at(4), evidence: { reasons: ["unreachable"], probe: probe(null, false) } },
      { service_id: "xauusd-omega", drifted: false, streak: 2, observed_at: at(60), last_seen_at: at(4), evidence: { reasons: [], probe: probe("5c64075aaaaa") } },
      { service_id: "cryptophys-aether", drifted: false, streak: 2, observed_at: at(600), last_seen_at: at(120), evidence: { reasons: [], probe: probe("bcfd7ac50d8a") } },
    ] },
    "forge.census": { census: [
      { main_sha: SHA, status: "consistent", taken_at: at(15), genome: [{ service: "cryptophys-ai-kernel", deploy_commit: SHA }, { service: "cryptophys-cta-model-router", deploy_commit: null }] },
      { main_sha: "0".repeat(40), status: "changes", taken_at: at(500), genome: [] },
    ] },
    "kernel.mesh": { observed_at: at(0), agents: [
      { agent_id: "supervisor", host_worker: "cryptophys-ai-kernel", liveness: "active" }, { agent_id: "auditor", host_worker: "cryptophys-ai-kernel", liveness: "recent" },
    ], execution_hosts: [{ host_id: "omega", name: "Omega · MT5 VPS bridge + EA", status: "observed", liveness: "online", error: null, observed_at: at(0), reported_by: "xauusd-ai-trading-assistant" }] },
    "aether.overview": { service: "cryptophys-aether", phase: "learning", generated_at: at(1), canon: { version: "canon-v1" } },
  };
}
const reads = (data: Record<SourceId, unknown>, fail: SourceId[] = []): SourceRead[] =>
  STUDIO_SOURCES.map((s) => fail.includes(s.id)
    ? { id: s.id, ok: false, data: null, error: `GET /api/x: 503 ${s.id}_down`, fetched_at: at(0) }
    : { id: s.id, ok: true, data: data[s.id], error: null, fetched_at: at(0) });
const node = (t: ReturnType<typeof buildTopology>, id: string) => t.nodes.find((n) => n.id === id)!;

test("ST-1. #/studio opens in the shell and #/studio/full without it; the nav lists Studio under Operations (CS2)", () => {
  const app = read(`${UI}App.tsx`);
  assert.match(app, /case "studio":\n\s+if \(id === "full"\) return <Studio full \/>;\n\s+page = <Studio \/>; break;/);
  assert.match(app, /return <AppShell current=\{current\}>\{page\}<\/AppShell>;/, "every other page keeps the shell");
  const shell = read(`${UI}components/AppShell.tsx`);
  assert.match(shell, /\{ label: "Studio", href: "#\/studio", key: "studio", icon: Network \}/);
  assert.match(shell, /\{ title: "Operations", keys: \["studio", "recovery", "infrastructure", "pipelines", "code"\] \}/);
  assert.equal((shell.match(/"studio"/g) ?? []).length, 2, "one nav entry, in one group");
  const page = read(`${UI}pages/Studio.tsx`);
  assert.match(page, /href="#\/studio\/full"/);
  assert.match(page, /href="#\/studio" className="btn inline-flex items-center gap-1\.5"><ArrowLeft className="h-3\.5 w-3\.5" \/>Back to the Console<\/a>/, "full-bleed has a way back");
  // The render smoke opens both, at phone and desktop widths, against the mocked API.
  const smoke = read("workers/console/ui/scripts/render-smoke.mjs");
  assert.match(smoke, /"studio", "studio\/full"/);
});

test("ST-2. read-only: the page reads exactly the five GET routes, has no write route, form or typed phrase, and no style or HTML injection", () => {
  assert.deepEqual(STUDIO_SOURCES.map((s) => s.id), ["registry.services", "drift.list", "forge.census", "kernel.mesh", "aether.overview"]);
  for (const s of STUDIO_SOURCES) {
    const r = UI_ROUTES.find((x) => x.id === s.id);
    assert.ok(r, `${s.id} is in the allow-list`);
    assert.deepEqual([r!.method, r!.confirm], ["GET", null], `${s.id} is a read without a confirmation`);
  }
  const page = read(`${UI}pages/Studio.tsx`), lib = read(`${UI}lib/studio.ts`);
  assert.deepEqual([...page.matchAll(/\bcall\(([^)]*)\)/g)].map((m) => m[1]), ["id"], "one call(), with a source id from readSources");
  assert.match(page, /usePoll\(\(\) => readSources\(\(id\) => call\(id\)\), 60_000\)/);
  assert.doesNotMatch(lib, /\bcall\(|fetch\(/, "the model reads nothing itself");
  for (const f of [page, lib]) {
    assert.doesNotMatch(f, /phraseFor|normalizePhrase|<form|<input|<textarea|<select|method: "(POST|PUT|PATCH|DELETE)"/);
    assert.doesNotMatch(f, /style=\{|dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  }
  // The buttons: Reread (a read) and choosing a node (local state); nothing else.
  const buttons = [...page.matchAll(/<button[^>]*onClick=\{([^}]*\}?)\}/g)].map((m) => m[1]);
  assert.deepEqual(buttons, ["() => void refresh()", "() => setSelected(n.id)"]);
  assert.doesNotMatch(page, /who\.(owner|approver|operator)|useSession/, "the same page for every role, viewers included");
});

test("ST-3. classification: desired against a fresh observation, per state, with each value's source and time", () => {
  const t = buildTopology(reads(seeded()), NOW);
  const k = node(t, "cryptophys-ai-kernel");
  assert.deepEqual([k.state, k.label, k.desired.value, k.observed.value, k.dna.value], ["verified", "AI Kernel", SHA.slice(0, 12), SHA.slice(0, 12), SHA.slice(0, 12)]);
  assert.deepEqual([k.desired.source, k.desired.at, k.observed.source, k.observed.at, k.dna.source, k.dna.at], ["registry.services", at(30), "drift.list", at(4), "forge.census", at(15)], "the newest census");
  assert.deepEqual(k.agents, { count: 2, active: 1 });
  assert.equal(node(t, "cryptophys-platform-api").state, "drift");
  assert.ok(node(t, "cryptophys-platform-api").facts.some((f) => f.value === "version_mismatch"));
  assert.equal(node(t, "cryptophys-forge").state, "unhealthy");
  assert.match(node(t, "cryptophys-forge").why, /timeout/);
  assert.equal(node(t, "xauusd-omega").state, "observed", "a fresh tag with no desired version is observed, not verified");
  const aether = node(t, "cryptophys-aether");
  assert.deepEqual([aether.state, aether.observed.status, fieldText(aether.observed)], ["unverified", "stale", "bcfd7ac50d8a (stale)"], "a probe two hours old verifies nothing");
  assert.ok(aether.facts.some((f) => f.label === "canon" && f.value === "canon-v1"));
  const console_ = node(t, "cryptophys-console");
  assert.deepEqual([console_.state, console_.observed.status, fieldText(console_.observed)], ["unverified", "absent", "—"], "no probe of the organ");
  assert.equal(node(t, "cryptophys-cta-model-router").group, "cta", "an organ only the DNA lists is still drawn");
  const omega = node(t, "host:omega");
  assert.deepEqual([omega.kind, omega.group, omega.state, omega.observed.value], ["host", "hosts", "observed", "online"]);
  assert.deepEqual(t.counts, { unhealthy: 1, drift: 1, unverified: 3, observed: 2, verified: 1 });
  assert.equal(t.unread, 0);
  // Version agreement: a 12-hex tag against the full commit; at least 7 hex; case does not matter.
  assert.equal(sameVersion(SHA, SHA.slice(0, 12).toUpperCase()), true);
  assert.equal(sameVersion("dd6eb72", SHA), true);
  assert.equal(sameVersion("dd6eb7", SHA), false);
  assert.equal(sameVersion(null, SHA), false);
  assert.deepEqual(["cryptophys-ai-kernel", "xauusd-omega", "cryptophys-aether", "cryptophys-cta", "n8n"].map(groupOf), ["platform", "xauusd", "aether", "cta", "other"]);
  // Freshness: three drift runs.
  assert.equal(FRESH_MS, 45 * 60_000);
  const edge = seeded();
  (edge["drift.list"] as any).services[0].last_seen_at = at(46);
  assert.equal(node(buildTopology(reads(edge), NOW), "cryptophys-ai-kernel").state, "unverified");
});

test("ST-4. each source failing alone is unread, and only its values are; the other sources still draw", () => {
  const base = buildTopology(reads(seeded()), NOW);
  for (const s of STUDIO_SOURCES) {
    const t = buildTopology(reads(seeded(), [s.id]), NOW);
    assert.deepEqual(t.sources.map((x) => [x.id, x.state]), STUDIO_SOURCES.map((x) => [x.id, x.id === s.id ? "unread" : "read"]), s.id);
    const failed = t.sources.find((x) => x.id === s.id)!;
    assert.deepEqual([failed.as_of, failed.count, failed.error], [null, null, `GET /api/x: 503 ${s.id}_down`], "unread, with the error, never zero rows");
    assert.equal(t.unread, 1);
    assert.ok(t.nodes.length > 0, `${s.id} down: the others still draw`);
    const k = node(t, "cryptophys-ai-kernel");
    switch (s.id) {
      case "registry.services":
        assert.deepEqual([fieldText(k.desired), k.state], ["unread", "observed"], "nothing to compare with, never verified");
        break;
      case "drift.list":
        assert.deepEqual([fieldText(k.observed), k.state], ["unread", "unverified"]);
        assert.ok(t.nodes.filter((n) => n.kind === "service").every((n) => n.state === "unverified"));
        break;
      case "forge.census":
        assert.deepEqual([fieldText(k.dna), k.state], ["unread", "verified"]);
        assert.equal(t.nodes.some((n) => n.id === "cryptophys-cta-model-router"), false, "an organ only the census knew is not invented");
        break;
      case "kernel.mesh":
        assert.deepEqual([k.agents, t.nodes.some((n) => n.kind === "host"), k.state], [null, false, "verified"]);
        break;
      case "aether.overview":
        assert.ok(node(t, "cryptophys-aether").facts.some((f) => f.label === "aether overview" && f.value === "unread"));
        assert.deepEqual(t.counts, base.counts);
        break;
    }
  }
  const none = buildTopology(reads(seeded(), STUDIO_SOURCES.map((s) => s.id)), NOW);
  assert.deepEqual([none.unread, none.nodes.length], [5, 0]);
  assert.match(read(`${UI}pages/Studio.tsx`), /Every source is unread, so there is nothing to draw/);
  assert.match(read(`${UI}pages/Studio.tsx`), /unread\{s\.error \? `: \$\{s\.error\}` : ""\}/, "the source row shows unread with the API's error");
});

test("ST-5. readSources reads each source on its own: a rejection is recorded as unread and never stops the others", async () => {
  const asked: string[] = [];
  const out = await readSources(async (id) => {
    asked.push(id);
    if (id === "forge.census") throw new Error("GET /api/forge/v1/forge/census: 502 upstream_error");
    return { ok: id };
  }, () => NOW);
  assert.deepEqual(asked, STUDIO_SOURCES.map((s) => s.id));
  assert.deepEqual(out.map((r) => [r.id, r.ok, r.fetched_at]), STUDIO_SOURCES.map((s) => [s.id, s.id !== "forge.census", at(0)]));
  assert.equal(out.find((r) => r.id === "forge.census")!.error, "GET /api/forge/v1/forge/census: 502 upstream_error");
  // The layout: one column per group that has nodes; every node inside the view box.
  const l = layout(buildTopology(reads(seeded()), NOW).nodes);
  assert.deepEqual(l.columns.map((c) => c.group), ["platform", "xauusd", "aether", "cta", "hosts"]);
  for (const c of l.columns) for (const n of c.nodes) assert.ok(c.x >= 0 && c.x + c.w <= l.width && n.y + 34 <= l.height);
});

/** The Console Worker with Access, one viewer known to the Registry, and an asset server. */
function consoleEnv() {
  const bindings: Record<string, unknown> = {};
  for (const name of Object.values(SERVICE_BINDINGS)) bindings[name] = { fetch: async () => Response.json({ ok: true }) };
  bindings.REGISTRY = {
    fetch: async (r: Request) => {
      const jwt = r.headers.get("cf-access-jwt-assertion") ?? "";
      const email = JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email;
      if (new URL(r.url).pathname === "/v1/accounts/me") return Response.json(email === "viewer@example.com" ? { email, kind: "admin", role: "viewer" } : { email, kind: "user", role: null });
      return Response.json({ ok: true });
    },
  };
  const access = accessEnv();
  return {
    SERVICE_NAME: "cryptophys-console", SERVICE_ENVIRONMENT: "production", API_CONTRACT_VERSION: "v1",
    ACCESS_TEAM_DOMAIN: access.ACCESS_TEAM_DOMAIN, ACCESS_AUD: access.ACCESS_AUD,
    OPERATOR_IDENTITIES: `${CI_CLIENT_ID},${OPERATOR_EMAIL},${APPROVER_EMAIL}`, APPROVER_IDENTITIES: APPROVER_EMAIL,
    NEXUS_ORIGIN: "https://nexus.cryptophys.work",
    ASSETS: { fetch: async () => new Response("<html>spa</html>", { headers: { "content-type": "text/html" } }) },
    ...bindings,
  };
}

test("ST-6. /console/studio is a 302 to #/studio behind the Console gate (a viewer too); nobody else is redirected; GET only", async () => {
  assert.equal(STUDIO_PATH, "/studio");
  const go = (url: string, jwt: string | null, method = "GET") =>
    consoleWorker.fetch(new Request(url, { method, headers: jwt ? { "cf-access-jwt-assertion": jwt } : {} }), consoleEnv() as never);
  for (const path of ["/console/studio", "/console/studio/"]) {
    const r = await go(`https://nexus.cryptophys.work${path}`, OPERATOR_JWT);
    assert.deepEqual([r.status, r.headers.get("location"), r.headers.get("cache-control")], [302, "/console/#/studio", "no-store"], path);
  }
  const viewer = await go("https://nexus.cryptophys.work/console/studio", await signAccessJwt({ email: "viewer@example.com" }));
  assert.deepEqual([viewer.status, viewer.headers.get("location")], [302, "/console/#/studio"]);
  const outsider = await go("https://nexus.cryptophys.work/console/studio", OUTSIDER_JWT);
  assert.equal(outsider.status, 403);
  assert.equal(outsider.headers.get("location"), null);
  assert.equal((await go("https://nexus.cryptophys.work/console/studio", null)).status, 403, "no Access token: refused, never redirected");
  assert.equal((await go("https://nexus.cryptophys.work/console/studio", OPERATOR_JWT, "POST")).status, 405);
  assert.equal((await go("https://nexus.cryptophys.work/console/studios", OPERATOR_JWT)).status, 200, "any other page is the SPA, as before");
});

test("ST-7. the record: the SSOT entry", () => {
  assert.match(lastReviewedRecord(), /studio explorer, 2026-12-02 \(owner ratified #339 WP-1, via the coordinator;/);
  assert.match(read("docs/ssot-history/2026-12-02-01-council-settings.md"), /^# SSOT review entry \(moved out of line 5 on 2026-12-02\)\n\ncouncil settings, 2026-11-28/);
});
