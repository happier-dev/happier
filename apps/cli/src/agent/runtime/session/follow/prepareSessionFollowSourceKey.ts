import { randomBytes } from 'node:crypto';
import { createSessionDataKeyCipher, encodeBase64 } from '@/api/encryption';
import {
  SessionFollowSourceKeyPrepareResponseV1Schema,
  buildSessionFollowSourceKeyPrepareRequestV1,
  prepareSessionFollowGuestSourceKeyV1,
  resolveSessionFollowSourceKeyPreparationFailureV1,
  type SessionFollowGuestSourceKeyRequestV1,
} from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import type { SessionFollowSourceKeyPreparationResultV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import type { StoredCredentials } from '@/persistence';
import { callExactMachineRpc, MachineRpcMachineKindMismatchError } from '@/session/transport/rpc/machineRpc';
import { resolveExpectedRunnerMachineContentKeyBindingScope } from '@/api/machine/machineDataEncryptionKey';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import type { ExternalActionMachineRequestSigningKey } from '@/api/externalActionExecutionAuthorization';

/**
 * Prepares one source Session DEK for the exact destination Machine. Home
 * admits the source and destination tuple for both the Runner RPC and guest
 * installation envelope.
 */
export async function prepareSessionFollowSourceKey(input: Readonly<{
  credentials: StoredCredentials;
  homeServerIdentityId: string;
  machineId: string;
  sourceSessionId: string;
  destinationSessionId: string;
  localInputId?: string;
  sourceDataEncryptionKey: Uint8Array | null;
  serverUrl?: string;
  signal?: AbortSignal;
  guest?: Readonly<{
    requesterAccountId: string;
    relation: 'follower' | 'manager';
    sourceDataKey: Uint8Array | null;
    openDestinationDataKey: () => Promise<Uint8Array | null>;
    request: (request: SessionFollowGuestSourceKeyRequestV1) => Promise<unknown>;
  }>;
  externalAction?: Readonly<{
    context: ActionExecutorContext;
    effectActionId: string;
    installationId: string;
    privateKey: ExternalActionMachineRequestSigningKey;
  }>;
}>): Promise<SessionFollowSourceKeyPreparationResultV1> {
  const material = input.sourceDataEncryptionKey ? buildSessionFollowSourceKeyPrepareRequestV1({
    sourceSessionId: input.sourceSessionId,
    destinationSessionId: input.destinationSessionId,
    ...(input.localInputId !== undefined ? { localInputId: input.localInputId } : {}),
    sourceDataEncryptionKeyBase64: encodeBase64(input.sourceDataEncryptionKey),
  }) : null;
  const sourceKeyUnavailable = new Error('Standalone source Session key is unavailable');
  const expectedRunnerMachineContentKeyBinding = resolveExpectedRunnerMachineContentKeyBindingScope({
    credentials: input.credentials,
    homeServerIdentityId: input.homeServerIdentityId,
    machineId: input.machineId,
  });
  try {
    // Unlike apps/ui/sources/components/sessions/follow/prepareSessionFollowSourceKey.ts, CLI has no Machine store: exact transport admission precedes deferred key requirements.
    const response = await callExactMachineRpc({
      credentials: input.credentials,
      machineId: input.machineId,
      method: RPC_METHODS.DAEMON_SESSION_FOLLOW_SOURCE_KEY_PREPARE,
      ...(material ?? { prepareRequest: () => { throw sourceKeyUnavailable; } }),
      expectedEncryptionMode: 'e2ee',
      ...(expectedRunnerMachineContentKeyBinding
        ? { expectedRunnerMachineContentKeyBinding }
        : {}),
      requireCurrentMachine: true,
      requiredMachineKind: 'ephemeral_session_runner',
      ...(input.externalAction ? { externalAction: input.externalAction } : {}),
      ...(input.serverUrl ? { serverUrl: input.serverUrl } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!SessionFollowSourceKeyPrepareResponseV1Schema.safeParse(response).success) {
      return { kind: 'waiting', reason: 'runner_unreachable', cause: 'machine_rpc_invalid_response' };
    }
    return { kind: 'prepared' };
  } catch (error) {
    if (error === sourceKeyUnavailable) return { kind: 'waiting', reason: 'source_key_unavailable', cause: 'source_key_unavailable' };
    const guest = input.guest;
    if (guest && error instanceof MachineRpcMachineKindMismatchError
      && error.persistentCustodianAccountId && error.persistentCustodianAccountId !== guest.requesterAccountId) {
      return await prepareSessionFollowGuestSourceKeyV1({
        sourceSessionId: input.sourceSessionId,
        destinationSessionId: input.destinationSessionId,
        sourceDataKey: guest.sourceDataKey,
        openDestinationDataKey: guest.openDestinationDataKey,
        createSessionCipher: createSessionDataKeyCipher,
        relation: guest.relation,
        requesterAccountId: guest.requesterAccountId,
        homeId: input.homeServerIdentityId,
        machineId: input.machineId,
        request: guest.request,
        randomBytes,
      });
    }
    // One classification for both DEK-sending hosts; the UI leaf calls the same
    // Protocol owner after its own store-backed pre-checks.
    return resolveSessionFollowSourceKeyPreparationFailureV1(error);
  }
}
