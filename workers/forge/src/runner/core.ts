// ADR-0012 phase 3: the Forge test runner core, shared by the Forge (Dynamic Workers on Cloudflare)
// and tools/forge-runner (the same code in local workerd). Nothing here touches Node or the network:
// the repository comes in as a snapshot (repo-relative path -> text) and esbuild comes in as a
// parameter (esbuild-wasm in the isolate, or native esbuild in tools).
//
// A run bundles every control-plane test file against the snapshot, with node:test, node:sqlite,
// node:fs, node:os and node:child_process replaced by the shims in ./shims, and runs the bundles in
// Dynamic Workers, a few files per Worker (one request may make at most 32 Worker invocations). A test
// Worker is addressed by the hash of its code, which holds no commit data (the snapshot comes in the
// request), so an unchanged group reuses the same Worker ID across commits (billing: unique ID and code per day).

export type Snapshot = Record<string, string>;
export type ShimName = "test" | "sqlite" | "fs" | "os" | "child_process";
export type ShimSources = Record<ShimName, string>;

export interface EsbuildOutput { outputFiles?: Array<{ text: string; contents: Uint8Array }>; errors: unknown[]; warnings: unknown[] }
export interface EsbuildLike { build(options: Record<string, unknown>): Promise<EsbuildOutput> }

/** Directories never taken into a snapshot, and files kept out of it (binary or too large). */
export const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".wrangler"]);
export const BINARY_FILE = /\.(png|jpg|gz|wasm|ico|woff2?)$/;
export const MAX_FILE_BYTES = 2_000_000;
export const TEST_DIR = "workers/control-plane-shared/test";
/** Test files per Dynamic Worker. 43 files today, so 11 Workers per run. */
// 2026-11-09: groups of 8 exhausted sql.js memory in one Dynamic Worker (F4/F6).
// Groups of 4 bound per-isolate memory; per-test cleanup also releases test-owned handles.
export const FILES_PER_WORKER = 4;
export const COMPATIBILITY_DATE = "2026-11-01";
const SHIMMED = /^node:(test|sqlite|fs|os|child_process)$/;
const IMPORT_META_URL = ["import", "meta", "url"].join(".");

export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

/** Whether a repository path belongs in a snapshot (size is checked separately, once read). */
export function snapshotPathAllowed(path: string): boolean {
  const parts = path.split("/");
  const name = parts[parts.length - 1] ?? "";
  return name !== "" && !parts.slice(0, -1).some((p) => SKIP_DIRS.has(p)) && !BINARY_FILE.test(name);
}

export function testFiles(snapshot: Snapshot): string[] {
  const prefix = TEST_DIR + "/";
  return Object.keys(snapshot)
    .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/") && p.endsWith(".test.ts"))
    .sort();
}

export function groupFiles(files: string[], size = FILES_PER_WORKER): string[][] {
  const groups: string[][] = [];
  for (let i = 0; i < files.length; i += size) groups.push(files.slice(i, i + size));
  return groups;
}

function resolveIn(snapshot: Snapshot, path: string, trace?: Set<string>): string | null {
  for (const candidate of [path, path + ".ts", path + ".js", path + "/index.ts", path + "/index.js"]) {
    // Every candidate tried is a dependency (2026-11-19): a file added where an earlier candidate was missing changes the bundle.
    trace?.add(candidate);
    if (Object.prototype.hasOwnProperty.call(snapshot, candidate)) return candidate;
  }
  return null;
}

function loaderFor(path: string): string {
  if (path.endsWith(".ts")) return "ts";
  if (path.endsWith(".tsx")) return "tsx";
  if (path.endsWith(".json")) return "json";
  return "js";
}

interface ResolveArgs { path: string; importer: string; kind: string }
interface PluginBuild {
  onResolve(o: { filter: RegExp; namespace?: string }, f: (a: ResolveArgs) => unknown): void;
  onLoad(o: { filter: RegExp; namespace?: string }, f: (a: { path: string; pluginData?: unknown }) => unknown): void;
}

/** A Wrangler module rule ([[rules]] type Text or Data), matched like Wrangler: against the import specifier. */
export interface ModuleRule { type: "Text" | "Data"; re: RegExp }

export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { out += "(?:.*/)?"; i += 2; } else { out += ".*"; i += 1; }
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + out + "$");
}

/** The Text and Data rules of a wrangler.toml. */
export function moduleRules(toml: string): ModuleRule[] {
  const rules: ModuleRule[] = [];
  for (const m of toml.matchAll(/\[\[rules\]\]\s*\ntype\s*=\s*"(Text|Data)"\s*\nglobs\s*=\s*\[([^\]]*)\]/g)) {
    for (const g of m[2].matchAll(/"([^"]+)"/g)) rules.push({ type: m[1] as "Text" | "Data", re: globToRegExp(g[1]) });
  }
  return rules;
}

/**
 * An esbuild plugin that reads only from the snapshot. node:* and cloudflare:* stay external, unless
 * they are shimmed. Bare package imports are refused: the platform's Workers and tests have none,
 * and a snapshot has no node_modules.
 */
/**
 * Worker bundles (`worker`): .wasm modules and imports into node_modules stay external, as Wrangler
 * keeps them as separate modules, and a snapshot has no node_modules. They are recorded in
 * `external`. Imports matching the Worker's Text or Data rules load as text or bytes.
 */
export function snapshotPlugin(snapshot: Snapshot, opts: { shims?: ShimSources; importMetaUrl?: boolean; worker?: { rules: ModuleRule[]; external: Set<string>; specifiers?: Map<string, Set<string>> }; trace?: Set<string> } = {}) {
  return {
    name: "forge-snapshot",
    setup(build: PluginBuild) {
      const shims = opts.shims;
      if (shims) build.onResolve({ filter: SHIMMED }, (a) => ({ path: a.path.slice("node:".length), namespace: "forge-shim" }));
      build.onResolve({ filter: /^(node|cloudflare):/ }, (a) => ({ path: a.path, external: true }));
      build.onResolve({ filter: /.*/ }, (a) => {
        const base = a.importer ? a.importer.split("/").slice(0, -1).join("/") : "";
        const relative = a.path.startsWith("./") || a.path.startsWith("../");
        if (!relative && a.kind !== "entry-point") return { errors: [{ text: `"${a.path}" is not in the snapshot (package imports are not available)` }] };
        const target = normalizePath(relative ? base + "/" + a.path : a.path);
        const worker = opts.worker;
        let loader: string | undefined;
        if (worker) {
          const rule = worker.rules.find((r) => r.re.test(a.path));
          if (rule) loader = rule.type === "Text" ? "text" : "binary";
          if (target.endsWith(".wasm") || target.startsWith("node_modules/") || target.includes("/node_modules/")) {
            worker.external.add(target);
            // G2c-1: the specifier as written, which the bundle keeps; the Forge renames it to the stored module.
            if (worker.specifiers) { if (!worker.specifiers.has(target)) worker.specifiers.set(target, new Set()); worker.specifiers.get(target)!.add(a.path); }
            return { path: a.path, external: true };
          }
        }
        const found = resolveIn(snapshot, target, opts.trace);
        return found ? { path: found, namespace: "forge-snapshot", pluginData: loader } : { errors: [{ text: `cannot resolve ${a.path} from ${a.importer || "the entry point"}` }] };
      });
      if (shims) build.onLoad({ filter: /.*/, namespace: "forge-shim" }, (a) => ({ contents: shims[a.path as ShimName], loader: "js" }));
      build.onLoad({ filter: /.*/, namespace: "forge-snapshot" }, (a) => {
        let contents = snapshot[a.path];
        // Each test reads files relative to its own module, so the module URL becomes its repository
        // path. (The token is assembled so that this file survives its own rewrite when bundled.)
        if (opts.importMetaUrl && a.path.endsWith(".ts")) contents = contents.replaceAll(IMPORT_META_URL, JSON.stringify("file:///repo/" + a.path));
        return { contents, loader: typeof a.pluginData === "string" ? a.pluginData : loaderFor(a.path) };
      });
    },
  };
}

const RUNTIME_IMPORT = /^import .* from "(node|cloudflare):[^"]+";$/;

/**
 * Workers evaluate modules at startup, when the clock reads 0, so a test module's top level (harness
 * keys, signed JWTs) is deferred into `__load()`, which the runner entry calls per file. Runtime
 * imports stay at the top, and the bundle's trailing export block is dropped.
 */
export function deferTopLevel(bundled: string): string {
  const lines = bundled.replace(/^export \{[^}]*\};\s*$/m, "").split("\n");
  const imports = lines.filter((l) => RUNTIME_IMPORT.test(l));
  const body = lines.filter((l) => !RUNTIME_IMPORT.test(l));
  return imports.join("\n") + "\nexport async function __load() {\n" + body.join("\n") + "\n}\n";
}

const COMMON = { bundle: true, format: "esm", platform: "neutral", write: false, logLevel: "silent", target: "es2022" };

export async function bundleTest(esbuild: EsbuildLike, snapshot: Snapshot, shims: ShimSources, file: string, trace?: Set<string>): Promise<string> {
  const r = await esbuild.build({ ...COMMON, entryPoints: [file], plugins: [snapshotPlugin(snapshot, { shims, importMetaUrl: true, trace })] });
  const text = r.outputFiles?.[0]?.text;
  if (text === undefined) throw new Error("esbuild produced no output for " + file);
  return deferTopLevel(text);
}

/** sql.js (SQLite in WebAssembly) as one ES module, with its optional Node paths emptied. */
export async function bundleSqlJs(esbuild: EsbuildLike, sqlWasmJs: string): Promise<string> {
  const empty = { name: "empty-node", setup(b: PluginBuild) {
    b.onResolve({ filter: /^(fs|path|crypto)$/ }, () => ({ path: "empty", namespace: "empty" }));
    b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "module.exports = {};", loader: "js" }));
  } };
  const r = await esbuild.build({ ...COMMON, stdin: { contents: sqlWasmJs, loader: "js", sourcefile: "sql-wasm.js" }, define: { process: "undefined" }, plugins: [empty] });
  const text = r.outputFiles?.[0]?.text;
  if (text === undefined) throw new Error("esbuild produced no output for sql.js");
  return text;
}

export interface WorkerBundle { bytes: number; errors: number; warnings: number; external?: string[] }

/** Bundle a Worker as Wrangler would: the `main` from its wrangler.toml, ESM, runtime imports external. */
export async function bundleWorkerDir(esbuild: EsbuildLike, snapshot: Snapshot, dir: string): Promise<WorkerBundle> {
  const { bundle } = await bundleWorkerModule(esbuild, snapshot, dir);
  return bundle;
}

/** The bundle and its module text (ADR-0012 G2: the Forge keeps the module of a passed main commit for the deploy). */
export async function bundleWorkerModule(esbuild: EsbuildLike, snapshot: Snapshot, dir: string): Promise<{ bundle: WorkerBundle; text: string; toml: string; specifiers: Record<string, string[]> }> {
  const toml = snapshot[normalizePath(dir + "/wrangler.toml")];
  if (toml === undefined) throw new Error("no wrangler.toml in " + dir);
  const main = /^main\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
  if (!main) throw new Error("wrangler.toml in " + dir + " has no main");
  const external = new Set<string>();
  const specifierSets = new Map<string, Set<string>>();
  const r = await esbuild.build({ ...COMMON, entryPoints: [normalizePath(dir + "/" + main)], conditions: ["workerd", "worker", "browser"], plugins: [snapshotPlugin(snapshot, { worker: { rules: moduleRules(toml), external, specifiers: specifierSets } })] });
  const bundle = { bytes: r.outputFiles?.[0]?.contents.length ?? 0, errors: r.errors.length, warnings: r.warnings.length, external: [...external].sort() };
  const specifiers: Record<string, string[]> = {};
  for (const [target, set] of specifierSets) specifiers[target] = [...set].sort();
  return { bundle, text: r.outputFiles?.[0]?.text ?? "", toml, specifiers };
}

/** A bundled Worker module handed to the caller of bundleAllWorkers (never stored in the check's steps). */
export type BundleSink = (dir: string, module: { text: string; toml: string; external: string[]; specifiers?: Record<string, string[]> }) => void;

/** Every Worker in the snapshot: workers/<name>/wrangler.toml. */
export function workerDirs(snapshot: Snapshot): string[] {
  return Object.keys(snapshot).filter((p) => /^workers\/[^/]+\/wrangler\.toml$/.test(p)).map((p) => p.slice(0, -"/wrangler.toml".length)).sort();
}

export interface BundleStep { workers: number; failed: Array<{ dir: string; error: string }>; bundles: Array<{ dir: string; bytes: number; external: string[] }> }

/** The dry-run bundle of every Worker, as CI's "wrangler deploy --dry-run" loop. */
export async function bundleAllWorkers(esbuild: EsbuildLike, snapshot: Snapshot, sink?: BundleSink): Promise<BundleStep> {
  const step: BundleStep = { workers: 0, failed: [], bundles: [] };
  for (const dir of workerDirs(snapshot)) {
    step.workers++;
    try {
      const { bundle: b, text, toml, specifiers } = await bundleWorkerModule(esbuild, snapshot, dir);
      if (b.errors > 0 || b.bytes === 0) step.failed.push({ dir, error: `${b.errors} errors, ${b.bytes} bytes` });
      else {
        step.bundles.push({ dir, bytes: b.bytes, external: b.external ?? [] });
        sink?.(dir, { text, toml, external: b.external ?? [], specifiers });
      }
    } catch (e) {
      step.failed.push({ dir, error: String((e as Error)?.message ?? e).split("\n").slice(0, 3).join(" | ").slice(0, 300) });
    }
  }
  return step;
}

/**
 * Forge guard: credentials that must never be committed. Each rule matches a well-known token or key
 * format. A finding records the rule, the path and the line, never the matched text.
 */
export const SECRET_RULES: ReadonlyArray<[string, RegExp]> = [
  ["private_key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/],
  ["github_token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ["aws_access_key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["slack_token", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ["google_api_key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["openai_key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/],
  ["anthropic_key", /\bsk-ant-[A-Za-z0-9_-]{32,}\b/],
  ["stripe_live_key", /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/],
  ["artifacts_token", /\bart_v1_[A-Za-z0-9]{20,}\b/],
  // ADR-0012 G5: npm access tokens (the registry credential of an npm project), which GitHub secret scanning also knew.
  ["npm_token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}\b/],
];
export const MAX_SECRET_FINDINGS = 50;

export interface SecretFinding { rule: string; path: string; line: number }

export function scanSecrets(snapshot: Snapshot): { files: number; findings: SecretFinding[] } {
  const findings: SecretFinding[] = [];
  let files = 0;
  for (const [path, text] of Object.entries(snapshot)) {
    files++;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length && findings.length < MAX_SECRET_FINDINGS; i++) {
      for (const [rule, re] of SECRET_RULES) if (re.test(lines[i])) findings.push({ rule, path, line: i + 1 });
    }
  }
  return { files, findings: findings.slice(0, MAX_SECRET_FINDINGS) };
}

/**
 * The main module of each test Worker. It runs the files it is given in order. Each file gets a
 * fresh test registry and scratch filesystem; sql.js and the snapshot are shared. Worker bundling
 * (TP-025) goes back to the Forge through env.BUNDLER, because the test Worker has no esbuild.
 *
 * 2026-11-14 (owner: Dynamic Workers are billed per unique Worker ID and code per day): the Worker's code
 * holds nothing of the commit under test. The commit and its snapshot (what the node:fs shim serves) come in
 * the POST body of each request, so the same group bundle keeps the same Worker ID across commits and runs,
 * and a warm Worker may serve several requests. Requests are run one at a time (the runner keeps its state
 * on globalThis), and every request starts from a fresh sql.js and drops the snapshot when it ends.
 */
export const RUNNER_ENTRY = `
import wasm from "./sql-wasm.wasm";
import initSqlJs from "./sql.js";
import files from "./files.json";
const loaders = { /*LOADERS*/ };
let queue = Promise.resolve();
export default { fetch(request, env) {
  const run = queue.then(() => runFiles(request, env));
  queue = run.catch(() => undefined);
  return run;
} };
async function runFiles(request, env) {
  if (request.method !== "POST") return new Response("POST the run as JSON", { status: 405 });
  const payload = await request.json();
  if (!payload || typeof payload.snapshot !== "object" || payload.snapshot === null) return new Response("no snapshot", { status: 400 });
  try { return await runWith(payload, env); }
  finally { globalThis.__VFS = undefined; globalThis.__SQL = undefined; globalThis.__SQL_DATABASES = undefined; globalThis.__FORGE_BUNDLE = undefined; globalThis.__TESTS = undefined; globalThis.__MEMFS = undefined; globalThis.__FS_READS = undefined; }
}
async function runWith(payload, env) {
  globalThis.__VFS = payload.snapshot;
  globalThis.__SQL_DATABASES = undefined;
  if (!globalThis.location) globalThis.location = { href: "http://runner/" };
  if (env && env.BUNDLER) globalThis.__FORGE_BUNDLE = (dir) => { if (globalThis.__FS_READS) globalThis.__FS_READS.add("*"); return env.BUNDLER.bundleWorker(dir, payload.commit); };
  globalThis.__SQL = await initSqlJs({ instantiateWasm(imports, done) { WebAssembly.instantiate(wasm, imports).then((i) => done(i)); return {}; } });
  await new Promise((r) => setTimeout(r, 5)); // advance the clock (it only moves on I/O)
  const cleanupSqlite = (keep = new Set()) => {
    const databases = globalThis.__SQL_DATABASES;
    let closeErrors = 0;
    if (databases && typeof databases[Symbol.iterator] === "function") {
      for (const db of Array.from(databases)) {
        if (keep.has(db)) continue;
        try { db.close(); } catch { closeErrors++; }
      }
    }
    const open = databases && typeof databases[Symbol.iterator] === "function"
      ? Array.from(databases).filter((db) => !keep.has(db)).length : 0;
    return { open, closeErrors };
  };
  const report = [];
  for (const file of files) {
    globalThis.__TESTS = undefined; globalThis.__MEMFS = undefined; globalThis.__T0 = Date.now();
    const reads = globalThis.__FS_READS = new Set();
    const out = { file, results: [] };
    report.push(out);
    // 2026-11-19: the snapshot paths this file read through node:fs ("dir/" for a listing, "*" for everything),
    // so a later change request runs it only when one of them changed (forge/src/check-plan.ts).
    Object.defineProperty(out, "reads", { enumerable: true, get: () => (reads.size > 2000 ? ["*"] : [...reads].sort()) });
    try { await (await loaders[file]()).__load(); } catch (e) {
      out.load_error = String(e && e.stack || e).slice(0, 800);
      const cleanup = cleanupSqlite();
      out.sqlite_open_after = cleanup.open;
      out.sqlite_close_errors = cleanup.closeErrors;
      continue;
    }
    const reg = globalThis.__TESTS || { tests: [], before: [], after: [] };
    const makeCtx = (prefix) => {
      let skipped = false;
      return {
        get skipped() { return skipped; },
        skip() { skipped = true; },
        async test(subName, a, b) {
          const subFn = typeof a === "function" ? a : b;
          const subOpts = a && typeof a === "object" ? a : {};
          const full = prefix + " > " + subName;
          if (subOpts.skip || subOpts.todo || typeof subFn !== "function") {
            out.results.push({ name: full, status: "skip" });
            return;
          }
          const subCtx = makeCtx(full);
          await subFn(subCtx);
          if (subCtx.skipped) out.results.push({ name: full, status: "skip" });
        },
      };
    };
    for (const t of reg.tests) {
      if (t.skip || t.todo) { out.results.push({ name: t.name, status: "skip" }); continue; }
      // Preserve module-scoped fixtures, but release every database created by this test and its hooks.
      const keepSqlite = new Set(globalThis.__SQL_DATABASES ?? []);
      try {
        for (const h of reg.before) await h();
        const ctx = makeCtx(t.name);
        await t.fn(ctx);
        for (const h of reg.after) await h();
        out.results.push({ name: t.name, status: ctx.skipped ? "skip" : "pass" });
      } catch (e) {
        out.results.push({ name: t.name, status: "fail", error: (String(e && e.message || e) + " | actual=" + JSON.stringify(e && e.actual)?.slice(0, 300) + " expected=" + JSON.stringify(e && e.expected)?.slice(0, 200) + " | " + String(e && e.stack || "").split("\\n").slice(1, 3).join(" ")).slice(0, 900) });
      } finally {
        const cleanup = cleanupSqlite(keepSqlite);
        if (cleanup.open > 0 || cleanup.closeErrors > 0) {
          out.results.push({ name: t.name + " :: SQLITE cleanup", status: "fail", error: "SQLite cleanup left " + cleanup.open + " database(s) open (" + cleanup.closeErrors + " close errors)" });
        }
      }
    }
    const cleanup = cleanupSqlite();
    out.sqlite_open_after = cleanup.open;
    out.sqlite_close_errors = cleanup.closeErrors;
  }
  return Response.json({ files: report });
}`;

export function testModuleName(file: string): string {
  return "test-" + file.split("/").pop()!.replace(/\W/g, "_") + ".js";
}

export function runnerEntry(files: string[]): string {
  const loaders = files.map((f) => `${JSON.stringify(f)}: () => import(${JSON.stringify("./" + testModuleName(f))})`).join(", ");
  return RUNNER_ENTRY.replace("/*LOADERS*/", loaders);
}

export interface FileReport {
  file: string;
  /** The snapshot paths the file read through node:fs: a path, "dir/" for a listing, "*" for everything (2026-11-19). */
  reads?: string[];
  load_error?: string;
  results?: Array<{ name: string; status: string; error?: string }>;
  sqlite_open_after?: number;
  sqlite_close_errors?: number;
}
/**
 * `isolated`: files rerun alone after their group's test Worker failed as a whole (absent when none).
 * `deps` (2026-11-19): per test file, what it depends on: the snapshot paths its bundle resolved (every candidate tried)
 * and the paths it read through node:fs ("dir/" a listing, "*" everything); "*" when its Worker reported none.
 * `worker_wall_ms`: the summed wall time of the requests to test Workers. The Worker Loader reports no CPU time.
 */
export interface SuiteResult { files: number; pass: number; fail: number; skip: number; failures: string[]; isolated?: number; workers?: WorkerStats; deps?: Record<string, string[]>; worker_wall_ms?: number }

export function emptyResult(): SuiteResult {
  return { files: 0, pass: 0, fail: 0, skip: 0, failures: [] };
}

/** Fold one test Worker's report into the run. A file the Worker did not report counts as a failure. */
export function tally(into: SuiteResult, expected: string[], report: { files?: FileReport[] } | null, workerError?: string): SuiteResult {
  const byFile = new Map((report?.files ?? []).map((f) => [f.file, f]));
  for (const file of expected) {
    into.files++;
    const name = file.split("/").pop();
    const f = byFile.get(file);
    if (!f) { into.fail++; into.failures.push(`${name}: RUN ${workerError ?? "no report from the test Worker"}`); continue; }
    if (f.load_error) { into.fail++; into.failures.push(`${name}: LOAD ${f.load_error}`); }
    for (const r of f.results ?? []) {
      if (r.status === "pass") into.pass++;
      else if (r.status === "skip") into.skip++;
      else { into.fail++; into.failures.push(`${name} :: ${r.name}: ${r.error ?? "failed"}`); }
    }
    const open = f.sqlite_open_after ?? 0;
    const closeErrors = f.sqlite_close_errors ?? 0;
    if (open > 0 || closeErrors > 0) {
      into.fail++;
      into.failures.push(name + ": SQLITE cleanup left " + open + " database(s) open (" + closeErrors + " close errors)");
    }
  }
  return into;
}

export interface TestWorkerCode {
  compatibilityDate: string;
  mainModule: string;
  modules: Record<string, unknown>;
  env?: Record<string, unknown>;
  globalOutbound: null;
  /** The CPU limit of each request (the Forge's TEST_WORKER_CPU_MS); part of the Worker's identity. */
  limits?: { cpuMs?: number };
}

/** What one request to a test Worker carries: the Worker's content id, and the run's data as the JSON body (UTF-8). */
export interface TestWorkerRequest { id: string; body: Uint8Array<ArrayBuffer> }

/**
 * The protocol of env.BUNDLER (ForgeBundler.bundleWorker(dir, commit)). A binding cannot be hashed, so its
 * names and this tag stand for it in the Worker's id; change the tag when the callback's contract changes.
 */
export const BUNDLER_PROTOCOL = "ForgeBundler.bundleWorker(dir, commit)/1";
export const TEST_WORKER_ID_PREFIX = "forge-test-";

/**
 * The Dynamic Worker for one group of bundled test files. Tests get no network access. The code depends only
 * on the group's bundles, the runner, sql.js and the limits: never on the commit or its snapshot, which the
 * request carries (testWorkerRequest).
 */
export function testWorkerCode(group: Array<{ file: string; code: string }>, shared: { sqlJs: string; sqlWasm: unknown }, env?: Record<string, unknown>, limits?: { cpuMs?: number }): TestWorkerCode {
  const modules: Record<string, unknown> = {
    "entry.js": runnerEntry(group.map((g) => g.file)),
    "sql.js": shared.sqlJs,
    "sql-wasm.wasm": { wasm: shared.sqlWasm },
    "files.json": { json: group.map((g) => g.file) },
  };
  for (const g of group) modules[testModuleName(g.file)] = g.code;
  return { compatibilityDate: COMPATIBILITY_DATE, mainModule: "entry.js", modules, env, globalOutbound: null, ...(limits ? { limits } : {}) };
}

/**
 * The body of every request to the run's test Workers: the commit (for the bundler callback) and the snapshot the
 * node:fs shim serves, as UTF-8 bytes. It is the same for every group, so a run encodes it once (2026-11-22: a
 * fresh copy of the ~9 MB body per group, as a string and again as bytes, pushed the Forge isolate over its 128 MB
 * limit in 4 of 10 full runs). A request body is copied when it is sent, so the one array serves every request.
 */
export function testWorkerBody(snapshot: Snapshot, commit?: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`{"commit":${JSON.stringify(commit ?? null)},"snapshot":${JSON.stringify(snapshot)}}`);
}

export function testWorkerRequest(id: string, body: Uint8Array<ArrayBuffer>): TestWorkerRequest {
  return { id, body };
}

/** A stand-in for a compiled WebAssembly module, which has no bytes to hash: its import and export signature. */
function wasmFingerprint(value: unknown): unknown {
  if (typeof WebAssembly !== "undefined" && value instanceof WebAssembly.Module) {
    return { imports: WebAssembly.Module.imports(value), exports: WebAssembly.Module.exports(value) };
  }
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return { bytes: Array.from(new Uint8Array(value as ArrayBuffer)).join(",") };
  return value ?? null;
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) out[k] = stable((value as Record<string, unknown>)[k]);
    return out;
  }
  return value;
}

/** The canonical text of a test Worker's code: every module, the compatibility date, the limits, the outbound and the env's names. */
export function canonicalTestWorker(code: TestWorkerCode): string {
  const modules = Object.keys(code.modules).sort().map((name) => {
    const m = code.modules[name] as unknown;
    const value = m && typeof m === "object" && "wasm" in (m as Record<string, unknown>) ? { wasm: wasmFingerprint((m as { wasm: unknown }).wasm) } : m;
    return [name, stable(value)];
  });
  return JSON.stringify({
    compatibilityDate: code.compatibilityDate, mainModule: code.mainModule, limits: stable(code.limits ?? null), globalOutbound: code.globalOutbound,
    env: code.env ? Object.keys(code.env).sort() : null, bundler: code.env?.BUNDLER ? BUNDLER_PROTOCOL : null, modules,
  });
}

/** The Worker ID of a test Worker: its content address. Equal code, equal id; any change, a new id. */
export async function testWorkerId(code: TestWorkerCode): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalTestWorker(code)));
  return TEST_WORKER_ID_PREFIX + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The Dynamic Workers of a run: groups run, distinct Worker ids, and Worker requests (Worker Loader `get` calls).
 * `mode` (CI-WB, 2026-11-25; absent for a grouped run): `single` when the whole run was one Worker, `grouped_after_size_limit`
 * when that one Worker was over a Loader size limit and the run fell back to groups of FILES_PER_WORKER.
 */
export interface WorkerStats { groups: number; bundles: number; loads: number; mode?: "single" | "grouped_after_size_limit" }

export interface SuiteDeps {
  esbuild: EsbuildLike;
  shims: ShimSources;
  sqlJs: string;
  sqlWasm: unknown;
  /** Runs one test Worker (`code`, by its content id) with the run's data in the request body; returns its JSON report. */
  runWorker(code: TestWorkerCode, request: TestWorkerRequest): Promise<{ files?: FileReport[] }>;
  /** Passed to every test Worker as env.BUNDLER. */
  bundler?: unknown;
  /** The test Workers' limits (the Forge: TEST_WORKER_CPU_MS). */
  limits?: { cpuMs?: number };
}

/**
 * CI-WB (2026-11-25): the largest one-Worker run tried. Past it the run is grouped without trying (the Workers size limit
 * is 10 MB compressed on Workers Paid; the bundles also have to fit in the Forge isolate's memory at once).
 */
export const MAX_SINGLE_WORKER_BYTES = 8_000_000;

/** Whether a test Worker's error is a Worker Loader size limit (the code is too large to load), not a crash of the run. */
export function isLoaderSizeLimitError(message: string | undefined): boolean {
  return typeof message === "string" && /\b(?:script|worker|code|module|bundle)s?[ _](?:is )?too[ _]large\b|\bsize[ _]limit\b|\bexceeds? (?:the )?(?:maximum |max )?(?:script |worker |code )?size\b/i.test(message);
}

/**
 * Bundle and run the whole suite (or `only`) against a snapshot. Never throws for a failing test. Every test file is
 * bundled from this snapshot and executed on every run; only the Worker that executes a group is reused when the group's
 * bundles are byte-for-byte the same as an earlier run's.
 *
 * `single` (CI-WB, 2026-11-25: the Dynamic Workers fallback when no Workers Builds report came): ONE test Worker runs every
 * file, so a run is one unique Worker id (the hash of the whole suite's bundle) instead of one per group, and an unchanged
 * suite keeps it. Its isolate dying reruns each file alone, as for a group; a Worker over a Loader size limit (or over
 * MAX_SINGLE_WORKER_BYTES before it is tried) runs the suite in groups of FILES_PER_WORKER instead.
 */
export async function runSuite(deps: SuiteDeps, snapshot: Snapshot, only?: string[], commit?: string, opts: { single?: boolean } = {}): Promise<SuiteResult> {
  const files = only ?? testFiles(snapshot);
  const body = testWorkerBody(snapshot, commit);
  let result = emptyResult();
  const workers: WorkerStats = { groups: 0, bundles: 0, loads: 0 };
  const ids = new Set<string>();
  const imports = new Map<string, Set<string>>();
  const reads = new Map<string, string[]>();
  let wallMs = 0;
  const shared = { sqlJs: deps.sqlJs, sqlWasm: deps.sqlWasm };
  const env = deps.bundler ? { BUNDLER: deps.bundler } : undefined;
  const run = async (part: Array<{ file: string; code: string }>): Promise<{ report: { files?: FileReport[] } | null; error?: string }> => {
    try {
      const code = testWorkerCode(part, shared, env, deps.limits);
      const id = await testWorkerId(code);
      ids.add(id);
      workers.loads++;
      const t0 = Date.now();
      try {
        const report = await deps.runWorker(code, testWorkerRequest(id, body));
        for (const f of report?.files ?? []) if (typeof f?.file === "string" && Array.isArray(f.reads)) reads.set(f.file, f.reads.map(String));
        return { report };
      } finally { wallMs += Date.now() - t0; }
    } catch (e) { return { report: null, error: String((e as Error)?.message ?? e).slice(0, 300) }; }
  };
  // The bundles a one-Worker attempt already made, taken (and released) by the groups when the run falls back to them.
  const made = new Map<string, string>();
  const bundleGroup = async (group: string[], budget = Number.POSITIVE_INFINITY): Promise<{ bundled: Array<{ file: string; code: string }>; over: boolean }> => {
    const bundled: Array<{ file: string; code: string }> = [];
    let bytes = 0;
    for (const file of group) {
      const ready = made.get(file);
      if (ready !== undefined) { made.delete(file); bundled.push({ file, code: ready }); continue; }
      const trace = new Set<string>([file]);
      imports.set(file, trace);
      try {
        const code = await bundleTest(deps.esbuild, snapshot, deps.shims, file, trace);
        bytes += code.length;
        if (bytes > budget) {
          // Too large for one Worker: stop bundling here; what is made is kept for the groups.
          for (const b of bundled) made.set(b.file, b.code);
          made.set(file, code);
          return { bundled: [], over: true };
        }
        bundled.push({ file, code });
      } catch (e) { result.files++; result.fail++; result.failures.push(`${file.split("/").pop()}: BUNDLE ${String((e as Error)?.message ?? e).slice(0, 300)}`); }
    }
    return { bundled, over: false };
  };
  // Runs one group's Worker; when its isolate dies as a whole, each file alone. False: the Worker was over a size limit.
  const runGroup = async (bundled: Array<{ file: string; code: string }>, sizeLimitFallsBack: boolean): Promise<boolean> => {
    workers.groups++;
    const whole = await run(bundled);
    if (sizeLimitFallsBack && whole.error !== undefined && isLoaderSizeLimitError(whole.error)) return false;
    if (whole.error === undefined || bundled.length === 1) { tally(result, bundled.map((b) => b.file), whole.report, whole.error); return true; }
    // 2026-11-12: the group's isolate died (four heavy files in one group exceeded the Worker memory limit
    // when new test files shifted the alphabetical groups). Run each file alone, so every test still runs
    // and a file fails only for its own reasons.
    result.isolated = (result.isolated ?? 0) + bundled.length;
    for (const one of bundled) {
      const alone = await run([one]);
      tally(result, [one.file], alone.report, alone.error);
    }
    return true;
  };
  let grouped = true;
  if (opts.single && files.length > 0) {
    workers.mode = "single";
    const { bundled, over } = await bundleGroup(files, MAX_SINGLE_WORKER_BYTES);
    if (!over && (bundled.length === 0 || await runGroup(bundled, true))) grouped = false;
    else {
      // Over a size limit: the run starts again in groups. The bundles already made are reused (and released group by
      // group); a file that failed to bundle is bundled, and counted, again.
      if (!over) for (const b of bundled) made.set(b.file, b.code);
      workers.mode = "grouped_after_size_limit";
      result = emptyResult();
      reads.clear();
    }
  }
  if (grouped) {
    for (const group of groupFiles(files)) {
      const { bundled } = await bundleGroup(group);
      if (bundled.length > 0) await runGroup(bundled, false);
    }
  }
  workers.bundles = ids.size;
  result.workers = workers;
  result.worker_wall_ms = wallMs;
  // A file whose Worker reported no reads (an older runner, a crash) may depend on anything.
  result.deps = Object.fromEntries(files.map((f) => [f, [...new Set([...(imports.get(f) ?? []), ...(reads.get(f) ?? ["*"])])].sort()]));
  return result;
}

/** Bumped when the meaning of a run's result changes in a way the parts hashed below do not show. */
export const RUNNER_LOGIC = "forge-runner-logic/2";

/**
 * The runner and toolchain fingerprint (2026-11-19): what a test result depends on besides the snapshot. Two runs of
 * the same tree with the same fingerprint give the same result (the clock aside: main's daily run covers that), so a
 * result is reused only under an equal fingerprint; a new esbuild, sql.js, shim, runner entry or limit runs again.
 */
export async function runnerFingerprint(deps: Pick<SuiteDeps, "shims" | "sqlJs" | "limits"> & { esbuild: EsbuildLike & { version?: unknown } }): Promise<string> {
  const parts = JSON.stringify({
    logic: RUNNER_LOGIC, entry: RUNNER_ENTRY, compatibilityDate: COMPATIBILITY_DATE, filesPerWorker: FILES_PER_WORKER,
    esbuild: typeof deps.esbuild?.version === "string" ? deps.esbuild.version : null, sqlJs: deps.sqlJs ?? null, limits: stable(deps.limits ?? null),
    shims: stable(deps.shims ?? {}),
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts));
  return "rf1-" + Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}
