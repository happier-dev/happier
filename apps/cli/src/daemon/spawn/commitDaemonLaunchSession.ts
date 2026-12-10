import { randomUUID } from 'node:crypto';
import { pickSessionCreateOriginFields } from '@/session/shared/sessionCreateOrigin';
import { pickDefinedSpawnSessionOptions, SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';

import { SessionCreationTagV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';

import type { ApiClient } from '@/api/api';
import { readSessionCreationTerminalSpawnErrorDetail } from '@/api/session/sessionCreationTerminalSpawnErrorDetail';
import type { SessionCreationOutcome } from '@/api/types';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import type { SessionBirthProjectPlacement } from '@/workspaces/resolveSessionProjectKey';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import type { StoredCredentials } from '@/persistence';
import { findAssignedProviderModelCredentialBinding, type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { resolveAvailableAccountSettings } from '@/settings/accountSettings/resolveAvailableAccountSettings';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import {
  SPAWN_SESSION_ERROR_CODES,
  projectDaemonSpawnUnavailable,
  projectSpawnValidationFailure,
  type SpawnSessionOptions,
  type SpawnSessionResult,
} from '@/session/shared/spawnSessionContract';

import {
  readConnectedServiceMaterializationIdentityFromMetadata,
  resolveConnectedServiceMaterializationIdentityForSpawn,
} from '../connectedServices/materialization/identity';
import { buildExistingSessionAttachContext, resolveExistingSessionAttachContext } from '../sessionEncryption/resolveExistingSessionAttachContext';
import type { OpenedBirthOwnerMetadata } from '../sessionEncryption/requesterSessionCredentials';
import { buildSessionCreationTerminalSpawnErrorResult } from '../sessions/onHappySessionWebhook';
import { mapExistingSessionAttachFailureToSpawnError } from './resolveSpawnBackendIdentity';

type SpawnError = Extract<SpawnSessionResult, { type: 'error' }>;

export type CommittedDaemonLaunchSession = Readonly<{
  sessionId: string;
  /** True only when the Home reported this call created the row; a launch refused before start archives only such a row. */
  created: boolean;
  sessionCreationOutcome?: SessionCreationOutcome;
  machineAccessBindingCommittedFor?: string;
  openedBirthMetadata?: OpenedBirthOwnerMetadata;
  attachPayload: SessionAttachFilePayload;
  /** The launch continues as an attach to this Session with these options. */
  options: SpawnSessionOptions;
  releaseNativeBindingOnLaunchFailure?: () => Promise<void>;
}>;

/**
 * Commits a fresh daemon launch's Session through the Home's
 * create-or-load endpoint (`ApiClient.getOrCreateSession`, keyed by the launch's
 * creation tag) with its initial access, primary Team and Team slot bindings,
 * so the Home writes the accepted binding in the create transaction. The runner
 * then attaches to that exact Session, as to any existing Session.
 */
export async function commitDaemonLaunchSession(input: Readonly<{
  api: Pick<ApiClient, 'getOrCreateSession'>;
  credentials: StoredCredentials;
  options: SpawnSessionOptions;
  directory: string;
  signal?: AbortSignal;
  /** Record durable birth identity synchronously. A returned promise keeps post-commit preparation ordered before attach. */
  onCommitted?: (session: Pick<CommittedDaemonLaunchSession, 'sessionId' | 'created'>) => void | Promise<void>;
  agentModeId?: string;
  agentModeUpdatedAt?: number;
  accountSettings?: Readonly<Record<string, unknown>>;
  localBirthMachineId?: string;
  readProjectPlacement?: () => Promise<SessionBirthProjectPlacement | undefined>;
  prepareNativeTeamCredentialBinding?: (input: Readonly<{
    sessionId: string;
    created: boolean;
    binding: Exclude<SessionTeamCredentialBindingIntentV1, { resourceId: null }>;
  }>) => Promise<() => Promise<void>>;
}>): Promise<
  | Readonly<{ ok: true; session: CommittedDaemonLaunchSession }>
  | Readonly<{ ok: false; result: SpawnError }>
> {
  const { options } = input;
  const signal = input.signal ?? options.projectSetupOperation?.signal;
  signal?.throwIfAborted();
  // Select the reply contract for the installed bearer. Home authenticates the
  // signed Action and its exact installation before committing a Restricted birth.
  const restrictedBirth = options.spawnActionContext?.externalActionExecutionAuthorization?.binding.actionId === 'session.spawn_new'
    && Boolean(readRestrictedMachineCredentialScope(input.credentials.token));
  if (options.discussionParticipant !== undefined
    || options.sessionCreationCorrespondence?.recipe.discussionParticipant !== undefined) {
    SpawnDaemonSessionRequestSchema.parse(pickDefinedSpawnSessionOptions(options));
  }
  const tag = options.sessionCreationTag
    ? SessionCreationTagV1Schema.parse(options.sessionCreationTag)
    : randomUUID();
  const mintedIdentity = resolveConnectedServiceMaterializationIdentityForSpawn({ options });
  const [accountSettingsResult, projectResult] = await Promise.allSettled([
    input.accountSettings !== undefined
      ? Promise.resolve(input.accountSettings)
      : resolveAvailableAccountSettings({
          credentials: input.credentials, publication: 'invocation', signal,
        }),
    input.readProjectPlacement ? input.readProjectPlacement() : Promise.resolve(undefined),
  ]);
  if (accountSettingsResult.status === 'rejected') throw accountSettingsResult.reason;
  if (projectResult.status === 'rejected') throw projectResult.reason;
  const accountSettings = accountSettingsResult.value;
  const project = projectResult.value;
  let created: Awaited<ReturnType<ApiClient['getOrCreateSession']>>;
  try {
    created = await input.api.getOrCreateSession({
      ...pickSessionCreateOriginFields(options),
      ...(signal ? { signal } : {}),
      tag,
      requestLaunchWitness: !restrictedBirth,
      ...(input.localBirthMachineId ? { localBirthMachineId: input.localBirthMachineId } : {}),
      ...(options.creationAuthorization ? { creationAuthorization: options.creationAuthorization } : {}),
      ...(project ? { initialProjectKey: project.projectKey } : {}),
      metadata: {
        ...buildCommittedLaunchMetadata({
          options,
          directory: input.directory,
          ...(input.agentModeId ? { agentModeId: input.agentModeId } : {}),
          ...(typeof input.agentModeUpdatedAt === 'number'
            ? { agentModeUpdatedAt: input.agentModeUpdatedAt }
            : {}),
          materializationIdentity: mintedIdentity,
          ...(accountSettings ? { accountSettings } : {}),
        }),
        ...(project && project.projectKey !== null ? { workspaceId: project.workspaceId, projectId: project.projectKey } : {}),
      },
      state: { controlledByUser: false },
      ...(options.initialAccess !== undefined ? { initialAccess: options.initialAccess } : {}),
      ...(options.initialTriggers !== undefined ? { initialTriggers: options.initialTriggers } : {}),
      ...(options.preparedFinalSessionId ? { preparedFinalSessionId: options.preparedFinalSessionId } : {}),
      ...(options.manager !== undefined ? { manager: options.manager } : {}),
      ...(options.primaryTeamId !== undefined ? { primaryTeamId: options.primaryTeamId } : {}),
      ...(options.teamCredentialBindings !== undefined
        ? { teamCredentialBindings: options.teamCredentialBindings }
        : {}),
      ...(options.sessionCreationCorrespondence
        ? { organizationPlacement: options.sessionCreationCorrespondence.recipe.organization }
        : {}),
    });
  } catch (error) {
    const errorDetail = readSessionCreationTerminalSpawnErrorDetail(error);
    if (errorDetail) return { ok: false, result: buildSessionCreationTerminalSpawnErrorResult(errorDetail) };
    throw error;
  }
  if (!created) {
    return {
      ok: false,
      result: {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        // The API's null result means offline mode at Session creation.
        // Pre-create currentness failures carry their typed detail above.
        errorMessage: 'Unable to start the Agent because the Happier server is unreachable (offline).',
      },
    };
  }
  const sessionId = created.id;
  const creationOutcome = created.sessionCreationOutcome;
  const createdHere = creationOutcome?.disposition === 'created';
  const postCommitPreparation = input.onCommitted?.({ sessionId, created: createdHere });
  const offerBirthReceipt = () => {
    const acceptance = options.projectSetupOperation?.operationAcceptance;
    if (acceptance?.actionId === 'session.spawn_new') {
      acceptance.accept({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId });
    }
  };
  // The requester needs the durable ID to publish the installation's exact grants.
  if (restrictedBirth && creationOutcome) offerBirthReceipt();
  await postCommitPreparation;

  const witness = createdHere && !restrictedBirth ? created.launchWitness : undefined;
  const selectedTeamModel = options.modelSelection?.v === 2 && options.modelSelection.ref.source === 'team_resource'
    ? options.modelSelection.ref
    : undefined;
  const requestedTeamResourceId = selectedTeamModel?.resourceId
    ?? findAssignedProviderModelCredentialBinding(options.teamCredentialBindings)?.resourceId;
  if (!creationOutcome || (createdHere && !restrictedBirth && !witness)) {
    return { ok: false, result: requestedTeamResourceId
      ? projectSpawnValidationFailure('team_credential_provider_binding_unavailable')
      : projectDaemonSpawnUnavailable('daemon_invalid_response', 'The Home did not return the committed Session launch witness.') };
  }
  const attach = witness
    ? await buildExistingSessionAttachContext({
        ...witness, credentials: input.credentials,
      })
    : await resolveExistingSessionAttachContext({
        token: input.credentials.token, sessionId, credentials: input.credentials, signal,
      });
  const acceptedTeamModel = attach.ok ? attach.attachPayload.snapshot?.acceptedTeamCredentialBinding : null;
  const missingTeamModelWitness = requestedTeamResourceId !== undefined
    && (acceptedTeamModel?.slot.kind !== 'provider_model' || acceptedTeamModel.resourceId === null
      || (createdHere && acceptedTeamModel.resourceId !== requestedTeamResourceId));
  if (!attach.ok || missingTeamModelWitness) {
    return { ok: false, result: !attach.ok ? mapExistingSessionAttachFailureToSpawnError(attach) : projectSpawnValidationFailure('team_credential_provider_binding_unavailable') };
  }

  // Keep Account spawn custody through the exact first native install before
  // acceptance may retire the ingress or launch Agent work.
  let releaseNativeBindingOnLaunchFailure: (() => Promise<void>) | undefined;
  if (acceptedTeamModel?.resourceId && acceptedTeamModel.deliveryMode === 'vendor-native') {
    if (!input.prepareNativeTeamCredentialBinding) throw new SessionTeamCredentialLaunchUnavailableError();
    releaseNativeBindingOnLaunchFailure = await input.prepareNativeTeamCredentialBinding({ sessionId: created.id, created: createdHere, binding: acceptedTeamModel });
  }

  // The same operation continues launch, native open and original-input admission.
  // Only its individually opted-in observers can receive this committed proof.
  if (!restrictedBirth) offerBirthReceipt();

  const rejoined = !createdHere;
  const attached = attach.attachPayload.snapshot;
  const rawSession = witness?.rawSession;
  const committedLaunchTuple = witness?.accountEncryptionCurrentness && rawSession
    ? {
      accountEncryptionCurrentness: witness.accountEncryptionCurrentness,
      ownerReadAuthority: witness.ownerReadAuthority,
      rawSession: {
        id: rawSession.id,
        metadata: rawSession.metadata,
        metadataLayoutVersion: rawSession.metadataLayoutVersion,
        metadataVersion: rawSession.metadataVersion,
        ownerMetadata: rawSession.ownerMetadata,
        agentState: rawSession.agentState,
        agentStateVersion: rawSession.agentStateVersion,
        encryptionMode: rawSession.encryptionMode,
        dataEncryptionKey: rawSession.dataEncryptionKey,
        displayProjectionV1: rawSession.displayProjectionV1,
        effectiveAccess: rawSession.effectiveAccess,
        share: rawSession.share,
      },
    }
    : undefined;
  const openedBirthMetadata: OpenedBirthOwnerMetadata | undefined =
    witness?.openedBirth && typeof witness.rawSession.metadata === 'string'
      && attached?.ownerMetadata && attached.ownerMetadataEnvelope
      ? {
          accountEncryptionMode: witness.accountEncryptionMode,
          sharedMetadataCiphertext: witness.rawSession.metadata,
          sessionKeyEnvelope: witness.rawSession.dataEncryptionKey ?? null,
          ownerMetadata: attached.ownerMetadata,
          ownerMetadataEnvelope: attached.ownerMetadataEnvelope,
        }
      : undefined;
  // A rejoined Session keeps the identity its first launch persisted; without
  // one, the existing-Session identity owner repairs or refuses it.
  const identity = rejoined
    ? readConnectedServiceMaterializationIdentityFromMetadata(created.metadata)
    : mintedIdentity;
  const {
    connectedServiceMaterializationIdentityV1: _requestedIdentity,
    ...optionsWithoutIdentity
  } = options;
  return {
    ok: true,
    session: {
      ...(releaseNativeBindingOnLaunchFailure ? { releaseNativeBindingOnLaunchFailure } : {}),
      sessionId,
      created: createdHere,
      ...(createdHere && created.machineAccessBindingCommittedFor
        ? { machineAccessBindingCommittedFor: created.machineAccessBindingCommittedFor } : {}),
      sessionCreationOutcome: creationOutcome,
      attachPayload: attached ? {
        ...attach.attachPayload,
        snapshot: {
          ...attached,
          sessionCreationOutcome: creationOutcome,
          ...(committedLaunchTuple ? { committedLaunchTuple } : {}),
        },
      } : attach.attachPayload,
      ...(openedBirthMetadata ? { openedBirthMetadata } : {}),
      options: {
        ...optionsWithoutIdentity,
        existingSessionId: sessionId,
        ...(identity ? { connectedServiceMaterializationIdentityV1: identity } : {}),
        attachMetadataIdentityPolicy: options.attachMetadataIdentityPolicy ?? 'replace_with_runtime_identity',
      },
    },
  };
}

/** Launch options for the runner attaching to a committed Session. */
export function withoutFreshSessionCreationFields(options: SpawnSessionOptions): SpawnSessionOptions {
  const {
    initialAccess: _initialAccess,
    initialTriggers: _initialTriggers,
    preparedFinalSessionId: _preparedFinalSessionId,
    initialTitle: _initialTitle,
    authoringOrigin: _authoringOrigin,
    identity: _initialIdentity,
    memoryEnabled: _initialMemoryEnabled,
    approvalProfileId: _initialApprovalProfileId,
    approvalProfileTeamOrGroupDerived: _initialApprovalProfileTeamOrGroupDerived,
    promptStack: _initialPromptStack,
    manager: _manager,
    initialSessionRolesV1: _initialSessionRolesV1,
    multiProviderPoolLaunchAdmission: _multiProviderPoolLaunchAdmission,
    originKind: _originKind,
    originSessionId: _originSessionId,
    originRunId: _originRunId,
    discussionParticipant: _discussionParticipant,
    discussionParticipantLaunch: _discussionParticipantLaunch,
    workDepth: _workDepth,
    primaryTeamId: _primaryTeamId,
    teamCredentialBindings: _teamCredentialBindings,
    creationAuthorization: _creationAuthorization,
    spawnActionContext: _spawnActionContext,
    ...attachOptions
  } = options;
  return attachOptions;
}
