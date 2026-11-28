// CG1 (owner 2026-11-28: "Terbatas (Recommended)", and in the platform session "approved" to: a 7-day grant session,
// Telegram on every approval request, a read token for the orchestrator; ADR-0017 amendment 2026-11-28): what the
// ChatGPT connector may do. ChatGPT acts as the owner's middleman: it may create tasks (typed proposal drafts), read
// status and reports, and request the owner's approval. Merge, deploy, live trading, secrets and funds stay the owner's
// clicks in the Console. Deny by default: anything not on CHATGPT_ALLOWED_TOOLS is refused, for the owner too.
//
// The Policy Engine applies chatgptDecision before any of its rules: a request whose context says via "chatgpt" is
// allowed only as CHATGPT_POLICY_ACTION on an allowed tool, and every other action (deploy, consensus.execute of any
// action, recovery, registry, agent syscalls) is denied, whoever the subject is.

export const CHATGPT_ALLOWED_TOOLS = Object.freeze(["task_create", "task_list", "task_get", "task_status", "reports_read", "approval_request", "task_cancel", "report_detail"] as const);
export type ChatgptTool = (typeof CHATGPT_ALLOWED_TOOLS)[number];
export const isChatgptTool = (v: unknown): v is ChatgptTool => typeof v === "string" && (CHATGPT_ALLOWED_TOOLS as readonly string[]).includes(v);
/** The Policy Engine action a ChatGPT tool call is decided as (resource: the tool's name). */
export const CHATGPT_POLICY_ACTION = "chatgpt.tool";
export const CHATGPT_SOURCE = "ChatGPT via the owner's account";
/** Rate limits per identity: calls a minute and a day; task_create and approval_request a day. */
export const CHATGPT_LIMITS = Object.freeze({ per_minute: 30, per_day: 300, task_create_per_day: 10, approval_request_per_day: 20 });

/**
 * The ChatGPT client rule: null when the request is not from the ChatGPT client and is not a ChatGPT action (the
 * Policy Engine's own rules apply); otherwise the decision, deny unless an allowed tool is asked via chatgpt.
 */
export function chatgptDecision(action: string, resource: string, context: Record<string, unknown>): { allow: boolean; reason: string } | null {
  const viaChatgpt = context?.via === "chatgpt";
  if (!viaChatgpt && action !== CHATGPT_POLICY_ACTION) return null;
  if (!viaChatgpt) return { allow: false, reason: "a ChatGPT tool is decided only for the ChatGPT client" };
  if (action === CHATGPT_POLICY_ACTION && isChatgptTool(resource)) return { allow: true, reason: `the ChatGPT client may use ${resource}` };
  return { allow: false, reason: `the ChatGPT client may not ${action === CHATGPT_POLICY_ACTION ? `use ${resource}` : action}; owner-reserved actions are the owner's clicks in the Console` };
}
