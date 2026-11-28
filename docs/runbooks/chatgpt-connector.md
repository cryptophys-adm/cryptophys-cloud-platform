# The ChatGPT connector: the owner's checklist (CG1)

ADR-0017, amendment 2026-11-28. The kernel side is code (`ai-kernel/src/chatgpt-mcp.ts`); everything here is a step only the owner takes. Until step 7, the kernel answers 404 on `/mcp/chatgpt`.

Verified on 2026-11-28 with the owner (option A, a dedicated hostname; the kernel had no hostname before):

1. **DNS.** In the zone `cryptophys.work`, add a **proxied** record `mcp` (for example `AAAA` `100::`).
2. **Workers Route.** On the Worker `cryptophys-ai-kernel`: Settings, Domains & Routes, add a **Route** (not a Custom Domain) `mcp.cryptophys.work/mcp/chatgpt*`. Only this path reaches the kernel on that host. The deploy token cannot edit routes, so this stays a dashboard step.
3. **Create the Access application.** Zero Trust, Access controls, Applications, Add an application, Self-hosted and private, **Public DNS**. Name it `ChatGPT connector (kernel)`. Hostname: subdomain `mcp`, domain `cryptophys.work`, **path empty**. Cover the whole host, because OAuth discovery lives at the host root (`/.well-known/...`). One policy: **Allow**, Include, **Emails**, the owner's email only. Turn off "Show application in App Launcher".
4. **Enable Managed OAuth.** On that application: Additional settings, **OAuth**.
   - Managed OAuth on.
   - Allow localhost clients off; allow loopback clients off.
   - Allowed redirect URIs: ChatGPT's connector callback only. Add it once ChatGPT shows it (step 8).
   - Access token lifetime **15m** (15 minutes); grant session duration **7d** (7 days).
5. **Check discovery.** Open `https://mcp.cryptophys.work/.well-known/oauth-authorization-server`. Access answers at the edge with JSON naming its `authorization`, `token`, `registration` and `revoke` endpoints on the team domain, with `S256`. An unauthenticated `POST /mcp/chatgpt` answers `401` with `WWW-Authenticate: Bearer ... resource_metadata=...`.
6. **Copy the application's AUD tag** (Additional settings, AUD tag). Never paste it in a chat.
7. **Set `CHATGPT_ACCESS_AUD` on the kernel as a Worker secret.** Workers & Pages, `cryptophys-ai-kernel`, Settings, Variables and Secrets, type **Secret**. Use a secret, not a plain variable: the native deploy keeps secrets (`keep_bindings`) but rebuilds plain variables from its own sources. The AUD must differ from the kernel's own `ACCESS_AUD`, or the connector stays off. Until the next platform deploy, drift reads the kernel as `observed_version_unavailable`; that is expected.
8. **Add the connector in ChatGPT web** (not the iOS app). Settings, Connectors, a custom MCP connector with URL `https://mcp.cryptophys.work/mcp/chatgpt`. Put the callback URI ChatGPT uses into step 4's allowed redirect URIs, then sign in with the owner's account when Access asks.
9. **The orchestrator's read token** (any time later). Issue an Access service token for the orchestrator session. Add its Client ID to the kernel secret **`ORCHESTRATOR_READ_IDENTITIES`**. It may only `GET /v1/proposals` (for example `?via=chatgpt&state=draft`). The orchestrator stores the token through its environment's credential form, never in chat.
10. **Check.** In ChatGPT, list the tools: exactly the eight, `task_create`, `task_list`, `task_get`, `task_status`, `reports_read`, `approval_request`, `task_cancel`, `report_detail`. Create one test task and request approval: a Telegram notice arrives, and the draft waits on the Console's Proposals page for your click.

Turning it off: delete the kernel secret `CHATGPT_ACCESS_AUD` (the path answers 404), or the Access application, or the Workers Route.

## What ChatGPT can see

- Through `task_get` and `task_list`, ChatGPT sees typed proposals as Cerebrum stores them, including their titles, rationales and specs, plus councils and evolution intents with their next actor and last update. The owner accepted this on 2026-11-28 (the coordinator's review).
- Through `reports_read`, it sees summary fields only: id, agent, kind, severity, subject and acknowledgement. Only the platform's `platform_digest`, `audit_digest` and `knowledge_audit` reports are included; signal, HUD and xauusd digests are excluded. A subject that is not words only is withheld.
- Through `report_detail` (CG1b, the owner's "ya versi penuh" on 2026-11-28), it sees one of those allowed reports in full: subject, severity, agent, kind, time, acknowledgement and the whole body (findings, evidence, diagnostics, refs, recommendations). Credentials are always redacted, never refused: token and API key shapes, JWTs, PEM private keys, `Authorization`, `Cookie` and `Set-Cookie` values, fields or assignments named password, secret, token, api_key or private_key, OAUTH_STORE and Secrets Store values, and the credentials of signed URLs (`X-Amz-Signature`, `sig=`, `token=`). Identities, hostnames and account IDs pass unless they are part of a credential, so an `audit_digest` can name who was denied. Any other kind, and an unknown id, answer the same `not_found`. An answer is at most 32 KB; a larger report comes in pages (`truncated`, `next_offset`). Each call's audit row carries the report id, kind, bytes and whether it was truncated, never the body.
