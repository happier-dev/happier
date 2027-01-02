import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import tweetnacl from 'tweetnacl';

import { sealSavedSecretResourceRecipientEnvelopesV1, type AccountResourceSealActorV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { resolveCliAccountScopedPredecessorMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAuthenticatedHomeServerIdentityId } from '@/features/authenticatedHomeServerIdentity';
import { openResourceDataKey, ResourceDataKeyUnavailableError, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import {
  admitPrivateLabelRecipientsV1,
  openPrivateLabelV1,
  sealPrivateLabelV1,
  type PrivateLabelBindingV1,
  type PrivateLabelReadV1,
  type PrivateLabelReadPolicyV1,
  type PrivateLabelStoredV1,
} from '@happier-dev/protocol/crypto/privateLabelV1';
import {
  PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
  PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
  PrivateLabelRecipientCensusRequestV1Schema,
  PrivateLabelRecipientCensusResponseV1Schema,
  type PrivateLabelRecipientCensusOwnerV1,
  type PrivateLabelRecipientCensusResponseV1,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import {
  MachinePoolPrivateViewV1Schema,
  MachinePoolViewV1Schema,
  type MachinePoolPrivateViewV1,
  type MachinePoolViewV1,
} from '@happier-dev/protocol/machines/pools/v1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import axios, { accountServiceCredentialAxios } from '@/api/client/credentialAxios';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import type { AccountEncryptionCredentials, StoredCredentials } from '@/persistence';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';

type PrivateLabelCredentials = Pick<StoredCredentials, 'encryption'> & Readonly<{ token?: string }>;

export class CliPrivateLabelError extends Error {
  readonly code = 'private_label_unavailable' as const;

  constructor() {
    super('The Account private-label recipient material is unavailable.');
  }
}

type PrepareCliPrivateLabelInput = Readonly<{
  endpoint: string;
  token: string;
  accountId: string;
  readXWingPublicKey?: AccountResourceSealActorV1['readXWingPublicKey'];
  homeId?: string | null;
  /** The caller's already-admitted persisted Account mode. */
  accountMode: PrivateLabelRecipientCensusResponseV1['contentEncryptionMode'];
  /** The credential-specific Account transport that authorizes this census. */
  recipientCensusPath: string;
  certificateScope?: 'accountService';
  owner?: PrivateLabelRecipientCensusOwnerV1;
  authorizationHeaders?: Readonly<Record<string, string>>;
  binding: PrivateLabelBindingV1;
  value: string;
  signal?: AbortSignal;
}>;

type OpenCliPrivateLabelInput = Readonly<{
  binding: PrivateLabelBindingV1;
  /** The Home projects only this reader's envelope before the CLI opens it. */
  label: PrivateLabelReadV1 | null | undefined;
  /** The owner-established policy; protocol admits the stored arm. */
  readPolicy: PrivateLabelReadPolicyV1;
  /** The persisted author mode, represented by the stored label, decides whether this is needed. */
  accountKey?: Uint8Array;
}>;

/** Returns an independently owned key copy so the caller can retire it after opening labels. */
export function deriveCliPrivateLabelAccountKey(
  encryption: AccountEncryptionCredentials | null | undefined,
): Uint8Array | null {
  const material = encryption && resolveCliAccountScopedPredecessorMaterial({ encryption });
  if (!material) return null;
  const source = material.type === 'legacy' ? material.secret : material.machineKey;
  return source.byteLength === tweetnacl.box.secretKeyLength ? resolveAccountContentSecretKey(material) : null;
}

function censusUrl(endpoint: string, recipientCensusPath: string): string {
  return `${endpoint.replace(/\/+$/u, '')}${recipientCensusPath}`;
}

export async function requestCliPrivateLabelRecipientCensus(params: Readonly<{
  endpoint: string;
  token: string;
  owner: PrivateLabelRecipientCensusOwnerV1;
  recipientCensusPath: string;
  certificateScope?: 'accountService';
  authorizationHeaders?: Readonly<Record<string, string>>;
  signal?: AbortSignal;
}>) {
  const request = PrivateLabelRecipientCensusRequestV1Schema.safeParse({ owner: params.owner });
  if (!request.success) throw new CliPrivateLabelError();

  let response;
  try {
    const client = params.certificateScope === 'accountService' ? accountServiceCredentialAxios : axios;
    response = await client.post<unknown>(censusUrl(params.endpoint, params.recipientCensusPath), request.data, {
      ...(params.certificateScope === 'accountService' ? { baseURL: params.endpoint } : {}),
      headers: {
        ...(params.authorizationHeaders ?? { Authorization: `Bearer ${params.token}` }),
        'Content-Type': 'application/json',
      },
      validateStatus: () => true,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  } catch (error) {
    if (error instanceof SignedHomeAuthorizationHttpError || error instanceof HomeClientCertificateUnavailableError) throw error;
    throw new CliPrivateLabelError();
  }
  const census = PrivateLabelRecipientCensusResponseV1Schema.safeParse(response.data);
  if (response.status < 200 || response.status >= 300 || !census.success) throw new CliPrivateLabelError();
  return census.data;
}

/**
 * Seals a CLI-owned label using the caller's admitted Account mode and a
 * credential-specific Saved Secret recipient census. The server remains the
 * recipient authority, but its census must not select the content mode.
 */
export async function prepareCliPrivateLabel(input: PrepareCliPrivateLabelInput): Promise<PrivateLabelStoredV1> {
  const labels = await prepareCliPrivateLabels({ ...input, owner: input.owner ?? { kind: 'account', accountId: input.accountId },
    labels: [{ binding: input.binding, value: input.value }] });
  return labels[0]!;
}

/** One captured audience prepares all labels belonging to the same semantic effect. */
export async function prepareCliPrivateLabels(input: Omit<PrepareCliPrivateLabelInput, 'binding' | 'value' | 'accountId' | 'owner'> & Readonly<{
  accountId: string | null;
  owner: PrivateLabelRecipientCensusOwnerV1;
  labels: readonly Readonly<{ binding: PrivateLabelBindingV1; value: string }>[];
}>): Promise<PrivateLabelStoredV1[]> {
  const census = await requestCliPrivateLabelRecipientCensus({
    endpoint: input.endpoint,
    token: input.token,
    owner: input.owner,
    recipientCensusPath: input.recipientCensusPath,
    certificateScope: input.certificateScope,
    ...(input.authorizationHeaders ? { authorizationHeaders: input.authorizationHeaders } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  try {
    if (census.contentEncryptionMode !== input.accountMode) throw new CliPrivateLabelError();
    const homeId = input.accountMode === 'e2ee'
      ? input.homeId ?? (input.recipientCensusPath === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH || input.recipientCensusPath === PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH
        ? await readAuthenticatedHomeServerIdentityId({ serverUrl: input.endpoint, token: input.token, signal: input.signal })
        : undefined)
      : undefined;
    const labels: PrivateLabelStoredV1[] = [];
    for (const label of input.labels) {
      if (input.accountMode === 'plain') {
        labels.push(sealPrivateLabelV1({ mode: 'plain', binding: label.binding, value: label.value }));
        continue;
      }
      if (!input.accountId) throw new CliPrivateLabelError();
      const dataKey = tweetnacl.randomBytes(tweetnacl.secretbox.keyLength);
      try {
        const prepared = await sealSavedSecretResourceRecipientEnvelopesV1({
          recipients: census.recipients, homeId, purpose: 'private-label', freshKey: true,
          actor: input.accountId ? { accountId: input.accountId, readXWingPublicKey: input.readXWingPublicKey } : null,
          admits: admitPrivateLabelRecipientsV1(input.owner, input.accountId),
          resourceDataKey: dataKey,
          randomBytes: tweetnacl.randomBytes,
        });
        // A newly generated key has no prior envelopes to retain: every census
        // recipient must receive the one standard Saved Secret envelope.
        if (prepared.length !== census.recipients.length) throw new CliPrivateLabelError();
        labels.push(sealPrivateLabelV1({
          mode: 'e2ee',
          binding: label.binding,
          value: label.value,
          ...(input.owner.kind === 'team' ? { teamId: input.owner.teamId } : {}),
          dataKey,
          recipients: prepared.map((recipient) => ({
            accountId: recipient.recipientAccountId,
            envelope: {
              encryptedDataKey: recipient.encryptedDataKey,
              recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
            },
          })),
          randomBytes: tweetnacl.randomBytes,
        }));
      } finally {
        dataKey.fill(0);
      }
    }
    return labels;
  } catch (error) {
    if (error instanceof CliPrivateLabelError || error instanceof AccountRecipientKeyUnavailableError) throw error;
    throw new CliPrivateLabelError();
  }
}

/** Opens only a reader-projected label; unavailable E2EE material never becomes plaintext. */
export function openCliPrivateLabel(input: OpenCliPrivateLabelInput): string | null {
  const label = input.label;
  if (!label) return null;
  try {
    if (label.content.t === 'plain') {
      return openPrivateLabelV1({ binding: input.binding, label, readPolicy: input.readPolicy });
    }
    if (!label.recipientEnvelope || !input.accountKey) return null;
    const dataKey = openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(label.recipientEnvelope.encryptedDataKey),
      recipientSecretKeyOrSeed: input.accountKey,
    });
    if (!dataKey) return null;
    try {
      return openPrivateLabelV1({ binding: input.binding, label, readPolicy: input.readPolicy, dataKey });
    } finally {
      dataKey.fill(0);
    }
  } catch {
    return null;
  }
}

export async function openCliPrivateLabelForAccount(input: OpenCliPrivateLabelInput & Readonly<{
  credentials?: PrivateLabelCredentials | null;
  encryption?: AccountEncryptionCredentials | null;
  history?: ResourceDataKeyHistory;
}>): Promise<string | null> {
  const { label } = input;
  const encryption = input.credentials ? input.credentials.encryption : input.encryption;
  const envelope = label?.recipientEnvelope?.encryptedDataKey;
  const allowsPredecessors = !input.accountKey
    && (input.readPolicy.kind === 'team-resource' || input.readPolicy.contentEncryptionMode === 'e2ee');
  const history = allowsPredecessors ? input.history : undefined;
  const tag = envelope ? readEncryptedDataKeyEnvelopeV1Base64Tag(envelope) : null;
  if (label?.content.t === 'encrypted' && envelope
    && (history || tag === ENCRYPTED_DATA_KEY_OTHER_TAG || (allowsPredecessors && input.credentials))) {
    try {
      const { dataKey } = await openResourceDataKey({
        mode: 'e2ee', credentials: input.credentials ?? { encryption: encryption ?? null }, dataEncryptionKey: envelope,
        purpose: 'private-label', history,
        ...(allowsPredecessors && input.credentials ? { access: 'owner-read' } : {}),
      });
      if (!dataKey) return null;
      try {
        return openPrivateLabelV1({ ...input, label, dataKey });
      } finally {
        dataKey.fill(0);
      }
    } catch (error) {
      if (history && !(error instanceof ResourceDataKeyUnavailableError || error instanceof PairingContentRelinkRequiredError)) throw error;
      if (tag !== ENCRYPTED_DATA_KEY_LEGACY_TAG) return null;
    }
  }
  const key = input.accountKey ?? (label?.content.t === 'encrypted' ? deriveCliPrivateLabelAccountKey(encryption) : null);
  try {
    return openCliPrivateLabel({ ...input, ...(key ? { accountKey: key } : {}) });
  } finally {
    if (!input.accountKey) key?.fill(0);
  }
}

/**
 * The Pool protocol deliberately separates recipient-scoped wire labels from a
 * rendered view. A missing envelope or unavailable projection makes the whole
 * display view unavailable; callers must not leak ciphertext or invent a name.
 */
export async function openCliMachinePoolPrivateView(input: Readonly<{
  view: MachinePoolPrivateViewV1;
  /** Captured once for this Account-owned resource read; Team pools use their resource policy. */
  accountContentEncryptionMode: 'plain' | 'e2ee';
  accountKey?: Uint8Array;
  encryption?: AccountEncryptionCredentials | null;
  history?: ResourceDataKeyHistory;
}>): Promise<MachinePoolViewV1 | null> {
  const parsed = MachinePoolPrivateViewV1Schema.safeParse(input.view);
  if (!parsed.success) return null;
  const view = parsed.data;
  const readPolicy: PrivateLabelReadPolicyV1 = view.pool.audience?.kind === 'team'
    ? { kind: 'team-resource' }
    : { kind: 'account-owned', contentEncryptionMode: input.accountContentEncryptionMode };
  const open = async (field: 'name' | 'description', projection: typeof view.pool.name): Promise<string | null> => {
    if (projection.kind !== 'available') return null;
    return openCliPrivateLabelForAccount({
      encryption: input.encryption,
      binding: { entity: 'machine_pool', field, id: view.pool.id },
      label: projection.label,
      readPolicy,
      history: input.history,
      ...(input.accountKey ? { accountKey: input.accountKey } : {}),
    });
  };
  const [name, description] = await Promise.all([
    open('name', view.pool.name), view.pool.description === null ? null : open('description', view.pool.description),
  ]);
  if (name === null || description === null && view.pool.description !== null) return null;
  const opened = MachinePoolViewV1Schema.safeParse({
    ...view,
    pool: { ...view.pool, name, description },
  });
  return opened.success ? opened.data : null;
}

/**
 * Opens the complete Pool list before a local reference census consumes a
 * display name. Partial disclosure is unsafe: the census has no ciphertext
 * representation and must report the Pool source unavailable instead.
 */
export async function openCliMachinePoolPrivateViews(input: Readonly<{
  views: readonly MachinePoolPrivateViewV1[];
  accountContentEncryptionMode: 'plain' | 'e2ee';
  accountKey?: Uint8Array;
  encryption?: AccountEncryptionCredentials | null;
  history?: ResourceDataKeyHistory;
}>): Promise<Readonly<{ pools: readonly MachinePoolViewV1[] }> | null> {
  const pools: MachinePoolViewV1[] = [];
  for (const view of input.views) {
    const opened = await openCliMachinePoolPrivateView({
      encryption: input.encryption,
      history: input.history,
      view,
      accountContentEncryptionMode: input.accountContentEncryptionMode,
      ...(input.accountKey ? { accountKey: input.accountKey } : {}),
    });
    if (!opened) return null;
    pools.push(opened);
  }
  return { pools };
}


/** Uses only the host's captured credentials and retires its independent key copy. */
export function createCliPrivateLabelActionOpener(
  credentials: PrivateLabelCredentials | null | undefined,
): NonNullable<ActionExecutorDeps['privateLabelOpen']> {
  return async (request, context) => {
    const signal = request.signal ?? context.signal;
    signal?.throwIfAborted();
    const result = await openCliPrivateLabelForAccount({
      binding: request.binding, label: request.label, readPolicy: request.readPolicy, credentials,
    });
    signal?.throwIfAborted();
    return result;
  };
}
