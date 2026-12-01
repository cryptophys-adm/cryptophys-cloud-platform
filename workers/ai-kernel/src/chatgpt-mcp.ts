// CG1 (owner 2026-11-28: "Terbatas (Recommended)", and in the platform session "approved": a 7-day grant session,
// Telegram on every approval request, a read token for the orchestrator; ADR-0017 amendment 2026-11-28): the ChatGPT
// connector's MCP endpoint, POST /mcp/chatgpt. ChatGPT is the owner's middleman: it signs in as the owner through its
// own Access application (Managed OAuth; index.ts accepts only that application's AUD here, and only the owner), and
// every call is the ChatGPT client (via "chatgpt"), whatever the identity.
//
// Tools (CHATGPT_ALLOWED_TOOLS), each on an existing primitive, each decided by the Policy Engine first (action
// chatgpt.tool; deny by default) and audited as mcp.chatgpt_call with its argument keys only:
//   task_create       a typed proposal draft (H2b's draft path, via 'chatgpt'); the owner confirms in the Console
//   task_list         typed proposals, councils and evolution intents (with next_actor and last_update)
//   task_get          one typed proposal (tp_) or evolution intent (int_) with its history
//   task_status       the state and next actor of one of them
//   reports_read      recent agent reports, bounded
//   approval_request  asks the owner to decide a waiting draft: the owner's inbox lists it, and a Telegram notice
//   task_cancel       withdraws a draft this client made, still waiting
//   report_detail     one allowed report in full (CG1b, owner 2026-11-28 "ya versi penuh"): its body with every
//                     credential redacted (secret-redact.ts), paged at REPORT_DETAIL_MAX_BYTES
// There is no approve, confirm, merge, deploy, mode, secret, Access or trading tool. Rate limits per identity
// (CHATGPT_LIMITS); text is words only (no price-like number, no secret), capped; unknown arguments are refused.
import type { JsonObject } from "../../control-plane-shared/src/http.ts";
import { appendAuditEvent } from "../../control-plane-shared/src/audit.ts";
import { normalizeText, textCarriesPrice } from "../../control-plane-shared/src/correction.ts";
import { secretInText } from "../../control-plane-shared/src/conversation.ts";
import { redactSecrets } from "../../control-plane-shared/src/secret-redact.ts";
import { CHATGPT_ALLOWED_TOOLS, CHATGPT_LIMITS, CHATGPT_POLICY_ACTION, CHATGPT_SOURCE, isChatgptTool, type ChatgptTool } from "../../control-plane-shared/src/chatgpt-policy.ts";
import { TP_LIMITS, TP_SCHEMA, newProposalId, type TypedProposal } from "../../control-plane-shared/src/typed-proposal.ts";
import { isPolicyParameter } from "../../control-plane-shared/src/policy-params.ts";
import { PROTOCOL_VERSION } from "./mcp.ts";
import type { KernelHttpEnv } from "./kernel.ts";
/** The report kinds ChatGPT may read: the platform's reviewer and digest reports; never signal, HUD or xauusd digests. */
export const CHATGPT_REPORT_KINDS = Object.freeze(["platform_digest", "audit_digest", "knowledge_audit"] as const);
import { listCouncils } from "./council.ts";
import { evolutionView, intentDetail } from "./evolution-view.ts";
import { ProposalError, cancelChatgptDraft, insertDraft, listTypedProposals, readTypedProposal } from "./proposals.ts";
import { OWNER_PANEL_URL } from "./owner-notices.ts";

export const CALL_EVENT = "mcp.chatgpt_call";
export const APPROVAL_EVENT = "chatgpt.approval_requested";

const str = (description: string, maxLength: number) => ({ type: "string", description, maxLength });
interface Tool { name: ChatgptTool; description: string; inputSchema: JsonObject; args: readonly string[] }
export const CHATGPT_TOOLS: readonly Tool[] = Object.freeze([
  { name: "task_create", args: ["kind", "title", "rationale", "spec", "task_mode", "target", "value"], description: "Create a task as a typed proposal draft for the owner to confirm in the Console: kind repository_task (a spec for the platform repository; task_mode code_change for the evolver, read_only for an investigation that changes nothing; without task_mode the evolver never takes it) or policy_parameter (a council-adjustable Policy Engine parameter and its value). Words only, never a price.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["repository_task", "policy_parameter"] }, title: str("short title", TP_LIMITS.title), rationale: str("why", TP_LIMITS.rationale), spec: str("what to build (repository_task)", 4000), task_mode: { type: "string", enum: ["code_change", "read_only"] }, target: str("the policy parameter (policy_parameter)", 80), value: { type: "integer" } }, required: ["kind", "title", "rationale"] } },
  { name: "task_list", args: ["via", "limit"], description: "List typed proposals (optionally only those ChatGPT made), councils and evolution intents with their next actor.",
    inputSchema: { type: "object", properties: { via: { type: "string", enum: ["chatgpt", "any"] }, limit: { type: "integer", minimum: 1, maximum: 50 } } } },
  { name: "task_get", args: ["id"], description: "One typed proposal (tp_...) or evolution intent (int_...) with its history.", inputSchema: { type: "object", properties: { id: str("tp_... or int_...", 40) }, required: ["id"] } },
  { name: "task_status", args: ["id"], description: "The state and next actor of a typed proposal or evolution intent.", inputSchema: { type: "object", properties: { id: str("tp_... or int_...", 40) }, required: ["id"] } },
  { name: "reports_read", args: ["kind", "limit"], description: "Recent agent reports (reviewer and digest reports), newest first.", inputSchema: { type: "object", properties: { kind: str("optional report kind", 40), limit: { type: "integer", minimum: 1, maximum: 20 } } } },
  { name: "approval_request", args: ["proposal_id", "note"], description: "Ask the owner to decide a waiting draft. The owner's inbox lists it and a Telegram notice goes out; the owner clicks in the Console. Nothing is approved here.",
    inputSchema: { type: "object", properties: { proposal_id: str("tp_...", 19), note: str("what the owner should look at, words only", 300) }, required: ["proposal_id"] } },
  { name: "task_cancel", args: ["proposal_id"], description: "Withdraw a draft this ChatGPT client made, while it still waits.", inputSchema: { type: "object", properties: { proposal_id: str("tp_...", 19) }, required: ["proposal_id"] } },
  { name: "report_detail", args: ["report_id", "offset"], description: "One agent report in full (a report_id from reports_read): subject, severity, agent, kind, time, acknowledgement and the whole body (findings, evidence, diagnostics, refs, recommendations), credentials redacted. A report over 32 KB comes in pages: call again with offset set to next_offset and join the chunks.",
    inputSchema: { type: "object", properties: { report_id: str("rpt_...", 68), offset: { type: "integer", minimum: 0, description: "byte offset into the report's JSON, from next_offset" } }, required: ["report_id"] } },
] as const);
if (CHATGPT_TOOLS.map((t) => t.name).join() !== CHATGPT_ALLOWED_TOOLS.join()) throw new Error("chatgpt tools drift from CHATGPT_ALLOWED_TOOLS");

class ToolRefusal extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
const rpc = (id: unknown, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string) => Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const text = (value: unknown, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }], isError });
const iso = (ms: number) => new Date(ms).toISOString();

/** Words only, normalised, capped: a price-like number or a secret is refused. */
export function words(raw: unknown, field: string, max: number, required: boolean): string | null {
  if (raw === undefined || raw === null || raw === "") {
    if (required) throw new ToolRefusal("invalid_argument", `${field} is required`);
    return null;
  }
  if (typeof raw !== "string") throw new ToolRefusal("invalid_argument", `${field} is a text`);
  const t = normalizeText(raw);
  if (!t && required) throw new ToolRefusal("invalid_argument", `${field} is required`);
  if (t.length > max) throw new ToolRefusal("too_long", `${field} is at most ${max} characters`);
  if (secretInText(t)) throw new ToolRefusal("carries_secret", `${field} carries a secret; never paste a token or a password`);
  if (textCarriesPrice(t)) throw new ToolRefusal("carries_price", `${field} carries a price-like number (3 digits or more); words only`);
  return t || null;
}

async function counted(env: KernelHttpEnv, actor: string, sinceMs: number, tool?: ChatgptTool): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM audit_events WHERE event_type = ? AND created_at >= ? AND actor = ?${tool ? " AND json_extract(payload_json, '$.tool') = ?" : ""}`,
  ).bind(CALL_EVENT, iso(sinceMs), actor, ...(tool ? [tool] : [])).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** The rate limit that refuses this call, or null. Counted from the audit ledger (index on event_type, created_at). */
export async function rateLimited(env: KernelHttpEnv, actor: string, tool: ChatgptTool, now: number): Promise<string | null> {
  if (await counted(env, actor, now - 60_000) >= CHATGPT_LIMITS.per_minute) return `at most ${CHATGPT_LIMITS.per_minute} calls a minute`;
  if (await counted(env, actor, now - 86_400_000) >= CHATGPT_LIMITS.per_day) return `at most ${CHATGPT_LIMITS.per_day} calls a day`;
  if (tool === "task_create" && await counted(env, actor, now - 86_400_000, "task_create") >= CHATGPT_LIMITS.task_create_per_day) return `at most ${CHATGPT_LIMITS.task_create_per_day} tasks a day`;
  if (tool === "approval_request" && await counted(env, actor, now - 86_400_000, "approval_request") >= CHATGPT_LIMITS.approval_request_per_day) return `at most ${CHATGPT_LIMITS.approval_request_per_day} approval requests a day`;
  return null;
}

/** The most a report_detail answer carries, in bytes of the tool's text; a larger report comes in pages. */
export const REPORT_DETAIL_MAX_BYTES = 32 * 1024;
const RPT = /^rpt_[A-Za-z0-9_-]{1,64}$/;
const utf8 = new TextEncoder();
const bytesOf = (s: string) => utf8.encode(s).length;
/** Extra audit fields a tool reports (keys and sizes only, never a body). */
type AuditMeta = Record<string, unknown>;

/** report_detail: one report of an allowed kind, redacted; an unknown id and a kind not allowed are the same not_found. */
async function reportDetail(env: KernelHttpEnv, a: JsonObject, meta: AuditMeta): Promise<unknown> {
  const reportId = typeof a.report_id === "string" ? a.report_id : "";
  if (!RPT.test(reportId)) throw new ToolRefusal("invalid_argument", "report_id is rpt_ and up to 64 letters, digits, _ or -");
  if (a.offset !== undefined && !(Number.isSafeInteger(a.offset) && (a.offset as number) >= 0)) throw new ToolRefusal("invalid_argument", "offset is a non-negative integer");
  meta.report_id = reportId;
  const kinds = [...CHATGPT_REPORT_KINDS];
  const row = await env.DB.prepare(
    `SELECT r.report_id, r.agent_id, r.kind, r.severity, r.subject, r.body_json, r.created_at,
       k.acknowledged_by, k.reason AS ack_reason, k.acknowledged_at
     FROM agent_reports r LEFT JOIN agent_report_acknowledgements k ON k.report_id = r.report_id
     WHERE r.report_id = ? AND r.kind IN (${kinds.map(() => "?").join(", ")})`,
  ).bind(reportId, ...kinds).first<{ report_id: string; agent_id: string; kind: string; severity: string; subject: string; body_json: string | null; created_at: string; acknowledged_by: string | null; ack_reason: string | null; acknowledged_at: string | null }>();
  if (!row) throw new ToolRefusal("not_found", "no such report");
  meta.kind = row.kind;
  let body: unknown = row.body_json;
  if (typeof row.body_json === "string") { try { body = JSON.parse(row.body_json); } catch { body = row.body_json; } }
  const { value: report, redactions } = redactSecrets({
    report_id: row.report_id, kind: row.kind, severity: row.severity, agent_id: row.agent_id, subject: row.subject, created_at: row.created_at,
    acknowledgement: row.acknowledged_at ? { acknowledged_by: row.acknowledged_by, reason: row.ack_reason, acknowledged_at: row.acknowledged_at } : null,
    body: body ?? null,
  });
  meta.redactions = redactions;
  const offset = (a.offset as number | undefined) ?? 0;
  const whole = { report_id: reportId, offset: 0, truncated: false, next_offset: null, redactions, report };
  if (offset === 0 && bytesOf(JSON.stringify(whole, null, 2)) <= REPORT_DETAIL_MAX_BYTES) {
    meta.bytes = bytesOf(JSON.stringify(whole, null, 2)); meta.truncated = false;
    return whole;
  }
  // Paged: the report's compact JSON, cut on a UTF-8 character boundary; the chunks joined in order parse as the report.
  const all = utf8.encode(JSON.stringify(report));
  if (offset >= all.length) throw new ToolRefusal("invalid_argument", `offset is past the end of the report (${all.length} bytes)`);
  let start = offset;
  while (start < all.length && (all[start] & 0xc0) === 0x80) start += 1;
  const page = (budget: number) => {
    let end = Math.min(all.length, start + Math.max(1, budget));
    while (end < all.length && end > start + 1 && (all[end] & 0xc0) === 0x80) end -= 1;
    const next = end < all.length ? end : null;
    return { report_id: reportId, offset: start, truncated: next !== null, next_offset: next, total_bytes: all.length, redactions, chunk: new TextDecoder().decode(all.subarray(start, end)) };
  };
  let budget = REPORT_DETAIL_MAX_BYTES - 512, out = page(budget);
  for (let size = bytesOf(JSON.stringify(out, null, 2)); size > REPORT_DETAIL_MAX_BYTES; size = bytesOf(JSON.stringify(out, null, 2))) {
    budget -= Math.max(64, size - REPORT_DETAIL_MAX_BYTES);
    out = page(budget);
  }
  meta.bytes = bytesOf(JSON.stringify(out, null, 2)); meta.truncated = out.truncated; meta.offset = out.offset;
  return out;
}

const intOf = (v: unknown, lo: number, hi: number, dflt: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? v as number : dflt);
const TP = /^tp_[0-9a-f]{16}$/;
const INT = /^int_[0-9a-f]{12}$/;

async function runTool(env: KernelHttpEnv, actor: string, tool: ChatgptTool, a: JsonObject, now: number, meta: AuditMeta = {}): Promise<unknown> {
  switch (tool) {
    case "report_detail": return await reportDetail(env, a, meta);
    case "task_create": {
      const kind = a.kind;
      if (kind !== "repository_task" && kind !== "policy_parameter") throw new ToolRefusal("invalid_argument", "kind is repository_task or policy_parameter");
      const title = words(a.title, "title", TP_LIMITS.title, true)!;
      const rationale = words(a.rationale, "rationale", TP_LIMITS.rationale, true)!;
      let tp: TypedProposal;
      const base = { schema: TP_SCHEMA as typeof TP_SCHEMA, proposal_id: newProposalId(), title, rationale, measurement: null, origin: { source: "chat" as const, ref: `chatgpt:${actor}`.slice(0, 200) }, evidence_refs: [], requires: ["owner_confirm"] };
      if (kind === "repository_task") {
        if (a.target !== undefined || a.value !== undefined) throw new ToolRefusal("invalid_argument", "a repository_task takes a spec, not a target or a value");
        if (a.task_mode !== undefined && a.task_mode !== "code_change" && a.task_mode !== "read_only") throw new ToolRefusal("invalid_argument", "task_mode is code_change or read_only");
        tp = { ...base, kind, target: "platform", params: { spec: words(a.spec, "spec", 4000, true)!, ...(a.task_mode !== undefined ? { task_mode: a.task_mode } : {}) } };
      } else {
        if (a.spec !== undefined || a.task_mode !== undefined) throw new ToolRefusal("invalid_argument", "a policy_parameter takes a target and a value, not a spec or a task_mode");
        const target = typeof a.target === "string" ? a.target : "";
        if (!isPolicyParameter(target)) throw new ToolRefusal("invalid_argument", "target is a council-adjustable policy parameter");
        tp = { ...base, kind, target, params: { value: a.value } };
      }
      const r = await insertDraft(env.DB, tp, actor, now, { via: "chatgpt" });
      if (!r.ok) throw new ToolRefusal("invalid_task", `the task is not a valid typed proposal: ${r.errors.slice(0, 5).join(", ")}`);
      return { proposal_id: r.proposal_id, state: "draft", next: "the owner confirms or rejects it in the Console (Proposals)" };
    }
    case "task_list": {
      const limit = intOf(a.limit, 1, 50, 20);
      const via = a.via === "chatgpt" ? "chatgpt" : undefined;
      if (a.via !== undefined && a.via !== "chatgpt" && a.via !== "any") throw new ToolRefusal("invalid_argument", "via is chatgpt or any");
      const proposals = (await listTypedProposals(env.DB, via ? { via } : {})).proposals.slice(0, limit)
        .map((p: any) => ({ id: p.proposal_id, kind: p.kind, state: p.state, title: p.title, via: p.via ?? null, created_at: p.created_at, expires_at: p.expires_at }));
      const councils = ((await listCouncils(env.DB)).councils as any[]).slice(0, limit).map((c) => ({ id: c.session_id, topic: c.topic, state: c.state, created_at: c.created_at }));
      const evo = await evolutionView(env.DB, now);
      const intents = ((evo.intents ?? []) as any[]).slice(0, limit).map((i) => ({ id: i.intent_id, title: i.title, state: i.state, next_actor: i.next_actor, stale: i.stale, last_update: i.last_update ?? null }));
      return { proposals, councils, intents };
    }
    case "task_get":
    case "task_status": {
      const id = typeof a.id === "string" ? a.id : "";
      if (TP.test(id)) {
        const p = await readTypedProposal(env.DB, id) as any;
        return tool === "task_status" ? { id, state: p.state, next_actor: p.state === "draft" ? "owner" : p.handoff_path ?? "none", expires_at: p.expires_at } : p;
      }
      if (INT.test(id)) {
        const d = await intentDetail(env.DB, id, now) as any;
        if (!d?.intent) throw new ToolRefusal("not_found", "no such evolution intent");
        return tool === "task_status" ? { id, state: d.intent.state, next_actor: d.intent.next_actor, stale: d.intent.stale } : d;
      }
      throw new ToolRefusal("invalid_argument", "id is tp_ and 16 hex digits, or int_ and 12 hex digits");
    }
    case "reports_read": {
      // The coordinator's review of CG1 (2026-11-28): summary fields only, from an explicit allowlist of report kinds
      // (the platform's reviewer and digest reports, never a kind that carries trading numbers); never the body,
      // payload or evidence; a subject that is not words only is withheld.
      const kind = a.kind === undefined ? null : typeof a.kind === "string" && (CHATGPT_REPORT_KINDS as readonly string[]).includes(a.kind) ? a.kind : null;
      if (a.kind !== undefined && kind === null) throw new ToolRefusal("invalid_argument", `kind is one of ${CHATGPT_REPORT_KINDS.join(", ")}`);
      const kinds = kind ? [kind] : [...CHATGPT_REPORT_KINDS];
      const rows = (await env.DB.prepare(
        `SELECT r.report_id, r.agent_id, r.kind, r.severity, r.subject, r.created_at,
           EXISTS (SELECT 1 FROM agent_report_acknowledgements k WHERE k.report_id = r.report_id) AS acknowledged
         FROM agent_reports r WHERE r.kind IN (${kinds.map(() => "?").join(", ")}) ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`,
      ).bind(...kinds, intOf(a.limit, 1, 20, 10)).all<{ report_id: string; agent_id: string; kind: string; severity: string; subject: string; created_at: string; acknowledged: number }>()).results;
      return {
        reports: rows.map((r) => {
          const subject = typeof r.subject === "string" ? r.subject.slice(0, 200) : "";
          return {
            report_id: r.report_id, agent_id: r.agent_id, kind: r.kind, severity: r.severity, created_at: r.created_at, acknowledged: Boolean(r.acknowledged),
            subject: subject && !textCarriesPrice(subject) && !secretInText(subject) ? subject : "(subject withheld: not words only)",
          };
        }),
      };
    }
    case "approval_request": {
      const id = typeof a.proposal_id === "string" ? a.proposal_id : "";
      if (!TP.test(id)) throw new ToolRefusal("invalid_argument", "proposal_id is tp_ and 16 hex digits");
      const note = words(a.note, "note", 300, false);
      const p = await readTypedProposal(env.DB, id) as any;
      if (p.state !== "draft") throw new ToolRefusal("not_a_draft", `the proposal is ${p.state}; only a waiting draft can be put to the owner`);
      // Every request reaches the owner by Telegram (owner, 2026-11-28: "Setiap permintaan"); the inbox lists the draft.
      let telegram = "not_configured";
      if (typeof env.OWNER_TELEGRAM?.notify === "function") {
        try {
          const r = await env.OWNER_TELEGRAM.notify({ change: "opened", title: `ChatGPT asks for your decision: ${p.title}`.slice(0, 200), lines: [`Proposal ${id} (${p.kind}), a draft waiting for you.`, ...(note ? [`Note: ${note}`] : []), `Source: ${CHATGPT_SOURCE}. Decide it in the Console; nothing is approved by ChatGPT.`], link: OWNER_PANEL_URL });
          telegram = r?.sent === true ? "sent" : `failed: ${String(r?.reason ?? "not sent").slice(0, 80)}`;
        } catch (err) {
          telegram = `failed: ${String((err as Error)?.message ?? err).slice(0, 80)}`;
        }
      }
      await appendAuditEvent(env.DB, { event_type: APPROVAL_EVENT, actor, subject: `proposal:${id}`, outcome: "requested", payload: { proposal_id: id, source: CHATGPT_SOURCE, note, telegram } });
      return { proposal_id: id, requested: true, telegram, next: "the owner decides in the Console" };
    }
    case "task_cancel": {
      const id = typeof a.proposal_id === "string" ? a.proposal_id : "";
      return await cancelChatgptDraft(env.DB, actor, id, now);
    }
  }
}

export async function handleChatgptMcp(request: Request, env: KernelHttpEnv, actor: string, now = Date.now()): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  let msg: JsonObject;
  try { msg = (await request.json()) as JsonObject; } catch { return rpcError(null, -32700, "parse error"); }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, -32600, "invalid request");
  const id = msg.id;
  if (id === undefined) return new Response(null, { status: 202 });
  const params = (msg.params ?? {}) as JsonObject;
  switch (msg.method) {
    case "initialize":
      return rpc(id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "cryptophys-ai-kernel-chatgpt", version: "1.0.0" },
        instructions: "The cryptophys platform for the owner's ChatGPT: create tasks as drafts, read status and reports (a report in full, credentials redacted), and ask the owner for a decision. Merges, deploys, live trading, secrets and funds are the owner's clicks in the Console; no tool here can do them." });
    case "ping": return rpc(id, {});
    case "tools/list": return rpc(id, { tools: CHATGPT_TOOLS.map(({ args: _a, ...t }) => t) });
    case "tools/call": {
      const name = params.name;
      const args = (params.arguments ?? {}) as JsonObject;
      const audit = (outcome: string, extra: Record<string, unknown> = {}) => appendAuditEvent(env.DB, {
        event_type: CALL_EVENT, actor, subject: `chatgpt:${typeof name === "string" && isChatgptTool(name) ? name : "unknown"}`, outcome,
        payload: { source: CHATGPT_SOURCE, via: "chatgpt", tool: typeof name === "string" && isChatgptTool(name) ? name : null, arg_keys: Object.keys(args && typeof args === "object" ? args : {}).slice(0, 12).map((k) => k.slice(0, 40)), ...extra },
      });
      if (!isChatgptTool(name)) { await audit("refused", { reason: "unknown_tool" }); return rpcError(id, -32602, "unknown tool"); }
      const tool = CHATGPT_TOOLS.find((t) => t.name === name)!;
      if (!args || typeof args !== "object" || Array.isArray(args)) { await audit("refused", { reason: "invalid_arguments" }); return rpc(id, text({ error: "invalid_arguments" }, true)); }
      const extra = Object.keys(args).filter((k) => !tool.args.includes(k));
      if (extra.length) { await audit("refused", { reason: "unknown_argument" }); return rpc(id, text({ error: "unknown_argument", message: `${name} takes only ${tool.args.join(", ")}` }, true)); }
      const limited = await rateLimited(env, actor, name, now);
      if (limited) { await audit("rate_limited", { reason: limited }); return rpc(id, text({ error: "rate_limited", message: limited }, true)); }
      // The Policy Engine decides every call first (deny by default for the ChatGPT client); no binding: refused.
      let decision: { decision: string; decision_id?: string; reason?: string } | null = null;
      try { decision = await env.POLICY.evaluate({ subject: actor, action: CHATGPT_POLICY_ACTION, resource: name, context: { via: "chatgpt" } }); } catch { decision = null; }
      if (decision?.decision !== "allow") {
        await audit("denied", { reason: decision?.reason ?? "policy_unavailable", decision_id: decision?.decision_id ?? null });
        return rpc(id, text({ error: "denied", message: decision?.reason ?? "policy_unavailable" }, true));
      }
      const meta: AuditMeta = {};
      try {
        const out = await runTool(env, actor, name, args, now, meta);
        await audit("succeeded", { decision_id: decision.decision_id ?? null, ...meta });
        return rpc(id, text(out));
      } catch (err) {
        const code = err instanceof ToolRefusal || err instanceof ProposalError ? (err as { code: string }).code : "failed";
        await audit("refused", { reason: code, ...meta });
        return rpc(id, text({ error: code, message: String((err as Error)?.message ?? err).slice(0, 300) }, true));
      }
    }
    default: return rpcError(id, -32601, `method not found: ${msg.method}`);
  }
}
