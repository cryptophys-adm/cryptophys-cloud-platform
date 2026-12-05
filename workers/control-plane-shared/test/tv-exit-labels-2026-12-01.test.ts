// TV exit, platform side (2026-12-01; the owner: "lanjutkan migrasi semua, lepas dari tradingview", the follow-up relayed
// by the coordinator). xauusd's TV-exit #7 (xauusd#714, merged 2026-11-30) retired TvGateway, the TradingView OAuth and
// the call budgets; both xauusd Workers keep their names. Here the Observer's owned KV (NEWS_SHADOW added, OAUTH_STORE
// unbound) and the docs change; the registry label stays (a relabel would be a destructive migration). The origins, drift probes and
// trading set read Worker names, so they are pinned unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lastReviewedRecord } from "./harness.ts";
import { EXTERNAL_ORIGINS } from "../src/organism.ts";
import { TRADING_WORKERS } from "../src/observer.ts";
import { ORGAN_RESOURCES } from "../src/observer-inventory.ts";

const read = (rel: string) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const NEWS = "xauusd-fundamental-news-ingestion";

test("TVX-1. the Worker names stay, so the xauusd origin and the trading set are unchanged", () => {
  const xauusd = EXTERNAL_ORIGINS.find((o) => o.origin === "xauusd")!;
  assert.deepEqual([...xauusd.services], ["xauusd-ai-trading-assistant", NEWS, "xauusd-tradingview-pull-adapter", "xauusd-nexus-dashboard", "xauusd-omega"]);
  assert.deepEqual([...TRADING_WORKERS].sort(), ["xauusd-ai-trading-assistant", "xauusd-omega", "xauusd-tradingview-pull-adapter"]);
  const drift = read("workers/drift-detector/src/index.ts");
  assert.match(drift, /"xauusd-fundamental-news-ingestion": env\.EXT_XAUUSD_NEWS/);
  assert.match(drift, /"xauusd-tradingview-pull-adapter": env\.EXT_XAUUSD_PULL_ADAPTER/);
  assert.ok(!/TV_GATEWAY|TvGateway|tv_budget/i.test(drift), "no drift probe reads a gateway field");
});

test("TVX-2. the Observer owns NEWS_SHADOW's namespace and keeps the unbound OAuth namespace as the organ's (nothing deleted)", () => {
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

test("TVX-3. the record: the docs, the ADR-0007 note and the SSOT entry", () => {
  assert.match(read("docs/XAUUSD-INTEGRATION.md"), /`\/webhook` answers 410 since xauusd retired the TradingView alert webhooks/);
  assert.ok(!/TradingView posts to `\/webhook`/.test(read("docs/XAUUSD-INTEGRATION.md")));
  assert.match(read("docs/OPERATIONS.md"), /`xauusd-fundamental-news-ingestion` \(news from the publishers' RSS feeds and GDELT since xauusd's TV exit/);
  assert.match(read("architecture/adr/0007-ai-worker-os.md"), /news_compare records `no_tv_headlines` and makes no model call, so this caller is dormant/);
  assert.match(lastReviewedRecord(), /TV exit labels, 2026-12-01 \(owner: "lanjutkan migrasi semua, lepas dari tradingview"/);
  assert.match(read("docs/ssot-history/2026-12-01-01-external-intents-console.md"), /^# SSOT review entry \(moved out of line 5 on 2026-12-01\)\n\nexternal intents console, 2026-11-28/);
});
