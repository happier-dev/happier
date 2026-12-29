import { resolveCliAccountScopedPredecessorMaterial } from '@/auth/accountScopedCryptoMaterial';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { withResourceContentRoot } from '@/api/encryption/resourceDataKey';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { ConnectedServiceAccountEncryptionMode } from '@/api/client/connectedServiceCredentialApi';
import {
  createTeamCredentialDirectMaterialClient,
  type TeamCredentialDirectMaterialOpener,
  type TeamCredentialDirectMaterialRecipientEncryption,
} from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import type { TeamCredentialDirectMaterialStoredV1 } from '@happier-dev/protocol/teams';
import {
  type TeamCredentialOperationRequestHeaders,
  fetchTeamCredentialDirectMaterial,
  TeamCredentialDirectMaterialHttpContractError,
  TeamCredentialDirectMaterialHttpTransportError,
} from './teamCredentialDirectMaterialHttp';

/** The daemon's specialisation of the one protocol opener: its fetch may carry platform-operation headers. */
type DaemonOpenOptions = Readonly<{ resolvePlatformOperationRequestHeaders?: TeamCredentialOperationRequestHeaders }>;
export type TeamCredentialDirectMaterialClient = TeamCredentialDirectMaterialOpener<DaemonOpenOptions>;

/** Authenticated HTTP adapter for the one canonical recipient opener. */
export function createHttpTeamCredentialDirectMaterialClient(params: Readonly<{
  token: string;
  teamId?: string | null;
  serverUrl?: string;
  resolvePlatformOperationRequestHeaders?: TeamCredentialOperationRequestHeaders;
  resolveSessionRequestHeaders?: TeamCredentialOperationRequestHeaders;
  readRecipientEncryptionMaterial(signal?: AbortSignal, format?: TeamCredentialDirectMaterialStoredV1['t']): Promise<TeamCredentialDirectMaterialRecipientEncryption>;
}>): TeamCredentialDirectMaterialClient {
  return createTeamCredentialDirectMaterialClient<DaemonOpenOptions>({
    readRecipientEncryptionMaterial: params.readRecipientEncryptionMaterial,
    async fetchCurrent(input) {
      const teamId = input.teamId === undefined ? params.teamId : input.teamId;
      if (teamId === undefined) {
        throw new PluginError({
          code: 'plugin_connected_account_direct_team_route_missing',
          message: 'The Team route for this shared Connected Account is missing',
        });
      }
      try {
        const result = await fetchTeamCredentialDirectMaterial({
          token: params.token,
          resolveSessionRequestHeaders: params.resolveSessionRequestHeaders,
          resolvePlatformOperationRequestHeaders: input.resolvePlatformOperationRequestHeaders ?? params.resolvePlatformOperationRequestHeaders,
          teamId,
          resourceId: input.resourceId,
          request: {
            consumer: input.consumer,
            resourceId: input.resourceId,
            ...('disclosedMember' in input
              ? { slot: input.slot, disclosedMember: input.disclosedMember,
                  ...(input.requesterRunStart ? { requesterRunStart: input.requesterRunStart } : {}) }
              : { slot: input.slot, sourceMemberKey: input.sourceMemberKey }),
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
  resolvePlatformOperationRequestHeaders?: TeamCredentialOperationRequestHeaders;
  resolveSessionRequestHeaders?: TeamCredentialOperationRequestHeaders;
  readAccountEncryptionMode(signal?: AbortSignal): Promise<ConnectedServiceAccountEncryptionMode>;
}>): TeamCredentialDirectMaterialClient {
  return createHttpTeamCredentialDirectMaterialClient({ token: input.credentials.token,
    get serverUrl() { return input.serverHttpBaseUrl; },
    resolvePlatformOperationRequestHeaders: input.resolvePlatformOperationRequestHeaders,
    resolveSessionRequestHeaders: input.resolveSessionRequestHeaders,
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
