import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE, type AgentRuntimeDaemonServiceResponseV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { classifySessionProjectPreparationRefusal, readSessionProjectDesignPrompt, readSessionProjectPromptContext,
  type SessionProjectPreparationReason } from '@/agent/prompting/coding/sessionProjectPromptStack';
import { HomeReadPreparationError, recordPromptPreparationFailure } from '@/agent/prompts/library/homeReadPreparationError';
import { resolveCliPromptStackSystemAppendBlocks } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { migrateRetainedSessionWorkContextV1, readSessionMemoryEnabledV1,
  SessionDisabledInheritedEntryIdsV1Schema } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

const StoredDisabledEntriesSchema = createStoredReadSchema(SessionDisabledInheritedEntryIdsV1Schema);

/** Render the one currently admitted Project in the daemon's private Account scope. */
export async function readAdmittedSessionProjectPrompt(input: Readonly<{
  sessionId: string;
  machineId: string;
  bootstrap: AdmittedRequesterSessionBootstrap;
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { sessionId, bootstrap, signal } = input;
  const { credentials, accountEncryptionMode, savedSecretOperationContext: operationContext, attribution } = bootstrap;
  const failure = (code: string, retryable = false): AgentRuntimeDaemonServiceResponseV1 => ({
    ok: false, error: { code, message: code, retryable },
  });
  const facts = (blocks: string[], designPrompt: string | null): AgentRuntimeDaemonServiceResponseV1 => ({
    ok: true, result: { kind: 'admitted_facts', facts: { kind: 'session_project_prompt', blocks, designPrompt } },
  });
  const current = async () => await bootstrap.isCurrent(signal) && await input.isCurrent();
  const authorityUnavailable = () => failure(REQUESTER_ADMITTED_FACTS_UNAVAILABLE);
  let terminalReason: SessionProjectPreparationReason = 'project_association_unavailable';
  try {
    const rawSession = await fetchSessionById({
      reason: 'session-control', token: credentials.token, sessionId, serverUrl: bootstrap.serverHttpBaseUrl, signal,
    });
    if (!rawSession || rawSession.id !== sessionId || readSessionAccessProjectionRoleV1(rawSession) !== 'owner'
      || !await current()) return authorityUnavailable();
    if (rawSession.projectKey === null) return facts([], null);
    const metadata = tryDecryptSessionOwnerMetadataView({ rawSession, credentials, accountEncryptionMode });
    if (!rawSession.projectKey || !metadata) return failure('project_association_unavailable');
    const { serverId, accountId } = attribution;
    const projectInput = {
      credentials, metadata, machineId: input.machineId, signal, serverId,
      operationContext, admittedProjectKey: rawSession.projectKey,
    };
    terminalReason = 'project_source_unavailable';
    const project = await readSessionProjectPromptContext(projectInput);
    if (project.projectKey !== rawSession.projectKey) return failure('project_association_unavailable');
    terminalReason = 'project_prompt_entry_unavailable';
    const work = migrateRetainedSessionWorkContextV1(metadata.work);
    const { blocks } = await resolveCliPromptStackSystemAppendBlocks({
      surface: 'coding', credentials, signal, operationContext,
      scope: { serverId, accountId, sessionId, projectKey: rawSession.projectKey },
      projectEntries: project.entries,
      memoryEnabled: readSessionMemoryEnabledV1(metadata),
      disabledInheritedEntryIds: Array.isArray(work.disabledInheritedEntryIds)
        ? StoredDisabledEntriesSchema.parse(work.disabledInheritedEntryIds) : [],
    });
    const designPrompt = project.designSystem ? await readSessionProjectDesignPrompt({
      ...projectInput, designSystem: project.designSystem, designBreakpoints: project.designBreakpoints,
    }) : null;
    return await current() ? facts(blocks, designPrompt) : authorityUnavailable();
  } catch (error) {
    signal?.throwIfAborted();
    recordPromptPreparationFailure('project', error);
    const retryable = error instanceof Error && (error.cause instanceof HomeReadPreparationError && error.cause.classification.retryable
      || 'retryable' in error && error.retryable === true);
    if (retryable || classifyServerEndpointError(error).retryable) {
      return failure('preparation_pending', true);
    }
    const refusal = classifySessionProjectPreparationRefusal(error instanceof Error && 'code' in error ? error.code : undefined);
    return failure(refusal?.reason ?? terminalReason);
  }
}
