// #339 WP-1 (2026-12-02; the owner ratified the Studio work package, relayed by the coordinator): the Studio, with the
// read-only Ecosystem Explorer. #/studio opens it inside the Console; #/studio/full opens it full-bleed, without the
// Console's shell, with a link back. It reads five existing GET routes (lib/studio.ts) and has no write control, so a
// viewer sees exactly what an owner sees. A source that fails is shown as unread, and the others still draw.
import { useMemo, useState } from "react";
import clsx from "clsx";
import { ArrowLeft, Eye, Maximize2, Network, RefreshCw } from "lucide-react";
import { call } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { ago } from "../lib/format";
import { Badge, Dot, Empty, ErrorBox, Panel, Skeleton } from "../components/ui";
import {
  LAYOUT, STATE_LABEL, STATE_ORDER, buildTopology, fieldText, layout, readSources,
  type Field, type NodeState, type SourceStatus, type StudioNode,
} from "../lib/studio";

type Tone = "cyan" | "amber" | "red" | "purple" | "slate";
const TONE: Record<NodeState, Tone> = { verified: "cyan", drift: "amber", unhealthy: "red", observed: "purple", unverified: "slate" };
/** The SVG node classes per state (Tailwind fill and stroke utilities; no style attribute anywhere). */
const SHAPE: Record<NodeState, string> = {
  verified: "fill-cyan-400/10 stroke-cyan-400/70",
  drift: "fill-amber-400/10 stroke-amber-400/80",
  unhealthy: "fill-rose-500/15 stroke-rose-400/80",
  observed: "fill-violet-400/10 stroke-violet-400/70",
  unverified: "fill-slate-500/10 stroke-slate-500/70",
};
const INK: Record<NodeState, string> = {
  verified: "fill-cyan-100", drift: "fill-amber-100", unhealthy: "fill-rose-100", observed: "fill-violet-100", unverified: "fill-slate-300",
};

function SourceRow({ s }: { s: SourceStatus }) {
  return (
    <li className="glass-inner flex min-w-0 items-start gap-2.5 px-3 py-2 text-[12px]" data-source={s.id} data-state={s.state}>
      <span className="mt-1"><Dot tone={s.state === "read" ? "cyan" : "red"} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="font-semibold text-slate-200">{s.label}</span>
          <span className="text-slate-500">{s.gives}</span>
        </div>
        {s.state === "read" ? (
          <div className="mono text-[11px] text-slate-400">
            read {ago(s.fetched_at)} · data as of {s.as_of ? ago(s.as_of) : "—"}{s.count !== null ? ` · ${s.count} row${s.count === 1 ? "" : "s"}` : ""}
          </div>
        ) : (
          <div className="mono break-all text-[11px] text-rose-300">unread{s.error ? `: ${s.error}` : ""}</div>
        )}
      </div>
    </li>
  );
}

function FieldLine({ label, f }: { label: string; f: Field }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-white/5 py-1.5 text-[12px] last:border-0">
      <span className="text-slate-500">{label}</span>
      <span className={clsx("mono break-all", f.status === "unread" ? "text-rose-300" : f.status === "stale" ? "text-amber-200" : "text-slate-200")}>
        {fieldText(f)}
        <span className="ml-2 text-[10.5px] text-slate-500">{f.source}{f.at ? ` · ${ago(f.at)}` : ""}</span>
      </span>
    </div>
  );
}

function NodeDetail({ n }: { n: StudioNode }) {
  return (
    <div className="flex flex-col gap-2" data-node-detail={n.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mono break-all text-[13px] font-semibold text-white">{n.id}</span>
        <Badge tone={TONE[n.state]}>{n.state}</Badge>
      </div>
      <p className="text-[12px] text-slate-400">{n.why}</p>
      <div>
        <FieldLine label="desired" f={n.desired} />
        <FieldLine label={n.kind === "host" ? "liveness" : "observed"} f={n.observed} />
        {n.kind === "service" && <FieldLine label="DNA deploy_commit" f={n.dna} />}
        {n.kind === "service" && (
          <div className="flex justify-between py-1.5 text-[12px]">
            <span className="text-slate-500">agents hosted</span>
            <span className="mono text-slate-200">{n.agents ? `${n.agents.count} (${n.agents.active} active)` : "unread"}</span>
          </div>
        )}
      </div>
      {n.facts.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {n.facts.map((f, i) => <li key={i}><Badge tone={f.value === "unread" ? "red" : "slate"}>{f.label}: {f.value}</Badge></li>)}
        </ul>
      )}
    </div>
  );
}

function TopologyMap({ nodes, selected, onSelect }: { nodes: StudioNode[]; selected: string | null; onSelect: (id: string) => void }) {
  const l = layout(nodes);
  const hubX = l.width / 2;
  return (
    <svg viewBox={`0 0 ${l.width} ${l.height}`} className="h-auto w-full" role="img" aria-label="Ecosystem topology">
      <rect x={hubX - 90} y={LAYOUT.pad} width={180} height={40} rx={10} className="fill-cyan-400/10 stroke-cyan-400/50" />
      <text x={hubX} y={LAYOUT.pad + 25} textAnchor="middle" className="fill-cyan-100 text-[13px] font-semibold">Cerebrum kernel</text>
      {l.columns.map((c) => (
        <g key={c.group}>
          <path d={`M ${hubX} ${LAYOUT.pad + 40} C ${hubX} ${LAYOUT.top - 20}, ${c.x + c.w / 2} ${LAYOUT.top - 40}, ${c.x + c.w / 2} ${LAYOUT.top}`} className="fill-none stroke-white/15" strokeWidth={1.2} />
          <text x={c.x + c.w / 2} y={LAYOUT.top + 14} textAnchor="middle" className="fill-slate-400 text-[11px] font-semibold uppercase tracking-wider">{c.label}</text>
          {c.nodes.map(({ node, y }) => (
            <g key={node.id} role="button" tabIndex={0} aria-label={`${node.id}: ${node.state}`} className="cursor-pointer outline-none"
              onClick={() => onSelect(node.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(node.id); } }}>
              <rect x={c.x} y={y} width={c.w} height={LAYOUT.node_h} rx={8} strokeWidth={selected === node.id ? 2.4 : 1.2} className={SHAPE[node.state]} />
              <title>{`${node.id} · ${STATE_LABEL[node.state]}`}</title>
              <text x={c.x + 10} y={y + 21} className={clsx(INK[node.state], "text-[11.5px]")}>
                {node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}
              </text>
            </g>
          ))}
        </g>
      ))}
    </svg>
  );
}

export default function Studio({ full = false }: { full?: boolean }) {
  const { data, error, loading, refresh } = usePoll(() => readSources((id) => call(id)), 60_000);
  const [selected, setSelected] = useState<string | null>(null);
  const topo = useMemo(() => (data ? buildTopology(data, Date.now()) : null), [data]);
  const node = topo?.nodes.find((n) => n.id === selected) ?? null;

  const body = (
    <div className="flex flex-col gap-3">
      <div className="glass flex flex-wrap items-center gap-3 px-4 py-3">
        <Network className="h-5 w-5 text-cyan-300" />
        <div className="min-w-[14rem] flex-1">
          <h1 className="text-[15px] font-semibold text-white">Studio · Ecosystem Explorer</h1>
          <p className="text-[12px] text-slate-400">Desired versions against fresh observations, from the platform's own read-only sources. Nothing here changes anything.</p>
        </div>
        <Badge tone="slate"><Eye className="mr-1 inline h-3 w-3" />read-only</Badge>
        <button type="button" className="btn inline-flex items-center gap-1.5" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw className={clsx("h-3.5 w-3.5", loading && "animate-spin")} />Reread
        </button>
        {full
          ? <a href="#/studio" className="btn inline-flex items-center gap-1.5"><ArrowLeft className="h-3.5 w-3.5" />Back to the Console</a>
          : <a href="#/studio/full" className="btn inline-flex items-center gap-1.5"><Maximize2 className="h-3.5 w-3.5" />Full screen</a>}
      </div>

      <ErrorBox error={error} onRetry={() => void refresh()} stale={Boolean(data)} />

      <Panel title="Sources" right={topo ? <Badge tone={topo.unread ? "red" : "cyan"}>{topo.unread ? `${topo.unread} unread` : "all read"}</Badge> : null}>
        {!topo ? <Skeleton rows={3} /> : (
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{topo.sources.map((s) => <SourceRow key={s.id} s={s} />)}</ul>
        )}
      </Panel>

      {topo && topo.nodes.length > 0 && (
        <Panel title="Legend">
          <ul className="flex flex-wrap gap-2">
            {STATE_ORDER.map((s) => <li key={s}><Badge tone={TONE[s]}>{STATE_LABEL[s]} · {topo.counts[s]}</Badge></li>)}
          </ul>
        </Panel>
      )}

      <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel title="Topology">
          {!topo ? <Skeleton rows={6} /> : topo.nodes.length === 0 ? (
            <Empty>{topo.unread === topo.sources.length ? "Every source is unread, so there is nothing to draw. Reread, or check the sources above." : "The sources list no organs."}</Empty>
          ) : (
            <>
              <div className="hidden md:block"><TopologyMap nodes={topo.nodes} selected={selected} onSelect={setSelected} /></div>
              <ul className="mt-2 flex flex-col gap-1.5 md:hidden">
                {topo.nodes.map((n) => (
                  <li key={n.id}>
                    <button type="button" onClick={() => setSelected(n.id)} aria-pressed={selected === n.id}
                      className={clsx("glass-inner flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-[12px]", selected === n.id && "border-cyan-400/40")}>
                      <Dot tone={TONE[n.state]} />
                      <span className="mono min-w-0 flex-1 truncate text-slate-200">{n.id}</span>
                      <span className="text-slate-500">{n.state}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
        <Panel title="Node">
          {node ? <NodeDetail n={node} /> : <Empty>Select a node to see where each value comes from and how fresh it is.</Empty>}
        </Panel>
      </div>
    </div>
  );

  if (!full) return body;
  return <div className="min-h-screen px-3 py-3 text-slate-100 sm:px-6 sm:py-5"><div className="mx-auto max-w-[1680px]">{body}</div></div>;
}
