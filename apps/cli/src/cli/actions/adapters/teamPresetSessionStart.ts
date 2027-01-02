import { stripVTControlCharacters } from 'node:util';
import { formatShellArgv } from '@happier-dev/protocol/activity/shellCommand';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { createActionExecutor, readRequesterAppSessionStartDraftRefusal } from '@happier-dev/protocol/actions/actionExecutor';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { OWN_MACHINE_ACCOUNT_KEYS_MESSAGE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { ARTIFACT_ENCRYPTION_MATERIAL_UNAVAILABLE, ArtifactEncryptionMaterialUnavailableError } from '@/api/artifacts/accountArtifactStore';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedAcceptedV1Schema, type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_LIFECYCLE_PENDING } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { deriveActionChildRequestIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { createConnectedServiceCredentialApi } from '@/api/client/connectedServiceCredentialApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { decodeJwtPayload, readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { ManagedMachineControllerError } from '@/machines/managed/controllerErrors';
import { readManagedMachine, readManagedMachinePreset } from '@/machines/managed/readManagedMachine';
import { throwCliActionFailure } from '@/cli/commands/session/shared/cliActionFailureError';
import { isApprovalRequestCreatedResult, tryHandleApprovalRequestCreated } from '@/cli/commands/session/shared/tryHandleApprovalRequestCreated';
import { printJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import type { getServerProfile } from '@/server/serverProfiles';
import { observeAuthenticatedHomeConnection } from '@/server/profileObservation';
import { toPowerShellStringLiteral } from '@/daemon/platform/windows/visibleConsoleSpawn';
import type { ActionCliFixedServerTarget } from '../actionServerTarget';
import { ACTION_CLI_MANAGED_CREATION_REQUEST_ID_FLAG, ACTION_CLI_MANAGED_ID_FLAG } from '../flags';

function refuse(errorCode: string, error = errorCode): never {
  return throwCliActionFailure({ ok: false, errorCode, error, effectAttempted: false });
}

type ManagedSelection = Readonly<{ managedId: string }> | Readonly<{ creationRequestId: string }>;
type TeamPresetSessionStartOutcome = boolean | Readonly<{
  kind: 'own_direct';
  input: ReturnType<typeof SessionSpawnNewMachineActionInputV2Schema.parse>;
}>;

export async function handleTeamPresetSessionStart(params: Readonly<{
  credentials: StoredCredentials;
  home: ActionCliFixedServerTarget;
  serverIdentityId?: string;
  input: unknown;
  requestId: string;
  managedSelection: ManagedSelection | null;
  explicitHome: boolean;
  json: boolean;
  signal?: AbortSignal;
  getServerProfile: typeof getServerProfile;
  executeAcquire: (actionId: typeof MANAGED_ACQUIRE_ACTION_ID_V1, input: ManagedAcquireInputV1, homeId: string) => Promise<ActionExecuteResult>;
}>): Promise<TeamPresetSessionStartOutcome> {
  const { credentials, home, signal, managedSelection } = params;
  const parsed = SessionSpawnNewMachineActionInputV2Schema.safeParse(params.input);
  if (!parsed.success || parsed.data.executionTarget || parsed.data.managedTargetPlacement) return false;
  const start = parsed.data;
  const placement = start.sessionPlacement;
  if (placement?.kind !== 'preset') return false;
  const provenance = readAuthTokenProvenance(decodeJwtPayload(credentials.token), { allowLegacyHome: false })?.provenance;
  if (provenance?.kind !== 'account' || provenance.authority !== 'present_user') return false;
  const serverHttpBaseUrl = home.serverApiUrl;
  const homeId = params.serverIdentityId ?? (await observeAuthenticatedHomeConnection({
    serverUrl: serverHttpBaseUrl, token: credentials.token, signal,
  }))?.serverIdentityId;
  if (homeId !== placement.homeId) {
    if (managedSelection) refuse('server_target_mismatch');
    return false;
  }
  const account = { credentials, serverHttpBaseUrl, homeId, signal };
  if (managedSelection) {
    const row = await readManagedMachine({ ...account, ...managedSelection }).catch(error => {
      if (error instanceof ManagedMachineControllerError) refuse(error.code);
      throw error;
    });
    const requesterId = readAccountIdFromToken(credentials.token);
    if (!requesterId || row.enrollmentAccountId !== requesterId || row.preset?.id !== placement.presetId) {
      refuse('managed_not_found');
    }
    if (row.creationState !== 'active' || row.archivedAt !== undefined) refuse('enrollment_retired');
    const machineId = row.enrolledMachineId;
    if (!machineId) {
      refuse(MANAGED_LIFECYCLE_PENDING, 'This computer is still waiting for your approval in the App. Approve it in the Inbox and run the same command again.');
    }
    return await runWithServerHttpBaseUrl(home, async (): Promise<TeamPresetSessionStartOutcome> => {
      const modeApi = createConnectedServiceCredentialApi(credentials);
      const getAccountEncryptionMode: typeof modeApi.getAccountEncryptionMode = async options => {
        const mode = await modeApi.getAccountEncryptionMode({ ...options, signal, usage: 'fresh-authority', throwOnTransportError: true });
        if (mode !== 'e2ee') throw new ArtifactEncryptionMaterialUnavailableError();
        return mode;
      };
      const { approvalsCreate } = createCliApprovalsArtifactStore({
        credentials, serverId: home.serverId, serverIdentityId: homeId, serverHttpBaseUrl, getAccountEncryptionMode,
      });
      const { machineAccessAction } = createAccountServerActionDeps({
        credentials, token: credentials.token, serverId: home.serverId, serverIdentityId: homeId, serverHttpBaseUrl,
      });
      const executor = createActionExecutor({ approvalsCreate, machineAccessAction });
      const target = { serverId: homeId, machineId };
      const input = {
        ...start, executionTarget: target,
        sessionPlacement: { kind: 'machine' as const, target,
          ...(placement.projectFiles ? { projectFiles: placement.projectFiles } : {}),
          ...(placement.projectFilesSource ? { projectFilesSource: placement.projectFilesSource } : {}) },
        managedCreation: { homeId, managedId: row.id, ...(row.controller ? { controller: row.controller } : {}) },
      };
      const result = await executor.requestRequesterAppSessionStart(input, {
        surface: 'cli', authority: 'present_user', serverId: home.serverId, serverIdentityId: homeId,
        runtimeAccountId: requesterId, actionRequestId: params.requestId, signal,
      });
      if ('kind' in result) return { kind: 'own_direct', input };
      if (!result.ok) {
        if (result.effectAttempted === false && (result.errorCode === ARTIFACT_ENCRYPTION_MATERIAL_UNAVAILABLE
          || result.errorCode === 'recipient_key_unavailable')) {
          refuse(PAIRING_CONTENT_RELINK_REQUIRED, OWN_MACHINE_ACCOUNT_KEYS_MESSAGE);
        }
        throwCliActionFailure(result);
      }
      if (await tryHandleApprovalRequestCreated({ envelopeKind: 'actions_invoke', json: params.json, result: result.result })) return true;
      if (params.json) await printJsonEnvelope({ ok: true, kind: 'actions_invoke', data: result.result });
      else console.log('The App has already started this Session.');
      return true;
    });
  }

  const mode = await runWithServerHttpBaseUrl(home, () => createConnectedServiceCredentialApi(credentials)
    .getAccountEncryptionMode({ usage: 'fresh-authority', signal, throwOnTransportError: true }));
  if (mode !== 'e2ee') return false;
  const preset = await readManagedMachinePreset({ ...account, id: placement.presetId }).catch(error => {
    if (error instanceof ManagedMachineControllerError) return null;
    throw error;
  });
  if (preset?.owner?.kind !== 'team' || preset.teamAcquireDelegated !== true) return false;

  const draftRefusal = readRequesterAppSessionStartDraftRefusal(start);
  if (draftRefusal) throwCliActionFailure(draftRefusal);

  // Acquire only the computer. The Session draft stays local in the printed command.
  const acquired = await params.executeAcquire(MANAGED_ACQUIRE_ACTION_ID_V1, {
    selection: { kind: 'preset', homeId, id: preset.id, revision: preset.revision,
      ...(placement.poolId ? { poolId: placement.poolId } : {}) },
  }, homeId);
  if (!acquired.ok) throwCliActionFailure(acquired);
  const approval = isApprovalRequestCreatedResult(acquired.result) ? acquired.result : null;
  const accepted = approval ? null : ManagedAcceptedV1Schema.parse(acquired.result);
  const selector = accepted ? [ACTION_CLI_MANAGED_ID_FLAG, accepted.managedId]
    : [ACTION_CLI_MANAGED_CREATION_REQUEST_ID_FLAG, params.requestId];
  const startRequestId = deriveActionChildRequestIdV1({
    parentRequestId: params.requestId,
    parentActionId: MANAGED_ACQUIRE_ACTION_ID_V1,
    childActionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
    position: 0,
  });
  const argv = [readCliToolName(), 'actions', 'invoke', SESSION_SPAWN_NEW_ACTION_ID_V1,
    ...selector, '--request-id', startRequestId,
    ...(params.explicitHome ? ['--server-id', home.serverId] : []),
    '--input-json', JSON.stringify({ ...start, creationKey: start.creationKey ?? `manual:${startRequestId}` })];
  const command = process.platform === 'win32'
    ? [argv[0], ...argv.slice(1).map(toPowerShellStringLiteral)].join(' ')
    : formatShellArgv(argv);
  const webappUrl = params.explicitHome && home.serverId !== configuration.activeServerId
    ? (await params.getServerProfile(home.serverId).catch(() => null))?.webappUrl
    : configuration.webappUrl;
  const appUrl = webappUrl ? stripVTControlCharacters(webappUrl).replace(/\p{Cc}/gu, '') : undefined;
  if (params.json) {
    await printJsonEnvelope({ ok: true, kind: 'actions_invoke', data: { ...(accepted ? { acquire: accepted } : approval), command, appUrl },
      automationNotices: acquired.automationNotices });
  } else {
    if (!await tryHandleApprovalRequestCreated({ envelopeKind: 'actions_invoke', json: false, result: acquired.result })) {
      console.log('Open the Inbox in the Happier app to answer the computer sign-in request.');
    }
    if (appUrl) console.log(appUrl);
    console.log('After you approve the computer, run this command to ask the App to start the Session.');
    console.log(command);
  }
  return true;
}
