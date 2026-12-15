import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE, type AgentRuntimeDaemonServiceResponseV1,
  type RunnerAdmittedFacts } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { prepareSessionPromptStackInputs } from '@/agent/prompting/coding/sessionPromptStack';
import { classifyHomeReadPreparationError, recordPromptPreparationFailure } from '@/agent/prompts/library/homeReadPreparationError';
import { resolveCliPromptStackSystemAppendBlocks } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

/**
 * Render the admitted Session's Account, Profile and Session attachments with its
 * requester's own Account operation, so a protected runner never holds that key.
 */
export async function readAdmittedPromptLibrarySources(input: Readonly<{
  sessionId: string;
  machineId: string;
  bootstrap: AdmittedRequesterSessionBootstrap;
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { sessionId, bootstrap, signal } = input;
  const { credentials, accountEncryptionMode, savedSecretOperationContext: operationContext } = bootstrap;
  const unavailable: AgentRuntimeDaemonServiceResponseV1 = { ok: false, error: {
    code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Session facts are unavailable' } };
  const current = async () => await bootstrap.isCurrent(signal) && await input.isCurrent();
  const sources = (value: Extract<RunnerAdmittedFacts, { kind: 'prompt_library_sources' }>['sources'])
    : AgentRuntimeDaemonServiceResponseV1 => ({
      ok: true, result: { kind: 'admitted_facts', facts: { kind: 'prompt_library_sources', sources: value } },
    });
  // This installation never receives the key to a withheld requester's prompt library.
  if (bootstrap.settingsWithheld) return unavailable;
  try {
    const rawSession = await fetchSessionById({
      reason: 'session-control', token: credentials.token, sessionId, serverUrl: bootstrap.serverHttpBaseUrl, signal,
    });
    if (!rawSession || rawSession.id !== sessionId || readSessionAccessProjectionRoleV1(rawSession) !== 'owner'
      || !await current()) return unavailable;
    const metadata = tryDecryptSessionOwnerMetadataView({ rawSession, credentials, accountEncryptionMode });
    if (!metadata) return unavailable;
    const prepared = await prepareSessionPromptStackInputs({ credentials, metadata, sessionId, machineId: input.machineId,
      serverId: bootstrap.attribution.serverId, signal, operationContext, projectEntries: [] });
    const render = (layers: Pick<typeof prepared, 'accountEntries' | 'profileEntries' | 'sessionEntries'>) =>
      resolveCliPromptStackSystemAppendBlocks({ surface: 'coding', credentials, signal, operationContext,
        scope: prepared.scope, memoryEnabled: prepared.memoryEnabled,
        disabledInheritedEntryIds: prepared.disabledInheritedEntryIds, projectEntries: [], ...layers });
    // The runner places its admitted Project text between these two lists.
    const [inherited, session] = await Promise.all([
      render({ accountEntries: prepared.accountEntries ?? [], profileEntries: prepared.profileEntries ?? [], sessionEntries: [] }),
      render({ accountEntries: [], profileEntries: [], sessionEntries: prepared.sessionEntries }),
    ]);
    prepared.assertCurrentAccount();
    if (!await current()) return unavailable;
    const incomplete = [...inherited.admittedEntries, ...session.admittedEntries]
      .some(entry => entry.outcome === 'unavailable' && entry.reason === 'not_found');
    return sources({ status: 'ready', inheritedBlocks: inherited.blocks, sessionBlocks: session.blocks, incomplete });
  } catch (error) {
    signal?.throwIfAborted();
    recordPromptPreparationFailure('prompt-library.sources', error);
    const classified = classifyHomeReadPreparationError(error);
    if (classified instanceof PromptStackPreparationError) return sources({ status: 'refused', reason: classified.reason });
    // An Account source that isn't ready yet is a retryable preparation, as in the runner's own read.
    if (error instanceof Error && 'status' in error && error.status === 'preparation_pending') {
      return sources({ status: 'refused', reason: 'unavailable' });
    }
    throw error;
  }
}
