-- 0094 (CG1, 2026-11-28; owner "Terbatas", the coordinator: "the additive via column on typed_proposals: yes. Not hidden
-- in origin_json, so it's queryable and indexable"): which client made a typed proposal draft. ADR-0017 amendment.
--
-- Additive only: one nullable column and a partial index. NULL: the Console or a council (as before); 'chatgpt': the
-- ChatGPT connector (POST /mcp/chatgpt, task_create), so its drafts can be listed for the orchestrator and cancelled
-- only by the ChatGPT client that made them.
ALTER TABLE typed_proposals ADD COLUMN via TEXT CHECK (via IS NULL OR via IN ('chatgpt'));
CREATE INDEX IF NOT EXISTS idx_typed_proposals_via ON typed_proposals(via, state, created_at) WHERE via IS NOT NULL;
