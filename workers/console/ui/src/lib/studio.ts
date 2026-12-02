// #339 WP-1 (2026-12-02; the owner ratified the Studio work package, relayed by the coordinator): the Ecosystem
// Explorer's model, pure so the tests can run it. It composes five existing read-only GET routes and writes nothing:
//   registry.services  the desired version of each organ (what the platform asked for),
//   drift.list         the Drift Detector's latest probe of each organ (the version /health served, every 15 minutes),
//   forge.census       the Forge's latest census (each organ's DNA deploy_commit),
//   kernel.mesh        the agents per host Worker and the execution hosts (Omega, outside Cloudflare),
//   aether.overview    Aether's own overview (its phase and canon).
// Each node says where each value came from and how fresh it is. A source that failed is "unread", never empty: no
// value is guessed or defaulted, and a node that has no fresh observation is "unverified", not "verified".

export const STUDIO_SOURCES = [
  { id: "registry.services", label: "Service registry", gives: "desired versions" },
  { id: "drift.list", label: "Drift probes", gives: "observed versions" },
  { id: "forge.census", label: "Forge census", gives: "DNA deploy commits" },
  { id: "kernel.mesh", label: "Kernel mesh", gives: "agents and execution hosts" },
  { id: "aether.overview", label: "Aether overview", gives: "Aether's phase and canon" },
] as const;
export type SourceId = (typeof STUDIO_SOURCES)[number]["id"];

/** One source's answer as the page received it: the body, or the error. fetched_at is when the answer arrived. */
export interface SourceRead { id: SourceId; ok: boolean; data: unknown; error: string | null; fetched_at: string }

/** The Drift Detector probes every 15 minutes: an observation last seen more than three runs ago is not fresh. */
export const FRESH_MS = 45 * 60_000;
/** A version tag as /health serves it and the Drift Detector records it (7 to 40 lowercase hex). */
const TAG = /^[0-9a-f]{7,40}$/;

export type NodeState = "verified" | "drift" | "unhealthy" | "observed" | "unverified";
export const STATE_LABEL: Record<NodeState, string> = {
  verified: "verified: observed = desired",
  drift: "drift: observed ≠ desired",
  unhealthy: "unhealthy: probe failed",
  observed: "observed: nothing to compare",
  unverified: "unverified: no fresh observation",
};
export const STATE_ORDER: NodeState[] = ["unhealthy", "drift", "unverified", "observed", "verified"];

/** A value with its provenance: read (with the time it is from), absent (the source answered without it), unread (the source failed), stale. */
export interface Field { value: string | null; status: "read" | "absent" | "unread" | "stale"; at: string | null; source: SourceId }

export type GroupId = "platform" | "xauusd" | "aether" | "cta" | "other" | "hosts";
export const GROUPS: { id: GroupId; label: string }[] = [
  { id: "platform", label: "Control plane" },
  { id: "xauusd", label: "XAUUSD" },
  { id: "aether", label: "Aether" },
  { id: "cta", label: "CTA" },
  { id: "other", label: "Other organs" },
  { id: "hosts", label: "Execution hosts" },
];

export interface StudioNode {
  id: string;
  label: string;
  group: GroupId;
  kind: "service" | "host";
  state: NodeState;
  why: string;
  desired: Field;
  observed: Field;
  dna: Field;
  agents: { count: number; active: number } | null;
  facts: { label: string; value: string }[];
}

export interface SourceStatus { id: SourceId; label: string; gives: string; state: "read" | "unread"; fetched_at: string | null; as_of: string | null; error: string | null; count: number | null }

export interface Topology { sources: SourceStatus[]; nodes: StudioNode[]; counts: Record<NodeState, number>; unread: number }

const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const time = (v: unknown): number | null => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isNaN(t) ? null : t; };
/** The newest ISO time among the values, as given (null when none parses). */
export function newest(values: unknown[]): string | null {
  let best: string | null = null, bt = -Infinity;
  for (const v of values) { const t = time(v); if (t !== null && t > bt) { bt = t; best = v as string; } }
  return best;
}

/** Two version tags agree when the shorter (at least 7 hex) starts the longer: a 12-hex tag against a full commit. */
export function sameVersion(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const x = a.toLowerCase(), y = b.toLowerCase();
  if (!TAG.test(x) || !TAG.test(y)) return x === y;
  return x.length <= y.length ? y.startsWith(x) : x.startsWith(y);
}

export function groupOf(service: string): GroupId {
  if (service.startsWith("xauusd-")) return "xauusd";
  if (service === "cryptophys-aether" || service.startsWith("aether-")) return "aether";
  if (service.startsWith("cryptophys-cta") || service.startsWith("cta-")) return "cta";
  if (service.startsWith("cryptophys-")) return "platform";
  return "other";
}

const short = (v: string | null): string | null => (v && TAG.test(v) ? v.slice(0, 12) : v);

/** What each source answered, keyed by id; a source missing from the list counts as unread. */
function byId(reads: SourceRead[]): Map<SourceId, SourceRead> { return new Map(reads.map((r) => [r.id, r])); }

/** The rows of each source, empty only when the source answered with none (an unread source is handled by its caller). */
export const registryRows = (d: unknown) => arr(obj(d).services);
export const driftRows = (d: unknown) => arr(obj(d).services);
/** The newest census (the route lists them newest first; the newest taken_at wins either way). */
export function latestCensus(d: unknown): Record<string, any> | null {
  const list = arr(obj(d).census).filter((c) => c && typeof c === "object");
  const at = newest(list.map((c) => c.taken_at));
  return list.find((c) => c.taken_at === at) ?? list[0] ?? null;
}

function sourceStatus(meta: (typeof STUDIO_SOURCES)[number], r: SourceRead | undefined): SourceStatus {
  const base = { id: meta.id, label: meta.label, gives: meta.gives } as const;
  if (!r || !r.ok) return { ...base, state: "unread", fetched_at: r?.fetched_at ?? null, as_of: null, error: r?.error ?? "not read", count: null };
  const d = obj(r.data);
  let as_of: string | null = null, count: number | null = null;
  switch (meta.id) {
    case "registry.services": { const rows = registryRows(d); count = rows.length; as_of = newest(rows.map((x) => x?.updated_at)); break; }
    case "drift.list": { const rows = driftRows(d); count = rows.length; as_of = newest(rows.map((x) => x?.last_seen_at ?? x?.observed_at)); break; }
    case "forge.census": { const c = latestCensus(d); count = c ? arr(c.genome).length : 0; as_of = str(c?.taken_at); break; }
    case "kernel.mesh": { count = arr(d.agents).length; as_of = str(d.observed_at); break; }
    case "aether.overview": { count = null; as_of = str(d.generated_at); break; }
  }
  return { ...base, state: "read", fetched_at: r.fetched_at, as_of, error: null, count };
}

/**
 * The explorer's topology: one node per organ the registry or the Drift Detector knows (and per DNA organ), plus the
 * execution hosts, each classified from desired (registry) against observed (a fresh drift probe):
 *   verified   the fresh probe's tag agrees with the desired version;
 *   drift      both are known and they differ;
 *   unhealthy  the fresh probe could not reach the organ, or its /health was not ok;
 *   observed   a fresh tag, but no desired version to compare it with (none set, or the registry unread);
 *   unverified no fresh observation: the drift source unread, no probe of the organ, a stale probe, or no tag.
 */
export function buildTopology(reads: SourceRead[], now: number): Topology {
  const got = byId(reads);
  const sources = STUDIO_SOURCES.map((m) => sourceStatus(m, got.get(m.id)));
  const ok = (id: SourceId) => sources.find((s) => s.id === id)!.state === "read";
  const reg = ok("registry.services") ? registryRows(got.get("registry.services")!.data) : null;
  const drift = ok("drift.list") ? driftRows(got.get("drift.list")!.data) : null;
  const census = ok("forge.census") ? latestCensus(got.get("forge.census")!.data) : null;
  const mesh = ok("kernel.mesh") ? obj(got.get("kernel.mesh")!.data) : null;
  const aether = ok("aether.overview") ? obj(got.get("aether.overview")!.data) : null;
  const genome = census ? arr(census.genome).filter((g) => str(g?.service)) : [];

  const ids = new Set<string>();
  for (const r of reg ?? []) if (str(r?.service_id)) ids.add(r.service_id);
  for (const r of drift ?? []) if (str(r?.service_id)) ids.add(r.service_id);
  for (const g of genome) ids.add(g.service);

  const agentsBy = new Map<string, { count: number; active: number }>();
  for (const a of arr(mesh?.agents)) {
    const host = str(a?.host_worker); if (!host) continue;
    const e = agentsBy.get(host) ?? { count: 0, active: 0 };
    e.count++; if (a.liveness === "active") e.active++;
    agentsBy.set(host, e);
  }

  const nodes: StudioNode[] = [...ids].sort().map((id) => {
    const r = reg?.find((x) => x?.service_id === id);
    const o = drift?.find((x) => x?.service_id === id);
    const g = genome.find((x) => x.service === id);
    const desired: Field = reg === null ? { value: null, status: "unread", at: null, source: "registry.services" }
      : { value: short(str(r?.desired_version)), status: str(r?.desired_version) ? "read" : "absent", at: str(r?.updated_at), source: "registry.services" };
    const seenAt = str(o?.last_seen_at) ?? str(o?.observed_at);
    const seen = time(seenAt);
    const fresh = seen !== null && now - seen <= FRESH_MS;
    const probe = obj(obj(o?.evidence).probe);
    const tag = str(probe.version_tag);
    const observed: Field = drift === null ? { value: null, status: "unread", at: null, source: "drift.list" }
      : !o ? { value: null, status: "absent", at: null, source: "drift.list" }
      : { value: short(tag), status: !fresh ? "stale" : tag ? "read" : "absent", at: seenAt, source: "drift.list" };
    const dna: Field = census === null ? { value: null, status: "unread", at: null, source: "forge.census" }
      : { value: short(str(g?.deploy_commit)), status: str(g?.deploy_commit) ? "read" : "absent", at: str(census.taken_at), source: "forge.census" };

    let state: NodeState, why: string;
    if (drift === null) { state = "unverified"; why = "The drift probes are unread, so nothing observed can be shown."; }
    else if (!o) { state = "unverified"; why = "The Drift Detector has no probe of this organ."; }
    else if (!fresh) { state = "unverified"; why = `The last probe is older than ${FRESH_MS / 60_000} minutes.`; }
    else if (probe.reachable === false || probe.healthy === false) { state = "unhealthy"; why = `The last probe failed${str(probe.error) ? ` (${probe.error})` : ""}.`; }
    else if (!tag) { state = "unverified"; why = "The last probe saw no version tag."; }
    else if (desired.status === "unread") { state = "observed"; why = "The registry is unread, so the observed tag has nothing to compare with."; }
    else if (!desired.value) { state = "observed"; why = "The registry sets no desired version for this organ."; }
    else if (sameVersion(str(r?.desired_version), tag)) { state = "verified"; why = "The fresh probe serves the desired version."; }
    else { state = "drift"; why = "The fresh probe serves another version than the desired one."; }

    const facts: { label: string; value: string }[] = [];
    if (str(r?.status)) facts.push({ label: "registry status", value: r.status });
    for (const reason of arr(obj(o?.evidence).reasons)) if (typeof reason === "string") facts.push({ label: "drift reason", value: reason });
    if (id === "cryptophys-aether") {
      if (aether) {
        if (str(aether.phase)) facts.push({ label: "aether phase", value: aether.phase });
        if (str(obj(aether.canon).version)) facts.push({ label: "canon", value: aether.canon.version });
        if (str(aether.generated_at)) facts.push({ label: "aether overview at", value: aether.generated_at });
      } else facts.push({ label: "aether overview", value: "unread" });
    }
    return {
      id, label: str(r?.display_name) ?? id, group: groupOf(id), kind: "service", state, why, desired, observed, dna,
      agents: mesh ? agentsBy.get(id) ?? { count: 0, active: 0 } : null, facts,
    };
  });

  // The execution hosts (Omega): no desired version; read through the kernel's mesh at request time.
  if (mesh) {
    for (const h of arr(mesh.execution_hosts)) {
      const id = str(h?.host_id); if (!id) continue;
      const status = str(h.status);
      const state: NodeState = status === "observed" ? (h.liveness === "online" ? "observed" : "unhealthy") : status === "unreachable" ? "unhealthy" : "unverified";
      const why = status === "observed" ? `Observed ${h.liveness ?? "with no liveness"} through the kernel.`
        : status === "unreachable" ? `The kernel could not read it${str(h.error) ? ` (${h.error})` : ""}.` : "The kernel has no binding to read it.";
      const none = (source: SourceId): Field => ({ value: null, status: "absent", at: null, source });
      nodes.push({
        id: `host:${id}`, label: str(h.name) ?? id, group: "hosts", kind: "host", state, why,
        desired: none("registry.services"), observed: { value: str(h.liveness), status: status === "observed" ? "read" : "absent", at: str(h.observed_at), source: "kernel.mesh" },
        dna: none("forge.census"), agents: null, facts: [{ label: "status", value: status ?? "—" }, ...(str(h.reported_by) ? [{ label: "reported by", value: h.reported_by }] : [])],
      });
    }
  }

  const counts = Object.fromEntries(STATE_ORDER.map((s) => [s, 0])) as Record<NodeState, number>;
  for (const n of nodes) counts[n.state]++;
  return { sources, nodes, counts, unread: sources.filter((s) => s.state === "unread").length };
}

/** Each source read on its own: one that fails is recorded as unread and never stops the others. */
export async function readSources(load: (id: SourceId) => Promise<unknown>, clock: () => number = Date.now): Promise<SourceRead[]> {
  const settled = await Promise.allSettled(STUDIO_SOURCES.map((s) => load(s.id)));
  const at = new Date(clock()).toISOString();
  return settled.map((r, i) => ({
    id: STUDIO_SOURCES[i].id, ok: r.status === "fulfilled", data: r.status === "fulfilled" ? r.value : null,
    error: r.status === "rejected" ? (r.reason instanceof Error ? r.reason.message : String(r.reason)) : null, fetched_at: at,
  }));
}

/** The text a field shows: its value, or what is missing and why. */
export function fieldText(f: Field): string {
  if (f.status === "unread") return "unread";
  if (f.status === "absent") return f.value ?? "—";
  if (f.status === "stale") return f.value ? `${f.value} (stale)` : "stale";
  return f.value ?? "—";
}

/** The SVG layout: one column per group that has nodes, nodes stacked in each; the kernel hub above. Pure numbers. */
export const LAYOUT = { width: 1000, top: 96, col_gap: 16, node_h: 34, node_gap: 10, pad: 16 };
export function layout(nodes: StudioNode[]): { width: number; height: number; columns: { group: GroupId; label: string; x: number; w: number; nodes: { node: StudioNode; y: number }[] }[] } {
  const groups = GROUPS.filter((g) => nodes.some((n) => n.group === g.id));
  const cols = Math.max(1, groups.length);
  const w = (LAYOUT.width - LAYOUT.pad * 2 - LAYOUT.col_gap * (cols - 1)) / cols;
  const columns = groups.map((g, i) => ({
    group: g.id, label: g.label, x: LAYOUT.pad + i * (w + LAYOUT.col_gap), w,
    nodes: nodes.filter((n) => n.group === g.id).map((node, j) => ({ node, y: LAYOUT.top + 28 + j * (LAYOUT.node_h + LAYOUT.node_gap) })),
  }));
  const rows = Math.max(1, ...columns.map((c) => c.nodes.length));
  return { width: LAYOUT.width, height: LAYOUT.top + 28 + rows * (LAYOUT.node_h + LAYOUT.node_gap) + LAYOUT.pad, columns };
}
