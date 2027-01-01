import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';

import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { completeSpawnActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { bindManagedRunStartV1, projectManagedAgentStartActionInputV1, readManagedAcquireRunStartV1, readManagedAcquireSessionStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { MANAGED_HOME_CREATION_PATH_V1, ManagedHomeCreationOutputV1Schema } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { readManagedMachine } from '@/machines/managed/readManagedMachine';
import type { finishOwnCreationSetup } from './managedCreationSetup';

const homeCreationAnswer = answerReader(ManagedHomeCreationOutputV1Schema);

/** The Home keeps a Session or Run only for an Account without encryption. This computer's own sign-in decides that, not the Home's word. */
async function refuseEncryptedAccount({ credentials, serverHttpBaseUrl, signal }: HomeCreationHost): Promise<ActionExecuteFailure | null> {
  const errorCode = 'account_mode_downgrade_unverified';
  try {
    const { mode } = await fetchAccountEncryptionCurrentness({ token: credentials.token, credentials, serverBaseUrl: serverHttpBaseUrl, signal });
    return mode === 'plain' ? null : { ok: false, errorCode, error: errorCode };
  } catch (error) {
    if (error instanceof CliAccountModeDowngradeUnverifiedError) return { ok: false, errorCode: error.code, error: error.message };
    throw error;
  }
}

type HomeCreationHost = Pick<Parameters<typeof finishOwnCreationSetup>[0], 'credentials' | 'serverHttpBaseUrl' | 'isCurrent' | 'homeId' | 'machineId' | 'signal'>;

/**
 * A person pressed for this computer and its Home made it. The computer finishes its setup and starts the Session or Run it was
 * made for, on its own sign-in and for its own Account, so the person's devices may be off.
 * Every attempt uses the press's own request id, so a second one joins the first. The Session's birth ends it at the Home. A
 * Run has the id of the press as well, so an App that is still open joins it.
 */
export async function finishHomeCreation(input: HomeCreationHost & Readonly<{
  finishSetup(requestId: string): ReturnType<typeof finishOwnCreationSetup>;
}>): Promise<void> {
  const { credentials, serverHttpBaseUrl, homeId, machineId, signal, isCurrent } = input;
  const post = async (settled?: Readonly<{ requestId: string; errorCode?: string }>) => {
    const { data } = await axios.post<unknown>(`${serverHttpBaseUrl.replace(/\/+$/, '')}${MANAGED_HOME_CREATION_PATH_V1}`,
      { homeId, machineId, ...(settled ? { settled } : {}) },
      { headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${credentials.token}` }, signal });
    return (settled ? ManagedHomeCreationOutputV1Schema : homeCreationAnswer).parse(data).creation;
  };
  const creation = await post();
  if (!creation) return;
  const { managedId, requestId, agentStart, projectFiles } = creation;
  const setup = await input.finishSetup(requestId);
  signal.throwIfAborted();
  let { failure } = setup;
  if (!setup.homeCreation && !agentStart) {
    if (failure && isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) {
      throw Object.assign(new Error(failure.errorCode), { code: failure.errorCode });
    }
    if (failure) await post({ requestId, errorCode: failure.errorCode });
    return;
  }
  if (!failure && agentStart) failure = await refuseEncryptedAccount(input);
  const runStart = readManagedAcquireRunStartV1(agentStart);
  if (!failure && runStart) {
    const { input: start, project } = bindManagedRunStartV1(runStart, { homeId, managedId, machineId });
    const { originSessionId } = runStart;
    // Naming its creation lets the Home sign this start as the one the person pressed for in their App, so it asks nothing twice.
    const { intentRevision } = await readManagedMachine({ credentials, serverHttpBaseUrl, homeId, managedId, signal });
    const started = await dispatchOriginalAccountAction({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId, input: start,
      ...(originSessionId ? { invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'account_automation', defaultSessionId: originSessionId } } : {}),
      managedContinuation: { managedId, creationRequestId: requestId, expectedIntentRevision: intentRevision },
      target: { kind: 'machine', machineId, project }, credentials, serverHttpBaseUrl, serverIdentityId: homeId,
      authority: 'account_automation', isCurrent, signal });
    // An approval the person's settings ask for is not a Run yet; the App they pressed in can still start it itself.
    failure = !started.ok ? started : ActionApprovalRequestCreatedResultAnswerSchema.safeParse(started.result).success
      ? { ok: false, errorCode: 'approval_required', error: 'approval_required' } : null;
  }
  const sessionStart = readManagedAcquireSessionStartV1(agentStart);
  if (!failure && sessionStart) {
    const started = await dispatchOriginalAccountAction({
      actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId, target: { kind: 'machine', machineId },
      input: projectManagedAgentStartActionInputV1(sessionStart, {
        executionTarget: { serverId: homeId, machineId }, managedCreation: { homeId, managedId }, ...(projectFiles ? { projectFiles } : {}) }),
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
