import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import type { StoredCredentials } from '@/persistence';

import { isPlainMachineDataKeyMarker, resolvePublishedMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import type { ExpectedRunnerMachineContentKeyBindingV1 } from '@happier-dev/protocol';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { admitCliMachineRowPlainMode } from '@/api/client/accountModeAdmission';
import { openPredecessorResourceDataKeyEnvelope, openResourceDataKeyEnvelope, type ResourceDataKeyHistory } from '../encryption/resourceDataKey';
import {
  createMachineContentCodec,
  type MachineContentCodec,
  type MachineContentEncryptionContext,
} from './machineStoredContent';

export class MachineContentKeyUnavailableError extends Error {
  readonly code = 'machine_content_key_unavailable' as const;
  readonly ok = false;
  readonly errorCode = this.code;
  get error(): string { return this.message; }

  constructor(readonly machineId: string) {
    super(`Machine ${machineId} published a data encryption key this account cannot open`);
    this.name = 'MachineContentKeyUnavailableError';
  }
}

type PublishedMachineContentInput = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  publishedDataEncryptionKey: unknown;
  expectedAccountMode: 'plain' | 'e2ee' | 'unknown';
  access?: unknown;
  machineKind?: 'persistent' | 'ephemeral_session_runner';
  installationId?: string | null;
  runnerContentKeyBinding?: unknown;
  /** Optional explicit viewer Account identity for admitted PAT projections without a JWT bearer. */
  viewerAccountId?: string;
  /** Independently trusted Home/Account/Machine scope, never a published field. */
  expectedRunnerMachineContentKeyBinding?: ExpectedRunnerMachineContentKeyBindingScope;
  /** The operation's recovery history, for a Machine registered before a recovery-key replacement. */
  history?: ResourceDataKeyHistory;
}>;

export type ExpectedRunnerMachineContentKeyBindingScope = Pick<
  ExpectedRunnerMachineContentKeyBindingV1,
  'homeServerIdentityId' | 'creatorAccountId' | 'machineId'
>;

/**
 * The scope a daemon reader independently trusts for a Runner Machine key.
 *
 * Every credential kind that holds Account E2EE material qualifies: the
 * verifier identity itself is recovered from the creator-sealed fact on the
 * published binding, not derived from the credential, so a DataKey daemon
 * reaches the same proof a recovery-secret daemon does. A token-only daemon
 * holds no Account material and stays fail-closed.
 */
export function resolveExpectedRunnerMachineContentKeyBindingScope(params: Readonly<{
  credentials: StoredCredentials;
  homeServerIdentityId: string;
  machineId: string;
}>): ExpectedRunnerMachineContentKeyBindingScope | null {
  const homeServerIdentityId = params.homeServerIdentityId.trim();
  const machineId = params.machineId.trim();
  const accountId = readAccountIdFromToken(params.credentials.token);
  if (
    !homeServerIdentityId
    || !machineId
    || !accountId
    || !params.credentials.encryption
  ) return null;
  return {
    homeServerIdentityId,
    creatorAccountId: accountId,
    machineId,
  };
}

/**
 * A present Machine envelope names its content key. Account material only opens
 * that envelope; neither failed opening nor malformed presence permits fallback.
 * Genuine null/absence retains the released credential-specific Machine reader.
 */
export async function resolvePublishedMachineEncryptionContext(
  params: PublishedMachineContentInput,
): Promise<MachineContentEncryptionContext> {
  const published = params.publishedDataEncryptionKey;
  if (params.expectedAccountMode === 'unknown') {
    throw new MachineContentKeyUnavailableError(params.machineId);
  }
  const encryption = params.credentials.encryption;
  const accountScopedMaterial = params.expectedRunnerMachineContentKeyBinding
    ? resolveCliAccountScopedCryptoMaterial(params.credentials) : null;
  const sealed = typeof published === 'string' && !isPlainMachineDataKeyMarker(published) && encryption ? published : null;
  const currentDataEncryptionKey = sealed
    ? await openResourceDataKeyEnvelope({ credentials: params.credentials, dataEncryptionKey: sealed, purpose: 'machine',
      openAtRoot: params.history?.openAtRoot }) : null;
  const historicalDataEncryptionKey = sealed && !currentDataEncryptionKey
    ? await openPredecessorResourceDataKeyEnvelope({ credentials: params.credentials, dataEncryptionKey: sealed,
      purpose: 'machine', history: params.history }) : null;
  const openedDataEncryptionKey = currentDataEncryptionKey ?? historicalDataEncryptionKey;
  const viewerAccountId = params.viewerAccountId ?? readAccountIdFromToken(params.credentials.token) ?? undefined;
  const resolution = await resolvePublishedMachineDataEncryptionKeyV1({
    machine: {
      id: params.machineId,
      kind: params.machineKind,
      installationId: params.installationId,
      dataEncryptionKey: published,
      access: params.access,
      runnerContentKeyBinding: params.runnerContentKeyBinding,
    },
    openedDataEncryptionKey,
    expectedAccountMode: params.expectedAccountMode,
    viewerAccountId,
    // The verifier identity is the creator's activation signing key, recovered
    // from the creator-sealed fact on the published binding. A daemon holds no
    // creator device custody, so Account material is the whole trust input.
    ...(params.expectedRunnerMachineContentKeyBinding && accountScopedMaterial
      ? {
          expectedRunnerBinding: {
            ...params.expectedRunnerMachineContentKeyBinding,
            accountScopedMaterial,
          },
        }
      : {}),
  });
  if (resolution.status === 'plain') {
    admitCliMachineRowPlainMode({ access: params.access, credentials: params.credentials, viewerAccountId });
    return { encryptionMode: 'plain' };
  }
  if (resolution.status === 'legacy' && encryption && encryption.type !== 'rotatedContent'
    && (encryption.type === 'dataKey' || !encryption.recoveryLocator)) {
    return encryption.type === 'legacy'
      ? { encryptionMode: 'e2ee', encryptionKey: encryption.secret, encryptionVariant: 'legacy' }
      : { encryptionMode: 'e2ee', encryptionKey: encryption.machineKey, encryptionVariant: 'dataKey' };
  }
  if (resolution.status === 'e2ee') {
    return {
      encryptionMode: 'e2ee',
      encryptionKey: resolution.dataKey,
      encryptionVariant: 'dataKey',
      ...(historicalDataEncryptionKey ? { historical: true as const } : {}),
    };
  }
  throw new MachineContentKeyUnavailableError(params.machineId);
}

export async function resolvePublishedMachineContentCodec(params: PublishedMachineContentInput): Promise<MachineContentCodec> {
  return createMachineContentCodec(await resolvePublishedMachineEncryptionContext(params));
}
