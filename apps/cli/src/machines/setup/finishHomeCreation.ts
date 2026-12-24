import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { completeSpawnActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { bindManagedAgentStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { MANAGED_HOME_CREATION_PATH_V1, ManagedHomeCreationOutputV1Schema } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import type { finishOwnCreationSetup } from './managedCreationSetup';

type HomeCreationHost = Pick<Parameters<typeof finishOwnCreationSetup>[0], 'credentials' | 'serverHttpBaseUrl' | 'isCurrent' | 'homeId' | 'machineId' | 'signal'>;

/**
 * A person pressed for this computer and its Home made it. The computer finishes its setup and starts the Session it was
 * made for, on its own sign-in and for its own Account, so the person's devices may be off.
 * Every attempt uses the press's own request id, so a second one joins the first. The Session's birth ends it at the Home.
 */
export async function finishHomeCreation(input: HomeCreationHost & Readonly<{
  finishSetup(requestId: string): Promise<ActionExecuteFailure | null>;
}>): Promise<void> {
  const { credentials, serverHttpBaseUrl, homeId, machineId, signal, isCurrent } = input;
  const post = async (settled?: Readonly<{ requestId: string; errorCode?: string }>) => {
    const { data } = await axios.post<unknown>(`${serverHttpBaseUrl.replace(/\/+$/, '')}${MANAGED_HOME_CREATION_PATH_V1}`,
      { homeId, machineId, ...(settled ? { settled } : {}) },
      { headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${credentials.token}` }, signal });
    return ManagedHomeCreationOutputV1Schema.parse(data).creation;
  };
  const creation = await post();
  if (!creation) return;
  const { managedId, requestId, agentStart, projectFiles } = creation;
  let failure = await input.finishSetup(requestId);
  signal.throwIfAborted();
  if (!failure && agentStart) {
    const started = await dispatchOriginalAccountAction({
      actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId, target: { kind: 'machine', machineId },
      input: projectNativeJsonValueForTransport(bindManagedAgentStartV1(agentStart, {
        executionTarget: { serverId: homeId, machineId }, managedCreation: { homeId, managedId }, ...(projectFiles ? { projectFiles } : {}) })),
      credentials, serverHttpBaseUrl, serverIdentityId: homeId, authority: 'account_automation', isCurrent, signal });
    const completed = started.ok ? completeSpawnActionResult(started.result) : started;
    // Started, or still on its way: the Session's own birth tells the Home.
    if (completed.ok) return;
    failure = completed;
  }
  signal.throwIfAborted();
  if (failure && isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) throw Object.assign(new Error(failure.error), { code: failure.errorCode });
  await post({ requestId, ...(failure ? { errorCode: failure.errorCode } : {}) });
}
