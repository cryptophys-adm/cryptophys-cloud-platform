// TV exit, platform side (2026-12-01; the owner: "lanjutkan migrasi semua, lepas dari tradingview", the follow-up relayed
// by the coordinator). xauusd's TV-exit #7 (xauusd#714, merged 2026-11-30) retired TvGateway, the TradingView OAuth and
// the call budgets; both xauusd Workers keep their names. Here only labels change: the registry's display name (0095),
// the Observer's owned KV (NEWS_SHADOW added, OAUTH_STORE unbound) and the docs. The origins, drift probes and
// trading set read Worker names, so they are pinned unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { lastReviewedRecord, migratedDb } from "./harness.ts";
import { EXTERNAL_ORIGINS } from "../src/organism.ts";
import { TRADING_WORKERS } from "../src/observer.ts";
import { ORGAN_RESOURCES } from "../src/observer-inventory.ts";
import { destructiveMigration } from "../src/migration-rules.ts";

const read = (rel: string) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const NEWS = "xauusd-fundamental-news-ingestion";

test("TVX-1. migration 0095 follows 0094 and relabels the news Worker only; an UPDATE, so its deploy is the owner's destructive-migration click", () => {
  const files = readdirSync(new URL("../../control-plane-migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
  assert.equal(files[files.indexOf("0094_typed_proposals_via.sql") + 1], "0095_xauusd_news_ingestion_label.sql");
  // Every UPDATE ... SET reads as destructive (DESTRUCTIVE_SQL), as 0064's relabel did: the Control Plane deploy that
  // applies it goes through deploy_destructive_migration (backup first, the owner's click), never a routine deploy.
  assert.equal(destructiveMigration(read("workers/control-plane-migrations/0095_xauusd_news_ingestion_label.sql")), true);
  const db = migratedDb();
  const rows = db.raw.prepare("SELECT service_id, display_name, status, json_extract(metadata_json, '$.purpose') AS purpose FROM service_registry WHERE service_id LIKE 'xauusd-%' ORDER BY service_id").all() as Array<Record<string, string>>;
  const news = rows.find((r) => r.service_id === NEWS)!;
  assert.equal(news.display_name, "XAUUSD News Ingestion (RSS/GDELT)");
  assert.match(news.purpose, /RSS feeds and GDELT/);
  assert.equal(news.status, "registered");
  assert.equal(rows.find((r) => r.service_id === "xauusd-tradingview-pull-adapter")!.display_name, "XAUUSD Market Data Adapter", "the pull adapter's label was already right");
  assert.ok(!rows.some((r) => /TradingView/.test(r.display_name)), "no xauusd registry label names TradingView");
});

test("TVX-2. the Worker names stay, so the xauusd origin and the trading set are unchanged", () => {
  const xauusd = EXTERNAL_ORIGINS.find((o) => o.origin === "xauusd")!;
  assert.deepEqual([...xauusd.services], ["xauusd-ai-trading-assistant", NEWS, "xauusd-tradingview-pull-adapter", "xauusd-nexus-dashboard", "xauusd-omega"]);
  assert.deepEqual([...TRADING_WORKERS].sort(), ["xauusd-ai-trading-assistant", "xauusd-omega", "xauusd-tradingview-pull-adapter"]);
  const drift = read("workers/drift-detector/src/index.ts");
  assert.match(drift, /"xauusd-fundamental-news-ingestion": env\.EXT_XAUUSD_NEWS/);
  assert.match(drift, /"xauusd-tradingview-pull-adapter": env\.EXT_XAUUSD_PULL_ADAPTER/);
  assert.ok(!/TV_GATEWAY|TvGateway|tv_budget/i.test(drift), "no drift probe reads a gateway field");
});

test("TVX-3. the Observer owns NEWS_SHADOW's namespace and keeps the unbound OAuth namespace as the organ's (nothing deleted)", () => {
  const kv = ORGAN_RESOURCES.filter((r) => r.resource === "kv");
  const shadow = kv.find((r) => r.name === "xauusd-news-shadow");
  assert.ok(shadow, "xauusd-news-shadow is listed");
  assert.equal(shadow!.origin, "xauusd");
  assert.equal(shadow!.id, "cd8df396d48f4d3a923b5b68aad0271a");
  assert.match(shadow!.source, /fundamental-news-ingestion\/wrangler\.jsonc \(NEWS_SHADOW/);
  const oauth = kv.find((r) => r.name === "xauusd-fundamental-news-oauth");
  assert.ok(oauth, "the OAuth namespace stays owned until the owner decides");
  assert.match(oauth!.source, /OAUTH_STORE until TV-exit #7, xauusd#714/);
});

test("TVX-4. the record: the docs, the ADR-0007 note and the SSOT entry", () => {
  assert.match(read("docs/XAUUSD-INTEGRATION.md"), /`\/webhook` answers 410 since xauusd retired the TradingView alert webhooks/);
  assert.ok(!/TradingView posts to `\/webhook`/.test(read("docs/XAUUSD-INTEGRATION.md")));
  assert.match(read("docs/OPERATIONS.md"), /`xauusd-fundamental-news-ingestion` \("XAUUSD News Ingestion \(RSS\/GDELT\)" since 0095/);
  assert.match(read("architecture/adr/0007-ai-worker-os.md"), /news_compare records `no_tv_headlines` and makes no model call, so this caller is dormant/);
  assert.match(lastReviewedRecord(), /TV exit labels, 2026-12-01 \(owner: "lanjutkan migrasi semua, lepas dari tradingview"/);
  assert.match(read("docs/ssot-history/2026-12-01-01-external-intents-console.md"), /^# SSOT review entry \(moved out of line 5 on 2026-12-01\)\n\nexternal intents console, 2026-11-28/);
});
