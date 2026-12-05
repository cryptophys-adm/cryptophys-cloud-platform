// Wave C: render every Console screen in Chromium, in CI, at phone and desktop widths, under
// the ADR-0010 /console/ mount, against an empty-but-valid mocked API. Fails on any page error,
// failed request, CSP-breaking inline script, or horizontal scroll. No credentials or network.
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const ROUTES = ["owner", "", "agents", "agents/supervisor", "cognition", "consensus", "knowledge", "recovery", "recovery/plan_00000000-0000-0000-0000-000000000000",
  "infrastructure", "policy", "ledger", "pipelines", "markets", "users", "code", "organism", "organism/telemetry", "alerts", "councils", "proposals", "autonomy", "studio", "studio/full", "vision"];
const MOCK = {
  "/api/whoami": { actor: "owner@example.com", type: "user", operator: true, approver: true, role: "approver", owner: true, viewer: false },
  "/api/registry/v1/accounts": {
    owners: ["owner@example.com"], configured_operators: [], login_sync: "not_configured",
    accounts: [
      { email: "analyst.with.a.rather.long.address@example-company.co.id", kind: "admin", privilege: "viewer", status: "active", note: "read only", created_by: "owner@example.com", created_at: "2026-11-07T09:00:00Z", updated_by: "owner@example.com", updated_at: "2026-11-07T09:00:00Z" },
      { email: "trader@example.com", kind: "user", privilege: null, status: "disabled", note: null, created_by: "owner@example.com", created_at: "2026-11-07T09:00:00Z", updated_by: "owner@example.com", updated_at: "2026-11-07T09:05:00Z" },
    ],
  },
  // Owner 2026-11-16: the deploy-time identity lists' source (Users page).
  "/api/registry/v1/identities": { schema: "identity-source.v1", migrated: true,
    source: { status: "owner", operator_emails: ["owner@example.com", "second.owner.with.a.long.address@example-company.co.id"], approver_emails: ["owner@example.com", "second.owner.with.a.long.address@example-company.co.id"], revision: 3, updated_by: "owner@example.com", updated_at: "2026-11-16T09:00:00Z" },
    in_effect: { uses: "identity_table", detail: "Each unit's next native deploy writes these lists (the CI service token's Client ID first in the operator list)." },
    running_here: { approver_emails: ["owner@example.com"] }, limits: { max_emails: 20 },
    history: [{ event_type: "identity_source.changed", actor: "owner@example.com", created_at: "2026-11-16T09:00:00Z", revision: 3, emails: ["owner@example.com", "second.owner.with.a.long.address@example-company.co.id"] },
      { event_type: "identity_source.seeded", actor: "agent:deployment-orchestrator", created_at: "2026-11-16T03:10:00Z", revision: 1, emails: ["owner@example.com"] }] },
  "/api/kernel/v1/consensus": { mode: "shadow", stats_24h: {}, proposals: [] },
  "/api/forge/v1/forge/status": { configured: true, source: "https://github.com/cryptophys-adm/cryptophys-cloud-platform", repo: { name: "platform", default_branch: "main", last_push_at: null }, head: { sha: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", title: "fix(forge): read Artifacts commit metadata defensively (#215)", author: "cryptophys-adm", date: "2026-11-08T05:18:00.000Z" } },
  "/api/forge/v1/forge/checks": { parity: { target: 20, consecutive: 1, compared: 2, disagreements: ["8588e21c0ffee0000000000000000000000000000"] }, checks: [
    { commit: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", status: "passed", runner: "forge-runner/1", files: 44, pass: 339, fail: 0, skip: 0, failures: [], started_at: "2026-11-08T09:34:00.000Z", finished_at: "2026-11-08T09:34:43.000Z", duration_ms: 43000, bundles: { workers: 11, failed: 0 }, guard_status: "clean", typecheck: { status: "failed", errors: 12, build_id: "b-1" }, github: "success", agrees: true },
    { commit: "8588e21c0ffee0000000000000000000000000000", status: "failed", runner: "forge-runner/1", files: 43, pass: 321, fail: 1, skip: 0, failures: ["home-tp025.test.ts :: TP-025 Home Worker Wrangler dry-run bundle: child_process is not available in the Forge runner, which is a very long line that has to wrap on a phone"], started_at: "2026-11-08T09:19:49.000Z", finished_at: "2026-11-08T09:20:33.000Z", duration_ms: 43287, github: "success", agrees: false },
  ] },
  "/api/forge/v1/forge/changes": { parity: { target: 10, consecutive: 1, compared: 1, late: 1, disagreements: [] }, changes: [
    { cr_id: "fg-claude-work-repo-push-with-a-rather-long-branch-name-x9", source: "forge", repo: "platform-work", blocked_reason: null, number: 0, branch: "claude/work-repo-push-with-a-rather-long-branch-name-x9", source_branch: "claude/work-repo-push-with-a-rather-long-branch-name-x9", title: "forge: a branch pushed to platform-work instead of a pull request", author: "Claude", head_sha: "4f1e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6", base_sha: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", github_ci: null, status: "open", changed_paths: ["A workers/forge/src/work-repo.ts"], critical: [], check: { status: "passed", pass: 551, fail: 0, guard_status: "clean", typecheck: { status: "not_configured", errors: null, build_id: null, console_build: null }, ready: false }, verdict: "pending", reasons: ["no type-check source for this head: change requests pushed to platform-work have none yet (ADR-0012 §5j)"], merge_sha: null, agrees: null, created_at: "2026-11-12T07:00:00.000Z", updated_at: "2026-11-12T07:05:00.000Z", outcome_at: null },
    { cr_id: "fg-agent-stale", source: "forge", repo: "platform-work", blocked_reason: "not_based_on_main", number: 0, branch: "agent/stale", source_branch: "agent/stale", title: "agent: work on an old main", author: "pi", head_sha: "5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b", base_sha: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", github_ci: null, status: "open", changed_paths: [], critical: [], check: null, verdict: "blocked", reasons: ["not_based_on_main: the head does not contain canonical main; merge or rebase main into the branch and push again"], merge_sha: null, agrees: null, created_at: "2026-11-12T06:00:00.000Z", updated_at: "2026-11-12T06:05:00.000Z", outcome_at: null },
    { cr_id: "gh-247", source: "github", repo: "platform", blocked_reason: null, number: 247, branch: "cr/247", source_branch: "claude/gracious-brown-tkc4e8", title: "forge: change requests in shadow, with a title long enough to wrap on a phone screen", author: "cryptophys-adm", head_sha: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", base_sha: "8588e21c0ffee0000000000000000000000000000", github_ci: "success", status: "open", changed_paths: ["A workers/forge/src/changes.ts", "M architecture/adr/0012-github-independence.md"], critical: ["adr_0009_0012: architecture/adr/0012-github-independence.md"], check: { status: "passed", pass: 390, fail: 0, guard_status: "clean", typecheck: { status: "passed", errors: 0, build_id: "b", console_build: "passed" }, ready: true }, verdict: "needs_owner", reasons: ["adr_0009_0012: architecture/adr/0012-github-independence.md"], merge_sha: null, agrees: null, created_at: "2026-11-09T07:00:00.000Z", updated_at: "2026-11-09T07:05:00.000Z", outcome_at: null },
    { cr_id: "gh-246", source: "github", repo: "platform", blocked_reason: null, number: 246, branch: "cr/246", source_branch: "claude/gracious-brown-tkc4e8", title: "recovery: retire superseded drafts", author: "cryptophys-adm", head_sha: "bcd30c5b4e45f0921ae9fcbc3ccaee8c22a2e9f8", base_sha: "188b6bb31ed1a17cdaec44ea6180da087395e973", github_ci: "success", status: "merged", changed_paths: ["A workers/recovery-manager/src/superseded.ts"], critical: [], check: null, verdict: "would_merge", reasons: [], merge_sha: "b6979583cb906646513a922cd854a17e92e54d94", agrees: true, created_at: "2026-11-09T06:00:00.000Z", updated_at: "2026-11-09T06:10:00.000Z", outcome_at: "2026-11-09T06:10:00.000Z" },
  ] },
  "/api/forge/v1/forge/deploy-plans": { parity: { target: 10, consecutive: 2, compared: 3, disagreements: ["5bc3c94b14d1"] }, plans: [
    { main_sha: "9a6a31f2ae8af6ca4a57ddc976787ecbc63d7dde", forge_units: ["control-plane"], forge_skipped: [{ unit: "forge", reason: "control_plane_migration_first" }], forge_at: "2026-11-09T07:19:00.000Z", github_units: ["control-plane"], github_skipped: [], github_at: "2026-11-09T07:20:00.000Z", agrees: true },
    { main_sha: "188b6bb31ed1a17cdaec44ea6180da087395e973", forge_units: [], forge_skipped: [], forge_at: "2026-11-09T06:19:00.000Z", github_units: null, github_skipped: null, github_at: null, agrees: null },
  ] },
  "/api/forge/v1/forge/census": { census: [{ main_sha: "6872844" + "0".repeat(33), status: "changes", organs: 12, agents: 10, engines: 9, voters: 9, taken_at: "2026-11-09T12:04:00.000Z",
    findings: [{ kind: "unregistered_agent", subject: "forge-steward", detail: "agent forge-steward on cryptophys-forge is in the DNA but not registered (asks for a council seat), which is a long line that wraps on a phone" }],
    genome: [{ service: "cryptophys-platform-api", kind: "service", agents: [{ id: "platform-api", display_name: "Platform API AI Agent", capabilities: ["audit.verify", "memory.recall", "platform.observe", "reports.publish"], tier_max: 1, voter: true }], engines: ["summarize_platform_overview"] }] }] },
  "/api/forge/v1/forge/build-usage": { usage: { schema: "build-usage.v1", month: "2026-11", month_start: "2026-11-01T00:00:00.000Z", budget_minutes: 3000, included_minutes: { free: 3000, paid: 6000 }, warn_ratio: 0.8,
    minutes: 412, builds: 214, unmeasured_builds: 1, avg_minutes: 1.9, projected_minutes: 1030, status: "ok",
    by_worker: [{ worker: "cryptophys-forge-typecheck", builds: 120, minutes: 240, unmeasured: 0 }, { worker: "cryptophys-forge-typecheck-cr", builds: 90, minutes: 166, unmeasured: 1 }, { worker: "cryptophys-aether", builds: 4, minutes: 6, unmeasured: 0 }],
    by_day: [{ day: "2026-11-12", builds: 20, minutes: 41 }], last_collection: { collected_at: "2026-11-12T09:04:00.000Z", outcome: "collected", workers: 3, builds_seen: 60, builds_new: 4, error: null }, observed_at: "2026-11-12T09:10:00.000Z" },
    builds: [{ build_uuid: "b-1", worker: "cryptophys-forge-typecheck-cr", branch: "cr/299", commit_sha: "b4766dc8f33efc2d8eab859314a8e2280ce6f5bf", outcome: "success", status: "stopped", created_on: "2026-11-12T07:47:50.000Z", stopped_on: "2026-11-12T07:49:40.000Z", duration_s: 104, billed_minutes: 2, queued_s: 3 },
      { build_uuid: "b-2", worker: "cryptophys-forge-typecheck", branch: "main", commit_sha: null, outcome: null, status: "stopped", created_on: "2026-11-12T08:10:00.000Z", stopped_on: null, duration_s: null, billed_minutes: null, queued_s: null }] },
  "/api/forge/v1/forge/dependency-audit": { audit: { schema: "dependency-audit.v1", status: "action_needed", stale: false,
    latest_run: { run_id: "dep_3dbbead07e50_1", main_sha: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", ran_at: "2026-11-12T09:19:00.000Z", status: "failed", lockfiles: 0, packages: 0, advisories: 0, critical: 0, high: 0, moderate: 0, low: 0, info: 0, error: "advisories_http_503" },
    last_ok_run: { run_id: "dep_8588e21c0ffe_1", main_sha: "8588e21c0ffee0000000000000000000000000000", ran_at: "2026-11-11T09:19:00.000Z", status: "ok", lockfiles: 4, packages: 327, advisories: 2, critical: 0, high: 1, moderate: 1, low: 0, info: 0, error: null },
    findings: [
      { package: "@scope/a-package-with-a-rather-long-name", version: "1.2.3", advisory_id: "1100001", severity: "high", title: "Prototype pollution in a long advisory title that has to wrap on a phone screen", url: "https://github.com/advisories/GHSA-xxxx-xxxx-xxxx", vulnerable_versions: ">=1.0.0 <1.2.4", lockfiles: ["workers/console/ui/package-lock.json"], runtime: true },
      { package: "esbuild", version: "0.20.0", advisory_id: "1100002", severity: "moderate", title: "Dev server accepts cross-origin requests", url: null, vulnerable_versions: "<=0.24.2", lockfiles: ["workers/control-plane-shared/package-lock.json"], runtime: false },
    ], runtime_high_ids: ["1100001"], observed_at: "2026-11-12T09:20:00.000Z" } },
  "/api/forge/v1/forge/git-backup": { backup: { schema: "git-backup.v1", status: "failing", stale: false, retained_bundles: 12, retained_days: 30, stale_after_hours: 48,
    latest_run: { run_id: "gbk_3dbbead07e50_2", main_sha: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", day: "2026-11-12", ran_at: "2026-11-12T09:19:00.000Z", status: "failed", r2_key: null, bundle_sha256: null, bundle_bytes: null, pack_bytes: null, pack_sha1: null, pack_version: null, objects: null, refs: null, error: "discovery_failed:discovery_http_401, a long reason that has to wrap on a phone screen without scrolling", pruned_at: null },
    last_ok_run: { run_id: "gbk_8588e21c0ffe_1", main_sha: "8588e21c0ffee0000000000000000000000000000", day: "2026-11-12", ran_at: "2026-11-12T00:04:00.000Z", status: "ok", r2_key: "git-backups/platform/2026-11-12-8588e21c0ffee0000000000000000000000000000.bundle", bundle_sha256: "5f1c0de2b7a94e3c8d6f0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f", bundle_bytes: 2412345, pack_bytes: 2391000, pack_sha1: "c0ffee1234567890abcdef1234567890abcdef12", pack_version: 2, objects: 5114, refs: 41, error: null, pruned_at: null, ref_list: [{ name: "refs/heads/main", sha: "8588e21c0ffee0000000000000000000000000000" }] },
    runs: [
      { run_id: "gbk_3dbbead07e50_2", main_sha: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", day: "2026-11-12", ran_at: "2026-11-12T09:19:00.000Z", status: "failed", r2_key: null, bundle_sha256: null, bundle_bytes: null, pack_bytes: null, pack_sha1: null, pack_version: null, objects: null, refs: null, error: "discovery_failed:discovery_http_401", pruned_at: null },
      { run_id: "gbk_8588e21c0ffe_1", main_sha: "8588e21c0ffee0000000000000000000000000000", day: "2026-11-12", ran_at: "2026-11-12T00:04:00.000Z", status: "ok", r2_key: "git-backups/platform/2026-11-12-8588e21c0ffee0000000000000000000000000000.bundle", bundle_sha256: "5f1c0de2b7a94e3c8d6f0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f", bundle_bytes: 2412345, pack_bytes: 2391000, pack_sha1: "c0ffee1234567890abcdef1234567890abcdef12", pack_version: 2, objects: 5114, refs: 41, error: null, pruned_at: null },
    ], verify: { run_id: "gbk_8588e21c0ffe_1", r2_key: "git-backups/platform/2026-11-12-8588e21c0ffee0000000000000000000000000000.bundle", main_sha: "8588e21c0ffee0000000000000000000000000000", day: "2026-11-12", verified_at: "2026-11-12T00:04:30.000Z", verify_status: "verified",
      details: { bundle_version: 2, pack_version: 2, objects: 5114, deltas: 3120, pack_sha1: "c0ffee1234567890abcdef1234567890abcdef12", refs: 41, reachable: 5098, commits: 360, trees: 2100, blobs: 2638, tags: 0, bundle_bytes: 2412345, duration_ms: 812 } },
    observed_at: "2026-11-12T09:20:00.000Z" } },
  "/api/forge/v1/forge/commits": { commits: [{ sha: "3dbbead07e50e78fedd94db712f38a0f7eb0cdb4", title: "fix(forge): read Artifacts commit metadata defensively (#215)", author: "cryptophys-adm", date: "2026-11-08T05:18:00.000Z" }] },
  "/api/kernel/v1/notices": { email: "not_configured", notices: [
    { topic: "owner_attention", channel: "owner", active: true, fingerprint: "f", title: "3 item(s) wait for your approval", link: "https://nexus.cryptophys.work/console/#/owner", lines: ["Recovery plan for Cerebrum Console (by agent:supervisor)", "Critical action: admit forge-steward to the council (proposed by supervisor)", "Knowledge proposal k-param-prophet-r37-statemaxage-16@1 (param candidate, by aether-calibrator)"] },
    { topic: "drift", channel: "console", active: true, fingerprint: "d", title: "Drift in production: 1 service(s)", link: "https://nexus.cryptophys.work/console/#/infrastructure", lines: ["Policy Engine: the running version differs from the expected version (expected 7eaf570a4ed5, running c5b73b4c3711)"] },
  ], owner_channel_topics: ["owner_attention", "critical_reports", "production_unhandled"] },
  // PF3: latest_verdict per proposal (XAUUSD's shadow verdict) and verdicts.pending_tested, the pending ones whose latest verdict is terminal.
  "/api/kernel/v1/knowledge": { counts: { pending: 4 }, verdicts: { pending_tested: 1 }, proposals: [{ proposal_id: "knw_00000000-0000-4000-8000-000000000000", proposer_agent_id: "aether-curator", item_id: "k-prophet-trap", item_version: 1, kind: "caution", content_sha256: "0".repeat(64), status: "pending", decided_by: null, reason: null, created_at: "2026-11-07T12:00:00.000Z", decided_at: null,
    latest_verdict: { verdict: "not_better", terminal: true, reason: "The treated arm did not beat the control arm over the window.", evidence: { arm: "treat", window_end: "2026-11-23T00:00:00.000Z", rows: 140, scored: 35, treat_hits: 9, control_hits: 26, p_holm: 0.82 }, created_at: "2026-11-23T01:00:00.000Z" }, item: { text: "Its bearish lean was wrong in 11 of 14 such bars.", audience: { agents: ["prophet"], charts: ["60"] }, evidence: { bars: 14, wrong: 11 }, provenance: { card_ids: [] } } },
  { proposal_id: "knw_00000000-0000-4000-8000-000000000001", proposer_agent_id: "aether-calibrator", item_id: "k-param-prophet-r37-statemaxage-16", item_version: 1, kind: "param_candidate", content_sha256: "1".repeat(64), status: "pending", decided_by: null, reason: null, created_at: "2026-11-07T12:00:00.000Z", decided_at: null, item: { text: "Test the Prophet R37 latch at 16 bars in shadow.", audience: { agents: ["prophet"], charts: ["60"] }, evidence: { episodes: 3 }, params: { family: "prophet_r37", values: { stateMaxAge: 16 } }, provenance: { card_ids: [] } }, latest_verdict: null },
  { proposal_id: "knw_00000000-0000-4000-8000-000000000002", proposer_agent_id: "aether-curator", item_id: "k-r37-funnel-calibration", item_version: 2, kind: "role_reminder", content_sha256: "2".repeat(64), status: "pending", decided_by: null, reason: null, created_at: "2026-11-20T12:00:00.000Z", decided_at: null,
    latest_verdict: { verdict: "collecting", terminal: false, reason: "Still collecting shadow rows for the arm.", evidence: { rows: 120 }, created_at: "2026-11-23T02:00:00.000Z" },
    item: { text: "The r37 funnel agent spoke of calibration in 13% of its rooms.", audience: { agents: ["r37_funnel"], charts: [] }, evidence: { rooms: 168 }, provenance: { card_ids: [] } } },
  { proposal_id: "knw_00000000-0000-4000-8000-000000000003", proposer_agent_id: "aether-curator", item_id: "k-gmi-asia-trap", item_version: 1, kind: "caution", content_sha256: "3".repeat(64), status: "pending", decided_by: null, reason: null, created_at: "2026-11-21T12:00:00.000Z", decided_at: null,
    latest_verdict: { verdict: "not_tested", terminal: false, reason: "The arm does not run on this chart yet.", evidence: {}, created_at: "2026-11-23T03:00:00.000Z" },
    item: { text: "Its lean was wrong in 10 of 13 such bars.", audience: { agents: ["gmi"], charts: ["15"] }, evidence: { wrong: 10 }, provenance: { card_ids: [] } } }] },
  "/api/orchestrator/v1/deployments": {
    active: {
      requests: [{ request_id: "dep_1", service_id: "cryptophys-platform-api", version: "e0bd92815ac9cbae7481e14e1798238068e4b2a9", status: "running", requested_by: "consensus:cns_1", origin: "consensus", workflow: "deploy-platform-api.yml", proposal_id: "cns_1", run_url: null, note: null, created_at: "2026-11-08T14:02:00.000Z", updated_at: "2026-11-08T14:02:05.000Z" }],
      proposals: [{ proposal_id: "cns_2", action: "deploy_commit", target: "cryptophys-deployment-orchestrator-with-a-long-name", class: "routine", status: "executing", approvals: 9, eligible: 9, created_at: "2026-11-08T14:01:00.000Z", decided_at: "2026-11-08T14:01:30.000Z" }],
    },
    requests: [{ request_id: "dep_0", service_id: "cryptophys-platform-api", version: "6fafa095ce3eea19679398a3b2bfb6e596270f7b", status: "failed", requested_by: "edecae24a56f7a12c78455585f23e707.access", origin: "deploy workflow", workflow: "deploy-platform-api.yml", proposal_id: null, run_url: "https://github.com/cryptophys-adm/cryptophys-cloud-platform/actions/runs/1", note: "stale: no workflow run finished within 3 hours", created_at: "2026-11-08T10:00:00.000Z", updated_at: "2026-11-08T13:00:00.000Z" }],
    deploys: [{ service_id: "cryptophys-deployment-orchestrator", version: "e0bd92815ac9", previous: "6fafa095ce3e", origin: "deploy workflow", actor: "edecae24a56f7a12c78455585f23e707.access", at: "2026-11-08T14:24:17.000Z" },
      { service_id: "cryptophys-platform-api", version: "d4c3b2a1f0e9", previous: "6fafa095ce3e", origin: "native deploy", actor: "native-deploy:dep_2", at: "2026-11-08T14:10:00.000Z" }],
    generated_at: "2026-11-08T14:30:00.000Z",
  },
  "/api/kernel/v1/consensus/report": { window_days: 7, total: 0, scored: 0, agree: 0, false_positive: 0, false_negative: 0, pending: 0, agreement_rate: null, by_action: {}, items: [] },
};
// Visual hardening 2026-11-09: realistic volumes so the charts and scrollable tables render with data
// (timestamps relative to now, deterministic otherwise).
const NOW = Date.now();
const at = (min) => new Date(NOW - min * 60_000).toISOString();
const SVC = ["platform-api", "deployment-orchestrator", "platform-registry", "policy-engine", "drift-detector", "audit-ledger", "recovery-manager", "ai-kernel", "forge", "console", "home"].map((s) => `cryptophys-${s}`);
const STATUSES = ["executed", "shadow_passed", "shadow_blocked", "rejected", "failed", "pending_owner", "expired"];
const ACTIONS = ["deploy_commit", "observe_drift", "suspend_agent", "register_agent", "admit_voter", "rollback_worker_version"];
Object.assign(MOCK, {
  "/api/platform/v1/overview": { overview: { observed_at: at(1), agents_enabled: true,
    services: SVC.map((s, i) => ({ service_id: s, drifted: i === 3 || i === 9, persistent: i === 9, observed_at: at(i * 40), last_seen_at: at(i) })),
    open_agent_plans: [{ plan_id: "plan_00000000-0000-0000-0000-000000000000", service_id: SVC[9], status: "draft", created_at: at(40) }],
    agent_reports_24h: { counts: { critical: 1, warning: 4, info: 31, critical_acknowledged: 1 }, latest_attention: [
      { report_id: "r1", agent_id: "auditor", kind: "audit_digest", severity: "critical", subject: "Audit chain verified; 3 denied syscalls by platform-api in one hour, which is a long subject that wraps", created_at: at(30) },
      { report_id: "r2", agent_id: "supervisor", kind: "platform_digest", severity: "warning", subject: "Console drifts persistently", created_at: at(70) }] },
    xauusd_latest: { decision: "HOLD", confidence: 0.61, candle_key: "XAUUSD:60:2026-11-09T12:00", decided_at: at(20), reported_at: at(19) },
    trading_organ_health: { report_id: "rpt_toh", reported_at: at(19), observed_at: at(19), bar_minutes: 60, stale: false, metrics: [
      { metric: "decisions_24h", value: 24, baseline_7d: 23.8, z: 0.4 }, { metric: "share_buy_24h", value: 0.25, baseline_7d: 0.2, z: 1.1 },
      { metric: "share_sell_24h", value: 0.125, baseline_7d: null, z: null }, { metric: "share_wait_24h", value: 0.625, baseline_7d: 0.7, z: -2.3 },
      { metric: "share_no_trade_24h", value: 0, baseline_7d: 0, z: 0 }, { metric: "latest_decision_age_bars", value: 0.37, baseline_7d: 0.4, z: -0.2 },
      { metric: "flips_24h", value: 4, baseline_7d: 0.6, z: 3.4 }, { metric: "confidence_mean_24h", value: 0.512, baseline_7d: null, z: null },
      { metric: "confidence_p50_24h", value: 0.5, baseline_7d: null, z: null }, { metric: "confidence_min_24h", value: null, baseline_7d: null, z: null },
      { metric: "confidence_max_24h", value: 0.9, baseline_7d: null, z: null },
      { metric: "hit_rate_7d", value: null, baseline_7d: null, z: null, status: "no_scored_data", n_directional: 0, hit: 0, miss: 0, wait_accuracy: null, subject: "engine:15", as_of: at(19) },
      { metric: "hit_rate_30d", value: 0.583, baseline_7d: 0.57, z: 0.3, status: "ok", n_directional: 12, hit: 7, miss: 5, wait_accuracy: 0.8, subject: "engine:15", as_of: at(19) },
      { metric: "staleness_incidents_24h", value: 0, baseline_7d: 0.1, z: -0.3 }, { metric: "staleness_incidents_7d", value: 1, baseline_7d: 1, z: 0 }] } } },
  "/api/kernel/v1/consensus": { mode: "deploy", stats_24h: { executed: 6, shadow_passed: 3, shadow_blocked: 2, rejected: 1, failed: 1, pending_owner: 1, expired: 1 },
    proposals: Array.from({ length: 60 }, (_, i) => ({ proposal_id: `cns_${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`, proposer_agent_id: "supervisor",
      action: ACTIONS[i % ACTIONS.length], target: i % 6 === 3 ? "forge-steward" : SVC[i % SVC.length], class: i % 6 === 4 ? "critical" : "routine",
      status: STATUSES[i % STATUSES.length], approvals: 6 + (i % 3), rejections: i % 3 === 2 ? 1 : 0, eligible: 8, passed: i % 7 < 3, policy_decision: i % 7 === 2 ? "deny" : "allow",
      created_at: at(i * 37), evidence: { policy_reason: i % 7 === 2 ? "failed: target_rate_limit" : "all policy checks passed" } })) },
  "/api/kernel/v1/agents": { agents_enabled: true, agents: [
    ...["supervisor", "signal-analyst", "auditor"].map((id) => ({ agent_id: id, display_name: id, host_worker: "cryptophys-ai-kernel", tier_max: id === "supervisor" ? 1 : 1, status: "enabled", capabilities: ["platform.observe", "reports.publish"] })),
    ...SVC.slice(0, 7).map((s) => ({ agent_id: s.replace("cryptophys-", ""), display_name: `${s} AI Agent`, host_worker: s, tier_max: 1, status: "enabled", capabilities: ["platform.observe", "memory.recall"] })),
    ...Array.from({ length: 21 }, (_, i) => ({ agent_id: `xauusd-agent-${i}`, display_name: `XAUUSD agent ${i}`, host_worker: i < 7 ? "xauusd-chain" : "xauusd-hud", tier_max: i % 5 === 0 ? 0 : 1, status: i === 4 ? "suspended" : "enabled", status_reason: i === 4 ? "5 failures in 1 h" : null, capabilities: ["signals.observe"] })),
  ] },
  "/api/kernel/v1/reports": { reports: Array.from({ length: 40 }, (_, i) => ({ report_id: `rep_${i}`, agent_id: ["auditor", "supervisor", "signal-analyst", "platform-api"][i % 4], kind: ["audit_digest", "platform_digest", "xauusd_digest", "platform_digest"][i % 4],
    severity: i % 13 === 0 ? "critical" : i % 4 === 1 ? "warning" : "info", subject: `Digest ${i}: everything nominal except a long sentence that must wrap inside the table cell`, ai_status: i % 5 ? "ok" : "unavailable",
    body: { decision: ["BUY", "SELL", "HOLD"][i % 3], confidence: 0.5 + (i % 5) / 10 }, created_at: at(i * 23),
    // ADR-0009 amendment 2026-11-13: one critical report acknowledged by an approver, the others open.
    acknowledgement: i === 13 ? { acknowledged_by: "owner@example.com", reason: "Cause fixed and live; production unchanged by the failed deploy.", acknowledged_at: at(i * 23 - 5) } : null })) },
  "/api/audit/v1/events": { events: Array.from({ length: 120 }, (_, i) => ({ event_id: `evt_${i}`, event_type: ["consensus.tallied", "consensus.executed", "agent.syscall", "deployment.dispatched", "forge.check", "drift.observed", "policy.decided", "recovery.plan_created", "account.updated"][i % 9],
    actor: i % 4 ? "agent:supervisor" : "owner@example.com", subject: SVC[i % SVC.length], outcome: i % 11 ? "succeeded" : "failed", event_hash: "ab".repeat(32), created_at: at(i * 9) })) },
  "/api/policy/v1/decisions": { decisions: Array.from({ length: 80 }, (_, i) => ({ decision_id: `dec_${i}`, subject: "agent:supervisor", action: ["consensus.execute", "agent.syscall", "deploy", "registry.update"][i % 4],
    resource: `deploy_commit:${SVC[i % SVC.length]}`, decision: i % 6 ? "allow" : "deny", reason: i % 6 ? "all policy checks passed" : "failed: target_rate_limit, platform_daily_limit", created_at: at(i * 14) })) },
  "/api/registry/v1/services": { services: SVC.map((s, i) => ({ service_id: s, display_name: s.replace("cryptophys-", ""), status: i === 10 ? "disabled" : i === 3 || i === 9 ? "degraded" : "healthy", desired_version: "7eaf570a4ed5",
    observed_version: i === 10 || i === 9 ? null : i === 3 ? "c5b73b4c3711" : "7eaf570a4ed5", updated_at: at(i * 3), metadata: { owner: "cryptophys-adm" } })) },
  // GET /v1/drift as the Drift Detector serves it: the latest recorded state per service (written on change) and
  // last_seen_at, the heartbeat. SVC[9] runs an untagged version (a dashboard change since its last deploy).
  "/api/drift/v1/drift": { services: SVC.slice(0, 10).map((s, i) => ({ service_id: s, observation_id: `obs_${i}`, drifted: i === 3 || i === 9, streak: i === 9 ? 1 : 2, observed_at: at(i * 60 + 300), last_seen_at: at(i * 3),
    evidence: { run_id: `drift_${i}`, trigger: "scheduled", reasons: i === 3 ? ["version_mismatch"] : i === 9 ? ["observed_version_unavailable"] : [], desired_version: "7eaf570a4ed5" } })) },
  "/api/drift/v1/drift/cryptophys-platform-api": { service_id: "cryptophys-platform-api", observations: [
    { observation_id: "obs_0", drifted: false, streak: 2, observed_at: at(300), evidence: { reasons: [] } },
    { observation_id: "obs_0b", drifted: true, streak: 2, observed_at: at(420), evidence: { reasons: ["version_mismatch"] } }] },
  "/api/recovery/v1/plans": { plans: Array.from({ length: 14 }, (_, i) => ({ plan_id: `plan_${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`, service_id: SVC[i % 5], title: `Recover ${SVC[i % 5]} from version mismatch`, status: ["draft", "approved", "executing", "completed", "failed", "disabled"][i % 6], created_by: "agent:supervisor", created_at: at(i * 90), steps: [{}, {}] })) },
});
{
  const ids = MOCK["/api/kernel/v1/agents"].agents;
  const caps = ["platform.observe", "consensus.propose", "reports.publish", "memory.recall", "signals.observe"];
  const activity = Array.from({ length: 140 }, (_, i) => ({ agent_id: ids[(i * 7) % ids.length].agent_id, capability: caps[i % caps.length], tier: 1, outcome: i % 13 === 0 ? "denied" : i % 29 === 0 ? "failed" : "succeeded", created_at: at(i * 9) }));
  MOCK["/api/kernel/v1/mesh"] = { observed_at: at(0), window: { hours: 24 },
    agents: ids.map((a, i) => ({ agent_id: a.agent_id, display_name: a.display_name, host_worker: a.host_worker, tier_max: a.tier_max, status: a.status, voter: i < 10,
      actions_24h: activity.filter((x) => x.agent_id === a.agent_id).length, last_action_at: i % 5 === 4 ? null : at(i * 11), last_capability: caps[i % caps.length], last_outcome: "succeeded",
      votes_24h: i < 10 ? 14 : 0, last_vote_at: i < 10 ? at(8) : null, reports_24h: i % 3, last_report_at: i % 3 ? at(i * 20) : null,
      last_seen_at: i % 5 === 4 ? null : at(i * 11), liveness: a.status !== "enabled" ? "suspended" : i % 5 === 4 ? "idle" : i * 11 <= 60 ? "active" : "recent" })),
    activity: activity.slice(0, 60), activity_24h: activity,
    census: Array.from({ length: 8 }, (_, i) => ({ main_sha: `${i}`.repeat(40), status: i === 2 ? "changes" : "consistent", organs: 12, agents: 10, engines: 9, voters: 9, taken_at: at(i * 45),
      findings: i === 2 ? [{ kind: "unregistered_engine", subject: "cryptophys-forge:summarize_checks", detail: "declared in the DNA, not in the engines table" }] : [] })),
    registrations: [{ proposal_id: "cns_00000000-0000-4000-8000-00000000r001", action: "register_engine", target: "cryptophys-forge", class: "routine", status: "executed", approvals: 8, rejections: 0, eligible: 8, created_at: at(95), decided_at: at(94), outcome: { executed: true } }],
    engines: [{ service_id: "cryptophys-ai-kernel", task: "draft_audit_digest", status: "enabled", registered_by: "migration:0041", updated_at: at(900) }],
    protocol: ["Self-awareness: the Forge takes a census of DNA versus the live registries on each main commit.", "Self-registration: a census finding makes the Supervisor propose its registration; the council votes.", "No finding means there is nothing to register."] };
}
MOCK["/api/kernel/v1/metabolism"] = {
  live: { source: "cryptophys-digital-metabolism", observed_at: at(1), market_status: "open", power_mode: "homeostasis", power_mode_override: "none", auto_adaptation_enabled: true,
    treasury_reserve_usd: 500, runway_days: 3333.3, infra_burn_cost_24h: 0.15, trading_net_pnl_24h: -12.5, metabolic_ratio: -83.33 },
  cycles: Array.from({ length: 60 }, (_, i) => ({ cycle_id: `mtb_${i}`, evaluated_at: at(i * 15), market_status: i > 40 ? "closed" : "open", trading_net_pnl_24h: i % 7 - 3, infra_burn_cost_24h: 0.15,
    metabolic_ratio: 1.2, treasury_reserve_usd: 500, runway_days: 3333.3, power_mode: i > 40 ? "survival" : "homeostasis", mode_reason: i > 40 ? "market closed (weekend): entering survival hibernation to conserve AI tokens and compute" : "baseline homeostasis: balanced operational state" })),
  ledger: [{ entry_id: "trz_seed", entry_type: "capital_injection", source: "genesis:runway_buffer", amount_usd: 500, balance_after_usd: 500, created_at: at(700) }],
  burn_14d: SVC.slice(0, 6).map((s, i) => ({ service_id: s, cost_usd: 0.5 + i * 0.3, requests: 1000 * (i + 1), ai_neurons: 10 })),
  mode_changes: [{ actor: "agent:supervisor", mode: "survival", previous_mode: "homeostasis", reason: "market closed (weekend)", at: at(615) }],
  rules: ["Survival throttles only AI spending; it never blocks consensus.", "Growth applies only with the owner's override.", "Read only: no orders, no funds."],
  // Owner 2026-11-14: learning observed, never blocked; its cost is not measured per call (null).
  learning: { capabilities: ["memory.remember", "knowledge.propose"], last_hour: [{ agent_id: "auditor", capability: "memory.remember", count: 3 }, { agent_id: "aether-curator", capability: "knowledge.propose", count: 2 }],
    ai_requests_today: 17, ai_requests_today_all: 64, cost_usd_month: null, cost_source: "not measured: Workers AI reports neurons per account and model, not per call", budget_usd_month: 30 },
};
MOCK["/api/aether/v1/overview"] = { service: "cryptophys-aether", generated_at: at(1),
  canon: { version: "canon-v1", content_sha256: "a".repeat(64), files: 4, kb_version: 4, kb_content_sha256: "b".repeat(64),
    file_list: ["canon/doctrine.json", "canon/roles.json", "canon/definitions.json", "canon/indicator/kb-v4.json"].map((p, i) => ({ path: p, sha256: String(i).repeat(64) })),
    kb: { version: 4, status: "derived_from_pine_ssot", sections: ["input_lanes", "field_dictionary", "decision_policy", "analysis_requirements", "limitations", "news_policy", "provenance"], input_lanes: ["tradingview_webhook", "local_computation"] },
    roles: Array.from({ length: 12 }, (_, i) => ({ id: `agent_${i}`, name: `Agent ${i}`, kind: "engine", family: ["structure", "trend", "momentum"][i % 3] })),
    definitions: ["outcome_scoring", "stuck_states", "reputation", "shadow_promotion", "parity", "compliance_checks", "decision_card"],
    doctrine: [{ id: "execution_boundary", class: "constitutional", rule: "No Worker places an order or can read a broker credential.", since: "2026-10", updated: "2026-11-11", amended: null }, { id: "engine_thresholds", class: "operational", rule: "In the intraday mode the Decision Engine's BUY or SELL needs more than 50% of the witnesses' weight on its side.", since: "2026-11-11", amended: { amendment_id: "cns_2", action: "amend_doctrine", executed_at: at(200) } }] },
  knowledge: { counts: {}, items: [] },
  // The XAUUSD baseline model's report (owner 2026-11-13: the training module in Cerebrum).
  model: { model_id: "baseline@2026-11-13T01:03Z", generated_at: at(20), received_at: at(19), rows: 308,
    promotion: { status: "not_promoted", set: null, reason: "tight: long: 120 of 300 decisions; short: 118 of 300 decisions with a rather long explanation that wraps on a phone", since: null },
    gate: { min_n: 300, alpha: 0.05, min_auc: 0.55 },
    models: [{ id: "tight_long", walk_forward: { n: 86, skill: 0.0742, auc: 0.6984, picked: 3, picked_mean_r: 1.5, all_mean_r: -0.3314 }, prospective: { n: 120, skill: 0.03, p_value: 0.21, auc: 0.58, picked: 12, picked_mean_r: 0.4, all_mean_r: -0.1 }, top_features: ["time_hour_cos", "w_news_lean", "w_macro_drivers_lean", "x_10_year_yield_change_1d", "g_long_no_veto", "px_range_pos_20"] },
      { id: "wide_short", walk_forward: { n: 51, skill: -2.869, auc: 0.1111, picked: 0, picked_mean_r: null, all_mean_r: 1.2059 }, prospective: null, top_features: [] }],
    // The decision model (LightGBM, xauusd 196bd34): shadow only, prospective empty until its outcomes are labeled.
    gbm: { model_id: "gbm@2026-11-13T04:22Z", trained_at: at(170), rows: 317, features: 87, status: "ok", connected: false,
      models: [{ id: "tight_long", walk_forward: { n: 95, skill: 0.059, auc: 0.68, picked: 4, picked_mean_r: 1.1, all_mean_r: -0.3 }, prospective: null, top_features: ["time_hour_cos", "w_strategy_confidence"] },
        { id: "wide_long", walk_forward: { n: 40, skill: -3.1, auc: 0.07, picked: 0, picked_mean_r: null, all_mean_r: 1.4 }, prospective: null, top_features: [] }] },
    live_notes: [{ item_id: "k-role-chronos-matrix-calibration-talk", version: 1, status: "retired", agents: ["chronos_matrix"], chart: "60", promoted_at: at(3000), retired_at: at(60), reason: "worse live: 12 of 44 decided calls right since the promotion, against 50% in the test (p 0.002)" }] },
  sync: { version: "cryptophys.aether-sync.v1", overall: "warn", market_open: true, checks: { card_ingest: { status: "warn", age_minutes: 140, limit_minutes: 90 }, canon_index: { status: "ok" } } },
  weighting: [{ timeframe: "60", active: { id: "weighting@default" }, agents: [{ agent: "prophet", weight: 1.12 }, { agent: "gmi", weight: 0.94 }] }],
  doctrine: { version: "aether.canon.doctrine.v2", audited: "2026-11-11", applied: [{ amendment_id: "cns_1", rule: "omega_execution_gates", action: "amend_doctrine", executed_at: at(300) }],
    rules: [], retired: [{ id: "advisory_only", retired: "2026-11-11", superseded_by: "execution_boundary" }],
    council: { agent: "knowledge-council", schedule_utc: "daily 03:52", mode: "propose",
      last_session: { session_id: "kc_20261111-0352", held_at: at(240), mode: "propose", facts_at: at(250),
        review: [{ rule: "decision_engine_ssot", class: "operational", status: "in_sync" },
          { rule: "engine_thresholds", class: "operational", status: "propose", action: "amend_doctrine", drifts: [{ fact: "decision.min_rrr", doctrine: 1.5, observed: 1.2 }], seats: { aether: "agree", nexus: "agree" } },
          { rule: "omega_execution_gates", class: "operational", status: "observing", action: "amend_doctrine", drifts: [{ fact: "omega.max_spread_points", doctrine: 60, observed: 80 }], seats: { aether: "agree", omega: "observing" } },
          { rule: "parity_trust_only", class: "constitutional", status: "unreported", unreported: [{ fact: "parity.approval_candles", seat: "nexus" }] }],
        proposals: [{ rule: "engine_thresholds", action: "amend_doctrine", proposal_id: "cns_2", status: "executed" }] },
      proposals: [{ session_id: "kc_20261111-0352", rule_id: "engine_thresholds", action: "amend_doctrine", values: { "decision.min_rrr": 1.2 }, proposal_id: "cns_2", status: "executed", detail: null, created_at: at(240) }] },
    facts: { received_at: at(30), measured_at: at(30), seats: { nexus: { version_id: "ver-1", facts: 24 }, omega: { version_id: "ver-1", facts: 8 } } } },
  progress: {
    curation: { version: "cryptophys.aether-curation-progress.v1", schedule_utc: "daily 02:52", cards: 244,
      role_drift: { window_days: 7, cards: 244, span_days: 6, need: { span_days: 6, rooms: 20, rooms_with_break: 10, rate_pct_above: 5 }, ready: 0,
        agents: [{ agent: "prophet", rooms: 120, check: "calibration_talk", rooms_with_break: 4, rate_pct: 3, ready: false }, { agent: "moderator", rooms: 244, check: null, rooms_with_break: 0, rate_pct: 0, ready: false }] },
      caution: { window_days: 30, decisive_outcomes: 96, need: { decisive: 12, baseline_decisive: 12, alpha: 0.05 }, ready: 0,
        situations: [{ agent: "prophet", chart: "15", session: "london", decisive: 9, wrong_pct: 22, baseline_decisive: 30, baseline_wrong_pct: 17, ready: false }] },
      engine: { window_days: 30, need: { episodes: 3, cards: 10 }, ready: 0, families: [{ family: "prophet_r37", name: "Prophet", episodes: 1, cards: 4, longest_candles: 6, next_value: 16, ready: false }, { family: "gmi_v12_70", name: "GMI", episodes: 0, cards: 0, longest_candles: 0, next_value: 16, ready: false }] } },
    weighting: [{ timeframe: "15", mode: "auto", rooms: 216, window_days: 10, active: "weighting@default", candidates: 14, verdicts: { collecting: 14 }, discovery: { have: 116, need: 200 }, holdout: { have: 100, need: 100, complete: true }, received_at: at(20) },
      { timeframe: "60", mode: "auto", rooms: 59, window_days: 30, active: "weighting@default", candidates: 14, verdicts: { collecting: 14 }, discovery: { have: 0, need: 200 }, holdout: { have: 59, need: 100, complete: false }, received_at: at(30) }] } };
MOCK["/api/platform/v1/usage"] = { configured: true, observed_at: at(2), plan: "Workers Free", window: { from: "2026-11-04", to: "2026-11-10", resets: "00:00 UTC" },
  spend_summary: {
    billing_period: "Nov 2026",
    period_start: "2026-10-17",
    period_end: "2026-11-16",
    days_observed: 25,
    total_days: 31,
    total_cost: 2.61,
    projected_cost: 3.24,
    average_daily_cost: 0.10,
    currency: "USD",
  },
  billable_products: [
    { product: "Regular Twitch Neurons", category: "Workers AI", total_usage: "1,410,000 Neurons", billable_usage: "1,410,000 Neurons", usage_cost: 1.41 },
    { product: "Container Memory, per GiB-hr", category: "Compute", total_usage: "117 GiB-hr", billable_usage: "117 GiB-hr", usage_cost: 1.17 },
    { product: "Container Disk, per GB-hr", category: "Compute", total_usage: "30 GB-hr", billable_usage: "30 GB-hr", usage_cost: 0.03 },
  ],
  orchestrator_cost_intents: [
    { intent_id: "intent_throttle_ai_neurons", product: "Regular Twitch Neurons", cost_usd: 1.41, target_service: "cryptophys-ai-kernel", action: "throttle_ai_neurons", directive: "FREE_TIER_RESTRICTION: Cap daily AI neuron usage at 10,000 neurons/day." },
    { intent_id: "intent_reduce_container_memory", product: "Container Memory, per GiB-hr", cost_usd: 1.17, target_service: "compute-containers", action: "reduce_container_runtime", directive: "FREE_TIER_RESTRICTION: Curtail container idle runtime." },
  ],
  metrics: [
    { key: "workers_requests", label: "Workers requests", today: 41200, limit: 100000, unit: "requests", pct: 41.2, history: Array.from({ length: 7 }, (_, i) => ({ date: new Date(NOW - (6 - i) * 86400000).toISOString().slice(0, 10), value: 30000 + i * 2500 })) },
    { key: "d1_rows_read", label: "D1 rows read", today: 4300000, limit: 5000000, unit: "rows", pct: 86 },
    { key: "d1_rows_written", label: "D1 rows written", today: 12000, limit: 100000, unit: "rows", pct: 12 },
    { key: "ai_neurons", label: "Workers AI neurons", today: null, limit: 10000, unit: "neurons", pct: null, error: "unknown field totalNeurons on a long line that must wrap" },
    { key: "kv_reads", label: "KV reads", today: 0, limit: 100000, unit: "reads", pct: 0 },
    { key: "kv_writes", label: "KV writes", today: 0, limit: 1000, unit: "writes", pct: 0 },
  ],
  workers_today: SVC.map((s, i) => ({ script: s, requests: 9000 - i * 700 })), workers_errors_today: 4, source: "Cloudflare GraphQL Analytics & Billable Usage API" };
// Owner 2026-11-14: the Observer on the Organism page (GET /v1/observer; measured vitals, one labelled estimate).
MOCK["/api/platform/v1/observer"] = { schema: "observer.v1", observed_at: at(0), configured: true, available: true, cron: "27,57 * * * *",
  organs: SVC.slice(0, 6).map((s, i) => ({ worker: s, last_hour: at(60), measured: { requests: 1200 - i * 100, errors: i, error_rate: i / 1000, cpu_p99_ms: 3.5 + i, exceptions: i, exceeded_cpu: 0, exceeded_memory: 0 },
    series: Array.from({ length: 48 }, (_, h) => ({ hour: at(60 * (48 - h)), requests: 1000 + h, error_rate: h === 40 && i === 0 ? 0.3 : 0.002, cpu_p99_ms: 3 + (h % 5) })) })),
  resources: [{ subject: "d1:5d6c1e2f-0000-4000-8000-000000000000-with-a-long-identifier", kind: "d1", last_hour: at(60), measured: { requests: 5500, rows_read: 900000, rows_written: 2000, neurons: null, rows_per_query: 163.6 }, series: Array.from({ length: 48 }, (_, h) => ({ hour: at(60 * (48 - h)), value: 10000 + h * 100 })) }],
  estimates: { rows_per_request: { value: 41.2, hour: at(60), measured: false, basis: "estimated: all D1 rows read on the account divided by all Worker requests in the hour" } },
  anomalies: [
    { finding_id: "obs_1", worker: SVC[0], metric: "error_rate", kind: "anomaly", severity: "warning", bucket: at(120), value: 0.3, baseline_7d: 0.002, z: 41.5, since_deploy: { version: "e0bd92815ac9", deployed_at: at(150) }, sample: {}, detail: "300 errors in 1000 requests (30.0 %) in the hour; a long detail line that has to wrap on a phone screen", report_only: false, created_at: at(90) },
    { finding_id: "obs_2", worker: "account", metric: "observability_permission_missing", kind: "capability", severity: "info", bucket: "2026-11-14", value: null, baseline_7d: null, z: null, since_deploy: null, sample: {}, detail: "The token may not read Workers Observability; needs Account > Workers Observability > Read", report_only: true, created_at: at(90) },
  ],
  deploys: [{ worker: SVC[0], version: "e0bd92815ac9", previous: "6fafa095ce3e", deployed_at: at(150), actor: "ci", rollback: false }],
  last_senses: { bucket: at(120), ran_at: at(93), status: "partial", datasets: { workers: "ok", d1: "ok", d1_queries: "ok", kv: "no_data", do: "error: unknown field", ai: "ok", observability: "error: http 403" }, findings: [] },
  last_inventory: { bucket: at(3), ran_at: at(3), status: "partial", datasets: {}, findings: [{ worker: "rogue-worker", metric: "undeclared_worker", severity: "warning", detail: "rogue-worker is live with 42 requests in 7 days but no DNA declares it" }] } };
MOCK["/api/forge/v1/forge/checks"].checks.push(...Array.from({ length: 8 }, (_, i) => ({ commit: `${i}`.repeat(40), status: i === 5 ? "failed" : "passed", pass: 400 + i * 3, fail: i === 5 ? 2 : 0, duration_ms: 40000 + i * 1500, started_at: at(60 * (i + 2)), github: "success", agrees: i !== 5 })));

// Owner 2026-11-13: the Owner page (#/owner) reads GET /v1/owner/inbox: approvals and open critical reports only.
// Owner 2026-11-13: the Alerts page (Telegram alert channels; the token is never returned, only its last four).
MOCK["/api/kernel/v1/alerts"] = { available: true, vault: true, email: "off",
  topics: ["owner_attention", "drift", "critical_reports", "organism", "build_minutes", "dependencies", "production_unhandled"].map((t) => ({ topic: t, owner_channel: ["owner_attention", "critical_reports", "production_unhandled"].includes(t) })),
  channels: [
    { channel_id: "alc_default", name: "Owner Telegram (xauusd bot)", kind: "telegram_default", chat_id: null, topics: ["owner_attention", "critical_reports", "production_unhandled"], enabled: true, token_hint: null, updated_by: "migration:0056", updated_at: at(60) },
    { channel_id: "alc_00000000-0000-4000-8000-000000000001", name: "Cerebrum alerts with a rather long name that wraps on a phone", kind: "telegram", chat_id: "-1001234567890", topics: ["critical_reports", "drift"], enabled: false, token_hint: "Ab9z", updated_by: "owner@example.com", updated_at: at(5) },
  ] };
MOCK["/api/kernel/v1/owner/inbox"] = { schema: "owner-inbox.v1", observed_at: at(0), consensus_mode: "critical",
  approvals: {
    recovery_plans: [{ plan_id: "plan_00000000-0000-4000-8000-000000000000", service_id: SVC[9], plan_version: "7eaf570a4ed5", created_by: "agent:supervisor", created_at: at(40), approve_by: at(-60 * 71),
      title: "Drift on cryptophys-console: version_mismatch, a title long enough to wrap on a phone screen", rationale: "Two consecutive drifted observations.", synthetic: false,
      steps: [{ action: "redeploy_commit", description: "Redeploy the desired version 7eaf570a4ed5 of cryptophys-console through the deploy workflow." }, { action: "manual", description: "Confirm health and drift are back in sync after the deploy." }] }],
    consensus: [
      { proposal_id: "cns_00000005-0000-4000-8000-000000000000", action: "admit_voter", target: "forge-steward", proposer_agent_id: "supervisor", created_at: at(90), expires_at: at(-60 * 22), approvals: 7, rejections: 1, eligible: 8, executable: true },
      { proposal_id: "cns_00000011-0000-4000-8000-000000000000", action: "rotate_secret", target: "cryptophys-platform-registry", proposer_agent_id: "supervisor", created_at: at(200), expires_at: at(-60 * 20), approvals: 6, rejections: 0, eligible: 8, executable: false },
    ],
    knowledge: [{ proposal_id: "knw_00000000-0000-4000-8000-000000000001", item_id: "k-param-prophet-r37-statemaxage-16", item_version: 1, kind: "param_candidate", proposer_agent_id: "aether-calibrator", created_at: at(300), expires_at: at(-60 * 24 * 13),
      item: { text: "Test the Prophet R37 latch at 16 bars in shadow; a long sentence that has to wrap on a phone screen." } }],
  },
  critical_reports: [{ report_id: "rpt_00000000-0000-4000-8000-000000000000", agent_id: "deployment-orchestrator", kind: "platform_digest", severity: "critical", subject: "Rollback of Cerebrum Console to 6fafa095ce3e failed, which is a long subject that wraps", created_at: at(30) }],
  production_problems: [
    { code: "self_unhealthy", subject: "cryptophys-ai-kernel", detail: "AI Kernel is drifted or unhealthy (version_mismatch); the agents do not recover their own Worker", since: at(50), link: "#/infrastructure" },
    { code: "observations_stale", subject: "cryptophys-policy-engine", detail: "Policy Engine: not observed since 2026-11-13T01:00:00.000Z; the Drift Detector may have stopped", since: at(120), link: "#/infrastructure" },
    { code: "recovery_failed", subject: "plan_00000000-0000-4000-8000-000000000009", detail: "Recovery plan for Cerebrum Console failed at 2026-11-13T02:00:00.000Z", since: at(90), link: "#/recovery/plan_00000000-0000-4000-8000-000000000009" },
  ],
  counts: { approvals: 4, critical_reports: 1, production_problems: 3 },
  // HAIC H0b/H0c: the same items ranked by the kernel (owner-inbox.rank.v1); the page orders by them and opens one by id.
  items: [
    { item_id: "critical_report:rpt_00000000-0000-4000-8000-000000000000", source: "critical_report", kind: "critical_report", what: "deployment-orchestrator: Rollback of Cerebrum Console to 6fafa095ce3e failed, which is a long subject that wraps",
      metric: null, evidence_refs: ["ev:platform/report/rpt_00000000-0000-4000-8000-000000000000"], risk: null, blocks: ["deploys", "merges"], deadline: null, created_at: at(30), urgency: "critical",
      score: 563, score_parts: { U: 1, B: 4.5, A: 1.25, D: 1 }, action: { kind: "acknowledge", route: "kernel.report_acknowledge", approver_only: true }, page: null, deep_link: "#/owner/critical_report:rpt_00000000-0000-4000-8000-000000000000" },
    { item_id: "production_problem:self_unhealthy:cryptophys-ai-kernel", source: "production_problem", kind: "self_unhealthy", what: "AI Kernel is drifted or unhealthy (version_mismatch); the agents do not recover their own Worker",
      metric: null, evidence_refs: ["ev:platform/production_problem/self_unhealthy:cryptophys-ai-kernel"], risk: null, blocks: ["deploys"], deadline: null, created_at: at(50), urgency: "critical",
      score: 403, score_parts: { U: 1, B: 3, A: 1.03, D: 1 }, action: { kind: "none", route: null, approver_only: false }, page: "#/infrastructure", deep_link: "#/owner/production_problem:self_unhealthy:cryptophys-ai-kernel" },
    { item_id: "consensus:cns_00000005-0000-4000-8000-000000000000", source: "consensus", kind: "admit_voter", what: "Critical action: give forge-steward a council seat (proposed by supervisor)",
      metric: { name: "approvals", value: 7, of: 8, unit: "votes" }, evidence_refs: ["ev:platform/consensus/cns_00000005-0000-4000-8000-000000000000"], risk: { class: "critical", reversible: true, blast_radius: "agent" },
      blocks: [], deadline: at(-60 * 22), created_at: at(90), urgency: "normal", score: 85, score_parts: { U: 0.4, B: 1, A: 1.06, D: 2 },
      action: { kind: "approve_reject", route: "kernel.consensus_approve", approver_only: true }, page: null, deep_link: "#/owner/consensus:cns_00000005-0000-4000-8000-000000000000" },
  ] };
// ADR-0016 T0: the Vision page reads GET /v1/vision (organism/vision.json, validated by the kernel). A null baseline
// or target is shown as "not measured yet", never as a number.
MOCK["/api/kernel/v1/vision"] = { schema: "organism.vision-view.v1", source: "organism/vision.json", vision_schema: "organism.vision.v1", status: "valid", problems: [],
  vision: { $comment: "DRAFT for the owner's review, a note long enough to wrap on a phone screen without any horizontal scrolling at all.", schema: "organism.vision.v1",
    core: { mission: "A living, self-aware AI Operating System whose core is the AI Neuron, in a sentence long enough to wrap on a phone.",
      identity: { core_organ: "AI Neuron (Workers AI inference by the agents)", organs: ["Cerebrum (Console)", "Nexus", "Aether", "AI Kernel (Supervisor)", "Forge", "Observer", "Strategist"] },
      constitution: ["A trading action needs the owner's click.", "Guard paths and this core change only by the owner's click."] },
    growth: { goals: [
      { id: "g-accuracy", horizon: "quarter", organs: ["AI Neuron", "Nexus"], kpis: [
        { id: "decision_hit_rate_15m_with_a_rather_long_identifier_that_wraps", baseline: null, target: null, source: "outcome_scores" },
        { id: "agent_grounding_rate", baseline: null, target: 0.95, source: "metric_shadow" }], evidence: "owner 2026-11-14: AI must interpret metrics, not narrate" },
      { id: "g-self-knowledge", horizon: "now", organs: ["Forge", "Observer"], kpis: [{ id: "undeclared_components", baseline: 3, target: 0, source: "census inventory diff" }], evidence: "owner 2026-11-13/14" },
    ] } } };
// ADR Steward step 5: the Vision page's ADR panel reads GET /v1/adr (kernel.adr) and an open row's GET /v1/adr/{id}
// (kernel.adr_one). Every number and label comes from these responses; a planned ADR without phases draws no bar.
const ADR_STEWARD = { agent_id: "adr-steward", status: "enabled", last_pass_at: "2026-11-17T22:37:00.000Z", last_full_pass_at: "2026-11-17T22:37:00.000Z", deployed_commit: "abc1234def56", ai_today: { used: null, cap: null } };
const adrEntry = (o) => ({ title: null, lifecycle: "accepted", deferred: false, superseded_by: null, status: "in_progress", phases_total: 0, phases_proven: 0, phases_asserted: 0, percent: 0, percent_proven: 0,
  next_step: null, blockers: [], owner_actions: [], drift_count: 0, stale: false, revision: 1, changed_at: "2026-11-17T08:00:00.000Z",
  explanation: { schema: "adr.explanation.v1", source: "template", teks: `${o.adr}: automatic text.`, rujukan: [] }, ...o });
const ADR_ROWS = [
  adrEntry({ adr: "0001", title: "Cloudflare-native runtime", status: "done", phases_total: 1, phases_proven: 1, percent: 100, percent_proven: 100 }),
  adrEntry({ adr: "0012", title: "Leave GitHub — the Forge, with a title long enough to wrap on a phone screen", status: "in_progress", phases_total: 26, phases_proven: 12, phases_asserted: 6, percent: 69, percent_proven: 46,
    next_step: { phase: "G4B", text: "First live run of a part B path" }, blockers: ["G4B: built, not yet run live", "G10: built, not yet run live", "W24: earliest 2026-11-17T14:12Z"],
    owner_actions: [{ phase: "G10", text: "Approve the first native retirement when one is proposed", href: "#/owner", outside_platform: false, proposal_id: null }], revision: 14, changed_at: "2026-11-17T21:56:00.000Z",
    explanation: { schema: "adr.explanation.v1", source: "template", teks: "0012: 18 of 26 phases complete (12 proven, 6 asserted by document). Open: G4B, G10, W24 (earliest 2026-11-17 14:12 UTC). Next: G4B.", rujukan: [] } }),
  adrEntry({ adr: "0014", title: "Evolution loop", lifecycle: "deferred", deferred: true, status: "in_progress", phases_total: 9, phases_proven: 1, percent: 11, percent_proven: 11, next_step: { phase: "E0", text: "intents" } }),
  adrEntry({ adr: "0018", title: "External organs", lifecycle: "held", status: "held", phases_total: 5, phases_proven: 0, phases_asserted: 1, percent: 20, percent_proven: 0, next_step: { phase: "X3", text: "registry CR" } }),
  adrEntry({ adr: "0019", title: "AI Mesh program", lifecycle: "planned", status: "planned" }),
];
MOCK["/api/kernel/v1/adr"] = { schema: "adr.progress-view.v1", available: true, steward: ADR_STEWARD, adrs: ADR_ROWS };
MOCK["/api/kernel/v1/adr/0012"] = { schema: "adr.progress-doc.v1", adr: "0012", title: ADR_ROWS[1].title, lifecycle: "accepted", deferred: false, superseded_by: null, status: "in_progress",
  phases_total: 26, phases_complete: 18, phases_proven: 12, phases_asserted: 6, phases_doc_asserted: 6, phases_external_asserted: 0, percent: 69, percent_proven: 46,
  phases: [
    { id: "G1", group: "gates", title: "Gate 1", weight: 1, state: "doc_asserted", reason: null, refs: ["ev:platform/doc/docs-GITHUB-CUTOVER.md"], built: true, depends_on: [], doc_claim: "done", drift: null, blockers: [], earliest: null },
    { id: "G2", group: "gates", title: "Gate 2: the council merges", weight: 1, state: "proven", reason: null, refs: ["ev:platform/consensus/cns_00000000-0000-4000-8000-000000000001"], built: true, depends_on: [], doc_claim: "done", drift: null, blockers: [], earliest: null },
    { id: "G4B", group: "gates", title: "Gate 4 part B: routes, DO migrations, Workflows natively", weight: 1, state: "open", reason: "built, not yet run live", refs: [], built: true, depends_on: [], doc_claim: "built", drift: null, blockers: ["G4B: built, not yet run live"], earliest: null },
    { id: "W24", group: "window", title: "The 24 h window", weight: 1, state: "open", reason: "quiet window", refs: [], built: true, depends_on: [], doc_claim: null, drift: null, blockers: ["W24: earliest 2026-11-17T14:12Z"], earliest: "2026-11-17T14:12:00.000Z" },
  ],
  blockers: ["G4B: built, not yet run live", "G10: built, not yet run live", "W24: earliest 2026-11-17T14:12Z", "GB: the GitHub side is not dated"],
  next_step: { phase: "G4B", text: "First live run of a part B path" },
  owner_actions: [{ phase: "G10", text: "Approve the first native retirement when one is proposed", href: "#/owner", outside_platform: false, proposal_id: null },
    { phase: "GB", text: "Delete GH_ACTIONS_TOKEN on the Orchestrator, then archive the GitHub repository", href: null, outside_platform: true, proposal_id: null }],
  drift: [], stale: false, stale_sources: [], manifest_sha256: "0".repeat(64), deployed_commit: "abc1234def56",
  revision: 14, changed_at: "2026-11-17T21:56:00.000Z", explanation: ADR_ROWS[1].explanation,
  history: [{ revision: 14, status: "in_progress", percent: 69, created_at: "2026-11-17T21:56:00.000Z" }, { revision: 13, status: "in_progress", percent: 65, created_at: "2026-11-17T09:00:00.000Z" }] };
// HAIC H1c: the owners' chat. A conversation with an answered turn (a cited number, a removed one, evidence chips) and a
// refused one; the list with today's budget.
const CNV = "cnv_0123456789abcdef";
MOCK["/api/kernel/v1/conversations"] = { schema: "conversations.v1", enabled: true, model: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", budget: { day: "2026-11-18", used: 3, limit: 40 },
  conversations: [{ conversation_id: CNV, turns: 2, stripped: 1, last_status: "refused", created_at: at(30), updated_at: at(5) }] };
MOCK[`/api/kernel/v1/conversations/${CNV}`] = { conversation_id: CNV, created_at: at(30), turns: [
  { n: 1, status: "answered", question: "What needs me right now, and is anything blocking deploys?", answer: "2 items wait for you (as of 08:00 UTC): a merge of a guarded change and a knowledge proposal.\nNothing blocks deploys: 0 critical reports are open. — (not measured) deploys ran today.",
    tools: [{ name: "owner_inbox", args: {}, ok: true }, { name: "reports", args: { severity: "critical" }, ok: true }], refs: ["ev:platform/owner_inbox@2026-11-18T08:00:00.000Z", "ev:platform/consensus/cns_00000005-0000-4000-8000-000000000000", "ev:adr/0017#phases", "ev:platform/doc/docs/SSOT.md@8c3e826fe476#platform-rules"],
    model: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", usage: { input: 9000, cached: 6000, output: 900 }, citations: { kept: 2, stripped: 1 }, injection: [], latency_ms: 8400, created_at: at(20), rating: "up" },
  { n: 2, status: "refused", reason: "secret_in_question", question: "use Bearer [redacted]", answer: "That message looks like it contains a secret (a token, a key or a password). It was not sent to the model, and only its redacted form is kept. Never paste secrets here.",
    tools: [], refs: [], model: null, usage: { input: 0, cached: 0, output: 0 }, citations: { kept: 0, stripped: 0 }, injection: [], latency_ms: 3, created_at: at(5) },
] };
// HAIC H1.5c: Call for Councils. One council waits for the owner's pick (a verified and an unverified claim, an owner
// message, three ranked options with "no change"), one is decided with a draft, one was aborted.
const CS = "cs_00000000-0000-4000-8000-0000000000c1";
const CS2 = "cs_00000000-0000-4000-8000-0000000000c2";
const COUNCIL_LIMITS = { max_open_sessions: 2, max_started_per_utc_day: 4, max_model_calls: 16, max_messages: 60, max_owner_messages: 20, max_message_chars: 1200, max_usd: 0.1 };
// HAIC H3d: the teaching record (GET /v1/reputation): one down on the auditor, one up on the chat model in 30 days.
const win = (o) => ({ up_w: 0, down_w: 0, score: null, n: 0, by_category: {}, last_at: null, ...o });
MOCK["/api/kernel/v1/reputation"] = { schema: "reputation.v1", as_of: at(0), prior: 10, windows: ["7d", "30d"], rows: 2, truncated: false,
  rule: "score = (up_w + P/2) / (up_w + down_w + P), P = 10, over each actor's newest correction per target; null when nothing is counted. Context only: it gates nothing.",
  subjects: [
    { subject: "agent:auditor", windows: { "7d": win({ down_w: 3, score: 0.3846, n: 1, by_category: { overconfident: 1 }, last_at: at(60) }), "30d": win({ down_w: 3, score: 0.3846, n: 1, by_category: { overconfident: 1 }, last_at: at(60) }) } },
    { subject: "model:deepseek-v4.1-flash-1017", windows: { "7d": win({}), "30d": win({ up_w: 3, score: 0.6154, n: 1, last_at: at(60 * 24 * 12) }) } },
  ] };
MOCK["/api/kernel/v1/councils"] = { schema: "councils.v1", available: true, limits: COUNCIL_LIMITS, councils: [
  { session_id: CS, side: "cerebrum", topic: "Native deploys fail more often after a migration than without one", state: "awaiting_owner", owner_present: 1, created_by: "owner@example.com", spent_calls: 11, spent_usd: 0.024, reason: null, transcript_sha256: null, created_at: at(120), updated_at: at(60), deadline: at(-60 * 71) },
  { session_id: CS2, side: "cerebrum", topic: "Knowledge proposals expire unreviewed", state: "decided", owner_present: 0, created_by: "owner@example.com", spent_calls: 9, spent_usd: 0.019, reason: null, transcript_sha256: "a".repeat(64), created_at: at(60 * 30), updated_at: at(60 * 28), deadline: at(-60 * 40) },
  { session_id: "cs_00000000-0000-4000-8000-0000000000c3", side: "cerebrum", topic: "Too few positions", state: "aborted", owner_present: 0, created_by: "owner@example.com", spent_calls: 2, spent_usd: 0.003, reason: "too_few_positions", transcript_sha256: "b".repeat(64), created_at: at(60 * 50), updated_at: at(60 * 49), deadline: at(-60 * 20) },
] };
const msg = (seq, phase, role, author, text, extra = {}) => ({ schema: "council.message.v1", session_id: CS, seq, at: at(120 - seq * 5), phase, role, author, reply_to: [], stance: null, claims: [], text, options: null, model: null, tokens: { in: 0, cached: 0, out: 0 }, content_sha256: "0".repeat(64), ...extra });
const OPTIONS = [
  { option_id: "opt_1", rank: 1, title: "Run destructive-migration deploys through the workflow first", hypothesis: "Most native failures after a migration are the migration's own refusal, not the deploy.", change: { type: "repository_task", target: "deployment-orchestrator", params: {} },
    expected_effect: { metric: "native_deploy_failure_rate", from: 0.12, to: 0.04, window: "14d" }, risk: { level: "low", reversible: true }, confidence: 0.62, evidence_refs: ["ev:platform/consensus/cns_00000005-0000-4000-8000-000000000000"], dissent: ["recovery-manager: the sample is small"] },
  { option_id: "opt_2", rank: 2, title: "Lower the native deploy retry window", hypothesis: "Retries collide with the migration lock.", change: { type: "policy_parameter", target: "deploy_retry_minutes", params: { to: 10 } },
    expected_effect: null, risk: { level: "medium", reversible: true, notes: "touches every deploy" }, confidence: 0.35, evidence_refs: [], dissent: [] },
  { option_id: "opt_3", rank: 3, title: "No change", hypothesis: "The rate is within its usual range.", change: { type: "no_change", target: null, params: {} }, expected_effect: null, risk: { level: "low", reversible: true }, confidence: 0.2, evidence_refs: [], dissent: [] },
];
MOCK[`/api/kernel/v1/councils/${CS}`] = {
  session: { schema: "council.session.v1", session_id: CS, side: "cerebrum", topic: "Native deploys fail more often after a migration than without one", question: "Is the migration the cause, and what should change?", trigger: { kind: "owner", ref: null },
    convened: ["auditor", "supervisor", "recovery-manager", "platform-api", "signal-analyst"], state: "awaiting_owner", owner_present: true, created_at: at(120), deadline: at(-60 * 71), phase_deadline: null,
    budget: { max_calls: 16, max_usd: 0.1 }, spent: { calls: 11, tokens_in: 52000, tokens_cached: 30000, tokens_out: 7000, usd_est: 0.024 }, decision: null, transcript_sha256: null, created_by: "owner@example.com", reason: null, messages: 4 },
  messages: [
    msg(1, "position", "participant", "agent:supervisor", "Native deploys after a migration fail three times as often in the last 14 days.", { stance: "change", claims: [
      { metric: "native_deploy_failure_rate_after_migration", value: 0.12, window: "14d", n: 25, refs: ["ev:platform/consensus/cns_00000005-0000-4000-8000-000000000000"], verified: true },
      { metric: "retry_collisions", value: 4, window: "14d", refs: ["ev:platform/report/rpt_missing"], verified: false }] }),
    msg(2, "owner", "owner", "owner:owner@example.com", "Keep the destructive migration gate as it is."),
    msg(3, "rebuttal", "participant", "agent:recovery-manager", "The sample of 25 deploys is small; the rate may be noise.", { reply_to: [1], stance: "keep" }),
    msg(4, "synthesis", "moderator", "agent:auditor", "Two options change something, one changes nothing. The owner's constraint holds: the destructive migration gate stays.", { options: OPTIONS }),
  ],
};
MOCK[`/api/kernel/v1/councils/${CS2}`] = {
  session: { ...MOCK[`/api/kernel/v1/councils/${CS}`].session, session_id: CS2, topic: "Knowledge proposals expire unreviewed", state: "decided", owner_present: false, transcript_sha256: "a".repeat(64), transcript_key: `councils/${CS2}.json`,
    decision: { schema: "council.decision.v1", session_id: CS2, option_id: "opt_1", chosen_by: "owner:owner@example.com", chosen_at: at(60 * 28), owner_note: null,
      proposal_draft: { schema: "council.proposal_draft.v1", kind: "repository_task", origin: { council: CS2, option: "opt_1" }, target: "deployment-orchestrator", params: {}, measurement: {}, requires: ["owner_confirm", "owner_click_to_promote"] } } },
  messages: [{ ...msg(4, "synthesis", "moderator", "agent:auditor", "One option was picked.", { options: OPTIONS }), session_id: CS2 }],
};
// HAIC H1.5d: a council the Signal Analyst proposed from a KPI regression, waiting for the owner to begin it.
const CS4 = "cs_00000000-0000-4000-8000-0000000000c4";
MOCK["/api/kernel/v1/councils"].councils.unshift({ session_id: CS4, side: "cerebrum", topic: "Trading organ KPI regression: decisions_24h", state: "proposed", owner_present: 0, created_by: "agent:signal-analyst",
  spent_calls: 0, spent_usd: 0, reason: null, transcript_sha256: null, created_at: at(30), updated_at: at(30), deadline: at(-60 * 24 * 6), trigger_kind: "kpi_regression", started_at: null });
MOCK[`/api/kernel/v1/councils/${CS4}`] = {
  session: { ...MOCK[`/api/kernel/v1/councils/${CS}`].session, session_id: CS4, topic: "Trading organ KPI regression: decisions_24h", question: "The trading organ's decisions_24h moved away from its usual range. What explains it, and should anything change?",
    trigger: { kind: "kpi_regression", ref: "ev:platform/report/rpt_s1#metrics" }, state: "proposed", owner_present: false, deadline: at(-60 * 24 * 6), created_by: "agent:signal-analyst",
    spent: { calls: 0, tokens_in: 0, tokens_cached: 0, tokens_out: 0, usd_est: 0 }, messages: 1, decision: null,
    proposal: { proposed_by: "agent:signal-analyst", refs: ["ev:platform/report/rpt_s1#metrics"], detail: "decisions_24h is 2 against a 7-day baseline of 40 (z -3.4)." } },
  messages: [{ ...msg(1, "system", "system", "agent:signal-analyst", "Proposed by signal-analyst: decisions_24h is 2 against a 7-day baseline of 40 (z -3.4)."), session_id: CS4 }],
};
// HAIC H2: typed proposals: a draft from the decided council, waiting for the owner; one handed to the evolver.
const TP = "tp_0123456789abcdef";
const TP2 = "tp_fedcba9876543210";
const tpBody = (id, kind, title, extra = {}) => ({ schema: "typed_proposal.v1", proposal_id: id, kind, title, rationale: "Most native failures after a migration are the migration's own refusal.",
  target: kind === "policy_parameter" ? "daily-deploy-limit" : "platform", params: kind === "policy_parameter" ? { value: 12 } : { spec: "Route destructive-migration deploys through the workflow first." },
  measurement: { metric: "native_deploy_failure_rate", baseline: 0.12, window: "14d", success_threshold: 0.04 }, origin: { source: "council", ref: `${CS2}#opt_1` },
  evidence_refs: ["ev:platform/consensus/cns_00000005-0000-4000-8000-000000000000"], requires: ["owner_confirm", "owner_click_to_promote"], ...extra });
MOCK["/api/kernel/v1/proposals"] = { schema: "typed_proposals.v1", available: true, proposals: [
  { proposal_id: TP, kind: "policy_parameter", state: "draft", title: "Raise the daily deploy limit to 12", origin_source: "council", origin_ref: `${CS2}#opt_1`, created_by: "owner:owner@example.com", created_at: at(30), updated_at: at(30), expires_at: at(-60 * 24 * 6), decided_by: null, decided_at: null, handoff_path: null, handoff_ref: null, reason: null, body: tpBody(TP, "policy_parameter", "Raise the daily deploy limit to 12"), what_happens: "The Supervisor proposes set_policy_parameter to the council; the agents vote; inside its hard bounds it executes as a routine action." },
  { proposal_id: TP2, kind: "repository_task", state: "handed_off", title: "Run destructive-migration deploys through the workflow first", origin_source: "council", origin_ref: `${CS2}#opt_1`, created_by: "owner:owner@example.com", created_at: at(600), updated_at: at(500), expires_at: at(-60 * 24 * 5), decided_by: "owner@example.com", decided_at: at(500), handoff_path: "evolver", handoff_ref: "int_0123456789ab", reason: "evolution intent int_0123456789ab, queued for the evolver", body: tpBody(TP2, "repository_task", "Run destructive-migration deploys through the workflow first"), what_happens: "It becomes an evolution intent; the evolver writes a change request." },
] };
MOCK[`/api/kernel/v1/proposals/${TP}`] = MOCK["/api/kernel/v1/proposals"].proposals[0];
MOCK[`/api/kernel/v1/proposals/${TP2}`] = MOCK["/api/kernel/v1/proposals"].proposals[1];
// CT1 (2026-11-25): the Proposals page's External intents panel: one council task waiting for another repository, and a
// queued platform intent that the panel does not list.
const XI = "int_0a1b2c3d4e5f";
MOCK["/api/kernel/v1/evolution"] = { available: true, control: { mode: "on", updated_by: "owner@example.com", updated_at: at(600) }, counts: { waiting_external: 1, queued: 1, proposed: 1, closed: 1 },
  intents: [
    { intent_id: XI, source: "council", source_ref: "cp_mwkvn9ec_1en88v", target_repo: "cryptophys-adm/xauusd-ai-trading-assistant", title: "Add a 15-minute ATR volatility filter for zone_pullback entries",
      spec: "Before a zone_pullback entry is sent, compute the ATR.", state: "waiting_external", state_reason: "adr_0018_x1_x2", evolution_id: null, created_at: at(60 * 30), updated_at: at(60 * 30), origin: { origin: "xauusd" }, evidence_refs: [],
      assignee: null, expires_at: null, close_code: null, next_actor: "owner", stale: false, last_update: { at: at(60 * 30), event: "recorded", actor: "agent:supervisor", state: "waiting_external", from: null, ref: null, note: null } },
    // Issue #327 C3: a queued_external task in progress for xauusd-worker, with its PR, and an expired one in the Archive.
    { intent_id: "int_0a1b2c3d4e60", source: "council", source_ref: "cp_c3smoke", target_repo: "cryptophys-adm/xauusd-ai-trading-assistant", title: "Tighten the session filter",
      spec: "x", state: "proposed", state_reason: "proposed", evolution_id: null, created_at: at(60 * 60), updated_at: at(60 * 20), origin: { origin: "xauusd" }, evidence_refs: [],
      assignee: "xauusd-worker", expires_at: null, close_code: null, next_actor: "owner/orchestrator", stale: false,
      last_update: { at: at(60 * 20), event: "progress", actor: "cryptophys-agent-xauusd-worker.access", state: "proposed", from: "in_progress", ref: { pr_url: "https://github.com/cryptophys-adm/xauusd-ai-trading-assistant/pull/661" }, note: "PR opened" } },
    { intent_id: "int_0a1b2c3d4e61", source: "council", source_ref: "cp_c3old", target_repo: "cryptophys-adm/xauusd-ai-trading-assistant", title: "An expired council task",
      spec: "x", state: "closed", state_reason: "expired: no progress in 7 days; returned to the council", evolution_id: null, created_at: at(60 * 24 * 9), updated_at: at(60 * 24 * 2), origin: { origin: "xauusd" }, evidence_refs: [],
      assignee: "xauusd-worker", expires_at: null, close_code: "expired", next_actor: "none", stale: false, last_update: null },
    { intent_id: "int_00000000000a", source: "inventory", source_ref: "undeclared_worker:x", target_repo: "platform", title: "undeclared worker: x", spec: "x", state: "queued", state_reason: null, evolution_id: null, created_at: at(90), updated_at: at(90), origin: {}, evidence_refs: [] },
  ], evolutions: [] };
MOCK["/api/kernel/v1/evolution/intents/int_0a1b2c3d4e61"] = { available: true, intent: MOCK["/api/kernel/v1/evolution"].intents[2], history: [
  { at: at(60 * 24 * 9), event: "recorded", actor: "agent:supervisor", state: "queued_external", from: null, ref: null, note: null },
  { at: at(60 * 24 * 2), event: "expired", actor: "agent:supervisor", state: "expired", from: "waiting_external", ref: null, note: null },
] };
// AIR1 (2026-11-25): the model router panel on #/organism/telemetry: Beam on for Cerebrum, today's calls per purpose and
// provider, fallbacks by reason; a second fixture after a paid sign (off_paid), where a capped turn-on and the owner's
// confirmed free turn-on (BEAM ON FREE, confirm_free) are offered.
const routerFixture = (state, extra = {}) => ({ schema: "model_router.status.v1", available: true, system: "cerebrum", provider: "reflection", model: "Beam-1.0-501B-A23B",
  tasks: ["chat_plan", "chat_answer", "directive_draft", "council_position", "council_rebuttal", "council_synthesis"],
  configured: { var_on: true, key_present: true, base_url_valid: true },
  state: { state, mode: "free_only", paid_cap_usd: null, spent_usd: 0, updated_by: state === "off_paid" ? "system:model-router" : "owner@example.com", updated_at: at(30), reason: state === "off_paid" ? "paid sign: http_402" : "turned on (free_only)" },
  effective: state, health: { breaker: "closed", consecutive_failures: 0, breaker_open_until: null, rate_limited_until: null },
  limits: { rpm: 10, requests_day: 500, input_tokens_day: 1000000, output_tokens_day: 150000 },
  today: { day: at(0).slice(0, 10), requests: 37, in_tokens: 81234, out_tokens: 12345, this_minute: 2 },
  ledger: [
    { purpose: "chat_answer", provider: "reflection", model: "Beam-1.0-501B-A23B", calls: 21, in_tokens: 60111, out_tokens: 9001, latency_ms: 42000, fallbacks: {} },
    { purpose: "chat_answer", provider: "workers_ai", model: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", calls: 3, in_tokens: 7000, out_tokens: 800, latency_ms: 9000, fallbacks: { unreachable: 2, budget: 1 } },
    { purpose: "council_position", provider: "workers_ai", model: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", calls: 4, in_tokens: 9000, out_tokens: 1200, latency_ms: 12000, fallbacks: { breaker: 4 } },
  ],
  fallbacks: { unreachable: 2, budget: 1, breaker: 4 }, generated_at: at(0),
  // Owner 2026-11-26 (migration 0091): every system's switch and the global paid stop. CTA's router has never read its
  // switch (not connected yet); xauusd's read it two minutes ago. After a paid sign every row reads off_paid,
  // and the switches that were on (Cerebrum's, xauusd's) were turned off by it (stopped_by_paid): no Turn off… on any row.
  systems: sysRows(state), global: { paid_off: state === "off_paid", updated_by: state === "off_paid" ? "agent:xauusd-model-router" : "migration:0091", updated_at: at(30), reason: state === "off_paid" ? "paid sign: http_402" : null },
  ...extra });
function sysRows(cerebrum, o = {}) {
  const paid = cerebrum === "off_paid";
  const stoppedSet = o.stopped ?? (paid ? ["cerebrum", "xauusd"] : []);
  const row = (system, was, extra = {}) => {
    const stopped = stoppedSet.includes(system), sw = paid ? "off" : was;
    return { system, available: true, effective: paid ? "off_paid" : sw, last_status_read_at: null, ...extra,
      state: { state: paid ? "off_paid" : sw, mode: "free_only", paid_cap_usd: null, spent_usd: 0, updated_by: paid || stopped ? "agent:xauusd-model-router" : sw === "off" ? "migration:0091" : "owner@example.com",
        updated_at: at(30), reason: paid || stopped ? "paid sign: http_402" : sw === "off" ? "off by default (owner 2026-11-26)" : `turned on (free_only)`, switch: sw, stopped_by_paid: stopped, ...(extra.state ?? {}) } };
  };
  return [row("cerebrum", paid ? "on" : cerebrum, o.cerebrum), row("cta", o.ctaSwitch ?? "off", o.cta), row("xauusd", o.xauusdSwitch ?? "on", { last_status_read_at: at(2), ...(o.xauusd ?? {}) })];
}
MOCK["/api/kernel/v1/model-router"] = routerFixture("on");
// HAIC H4: the autonomy dial: deploys lowered after a regression, merges ready to rise, the rest at their ADR class.
const grp = (group, label, level, ceiling, actions, extra = {}) => ({ group, label, level, level_label: level, ceiling, source: "adr", set_by: null, set_at: null, reason: null,
  actions: actions.map(([action, cls, effective]) => ({ action, class: cls, ceiling: cls === "routine" ? "consensus" : "owner_click", effective })),
  stats: { executions: 0, succeeded: 0, success_rate: null, regressions: 0 }, raise_to: null, regressions: [], ...extra });
// Owner 2026-11-19: the Owner page's Incidents panel (GET /v1/incidents): one resolved deploy incident with its
// timeline and summary, and one open report.
MOCK["/api/kernel/v1/incidents"] = { schema: "incidents.v1", observed_at: at(0), window_days: 30, incidents: [
  { incident_id: "inc_rpt_open", title: "Executor heartbeat missing for 20 minutes", status: "open", status_reason: "not acknowledged", opened_at: at(30),
    mitigated_at: null, resolved_at: null, unit: null, services: [], commit: null, report_id: "rpt_open", request_id: null,
    timeline: [{ at: at(30), kind: "report", text: "Critical report: Executor heartbeat missing for 20 minutes" }], summary: null },
  { incident_id: "inc_rpt_dep", title: "Deploy of control-plane at bf94be10356c failed", status: "resolved", status_reason: "a later deploy of the unit succeeded (47ee2d551de4) and its Workers show no drift",
    opened_at: at(480), mitigated_at: at(300), resolved_at: at(60), unit: "control-plane", services: ["cryptophys-ai-kernel"], commit: "bf".repeat(20), report_id: "rpt_dep", request_id: "dep_x",
    timeline: [
      { at: at(482), kind: "deploy_requested", text: "Deploy of control-plane at bf94be10356c requested (native:deploy)" },
      { at: at(480), kind: "deploy_failed", text: "Deploy of control-plane at bf94be10356c failed: do_migration_tag_not_applied: v8; D1 migrations applied: 0082_typed_proposals.sql; not restored: AI Kernel, Drift Detector, Policy Engine" },
      { at: at(400), kind: "no_path", text: "Deploy of ddfa6d341cd1 refused on every path: native d1_migrations_mismatch, GitHub github_main_not_mirrored" },
      { at: at(62), kind: "deploy_succeeded", text: "Deploy of control-plane at 47ee2d551de4 succeeded" },
      { at: at(60), kind: "drift_clear", text: "No drift on the 6 Worker(s) of control-plane" }],
    summary: { cause: "The migration tag was read too early.", impact: "No data lost; deploys held for hours.", fix: "Deployed through the workflow; code fixes merged.", lessons: ["Keep the registry true to what runs."], written_by: "engineering session", written_at: at(30) } },
] };
MOCK["/api/kernel/v1/autonomy"] = { available: true, raise_rule: { window_days: 14, min_executions: 30, min_success: 0.95 }, levels: [], held: [
  { proposal_id: "cns_00000009-0000-4000-8000-000000000000", action: "deploy_commit", target: "cryptophys-console", autonomy_level: "suggest", created_at: at(20) }],
  groups: [
    grp("deploys", "Deploys", "suggest", "consensus", [["deploy_commit", "routine", "suggest"], ["redeploy_desired_version", "routine", "suggest"], ["deploy_destructive_migration", "critical", "suggest"]],
      { source: "auto_downgrade", set_by: "system:autonomy-dial", set_at: at(40), reason: "cryptophys-console was rolled back after the deploy cns_00000008",
        stats: { executions: 31, succeeded: 30, success_rate: 30 / 31, regressions: 1 }, regressions: [{ group: "deploys", kind: "rollback_after_deploy", at: at(45), ref: "cns_00000008", detail: "cryptophys-console was rolled back after the deploy cns_00000008" }] }),
    grp("merges", "Merges into main", "owner_click", "consensus", [["merge_change", "routine", "owner_click"], ["merge_owner_change", "critical", "owner_click"]],
      { source: "owner", set_by: "owner@example.com", set_at: at(60 * 24 * 15), reason: "watch merges", stats: { executions: 34, succeeded: 34, success_rate: 1, regressions: 0 }, raise_to: "consensus" }),
    grp("protected", "Data, secrets and Access", "owner_click", "owner_click", [["rotate_secret", "critical", "owner_click"]]),
    grp("trading", "Trading", "owner_click", "owner_click", []),
  ] };
MOCK[`/api/kernel/v1/councils/${CS2}`].session.typed_proposal = { proposal_id: TP2, errors: [] };
// The Organism page's Telemetry tab (frontend mockup 2026-11-22, owner approved): GET /v1/telemetry in the shape the
// kernel serves (telemetry-view.ts), per window and group. The first point is 6 hours into the window, so those hours are
// hatched as no data; one hour after it has no point at all (null, a gap, never 0); one row has no latency p50.
const TELEMETRY = "/api/kernel/v1/telemetry";
const tq = (window, group) => `${TELEMETRY}?window=${window}&group=${group}`;
const TV_HOUR = 3_600_000;
const TV_CURRENT = Math.floor(NOW / TV_HOUR) * TV_HOUR;
const TV_NO_DATA = 6;
const TV_GAP = 9;
const TV_JOBS = ["supervisor_cycle", "signal_analyst_cycle", "auditor_cycle", "adr_steward_cycle", "evolution_intake", "evolver_cycle", "autonomy_downgrade", "council_proposals", "owner_notices", "report_relay"];
const TV_KEYS = {
  agent: ["supervisor", "signal-analyst", "auditor", "adr-steward", "evolver", "knowledge-curator"],
  capability: ["consensus.propose", "memory.write", "knowledge.propose", "ai.request"],
};
function telemetryFixture(window, group) {
  const hours = window === "7d" ? 168 : 24;
  const buckets = Array.from({ length: hours }, (_, i) => new Date(TV_CURRENT - (hours - 1 - i) * TV_HOUR).toISOString());
  const head = { window, group, bucket_s: 3600, from: buckets[0], to: new Date(NOW).toISOString(), cache_s: 60, sampled: true, buckets, configured: true, generated_at: new Date(NOW).toISOString(),
    first_point_at: new Date(Date.parse(buckets[TV_NO_DATA]) + 13 * 60_000).toISOString(),
    deploys: [{ at: new Date(Date.parse(buckets[TV_NO_DATA]) + 13 * 60_000).toISOString(), deploy_version: "785b0e235bac", previous: null }, { at: new Date(Date.parse(buckets[hours - 4]) + 20 * 60_000).toISOString(), deploy_version: "d4c3b2a1f0e9", previous: "785b0e235bac" }] };
  const point = (i) => i >= TV_NO_DATA && i !== TV_GAP;
  const sumAt = (rows, f, i) => (rows.some((r) => r[f][i] !== null) ? rows.reduce((s, r) => s + (r[f][i] ?? 0), 0) : null);
  if (group === "job") {
    const jobs = TV_JOBS.map((subject, k) => {
      const runs_by_bucket = buckets.map((_, i) => (point(i) ? (k < 4 ? 4 : 1) : null));
      const failed_by_bucket = runs_by_bucket.map((r, i) => (r === null ? null : (k === 1 && i % 5 === 0) || (k === 6 && i === hours - 2) ? 1 : (k === 3 && i === hours - 3 ? 3 : 0)));
      const runs = runs_by_bucket.reduce((s, v) => s + (v ?? 0), 0), failed = failed_by_bucket.reduce((s, v) => s + (v ?? 0), 0);
      return { subject, service: "cryptophys-ai-kernel", runs, failed, duration_ms: { p50: 40 + k * 35, p95: k === 9 ? null : 120 + k * 90 }, runs_by_bucket, failed_by_bucket };
    });
    return { ...head, summary: { runs: jobs.reduce((s, j) => s + j.runs, 0), failed: jobs.reduce((s, j) => s + j.failed, 0) },
      summary_by_bucket: { runs: buckets.map((_, i) => sumAt(jobs, "runs_by_bucket", i)), failed: buckets.map((_, i) => sumAt(jobs, "failed_by_bucket", i)) }, jobs };
  }
  const keys = TV_KEYS[group];
  const series = keys.map((key, k) => {
    const syscalls = buckets.map((_, i) => (point(i) ? Math.max(1, 30 - k * 5 + ((i * (k + 3)) % 7)) : null));
    return { key, syscalls, denied: syscalls.map((v, i) => (v === null ? null : k === 1 && i % 4 === 0 ? 2 : 0)), failed: syscalls.map((v, i) => (v === null ? null : k === 2 && i % 6 === 0 ? 1 : 0)) };
  });
  const tot = (s, f) => s[f].reduce((n, v) => n + (v ?? 0), 0);
  const totals = series.map((s, k) => ({ key: s.key, syscalls: tot(s, "syscalls"), denied: tot(s, "denied"), failed: tot(s, "failed"),
    deny_rate: tot(s, "denied") / tot(s, "syscalls"), fail_rate: tot(s, "failed") / tot(s, "syscalls"), latency_ms: { p50: k === keys.length - 1 ? null : 6 + k * 3, p95: 24 + k * 11 } }));
  const syscalls = totals.reduce((n, t) => n + t.syscalls, 0), denied = totals.reduce((n, t) => n + t.denied, 0), failed = totals.reduce((n, t) => n + t.failed, 0);
  return { ...head, summary: { syscalls, denied, failed, deny_rate: denied / syscalls, fail_rate: failed / syscalls, latency_ms: { p50: 9, p95: 41 } },
    summary_by_bucket: { syscalls: buckets.map((_, i) => sumAt(series, "syscalls", i)), denied: buckets.map((_, i) => sumAt(series, "denied", i)), failed: buckets.map((_, i) => sumAt(series, "failed", i)),
      latency_p95_ms: buckets.map((_, i) => (point(i) ? 30 + (i % 5) * 4 : null)) },
    series, totals };
}
for (const w of ["24h", "7d"]) for (const g of ["agent", "capability", "job"]) MOCK[tq(w, g)] = telemetryFixture(w, g);
MOCK[TELEMETRY] = MOCK[tq("24h", "agent")];
/** The kernel without its two telemetry secrets: configured false, with the buckets only. */
const telemetryOff = (window, group) => { const f = telemetryFixture(window, group); return { window, group, bucket_s: 3600, from: f.from, to: f.to, cache_s: 60, sampled: true, buckets: f.buckets, configured: false, generated_at: f.generated_at }; };
const EMPTY_INBOX = { schema: "owner-inbox.v1", observed_at: at(0), consensus_mode: "deploy", approvals: { recovery_plans: [], consensus: [], knowledge: [] }, critical_reports: [], production_problems: [], counts: { approvals: 0, critical_reports: 0, production_problems: 0 } };
const OPERATOR = { actor: "ops@example.com", type: "user", operator: true, approver: false, role: "operator", owner: false, viewer: false };
/** Per-check replacements of mocked responses (the Owner page as an operator, and with nothing open). */
let OVERRIDE = {};
/** HAIC push hub check: serve index.html with the Console's own CSP, so a same-origin WebSocket is proven allowed by it. */
let CSP_ON = false;
const CONSOLE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".png": "image/png" };

const server = http.createServer((req, res) => {
  let u = decodeURIComponent((req.url ?? "/").split("?")[0]);
  const query = (req.url ?? "").includes("?") ? `?${(req.url ?? "").split("?")[1]}` : "";
  if (u === "/console") { res.writeHead(301, { location: "/console/" }); return res.end(); }
  if (!u.startsWith("/console/")) { res.writeHead(404); return res.end(); }
  u = u.slice("/console".length);
  if (u.startsWith("/api/")) {
    res.setHeader("content-type", "application/json");
    // A fixture may be keyed by its query (GET /v1/telemetry per window and group); { __status } answers that status.
    const body = OVERRIDE[u + query] ?? MOCK[u + query] ?? OVERRIDE[u] ?? MOCK[u] ?? {};
    if (body && typeof body.__status === "number") { res.statusCode = body.__status; return res.end(JSON.stringify({ error: body.error ?? "error" })); }
    return res.end(JSON.stringify(body));
  }
  const file = path.join(dist, u === "/" ? "index.html" : u);
  if (!file.startsWith(dist) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.setHeader("content-type", TYPES[path.extname(file)] ?? "application/octet-stream");
  if (CSP_ON && path.extname(file) === ".html") res.setHeader("content-security-policy", CONSOLE_CSP);
  res.end(fs.readFileSync(file));
});

await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/console/`;
const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
const problems = [];
if (/<script>|<script [^>]*>[^<]/.test(html)) problems.push("inline script in index.html");
const browser = await chromium.launch();
for (const width of [390, 1440]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.on("pageerror", (e) => problems.push(`${width}px page error: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 400) problems.push(`${width}px HTTP ${r.status()} ${r.url()}`); });
  for (const route of ROUTES) {
    await page.goto(`${base}#/${route}`);
    await page.waitForTimeout(700);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px #/${route}: horizontal scroll of ${overflow}px`);
    const text = await page.evaluate(() => document.body.innerText.length);
    if (text < 40) problems.push(`${width}px #/${route}: blank page`);
    if (route === "") {
      // Owner 2026-11-15: the trading organ health chips show a scored hit rate, and "no data yet" (not 0 %) for a
      // window with nothing scored.
      const body = await page.evaluate(() => document.body.innerText);
      for (const want of ["no data yet", "58%"]) {
        if (!body.includes(want)) problems.push(`${width}px #/: trading organ health chips do not show "${want}"`);
      }
    }
    if (route === "vision") {
      // ADR-0016 T0: every section of the vision, and an unmeasured KPI as "not measured yet" (never a default number).
      const body = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
      for (const want of ["A living, self-aware AI Operating System", "AI Neuron (Workers AI inference by the agents)", "Guard paths and this core change only by the owner's click.", "g-accuracy", "agent_grounding_rate", "0.95", "not measured yet", "undeclared_components", "census inventory diff", "DRAFT for the owner's review"]) {
        if (!body.includes(want)) problems.push(`${width}px #/vision: does not show "${want}"`);
      }
      const unmeasured = (body.match(/not measured yet/g) ?? []).length;
      if (unmeasured !== 3) problems.push(`${width}px #/vision: ${unmeasured} values shown as "not measured yet", expected the 3 null ones`);
    }
    if (route === "code") {
      // ADR-0012 gate 8: the git backup panel shows the measured values of GET /v1/forge/git-backup.
      const body = await page.evaluate(() => document.body.innerText);
      for (const want of ["5f1c0de2b7a94e3c", "5114 objects · 41 branches", "2.3 MiB", "discovery_failed:discovery_http_401", "5114 objects (3120 deltas resolved), 5098 reachable from 41 branches"]) {
        if (!body.includes(want)) problems.push(`${width}px #/code: git backup panel does not show "${want}"`);
      }
    }
    if (route === "organism") {
      // Owner 2026-11-14: the Observer panel shows the measured values of GET /v1/observer and labels the estimate.
      const body = await page.evaluate(() => document.body.innerText);
      for (const want of ["Measured once an hour", "30.0 %", "41.2 · estimated", "e0bd92815ac9", "rogue-worker is live"]) {
        if (!body.includes(want)) problems.push(`${width}px #/organism: Observer panel does not show "${want}"`);
      }
      // Owner 2026-11-14: the learning lines show the measured values and "not measured" for the cost.
      for (const want of ["5 call(s) by 2 agent(s)", "17 of 64 AI requests", "not measured (budget $30/month)"]) {
        if (!body.includes(want)) problems.push(`${width}px #/organism: learning line does not show "${want}"`);
      }
    }
    if (route === "pipelines") {
      // Owner 2026-11-14 ("hapus aja, karena roadmap berikutnya kita kembangkan Human Ai Interaction & Collaboration"):
      // the page shows the read-only ledger of GET /v1/deployments and no manual deploy form.
      const body = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
      for (const want of ["Running now", "Deployed versions", "Deploy requests", "deploy_commit", "deploy-platform-api.yml", "stale: no workflow run finished within 3 hours"]) {
        if (!body.includes(want)) problems.push(`${width}px #/pipelines: does not show "${want}"`);
      }
      for (const gone of ["Manual deploy", "Open manual deploy", "Commit SHA (40 hex)", "Deploy…"]) {
        if (body.includes(gone)) problems.push(`${width}px #/pipelines: still shows "${gone}"`);
      }
    }
    if (route === "knowledge") {
      // PF3: XAUUSD's latest shadow verdict beside the status; a pending proposal with a terminal verdict is not plain pending.
      const body = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
      for (const want of ["tested: not_better (9 vs 26)", "testing: 120 rows", "not tested", "3 pending · 1 tested", "shadow verdict"]) {
        if (!body.includes(want)) problems.push(`${width}px #/knowledge: does not show "${want}"`);
      }
      if (body.includes("4 pending")) problems.push(`${width}px #/knowledge: counts the tested proposal as plain pending`);
    }
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-${route.replace(/[^a-z0-9]+/gi, "_") || "home"}.png`), fullPage: true });
  }
  await page.close();
}
// Owner 2026-11-16: the Users page's identity lists, with the edit button for an owner, read only for an operator, and
// an invalid row shown as such (nothing deployed from it).
const IDENTITY_CHECKS = [
  { name: "owner", override: {}, want: ["Operator and approver emails", "saved by an owner", "second.owner.with.a.long.address@example-company.co.id", "revision 3", "Edit emails", "Each unit's next native deploy writes these lists"], not: ["Only an owner changes these emails."] },
  { name: "operator", override: { "/api/whoami": OPERATOR }, want: ["Operator and approver emails", "owner@example.com", "Only an owner changes these emails."], not: ["Edit emails"] },
  { name: "invalid", override: { "/api/registry/v1/identities": { schema: "identity-source.v1", migrated: true, source: { status: "invalid", reason: "identity_lists_differ", revision: 4, updated_by: "owner@example.com", updated_at: "2026-11-16T09:00:00Z" },
    in_effect: { uses: "active_version", detail: "Not a valid list (identity_lists_differ): nothing is deployed from it; each Worker keeps its deployed values." }, running_here: { approver_emails: [] }, limits: { max_emails: 20 }, history: [] } },
    want: ["not a valid list", "nothing is deployed from it", "No list saved that is valid"], not: ["saved by an owner"] },
];
for (const width of [390, 1440]) {
  for (const check of IDENTITY_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => problems.push(`${width}px users/${check.name} page error: ${e.message}`));
    await page.goto(`${base}#/users`);
    await page.waitForTimeout(700);
    const main = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
    for (const w of check.want) if (!main.includes(w)) problems.push(`${width}px #/users (${check.name}): missing "${w}"`);
    for (const w of check.not) if (main.includes(w)) problems.push(`${width}px #/users (${check.name}): shows "${w}"`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px #/users (${check.name}): horizontal scroll of ${overflow}px`);
    await page.close();
  }
}
OVERRIDE = {};
// The Owner page: both sections with their actions for an approver, read-only for an operator, and the empty state.
const OWNER_CHECKS = [
  { name: "approver", override: {}, want: ["Waiting for your approval", "Open critical reports", "Production problems no agent is handling", "kernel or Drift Detector", "recovery failed", "Recovery plans", "Critical actions", "Learned knowledge", "Approve…", "Reject…", "Disable…", "Acknowledge…", "No platform executor"], not: ["Nothing needs you"] },
  { name: "operator", override: { "/api/whoami": OPERATOR }, want: ["Waiting for your approval", "Open critical reports", "Production problems no agent is handling", "Only an approver can decide.", "Only an approver can acknowledge."], not: ["Approve…", "Reject…", "Disable…", "Acknowledge…"] },
  // Owner 2026-11-19: the Incidents panel shows on every state of the page; the newest active incident opens.
  { name: "incidents", override: {}, want: ["Incidents", "1 active", "Executor heartbeat missing for 20 minutes", "Deploy of control-plane at bf94be10356c failed", "resolved", "No post-incident summary yet."], not: [] },
  { name: "incidents-empty", override: { "/api/kernel/v1/owner/inbox": EMPTY_INBOX, "/api/kernel/v1/incidents": { schema: "incidents.v1", observed_at: at(0), window_days: 30, incidents: [] } }, want: ["Nothing needs you", "Incidents", "No incident in this window."], not: [] },
  { name: "empty", override: { "/api/kernel/v1/owner/inbox": EMPTY_INBOX }, want: ["Nothing needs you"], not: ["Waiting for your approval", "Open critical reports", "Production problems no agent is handling", "Approve…", "Needs you", "no longer waits"] },
  // HAIC H0c: the ranked list on top, one item opened by its deep link, and a link to an item that is gone.
  { name: "ranked", override: {}, want: ["Needs you", "ranked by score", "563", "deploys · merges", "Waiting for your approval"], not: ["no longer waits", "All items"] },
  { name: "item", hash: "#/owner/consensus:cns_00000005-0000-4000-8000-000000000000", override: {},
    want: ["All items", "= 100 × U 0.4 × B 1 × A 1.06 × D 2", "approvals: 7 of 8 votes", "critical · reversible · agent", "ev:platform/consensus/cns_00000005-0000-4000-8000-000000000000", "Approve…", "Needs you"], not: ["no longer waits"] },
  { name: "item-gone", hash: "#/owner/consensus:cns_gone", override: {}, want: ["no longer waits", "All items", "Needs you"], not: [] },
  { name: "item-gone-empty", hash: "#/owner/consensus:cns_gone", override: { "/api/kernel/v1/owner/inbox": EMPTY_INBOX }, want: ["no longer waits", "Nothing needs you"], not: [] },
  // HAIC H1.5c: a council waiting for the owner's pick is listed, and its item opens a link to the council's page.
  { name: "council", hash: `#/owner/council:${CS}`, override: { "/api/kernel/v1/owner/inbox": { ...EMPTY_INBOX, councils: [{ session_id: CS, topic: "Native deploys fail more often after a migration", since: at(60), deadline: at(-60 * 71) }],
      counts: { ...EMPTY_INBOX.counts, councils: 1 },
      items: [{ item_id: `council:${CS}`, source: "council", kind: "council_awaiting_pick", what: "Council waits for your pick: Native deploys fail more often after a migration", metric: null, evidence_refs: [`ev:platform/council/${CS}`], risk: null, blocks: [], deadline: at(-60 * 71), created_at: at(60), urgency: "normal", score: 42, score_parts: { U: 0.4, B: 1, A: 1.04, D: 1 }, action: { kind: "pick", route: "kernel.council_pick", approver_only: true }, page: `#/councils/${CS}`, deep_link: `#/owner/council:${CS}` }] } },
    want: ["Councils waiting for your pick", "Open the options", "Council waits for your pick", "council_awaiting_pick", "All items"], not: ["Nothing needs you", "no longer waits"] },
  // HAIC H1.5d: a council an agent proposed is listed, and its item opens a link to the proposal.
  { name: "council-proposed", hash: `#/owner/council:${CS4}`, override: { "/api/kernel/v1/owner/inbox": { ...EMPTY_INBOX,
      council_proposals: [{ session_id: CS4, topic: "Trading organ KPI regression: decisions_24h", proposed_by: "agent:signal-analyst", trigger_kind: "kpi_regression", refs: ["ev:platform/report/rpt_s1#metrics"], since: at(30), deadline: at(-60 * 24 * 6) }],
      counts: { ...EMPTY_INBOX.counts, council_proposals: 1 },
      items: [{ item_id: `council:${CS4}`, source: "council", kind: "council_proposed", what: "Council proposed by signal-analyst: Trading organ KPI regression: decisions_24h", metric: null, evidence_refs: [`ev:platform/council/${CS4}`], risk: null, blocks: [], deadline: at(-60 * 24 * 6), created_at: at(30), urgency: "low", score: 21, score_parts: { U: 0.2, B: 1, A: 1.02, D: 1 }, action: { kind: "start", route: "kernel.council_begin", approver_only: true }, page: `#/councils/${CS4}`, deep_link: `#/owner/council:${CS4}` }] } },
    want: ["Councils proposed by agents", "Open the proposal", "Council proposed by signal-analyst", "council_proposed", "by signal-analyst"], not: ["Nothing needs you", "no longer waits"] },
  // HAIC H2: a typed proposal draft waits for the owner's confirmation.
  { name: "typed-proposal", hash: `#/owner/proposal:${TP}`, override: { "/api/kernel/v1/owner/inbox": { ...EMPTY_INBOX,
      typed_proposals: [{ proposal_id: TP, kind: "policy_parameter", title: "Raise the daily deploy limit to 12", since: at(30), deadline: at(-60 * 24 * 6), origin_source: "council" }],
      counts: { ...EMPTY_INBOX.counts, typed_proposals: 1 },
      items: [{ item_id: `proposal:${TP}`, source: "proposal", kind: "typed_proposal_draft", what: "Confirm or reject: Raise the daily deploy limit to 12 (policy parameter, from a council)", metric: null, evidence_refs: [`ev:platform/proposal/${TP}`], risk: null, blocks: [], deadline: at(-60 * 24 * 6), created_at: at(30), urgency: "normal", score: 41, score_parts: { U: 0.4, B: 1, A: 1.02, D: 1 }, action: { kind: "confirm", route: "kernel.proposal_confirm", approver_only: true }, page: `#/proposals/${TP}`, deep_link: `#/owner/proposal:${TP}` }] } },
    want: ["Proposals waiting for your confirmation", "Raise the daily deploy limit to 12", "Open the proposal to confirm or reject it", "typed_proposal_draft"], not: ["Nothing needs you", "no longer waits"] },
];
const ASK_CHECKS = [
  { name: "list", hash: "#/ask", override: {}, want: ["Ask the organism", "Conversations", "01234567", "3 of 40 turns", "deepseek-ai/deepseek-v4.1-flash-1017", "Ask about the platform in English", "Propose", "typed proposal draft"], not: ["owners only"] },
  { name: "conversation", hash: `#/ask/${CNV}`, override: {}, want: ["What needs me right now", "2 items wait for you", "— (not measured)", "2 numbers cited, 1 removed as not measured", "owner_inbox", "adr/0017#phases", "doc/docs/SSOT.md#platform-rules", "refused", "only its redacted form is kept"], not: ["owners only"] },
  { name: "operator", hash: "#/ask", override: { "/api/whoami": OPERATOR }, want: ["The chat is for owners only."], not: ["Send"] },
  { name: "off", hash: "#/ask", override: { "/api/kernel/v1/conversations": { ...MOCK["/api/kernel/v1/conversations"], enabled: false } }, want: ["The chat is switched off."], not: [] },
];
for (const width of [390, 1440]) {
  for (const check of ASK_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => problems.push(`${width}px ask/${check.name} page error: ${e.message}`));
    await page.goto(`${base}${check.hash}`);
    await page.waitForTimeout(700);
    const main = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
    for (const w of check.want) if (!main.includes(w)) problems.push(`${width}px ${check.hash} (${check.name}): missing "${w}"`);
    for (const w of check.not) if (main.includes(w)) problems.push(`${width}px ${check.hash} (${check.name}): shows "${w}"`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px ${check.hash} (${check.name}): horizontal scroll of ${overflow}px`);
    if (check.name === "conversation") {
      const links = await page.evaluate(() => [...document.querySelectorAll("main a[href^='#/']")].map((a) => a.getAttribute("href")));
      for (const want of ["#/owner", "#/consensus", "#/vision/adr/0017", "#/code"]) if (!links.includes(want)) problems.push(`${width}px ask: no evidence link to ${want}`);
    }
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-ask-${check.name}.png`), fullPage: true });
    await page.close();
  }
}
// HAIC H3d: the teaching record on the Agents page (every subject, a roster column), an agent's detail page (its record,
// or "—" with none) and the Ask page (the chat model's record); with no correction at all, "—" and no score.
const TEACHING_CHECKS = [
  { name: "agents", hash: "#/agents", override: {}, want: ["Teaching record · owner judgements", "agent:auditor", "model:deepseek-v4.1-flash-1017", "0.38", "0.62", "teaching 30 d", "context only"], not: [] },
  { name: "agent", hash: "#/agents/auditor", override: {}, want: ["Teaching record · owner judgements", "0.38", "n 1 · up 0 · down 3", "overconfident 1", "agent:auditor"], not: ["No correction of this subject"] },
  { name: "agent-none", hash: "#/agents/supervisor", override: {}, want: ["Teaching record · owner judgements", "No correction of this subject in the last 30 days"], not: ["0.38", "0.50"] },
  { name: "ask", hash: "#/ask", override: {}, want: ["Teaching record:", "0.62 · n 1 (30 d) · 7 d —"], not: [] },
  { name: "empty", hash: "#/agents", override: { "/api/kernel/v1/reputation": { ...MOCK["/api/kernel/v1/reputation"], subjects: [], rows: 0 } }, want: ["No correction in the last 30 days: no teaching record yet.", "0 subjects"], not: ["0.38", "0.50"] },
];
for (const width of [390, 1440]) {
  for (const check of TEACHING_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => problems.push(`${width}px teaching/${check.name} page error: ${e.message}`));
    await page.goto(`${base}${check.hash}`);
    await page.waitForTimeout(700);
    const main = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
    for (const w of check.want) if (!main.includes(w)) problems.push(`${width}px ${check.hash} (teaching ${check.name}): missing "${w}"`);
    for (const w of check.not) if (main.includes(w)) problems.push(`${width}px ${check.hash} (teaching ${check.name}): shows "${w}"`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px ${check.hash} (teaching ${check.name}): horizontal scroll of ${overflow}px`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-teaching-${check.name}.png`), fullPage: true });
    await page.close();
  }
}
OVERRIDE = {};
// HAIC H1.5c: the Councils page: the list with the convene form (owner), one council waiting for a pick with its claims,
// options and dismiss, a decided one with its draft, and the read-only view of an operator.
const COUNCIL_CHECKS = [
  { name: "list", hash: "#/councils", override: {}, want: ["Call a council", "Convene…", "waits for your pick", "decided", "aborted", "11 calls · $0.024", "it never acts"], not: ["Pick…"] },
  { name: "awaiting", hash: `#/councils/${CS}`, override: {}, want: ["Is the migration the cause", "persona of supervisor", "verified", "unverified", "n = 25", "Keep the destructive migration gate", "answers #1",
    "Options", "Run destructive-migration deploys through the workflow first", "62%", "recovery-manager: the sample is small", "repository task", "no change", "Pick…", "Dismiss…", "11 of 16 model calls", "$0.024 of $0.100"], not: ["Proposal draft", "Call a council"] },
  { name: "decided", hash: `#/councils/${CS2}`, override: {}, want: ["Proposal draft", "owner_confirm, owner_click_to_promote", "your pick", "It waits for your confirmation as", "sha256 aaaaaaaaaaaa", `R2 councils/${CS2}.json`], not: ["Pick…", "Dismiss…"] },
  { name: "proposed", hash: `#/councils/${CS4}`, override: {}, want: ["Proposed by an agent", "signal-analyst", "a KPI regression", "z -3.4", "report/rpt_s1#metrics", "Begin…", "Dismiss…", "proposed, waits for you", "only you begin it"], not: ["Pick…", "Options"] },
  { name: "proposed-operator", hash: `#/councils/${CS4}`, override: { "/api/whoami": OPERATOR }, want: ["Proposed by an agent"], not: ["Begin…", "Dismiss…"] },
  { name: "proposal-draft", hash: `#/proposals/${TP}`, override: {}, want: ["Raise the daily deploy limit to 12", "waits for you", "policy parameter", "daily-deploy-limit", "value", "12", "native_deploy_failure_rate: 0.12 → 0.04 over 14d", "set_policy_parameter", "Confirm…", "Reject…", "a council", "Typed proposals"], not: [] },
  { name: "proposal-handed-off", hash: `#/proposals/${TP2}`, override: {}, want: ["handed off", "the evolver", "int_0123456789ab", "decided"], not: ["Confirm…", "Reject…"] },
  { name: "proposal-operator", hash: `#/proposals/${TP}`, override: { "/api/whoami": OPERATOR }, want: ["Raise the daily deploy limit to 12"], not: ["Confirm…", "Reject…"] },
  { name: "autonomy", hash: "#/autonomy", override: {}, want: ["Autonomy dial", "Deploys", "lowered after a regression", "rolled back after the deploy", "Merges into main", "ready to rise to on consensus", "34 executions · 100% · 0 regression(s), 14 days", "your note: watch merges", "Trading", "never rises above your click", "Set…", "Held by the dial", "deploy_commit"], not: [] },
  { name: "autonomy-operator", hash: "#/autonomy", override: { "/api/whoami": OPERATOR }, want: ["Autonomy dial", "Deploys"], not: ["Set…"] },
  { name: "council-link", hash: `#/councils/${CS2}`, override: {}, want: [`typed proposal ${TP2}`], not: [] },
  { name: "operator", hash: `#/councils/${CS}`, override: { "/api/whoami": OPERATOR }, want: ["Options", "Run destructive-migration deploys through the workflow first"], not: ["Pick…", "Dismiss…", "Call a council", "Send to the council"] },
];
for (const width of [390, 1440]) {
  for (const check of COUNCIL_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => problems.push(`${width}px councils/${check.name} page error: ${e.message}`));
    await page.goto(`${base}${check.hash}`);
    await page.waitForTimeout(700);
    const main = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
    for (const w of check.want) if (!main.includes(w)) problems.push(`${width}px ${check.hash} (${check.name}): missing "${w}"`);
    for (const w of check.not) if (main.includes(w)) problems.push(`${width}px ${check.hash} (${check.name}): shows "${w}"`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px ${check.hash} (${check.name}): horizontal scroll of ${overflow}px`);
    if (check.name === "awaiting") {
      const links = await page.evaluate(() => [...document.querySelectorAll("main a[href^='#/']")].map((a) => a.getAttribute("href")));
      if (!links.includes("#/consensus")) problems.push(`${width}px councils: no evidence link to #/consensus`);
    }
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-councils-${check.name}.png`), fullPage: true });
    await page.close();
  }
}
// CT1 (2026-11-25): External intents on #/proposals. The owner sees the waiting intent with Close…, an operator does not;
// a refused close shows the kernel's error inline (role="alert") and keeps the row; an accepted one posts {reason} only
// and removes the row.
const XCLOSE_CHECKS = 5; // + Issue #327 C3: the step buttons, the Archive and its history
for (const width of [390, 1440]) {
  OVERRIDE = {};
  for (const who of ["owner", "operator"]) {
    OVERRIDE = who === "operator" ? { "/api/whoami": OPERATOR } : {};
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => problems.push(`${width}px proposals/external-${who} page error: ${e.message}`));
    await page.goto(`${base}#/proposals`);
    await page.waitForTimeout(700);
    const main = await page.evaluate(() => document.querySelector('main [aria-label="External intents"]')?.textContent ?? "");
    for (const w of ["External intents", "Add a 15-minute ATR volatility filter for zone_pullback entries", "cryptophys-adm/xauusd-ai-trading-assistant", "adr_0018_x1_x2", "waiting external",
      // Issue #327 C3: state, last update (time, ref, note) and next actor of an assigned task.
      "Tighten the session filter", "proposed", "PR #661", "PR opened", "next: owner/orchestrator", "next: owner"]) {
      if (!main.includes(w)) problems.push(`${width}px #/proposals (external-${who}): missing "${w}"`);
    }
    if (main.includes("undeclared worker: x")) problems.push(`${width}px #/proposals (external-${who}): lists a queued intent`);
    if (main.includes("An expired council task")) problems.push(`${width}px #/proposals (external-${who}): lists a closed intent`);
    if (who === "operator" && /Close…|Start…|Merged…|Refuse…/.test(main)) problems.push(`${width}px #/proposals (external-operator): shows an owner button`);
    if (who === "owner" && !(main.includes("Start…") && main.includes("Merged…") && main.includes("Refuse…"))) problems.push(`${width}px #/proposals (external-owner): the step buttons are missing`);
    const archive = await page.evaluate(() => document.querySelector('main [aria-label="Archive"]')?.textContent ?? "");
    for (const w of ["Archive", "undeclared worker: x", "An expired council task", "expired", "next: none"]) if (!archive.includes(w)) problems.push(`${width}px #/proposals (archive-${who}): missing "${w}"`);
    await page.click('main [aria-label="Archive"] button:has-text("An expired council task")');
    await page.waitForTimeout(400);
    const hist = await page.evaluate(() => document.querySelector('main [aria-label="Archive"] ol')?.textContent ?? "");
    if (!(hist.includes("queued external") && hist.includes("from waiting external"))) problems.push(`${width}px #/proposals (archive-${who}): the history is not shown (${hist})`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px #/proposals (external-${who}): horizontal scroll of ${overflow}px`);
    if (who === "owner") {
      const posts = [];
      let answer = { status: 400, body: { error: "reason_carries_price", message: "the reason carries a price-like number (3 digits or more); words only" } };
      await page.route(`**/console/api/kernel/v1/evolution/intents/${XI}/close`, async (route) => {
        posts.push({ method: route.request().method(), body: route.request().postData() });
        await route.fulfill({ status: answer.status, contentType: "application/json", body: JSON.stringify(answer.body) });
      });
      await page.click('main button:text-is("Close…")');
      await page.waitForTimeout(200);
      const hint = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
      if (!hint.includes("Words only, no prices; the moderator in xauusd reads this reason.")) problems.push(`${width}px #/proposals: the close box has no hint`);
      const box = page.locator(`textarea[aria-label="Reason for closing ${XI}"]`);
      if (await box.getAttribute("maxlength") !== "300") problems.push(`${width}px #/proposals: the close reason is not limited to 300`);
      await box.fill("closed at 4095");
      if (!(await page.evaluate(() => document.querySelector("main")?.textContent ?? "")).includes("(14/300)")) problems.push(`${width}px #/proposals: no live counter`);
      await page.click('main button:text-is("Submit")');
      await page.waitForTimeout(400);
      const alert = await page.evaluate(() => [...document.querySelectorAll('main [role="alert"]')].map((e) => e.textContent).join(" | "));
      if (!alert.includes("reason_carries_price")) problems.push(`${width}px #/proposals: a refused close shows no inline alert (${alert})`);
      answer = { status: 200, body: { intent_id: XI, state: "closed", changed: true, update_id: "evu_1" } };
      OVERRIDE = { "/api/kernel/v1/evolution": { ...MOCK["/api/kernel/v1/evolution"], intents: MOCK["/api/kernel/v1/evolution"].intents.map((i) => (i.intent_id === XI ? { ...i, state: "closed" } : i)) } };
      await box.fill("not supported by the replay");
      await page.click('main button:text-is("Submit")');
      await page.waitForTimeout(600);
      const after = await page.evaluate(() => document.querySelector('main [aria-label="External intents"]')?.textContent ?? "");
      if (after.includes("Add a 15-minute ATR volatility filter for zone_pullback entries")) problems.push(`${width}px #/proposals: the closed intent is still listed`);
      if (posts.length !== 2 || posts.some((p) => p.method !== "POST") || posts[1]?.body !== JSON.stringify({ reason: "not supported by the replay" })) problems.push(`${width}px #/proposals: close requests were ${JSON.stringify(posts)}`);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-proposals-external.png`), fullPage: true });
    }
    await page.close();
  }
}
OVERRIDE = {};
// HAIC push hub: under the Console's CSP, the council page opens one same-origin WebSocket, subscribes to its council,
// shows "live", and reloads the council when the hub signals a change; the Owner page subscribes to the inbox.
{
  CSP_ON = true;
  OVERRIDE = {};
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const csp = [];
  page.on("console", (m) => { if (/Content Security Policy|Refused to connect/i.test(m.text())) csp.push(m.text()); });
  page.on("pageerror", (e) => problems.push(`hub page error: ${e.message}`));
  const subscribed = [];
  let hubSocket = null;
  await page.routeWebSocket(/\/console\/api\/kernel\/v1\/hub$/, (ws) => {
    hubSocket = ws;
    ws.onMessage((m) => { try { const o = JSON.parse(String(m)); subscribed.push(`${o.op} ${o.channel}`); ws.send(JSON.stringify({ kind: "subscribed", channel: o.channel })); } catch { /* not ours */ } });
  });
  let detailGets = 0;
  page.on("request", (r) => { if (r.url().endsWith(`/api/kernel/v1/councils/${CS}`)) detailGets += 1; });
  await page.goto(`${base}#/councils/${CS}`);
  await page.waitForTimeout(900);
  const main = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
  if (!main.includes("live")) problems.push(`hub: the council page does not show "live"`);
  if (!subscribed.includes(`subscribe council:${CS}`) || !subscribed.includes("subscribe councils")) problems.push(`hub: subscriptions were ${JSON.stringify(subscribed)}`);
  const before = detailGets;
  hubSocket?.send(JSON.stringify({ channel: `council:${CS}`, seq: 1, at: at(0), kind: "council_changed", data: { session_id: CS, state: "awaiting_owner", messages: 5 } }));
  await page.waitForTimeout(1500);
  if (detailGets <= before) problems.push(`hub: a change signal did not reload the council (${before} -> ${detailGets})`);
  await page.goto(`${base}#/owner`);
  await page.waitForTimeout(900);
  if (!subscribed.includes("subscribe inbox")) problems.push(`hub: the Owner page did not subscribe to the inbox (${JSON.stringify(subscribed)})`);
  if (csp.length) problems.push(`hub: CSP refused: ${csp.join(" | ")}`);
  await page.close();
  CSP_ON = false;
}
for (const width of [390, 1440]) {
  for (const check of OWNER_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => problems.push(`${width}px owner/${check.name} page error: ${e.message}`));
    await page.goto(`${base}${check.hash ?? "#/owner"}`);
    await page.waitForTimeout(700);
    // textContent, not innerText: section titles are upper-cased by CSS.
    const main = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
    for (const w of check.want) if (!main.includes(w)) problems.push(`${width}px #/owner (${check.name}): missing "${w}"`);
    for (const w of check.not) if (main.includes(w)) problems.push(`${width}px #/owner (${check.name}): shows "${w}"`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px #/owner (${check.name}): horizontal scroll of ${overflow}px`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-owner-${check.name}.png`), fullPage: true });
    await page.close();
  }
}
// ADR Steward step 5 (docs/design/ADR-STEWARD.md §6): the Vision page's ADR panel, filled, with a row opened by
// #/vision/adr/0012, and its honest states: no pass yet (an empty list), no table yet (available: false), and the
// Steward not registered or suspended. The proven share of a bar is solid and the asserted share hatched; a planned
// ADR without phases draws no bar; an empty or unavailable list shows no number at all. In English (owner 2026-11-17,
// "all in english please").
const ADR_PANEL_TITLE = "ADR — Architecture Decision Records";
const adrList = (o) => ({ schema: "adr.progress-view.v1", available: true, steward: ADR_STEWARD, adrs: ADR_ROWS, ...o });
const ADR_CHECKS = [
  // Step 6: the AI explanations of the day against the cap, from steward.ai_today; "—" while the kernel cannot read them.
  { name: "filled", hash: "vision", override: { "/api/kernel/v1/adr": adrList({ steward: { ...ADR_STEWARD, ai_today: { used: 2, cap: 6 } } }) },
    want: [ADR_PANEL_TITLE, "read-only · computed from evidence, not AI guesses · updated 2026-11-17 22:37 UTC", "Steward: active", "AI today: 2/6", "done", "in progress (18 of 26 phases)", "69%", "46% proven",
      "deferred", "held (1 of 5 phases)", "planned", "Waiting for the owner's click: 1", "First live run of a part B path"],
    not: ["No Steward pass yet", "The Steward has not run yet", "not recognized"], numbers: true },
  { name: "open row", hash: "vision/adr/0012", override: {}, open: "0012",
    want: [ADR_PANEL_TITLE, "Phases", "G1 ◆", "G2 ●", "G4B ○", "proven", "asserted by document", "open", "Blockers", "GB: the GitHub side is not dated", "Next step", "Waiting for the owner's click → Open the Owner page",
      "outside the platform", "rev 14 · 2026-11-17 21:56 UTC", "rev 13 · in progress · 65%", "Explanation (automatic text)", "0012: 18 of 26 phases complete", "earliest 2026-11-17 14:12 UTC", "ev:consensus/cns_00000000…", "Gate 4 part B"],
    not: ["could not be read"], numbers: true },
  { name: "no pass yet", hash: "vision/adr", override: { "/api/kernel/v1/adr": adrList({ steward: { ...ADR_STEWARD, last_pass_at: null, last_full_pass_at: null }, adrs: [] }) },
    want: [ADR_PANEL_TITLE, "No Steward pass yet", "updated —", "Steward: active", "AI today: —"], not: ["done", "in progress", "proven", "0012"] },
  { name: "unavailable", hash: "vision", override: { "/api/kernel/v1/adr": adrList({ available: false, steward: { ...ADR_STEWARD, status: "not_registered", last_pass_at: null, last_full_pass_at: null }, adrs: [] }) },
    want: [ADR_PANEL_TITLE, "The Steward has not run yet", "Steward: not registered", "Steward not registered: no new pass runs."], not: ["No Steward pass yet", "done", "in progress (", "proven", "Steward: active"] },
  { name: "not registered", hash: "vision", override: { "/api/kernel/v1/adr": adrList({ steward: { ...ADR_STEWARD, status: "not_registered", last_pass_at: null, last_full_pass_at: null }, adrs: [] }) },
    want: ["No Steward pass yet", "Steward: not registered"], not: ["Steward: active", "The Steward has not run yet"] },
  { name: "suspended", hash: "vision", override: { "/api/kernel/v1/adr": adrList({ steward: { ...ADR_STEWARD, status: "suspended" } }) },
    want: ["Steward: suspended", "Steward suspended: no new pass runs; the last stored documents are shown (last pass 2026-11-17 22:37 UTC)", "in progress (18 of 26 phases)"], not: ["Steward: active"], numbers: true },
  // The Vision page's own panels fail to load: the ADR panel still renders (§6.2).
  { name: "no vision", hash: "vision", override: { "/api/kernel/v1/vision": { schema: "organism.vision-view.v1", status: "invalid", vision: null, problems: ["vision.schema: x"] } },
    want: [ADR_PANEL_TITLE, "in progress (18 of 26 phases)"], not: [], numbers: true },
];
for (const width of [390, 1440]) {
  for (const check of ADR_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const requested = [];
    page.on("pageerror", (e) => problems.push(`${width}px adr/${check.name} page error: ${e.message}`));
    page.on("request", (r) => requested.push(new URL(r.url()).pathname));
    await page.goto(`${base}#/${check.hash}`);
    await page.waitForTimeout(800);
    if (check.open) {
      // The phase chips expand to the phase list.
      await page.click(`[data-testid="adr-detail-${check.open}"] button[aria-expanded]`);
      await page.waitForTimeout(200);
    }
    const panel = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="adr-panel"]');
      if (!el) return null;
      const seg = (k) => [...el.querySelectorAll(`[data-adr-seg="${k}"]`)];
      return { text: el.textContent ?? "", proven: seg("proven").length, hatched: seg("asserted").filter((s) => getComputedStyle(s).backgroundImage.includes("repeating-linear-gradient")).length,
        asserted: seg("asserted").length, dashed: ["0018", "0019"].filter((id) => document.getElementById(`adr-${id}`)?.className.includes("border-dashed")).length,
        planned: document.getElementById("adr-0019")?.textContent ?? null, top: el.getBoundingClientRect().top,
        bottom: Math.abs(window.scrollY + window.innerHeight - document.documentElement.scrollHeight) <= 2 };
    });
    if (!panel) { problems.push(`${width}px #/${check.hash} (adr ${check.name}): no ADR panel`); await page.close(); continue; }
    for (const w of check.want) if (!panel.text.includes(w)) problems.push(`${width}px #/${check.hash} (adr ${check.name}): missing "${w}"`);
    for (const w of check.not) if (panel.text.includes(w)) problems.push(`${width}px #/${check.hash} (adr ${check.name}): shows "${w}"`);
    if (check.numbers) {
      if (panel.proven !== 4 || panel.asserted !== 4 || panel.hatched !== 4) problems.push(`${width}px adr ${check.name}: bars ${panel.proven} solid / ${panel.asserted} asserted (${panel.hatched} hatched), expected 4 bars, the planned ADR without one`);
      if (panel.dashed !== 2) problems.push(`${width}px adr ${check.name}: the held and planned rows are not drawn apart (${panel.dashed} of 2)`);
      if (panel.planned === null || !panel.planned.includes("—") || /\d%/.test(panel.planned)) problems.push(`${width}px adr ${check.name}: the planned ADR shows a number: ${panel.planned}`);
    } else if (/\d+ ?%|\d+ of \d+/.test(panel.text)) problems.push(`${width}px adr ${check.name}: a number without a document: ${panel.text.slice(0, 160)}`);
    if (!requested.some((u) => u.endsWith("/api/kernel/v1/adr"))) problems.push(`${width}px adr ${check.name}: GET /v1/adr was not read`);
    if (check.open && !requested.some((u) => u.endsWith(`/api/kernel/v1/adr/${check.open}`))) problems.push(`${width}px adr ${check.name}: GET /v1/adr/${check.open} was not read`);
    if (!check.open && requested.some((u) => /\/api\/kernel\/v1\/adr\/\d{4}$/.test(u))) problems.push(`${width}px adr ${check.name}: a closed panel read a detail`);
    // #/vision/adr and #/vision/adr/<id> scroll to the panel (or its row).
    if (check.hash.startsWith("vision/adr") && panel.top > 450 && !panel.bottom) problems.push(`${width}px adr ${check.name}: #/${check.hash} did not scroll to the panel (top ${Math.round(panel.top)})`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px #/${check.hash} (adr ${check.name}): horizontal scroll of ${overflow}px`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-adr-${check.name.replace(/ /g, "_")}.png`), fullPage: true });
    await page.close();
  }
}
OVERRIDE = {};
// Owner 2026-11-15 ("tombol Edit tidak berfungsi"): Services & Drift is read only. A click on a service opens its
// detail, a bottom sheet on a phone and a side panel on a desktop, with measured values only; a value that was not
// measured reads "not measured", never a number. The Edit form is gone and an untagged version is labelled as such.
const DETAIL_CHECKS = [
  { name: "measured", service: "cryptophys-platform-api", override: {},
    want: ["Drift", "in sync", "registry heartbeat", "version_mismatch", "Error rate", "CPU p99", "stored hours", "D1 is not attributed to a Worker", "account-wide 41.2 · estimated",
      "d4c3b2a1f0e9", "native deploy", "6fafa095ce3e", "stale: no workflow run finished within 3 hours", "summarize_platform_overview", "council seat", "300 errors in 1000 requests"],
    not: ["Edit", "Update service", "Set desired version"], sparks: 3 },
  { name: "not measured", service: "cryptophys-home", override: {},
    want: ["disabled", "not measured", "no vitals stored for this Worker", "none among the last 100 recorded", "not in the genome of main", "None for this Worker in the last 7 days."],
    not: ["0.00 %", " ms", "registry heartbeat"], sparks: 0, unmeasured: 6 },
  { name: "nothing measured", service: "cryptophys-platform-api",
    override: { "/api/platform/v1/observer": { schema: "observer.v1", configured: false, available: false, organs: [], anomalies: [], deploys: [] }, "/api/forge/v1/forge/census": { census: [] }, "/api/orchestrator/v1/deployments": { requests: [], deploys: [] } },
    want: ["the Observer is not configured", "no census taken", "none among the last 100 requests"], not: ["0.00 %", " ms", "41.2"], sparks: 0, unmeasured: 5 },
];
for (const width of [390, 1440]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.on("pageerror", (e) => problems.push(`${width}px infrastructure page error: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 400) problems.push(`${width}px infrastructure HTTP ${r.status()} ${r.url()}`); });
  OVERRIDE = {};
  await page.goto(`${base}#/infrastructure`);
  await page.waitForTimeout(700);
  const main = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
  for (const w of ["Minutes since last probe", "untagged version (dashboard change)", "more · up to", "Observe now"]) if (!main.includes(w)) problems.push(`${width}px #/infrastructure: missing "${w}"`);
  for (const w of ["Edit", "Update service", "Set desired version", "other ("]) if (main.includes(w)) problems.push(`${width}px #/infrastructure: still shows "${w}"`);
  await page.close();
  for (const check of DETAIL_CHECKS) {
    OVERRIDE = check.override;
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    p.on("pageerror", (e) => problems.push(`${width}px detail/${check.name} page error: ${e.message}`));
    await p.goto(`${base}#/infrastructure`);
    await p.waitForTimeout(700);
    await p.click(`[aria-label="Details of ${check.service}"]`);
    await p.waitForTimeout(500);
    const sheet = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="service-detail"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { text: el.textContent ?? "", top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, sparks: el.querySelectorAll("svg[role=img]").length, vw: window.innerWidth, vh: window.innerHeight };
    });
    if (!sheet) { problems.push(`${width}px detail (${check.name}): no detail panel opened`); await p.close(); continue; }
    for (const w of check.want) if (!sheet.text.includes(w)) problems.push(`${width}px detail (${check.name}): missing "${w}"`);
    for (const w of check.not) if (sheet.text.includes(w)) problems.push(`${width}px detail (${check.name}): shows "${w}"`);
    if (sheet.sparks < check.sparks) problems.push(`${width}px detail (${check.name}): ${sheet.sparks} sparklines, expected ${check.sparks}`);
    if (check.sparks === 0 && sheet.sparks > 0) problems.push(`${width}px detail (${check.name}): draws ${sheet.sparks} sparklines without a measured series`);
    const unmeasured = (sheet.text.match(/not measured/g) ?? []).length;
    if (check.unmeasured && unmeasured < check.unmeasured) problems.push(`${width}px detail (${check.name}): ${unmeasured} "not measured", expected at least ${check.unmeasured}`);
    // A bottom sheet on a phone (full width, on the bottom edge), a side panel on a desktop (right edge, full height).
    if (width < 1024 && !(Math.abs(sheet.bottom - sheet.vh) <= 1 && sheet.left <= 1 && Math.abs(sheet.right - sheet.vw) <= 1 && sheet.top > 0)) problems.push(`${width}px detail (${check.name}): not a bottom sheet (${JSON.stringify(sheet).slice(-120)})`);
    if (width >= 1024 && !(Math.abs(sheet.right - sheet.vw) <= 1 && sheet.top <= 1 && Math.abs(sheet.bottom - sheet.vh) <= 1 && sheet.width <= 520)) problems.push(`${width}px detail (${check.name}): not a side panel (${JSON.stringify(sheet).slice(-120)})`);
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px detail (${check.name}): horizontal scroll of ${overflow}px`);
    if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `${width}-infrastructure-${check.name.replace(/ /g, "_")}.png`) });
    await p.keyboard.press("Escape");
    await p.waitForTimeout(200);
    if (await p.$('[data-testid="service-detail"]')) problems.push(`${width}px detail (${check.name}): Escape does not close it`);
    await p.close();
  }
}
// The Organism page's Telemetry tab (frontend mockup 2026-11-22, owner approved): two reads of GET /v1/telemetry (the
// syscalls by agent or capability, and the cron jobs), the hours before the first point hatched, the tail folded into
// Other (top 3 agents, top 2 capabilities), "—" for a null, an explicit "not configured" state, and an error box with
// Retry for the one read that failed while the other still draws.
const TELEMETRY_OFF = Object.fromEntries([TELEMETRY, ...["24h", "7d"].flatMap((w) => ["agent", "capability", "job"].map((g) => tq(w, g)))].map((k) => {
  const [, qs = "window=24h&group=agent"] = k.split("?");
  const p = new URLSearchParams(qs);
  return [k, telemetryOff(p.get("window"), p.get("group"))];
}));
const TELEMETRY_CHECKS = [
  { name: "agent 24h", override: {}, reads: [tq("24h", "agent"), tq("24h", "job")], series: 4, hatched: { hours: 6, cron: 6 }, deploys: 2,
    want: ["Organism · telemetry", "Syscalls per hour · by agent · 24h", "Other (3)", "supervisor", "in Other", "Deny and fail rate · by agent", "Syscall latency p50–p95 · by agent",
      "Cron duration p50–p95 · 24h", "Failed cron runs per hour · 24h", "supervisor_cycle", "report_relay", "▾ 785b0e2", "42 ms", "of 374 runs", "no data", "top 3 agents"],
    not: ["Telemetry is not configured", "Could not load this page", "neuron", "token"] },
  { name: "capability", override: {}, click: 'button[aria-pressed]:text-is("capability")', reads: [tq("24h", "capability")], series: 3, hatched: { hours: 6, cron: 6 }, deploys: 2,
    want: ["Syscalls per hour · by capability · 24h", "Other (2)", "consensus.propose", "memory.write", "top 2 capabilities"], not: ["Other (3)", "Telemetry is not configured"] },
  { name: "7d", override: {}, click: 'button[aria-pressed]:text-is("7d")', reads: [tq("7d", "agent"), tq("7d", "job")], series: 4, hatched: { hours: 6, cron: 6 }, deploys: 2,
    want: ["Syscalls per hour · by agent · 7d", "Failed cron runs per hour · 7d", "Other (3)"], not: ["Telemetry is not configured"] },
  { name: "not configured", override: TELEMETRY_OFF, reads: [tq("24h", "agent"), tq("24h", "job")], series: null, hatched: null, deploys: 0, dashes: 5,
    want: ["Telemetry is not configured", "AE_TELEMETRY_TOKEN", "syscalls are not measured", "cron runs are not measured"], not: ["Syscalls per hour", "Failed cron runs per hour", "Cron duration", "Deny and fail rate", " ms"] },
  { name: "job read fails", override: { [tq("24h", "job")]: { __status: 500, error: "telemetry_read_failed" } }, reads: [tq("24h", "agent"), tq("24h", "job")], series: 4, hatched: { hours: 6, cron: 0 }, deploys: 2, retry: tq("24h", "job"),
    want: ["Could not load this page.", "telemetry_read_failed", "Retry", "Syscalls per hour · by agent · 24h"], not: ["Telemetry is not configured", "supervisor_cycle"] },
];
for (const width of [390, 1440]) {
  for (const check of TELEMETRY_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
    const requested = [];
    page.on("pageerror", (e) => problems.push(`${width}px telemetry/${check.name} page error: ${e.message}`));
    page.on("request", (r) => { const u = new URL(r.url()); requested.push(`${u.pathname.replace(/^\/console/, "")}${u.search}`); });
    // Both reads answered and the charts measured their width (a wide page at a device scale of 2 takes longer).
    const drawn = () => page.waitForFunction(() => document.querySelectorAll('[data-testid="telemetry-tab"] [data-telemetry="not-configured"], [data-testid="telemetry-tab"] svg[data-series], [data-testid="telemetry-tab"] [role="alert"]').length >= 1
      && !document.querySelector('[data-testid="telemetry-tab"] .animate-pulse'), null, { timeout: 8000 }).catch(() => {});
    await page.goto(`${base}#/organism/telemetry`);
    await page.waitForTimeout(900);
    await drawn();
    if (check.click) { await page.click(check.click); await page.waitForTimeout(700); await drawn(); }
    await page.waitForTimeout(300);
    const tab = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="telemetry-tab"]');
      if (!el) return null;
      const n = (sel) => el.querySelectorAll(sel).length;
      const count = (sel) => [...el.querySelectorAll(sel)].map((e) => Number(e.getAttribute("data-nodata-count")));
      return { text: el.textContent ?? "", series: el.querySelector("svg[data-series]")?.getAttribute("data-series") ?? null, hours: count('[data-nodata="hours"]'), cron: count('[data-nodata="cron"]'),
        deploys: n("[data-deploy]"), tiles: [...el.querySelectorAll("[data-telemetry-tile]")].map((t) => t.querySelector(".mono")?.textContent ?? ""),
        tab: document.querySelector('nav[aria-label="Organism tabs"] [aria-current="page"]')?.textContent ?? null };
    });
    if (!tab) { problems.push(`${width}px telemetry (${check.name}): no Telemetry tab`); await page.close(); continue; }
    if (tab.tab !== "Telemetry") problems.push(`${width}px telemetry (${check.name}): the current tab is ${tab.tab}`);
    for (const w of check.want) if (!tab.text.includes(w)) problems.push(`${width}px telemetry (${check.name}): missing "${w}"`);
    for (const w of check.not) if (tab.text.includes(w)) problems.push(`${width}px telemetry (${check.name}): shows "${w}"`);
    if (tab.tiles.length !== 5) problems.push(`${width}px telemetry (${check.name}): ${tab.tiles.length} tiles, expected 5`);
    if (check.dashes && tab.tiles.filter((t) => t === "—").length !== check.dashes) problems.push(`${width}px telemetry (${check.name}): tiles ${JSON.stringify(tab.tiles)}, expected every value "—"`);
    if (!check.dashes && !tab.text.includes("—")) problems.push(`${width}px telemetry (${check.name}): a null value is not shown as "—"`);
    if (String(check.series ?? null) !== String(tab.series)) problems.push(`${width}px telemetry (${check.name}): ${tab.series} stacked series, expected ${check.series} (the tail folded into Other)`);
    if (check.hatched) {
      if (!tab.hours.length || tab.hours.some((h) => h !== check.hatched.hours)) problems.push(`${width}px telemetry (${check.name}): hours before the first point hatched ${JSON.stringify(tab.hours)}, expected ${check.hatched.hours}`);
      if ((check.hatched.cron ? [check.hatched.cron] : []).join() !== tab.cron.join()) problems.push(`${width}px telemetry (${check.name}): cron grid hatched ${JSON.stringify(tab.cron)}, expected ${check.hatched.cron}`);
    } else if (tab.hours.length || tab.cron.length) problems.push(`${width}px telemetry (${check.name}): hatches hours without a measured window`);
    if (tab.deploys !== check.deploys) problems.push(`${width}px telemetry (${check.name}): ${tab.deploys} deploy markers, expected ${check.deploys}`);
    for (const r of check.reads) if (!requested.includes(r)) problems.push(`${width}px telemetry (${check.name}): ${r} was not read`);
    const api = requested.filter((u) => u.startsWith("/api/kernel/v1/telemetry") || u.startsWith("/api/kernel/v1/metabolism"));
    if (api.some((u) => !u.startsWith("/api/kernel/v1/telemetry?"))) problems.push(`${width}px telemetry (${check.name}): the tab read ${JSON.stringify(api)}`);
    if (check.retry) {
      const before = requested.filter((u) => u === check.retry).length;
      await page.click('[role="alert"] button:text-is("Retry")');
      await page.waitForTimeout(500);
      if (requested.filter((u) => u === check.retry).length <= before) problems.push(`${width}px telemetry (${check.name}): Retry did not read ${check.retry} again`);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px #/organism/telemetry (${check.name}): horizontal scroll of ${overflow}px`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-telemetry-${check.name.replace(/ /g, "_")}.png`), fullPage: true });
    await page.close();
  }
}
OVERRIDE = {};
// AIR1 (2026-11-25): the model router panel. The owner sees Beam on with today's rows and the fallbacks by reason and can
// turn it off (typed phrase BEAM OFF, body {system: "cerebrum", state: "off"}); an operator sees no switch; after a paid
// sign the owner is offered only a capped or a confirmed free turn-on; a failed read shows the kernel's error with Retry.
// Owner 2026-11-26: the same panel carries the three systems' switches (rows: what each system's row must and must not say).
const rowText = (system) => document.querySelector(`main [data-beam-system="${system}"]`)?.textContent ?? "";
const ROUTER_CHECKS = [
  { name: "owner on", override: {}, want: ["Model router · Beam for Cerebrum, CTA and xauusd", "on", "chat_answer", "council_position", "Beam", "Workers AI", "unreachable or unusable answer: 2", "breaker open: 4", "Cerebrum's share used: 1", "37 / 500", "Turn off…", "21 calls"], not: ["Only the owner turns Beam on or off.", "A paid sign stopped Beam"],
    rows: { cerebrum: { want: ["Beam is on", "Turn off…", "The kernel's own router."], not: ["Turn on (free only)…"] }, cta: { want: ["Beam is off (never turned on)", "not connected yet", "Turn on (free only)…", "Turn on (paid, capped)…"], not: ["Turn off…"] }, xauusd: { want: ["Beam is on", "last read this switch", "Turn off…"], not: ["not connected yet", "Turn on (free only)…"] } } },
  { name: "operator", override: { "/api/whoami": OPERATOR }, want: ["Model router · Beam for Cerebrum, CTA and xauusd", "Only the owner turns Beam on or off.", "not connected yet"], not: ["Turn off…", "Turn on (free only)…", "Turn on (paid, capped)…", "Turn on free (not a charge)…"] },
  { name: "off_paid", override: { "/api/kernel/v1/model-router": routerFixture("off_paid") }, want: ["off (a paid sign)", "paid sign: http_402", "Turn on (paid, capped)…", "Turn on free (not a charge)…", "After a paid sign Beam turns on only with a paid cap, or free only once you confirm it was not a charge.", "A paid sign stopped Beam for every system"], not: ["Turn on (free only)…"],
    rows: { cerebrum: { want: ["Beam is off (a paid sign)", "Turn on free (not a charge)…"], not: ["Turn on (free only)…", "Turn off…"] }, cta: { want: ["Beam is off (a paid sign)", "Turn on free (not a charge)…"], not: ["Turn off…"] }, xauusd: { want: ["Beam is off (a paid sign)", "Turn on free (not a charge)…"], not: ["Turn on (free only)…", "Turn off…"] } } },
  { name: "read fails", override: { "/api/kernel/v1/model-router": { __status: 502, error: "model_router_unavailable" } }, want: ["model_router_unavailable", "Retry"], not: ["Turn off…"] },
];
for (const width of [390, 1440]) {
  for (const check of ROUTER_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => problems.push(`${width}px model-router/${check.name} page error: ${e.message}`));
    await page.goto(`${base}#/organism/telemetry`);
    await page.waitForTimeout(900);
    const main = await page.evaluate(() => document.querySelector("main")?.textContent ?? "");
    for (const w of check.want) if (!main.includes(w)) problems.push(`${width}px model router (${check.name}): missing "${w}"`);
    for (const w of check.not) if (main.includes(w)) problems.push(`${width}px model router (${check.name}): shows "${w}"`);
    for (const [system, c] of Object.entries(check.rows ?? {})) {
      const t = await page.evaluate(rowText, system);
      if (!t) problems.push(`${width}px model router (${check.name}): no ${system} row`);
      for (const w of c.want) if (!t.includes(w)) problems.push(`${width}px model router (${check.name}) ${system} row: missing "${w}"`);
      for (const w of c.not) if (t.includes(w)) problems.push(`${width}px model router (${check.name}) ${system} row: shows "${w}"`);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px #/organism/telemetry (model router ${check.name}): horizontal scroll of ${overflow}px`);
    if (check.name === "owner on") {
      const posts = [];
      await page.route("**/console/api/kernel/v1/model-router/state", async (route) => {
        posts.push({ method: route.request().method(), body: route.request().postData() });
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ changed: true, status: routerFixture("off_owner") }) });
      });
      await page.click('main [data-beam-system="cerebrum"] button:text-is("Turn off…")');
      await page.waitForTimeout(300);
      const dialog = await page.evaluate(() => document.querySelector('[role="dialog"]')?.textContent ?? "");
      if (!dialog.includes("BEAM OFF")) problems.push(`${width}px model router: the off dialog asks for no BEAM OFF phrase (${dialog.slice(0, 120)})`);
      if (!dialog.includes("Turn Beam off for Cerebrum")) problems.push(`${width}px model router: the off dialog does not name Cerebrum (${dialog.slice(0, 120)})`);
      await page.fill('[role="dialog"] input', "BEAM OFF");
      await page.click('[role="dialog"] button:text-is("Confirm")');
      await page.waitForTimeout(500);
      if (posts.length !== 1 || posts[0].method !== "POST" || posts[0].body !== JSON.stringify({ system: "cerebrum", state: "off" })) problems.push(`${width}px model router: off requests were ${JSON.stringify(posts)}`);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-model-router.png`), fullPage: true });
    }
    if (check.name === "off_paid") {
      const disabled = await page.evaluate(() => [...document.querySelectorAll('main [data-beam-system="cerebrum"] button')].find((b) => b.textContent === "Turn on (paid, capped)…")?.hasAttribute("disabled"));
      if (disabled !== true) problems.push(`${width}px model router (off_paid): the capped turn-on is enabled without a cap`);
      // Coordinator review 2026-11-25: the free turn-on after a paid sign asks for BEAM ON FREE and sends confirm_free: true.
      const posts = [];
      await page.route("**/console/api/kernel/v1/model-router/state", async (route) => {
        posts.push({ method: route.request().method(), body: route.request().postData() });
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ changed: true, status: routerFixture("on") }) });
      });
      await page.click('main [data-beam-system="cerebrum"] button:text-is("Turn on free (not a charge)…")');
      await page.waitForTimeout(300);
      const dialog = await page.evaluate(() => document.querySelector('[role="dialog"]')?.textContent ?? "");
      if (!dialog.includes("BEAM ON FREE")) problems.push(`${width}px model router (off_paid): the free turn-on asks for no BEAM ON FREE phrase (${dialog.slice(0, 120)})`);
      if (!dialog.includes("This clears the paid stop and turns Beam on for Cerebrum only; every other system stays off until you turn it on.")) problems.push(`${width}px model router (off_paid): the free turn-on does not say it turns on Cerebrum only`);
      await page.fill('[role="dialog"] input', "BEAM ON FREE");
      await page.click('[role="dialog"] button:text-is("Confirm")');
      await page.waitForTimeout(500);
      if (posts.length !== 1 || posts[0].method !== "POST" || posts[0].body !== JSON.stringify({ system: "cerebrum", state: "on", mode: "free_only", confirm_free: true })) problems.push(`${width}px model router (off_paid): free turn-on requests were ${JSON.stringify(posts)}`);
    }
    await page.close();
  }
}
OVERRIDE = {};
// Owner 2026-11-26 ("pandu aktifkan beam", "buatkan togglenya di cerebrum > command"): the Beam toggle on Command (#/),
// the compact model router panel. The owner sees the effective state and why, today's Beam and Workers AI calls and the
// fallbacks, and turns Beam off (BEAM OFF) or on (BEAM ON, free only); with the key not set the state reads "disabled (key
// not set)" and the turn-on says the switch waits for it; after a paid sign only the capped or the confirmed free turn-on
// (BEAM ON FREE) is offered; an operator sees the state read only, no switch.
// Owner 2026-11-26 ("tambahkan untuk semua beam toggle dari cta dan juga xauusd di command"): the card has three rows,
// Cerebrum, CTA and xauusd (news_compare), each with its effective state and why and the owner's own switch (the same
// phrases, the dialog naming the system, the body naming it); CTA's and xauusd's rows say "not connected yet" until their
// router reads its switch, else when it last did; a paid sign from any system reads off (a paid sign) on every row.
const keyless = (state, configured) => routerFixture(state, { effective: "disabled", configured: { var_on: true, key_present: false, base_url_valid: true, ...configured },
  state: { state, mode: "free_only", paid_cap_usd: null, spent_usd: 0, updated_by: "migration:0090", updated_at: at(600), reason: null, switch: state } });
const OWNER_ONLY = ["Turn off…", "Turn on (free only)…", "Turn on (paid, capped)…", "Turn on free (not a charge)…"];
const bothRead = (sw) => routerFixture("on", { systems: sysRows("on", { ctaSwitch: sw, xauusdSwitch: sw, cta: { last_status_read_at: at(5) } }) });
const noneRead = routerFixture("on", { systems: sysRows("on", { xauusd: { last_status_read_at: null } }) });
const afterClear = routerFixture("on", { systems: sysRows("on", { ctaSwitch: "off", xauusdSwitch: "off", stopped: ["cta", "xauusd"], cta: { last_status_read_at: at(5) } }) });
const BEAM_CHECKS = [
  { name: "owner on", override: {}, want: ["Beam · Cerebrum, CTA and xauusd", "Cerebrum", "CTA", "xauusd (news_compare)", "MODEL_ROUTER on, key set", "21 calls", "7 calls", "unreachable or unusable answer: 2", "breaker open: 4", "Details →"], not: ["Only the owner turns Beam on or off.", "disabled (", "paid stop · all off"],
    rows: { cerebrum: { want: ["Beam is on", "Turn off…"], not: ["Turn on (free only)…"] }, cta: { want: ["Beam is off (never turned on)", "not connected yet", "Turn on (free only)…", "Turn on (paid, capped)…"], not: ["Turn off…", "last read"] }, xauusd: { want: ["Beam is on", "last read this switch", "Turn off…"], not: ["not connected yet", "Turn on (free only)…"] } },
    flow: { system: "cerebrum", button: "Turn off…", phrase: "BEAM OFF", title: "Turn Beam off for Cerebrum", body: { system: "cerebrum", state: "off" }, reply: routerFixture("off_owner") } },
  { name: "owner cta on", override: {}, want: ["Beam · Cerebrum, CTA and xauusd"], not: [],
    flow: { system: "cta", button: "Turn on (free only)…", phrase: "BEAM ON", title: "Turn Beam on (free only) for CTA", line: "CTA's router is not connected yet: the switch takes effect once it reads it.", body: { system: "cta", state: "on", mode: "free_only" }, reply: bothRead("on") } },
  { name: "owner xauusd off", override: {}, want: ["Beam · Cerebrum, CTA and xauusd"], not: [],
    flow: { system: "xauusd", button: "Turn off…", phrase: "BEAM OFF", title: "Turn Beam off for xauusd (news_compare)", body: { system: "xauusd", state: "off" }, reply: routerFixture("on") } },
  { name: "operator on", override: { "/api/whoami": OPERATOR }, want: ["Beam · Cerebrum, CTA and xauusd", "21 calls", "Only the owner turns Beam on or off."], not: OWNER_ONLY,
    rows: { cerebrum: { want: ["Beam is on"], not: OWNER_ONLY }, cta: { want: ["Beam is off (never turned on)", "not connected yet"], not: OWNER_ONLY }, xauusd: { want: ["Beam is on", "last read this switch"], not: OWNER_ONLY } } },
  { name: "owner both connected", override: { "/api/kernel/v1/model-router": bothRead("on") }, want: [], not: ["not connected yet"],
    rows: { cta: { want: ["Beam is on", "last read this switch", "Turn off…"], not: ["Turn on (free only)…"] }, xauusd: { want: ["Beam is on", "last read this switch", "Turn off…"], not: [] } } },
  { name: "operator none connected", override: { "/api/whoami": OPERATOR, "/api/kernel/v1/model-router": noneRead }, want: ["Only the owner turns Beam on or off."], not: [...OWNER_ONLY, "last read"],
    rows: { cta: { want: ["not connected yet"], not: [] }, xauusd: { want: ["not connected yet"], not: [] } } },
  { name: "owner key not set", override: { "/api/kernel/v1/model-router": keyless("off") }, want: ["MODEL_ROUTER on, key not set"], not: ["Only the owner turns Beam on or off."],
    rows: { cerebrum: { want: ["Beam is disabled (key not set)", "Beam stays disabled (key not set) and Workers AI answers; the owner's switch takes effect once that is fixed.", "Turn on (free only)…", "Turn on (paid, capped)…"], not: ["Turn off…"] }, cta: { want: ["Beam is off (never turned on)"], not: ["disabled"] } },
    flow: { system: "cerebrum", button: "Turn on (free only)…", phrase: "BEAM ON", title: "Turn Beam on (free only) for Cerebrum", body: { system: "cerebrum", state: "on", mode: "free_only" }, reply: keyless("on"), line: "the owner's switch takes effect once that is fixed" } },
  { name: "operator var off", override: { "/api/whoami": OPERATOR, "/api/kernel/v1/model-router": keyless("off", { var_on: false }) }, want: ["Beam is disabled (var off, key not set)", "MODEL_ROUTER off, key not set", "Only the owner turns Beam on or off."], not: OWNER_ONLY },
  { name: "owner off_paid", override: { "/api/kernel/v1/model-router": routerFixture("off_paid") }, want: ["paid sign: http_402", "paid stop · all off", "A paid sign stopped Beam for every system (paid sign: http_402, agent:xauusd-model-router"], not: ["Turn on (free only)…"],
    rows: { cerebrum: { want: ["Beam is off (a paid sign)", "Turn on (paid, capped)…", "Turn on free (not a charge)…"], not: ["Turn on (free only)…", "Turn off…"] }, cta: { want: ["Beam is off (a paid sign)", "Turn on free (not a charge)…"], not: ["Turn off…"] }, xauusd: { want: ["Beam is off (a paid sign)", "Turn on free (not a charge)…"], not: ["Turn off…"] } },
    flow: { system: "xauusd", button: "Turn on free (not a charge)…", phrase: "BEAM ON FREE", title: "Turn Beam on again (free only) for xauusd (news_compare)", line: "This clears the paid stop and turns Beam on for xauusd (news_compare) only; every other system stays off until you turn it on.", body: { system: "xauusd", state: "on", mode: "free_only", confirm_free: true }, reply: routerFixture("on") } },
  { name: "operator off_paid", override: { "/api/whoami": OPERATOR, "/api/kernel/v1/model-router": routerFixture("off_paid") }, want: ["paid stop · all off", "A paid sign stopped Beam for every system", "Only the owner turns Beam on or off."], not: OWNER_ONLY,
    rows: { cerebrum: { want: ["Beam is off (a paid sign)"], not: [] }, cta: { want: ["Beam is off (a paid sign)"], not: [] }, xauusd: { want: ["Beam is off (a paid sign)"], not: [] } } },
  // Coordinator review of 284b275: the owner cleared the stop through Cerebrum (on); CTA and xauusd, which the paid sign
  // turned off, read "off (paid sign); turn on again" with their own switch until the owner turns each on.
  { name: "owner after clear", override: { "/api/kernel/v1/model-router": afterClear }, want: ["Beam · Cerebrum, CTA and xauusd"], not: ["paid stop · all off", "A paid sign stopped Beam", "Turn on free (not a charge)…"],
    rows: { cerebrum: { want: ["Beam is on", "Turn off…"], not: ["off (paid sign); turn on again"] }, cta: { want: ["Beam is off (paid sign); turn on again", "Turn on (free only)…", "Turn on (paid, capped)…"], not: ["Turn off…"] }, xauusd: { want: ["Beam is off (paid sign); turn on again", "paid sign: http_402", "Turn on (free only)…"], not: ["Turn off…"] } },
    flow: { system: "xauusd", button: "Turn on (free only)…", phrase: "BEAM ON", title: "Turn Beam on (free only) for xauusd (news_compare)", body: { system: "xauusd", state: "on", mode: "free_only" }, reply: routerFixture("on") } },
  { name: "operator after clear", override: { "/api/whoami": OPERATOR, "/api/kernel/v1/model-router": afterClear }, want: ["Only the owner turns Beam on or off."], not: OWNER_ONLY,
    rows: { cta: { want: ["Beam is off (paid sign); turn on again"], not: OWNER_ONLY }, xauusd: { want: ["Beam is off (paid sign); turn on again"], not: OWNER_ONLY } } },
];
for (const width of [390, 1440]) {
  for (const check of BEAM_CHECKS) {
    OVERRIDE = check.override;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => problems.push(`${width}px beam-toggle/${check.name} page error: ${e.message}`));
    await page.goto(`${base}#/`);
    await page.waitForTimeout(900);
    const panel = await page.evaluate(() => document.querySelector("main [data-beam-toggle]")?.closest("section")?.textContent ?? "");
    if (!panel) problems.push(`${width}px #/ (beam toggle ${check.name}): no Beam panel on Command`);
    for (const w of check.want) if (!panel.includes(w)) problems.push(`${width}px beam toggle (${check.name}): missing "${w}"`);
    for (const w of check.not) if (panel.includes(w)) problems.push(`${width}px beam toggle (${check.name}): shows "${w}"`);
    const systems = await page.evaluate(() => [...document.querySelectorAll("main [data-beam-toggle] [data-beam-system]")].map((e) => e.getAttribute("data-beam-system")));
    if (JSON.stringify(systems) !== JSON.stringify(["cerebrum", "cta", "xauusd"])) problems.push(`${width}px beam toggle (${check.name}): rows are ${JSON.stringify(systems)}`);
    for (const [system, c] of Object.entries(check.rows ?? {})) {
      const t = await page.evaluate(rowText, system);
      for (const w of c.want) if (!t.includes(w)) problems.push(`${width}px beam toggle (${check.name}) ${system} row: missing "${w}"`);
      for (const w of c.not) if (t.includes(w)) problems.push(`${width}px beam toggle (${check.name}) ${system} row: shows "${w}"`);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) problems.push(`${width}px #/ (beam toggle ${check.name}): horizontal scroll of ${overflow}px`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${width}-beam-toggle-${check.name.replace(/ /g, "_")}.png`), fullPage: true });
    const flow = check.flow;
    if (flow) {
      const posts = [];
      await page.route("**/console/api/kernel/v1/model-router/state", async (route) => {
        posts.push({ method: route.request().method(), body: route.request().postData() });
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ changed: true, status: flow.reply }) });
      });
      await page.click(`main [data-beam-toggle] [data-beam-system="${flow.system}"] button:text-is("${flow.button}")`);
      await page.waitForTimeout(300);
      const dialog = await page.evaluate(() => document.querySelector('[role="dialog"]')?.textContent ?? "");
      if (!dialog.includes(flow.phrase)) problems.push(`${width}px beam toggle (${check.name}): the dialog asks for no ${flow.phrase} phrase (${dialog.slice(0, 120)})`);
      if (!dialog.includes(flow.title)) problems.push(`${width}px beam toggle (${check.name}): the dialog does not name the system ("${flow.title}"; ${dialog.slice(0, 120)})`);
      if (flow.line && !dialog.includes(flow.line)) problems.push(`${width}px beam toggle (${check.name}): the dialog does not say "${flow.line}"`);
      await page.fill('[role="dialog"] input', flow.phrase);
      await page.click('[role="dialog"] button:text-is("Confirm")');
      await page.waitForTimeout(500);
      if (posts.length !== 1 || posts[0].method !== "POST" || posts[0].body !== JSON.stringify(flow.body)) problems.push(`${width}px beam toggle (${check.name}): requests were ${JSON.stringify(posts)}`);
    }
    await page.close();
  }
}
OVERRIDE = {};
await browser.close();
server.close();
if (problems.length) {
  console.error(`Render smoke failed:\n- ${[...new Set(problems)].join("\n- ")}`);
  process.exit(1);
}
console.log(`Render smoke passed: ${ROUTES.length} screens x 2 widths under /console/, the Owner page as approver, operator and empty, the Ask page (list, conversation, operator, off), the teaching record (${TEACHING_CHECKS.length} cases), the Councils page (${COUNCIL_CHECKS.length} cases), the External intents panel (${XCLOSE_CHECKS} cases: owner, operator, close), the push hub under the Console CSP, the Users page identity lists (owner, operator, invalid), the Vision page's ADR panel (${ADR_CHECKS.length} cases), the Infrastructure detail panel (${DETAIL_CHECKS.length} cases), the Organism Telemetry tab (${TELEMETRY_CHECKS.length} cases), the model router panel (${ROUTER_CHECKS.length} cases: owner, operator, off_paid, read fails, with the three systems' rows), and the Beam toggle on Command (${BEAM_CHECKS.length} cases: owner and operator, the Cerebrum, CTA and xauusd rows, not connected and connected, key not set, var off, the global off_paid, the rows a cleared paid stop left off) at both widths.`);
