-- 0095 (#328, 2026-12-01; the owner: "jalankan sesuai rekomendasimu"): what an evolution intent asks for. The evolver
-- takes only a code change; a read-only investigation, or an intent whose mode nobody stated, never reaches its
-- code.read / code.propose path (ai-kernel/src/evolver.ts pickIntent).
--
-- Additive only: one nullable column with a CHECK. NULL: the mode was not stated (every intent before this migration,
-- and a ChatGPT repository task without task_mode), so the evolver does not take it. No row is updated: on
-- 2026-12-01 no platform intent was queued (2 inventory and 2 owner intents, all refused), so nothing waits on a mode.
ALTER TABLE evolution_intents_v2 ADD COLUMN task_mode TEXT CHECK (task_mode IS NULL OR task_mode IN ('code_change', 'read_only'));
