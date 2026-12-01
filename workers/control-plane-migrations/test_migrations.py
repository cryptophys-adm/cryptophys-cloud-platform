#!/usr/bin/env python3
"""Isolated SQLite tests for the control-plane D1 migrations; never connects to Cloudflare."""
from pathlib import Path
import json
import re
import sqlite3

ROOT = Path(__file__).resolve().parent
INITIAL = ROOT / "0001_initial.sql"
FORWARD = ROOT / "0002_service_referential_integrity.sql"

def expect_integrity_error(label, operation):
    try:
        operation()
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f"{label}: expected SQLite integrity constraint failure")

db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
db.executescript(INITIAL.read_text(encoding="utf-8"))

expected_tables = {
    "service_registry", "deployment_requests", "policy_decisions",
    "drift_observations", "audit_events", "recovery_plans", "idempotency_records",
}
tables_before = {
    row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")
}
assert expected_tables <= tables_before, f"missing initial tables: {expected_tables - tables_before}"

for service_id, name in (("svc-a", "Service A"), ("svc-b", "Service B")):
    db.execute(
        """INSERT INTO service_registry
           (service_id, display_name, environment, status, created_at, updated_at)
           VALUES (?, ?, 'development', 'registered', 't0', 't0')""",
        (service_id, name),
    )

db.execute(
    """INSERT INTO deployment_requests
       (request_id, service_id, requested_version, requested_by, status, idempotency_key,
        details_json, created_at, updated_at)
       VALUES ('req-1', 'svc-a', 'v1', 'test', 'pending', 'legacy-key', '{}', 't0', 't0')"""
)
db.execute(
    """INSERT INTO policy_decisions
       (decision_id, subject, action, resource, decision, reason, evidence_json, created_at)
       VALUES ('decision-1', 'svc-a', 'inspect', 'worker', 'allow', 'test', '{}', 't0')"""
)
db.execute(
    """INSERT INTO drift_observations
       (observation_id, service_id, desired_hash, observed_hash, drifted, evidence_json, observed_at)
       VALUES ('obs-1', 'svc-a', 'h1', 'h2', 1, '{}', 't0')"""
)
db.execute(
    """INSERT INTO audit_events
       (event_id, event_type, actor, subject, outcome, payload_json, previous_hash, event_hash, created_at)
       VALUES ('event-1', 'test', 'test', 'svc-a', 'ok', '{}', NULL, 'hash-1', 't0')"""
)
db.execute(
    """INSERT INTO recovery_plans
       (plan_id, service_id, plan_version, status, steps_json, created_at, updated_at)
       VALUES ('plan-1', 'svc-a', 'v1', 'draft', '[]', 't0', 't0')"""
)
db.execute(
    """INSERT INTO idempotency_records
       (idempotency_key, service_id, response_json, created_at)
       VALUES ('legacy-idem', 'svc-a', '{}', 't0')"""
)
db.commit()

# Run only against this in-memory database. No credentials or remote D1 endpoint are used.
db.executescript(FORWARD.read_text(encoding="utf-8"))

expected_indexes = {
    "idx_deployment_requests_status_created",
    "idx_policy_decisions_subject_created",
    "idx_drift_service_observed",
    "idx_audit_subject_created",
    "idx_recovery_service_status",
}
indexes = {
    row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='index'")
}
assert expected_indexes <= indexes, f"missing indexes: {expected_indexes - indexes}"

for table in ("deployment_requests", "drift_observations", "recovery_plans", "idempotency_records"):
    targets = {row[2] for row in db.execute(f"PRAGMA foreign_key_list({table})")}
    assert "service_registry" in targets, f"{table} lacks service_registry foreign key"

for table in expected_tables:
    assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 1 or table == "service_registry", (
        f"seed row was not preserved for {table}"
    )
assert db.execute("SELECT COUNT(*) FROM service_registry").fetchone()[0] == 2
assert db.execute("PRAGMA foreign_key_check").fetchall() == []

# Each service may reuse an idempotency key, but a service may not reuse its own key.
for request_id, service_id in (("req-a", "svc-a"), ("req-b", "svc-b")):
    db.execute(
        """INSERT INTO deployment_requests
           (request_id, service_id, requested_version, requested_by, status, idempotency_key,
            details_json, created_at, updated_at)
           VALUES (?, ?, 'v1', 'test', 'pending', 'shared-key', '{}', 't1', 't1')""",
        (request_id, service_id),
    )
expect_integrity_error(
    "duplicate deployment idempotency key within service",
    lambda: db.execute(
        """INSERT INTO deployment_requests
           (request_id, service_id, requested_version, requested_by, status, idempotency_key,
            details_json, created_at, updated_at)
           VALUES ('req-a2', 'svc-a', 'v1', 'test', 'pending', 'shared-key', '{}', 't1', 't1')"""
    ),
)
db.execute("INSERT INTO idempotency_records VALUES ('shared-key', 'svc-a', '{}', 't1')")
db.execute("INSERT INTO idempotency_records VALUES ('shared-key', 'svc-b', '{}', 't1')")
expect_integrity_error(
    "duplicate idempotency record key within service",
    lambda: db.execute("INSERT INTO idempotency_records VALUES ('shared-key', 'svc-a', '{}', 't2')"),
)

# Invalid service references must fail for every service-scoped table.
expect_integrity_error(
    "deployment request foreign key",
    lambda: db.execute(
        """INSERT INTO deployment_requests
           (request_id, service_id, requested_version, requested_by, status, idempotency_key,
            details_json, created_at, updated_at)
           VALUES ('bad-req', 'missing', 'v1', 'test', 'pending', 'bad-key', '{}', 't', 't')"""
    ),
)
expect_integrity_error(
    "drift observation foreign key",
    lambda: db.execute(
        """INSERT INTO drift_observations
           (observation_id, service_id, desired_hash, observed_hash, drifted, evidence_json, observed_at)
           VALUES ('bad-obs', 'missing', 'h1', 'h2', 0, '{}', 't')"""
    ),
)
expect_integrity_error(
    "recovery plan foreign key",
    lambda: db.execute(
        """INSERT INTO recovery_plans
           (plan_id, service_id, plan_version, status, steps_json, created_at, updated_at)
           VALUES ('bad-plan', 'missing', 'v1', 'draft', '[]', 't', 't')"""
    ),
)
expect_integrity_error(
    "idempotency record foreign key",
    lambda: db.execute("INSERT INTO idempotency_records VALUES ('bad-key', 'missing', '{}', 't')"),
)

# Preserve the original CHECK constraints.
expect_integrity_error(
    "service environment CHECK",
    lambda: db.execute(
        """INSERT INTO service_registry
           (service_id, display_name, environment, status, created_at, updated_at)
           VALUES ('bad-env', 'bad', 'invalid', 'registered', 't', 't')"""
    ),
)
expect_integrity_error(
    "drifted CHECK",
    lambda: db.execute(
        """INSERT INTO drift_observations
           (observation_id, service_id, desired_hash, observed_hash, drifted, evidence_json, observed_at)
           VALUES ('bad-drift', 'svc-a', 'h1', 'h2', 2, '{}', 't')"""
    ),
)

assert db.execute("PRAGMA foreign_key_check").fetchall() == []
# A failed forward migration must not leave a partially rebuilt schema.
# This mirrors D1's transactional migration behavior using an isolated SQLite transaction.
failure_db = sqlite3.connect(":memory:")
failure_db.execute("PRAGMA foreign_keys = ON")
failure_db.executescript(INITIAL.read_text(encoding="utf-8"))
failure_db.execute(
    """INSERT INTO service_registry
       (service_id, display_name, environment, status, created_at, updated_at)
       VALUES ('svc-valid', 'Service', 'development', 'registered', 't0', 't0')"""
)
failure_db.execute(
    """INSERT INTO deployment_requests
       (request_id, service_id, requested_version, requested_by, status, idempotency_key,
        details_json, created_at, updated_at)
       VALUES ('orphan-request', 'missing-service', 'v1', 'test', 'pending', 'orphan-key', '{}', 't0', 't0')"""
)
failure_db.commit()

try:
    failure_db.executescript("BEGIN;\n" + FORWARD.read_text(encoding="utf-8") + "\nCOMMIT;")
except sqlite3.IntegrityError:
    failure_db.rollback()
else:
    raise AssertionError("orphan service reference: forward migration should fail closed")

tables_after_failure = {
    row[0] for row in failure_db.execute("SELECT name FROM sqlite_master WHERE type='table'")
}
assert "deployment_requests" in tables_after_failure
assert "deployment_requests_new" not in tables_after_failure, (
    "failed migration left a partially rebuilt deployment_requests table"
)
assert failure_db.execute(
    "SELECT service_id FROM deployment_requests WHERE request_id='orphan-request'"
).fetchone() == ("missing-service",), "failed migration did not preserve the original row"
assert not failure_db.execute("PRAGMA foreign_key_list(deployment_requests)").fetchall(), (
    "failed migration unexpectedly replaced the original deployment_requests schema"
)
failure_db.close()

print("PASS: initial schema, forward migration, data preservation, indexes, CHECK constraints, foreign keys, service-scoped idempotency, and fail-closed rollback")


# Migration 0011: one-time agent syscall consumption and continuous rate-limit backfill.
full_db = sqlite3.connect(":memory:")
full_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name >= "0011_agent_syscall_consumptions.sql":
        continue
    full_db.executescript(migration.read_text(encoding="utf-8"))

full_db.executemany(
    """INSERT INTO agent_actions
       (action_id, agent_id, capability, tier, decision_id, outcome, input_json, result_json, created_at)
       VALUES (?, 'supervisor', 'signals.reingest', 2, ?, ?, '{}', '{}', ?)""",
    [
        ("act-success", "dec-success", "succeeded", "2026-11-04T15:00:00.000Z"),
        ("act-failed", "dec-failed", "failed", "2026-11-04T15:01:00.000Z"),
        ("act-denied", "dec-denied", "denied", "2026-11-04T15:02:00.000Z"),
    ],
)
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0011_agent_syscall_consumptions.sql":
        continue
    full_db.executescript(migration.read_text(encoding="utf-8"))
consumed = {
    row[0] for row in full_db.execute("SELECT decision_id FROM agent_syscall_consumptions")
}
assert consumed == {"dec-success", "dec-failed"}, f"unexpected consumption backfill: {consumed}"
assert full_db.execute("PRAGMA foreign_key_check").fetchall() == []
full_db.close()


# Migration 0053: one acknowledgement per critical report, a bounded reason, and a real report behind it.
ack_db = sqlite3.connect(":memory:")
ack_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    ack_db.executescript(migration.read_text(encoding="utf-8"))
ack_db.execute(
    """INSERT INTO agent_reports
       (report_id, agent_id, kind, severity, subject, body_json, ai_status, decision_id, created_at)
       VALUES ('rpt-ack', 'supervisor', 'platform_digest', 'critical', 'deploy failed', '{}', 'deterministic', NULL, 't0'),
              ('rpt-ack-2', 'supervisor', 'platform_digest', 'critical', 'rollback failed', '{}', 'deterministic', NULL, 't0')"""
)
ack_db.execute(
    """INSERT INTO agent_report_acknowledgements (report_id, acknowledged_by, reason, acknowledged_at)
       VALUES ('rpt-ack', 'owner@example.com', 'cause fixed and live', 't1')"""
)
expect_integrity_error("second acknowledgement of one report", lambda: ack_db.execute(
    """INSERT INTO agent_report_acknowledgements (report_id, acknowledged_by, reason, acknowledged_at)
       VALUES ('rpt-ack', 'owner@example.com', 'acknowledged twice', 't2')"""
))
expect_integrity_error("acknowledgement of an unknown report", lambda: ack_db.execute(
    """INSERT INTO agent_report_acknowledgements (report_id, acknowledged_by, reason, acknowledged_at)
       VALUES ('rpt-missing', 'owner@example.com', 'no such report here', 't2')"""
))
expect_integrity_error("acknowledgement reason under 10 characters", lambda: ack_db.execute(
    """INSERT INTO agent_report_acknowledgements (report_id, acknowledged_by, reason, acknowledged_at)
       VALUES ('rpt-ack-2', 'owner@example.com', 'short', 't2')"""
))
expect_integrity_error("acknowledgement reason over 500 characters", lambda: ack_db.execute(
    """INSERT INTO agent_report_acknowledgements (report_id, acknowledged_by, reason, acknowledged_at)
       VALUES ('rpt-ack-2', 'owner@example.com', ?, 't2')""", ("x" * 501,)
))
assert {row[2] for row in ack_db.execute("PRAGMA foreign_key_list(agent_report_acknowledgements)")} == {"agent_reports"}
assert ack_db.execute("PRAGMA foreign_key_check").fetchall() == []
ack_db.close()
print("PASS: 0053 agent report acknowledgements (primary key, reason bounds, report foreign key)")


# Migration 0054: one row per git backup run, status ok or failed only, run id unique.
gb_db = sqlite3.connect(":memory:")
for migration in sorted(ROOT.glob("*.sql")):
    gb_db.executescript(migration.read_text(encoding="utf-8"))
gb_db.execute(
    """INSERT INTO forge_git_backups (run_id, main_sha, day, ran_at, status, r2_key, bundle_sha256, bundle_bytes, objects, refs)
       VALUES ('gb-1', 'abc', '2026-11-13', 't0', 'ok', 'git-backups/platform/2026-11-13-abc.bundle', 'f00', 10, 3, 1)"""
)
expect_integrity_error("git backup status outside ok/failed", lambda: gb_db.execute(
    """INSERT INTO forge_git_backups (run_id, main_sha, day, ran_at, status) VALUES ('gb-2', 'abc', '2026-11-13', 't1', 'pending')"""
))
expect_integrity_error("duplicate git backup run id", lambda: gb_db.execute(
    """INSERT INTO forge_git_backups (run_id, main_sha, day, ran_at, status) VALUES ('gb-1', 'abc', '2026-11-13', 't1', 'failed')"""
))
assert {row[1] for row in gb_db.execute("PRAGMA index_list(forge_git_backups)")} >= {"idx_forge_git_backups_ran", "idx_forge_git_backups_head"}
gb_db.close()
print("PASS: 0054 forge git backups (status CHECK, run id key, indexes)")

# Migration 0055: cryptophys-home is retired. Its registry row is kept and only disabled; every
# other row and the drift history are unchanged. Applying it twice changes nothing more.
home_db = sqlite3.connect(":memory:")
home_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name >= "0055_retire_home.sql":
        continue
    home_db.executescript(migration.read_text(encoding="utf-8"))
assert home_db.execute(
    "SELECT status FROM service_registry WHERE service_id = 'cryptophys-home'"
).fetchone() == ("registered",), "0022 registers cryptophys-home"
home_db.execute(
    "UPDATE service_registry SET desired_version = 'abcdefabcdef', status = 'healthy' WHERE service_id = 'cryptophys-home'"
)
home_db.execute(
    """INSERT INTO drift_observations (observation_id, service_id, desired_hash, observed_hash, drifted, evidence_json, observed_at)
       VALUES ('obs-home', 'cryptophys-home', 'd', 'o', 0, '{}', 't0')"""
)
others_before = home_db.execute(
    "SELECT * FROM service_registry WHERE service_id <> 'cryptophys-home' ORDER BY service_id"
).fetchall()
rows_before = home_db.execute("SELECT COUNT(*) FROM service_registry").fetchone()[0]
retire_home = (ROOT / "0055_retire_home.sql").read_text(encoding="utf-8")
retire_home_code = "\n".join(line.split("--", 1)[0] for line in retire_home.splitlines()).upper()
assert "DELETE" not in retire_home_code and "DROP" not in retire_home_code, "0055 deletes nothing"
assert retire_home_code.count("UPDATE SERVICE_REGISTRY") == 1 and retire_home_code.count(";") == 1, "0055 is one registry update"
for _ in range(2):
    home_db.executescript(retire_home)
    row = home_db.execute(
        "SELECT status, desired_version, display_name FROM service_registry WHERE service_id = 'cryptophys-home'"
    ).fetchone()
    assert row == ("disabled", "abcdefabcdef", "Cerebrum Home"), f"0055 only disables the row: {row}"
    assert home_db.execute("SELECT COUNT(*) FROM service_registry").fetchone()[0] == rows_before
    assert home_db.execute(
        "SELECT * FROM service_registry WHERE service_id <> 'cryptophys-home' ORDER BY service_id"
    ).fetchall() == others_before, "0055 changes no other service"
    assert home_db.execute(
        "SELECT COUNT(*) FROM drift_observations WHERE service_id = 'cryptophys-home'"
    ).fetchone()[0] == 1, "drift history is kept"
assert home_db.execute("PRAGMA foreign_key_check").fetchall() == []
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name > "0055_retire_home.sql":
        home_db.executescript(migration.read_text(encoding="utf-8"))
home_db.close()
print("PASS: 0055 retire cryptophys-home (row kept and disabled, nothing else changed, idempotent)")

# Migration 0056 (owner 2026-11-13, Alerts page): the owner's Telegram alert channels. Additive: one table and the
# seed row for the existing xauusd bot. A row never holds a bot token: a custom channel needs a chat id and the
# token's last four characters only; the default channel has neither.
alert_db = sqlite3.connect(":memory:")
alert_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    alert_db.executescript(migration.read_text(encoding="utf-8"))
alerts_sql = (ROOT / "0056_alert_channels.sql").read_text(encoding="utf-8")
alerts_code = "\n".join(line.split("--", 1)[0] for line in alerts_sql.splitlines()).upper()
assert "DROP" not in alerts_code and "DELETE" not in alerts_code and "ALTER" not in alerts_code, "0056 is additive"
assert alert_db.execute("SELECT channel_id, kind, chat_id, token_hint, enabled FROM alert_channels").fetchall() == [
    ("alc_default", "telegram_default", None, None, 1)
], "0056 seeds the existing bot only"
assert {r[1] for r in alert_db.execute("PRAGMA table_info(alert_channels)")} == {
    "channel_id", "name", "kind", "chat_id", "topics_json", "enabled", "token_hint",
    "created_by", "created_at", "updated_by", "updated_at",
}, "no column can hold a bot token"
ok_row = ("alc_x", "Cerebrum", "telegram", "-100123", '["critical_reports"]', 1, "Ab9z", "o@e.com", "t", "o@e.com", "t")
alert_db.execute("INSERT INTO alert_channels VALUES (?,?,?,?,?,?,?,?,?,?,?)", ok_row)
for bad in [
    ("alc_y", "x", "telegram", None, "[]", 1, "Ab9z", "o", "t", "o", "t"),            # a custom channel needs a chat id
    ("alc_y", "x", "telegram", "1", "[]", 1, None, "o", "t", "o", "t"),               # and a token hint
    ("alc_y", "x", "telegram", "1", "[]", 1, "123456:full-token", "o", "t", "o", "t"),  # never more than four characters
    ("alc_y", "x", "telegram_default", "1", "[]", 1, None, "o", "t", "o", "t"),       # the default has no chat id
    ("alc_y", "x", "email", "1", "[]", 1, "Ab9z", "o", "t", "o", "t"),                # telegram only
    ("bad_y", "x", "telegram", "1", "[]", 1, "Ab9z", "o", "t", "o", "t"),             # ids start with alc_
    ("alc_y", "x", "telegram", "1", "{}", 1, "Ab9z", "o", "t", "o", "t"),             # topics are an array
]:
    try:
        alert_db.execute("INSERT INTO alert_channels VALUES (?,?,?,?,?,?,?,?,?,?,?)", bad)
    except sqlite3.IntegrityError:
        continue
    raise AssertionError(f"0056 accepted {bad}")
alert_db.close()
print("PASS: 0056 alert channels (additive, default seed, no token column, CHECKs)")

# Migration 0057 (ADR-0012 G3b, 2026-11-13): where canonical main moves. Additive; the default is github, so
# applying it changes nothing until a reviewed migration flips the row at the cut-over.
merge_db = sqlite3.connect(":memory:")
merge_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name <= "0057_forge_merge_path.sql":
        merge_db.executescript(migration.read_text(encoding="utf-8"))
merge_sql = (ROOT / "0057_forge_merge_path.sql").read_text(encoding="utf-8")
merge_code = "\n".join(line.split("--", 1)[0] for line in merge_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|ALTER|UPDATE)\b", merge_code), "0057 is additive"
assert merge_db.execute("SELECT control, value FROM forge_controls").fetchall() == [("merge_path", "github")], "0057 keeps GitHub merging"
for bad in [("merge_path", "anything"), ("other", "github")]:
    try:
        merge_db.execute("INSERT OR REPLACE INTO forge_controls VALUES (?, ?, 'x', 't')", bad)
    except sqlite3.IntegrityError:
        continue
    raise AssertionError(f"0057 accepted {bad}")
merge_db.close()
print("PASS: 0057 forge merge path (additive, default github, CHECKs)")

# Migration 0058 (ADR-0012 G6, cut-over step 4): the merge path is the Forge. Only that row changes.
cut_db = sqlite3.connect(":memory:")
cut_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    cut_db.executescript(migration.read_text(encoding="utf-8"))
assert cut_db.execute("SELECT control, value, updated_by FROM forge_controls").fetchall() == [("merge_path", "forge", "migration:0058")], "0058 flips the merge path"
cut_sql = (ROOT / "0058_cutover_merge_path_forge.sql").read_text(encoding="utf-8")
cut_code = "\n".join(line.split("--", 1)[0] for line in cut_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|ALTER|INSERT)\b", cut_code) and cut_code.count("UPDATE ") == 1 and "WHERE CONTROL = 'MERGE_PATH'" in cut_code, "0058 changes one row"
cut_db.close()
print("PASS: 0058 cut-over (merge path forge, one row)")

# Migration 0059 (resource audit 2026-11-14): an index on drift_observations(observed_at); additive, no row changes.
idx_db = sqlite3.connect(":memory:")
idx_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    idx_db.executescript(migration.read_text(encoding="utf-8"))
assert idx_db.execute("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_drift_observed'").fetchone()[0].replace(" ", "") == "CREATEINDEXidx_drift_observedONdrift_observations(observed_at)", "0059 indexes observed_at"
plan = " ".join(r[3] for r in idx_db.execute("EXPLAIN QUERY PLAN SELECT observation_id FROM drift_observations WHERE observed_at < '2026-01-01' ORDER BY observed_at LIMIT 10").fetchall())
assert "idx_drift_observed" in plan, f"the retention scan uses the index: {plan}"
idx_sql = (ROOT / "0059_drift_observed_index.sql").read_text(encoding="utf-8")
idx_code = "\n".join(line.split("--", 1)[0] for line in idx_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|ALTER|INSERT|UPDATE)\b", idx_code) and idx_code.count("CREATE INDEX") == 1, "0059 only adds an index"
idx_db.close()
print("PASS: 0059 drift observed_at index (additive)")

# Migration 0060 (resource audit 2026-11-14): indexes for the hot Supervisor, Auditor and Policy queries; additive.
hot_db = sqlite3.connect(":memory:")
hot_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    hot_db.executescript(migration.read_text(encoding="utf-8"))
def plan_of(sql):
    return " ".join(r[3] for r in hot_db.execute("EXPLAIN QUERY PLAN " + sql).fetchall())
for sql, index in [
    ("SELECT proposal_id FROM consensus_proposals WHERE status = 'pending_owner' AND created_at < '2026-01-01'", "idx_consensus_proposals_status_created"),
    ("SELECT COUNT(*) FROM consensus_proposals WHERE action IN ('deploy_commit','rollback_worker_version') AND status IN ('executing','executed') AND decided_at >= '2026-01-01'", "idx_consensus_proposals_action_decided"),
    ("SELECT main_sha FROM forge_deploy_plans WHERE forge_at IS NOT NULL ORDER BY forge_at DESC LIMIT 1", "idx_forge_deploy_plans_forge_at"),
    ("SELECT COUNT(*) FROM recovery_plans WHERE created_by LIKE 'agent:%' AND created_at >= '2026-01-01'", "idx_recovery_plans_created"),
    ("SELECT * FROM policy_decisions ORDER BY created_at DESC LIMIT 50", "idx_policy_decisions_created"),
    ("SELECT action, COUNT(*) FROM policy_decisions WHERE decision = 'deny' AND created_at >= '2026-01-01' GROUP BY action", "idx_policy_decisions_decision_created"),
]:
    assert index in plan_of(sql), f"{index} serves its query: {plan_of(sql)}"
hot_sql = (ROOT / "0060_hot_query_indexes.sql").read_text(encoding="utf-8")
hot_code = "\n".join(line.split("--", 1)[0] for line in hot_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|ALTER|INSERT|UPDATE)\b", hot_code) and hot_code.count("CREATE INDEX") == 6, "0060 only adds indexes"
hot_db.close()
print("PASS: 0060 hot query indexes (additive, each used by its query)")


# Migration 0061 (resource audit decision 1, 2026-11-14): drift rows are recorded on change; streak counts the runs
# that saw a row's state. Additive: a NOT NULL column with default 1 and CHECK (streak >= 1); existing rows keep 1.
streak_db = sqlite3.connect(":memory:")
streak_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name >= "0061_":
        continue
    streak_db.executescript(migration.read_text(encoding="utf-8"))
streak_db.execute(
    """INSERT INTO drift_observations (observation_id, service_id, desired_hash, observed_hash, drifted, evidence_json, observed_at)
       VALUES ('obs-legacy', 'cryptophys-platform-api', 'd', 'o', 1, '{}', '2026-11-01T00:00:00.000Z')"""
)
streak_sql = (ROOT / "0061_drift_streak.sql").read_text(encoding="utf-8")
streak_db.executescript(streak_sql)
column = [c for c in streak_db.execute("PRAGMA table_info(drift_observations)").fetchall() if c[1] == "streak"]
assert len(column) == 1 and column[0][2].upper() == "INTEGER" and column[0][3] == 1 and column[0][4] == "1", f"0061 adds streak INTEGER NOT NULL DEFAULT 1: {column}"
assert streak_db.execute("SELECT streak FROM drift_observations WHERE observation_id = 'obs-legacy'").fetchone() == (1,), "existing rows keep streak 1"
streak_db.execute(
    """INSERT INTO drift_observations (observation_id, service_id, desired_hash, observed_hash, drifted, evidence_json, observed_at)
       VALUES ('obs-new', 'cryptophys-platform-api', 'd', 'o', 0, '{}', '2026-11-14T00:00:00.000Z')"""
)
assert streak_db.execute("SELECT streak FROM drift_observations WHERE observation_id = 'obs-new'").fetchone() == (1,), "a new row starts at streak 1"
streak_db.execute("UPDATE drift_observations SET streak = 2 WHERE observation_id = 'obs-new'")
for bad in (0, -1):
    expect_integrity_error(f"0061 streak {bad}", lambda bad=bad: streak_db.execute("UPDATE drift_observations SET streak = ? WHERE observation_id = 'obs-new'", (bad,)))
expect_integrity_error("0061 streak NULL", lambda: streak_db.execute("UPDATE drift_observations SET streak = NULL WHERE observation_id = 'obs-new'"))
streak_code = "\n".join(line.split("--", 1)[0] for line in streak_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|RENAME)\b", streak_code) and streak_code.count("ALTER TABLE DRIFT_OBSERVATIONS ADD COLUMN STREAK") == 1, "0061 only adds the column"
# The Forge's destructive-SQL rule (workers/forge/src/changes.ts DESTRUCTIVE_SQL) must not match the file.
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", streak_sql, re.I), "0061 is not destructive"
streak_db.close()
print("PASS: 0061 drift streak (additive, default 1, CHECK streak >= 1)")

# Migration 0062 (owner 2026-11-14): the five retired signal tables are dropped after their verified R2 archive.
RETIRED = ["market_candles", "signal_indicators", "signal_confluence", "signal_ingest_runs", "macro_context"]
drop_db = sqlite3.connect(":memory:")
drop_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0062":
        drop_db.executescript(migration.read_text(encoding="utf-8"))
before = {r[0] for r in drop_db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
assert set(RETIRED) <= before, "the five tables exist until 0062"
drop_db.execute("INSERT INTO market_candles (symbol, timeframe, open_time, close_time, open, high, low, close, volume, source, ingested_at) VALUES ('BTCUSDT', '1h', 1, 2, 1, 2, 0.5, 1.5, 1, 'k', 't')")
drop_db.executescript((ROOT / "0062_drop_retired_signal_tables.sql").read_text(encoding="utf-8"))
after = {r[0] for r in drop_db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
assert before - after == set(RETIRED), f"0062 drops exactly the five retired tables: {sorted(before - after)}"
assert not [r for r in drop_db.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('market_candles','signal_indicators','signal_confluence','signal_ingest_runs','macro_context')")]
drop_code = "\n".join(line.split("--", 1)[0] for line in (ROOT / "0062_drop_retired_signal_tables.sql").read_text(encoding="utf-8").splitlines()).upper()
assert drop_code.count("DROP TABLE IF EXISTS") == 5 and not re.search(r"\b(DELETE|UPDATE|ALTER|INSERT|CREATE)\b", drop_code), "0062 only drops the five tables"
drop_db.close()
print("PASS: 0062 retired signal tables dropped (exactly five, after their archive)")


# Migration 0063 (owner 2026-11-14): the account-wide Observer's vitals, findings and runs. Additive: three tables and
# their indexes only; one vitals row per subject and hour, one finding per worker, metric and bucket; retention in code.
obs_db = sqlite3.connect(":memory:")
obs_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0063_":
        obs_db.executescript(migration.read_text(encoding="utf-8"))
before_tables = {r[0] for r in obs_db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
obs_sql = (ROOT / "0063_observer.sql").read_text(encoding="utf-8")
obs_db.executescript(obs_sql)
after_tables = {r[0] for r in obs_db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
assert after_tables - before_tables == {"observer_vitals", "observer_findings", "observer_runs"}, f"0063 adds exactly the three tables: {sorted(after_tables - before_tables)}"
assert before_tables <= after_tables, "0063 removes nothing"
obs_idx = {r[0] for r in obs_db.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_observer_%'")}
assert obs_idx == {"idx_observer_vitals_hour", "idx_observer_findings_created", "idx_observer_findings_kind_created", "idx_observer_runs_kind_ran"}, sorted(obs_idx)
obs_db.execute("""INSERT INTO observer_vitals (subject, kind, hour, requests, errors, cpu_p99_ms, recorded_at)
                  VALUES ('cryptophys-console', 'worker', '2026-11-14T10:00:00.000Z', 1200, 3, 4.5, '2026-11-14T11:27:00.000Z')""")
obs_db.execute("""INSERT INTO observer_vitals (subject, kind, hour, rows_read, rows_written, requests, recorded_at)
                  VALUES ('d1:abc', 'd1', '2026-11-14T10:00:00.000Z', 90000, 400, 3000, '2026-11-14T11:27:00.000Z')""")
row = obs_db.execute("SELECT requests, errors, rows_read, neurons, sample_json FROM observer_vitals WHERE subject = 'cryptophys-console'").fetchone()
assert row == (1200, 3, None, None, "{}"), f"unmeasured is NULL, never zero; sample defaults to {{}}: {row}"
expect_integrity_error("0063 one vitals row per subject and hour", lambda: obs_db.execute(
    "INSERT INTO observer_vitals (subject, kind, hour, requests, recorded_at) VALUES ('cryptophys-console', 'worker', '2026-11-14T10:00:00.000Z', 1, 't')"))
expect_integrity_error("0063 vitals kind", lambda: obs_db.execute(
    "INSERT INTO observer_vitals (subject, kind, hour, requests, recorded_at) VALUES ('x', 'r2', '2026-11-14T10:00:00.000Z', 1, 't')"))
expect_integrity_error("0063 negative requests", lambda: obs_db.execute(
    "INSERT INTO observer_vitals (subject, kind, hour, requests, recorded_at) VALUES ('y', 'worker', '2026-11-14T10:00:00.000Z', -1, 't')"))
obs_db.execute("""INSERT INTO observer_findings (finding_id, worker, metric, kind, severity, bucket, value, baseline_7d, z, since_deploy_json, detail, created_at)
                  VALUES ('obs_1', 'cryptophys-console', 'error_rate', 'anomaly', 'warning', '2026-11-14T10:00:00.000Z', 0.2, 0.01, 9.5,
                          '{"version":"aaaaaaaaaaaa","deployed_at":"2026-11-14T09:50:00.000Z"}', 'spike', '2026-11-14T11:27:00.000Z')""")
assert obs_db.execute("SELECT report_only, sample_json FROM observer_findings WHERE finding_id = 'obs_1'").fetchone() == (0, "{}")
expect_integrity_error("0063 one finding per worker, metric and bucket", lambda: obs_db.execute(
    """INSERT INTO observer_findings (finding_id, worker, metric, kind, severity, bucket, detail, created_at)
       VALUES ('obs_2', 'cryptophys-console', 'error_rate', 'anomaly', 'warning', '2026-11-14T10:00:00.000Z', 'again', 't')"""))
for bad_kind, bad_sev in (("guess", "warning"), ("anomaly", "critical")):
    expect_integrity_error(f"0063 finding {bad_kind}/{bad_sev}", lambda k=bad_kind, s=bad_sev: obs_db.execute(
        "INSERT INTO observer_findings (finding_id, worker, metric, kind, severity, bucket, detail, created_at) VALUES ('obs_x', 'w', 'm', ?, ?, 'b', 'd', 't')", (k, s)))
obs_db.execute("INSERT INTO observer_runs (run_id, kind, bucket, ran_at, status) VALUES ('obr_1', 'senses', '2026-11-14T10:00:00.000Z', '2026-11-14T11:27:00.000Z', 'ok')")
expect_integrity_error("0063 one run per kind and bucket", lambda: obs_db.execute(
    "INSERT INTO observer_runs (run_id, kind, bucket, ran_at, status) VALUES ('obr_2', 'senses', '2026-11-14T10:00:00.000Z', 't', 'ok')"))
expect_integrity_error("0063 run status", lambda: obs_db.execute(
    "INSERT INTO observer_runs (run_id, kind, bucket, ran_at, status) VALUES ('obr_3', 'inventory', 'b', 't', 'not_configured')"))
def obs_plan(sql):
    return " ".join(r[3] for r in obs_db.execute("EXPLAIN QUERY PLAN " + sql).fetchall())
assert "idx_observer_vitals_hour" in obs_plan("SELECT subject FROM observer_vitals WHERE hour >= '2026-11-12' ORDER BY hour"), obs_plan("SELECT subject FROM observer_vitals WHERE hour >= '2026-11-12' ORDER BY hour")
assert "idx_observer_findings_created" in obs_plan("SELECT * FROM observer_findings WHERE created_at >= '2026-11-14' ORDER BY created_at DESC LIMIT 50")
assert "idx_observer_runs_kind_ran" in obs_plan("SELECT * FROM observer_runs WHERE kind = 'senses' ORDER BY ran_at DESC LIMIT 1")
obs_code = "\n".join(line.split("--", 1)[0] for line in obs_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|ALTER|RENAME)\b", obs_code), "0063 is additive: CREATE TABLE and CREATE INDEX only"
assert obs_code.count("CREATE TABLE IF NOT EXISTS") == 3 and obs_code.count("CREATE INDEX IF NOT EXISTS") == 4
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", obs_sql, re.I), "0063 is not destructive"
obs_db.close()
print("PASS: 0063 observer vitals, findings and runs (additive, unique per bucket, retention in code)")
# Migration 0064 (owner 2026-11-14): cryptophys-signal-engine and cryptophys-home are retired for good. Their rows
# stay (the parent of their history) and stay disabled; metadata_json only gains retired_at, retired_by and
# retired_reason, and updated_at records when. No other row or table changes; a second run changes nothing; a
# row that is no longer disabled, or whose metadata is not JSON, is left alone.
RETIRE_64 = ("cryptophys-home", "cryptophys-signal-engine")
retire64_sql = (ROOT / "0064_retire_signal_engine_and_home.sql").read_text(encoding="utf-8")
retire64_code = "\n".join(line.split("--", 1)[0] for line in retire64_sql.splitlines()).upper()
assert not re.search(r"\b(DELETE|DROP|INSERT|ALTER|CREATE)\b", retire64_code), "0064 deletes, drops and creates nothing"
assert retire64_code.count("UPDATE SERVICE_REGISTRY") == 1 and retire64_code.count(";") == 1, "0064 is one registry update"
# It rewrites rows, so the Forge's destructive-SQL rule (workers/forge/src/changes.ts) routes its merge to the owner.
assert re.search(r"\bUPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET\b", retire64_code), "0064 is an owner-reviewed rewrite"

def pre_0064_db():
    d = sqlite3.connect(":memory:")
    d.execute("PRAGMA foreign_keys = ON")
    for migration in sorted(ROOT.glob("*.sql")):
        if migration.name < "0064":
            d.executescript(migration.read_text(encoding="utf-8"))
    return d

r64 = pre_0064_db()
assert [r[0] for r in r64.execute(
    "SELECT status FROM service_registry WHERE service_id IN (?, ?) ORDER BY service_id", RETIRE_64
)] == ["disabled", "disabled"], "0020 and 0055 left both disabled"
# Their history, as production has it: drift rows, a deploy request, a recovery plan and an audit event naming them.
r64.execute("UPDATE service_registry SET desired_version = 'abcdefabcdef' WHERE service_id = 'cryptophys-home'")
for i, svc in enumerate(RETIRE_64):
    r64.execute(
        """INSERT INTO drift_observations (observation_id, service_id, desired_hash, observed_hash, drifted, evidence_json, observed_at)
           VALUES (?, ?, 'd', 'o', 0, '{"reasons":["disabled"]}', 't0')""", (f"obs-r64-{i}", svc))
r64.execute(
    """INSERT INTO deployment_requests (request_id, service_id, requested_version, requested_by, status, idempotency_key, details_json, created_at, updated_at)
       VALUES ('dep-r64', 'cryptophys-home', 'abcdefabcdef', 'workflow', 'succeeded', 'k-r64', '{}', 't0', 't0')""")
r64.execute(
    """INSERT INTO recovery_plans (plan_id, service_id, plan_version, status, steps_json, created_at, updated_at)
       VALUES ('plan-r64', 'cryptophys-signal-engine', 'v1', 'disabled', '[]', 't0', 't0')""")
r64.execute(
    """INSERT INTO audit_events (event_id, event_type, actor, subject, outcome, payload_json, previous_hash, event_hash, created_at)
       VALUES ('ev-r64', 'registry.service_status_set', 'test', 'cryptophys-home', 'disabled', '{}', NULL, 'hash-r64', 't0')""")
r64.commit()
HISTORY_64 = ("drift_observations", "deployment_requests", "recovery_plans", "idempotency_records", "ai_usage", "infra_burn_metrics", "audit_events", "agents")
def r64_snapshot():
    return {t: r64.execute(f"SELECT * FROM {t} ORDER BY rowid").fetchall() for t in HISTORY_64}
others_64 = r64.execute("SELECT * FROM service_registry WHERE service_id NOT IN (?, ?) ORDER BY service_id", RETIRE_64).fetchall()
before_64 = {r[0]: r for r in r64.execute(
    "SELECT service_id, display_name, endpoint, desired_version, observed_version, environment, status, metadata_json, created_at FROM service_registry WHERE service_id IN (?, ?)", RETIRE_64)}
history_64 = r64_snapshot()
count_64 = r64.execute("SELECT COUNT(*) FROM service_registry").fetchone()[0]
for run in range(2):
    r64.executescript(retire64_sql)
    for svc in RETIRE_64:
        row = r64.execute(
            "SELECT service_id, display_name, endpoint, desired_version, observed_version, environment, status, metadata_json, created_at, updated_at FROM service_registry WHERE service_id = ?", (svc,)
        ).fetchone()
        old = before_64[svc]
        assert row[:7] == old[:7] and row[8] == old[8], f"0064 changes only metadata_json and updated_at of {svc}: {row}"
        assert row[6] == "disabled" and row[9] == "2026-11-14T12:00:00.000Z", f"{svc} stays disabled, retired at 0064's time"
        meta, old_meta = json.loads(row[7]), json.loads(old[7])
        assert {k: v for k, v in meta.items() if not k.startswith("retired_")} == old_meta, f"{svc}: every earlier key is kept"
        assert meta["retired_at"] == "2026-11-14T12:00:00.000Z" and meta["retired_by"] == "migration:0064" and meta["retired_reason"].endswith("Worker deleted"), meta
    assert r64.execute("SELECT * FROM service_registry WHERE service_id NOT IN (?, ?) ORDER BY service_id", RETIRE_64).fetchall() == others_64, "0064 changes no other service"
    assert r64.execute("SELECT COUNT(*) FROM service_registry").fetchone()[0] == count_64, "no registry row is added or deleted"
    assert r64_snapshot() == history_64, f"run {run + 1}: every history row is kept unchanged"
    assert r64.execute("SELECT COUNT(*) FROM service_registry WHERE json_extract(metadata_json, '$.retired_at') IS NOT NULL").fetchone()[0] == 2, "only the two are retired"
assert r64.execute("PRAGMA foreign_key_check").fetchall() == []
# A second run does not move the retirement time.
r64.execute("UPDATE service_registry SET updated_at = 'later' WHERE service_id = 'cryptophys-home'")
r64.executescript(retire64_sql)
assert r64.execute("SELECT updated_at FROM service_registry WHERE service_id = 'cryptophys-home'").fetchone() == ("later",), "0064 is idempotent"
r64.close()

# Guards: a row someone re-enabled is not retired; a row whose metadata is not JSON is left alone (no error).
guard64 = pre_0064_db()
guard64.execute("UPDATE service_registry SET status = 'registered' WHERE service_id = 'cryptophys-home'")
guard64.execute("UPDATE service_registry SET metadata_json = 'not json' WHERE service_id = 'cryptophys-signal-engine'")
guard_before = guard64.execute("SELECT * FROM service_registry ORDER BY service_id").fetchall()
guard64.executescript(retire64_sql)
assert guard64.execute("SELECT * FROM service_registry ORDER BY service_id").fetchall() == guard_before, "0064 touches only disabled rows with JSON metadata"
guard64.close()
print("PASS: 0064 retire signal-engine and home (rows kept and disabled, marker only, history kept, idempotent, guarded)")


# Migration 0069 (owner 2026-11-14: monthly infrastructure budget $30): policy_parameters is rebuilt, as in 0050, to admit
# infra-budget-usd-month with its own bound (5-50, the same as control-plane-shared/src/policy-params.ts); every row is
# kept, the other parameters keep 1-40, and the owner's 30 is seeded.
bud_db = sqlite3.connect(":memory:")
bud_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0069_":
        bud_db.executescript(migration.read_text(encoding="utf-8"))
bud_db.execute("UPDATE policy_parameters SET value = 40, updated_by = 'owner', updated_at = 't1' WHERE name = 'daily-deploy-limit'")
before_rows = sorted(bud_db.execute("SELECT name, value, updated_by, updated_at FROM policy_parameters").fetchall())
expect_integrity_error("before 0069 the budget name is refused", lambda: bud_db.execute(
    "INSERT INTO policy_parameters (name, value, updated_by, updated_at) VALUES ('infra-budget-usd-month', 30, 'x', 't')"))
bud_sql = (ROOT / "0069_infra_budget_parameter.sql").read_text(encoding="utf-8")
bud_db.executescript(bud_sql)
after_rows = sorted(bud_db.execute("SELECT name, value, updated_by, updated_at FROM policy_parameters").fetchall())
assert [r for r in after_rows if r[0] != "infra-budget-usd-month"] == before_rows, f"0069 keeps every row: {after_rows}"
assert ("infra-budget-usd-month", 30, "migration:0069", "2026-11-14T12:00:00.000Z") in after_rows, "0069 seeds the owner's $30"
for bad_value in (4, 51, 0, -30):
    expect_integrity_error(f"0069 budget {bad_value}", lambda v=bad_value: bud_db.execute(
        "UPDATE policy_parameters SET value = ? WHERE name = 'infra-budget-usd-month'", (v,)))
for good_value in (5, 50, 30):
    bud_db.execute("UPDATE policy_parameters SET value = ? WHERE name = 'infra-budget-usd-month'", (good_value,))
expect_integrity_error("0069 keeps daily-deploy-limit at most 40", lambda: bud_db.execute(
    "UPDATE policy_parameters SET value = 41 WHERE name = 'daily-deploy-limit'"))
expect_integrity_error("0069 keeps target-actions-per-hour at least 1", lambda: bud_db.execute(
    "UPDATE policy_parameters SET value = 0 WHERE name = 'target-actions-per-hour'"))
expect_integrity_error("0069 admits only the three names", lambda: bud_db.execute(
    "INSERT INTO policy_parameters (name, value, updated_by, updated_at) VALUES ('free-tier-burn', 1, 'x', 't')"))
assert {r[0] for r in bud_db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'policy_parameters%'")} == {"policy_parameters"}, "no copy left behind"
bud_db.close()
print("PASS: 0069 infra-budget-usd-month (rows kept, bound 5-50, other parameters still 1-40, owner's 30 seeded)")


# Migration 0070 (owner 2026-11-14, the learning mandate: dedup, not a cap; observe, don't block): additive only. Two
# nullable dedup_sha256 columns with NON-unique lookup indexes (production may already hold exact duplicates and old
# rows have no hash, so a UNIQUE index would need a destructive DELETE first), and ai_usage.learning_requests.
dd_db = sqlite3.connect(":memory:")
dd_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0070_":
        dd_db.executescript(migration.read_text(encoding="utf-8"))
dd_db.execute("INSERT INTO agents (agent_id, display_name, host_worker, purpose, tier_max, capabilities_json, status, updated_by, created_at, updated_at) VALUES ('dd-agent', 'DD', 'cryptophys-ai-kernel', 'test', 1, '[]', 'enabled', 'x', 't', 't') ON CONFLICT(agent_id) DO NOTHING")
# Two exact duplicate memories and two proposals already in production before 0070.
for mid in ("mem_dup_1", "mem_dup_2"):
    dd_db.execute("INSERT INTO agent_memories (memory_id, agent_id, kind, text, source_ref, created_at) VALUES (?, 'dd-agent', 'note', 'same text', NULL, 't')", (mid,))
dd_db.execute("INSERT OR IGNORE INTO service_registry (service_id, display_name, environment, status, created_at, updated_at) VALUES ('cryptophys-ai-kernel', 'AI Kernel', 'production', 'registered', 't', 't')")
dd_db.execute("INSERT INTO ai_usage (service_id, day, requests, failures) VALUES ('cryptophys-ai-kernel', '2026-11-14', 7, 1)")
before_mem = dd_db.execute("SELECT memory_id, agent_id, kind, text, source_ref, created_at FROM agent_memories ORDER BY memory_id").fetchall()
dd_sql = (ROOT / "0070_learning_dedup_observe.sql").read_text(encoding="utf-8")
assert not re.search(r"\b(DROP|DELETE\s+FROM|UPDATE\s+\w+\s+SET|UNIQUE)\b", re.sub(r"--[^\n]*", "", dd_sql), re.I), "0070 is additive and creates no unique index"
dd_db.executescript(dd_sql)
after_mem = dd_db.execute("SELECT memory_id, agent_id, kind, text, source_ref, created_at FROM agent_memories ORDER BY memory_id").fetchall()
assert after_mem == before_mem, "0070 keeps every memory row, duplicates included"
assert dd_db.execute("SELECT COUNT(*) FROM agent_memories WHERE dedup_sha256 IS NULL").fetchone()[0] == 2, "old rows have no hash"
# Not unique: two rows with the same hash are accepted (a concurrent duplicate is never refused).
for mid in ("mem_new_1", "mem_new_2"):
    dd_db.execute("INSERT INTO agent_memories (memory_id, agent_id, kind, text, source_ref, created_at, dedup_sha256) VALUES (?, 'dd-agent', 'note', 'x', NULL, 't', 'h')", (mid,))
cols = {r[1] for r in dd_db.execute("PRAGMA table_info(knowledge_proposals)")}
assert "dedup_sha256" in cols, cols
indexes = {r[1]: r[2] for r in dd_db.execute("SELECT * FROM pragma_index_list('agent_memories')")}
assert indexes.get("idx_agent_memories_dedup") == 0, f"the memory dedup index is not unique: {indexes}"
kindexes = {r[1]: r[2] for r in dd_db.execute("SELECT * FROM pragma_index_list('knowledge_proposals')")}
assert kindexes.get("idx_knowledge_proposals_dedup") == 0, f"the knowledge dedup index is not unique: {kindexes}"
assert dd_db.execute("SELECT requests, failures, learning_requests FROM ai_usage WHERE service_id = 'cryptophys-ai-kernel'").fetchone() == (7, 1, 0), "existing usage kept, learning_requests 0"
expect_integrity_error("0070 learning_requests is never negative", lambda: dd_db.execute(
    "UPDATE ai_usage SET learning_requests = -1 WHERE service_id = 'cryptophys-ai-kernel'"))
dd_db.close()
print("PASS: 0070 learning dedup columns (non-unique lookups, duplicate rows kept) and ai_usage.learning_requests (additive)")
# Migration 0068 (owner 2026-11-15, "tambahkan"): the Observer's binding index. Additive: one table only; one row per
# listed Worker with its read status; bindings_json is a JSON array; "is KV X bound" is answerable with json_each.
bind_db = sqlite3.connect(":memory:")
bind_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0068_":
        bind_db.executescript(migration.read_text(encoding="utf-8"))
bind_before = {r[0] for r in bind_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
bind_before_rows = {t: bind_db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("service_registry", "observer_runs", "observer_findings")}
bind_sql = (ROOT / "0068_observer_worker_bindings.sql").read_text(encoding="utf-8")
for _ in range(2):
    bind_db.executescript(bind_sql)
bind_after = {r[0] for r in bind_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
assert bind_after - bind_before == {"observer_worker_bindings", "sqlite_autoindex_observer_worker_bindings_1"}, sorted(bind_after - bind_before)
assert bind_before <= bind_after, "0068 removes nothing"
assert {t: bind_db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in bind_before_rows} == bind_before_rows, "0068 changes no rows"
bind_db.execute("""INSERT INTO observer_worker_bindings (worker, status, bindings_json, observed_at) VALUES
    ('mt5-mcp', 'ok', '[{"type":"kv_namespace","name":"OAUTH_KV","id":"49d3a958aaaabbbbccccddddeeeeffff"},{"type":"d1","name":"DB","id":"u1"}]', '2026-11-15T10:27:00.000Z'),
    ('cryptophys-console', 'ok', '[]', '2026-11-15T10:27:00.000Z')""")
bind_db.execute("INSERT INTO observer_worker_bindings (worker, status, detail, observed_at) VALUES ('xauusd-omega', 'permission_missing', 'http 403', '2026-11-15T10:27:00.000Z')")
assert bind_db.execute("SELECT bindings_json FROM observer_worker_bindings WHERE worker = 'xauusd-omega'").fetchone() == ("[]",)
expect_integrity_error("0068 one row per Worker", lambda: bind_db.execute(
    "INSERT INTO observer_worker_bindings (worker, status, observed_at) VALUES ('mt5-mcp', 'ok', 't')"))
expect_integrity_error("0068 status", lambda: bind_db.execute(
    "INSERT INTO observer_worker_bindings (worker, status, observed_at) VALUES ('w', 'guessed', 't')"))
for bad in ("{}", "not json", '{"type":"kv_namespace"}'):
    expect_integrity_error(f"0068 bindings_json {bad!r}", lambda b=bad: bind_db.execute(
        "INSERT INTO observer_worker_bindings (worker, status, bindings_json, observed_at) VALUES ('w2', 'ok', ?, 't')", (b,)))
# The operator's question, as the report gives it: who binds KV 49d3a958…, and which Workers were not read.
is_bound = """SELECT w.worker, w.status FROM observer_worker_bindings w
  WHERE w.status <> 'ok' OR EXISTS (SELECT 1 FROM json_each(w.bindings_json) b
    WHERE json_extract(b.value, '$.type') = 'kv_namespace' AND json_extract(b.value, '$.id') LIKE ?) ORDER BY w.worker"""
assert bind_db.execute(is_bound, ("49d3a958%",)).fetchall() == [("mt5-mcp", "ok"), ("xauusd-omega", "permission_missing")]
assert bind_db.execute(is_bound, ("8044368b%",)).fetchall() == [("xauusd-omega", "permission_missing")], "unbound, except for the Worker not read"
bind_code = "\n".join(line.split("--", 1)[0] for line in bind_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|ALTER|RENAME)\b", bind_code), "0068 is additive: CREATE TABLE only"
assert bind_code.count("CREATE TABLE IF NOT EXISTS") == 1 and bind_code.count(";") == 1
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", bind_sql, re.I), "0068 is not destructive"
bind_db.close()
print("PASS: 0068 observer worker bindings (additive, one row per Worker, JSON array, is-bound query)")
# Migration 0071 (owner-approved hardening (a), incident 2026-11-14): the Forge's linear-history guard. Additive: one
# nullable column on forge_change_requests that admits only 'main_not_first_parent'; every existing row is kept and reads NULL.
lh_db = sqlite3.connect(":memory:")
lh_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0071_":
        lh_db.executescript(migration.read_text(encoding="utf-8"))
lh_db.execute(
    """INSERT INTO forge_change_requests (cr_id, source, number, branch, source_branch, title, author, head_sha, base_sha, status, created_at, updated_at, repo, blocked_reason)
       VALUES ('fg-old', 'forge', 0, 'claude/old', 'claude/old', 't', 'a', ?, ?, 'open', 't0', 't0', 'platform-work', 'not_based_on_main')""",
    ("a" * 40, "b" * 40),
)
lh_before = lh_db.execute("SELECT * FROM forge_change_requests").fetchall()
lh_sql = (ROOT / "0071_forge_linear_history_guard.sql").read_text(encoding="utf-8")
lh_db.executescript(lh_sql)
cols = [r[1] for r in lh_db.execute("PRAGMA table_info(forge_change_requests)")]
assert cols[-1] == "history_blocked_reason", cols
assert [r[:-1] for r in lh_db.execute("SELECT * FROM forge_change_requests").fetchall()] == lh_before, "0071 keeps every row"
assert lh_db.execute("SELECT history_blocked_reason FROM forge_change_requests WHERE cr_id = 'fg-old'").fetchone() == (None,)
lh_db.execute("UPDATE forge_change_requests SET history_blocked_reason = 'main_not_first_parent' WHERE cr_id = 'fg-old'")
for bad in ("not_based_on_main", "x", ""):
    expect_integrity_error(f"0071 history_blocked_reason {bad!r}", lambda bad=bad: lh_db.execute("UPDATE forge_change_requests SET history_blocked_reason = ? WHERE cr_id = 'fg-old'", (bad,)))
lh_db.execute("UPDATE forge_change_requests SET history_blocked_reason = NULL WHERE cr_id = 'fg-old'")
lh_code = "\n".join(line.split("--", 1)[0] for line in lh_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|RENAME)\b", lh_code) and lh_code.count("ALTER TABLE FORGE_CHANGE_REQUESTS ADD COLUMN HISTORY_BLOCKED_REASON") == 1, "0071 only adds the column"
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", lh_sql, re.I), "0071 is not destructive"
lh_db.close()
print("PASS: 0071 linear-history guard (additive column, CHECK main_not_first_parent, rows kept)")
# Migration 0072 (ADR-0012 gate 8, owner 2026-11-15): the daily verify of a stored git bundle. Additive: three nullable
# columns on forge_git_backups (verified_at, verify_status in ('verified', 'failed'), verify_details) and an index;
# every existing row is kept and reads NULL (not verified yet).
gv_db = sqlite3.connect(":memory:")
gv_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0072_":
        gv_db.executescript(migration.read_text(encoding="utf-8"))
gv_db.execute(
    """INSERT INTO forge_git_backups (run_id, main_sha, day, ran_at, status, r2_key, bundle_sha256, bundle_bytes, objects, refs)
       VALUES ('gb-ok', ?, '2026-11-15', 't0', 'ok', 'git-backups/platform/x.bundle', ?, 10, 1, 1)""",
    ("a" * 40, "b" * 64),
)
gv_before = gv_db.execute("SELECT * FROM forge_git_backups").fetchall()
gv_sql = (ROOT / "0072_forge_git_backup_verify.sql").read_text(encoding="utf-8")
gv_db.executescript(gv_sql)
cols = [r[1] for r in gv_db.execute("PRAGMA table_info(forge_git_backups)")]
assert cols[-3:] == ["verified_at", "verify_status", "verify_details"], cols
assert [r[:-3] for r in gv_db.execute("SELECT * FROM forge_git_backups").fetchall()] == gv_before, "0072 keeps every row"
assert gv_db.execute("SELECT verified_at, verify_status, verify_details FROM forge_git_backups").fetchone() == (None, None, None)
for ok in ("verified", "failed"):
    gv_db.execute("UPDATE forge_git_backups SET verified_at = 't1', verify_status = ?, verify_details = '{}' WHERE run_id = 'gb-ok'", (ok,))
for bad in ("ok", "pending", ""):
    expect_integrity_error(f"0072 verify_status {bad!r}", lambda bad=bad: gv_db.execute("UPDATE forge_git_backups SET verify_status = ? WHERE run_id = 'gb-ok'", (bad,)))
assert "idx_forge_git_backups_verified" in {row[1] for row in gv_db.execute("PRAGMA index_list(forge_git_backups)")}
gv_code = "\n".join(line.split("--", 1)[0] for line in gv_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|RENAME)\b", gv_code) and gv_code.count("ALTER TABLE FORGE_GIT_BACKUPS ADD COLUMN") == 3, "0072 only adds the columns"
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", gv_sql, re.I), "0072 is not destructive"
gv_db.close()
print("PASS: 0072 git backup verify (additive columns, CHECK verified/failed, rows kept)")
# Migration 0073 (owner 2026-11-16): the native source of the deploy-time identity lists. Additive: one new table
# platform_identities with no row (nothing changes on day one), at most the one row id 'access', source 'seed' or
# 'owner', a revision of at least 1. Every earlier table and row is kept.
pi_db = sqlite3.connect(":memory:")
pi_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0073_":
        pi_db.executescript(migration.read_text(encoding="utf-8"))
pi_tables_before = {r[0]: pi_db.execute(f"SELECT COUNT(*) FROM \"{r[0]}\"").fetchone()[0] for r in pi_db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
assert "platform_identities" not in pi_tables_before
pi_sql = (ROOT / "0073_platform_identities.sql").read_text(encoding="utf-8")
pi_db.executescript(pi_sql)
pi_tables_after = {r[0]: pi_db.execute(f"SELECT COUNT(*) FROM \"{r[0]}\"").fetchone()[0] for r in pi_db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
assert {k: v for k, v in pi_tables_after.items() if k != "platform_identities"} == pi_tables_before, "0073 keeps every table and row"
assert pi_tables_after["platform_identities"] == 0, "0073 seeds no row: the deploys carry the active values until a seed or an owner's save"
assert [r[1] for r in pi_db.execute("PRAGMA table_info(platform_identities)")] == ["id", "operator_emails", "approver_emails", "source", "revision", "updated_by", "updated_at"]
pi_ok = ("access", "a@example.com,b@example.com", "a@example.com,b@example.com", "seed", 1, "agent:deployment-orchestrator", "t0")
pi_db.execute("INSERT INTO platform_identities VALUES (?, ?, ?, ?, ?, ?, ?)", pi_ok)
pi_db.execute("UPDATE platform_identities SET source = 'owner', revision = 2, updated_by = 'a@example.com' WHERE id = 'access'")
expect_integrity_error("0073 holds one row", lambda: pi_db.execute("INSERT INTO platform_identities VALUES (?, ?, ?, ?, ?, ?, ?)", pi_ok))
for bad_id in ("other", "", "ACCESS"):
    expect_integrity_error(f"0073 id {bad_id!r}", lambda b=bad_id: pi_db.execute("INSERT INTO platform_identities VALUES (?, ?, ?, ?, ?, ?, ?)", (b,) + pi_ok[1:]))
for bad_source in ("agent", "", "OWNER", None):
    expect_integrity_error(f"0073 source {bad_source!r}", lambda b=bad_source: pi_db.execute("UPDATE platform_identities SET source = ? WHERE id = 'access'", (b,)))
for bad_revision in (0, -1, None):
    expect_integrity_error(f"0073 revision {bad_revision!r}", lambda b=bad_revision: pi_db.execute("UPDATE platform_identities SET revision = ? WHERE id = 'access'", (b,)))
for column in ("operator_emails", "approver_emails"):
    for bad_list in ("", "a@b.c", "x" * 5201, None):
        expect_integrity_error(f"0073 {column} {str(bad_list)[:12]!r}", lambda c=column, b=bad_list: pi_db.execute(f"UPDATE platform_identities SET {c} = ? WHERE id = 'access'", (b,)))
pi_code = "\n".join(line.split("--", 1)[0] for line in pi_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|RENAME|ALTER)\b", pi_code) and pi_code.count("CREATE TABLE") == 1, "0073 only creates the table"
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", pi_sql, re.I), "0073 is not destructive"
pi_db.close()
print("PASS: 0073 platform identities (new table, no row, one row 'access', source seed/owner, revision >= 1, rows kept)")
# Migration 0074 (2026-11-16): register cryptophys-cta (repository cryptophys-adm/cryptophys-cta, origin cta), live at
# https://cta.cryptophys.work. Additive: one new service_registry row, status 'registered', health-managed (desired and
# observed version NULL, like Aether); no agent is registered (register_agent stays the census/consensus path). Every
# earlier table and row is kept, and applying it again changes nothing.
ct_db = sqlite3.connect(":memory:")
ct_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0074_":
        ct_db.executescript(migration.read_text(encoding="utf-8"))
def ct_snapshot():
    return {r[0]: ct_db.execute(f"SELECT * FROM \"{r[0]}\" ORDER BY 1").fetchall() for r in ct_db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'sqlite_sequence'")}
ct_before = ct_snapshot()
assert ct_db.execute("SELECT COUNT(*) FROM service_registry WHERE service_id = 'cryptophys-cta'").fetchone()[0] == 0
ct_sql = (ROOT / "0074_register_cta.sql").read_text(encoding="utf-8")
ct_db.executescript(ct_sql)
ct_after = ct_snapshot()
assert set(ct_after) == set(ct_before), "0074 creates and drops no table"
for table, rows in ct_before.items():
    if table != "service_registry":
        assert ct_after[table] == rows, f"0074 keeps every row of {table}"
ct_rows = {r[0]: r for r in ct_after["service_registry"]}
assert {k: v for k, v in ct_rows.items() if k != "cryptophys-cta"} == {r[0]: r for r in ct_before["service_registry"]}, "0074 keeps every other service row"
ct_row = ct_db.execute(
    "SELECT display_name, endpoint, desired_version, observed_version, environment, status, metadata_json FROM service_registry WHERE service_id = 'cryptophys-cta'"
).fetchone()
assert ct_row[:6] == ("Cryptophys CTA · content studio", "https://cta.cryptophys.work", None, None, "production", "registered"), ct_row
ct_meta = json.loads(ct_row[6])
assert ct_meta["repository"] == "cryptophys-adm/cryptophys-cta" and ct_meta["origin"] == "cta" and ct_meta["owner"] == "cryptophys-adm", ct_meta
assert "retired_at" not in ct_meta and "health_path" not in ct_meta, "active, and probed over RPC, not HTTP"
assert ct_db.execute("SELECT COUNT(*) FROM agents WHERE host_worker = 'cryptophys-cta'").fetchone()[0] == 0, "0074 registers no agent"
ct_db.executescript(ct_sql)
assert ct_snapshot() == ct_after, "0074 applied again changes nothing"
ct_code = "\n".join(line.split("--", 1)[0] for line in ct_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|RENAME|ALTER|CREATE)\b", ct_code) and ct_code.count("INSERT OR IGNORE INTO SERVICE_REGISTRY") == 1 and ct_code.count("INSERT") == 1, "0074 only inserts the one row"
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", ct_sql, re.I), "0074 is not destructive"
ct_db.close()
print("PASS: 0074 register cryptophys-cta (additive, row present and active, versions unset, no agent, rows kept)")
# Migration 0084 (HAIC H3b, docs/design/HAIC-H3.md §4.2; owner 2026-11-19): the corrections ledger. Additive: one new
# table and four lookup indexes, the dedup index NOT unique (as 0070: a concurrent duplicate is never refused). Every
# earlier table and row is kept, and applying it again changes nothing.
co_db = sqlite3.connect(":memory:")
co_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0084_":
        co_db.executescript(migration.read_text(encoding="utf-8"))
def co_snapshot():
    return {r[0]: co_db.execute(f"SELECT * FROM \"{r[0]}\" ORDER BY 1").fetchall() for r in co_db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'sqlite_sequence'")}
co_schema_before = {r[0] for r in co_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
co_before = co_snapshot()
assert "corrections" not in co_before
co_sql = (ROOT / "0084_corrections.sql").read_text(encoding="utf-8")
co_db.executescript(co_sql)
co_db.executescript(co_sql)
co_schema_after = {r[0] for r in co_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
assert co_schema_after - co_schema_before == {"corrections", "sqlite_autoindex_corrections_1", "idx_corrections_subject", "idx_corrections_target", "idx_corrections_dedup", "idx_corrections_side"}, sorted(co_schema_after - co_schema_before)
co_after = co_snapshot()
assert {k: v for k, v in co_after.items() if k != "corrections"} == co_before and co_after["corrections"] == [], "0084 keeps every row and seeds none"
co_idx = {r[1]: r[2] for r in co_db.execute("SELECT * FROM pragma_index_list('corrections')")}
assert co_idx.get("idx_corrections_dedup") == 0, f"the dedup index is not unique: {co_idx}"
H64 = "a" * 64
co_ok = ("cor_0123456789abcdef", "cerebrum", "chat_rating", "owner_rating", "up", None, "ev:platform/conversation/cnv_0123456789abcdef#turn_1", "model:m", "{}", "owner:o@example.com", "cerebrum_access", 3, None, H64, H64, "t0")
co_insert = "INSERT INTO corrections (correction_id, side, source, label, rating, category, target_ref, subject, body_json, actor, attested_by, weight, supersedes, content_sha256, dedup_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
co_db.execute(co_insert, co_ok)
co_db.execute(co_insert, ("cor_0123456789abcdee",) + co_ok[1:])  # the same dedup hash twice is accepted (never refused)
for i, bad in ((0, "cor_short"), (0, "xyz_0123456789abcdef"), (1, "elsewhere"), (2, ""), (3, "owner_vote"), (4, "meh"), (5, "c" * 41), (6, "ev:"), (7, "m"), (8, "not json"), (11, 0), (11, 4), (13, "a"), (14, "b" * 63)):
    row = list(co_ok); row[0] = f"cor_{i:02d}{len(str(bad)):02d}000000000000"; row[i] = bad
    expect_integrity_error(f"0084 column {i} {str(bad)[:12]!r}", lambda r=tuple(row): co_db.execute(co_insert, r))
co_code = "\n".join(line.split("--", 1)[0] for line in co_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|RENAME|ALTER|UNIQUE)\b", co_code), "0084 only creates the table and its non-unique indexes"
assert co_code.count("CREATE TABLE IF NOT EXISTS") == 1 and co_code.count("CREATE INDEX IF NOT EXISTS") == 4
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", co_sql, re.I), "0084 is not destructive"
co_db.close()
print("PASS: 0084 corrections (additive: one table, four non-unique indexes, CHECKs hold, rows kept, applies twice)")
# Migration 0085 (HAIC H5d, docs/design/HAIC-H5.md §7.1; owner 2026-11-19): the collaborator schema, the next free number
# after H3b's 0084. Additive: two columns on platform_accounts (reviewer, 0 by
# default; expires_at, NULL), three new tables and one index, no row. Every earlier table and row is kept.
cl_db = sqlite3.connect(":memory:")
cl_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0085_":
        cl_db.executescript(migration.read_text(encoding="utf-8"))
cl_db.execute(
    """INSERT INTO platform_accounts (email, kind, privilege, status, note, created_by, created_at, updated_by, updated_at)
       VALUES ('viewer@example.com', 'admin', 'viewer', 'active', NULL, 'o@example.com', 't0', 'o@example.com', 't0'),
              ('nexus@example.com', 'user', NULL, 'disabled', 'n', 'o@example.com', 't0', 'o@example.com', 't0')"""
)
def cl_snapshot():
    return {r[0]: cl_db.execute(f"SELECT * FROM \"{r[0]}\" ORDER BY 1").fetchall() for r in cl_db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'sqlite_sequence'")}
cl_schema_before = {r[0] for r in cl_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
cl_before = cl_snapshot()
cl_account_cols = [r[1] for r in cl_db.execute("PRAGMA table_info(platform_accounts)")]
assert not {"collab_comments", "conversation_collab_budget", "collab_controls"} & set(cl_before)
cl_sql = (ROOT / "0085_collaborators.sql").read_text(encoding="utf-8")
cl_db.executescript(cl_sql)
cl_schema_after = {r[0] for r in cl_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
assert cl_schema_after - cl_schema_before == {
    "collab_comments", "sqlite_autoindex_collab_comments_1", "idx_collab_comments_target",
    "conversation_collab_budget", "sqlite_autoindex_conversation_collab_budget_1",
    "collab_controls", "sqlite_autoindex_collab_controls_1",
}, sorted(cl_schema_after - cl_schema_before)
assert cl_schema_before <= cl_schema_after, "0085 drops nothing"
assert "human_feedback" not in cl_schema_after, "collaborators teach through the H3 ledger (corrections, 0084)"
assert [r[1] for r in cl_db.execute("PRAGMA table_info(platform_accounts)")] == cl_account_cols + ["reviewer", "expires_at"]
cl_after = cl_snapshot()
assert {k: v for k, v in cl_after.items() if k not in ("platform_accounts", "collab_comments", "conversation_collab_budget", "collab_controls")} == {k: v for k, v in cl_before.items() if k != "platform_accounts"}, "0085 keeps every other row"
assert [r[:-2] for r in cl_after["platform_accounts"]] == cl_before["platform_accounts"], "0085 keeps every account row"
assert [r[-2:] for r in cl_after["platform_accounts"]] == [(0, None), (0, None)], "an existing account reads as no reviewer and no expiry"
assert cl_after["collab_comments"] == [] and cl_after["conversation_collab_budget"] == [] and cl_after["collab_controls"] == [], "0085 seeds no row"
# platform_accounts.reviewer: 0 or 1 only, never NULL; expires_at is free text or NULL.
cl_db.execute("UPDATE platform_accounts SET reviewer = 1, expires_at = '2026-12-31T00:00:00.000Z' WHERE email = 'viewer@example.com'")
cl_db.execute("UPDATE platform_accounts SET reviewer = 0, expires_at = NULL WHERE email = 'viewer@example.com'")
for bad in (2, -1, None, "yes"):
    expect_integrity_error(f"0085 reviewer {bad!r}", lambda b=bad: cl_db.execute("UPDATE platform_accounts SET reviewer = ? WHERE email = 'viewer@example.com'", (b,)))
cl_db.execute(
    """INSERT INTO platform_accounts (email, kind, privilege, status, created_by, created_at, updated_by, updated_at)
       VALUES ('new@example.com', 'admin', 'operator', 'active', 'o@example.com', 't1', 'o@example.com', 't1')"""
)
assert cl_db.execute("SELECT reviewer, expires_at FROM platform_accounts WHERE email = 'new@example.com'").fetchone() == (0, None), "a new row defaults to no reviewer"
# collab_comments: an ev: target, a closed author role, 1 to 1,200 characters, a sha256, visible or hidden (hidden_by set
# exactly when hidden).
H64 = "a" * 64
cm_insert = "INSERT INTO collab_comments (comment_id, target_ref, author, author_role, text, content_sha256, status, hidden_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
cm_ok = ("cmt_0123456789abcdef", "ev:platform/council/cs_0123456789abcdef#3", "r@example.com", "reviewer", "x" * 1200, H64, "visible", None, "t0")
cl_db.execute(cm_insert, cm_ok)
for n, role in enumerate(("operator", "approver", "owner")):
    cl_db.execute(cm_insert, (f"cmt_role{n}",) + cm_ok[1:3] + (role,) + cm_ok[4:])
cl_db.execute(cm_insert, ("cmt_hidden",) + cm_ok[1:6] + ("hidden", "o@example.com", "t0"))
cl_db.execute("INSERT INTO collab_comments (comment_id, target_ref, author, author_role, text, content_sha256, created_at) VALUES ('cmt_default', 'ev:platform/inbox/i1', 'r@example.com', 'reviewer', 'ok', ?, 't0')", (H64,))
assert cl_db.execute("SELECT status, hidden_by FROM collab_comments WHERE comment_id = 'cmt_default'").fetchone() == ("visible", None), "a comment is visible by default"
cl_db.execute("UPDATE collab_comments SET status = 'hidden', hidden_by = 'o@example.com' WHERE comment_id = 'cmt_default'")
expect_integrity_error("0085 comment_id unique", lambda: cl_db.execute(cm_insert, cm_ok))
for i, bad in ((0, "c"), (0, "c" * 41), (0, None), (1, "platform/council/cs_x"), (1, "ev:"), (1, "ev:" + "x" * 298), (2, ""), (3, "viewer"), (3, "user"), (3, "OWNER"), (4, ""), (4, "x" * 1201), (5, "a" * 63), (6, "deleted"), (6, None), (8, None)):
    row = list(cm_ok); row[0] = f"cmt_bad_{i}_{len(str(bad))}_{str(bad)[:4]}"; row[i] = bad
    expect_integrity_error(f"0085 collab_comments column {i} {str(bad)[:12]!r}", lambda r=tuple(row): cl_db.execute(cm_insert, r))
for status, hidden_by in (("hidden", None), ("visible", "o@example.com"), ("hidden", "")):
    expect_integrity_error(f"0085 collab_comments {status} by {hidden_by!r}", lambda s=status, h=hidden_by: cl_db.execute(cm_insert, ("cmt_bad_hidden",) + cm_ok[1:6] + (s, h, "t0")))
# conversation_collab_budget: one row per (day, actor), a collaborator role only (the owner's pool is conversation_budget),
# turns never negative.
cb_insert = "INSERT INTO conversation_collab_budget (day, actor, role, turns) VALUES (?, ?, ?, ?)"
for n, role in enumerate(("reviewer", "operator", "approver")):
    cl_db.execute(cb_insert, ("2026-11-19", f"a{n}@example.com", role, 5))
cl_db.execute("INSERT INTO conversation_collab_budget (day, actor, role) VALUES ('2026-11-20', 'a0@example.com', 'reviewer')")
assert cl_db.execute("SELECT turns FROM conversation_collab_budget WHERE day = '2026-11-20'").fetchone() == (0,)
expect_integrity_error("0085 budget (day, actor) unique", lambda: cl_db.execute(cb_insert, ("2026-11-19", "a0@example.com", "reviewer", 1)))
for i, bad in ((0, "2026-11-1"), (0, None), (1, ""), (1, None), (2, "owner"), (2, "viewer"), (2, None), (3, -1), (3, None)):
    row = ["2026-11-21", f"b{i}{len(str(bad))}@example.com", "operator", 1]; row[i] = bad
    expect_integrity_error(f"0085 conversation_collab_budget column {i} {bad!r}", lambda r=tuple(row): cl_db.execute(cb_insert, r))
# collab_controls: the one control collaborators_enabled, '0' or '1'.
cc_insert = "INSERT INTO collab_controls (control, value, updated_by, updated_at) VALUES (?, ?, ?, ?)"
cl_db.execute(cc_insert, ("collaborators_enabled", "1", "o@example.com", "t0"))
cl_db.execute("UPDATE collab_controls SET value = '0', updated_by = 'operator@example.com' WHERE control = 'collaborators_enabled'")
expect_integrity_error("0085 collab_controls one row per control", lambda: cl_db.execute(cc_insert, ("collaborators_enabled", "0", "o@example.com", "t0")))
for bad in ("enabled", "agents_enabled", "COLLABORATORS_ENABLED", None):
    expect_integrity_error(f"0085 collab_controls control {bad!r}", lambda b=bad: cl_db.execute(cc_insert, (b, "1", "o@example.com", "t0")))
for column, bad in (("value", "2"), ("value", "on"), ("value", None), ("updated_by", ""), ("updated_by", None), ("updated_at", None)):
    expect_integrity_error(f"0085 collab_controls {column} {bad!r}", lambda c=column, b=bad: cl_db.execute(f"UPDATE collab_controls SET {c} = ? WHERE control = 'collaborators_enabled'", (b,)))
cl_code = "\n".join(line.split("--", 1)[0] for line in cl_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|RENAME|UNIQUE)\b", cl_code), "0085 only adds columns, tables and a plain index"
assert cl_code.count("ALTER TABLE PLATFORM_ACCOUNTS ADD COLUMN") == 2 and cl_code.count("ALTER TABLE") == 2
assert cl_code.count("CREATE TABLE IF NOT EXISTS") == 3 and cl_code.count("CREATE INDEX IF NOT EXISTS") == 1
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", cl_sql, re.I), "0085 is not destructive"
cl_db.close()
print("PASS: 0085 collaborators (additive: reviewer and expires_at on platform_accounts, three tables, one index, no row, CHECKs hold, rows kept)")
# Migration 0086 (HAIC H3e, docs/design/HAIC-H3.md §7.2; owner 2026-11-19): the Nexus ingress's sender, the next free
# number after 0085. Additive: one agent row (nexus-teacher, hosted by the xauusd AI Worker, tier 1, corrections.record
# only, no seat), INSERT OR IGNORE as 0045 registered knowledge-council. Every other row is kept; applying it again,
# or after the row exists, changes nothing.
nt_db = sqlite3.connect(":memory:")
nt_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0086_":
        nt_db.executescript(migration.read_text(encoding="utf-8"))
def nt_snapshot():
    return {r[0]: nt_db.execute(f"SELECT * FROM \"{r[0]}\" ORDER BY 1").fetchall() for r in nt_db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'sqlite_sequence'")}
nt_schema_before = nt_db.execute("SELECT type, name, sql FROM sqlite_master ORDER BY name").fetchall()
nt_before = nt_snapshot()
assert not any(r[0] == "nexus-teacher" for r in nt_before["agents"])
nt_sql = (ROOT / "0086_nexus_teacher.sql").read_text(encoding="utf-8")
nt_db.executescript(nt_sql)
assert nt_db.execute("SELECT type, name, sql FROM sqlite_master ORDER BY name").fetchall() == nt_schema_before, "0086 changes no schema"
nt_after = nt_snapshot()
assert {k: v for k, v in nt_after.items() if k != "agents"} == {k: v for k, v in nt_before.items() if k != "agents"}, "0086 keeps every other table"
assert [r for r in nt_after["agents"] if r[0] != "nexus-teacher"] == nt_before["agents"], "0086 keeps every agent row"
nt_row = nt_db.execute("SELECT host_worker, tier_max, capabilities_json, status, voter, updated_by FROM agents WHERE agent_id = 'nexus-teacher'").fetchone()
assert nt_row == ("xauusd-ai-trading-assistant", 1, '["corrections.record"]', "enabled", 0, "migration:0086"), nt_row
nt_db.executescript(nt_sql)
assert nt_snapshot() == nt_after, "0086 applied again changes nothing"
nt_code = "\n".join(line.split("--", 1)[0] for line in nt_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|RENAME|ALTER|CREATE)\b", nt_code) and nt_code.count("INSERT OR IGNORE INTO AGENTS") == 1 and nt_code.count("INSERT") == 1, "0086 only inserts the one agent row"
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", nt_sql, re.I), "0086 is not destructive"
nt_db.close()
print("PASS: 0086 nexus-teacher (additive: one agent row, corrections.record only, tier 1, no seat, rows kept, applies twice)")
# Migration 0087 (PF1, 2026-11-22; xauusd B27, the Mizan Oracle): one HUD agent row, hud-mizan-oracle, hosted by the
# xauusd AI Worker, tier 1, exactly the external ceiling every hud-* row holds, no seat. INSERT OR IGNORE as 0016 and
# 0086: every other row is kept; applying it again changes nothing.
mz_db = sqlite3.connect(":memory:")
mz_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0087_":
        mz_db.executescript(migration.read_text(encoding="utf-8"))
def mz_snapshot():
    return {r[0]: mz_db.execute(f"SELECT * FROM \"{r[0]}\" ORDER BY 1").fetchall() for r in mz_db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'sqlite_sequence'")}
mz_schema_before = mz_db.execute("SELECT type, name, sql FROM sqlite_master ORDER BY name").fetchall()
mz_before = mz_snapshot()
assert not any(r[0] == "hud-mizan-oracle" for r in mz_before["agents"])
mz_sql = (ROOT / "0087_hud_mizan_oracle.sql").read_text(encoding="utf-8")
mz_db.executescript(mz_sql)
assert mz_db.execute("SELECT type, name, sql FROM sqlite_master ORDER BY name").fetchall() == mz_schema_before, "0087 changes no schema"
mz_after = mz_snapshot()
assert {k: v for k, v in mz_after.items() if k != "agents"} == {k: v for k, v in mz_before.items() if k != "agents"}, "0087 keeps every other table"
assert [r for r in mz_after["agents"] if r[0] != "hud-mizan-oracle"] == mz_before["agents"], "0087 keeps every agent row"
mz_row = mz_db.execute("SELECT host_worker, tier_max, capabilities_json, status, voter, updated_by FROM agents WHERE agent_id = 'hud-mizan-oracle'").fetchone()
assert mz_row == ("xauusd-ai-trading-assistant", 1, '["signals.observe","reports.publish","memory.recall","memory.remember"]', "enabled", 0, "migration:0087"), mz_row
mz_db.executescript(mz_sql)
assert mz_snapshot() == mz_after, "0087 applied again changes nothing"
mz_code = "\n".join(line.split("--", 1)[0] for line in mz_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|RENAME|ALTER|CREATE)\b", mz_code) and mz_code.count("INSERT OR IGNORE INTO AGENTS") == 1 and mz_code.count("INSERT") == 1, "0087 only inserts the one agent row"
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", mz_sql, re.I), "0087 is not destructive"
mz_db.close()
print("PASS: 0087 hud-mizan-oracle (additive: one HUD agent row, external ceiling, tier 1, no seat, rows kept, applies twice)")
# Migration 0088 (PF3, 2026-11-24; owner: "harus dibuat jalurnya untuk feedback loop"): the knowledge.verdict write-back,
# the next free number after PF1's 0087. Additive: one new table, knowledge_verdicts, a UNIQUE dedup index on
# (proposal_id, verdict, COALESCE(window_end, '')) and a plain index on (proposal_id, created_at); no row, and
# knowledge_proposals is not altered. Every earlier table and row is kept, and applying it again changes nothing.
kv_db = sqlite3.connect(":memory:")
kv_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0088_":
        kv_db.executescript(migration.read_text(encoding="utf-8"))
kv_db.execute(
    """INSERT INTO knowledge_proposals (proposal_id, proposer_agent_id, item_id, item_version, kind, item_json, content_sha256, status, decision_id, created_at)
       VALUES ('knw_00000000-0000-4000-8000-000000000000', 'aether-curator', 'k-trap', 1, 'caution', '{}', ?, 'pending', 'dec_x', 't0')""",
    ("0" * 64,),
)
def kv_snapshot():
    return {r[0]: kv_db.execute(f"SELECT * FROM \"{r[0]}\" ORDER BY 1").fetchall() for r in kv_db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name <> 'sqlite_sequence'")}
kv_schema_before = {r[0] for r in kv_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
kv_proposals_sql = kv_db.execute("SELECT sql FROM sqlite_master WHERE name = 'knowledge_proposals'").fetchone()
kv_before = kv_snapshot()
assert "knowledge_verdicts" not in kv_before
kv_sql = (ROOT / "0088_knowledge_verdicts.sql").read_text(encoding="utf-8")
kv_db.executescript(kv_sql)
kv_db.executescript(kv_sql)
kv_schema_after = {r[0] for r in kv_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
assert kv_schema_after - kv_schema_before == {"knowledge_verdicts", "sqlite_autoindex_knowledge_verdicts_1", "idx_knowledge_verdicts_dedup", "idx_knowledge_verdicts_proposal"}, sorted(kv_schema_after - kv_schema_before)
assert kv_db.execute("SELECT sql FROM sqlite_master WHERE name = 'knowledge_proposals'").fetchone() == kv_proposals_sql, "knowledge_proposals is not altered"
kv_after = kv_snapshot()
assert {k: v for k, v in kv_after.items() if k != "knowledge_verdicts"} == kv_before and kv_after["knowledge_verdicts"] == [], "0088 keeps every row and seeds none"
kv_idx = {r[1]: r[2] for r in kv_db.execute("SELECT * FROM pragma_index_list('knowledge_verdicts')")}
assert kv_idx.get("idx_knowledge_verdicts_dedup") == 1 and kv_idx.get("idx_knowledge_verdicts_proposal") == 0, kv_idx
kv_insert = "INSERT INTO knowledge_verdicts (verdict_id, proposal_id, item_id, item_version, verdict, terminal, reason, evidence_json, reporter_agent_id, window_end, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
kv_ok = ("kvd_1", "knw_00000000-0000-4000-8000-000000000000", "k-trap", 1, "not_better", 1, "Treat 9 against control 26.", '{"treat_hits":9}', "aether-curator", None, "t0")
kv_db.execute(kv_insert, kv_ok)
for verdict, terminal in (("live", 1), ("retired", 1), ("worse", 1), ("holdout_failed", 1), ("collecting", 0), ("inconclusive", 0), ("not_tested", 0)):
    kv_db.execute(kv_insert, (f"kvd_{verdict}", kv_ok[1], kv_ok[2], kv_ok[3], verdict, terminal) + kv_ok[6:])
for i, bad in ((0, "xyz_1"), (0, None), (1, "knw_missing"), (3, 0), (3, 1000), (4, "promoted"), (5, 0), (5, 2), (6, "too short"), (6, "r" * 301), (7, "not json"), (7, "[1]"), (8, "ghost-agent")):
    row = list(kv_ok); row[0] = f"kvd_bad_{i}_{len(str(bad))}"; row[i] = bad
    if i == 4: row[5] = 0
    expect_integrity_error(f"0088 column {i} {str(bad)[:12]!r}", lambda r=tuple(row): kv_db.execute(kv_insert, r))
expect_integrity_error("0088 one row per (proposal, verdict, no window)", lambda: kv_db.execute(kv_insert, ("kvd_2",) + kv_ok[1:]))
kv_db.execute(kv_insert, ("kvd_3",) + kv_ok[1:9] + ("2026-11-23T00:00:00.000Z", "t0"))
expect_integrity_error("0088 one row per (proposal, verdict, window_end)", lambda: kv_db.execute(kv_insert, ("kvd_4",) + kv_ok[1:9] + ("2026-11-23T00:00:00.000Z", "t0")))
kv_code = "\n".join(line.split("--", 1)[0] for line in kv_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|RENAME|ALTER)\b", kv_code), "0088 only creates the table and its indexes"
assert kv_code.count("CREATE TABLE IF NOT EXISTS") == 1 and kv_code.count("CREATE UNIQUE INDEX IF NOT EXISTS") == 1 and kv_code.count("CREATE INDEX IF NOT EXISTS") == 1
assert not re.search(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)|DELETE\s+FROM|UPDATE\s+[A-Za-z_][A-Za-z0-9_]*\s+SET|ALTER\s+TABLE\s+[A-Za-z_][A-Za-z0-9_]*\s+(RENAME|DROP))\b", kv_sql, re.I), "0088 is not destructive"
assert "'shadow-knowledge'" not in kv_sql, "no migration seeds the shadow-knowledge agent (the census registers it)"
kv_db.close()
print("PASS: 0088 knowledge_verdicts (additive: one table, a unique dedup index and a plain index, CHECKs hold, no row, knowledge_proposals unaltered, applies twice)")

# 0089 (CI-WB, 2026-11-25): the Forge's test results from Workers Builds, and the heads waiting for one. Additive.
ft_db = sqlite3.connect(":memory:")
ft_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name >= "0089":
        break
    ft_db.executescript(migration.read_text(encoding="utf-8"))
ft_schema_before = {r[0] for r in ft_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
ft_runs_sql = ft_db.execute("SELECT sql FROM sqlite_master WHERE name = 'forge_check_runs'").fetchone()
ft_sql = (ROOT / "0089_forge_test_reports.sql").read_text(encoding="utf-8")
ft_db.executescript(ft_sql)
ft_db.executescript(ft_sql)
ft_schema_after = {r[0] for r in ft_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
assert ft_schema_after - ft_schema_before == {"forge_test_reports", "sqlite_autoindex_forge_test_reports_1", "forge_test_report_waits", "sqlite_autoindex_forge_test_report_waits_1", "idx_forge_test_report_waits_seen"}, sorted(ft_schema_after - ft_schema_before)
assert ft_db.execute("SELECT sql FROM sqlite_master WHERE name = 'forge_check_runs'").fetchone() == ft_runs_sql, "forge_check_runs is not altered"
ft_insert = "INSERT INTO forge_test_reports (commit_sha, tree_sha, build_uuid, branch, origin, files, files_json, pass, fail, skip, failures_json, duration_ms, node_version, reported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
ft_ok = ("a" * 40, None, "build-1", "main", "ci_report", 2, '["x.test.ts","y.test.ts"]', 10, 0, 1, "[]", 95000, "v22.20.0", "t0")
ft_db.execute(ft_insert, ft_ok)
for i, bad in ((0, "short"), (1, "e" * 39), (2, ""), (4, "posted"), (5, 0), (6, "not json"), (6, '{"a":1}'), (6, '["only-one"]'), (7, -1), (8, -1), (9, -1), (10, "[" + ",".join(["{}"] * 51) + "]"), (11, -5)):
    row = list(ft_ok); row[0] = f"{i:02d}" + "b" * 38; row[i] = bad
    if i == 0:
        row[0] = bad
    expect_integrity_error(f"0089 column {i} {str(bad)[:12]!r}", lambda r=tuple(row): ft_db.execute(ft_insert, r))
expect_integrity_error("0089 one report per commit", lambda: ft_db.execute(ft_insert, ft_ok))
ft_db.execute("INSERT INTO forge_test_report_waits (commit_sha, first_seen_at) VALUES (?, ?)", ("a" * 40, "t0"))
expect_integrity_error("0089 one wait per commit", lambda: ft_db.execute("INSERT INTO forge_test_report_waits (commit_sha, first_seen_at) VALUES (?, ?)", ("a" * 40, "t1")))
expect_integrity_error("0089 wait commit length", lambda: ft_db.execute("INSERT INTO forge_test_report_waits (commit_sha, first_seen_at) VALUES (?, ?)", ("abc", "t1")))
ft_code = "\n".join(line.split("--", 1)[0] for line in ft_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|INSERT|RENAME|ALTER)\b", ft_code), "0089 only creates its tables and an index"
assert ft_code.count("CREATE TABLE IF NOT EXISTS") == 2 and ft_code.count("CREATE INDEX IF NOT EXISTS") == 1
ft_db.close()
print("PASS: 0089 forge_test_reports (additive: two tables and an index, CHECKs hold, one row per commit, forge_check_runs unaltered, applies twice)")

# 0090 (AIR1, 2026-11-25; owner: "Approve, but Cerebrum only"): the model router's ledger, counters, global state and
# breaker. Additive: four tables and two seed rows (the state off, the breaker closed); ai_usage and ai_failures unaltered.
mr_db = sqlite3.connect(":memory:")
mr_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name >= "0090":
        break
    mr_db.executescript(migration.read_text(encoding="utf-8"))
mr_schema_before = {r[0] for r in mr_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
mr_usage_sql = [mr_db.execute("SELECT sql FROM sqlite_master WHERE name = ?", (t,)).fetchone() for t in ("ai_usage", "ai_failures")]
mr_sql = (ROOT / "0090_model_router.sql").read_text(encoding="utf-8")
mr_db.executescript(mr_sql)
mr_db.executescript(mr_sql)
mr_schema_after = {r[0] for r in mr_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
assert mr_schema_after - mr_schema_before == {
    "model_calls_daily", "sqlite_autoindex_model_calls_daily_1", "model_router_counters", "sqlite_autoindex_model_router_counters_1",
    "model_router_state", "sqlite_autoindex_model_router_state_1", "model_router_health", "sqlite_autoindex_model_router_health_1",
}, sorted(mr_schema_after - mr_schema_before)
assert [mr_db.execute("SELECT sql FROM sqlite_master WHERE name = ?", (t,)).fetchone() for t in ("ai_usage", "ai_failures")] == mr_usage_sql, "ai_usage and ai_failures are not altered"
assert mr_db.execute("SELECT state, mode, paid_cap_usd, spent_usd FROM model_router_state").fetchall() == [("off", "free_only", None, 0)], "off by default, one row"
assert mr_db.execute("SELECT consecutive_failures, breaker_open_until, rate_limited_until FROM model_router_health").fetchall() == [(0, None, None)]
mr_insert = "INSERT INTO model_calls_daily (day, system, purpose, provider, model, calls, in_tokens, out_tokens, latency_ms, fallbacks_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
mr_ok = ("2026-11-25", "cerebrum", "chat_answer", "reflection", "Beam-1.0-501B-A23B", 1, 10, 5, 900, "{}")
mr_db.execute(mr_insert, mr_ok)
for i, bad in ((0, "2026-11"), (1, "xauusd"), (2, ""), (3, "openai"), (4, ""), (5, -1), (6, -1), (7, -1), (8, -1), (9, "[]"), (9, "not json")):
    row = list(mr_ok); row[2] = f"p{i}"; row[i] = bad
    expect_integrity_error(f"0090 column {i} {str(bad)[:12]!r}", lambda r=tuple(row): mr_db.execute(mr_insert, r))
expect_integrity_error("0090 one ledger row per day, system, purpose, provider and model", lambda: mr_db.execute(mr_insert, mr_ok))
mr_db.execute("UPDATE model_calls_daily SET fallbacks_json = json_set(fallbacks_json, '$.' || 'off', COALESCE(json_extract(fallbacks_json, '$.' || 'off'), 0) + 1)")
assert mr_db.execute("SELECT fallbacks_json FROM model_calls_daily").fetchone()[0] == '{"off":1}'
expect_integrity_error("0090 state", lambda: mr_db.execute("UPDATE model_router_state SET state = 'maybe'"))
expect_integrity_error("0090 paid_capped needs a cap", lambda: mr_db.execute("UPDATE model_router_state SET mode = 'paid_capped'"))
expect_integrity_error("0090 a second state row", lambda: mr_db.execute("INSERT INTO model_router_state (id, state, mode, updated_by, updated_at) VALUES ('other', 'off', 'free_only', 'x', 't0')"))
expect_integrity_error("0090 counter bucket", lambda: mr_db.execute("INSERT INTO model_router_counters (bucket, updated_at) VALUES ('week:1', 't0')"))
mr_code = "\n".join(line.split("--", 1)[0] for line in mr_sql.splitlines()).upper()
assert not re.search(r"\b(DROP|DELETE|UPDATE|RENAME|ALTER)\b", mr_code), "0090 only creates its tables and seeds two rows"
assert mr_code.count("CREATE TABLE IF NOT EXISTS") == 4 and mr_code.count("INSERT OR IGNORE INTO") == 2
assert "MODEL_ROUTER." not in mr_code, "no migration grants the model router capabilities"
mr_db.close()
print("PASS: 0090 model_router (additive: four tables, the state seeded off and the breaker closed, CHECKs hold, ai_usage unaltered, applies twice)")

# 0091 (owner 2026-11-26: "tambahkan untuk semua beam toggle dari cta dan juga xauusd di command"): one Beam switch per
# system (cerebrum, cta, xauusd) and one global paid stop. model_router_state is rebuilt (its key and CHECKs change, as in
# 0069): the 0090 row becomes Cerebrum's with every value kept; an off_paid row moves its paid sign to model_router_global.
def mrs_db_before():
    d = sqlite3.connect(":memory:")
    d.execute("PRAGMA foreign_keys = ON")
    for migration in sorted(ROOT.glob("*.sql")):
        if migration.name >= "0091":
            break
        d.executescript(migration.read_text(encoding="utf-8"))
    return d
mrs_sql = (ROOT / "0091_model_router_systems.sql").read_text(encoding="utf-8")
mrs_cols = "state, mode, paid_cap_usd, spent_usd, updated_by, updated_at, reason"
for label, update in (
    ("default", None),
    ("on", "UPDATE model_router_state SET state = 'on', updated_by = 'owner@x', updated_at = 't1', reason = 'turned on (free_only)'"),
    ("capped", "UPDATE model_router_state SET state = 'on', mode = 'paid_capped', paid_cap_usd = 5, spent_usd = 0.5, updated_by = 'owner@x', updated_at = 't2', reason = 'capped'"),
    ("off_paid", "UPDATE model_router_state SET state = 'off_paid', updated_by = 'agent:x', updated_at = 't3', reason = 'paid sign: http_402'"),
    ("off_retention", "UPDATE model_router_state SET state = 'off_retention', updated_by = 'system:model-router', updated_at = 't4', reason = 'retention header: contributor'"),
):
    mrs_db = mrs_db_before()
    if update:
        mrs_db.execute(update)
    mrs_db.execute("INSERT INTO audit_events (event_id, event_type, actor, subject, outcome, payload_json, previous_hash, event_hash, created_at) VALUES ('e-mr', 'model_router.state_changed', 'x', 'model_router', 'on', '{}', NULL, 'h', 't0')")
    old = mrs_db.execute(f"SELECT {mrs_cols} FROM model_router_state WHERE id = 'global'").fetchone()
    audits = mrs_db.execute("SELECT * FROM audit_events ORDER BY rowid").fetchall()
    others = {t: mrs_db.execute(f"SELECT sql FROM sqlite_master WHERE name = '{t}'").fetchone() for t in ("model_calls_daily", "model_router_counters", "model_router_health")}
    schema_before = {r[0] for r in mrs_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
    mrs_db.executescript(mrs_sql)
    schema_after = {r[0] for r in mrs_db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view')")}
    assert schema_after - schema_before == {"model_router_global", "sqlite_autoindex_model_router_global_1"}, (label, sorted(schema_after ^ schema_before))
    assert "model_router_state_0091" not in schema_after
    cer = mrs_db.execute(f"SELECT {mrs_cols} FROM model_router_state WHERE system = 'cerebrum'").fetchone()
    want = (("off",) + old[1:]) if old[0] == "off_paid" else old
    assert cer == want, (label, cer, old)
    g = mrs_db.execute("SELECT paid_off, updated_by, updated_at, reason FROM model_router_global").fetchall()
    assert g == ([(1,) + old[4:]] if old[0] == "off_paid" else [(0, "migration:0091", "2026-11-26T00:00:00.000Z", None)]), (label, g)
    assert mrs_db.execute("SELECT system, stopped_by_paid FROM model_router_state ORDER BY system").fetchall() == [("cerebrum", 1 if old[0] == "off_paid" else 0), ("cta", 0), ("xauusd", 0)], f"{label}: only an off_paid row is marked as stopped by the paid sign"
    assert mrs_db.execute("SELECT system, state, mode, paid_cap_usd, spent_usd, last_status_read_at FROM model_router_state WHERE system != 'cerebrum' ORDER BY system").fetchall() == [
        ("cta", "off", "free_only", None, 0, None), ("xauusd", "off", "free_only", None, 0, None)], label
    assert mrs_db.execute("SELECT * FROM audit_events ORDER BY rowid").fetchall() == audits, f"{label}: the audit trail is untouched"
    assert {t: mrs_db.execute(f"SELECT sql FROM sqlite_master WHERE name = '{t}'").fetchone() for t in others} == others, "the ledger, counters and breaker are not altered"
    expect_integrity_error("0091 system", lambda: mrs_db.execute("INSERT INTO model_router_state (system, state, mode, updated_by, updated_at) VALUES ('aether', 'off', 'free_only', 'x', 't0')"))
    expect_integrity_error("0091 one row per system", lambda: mrs_db.execute("INSERT INTO model_router_state (system, state, mode, updated_by, updated_at) VALUES ('cta', 'off', 'free_only', 'x', 't0')"))
    expect_integrity_error("0091 off_paid is not a row state", lambda: mrs_db.execute("UPDATE model_router_state SET state = 'off_paid' WHERE system = 'cta'"))
    expect_integrity_error("0091 paid_capped needs a cap", lambda: mrs_db.execute("UPDATE model_router_state SET mode = 'paid_capped' WHERE system = 'xauusd'"))
    expect_integrity_error("0091 one global row", lambda: mrs_db.execute("INSERT INTO model_router_global (id, paid_off, updated_by, updated_at) VALUES ('other', 0, 'x', 't0')"))
    expect_integrity_error("0091 paid_off is 0 or 1", lambda: mrs_db.execute("UPDATE model_router_global SET paid_off = 2"))
    expect_integrity_error("0091 stopped_by_paid only on an off switch", lambda: mrs_db.execute("UPDATE model_router_state SET state = 'on', stopped_by_paid = 1 WHERE system = 'cta'"))
    expect_integrity_error("0091 stopped_by_paid is 0 or 1", lambda: mrs_db.execute("UPDATE model_router_state SET stopped_by_paid = 2 WHERE system = 'cta'"))
    mrs_db.close()
mrs_code = "\n".join(line.split("--", 1)[0] for line in mrs_sql.splitlines()).upper()
assert re.findall(r"\bDROP\s+TABLE\s+(\w+)", mrs_code) == ["MODEL_ROUTER_STATE"], "0091 drops only the table it rebuilds"
assert "ALTER TABLE MODEL_ROUTER_STATE_0091 RENAME TO MODEL_ROUTER_STATE" in mrs_code
assert not re.search(r"\b(DELETE|UPDATE)\b", mrs_code), "0091 copies rows; it deletes and updates none"
assert "MODEL_ROUTER." not in mrs_code, "no migration grants the model router capabilities"
print("PASS: 0091 model_router_systems (per-system switches: the 0090 row kept as Cerebrum's, off_paid moved to the global stop, CTA and xauusd seeded off, CHECKs hold, audit trail untouched)")

# Migration 0095 (TV exit, 2026-12-01): xauusd-fundamental-news-ingestion's label only. The row that still carries the
# 0004 label gets the news-ingestion display name and purpose; status, versions and every other row stay; a second
# run changes nothing.
tvx_db = sqlite3.connect(":memory:")
tvx_db.execute("PRAGMA foreign_keys = ON")
for migration in sorted(ROOT.glob("*.sql")):
    if migration.name < "0095_":
        tvx_db.executescript(migration.read_text(encoding="utf-8"))
tvx_cols = "service_id, display_name, environment, status, desired_version, observed_version, metadata_json, created_at, updated_at"
tvx_before = {r[0]: r for r in tvx_db.execute(f"SELECT {tvx_cols} FROM service_registry ORDER BY service_id")}
assert tvx_before["xauusd-fundamental-news-ingestion"][1] == "XAUUSD TradingView MCP Gateway", "0004 seeded the old label"
tvx_sql = (ROOT / "0095_xauusd_news_ingestion_label.sql").read_text(encoding="utf-8")
tvx_db.executescript(tvx_sql)
tvx_after = {r[0]: r for r in tvx_db.execute(f"SELECT {tvx_cols} FROM service_registry ORDER BY service_id")}
assert set(tvx_after) == set(tvx_before), "0095 adds and removes no row"
assert {k: v for k, v in tvx_after.items() if k != "xauusd-fundamental-news-ingestion"} == {k: v for k, v in tvx_before.items() if k != "xauusd-fundamental-news-ingestion"}, "0095 changes one row only"
old_row, new_row = tvx_before["xauusd-fundamental-news-ingestion"], tvx_after["xauusd-fundamental-news-ingestion"]
assert new_row[1] == "XAUUSD News Ingestion (RSS/GDELT)", new_row[1]
assert new_row[2:6] == old_row[2:6], "environment, status and versions are unchanged"
old_meta, new_meta = json.loads(old_row[6]), json.loads(new_row[6])
assert "RSS feeds and GDELT" in new_meta["purpose"] and "TradingView gateway was retired" in new_meta["purpose"], new_meta["purpose"]
assert {k: v for k, v in new_meta.items() if k != "purpose"} == {k: v for k, v in old_meta.items() if k != "purpose"}, "only metadata_json.purpose changes"
assert new_row[7:9] == old_row[7:9], "created_at and updated_at (the Drift Detector's last-seen heartbeat) are kept"
tvx_db.executescript(tvx_sql)
assert tvx_db.execute(f"SELECT {tvx_cols} FROM service_registry WHERE service_id = 'xauusd-fundamental-news-ingestion'").fetchone() == new_row, "a second run changes nothing"
tvx_code = "\n".join(line.split("--", 1)[0] for line in tvx_sql.splitlines()).upper()
assert not re.search(r"\b(DELETE|DROP|INSERT|ALTER)\b", tvx_code), "0095 only updates"
assert tvx_code.count("UPDATE SERVICE_REGISTRY") == 1 and "WHERE SERVICE_ID = 'XAUUSD-FUNDAMENTAL-NEWS-INGESTION'" in tvx_code
tvx_db.close()
print("PASS: 0095 xauusd_news_ingestion_label (one row relabelled from the TradingView gateway to RSS/GDELT news ingestion, nothing else changes, idempotent)")
