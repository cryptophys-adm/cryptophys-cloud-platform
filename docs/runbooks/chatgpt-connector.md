# The ChatGPT connector: the owner's checklist (CG1)

ADR-0017, amendment 2026-11-28. The kernel side is code (`ai-kernel/src/chatgpt-mcp.ts`); everything here is a step only the owner takes. Until step 4, `/mcp/chatgpt` does not exist (404).

1. **Create the Access application** in Cloudflare Zero Trust: a self-hosted application on the kernel's hostname, **path `/mcp/chatgpt` only**. Its policy allows **the owner's email only**.
2. **Enable Managed OAuth** on that application (Access becomes the OAuth authorization server for the MCP endpoint):
   - allowed redirect URI: **ChatGPT's connector callback only**; turn **localhost** and loopback redirects off;
   - access token lifetime: **5 to 15 minutes**;
   - grant (refresh) session: **7 days**.
3. **Copy the application's AUD tag.** Never paste it in a chat.
4. **Set the kernel variable `CHATGPT_ACCESS_AUD`** to that AUD through the deploy's environment (the protected Environment, like the identity lists). It must differ from the kernel's own `ACCESS_AUD`; if it is equal the connector stays off.
5. **Add the connector in ChatGPT web** (not the iOS app): a custom MCP connector with the URL of the kernel's `/mcp/chatgpt`; sign in with the owner's account when Access asks.
6. **The orchestrator's read token.** Issue an Access service token for the orchestrator session, and list its common name in the kernel variable **`ORCHESTRATOR_READ_IDENTITIES`**. It may only `GET /v1/proposals` (for example `?via=chatgpt&state=draft`). The orchestrator stores the token through its environment's credential form, never in chat.
7. **Check.** In ChatGPT, list the tools: exactly `task_create`, `task_list`, `task_get`, `task_status`, `reports_read`, `approval_request`, `task_cancel`. Create one test task and request approval: a Telegram notice arrives, and the draft waits on the Console's Proposals page for your click.

Turning it off: remove `CHATGPT_ACCESS_AUD` (the path disappears) or the Access application.

## What ChatGPT can see

- Through `task_get` and `task_list`, ChatGPT sees typed proposals as Cerebrum stores them, including their titles, rationales and specs, plus councils and evolution intents with their next actor and last update. The owner accepted this on 2026-11-28 (the coordinator's review).
- Through `reports_read`, it sees summary fields only: id, agent, kind, severity, subject and acknowledgement. Only the platform's `platform_digest`, `audit_digest` and `knowledge_audit` reports are included; signal, HUD and xauusd digests are excluded. A subject that is not words only is withheld, and a report's body never reaches ChatGPT.
