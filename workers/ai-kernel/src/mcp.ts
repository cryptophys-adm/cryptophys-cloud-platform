/**
 * MCP front door of the AI Worker OS (ADR-0007): JSON-RPC 2.0 over streamable HTTP (single
 * JSON responses, no SSE). It sits behind Cloudflare Access:
 *  - Operator sessions (identities in OPERATOR_IDENTITIES) see the operator tools. No tool
 *    can approve, deploy, rotate secrets or touch funds, and re-enabling agents needs an approver.
 *  - Agent sessions (service tokens bound in agent_principals, TP-009) see only agent_whoami,
 *    agent_observe (tier 0) and agent_syscall (tier <= 1, gated by Policy Engine and external_tier_limit).
 */
import type { JsonObject } from "../../control-plane-shared/src/http.ts";
import { appendAuditEvent } from "../../control-plane-shared/src/audit.ts";
import { CAPABILITIES, getAgent } from "../../control-plane-shared/src/capabilities.ts";
import { observe, syscall } from "./syscall.ts";
import { listAgents, listActions, setAgentStatus, setAgentsEnabled, wakeAgent, type KernelHttpEnv } from "./kernel.ts";
import { listReports } from "./reports.ts";

export const PROTOCOL_VERSION = "2025-06-18";
export const MCP_OBSERVE_LIMIT_PER_MIN = 60;

interface Tool { name: string; description: string; inputSchema: JsonObject; approverOnly?: boolean }
const str = (description: string) => ({ type: "string", description });

export const TOOLS: Tool[] = [
  { name: "platform_status", description: "Drift per service, recent signal ingestion runs, open agent proposals and the kill switch.", inputSchema: { type: "object", properties: {} } },
  { name: "list_capabilities", description: "The capability catalog with autonomy tiers (0 observe, 1 propose, 2 reversible act, 3 human only).", inputSchema: { type: "object", properties: {} } },
  { name: "list_agents", description: "Registered agents, their tier limit, capabilities and status.", inputSchema: { type: "object", properties: {} } },
  { name: "list_agent_actions", description: "Recent syscalls of an agent with their policy decision and outcome.",
    inputSchema: { type: "object", properties: { agent_id: str("agent id"), limit: { type: "integer", minimum: 1, maximum: 100 } }, required: ["agent_id"] } },
  { name: "list_reports", description: "Recent advisory agent reports (signal, audit, platform, xauusd, and hud digests).",
    inputSchema: { type: "object", properties: { agent_id: str("optional agent id"), kind: str("optional report kind (signal_digest, audit_digest, platform_digest, xauusd_digest, hud_digest)"), limit: { type: "integer", minimum: 1, maximum: 100 } } } },
  { name: "wake_agent", description: "Run one agent cycle now (supervisor, signal-analyst, auditor, or adr-steward) and return its report.", inputSchema: { type: "object", properties: { agent_id: str("agent id") }, required: ["agent_id"] } },
  { name: "suspend_agent", description: "Suspend an agent (any operator).", inputSchema: { type: "object", properties: { agent_id: str("agent id"), reason: str("why") }, required: ["agent_id", "reason"] } },
  { name: "resume_agent", description: "Resume a suspended agent (approver only).", approverOnly: true, inputSchema: { type: "object", properties: { agent_id: str("agent id") }, required: ["agent_id"] } },
  { name: "set_agents_enabled", description: "Global kill switch: false stops every agent (any operator); true needs the owner (HAIC H5b).",
    inputSchema: { type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"] } },
];

export const AGENT_TOOLS: Tool[] = [
  {
    name: "agent_whoami",
    description: "Return this external agent session's agent_id, tier_max, and granted capabilities with tiers.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "agent_observe",
    description: "Invoke a tier-0 read-only capability granted to this agent.",
    inputSchema: {
      type: "object",
      properties: {
        capability: str("tier-0 capability name (e.g. platform.observe, signals.observe, audit.verify, memory.recall)"),
        input: { type: "object", description: "optional capability input" },
      },
      required: ["capability"],
    },
  },
  {
    name: "agent_syscall",
    description: "Invoke a policy-gated capability (tier <= 1) as this agent.",
    inputSchema: {
      type: "object",
      properties: {
        capability: str("capability name (tier <= 1)"),
        input: { type: "object", description: "capability input object" },
      },
      required: ["capability"],
    },
  },
];

export interface AgentSession {
  agentId: string;
  accessIdentity: string;
}

const rpc = (id: unknown, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string) => Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const text = (value: unknown, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }], isError });

export async function handleMcp(
  request: Request,
  env: KernelHttpEnv,
  actor: string,
  isApprover: boolean,
  agentSession?: AgentSession,
  /** HAIC H5b: turning agents back on is the owner's; an approver account may still resume one agent. */
  isOwner = false,
): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  let msg: JsonObject;
  try { msg = (await request.json()) as JsonObject; } catch { return rpcError(null, -32700, "parse error"); }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, -32600, "invalid request");
  const id = msg.id;
  // Notifications (no id) get 202 Accepted with no body.
  if (id === undefined) return new Response(null, { status: 202 });
  const params = (msg.params ?? {}) as JsonObject;
  const activeTools = agentSession ? AGENT_TOOLS : TOOLS;
  switch (msg.method) {
    case "initialize":
      return rpc(id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "cryptophys-ai-kernel", version: "1.0.0" },
        instructions: "AI Worker OS for the cryptophys platform. Advisory: agents observe, propose and take bounded reversible actions under policy; humans approve the rest." });
    case "ping": return rpc(id, {});
    case "tools/list": return rpc(id, { tools: activeTools.map(({ approverOnly: _a, ...t }) => t) });
    case "tools/call": {
      const name = params.name as string;
      const args = (params.arguments ?? {}) as JsonObject;
      const tool = activeTools.find((t) => t.name === name);
      if (!tool) return rpcError(id, -32602, `unknown tool ${String(name)}`);
      try {
        if (agentSession) {
          return rpc(id, await callAgentTool(env, tool, args, agentSession));
        }
        return rpc(id, await callTool(env, tool, args, actor, isApprover, isOwner));
      } catch (err) {
        return rpc(id, text({ error: String((err as Error)?.message ?? err) }, true));
      }
    }
    default: return rpcError(id, -32601, `method not found: ${msg.method}`);
  }
}

async function callAgentTool(env: KernelHttpEnv, tool: Tool, args: JsonObject, session: AgentSession) {
  switch (tool.name) {
    case "agent_whoami": {
      const agent = await getAgent(env.DB, session.agentId);
      if (!agent) return text({ error: "agent_not_registered" }, true);
      const capabilities = JSON.parse(agent.capabilities_json) as string[];
      return text({
        agent_id: agent.agent_id,
        display_name: agent.display_name,
        status: agent.status,
        tier_max: agent.tier_max,
        access_identity: session.accessIdentity,
        capabilities: capabilities.map((c) => ({ capability: c, tier: CAPABILITIES[c]?.tier ?? null })),
      });
    }
    case "agent_observe": {
      const capability = String(args.capability ?? "");
      const cap = Object.hasOwn(CAPABILITIES, capability) ? CAPABILITIES[capability] : undefined;
      if (!cap || cap.tier !== 0) {
        return text({ outcome: "denied", capability, reason: "agent_observe_requires_tier_0" }, true);
      }
      // #335: at most MCP_OBSERVE_LIMIT_PER_MIN observe calls a minute per Access identity, counted from the audit
      // trail (index event_type, created_at). Only calls that ran count; a refusal is recorded once a minute per
      // identity, so a client hammering the endpoint adds no audit write per refused call.
      // Write volume: one hash-chained audit row per call that ran, at most 60 a minute (86,400 a day) per bound
      // identity, plus at most one refusal row a minute. On 2026-12-02 no external principal was bound
      // (agent_principals empty), so today's volume is zero; it grows only with each principal the owner binds.
      const since = new Date(Date.now() - 60_000).toISOString();
      const recent = await env.DB.prepare(
        `SELECT COALESCE(SUM(outcome <> 'rate_limited'), 0) AS ran, COALESCE(SUM(outcome = 'rate_limited'), 0) AS refused
         FROM audit_events WHERE event_type = 'mcp.agent_observe' AND created_at >= ? AND actor = ?`,
      ).bind(since, session.accessIdentity).first<{ ran: number; refused: number }>();
      if (Number(recent?.ran ?? 0) >= MCP_OBSERVE_LIMIT_PER_MIN) {
        if (Number(recent?.refused ?? 0) === 0) {
          await appendAuditEvent(env.DB, {
            event_type: "mcp.agent_observe",
            actor: session.accessIdentity,
            subject: capability,
            outcome: "rate_limited",
            payload: { agent_id: session.agentId, limit_per_min: MCP_OBSERVE_LIMIT_PER_MIN },
          });
        }
        return text({ outcome: "denied", capability, reason: "rate_limited", limit_per_min: MCP_OBSERVE_LIMIT_PER_MIN }, true);
      }
      const input = args.input && typeof args.input === "object" && !Array.isArray(args.input) ? (args.input as JsonObject) : {};
      const res = await syscall(env, session.agentId, capability, input);
      await appendAuditEvent(env.DB, {
        event_type: "mcp.agent_observe",
        actor: session.accessIdentity,
        subject: capability,
        outcome: String(res.outcome ?? "unknown"),
        payload: { agent_id: session.agentId, input_keys: Object.keys(input).sort().slice(0, 20) },
      });
      return text(res, res.outcome !== "succeeded");
    }
    case "agent_syscall": {
      const capability = String(args.capability ?? "");
      const input = args.input && typeof args.input === "object" && !Array.isArray(args.input) ? (args.input as JsonObject) : {};
      const res = await syscall(env, session.agentId, capability, input);
      return text(res, res.outcome !== "succeeded");
    }
  }
  return text({ error: "unknown tool" }, true);
}

async function callTool(env: KernelHttpEnv, tool: Tool, args: JsonObject, actor: string, isApprover: boolean, isOwner: boolean) {
  if (tool.approverOnly && !isApprover) return text({ error: "approver_required" }, true);
  const agentId = String(args.agent_id ?? "");
  switch (tool.name) {
    case "platform_status": return text(await observe(env));
    case "list_capabilities": return text(CAPABILITIES);
    case "list_agents": return text(await listAgents(env));
    case "list_agent_actions": return text(await listActions(env, agentId, Number(args.limit ?? 20)));
    case "list_reports":
      return text(await listReports(env.DB, {
        agent_id: typeof args.agent_id === "string" && args.agent_id ? args.agent_id : null,
        kind: typeof args.kind === "string" && args.kind ? args.kind : null,
        limit: Number(args.limit ?? 20),
      }));
    case "wake_agent": return text(await wakeAgent(env, agentId));
    case "suspend_agent": return text(await setAgentStatus(env, agentId, "suspended", actor, String(args.reason ?? "")));
    case "resume_agent": return text(await setAgentStatus(env, agentId, "enabled", actor, "resumed"));
    case "set_agents_enabled": {
      if (args.enabled === true && !isOwner) return text({ error: "owner_required" }, true);
      if (typeof args.enabled !== "boolean") return text({ error: "enabled must be a boolean" }, true);
      return text(await setAgentsEnabled(env, args.enabled, actor));
    }
  }
  return text({ error: "unknown tool" }, true);
}
