import { dirname, isAbsolute } from 'node:path';

import { canonicalAbsolutePathsEqual, canonicalizePath } from '@happier-dev/plugin-sdk/fs';
import { toManagedServiceResponse, type ManagedServiceHandle, type ManagedServiceSpec } from '@happier-dev/plugin-sdk/managed-services';
import type { AgentExternalSessionNativeImportRequest, AgentExternalSessionNativeImportResult, AgentExternalSessionsResolvedIdentity } from '@happier-dev/plugin-sdk/sessions/external';
import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import { KILO_ACP_COMMAND } from '../acp/command.js';
import { resolveKiloNativeImportDatabasePath } from './source.js';

type KiloMigrationFormat = 'claude' | 'codex';
type KiloMigrationStage = 'discover' | 'migrate';
type KiloMigrationResponseFailure =
  | Readonly<{ ok: false; code: 'kilo_native_http_refusal'; stage: KiloMigrationStage; status: number; cleanupFailed?: true }>
  | Readonly<{ ok: false; code: 'kilo_native_receipt_invalid'; stage: KiloMigrationStage }>;

type KiloNativeImportInput = Readonly<{
  source: Readonly<{
    format: KiloMigrationFormat;
    id: string;
    cwd: string;
    filePath: string;
  }>;
  target: Readonly<{
    cwd: string;
    /** The store used by this managed endpoint, resolved by its owner. */
    source: Readonly<{ kind: 'kiloStorage'; storageRoot: string; databasePath: string }>;
    service: Pick<ManagedServiceHandle, 'request'>;
  }>;
  signal: AbortSignal;
  beforeWrite(): Promise<void>;
}>;

type KiloNativeImportResult =
  | Readonly<{ ok: true; value: AgentExternalSessionsResolvedIdentity }>
  | KiloMigrationResponseFailure
  | Readonly<{ ok: false; code: 'kilo_source_unselectable' | 'kilo_native_item_refused' }>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function requestMigration(
  input: KiloNativeImportInput,
  stage: KiloMigrationStage,
): Promise<KiloMigrationResponseFailure | Readonly<{ ok: true; sessions: readonly unknown[] }>> {
  input.signal.throwIfAborted();
  const path = '/kilocode/migrate/sessions';
  // Kilo v7.8.40 decodes the directory again after reading the query value.
  const query = new URLSearchParams({ directory: encodeURIComponent(input.target.cwd) });
  const response = await input.target.service.request({
    method: 'POST',
    pathAndQuery: `${stage === 'discover' ? `${path}/discover` : path}?${query}`,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify({
      cwd: input.source.cwd,
      formats: [input.source.format],
      ...(stage === 'migrate' ? { ids: [input.source.id] } : {}),
    })),
    signal: input.signal,
  });
  if (!response.ok) {
    const cleanupFailed = await response.body?.cancel().then(() => false, () => true);
    return {
      ok: false,
      code: 'kilo_native_http_refusal',
      stage,
      status: response.status,
      ...(cleanupFailed ? { cleanupFailed: true } : {}),
    };
  }

  // Read through the managed transport so stream failures keep their original cause.
  const text = await toManagedServiceResponse(response).text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ok: false, code: 'kilo_native_receipt_invalid', stage };
  }
  return record(payload) && Array.isArray(payload.sessions)
    ? { ok: true, sessions: payload.sessions }
    : { ok: false, code: 'kilo_native_receipt_invalid', stage };
}

async function migrateKiloNativeSession(input: KiloNativeImportInput): Promise<KiloNativeImportResult> {
  const discovered = await requestMigration(input, 'discover');
  if (!discovered.ok) return discovered;

  const matches = discovered.sessions.filter((item): item is Record<string, unknown> =>
    record(item) && item.id === input.source.id && item.format === input.source.format,
  );
  const candidate = matches[0];
  // The write accepts only a native ID. Prove that Kilo resolves it to this file.
  if (matches.length !== 1 || typeof candidate?.path !== 'string' || !isAbsolute(candidate.path)) {
    return { ok: false, code: 'kilo_source_unselectable' };
  }
  // Kilo can report the path through an existing profile alias, while the
  // source Agent supplies the admitted file's physical path.
  if (!canonicalAbsolutePathsEqual(candidate.path, input.source.filePath)
    && !canonicalAbsolutePathsEqual(await canonicalizePath(candidate.path), input.source.filePath)) {
    return { ok: false, code: 'kilo_source_unselectable' };
  }

  input.signal.throwIfAborted();
  await input.beforeWrite();
  const migrated = await requestMigration(input, 'migrate');
  if (!migrated.ok) return migrated;

  const [receipt] = migrated.sessions;
  if (migrated.sessions.length !== 1 || !record(receipt) || receipt.id !== input.source.id
    || receipt.format !== input.source.format || typeof receipt.skipped !== 'boolean') {
    return { ok: false, code: 'kilo_native_receipt_invalid', stage: 'migrate' };
  }
  if (typeof receipt.error === 'string') return { ok: false, code: 'kilo_native_item_refused' };
  if (typeof receipt.sessionID !== 'string' || receipt.sessionID.trim() === '') {
    return { ok: false, code: 'kilo_native_receipt_invalid', stage: 'migrate' };
  }
  return { ok: true, value: { source: input.target.source, remoteSessionId: receipt.sessionID, linkData: {} } };
}

function declareKiloNativeImportServer(input: Readonly<{
  checkout: string;
  databasePath: string;
}>): ManagedServiceSpec {
  return {
    id: 'kilo-external-sessions-import-server',
    mode: {
      kind: 'spawn',
      launch: {
        executable: { kind: 'systemTool', id: KILO_ACP_COMMAND.toolId },
        args: ['serve', '--hostname', '127.0.0.1'],
        cwd: input.checkout,
        env: { KILO_DB: input.databasePath },
      },
      endpoint: {
        kind: 'assignAndInject',
        host: '127.0.0.1',
        port: { kind: 'allocated' },
        inject: { argument: '--port' },
      },
    },
    healthCheck: {
      kind: 'http',
      alternatives: [{
        target: { kind: 'servicePath', path: '/global/health' },
        response: { kind: 'jsonObject', required: { healthy: 'true', version: 'nonEmptyString' } },
      }],
    },
    clientAccess: {
      kind: 'hostBasic',
      username: 'kilo',
      injectPasswordEnvironmentKey: 'KILO_SERVER_PASSWORD',
    },
  };
}

export const kiloNativeImportFormats = [
  { agent: { pluginId: 'happier.agent.claude', localId: 'claude' }, sourceKind: 'claudeConfig', format: 'claude' },
  { agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceKind: 'codexHome', format: 'codex' },
] as const satisfies readonly Readonly<{
  agent: AgentExternalSessionNativeImportRequest['sourceAgent'];
  sourceKind: string;
  format: KiloMigrationFormat;
}>[];

export async function importKiloNativeSession(
  request: AgentExternalSessionNativeImportRequest,
  env: NodeJS.ProcessEnv,
): Promise<AgentExternalSessionNativeImportResult> {
  const sourceKey = buildQualifiedPluginContributionKey(request.sourceAgent);
  const format = kiloNativeImportFormats.find(entry => buildQualifiedPluginContributionKey(entry.agent) === sourceKey)?.format;
  if (!format) return { ok: false, code: 'unsupported' };
  const databasePath = resolveKiloNativeImportDatabasePath(request.targetSource, env);
  if (!databasePath) return { ok: false, code: 'source_invalid' };
  const { checkout, signal, nativeSource } = request;
  const target = await request.managedServices.supervise(declareKiloNativeImportServer({ checkout, databasePath }), { signal });
  try {
    await target.waitUntilHealthy({ signal });
    const result = await migrateKiloNativeSession({
      source: { format, id: nativeSource.remoteSessionId, filePath: nativeSource.path, cwd: checkout },
      target: { cwd: checkout, source: { kind: 'kiloStorage', storageRoot: dirname(databasePath), databasePath }, service: target },
      signal, beforeWrite: request.beforeWrite,
    });
    if (result.ok) return result;
    if (result.code === 'kilo_source_unselectable') return { ok: false, code: 'native_import_source_not_detected' };
    if (result.code === 'kilo_native_receipt_invalid' && result.stage === 'migrate') return { ok: false, code: 'native_import_no_identity' };
    return { ok: false, code: 'agent_error', message: 'Kilo could not import the saved Session.' };
  } finally {
    try {
      await target.dispose();
    } catch {
      request.logger?.debug('Could not dispose the Kilo import service');
    }
  }
}
