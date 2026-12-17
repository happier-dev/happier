import { resolveCliAccountScopedPredecessorMaterial } from '@/auth/accountScopedCryptoMaterial';
import type { StoredCredentials } from '@/persistence';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { XWingDraft11Kem, XWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { withResourceContentRoot } from '@/api/encryption/resourceDataKey';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { ConnectedServiceAccountEncryptionMode } from '@/api/client/connectedServiceCredentialApi';
import { computeTeamCredentialSourceMemberKeyV1, materializeTeamCredentialDirectMaterialV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import type { TeamCredentialDirectMaterialExpected, TeamCredentialDirectMaterialPayloadV1, TeamCredentialDirectMaterialStoredV1, TeamCredentialDirectMaterialOpenRequestV1, TeamCredentialDirectMaterialMineResponseV1, TeamCredentialErrorCodeV1 } from '@happier-dev/protocol/teams';
import {
  type TeamCredentialOperationRequestHeaders,
  fetchTeamCredentialDirectMaterial,
  TeamCredentialDirectMaterialHttpContractError,
  TeamCredentialDirectMaterialHttpTransportError,
} from './teamCredentialDirectMaterialHttp';

export type TeamCredentialDirectMaterialUnavailableReason =
  | 'preparing'
  | 'source_changed'
  | 'recipient_binding_changed'
  | 'access_removed'
  | 'disabled'
  | 'temporarily_unavailable'
  | 'unsupported_direct_source'
  | 'invalid_material'
  | 'resource_corrupt';

export type TeamCredentialDirectMaterialOperationFailure = Readonly<{
  error: TeamCredentialErrorCodeV1;
}>;

/** Secret-free carrier for a canonical Team resource operation refusal. */
export class TeamCredentialDirectMaterialOperationError extends Error {
  readonly code: TeamCredentialErrorCodeV1;
  readonly failureCause?: ActionFailureCauseV1;

  constructor(error: TeamCredentialDirectMaterialOperationFailure, cause?: unknown) {
    super(error.error);
    this.name = 'TeamCredentialDirectMaterialOperationError';
    this.code = error.error;
    if (cause !== undefined) this.failureCause = projectActionFailureCauseV1(cause);
  }
}

type RecipientEncryptionMaterial =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{ mode: 'e2ee'; secretKeyOrSeed: Uint8Array }>
  | Readonly<{ mode: 'e2ee'; other: Readonly<{ recipient: XWingDraft11Recipient; kem: XWingDraft11Kem }> }>
  | Readonly<{ mode: 'e2ee_unavailable' }>;

type AdmittedResource = NonNullable<Extract<TeamCredentialDirectMaterialMineResponseV1, { status: 'ready' }>['admittedResource']>;

type CurrentMaterialRead =
  | Readonly<{
      ok: true;
      recipientMode: 'plain' | 'e2ee';
      stored: TeamCredentialDirectMaterialStoredV1;
      expected: TeamCredentialDirectMaterialExpected;
      admittedResource?: AdmittedResource;
    }>
  | Readonly<{ ok: false; reason: TeamCredentialDirectMaterialUnavailableReason }>
  | Readonly<{ ok: false; operationError: TeamCredentialDirectMaterialOperationFailure }>;

export type TeamCredentialDirectMaterialClient = Readonly<{
  open(input: TeamCredentialDirectMaterialOpenRequestV1 & Readonly<{
    teamId?: string;
    signal?: AbortSignal;
    resolvePlatformOperationRequestHeaders?: TeamCredentialOperationRequestHeaders;
  }>): Promise<
    | Readonly<{ ok: true; payload: TeamCredentialDirectMaterialPayloadV1; admittedResource?: AdmittedResource }>
    | Readonly<{ ok: false; reason: TeamCredentialDirectMaterialUnavailableReason }>
    | Readonly<{ ok: false; operationError: TeamCredentialDirectMaterialOperationFailure }>
  >;
}>;

/**
 * The direct material client is the sole recipient opener. Its fetch owner
 * derives expected bindings from current server authority and its encryption
 * owner derives Account mode/key material; public callers author neither.
 */
export function createTeamCredentialDirectMaterialClient(dependencies: Readonly<{
  fetchCurrent(input: TeamCredentialDirectMaterialOpenRequestV1 & Readonly<{
    teamId?: string;
    signal?: AbortSignal;
    resolvePlatformOperationRequestHeaders?: TeamCredentialOperationRequestHeaders;
  }>): Promise<CurrentMaterialRead>;
  readRecipientEncryptionMaterial(signal?: AbortSignal, format?: TeamCredentialDirectMaterialStoredV1['t']): Promise<RecipientEncryptionMaterial>;
}>): TeamCredentialDirectMaterialClient {
  return Object.freeze({
    async open(input) {
      input.signal?.throwIfAborted();
      const current = await dependencies.fetchCurrent(input);
      input.signal?.throwIfAborted();
      if (!current.ok) return current;
      if (
        current.expected.resourceId !== input.resourceId
        || (input.teamId !== undefined && current.expected.teamId !== input.teamId)
      ) {
        return { ok: false, reason: 'source_changed' };
      }
      const recipient = await dependencies.readRecipientEncryptionMaterial(input.signal, current.stored.t);
      const other = 'other' in recipient ? recipient.other : undefined;
      let payload;
      try {
        input.signal?.throwIfAborted();
        if (recipient.mode === 'e2ee_unavailable' || recipient.mode !== current.recipientMode) {
          return { ok: false, reason: 'recipient_binding_changed' };
        }
        payload = materializeTeamCredentialDirectMaterialV1({
          stored: current.stored,
          recipientMode: recipient.mode,
          expected: current.expected,
          ...('secretKeyOrSeed' in recipient ? { recipientSecretKeyOrSeed: recipient.secretKeyOrSeed } : {}),
          ...(other ? { other } : {}),
        });
      } finally {
        other?.recipient.secretKey.fill(0);
      }
      if (!payload) return { ok: false, reason: 'invalid_material' };
      if (computeTeamCredentialSourceMemberKeyV1(payload.sourceMember) !== current.expected.sourceMemberKey) {
        return { ok: false, reason: 'invalid_material' };
      }
      if (current.admittedResource && current.admittedResource.teamId !== payload.teamId) {
        return { ok: false, reason: 'invalid_material' };
      }
      return {
        ok: true,
        payload,
        ...(current.admittedResource ? { admittedResource: current.admittedResource } : {}),
      };
    },
  });
}

/** Authenticated HTTP adapter for the one canonical recipient opener. */
export function createHttpTeamCredentialDirectMaterialClient(params: Readonly<{
  token: string;
  teamId?: string;
  serverUrl?: string;
  resolvePlatformOperationRequestHeaders?: Parameters<typeof fetchTeamCredentialDirectMaterial>[0]['resolvePlatformOperationRequestHeaders'];
  readRecipientEncryptionMaterial(signal?: AbortSignal, format?: TeamCredentialDirectMaterialStoredV1['t']): Promise<RecipientEncryptionMaterial>;
}>): TeamCredentialDirectMaterialClient {
  return createTeamCredentialDirectMaterialClient({
    readRecipientEncryptionMaterial: params.readRecipientEncryptionMaterial,
    async fetchCurrent(input) {
      const teamId = input.teamId ?? params.teamId;
      if (!teamId) return { ok: false, reason: 'access_removed' };
      try {
        const result = await fetchTeamCredentialDirectMaterial({
          token: params.token,
          resolvePlatformOperationRequestHeaders: input.resolvePlatformOperationRequestHeaders ?? params.resolvePlatformOperationRequestHeaders,
          teamId,
          resourceId: input.resourceId,
          request: {
            consumer: input.consumer,
            resourceId: input.resourceId,
            ...('sourceMemberKey' in input
              ? { slot: input.slot, sourceMemberKey: input.sourceMemberKey }
              : { slot: input.slot, disclosedMember: input.disclosedMember }),
          },
          ...(params.serverUrl ? { serverUrl: params.serverUrl } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
        input.signal?.throwIfAborted();
        if (result.status === 'operation_error') {
          return { ok: false, operationError: result.error };
        }
        return result.status === 'ready'
          ? {
              ok: true, recipientMode: result.recipientMode, stored: result.stored, expected: result.expected,
              ...(result.admittedResource ? { admittedResource: result.admittedResource } : {}),
            }
          : { ok: false, reason: result.reason };
      } catch (error) {
        input.signal?.throwIfAborted();
        if (error instanceof TeamCredentialDirectMaterialHttpTransportError) {
          return { ok: false, reason: 'temporarily_unavailable' };
        }
        if (error instanceof TeamCredentialDirectMaterialHttpContractError) {
          return { ok: false, reason: 'resource_corrupt' };
        }
        throw error;
      }
    },
  });
}

/** Requester composition shared by purpose services and retained operation material. */
export function createRequesterTeamCredentialDirectMaterialClient(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  resolvePlatformOperationRequestHeaders?: Parameters<typeof fetchTeamCredentialDirectMaterial>[0]['resolvePlatformOperationRequestHeaders'];
  readAccountEncryptionMode(signal?: AbortSignal): Promise<ConnectedServiceAccountEncryptionMode>;
}>): TeamCredentialDirectMaterialClient {
  return createHttpTeamCredentialDirectMaterialClient({ token: input.credentials.token,
    get serverUrl() { return input.serverHttpBaseUrl; },
    resolvePlatformOperationRequestHeaders: input.resolvePlatformOperationRequestHeaders,
    readRecipientEncryptionMaterial: async (signal, format) => {
      const mode = await input.readAccountEncryptionMode(signal);
      if (mode === 'plain') return { mode: 'plain' };
      if (mode !== 'e2ee') return { mode: 'e2ee_unavailable' };
      const encryption = input.credentials.encryption;
      if (!encryption) return { mode: 'e2ee_unavailable' };
      if (format === 'encrypted-other') {
        let seed: Uint8Array;
        try {
          seed = withResourceContentRoot(encryption, deriveAccountXWingSeedV1);
        } catch (error) {
          if (error instanceof PairingContentRelinkRequiredError) return { mode: 'e2ee_unavailable' };
          throw error;
        }
        try {
          const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
          const kem = await loadXWingDraft11();
          return { mode: 'e2ee', other: { recipient: await createXWingDraft11Recipient(seed), kem } };
        } finally {
          seed.fill(0);
        }
      }
      const predecessor = resolveCliAccountScopedPredecessorMaterial(input.credentials);
      return predecessor
        ? { mode: 'e2ee', secretKeyOrSeed: resolveAccountContentSecretKey(predecessor) }
        : { mode: 'e2ee_unavailable' };
    },
  });
}
