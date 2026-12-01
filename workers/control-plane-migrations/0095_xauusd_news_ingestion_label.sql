-- 0095 (TV exit, 2026-12-01; the owner: "lanjutkan migrasi semua, lepas dari tradingview", the follow-up relayed by the
-- coordinator): xauusd-fundamental-news-ingestion is no longer a TradingView gateway. xauusd's TV-exit #4 (xauusd#694)
-- moved its news to the publishers' RSS feeds and GDELT, and #7 (xauusd#714, merged 2026-11-30) retired TvGateway,
-- the TradingView OAuth and the call budgets. The Worker keeps its name, so only its label changes here.
--
-- One row, two fields: display_name ('XAUUSD TradingView MCP Gateway', from 0004) and metadata_json.purpose. status,
-- desired_version, observed_version, updated_at (the Drift Detector's last-seen heartbeat, which the owner inbox's
-- observations_stale reads: a fixed time here would make the row look unseen) and every other key stay as they are; the Drift Detector still probes the
-- Worker's /health over EXT_XAUUSD_NEWS, which reads only its version. The registry fingerprint (deploy-units.ts) reads
-- platform services only, so no deploy plan changes. xauusd-tradingview-pull-adapter keeps its name and its label
-- ('XAUUSD Market Data Adapter', MT5 first): nothing to change there.
--
-- Guarded: only the row that still carries the old label changes, so a second run changes nothing.
UPDATE service_registry
SET display_name = 'XAUUSD News Ingestion (RSS/GDELT)',
    metadata_json = json_set(metadata_json, '$.purpose', 'Fundamental news ingestion from the publishers'' RSS feeds and GDELT (the TradingView gateway was retired on 2026-11-30, xauusd TV-exit #7)')
WHERE service_id = 'xauusd-fundamental-news-ingestion'
  AND display_name = 'XAUUSD TradingView MCP Gateway'
  AND json_valid(metadata_json);
