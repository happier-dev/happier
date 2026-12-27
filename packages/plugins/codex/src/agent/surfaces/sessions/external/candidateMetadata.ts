import { isRecord } from '@happier-dev/plugin-sdk';
import { projectExternalSessionCandidateTitle } from '@happier-dev/plugin-sdk/sessions/external';
import { expandHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { readSessionInputPromptUserTextV1, type AgentExternalSessionCandidate,
  type AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';

import { resolveCodexRuntimeHomeEnvironment } from '../../../auth/services/state/sharing/files.js';
import { resolveCodexRolloutSearchBuildConcurrency } from '../../../rollout/discovery/candidates.js';
import { homeEntries } from '../../../rollout/discovery/homeEntries.js';
import { createCodexNativeAppServerClient } from '../../../runtime/appServer/client.js';
import { readExactCodexProviderSessionId } from '../../../../protocol/runtimeDescriptorV1.js';
import { mapCodexExternalSessionWorkWithConcurrency, throwIfCodexExternalSessionInvocationStopped } from './invocationBounds.js';
import { assertCodexNativeProxyAvailable } from './nativeProxy.js';
import type { CodexExternalSessionSource } from './models.js';

/** Native name precedence is shared by discovery and selected-page hydration. */
export function readCodexNativeCandidateTitle(thread: unknown): string | undefined {
  if (!isRecord(thread)) return undefined;
  if (typeof thread.name === 'string' && thread.name.trim()) return projectExternalSessionCandidateTitle(thread.name.trim());
  if (typeof thread.preview !== 'string' || !thread.preview.trim()) return undefined;
  // A preview is the first prompt: its title is the person's words, without Happier's delivery frame.
  const title = projectExternalSessionCandidateTitle(
    readSessionInputPromptUserTextV1(thread.preview), { source: 'prompt' });
  return title || undefined;
}

function reportNativeMetadataFailure(error: unknown, stage: 'connect' | 'read' | 'dispose'): void {
  // Default-on signal, without native text, paths, names or exception messages.
  const record = isRecord(error) ? error : null;
  const code = typeof record?.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(record.code) ? record.code : undefined;
  console.warn('[codex] Native candidate metadata unavailable', {
    stage, errorClass: error instanceof TypeError ? 'TypeError' : error instanceof RangeError ? 'RangeError' : error instanceof Error ? 'Error' : 'Unknown', ...(code ? { code } : {}),
  });
}

/**
 * Browse owns the selected rows; Codex owns their fresh native names. One control-socket connection
 * serves the selected page and ends with the invocation. Native failures retain
 * the supplied rollout presentation rather than a previous native snapshot.
 */
export async function hydrateCodexCandidateMetadata(params: Readonly<{
  source: CodexExternalSessionSource;
  env: NodeJS.ProcessEnv;
  candidates: readonly AgentExternalSessionCandidate[];
  invocation: AgentExternalSessionsInvocation;
}>): Promise<readonly AgentExternalSessionCandidate[]> {
  const bounds = params.invocation;
  throwIfCodexExternalSessionInvocationStopped(bounds);
  if (params.candidates.length === 0) return params.candidates;
  let client: Awaited<ReturnType<typeof createCodexNativeAppServerClient>> | undefined;
  try {
    // Host source admission supplies one exact native home; use its existing
    // resolver and shared-state affinity, never a candidate-carried path.
    const [home] = await homeEntries({ source: params.source, env: params.env,
      signal: bounds.signal, deadlineAtMs: bounds.deadlineAtMs });
    if (!home) {
      reportNativeMetadataFailure(new Error('Admitted native home unavailable'), 'connect');
      return params.candidates;
    }
    const sourceEnvironment = { ...process.env, ...params.env };
    const processEnv = { ...sourceEnvironment, ...await resolveCodexRuntimeHomeEnvironment({
      env: sourceEnvironment, codexHome: home.codexHome, home: home.source.home, cwd: process.cwd(),
      expandHomePath: value => expandHomePath(value, resolveHomeDirFromEnvironment(sourceEnvironment)),
    }) };
    await assertCodexNativeProxyAvailable(processEnv, bounds.signal);
    client = await createCodexNativeAppServerClient({ exec: bounds.exec, logger: bounds.logger,
      processEnv, signal: bounds.signal, transport: { kind: 'daemonProxy' },
      initializeRequestOptions: { signal: bounds.signal, timeoutMs: null } });
    const nativeClient = client;
    return await mapCodexExternalSessionWorkWithConcurrency(
      params.candidates,
      resolveCodexRolloutSearchBuildConcurrency(params.env),
      async candidate => {
        try {
          const result = await nativeClient.request('thread/read', {
            threadId: candidate.remoteSessionId, includeTurns: false,
          }, { signal: bounds.signal, timeoutMs: null });
          const thread = isRecord(result) && isRecord(result.thread) ? result.thread : null;
          if (!thread || readExactCodexProviderSessionId(thread.id) !== candidate.remoteSessionId) {
            throw new Error('Codex native thread metadata identity mismatch');
          }
          const title = readCodexNativeCandidateTitle(thread);
          const cwd = typeof thread.cwd === 'string' ? thread.cwd.trim() : '';
          return { ...candidate, ...(title ? { title } : {}), ...(cwd ? { cwd } : {}) };
        } catch (error) {
          throwIfCodexExternalSessionInvocationStopped(bounds);
          reportNativeMetadataFailure(error, 'read');
          return candidate;
        }
      },
      bounds,
    );
  } catch (error) {
    throwIfCodexExternalSessionInvocationStopped(bounds);
    reportNativeMetadataFailure(error, 'connect');
    return params.candidates;
  } finally {
    if (client) {
      try { await client.dispose(); }
      catch (error) { reportNativeMetadataFailure(error, 'dispose'); }
    }
  }
}
