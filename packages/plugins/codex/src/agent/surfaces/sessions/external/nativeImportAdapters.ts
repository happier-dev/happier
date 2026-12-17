import { join } from 'node:path';

import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import {
  getAgentExternalSessionsInvocationFailure,
  type AgentExternalSessionNativeImport,
  type AgentExternalSessionNativeImportRequest,
  type AgentExternalSessionNativeImportResult,
  type AgentExternalSessionNativeImportSource,
  type AgentExternalSessionsInvocation,
  type AgentExternalSessionsResult,
} from '@happier-dev/plugin-sdk/sessions/external';

import { readExactCodexVendorResumeId, resolveCodexMaterializedSessionsRoot } from '../../../auth/services/home/sync/sessionFiles.js';
import { buildCodexExecutionRunBaseEnv } from '../../../executionRuns/environment.js';
import { CODEX_NATIVE_HOME } from '../../../nativeHome.js';
import { isCodexCompressedRolloutPath } from '../../../rollout/discovery/compressed.js';
import { canonicalizeCodexHomePath, homeEntries, resolveConfiguredCodexHomePath } from '../../../rollout/discovery/homeEntries.js';
import { isCodexRolloutHistorySelfContained } from '../../../rollout/discovery/historyBase.js';
import { isMatchingCodexRolloutIdentity, readCodexSessionMetaFromRollout } from '../../../rollout/discovery/indexData.js';
import { createCodexNativeAppServerClient } from '../../../runtime/appServer/client.js';
import type { CodexExternalSessionSource } from './models.js';

import { importCodexNativeSession, type CodexNativeSessionMigrationSource } from './importNativeSession.js';
import { findDistinctCodexRolloutPathsById } from '../../../rollout/discovery/sessionFileSearch.js';

export async function resolveCodexNativeImportSource(params: Pick<AgentExternalSessionsInvocation, 'signal' | 'deadlineAtMs'> & Readonly<{
  source: CodexExternalSessionSource;
  env: NodeJS.ProcessEnv;
  remoteSessionId: string;
}>): Promise<AgentExternalSessionsResult<AgentExternalSessionNativeImportSource>> {
  const stopped = getAgentExternalSessionsInvocationFailure(params);
  if (stopped) return stopped;
  const remoteSessionId = readExactCodexVendorResumeId(params.remoteSessionId);
  if (!remoteSessionId) return { ok: false, code: 'invalid_request', message: 'Codex native Session identity is invalid.' };
  try {
    const homes = await homeEntries(params);
    if (homes.length !== 1) return { ok: false, code: 'unavailable', message: 'The selected Codex home is unavailable.' };
    const codexHome = homes[0].codexHome;
    const paths = await findDistinctCodexRolloutPathsById({
      sessionsRoots: [resolveCodexMaterializedSessionsRoot(codexHome), join(codexHome, 'archived_sessions')],
      vendorResumeId: remoteSessionId,
      signal: params.signal,
      deadlineAtMs: params.deadlineAtMs,
    });
    const [path] = paths;
    if (!path) return { ok: false, code: 'unavailable', message: 'The selected Codex rollout is unavailable.' };
    if (paths.length > 1 || isCodexCompressedRolloutPath(path)) {
      return { ok: false, code: 'source_invalid', message: 'Native import needs one uncompressed Codex rollout.' };
    }
    const metadata = await readCodexSessionMetaFromRollout(path, params);
    const nativeSessionId = readExactCodexVendorResumeId(metadata?.id);
    if (!metadata || !nativeSessionId || !isMatchingCodexRolloutIdentity(nativeSessionId, remoteSessionId)
      || !isCodexRolloutHistorySelfContained(metadata)) {
      return { ok: false, code: 'source_invalid', message: 'The selected Codex rollout does not contain the complete native Session.' };
    }
    const after = getAgentExternalSessionsInvocationFailure(params);
    return after ?? { ok: true, value: { path, remoteSessionId: nativeSessionId } };
  } catch (error) {
    const after = getAgentExternalSessionsInvocationFailure(params);
    if (after) return after;
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      return { ok: false, code: 'unavailable', message: 'The selected Codex rollout could not be inspected.' };
    }
    throw error;
  }
}

export const codexNativeImportFormats = [
  { agent: { pluginId: 'happier.agent.claude', localId: 'claude' }, sourceKind: 'claudeConfig', migrationSource: 'claude-code' },
  { agent: { pluginId: 'happier.agent.cursor', localId: 'cursor' }, sourceKind: 'cursorHome', migrationSource: 'cursor' },
] as const satisfies readonly Readonly<{
  agent: AgentExternalSessionNativeImportRequest['sourceAgent'];
  sourceKind: string;
  migrationSource: CodexNativeSessionMigrationSource;
}>[];

export const codexNativeImport: AgentExternalSessionNativeImport = {
  importSession: importNativeSession,
} as const;

async function importNativeSession(request: AgentExternalSessionNativeImportRequest): Promise<AgentExternalSessionNativeImportResult> {
  const stopped = getAgentExternalSessionsInvocationFailure(request);
  if (stopped) return stopped;
  const sourceKey = buildQualifiedPluginContributionKey(request.sourceAgent);
  const format = codexNativeImportFormats.find(entry => buildQualifiedPluginContributionKey(entry.agent) === sourceKey);
  if (!format) return { ok: false, code: 'unsupported', message: 'This native transcript format cannot be imported into Codex.' };
  if (!request.exec.readEnvironment) {
    return { ok: false, code: 'unavailable', message: 'Codex native import environment is unavailable.' };
  }
  const env = {
    ...buildCodexExecutionRunBaseEnv({ exec: request.exec }),
    ...request.exec.readEnvironment([CODEX_NATIVE_HOME.environmentKey, 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH']),
  };
  const homePath = resolveConfiguredCodexHomePath(env);
  const { targetSource } = request;
  if (targetSource.kind !== 'codexHome' || targetSource.home !== 'user'
    || (typeof targetSource.homePath === 'string' && canonicalizeCodexHomePath(targetSource.homePath, env) !== homePath)) {
    return { ok: false, code: 'source_invalid', message: 'Codex import needs the configured user home.' };
  }
  const source = { kind: 'codexHome', home: 'user', homePath } as const;
  const client = await createCodexNativeAppServerClient({
    exec: request.exec,
    processEnv: { ...env, [CODEX_NATIVE_HOME.environmentKey]: homePath },
    cwd: request.checkout,
    signal: request.signal,
    logger: request.logger,
  });
  try {
    const outcome = await importCodexNativeSession({
      client,
      migrationSource: format.migrationSource,
      sourcePath: request.nativeSource.path,
      checkout: request.checkout,
      signal: request.signal,
      beforeWrite: request.beforeWrite,
    });
    if (outcome.kind === 'imported') {
      return { ok: true, value: { source, remoteSessionId: outcome.remoteSessionId, linkData: { ...outcome.linkData, source } } };
    }
    switch (outcome.code) {
      case 'native_import_no_identity':
        return { ok: false, code: outcome.code, ...(outcome.writeEffect ? { writeEffect: outcome.writeEffect } : {}) };
      case 'native_import_source_not_detected':
        return { ok: false, code: outcome.code };
      case 'native_import_checkout_mismatch':
        return { ok: false, code: 'source_invalid', message: outcome.code };
      case 'native_import_client_exited':
        return { ok: false, code: 'agent_unavailable', message: outcome.code };
      case 'native_import_invalid_response':
        return { ok: false, code: 'agent_error', message: `${outcome.code}:${outcome.phase}` };
      case 'native_import_failed':
        return { ok: false, code: 'agent_error', message: [outcome.code, outcome.nativeFailure.errorType,
          outcome.nativeFailure.subErrorType, outcome.nativeFailure.failureStage].filter(Boolean).join(':') };
    }
  } finally {
    await client.dispose().catch(() => {
      request.logger?.debug('[codex] Native import App Server cleanup failed.');
    });
  }
}
