import { join } from 'node:path';
import { projectPluginFailureMessage } from '@happier-dev/protocol/plugins/failureProjection';
import { ENTRY_GRAPHS, loadEntryGraph } from '../../perf/entry-load.mjs';
import { describeRuntimeImportFailure } from '../../utils/proc/runtimeImportProbe.mjs';
import { redactFailureDiagnostic } from '../../utils/proc/proc.mjs';
import { readJsonIfExists, writeJsonAtomic } from '../../utils/fs/json.mjs';

const refusalPrefix = 'HSTACK_SOURCE_RELOAD_REFUSAL=';
const componentGraphs = Object.freeze({ daemon: 'daemon', cli: 'cli', server: 'server', ui: 'ui-catalog', expo: 'ui-catalog', sdk: 'sdk-browser' });

/** @typedef {{component?: string, entryGraph?: string, firstFailingModule?: string,
 * code?: string|number, phase?: string, retryable?: boolean, sourceStack?: string,
 * reason?: string, serverError?: string, nextAction?: string, missingMigrations?: string[], failedMigration?: string,
 * dependencyIdentity?: string,
 * serverTopologyFailure?: {port: number, probe: string, code?: string|number, reason?: string},
 * pluginFailures?: {pluginId: string, diagnostic: {code: string, message?: string}}[]}} SourceReloadRefusal */

function publicIdentifier(value, env) {
  return typeof value === 'string' && value.length > 0 && !/[\r\n]/u.test(value)
    && redactFailureDiagnostic(value, env) === value ? value : undefined;
}

/** Identifier facts and privacy-projected plugin diagnostics cross the worker transport. */
export function readSourceReloadRefusal(error, env = process.env) {
  if (!error || typeof error !== 'object') return {};
  /** @type {SourceReloadRefusal} */
  const refusal = {};
  for (const field of ['component', 'entryGraph', 'firstFailingModule', 'phase', 'sourceStack', 'failedMigration', 'reason', 'serverError', 'nextAction']) {
    const value = publicIdentifier(error[field], env);
    if (value) refusal[field] = value;
  }
  if (typeof error.code === 'string' || Number.isInteger(error.code)) refusal.code = error.code;
  if (error.code === 'ESERVERTOPOLOGYINCONCLUSIVE') {
    const failure = error.serverTopologyFailure ?? error.cause;
    if (Number.isInteger(failure?.port) && failure.port > 0 && failure.port <= 65535
      && ['port-binding', 'runtime-proxy-ownership', 'server-listener-ownership'].includes(failure.probe)) {
      const code = Number.isInteger(failure.code) ? failure.code : publicIdentifier(failure.code, env);
      const reason = publicIdentifier(failure.reason, env);
      refusal.serverTopologyFailure = { port: failure.port, probe: failure.probe,
        ...(code != null ? { code } : {}), ...(reason ? { reason } : {}) };
    }
  }
  if (typeof error.dependencyIdentity === 'string' && /^[a-f0-9]{64}$/.test(error.dependencyIdentity)) {
    refusal.dependencyIdentity = error.dependencyIdentity;
  }
  if (typeof error.retryable === 'boolean') refusal.retryable = error.retryable;
  if (Array.isArray(error.missingMigrations)) {
    refusal.missingMigrations = error.missingMigrations.map(value => publicIdentifier(value, env)).filter(Boolean);
  }
  if (Array.isArray(error.pluginFailures)) {
    refusal.pluginFailures = error.pluginFailures.flatMap(failure => {
      const pluginId = publicIdentifier(failure?.pluginId, env);
      const code = publicIdentifier(failure?.diagnostic?.code, env);
      return pluginId && code ? [{ pluginId, diagnostic: { code,
        ...(typeof failure.diagnostic.message === 'string' ? {
          message: projectPluginFailureMessage(redactFailureDiagnostic(failure.diagnostic.message, env)),
        } : {}),
      } }] : [];
    });
  }
  return refusal;
}

export function parseSourceReloadRefusalLine(line, env = process.env) {
  if (!line.startsWith(refusalPrefix)) return null;
  try { return readSourceReloadRefusal(JSON.parse(line.slice(refusalPrefix.length)), env); }
  catch { return null; }
}

export function isSourceBundleDiskRefusal(error) {
  return error?.phase === 'source-bundle-disk';
}

export function emitSourceReloadRefusal(error, env = process.env) {
  const refusal = readSourceReloadRefusal(error, env);
  if (Object.keys(refusal).length > 0) {
    console.error(refusalPrefix + JSON.stringify(refusal));
  }
}

/** Failure-only reuse of check:entry-loads; an existing compiler location wins. */
export async function diagnoseSourceReloadFailure(error, { component, repoDir, signal, diagnostic, env = process.env } = {}) {
  if (!error || typeof error !== 'object' || signal?.aborted || error.name === 'AbortError' || error.signal) return error;
  if (isSourceBundleDiskRefusal(error) || error.sourceStack || error.missingMigrations || error.failedMigration
    || String(error.code ?? '').startsWith('ERUNTIMESERVERMIGRATION')) return error;
  if (error.entryGraph) return error;
  const graph = ENTRY_GRAPHS.find(graph => graph.id === componentGraphs[component]);
  if (!graph) return error;
  const transported = String(diagnostic ?? error.message ?? '').split('\n')
    .map(line => parseSourceReloadRefusalLine(line, env)).find(value => value?.entryGraph);
  if (transported) { Object.assign(error, transported); return error; }
  const importFailure = describeRuntimeImportFailure(String(diagnostic ?? error.message ?? ''));
  if (typeof error.code !== 'string' && importFailure.loadError.code) error.code = importFailure.loadError.code;
  let firstFailingModule = error.firstFailingModule ?? error.errors?.find(item => item.location?.file)?.location.file
    ?? error.cause?.firstFailingModule
    ?? importFailure.firstFailingModule;
  if (!firstFailingModule && repoDir) {
    try {
      const loaded = await loadEntryGraph(graph, { repoDir, signal });
      if (loaded.status === 'failed') firstFailingModule = loaded.firstFailingModule;
    } catch (diagnostic) {
      if (signal?.aborted) throw signal.reason;
      console.error(`[reload] ${graph.id} entry diagnostic unavailable; original refusal retained (${redactFailureDiagnostic(String(diagnostic?.code ?? diagnostic?.name ?? 'Error'), env)})`);
    }
  }
  Object.assign(error, readSourceReloadRefusal({ component, entryGraph: graph.id, firstFailingModule }, env));
  return error;
}

export function formatSourceReloadRefusal(error, env = process.env) {
  const refusal = readSourceReloadRefusal(error, env);
  return Object.entries(refusal).map(([field, value]) => ` ${field}=${JSON.stringify(value)}`).join('');
}

/** The existing reload record is also visible while preparation waits for an edit. */
export async function recordSourceReloadRefusal({ stackBaseDir, error, env = process.env, logPath }) {
  if (!stackBaseDir) return;
  try {
    const path = join(stackBaseDir, 'source-runtime/reload.json');
    const previous = await readJsonIfExists(path);
    await writeJsonAtomic(path, { status: 'failed',
      message: redactFailureDiagnostic(error instanceof Error ? error.message : String(error), env),
      ...readSourceReloadRefusal(error, env),
      // An untyped failure is a tooling defect; its stack is the only pointer to the throwing line.
      ...(error instanceof Error && error.code == null && error.stack ? { stack: redactFailureDiagnostic(error.stack, env) } : {}),
      ...(logPath ?? previous?.logPath ? { logPath: logPath ?? previous.logPath } : {}) });
  } catch (diagnostic) {
    // Diagnostic storage cannot replace the compiler/database refusal it reports.
    console.error('[reload] failure diagnostic publication failed:', redactFailureDiagnostic(String(diagnostic?.message ?? diagnostic), env));
  }
}

/** Only a successful component launch resolves that component's last refusal. */
export async function recordSourceReloadRecovery({ stackBaseDir, component, env = process.env }) {
  if (!stackBaseDir) return;
  try {
    const path = join(stackBaseDir, 'source-runtime/reload.json');
    const previous = await readJsonIfExists(path);
    if (previous?.status !== 'failed' || previous.component !== component) return;
    await writeJsonAtomic(path, { status: 'ready', ...(previous.logPath ? { logPath: previous.logPath } : {}) });
  } catch (diagnostic) {
    // Diagnostic storage cannot turn a successful launch into a startup failure.
    console.error('[reload] recovery diagnostic publication failed:', redactFailureDiagnostic(String(diagnostic?.message ?? diagnostic), env));
  }
}

export { refusalPrefix as sourceReloadRefusalPrefix };
