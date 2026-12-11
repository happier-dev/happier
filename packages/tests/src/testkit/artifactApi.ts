import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';

import {
  openEncryptedDataKeyEnvelopeV1,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';

import type { CliAccessKey } from './cliAccessKey';
import { fetchJson } from './http';
import { decryptDataKeyBase64, encryptDataKeyBase64 } from './rpcCrypto';
import { unwrapSerializedJsonValue } from './unwrapSerializedJsonValue';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

export interface ArtifactListItemRecord {
  id: string;
  header: string;
  headerVersion: number;
  dataEncryptionKey: string;
  seq: number;
  createdAt: number;
  updatedAt: number;
}

export interface ArtifactRecord extends ArtifactListItemRecord {
  body: string;
  bodyVersion: number;
}

export interface ArtifactCreateRequest {
  id: string;
  header: string;
  body: string;
  dataEncryptionKey: string;
  expectedOwnerContentPublicKeyFingerprint?: string;
}

type CurrentArtifactRecipient = Pick<Parameters<typeof prepareVerifiedOtherResourceRecipientEnvelopeV1>[0], 'recipient' | 'kem'>;

export type ArtifactUpdateRequest = Readonly<{
  header?: string;
  expectedHeaderVersion?: number;
  body?: string;
  expectedBodyVersion?: number;
}>;

type ArtifactUpdateRequestAccumulator = {
  -readonly [Key in keyof ArtifactUpdateRequest]: ArtifactUpdateRequest[Key];
};

export type ArtifactUpdateResult =
  | Readonly<{ success: true; headerVersion?: number; bodyVersion?: number }>
  | Readonly<{
      success: false;
      error: 'version-mismatch';
      currentHeaderVersion?: number;
      currentBodyVersion?: number;
      currentHeader?: string;
      currentBody?: string;
    }>;

export async function listArtifactsViaApi(params: Readonly<{
  baseUrl: string;
  token: string;
}>): Promise<ArtifactListItemRecord[]> {
  const res = await fetchJson<ArtifactListItemRecord[]>(`${params.baseUrl}/v1/artifacts`, {
    headers: { Authorization: `Bearer ${params.token}` },
  });
  if (res.status !== 200 || !Array.isArray(res.data)) {
    throw new Error(`Expected 200 artifact list, received ${res.status}`);
  }
  return res.data;
}

export async function fetchArtifactViaApi(params: Readonly<{
  baseUrl: string;
  token: string;
  artifactId: string;
}>): Promise<ArtifactRecord> {
  const res = await fetchJson<ArtifactRecord>(`${params.baseUrl}/v1/artifacts/${encodeURIComponent(params.artifactId)}`, {
    headers: { Authorization: `Bearer ${params.token}` },
  });
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
    throw new Error(`Expected 200 artifact get, received ${res.status}`);
  }
  return res.data;
}

export async function createArtifactViaApi(params: Readonly<{
  baseUrl: string;
  token: string;
  artifactId: string;
  headerJson: unknown;
  bodyJson: unknown;
  dataEncryptionKeyBytes?: Uint8Array;
}>): Promise<ArtifactRecord> {
  const res = await fetchJson<ArtifactRecord>(`${params.baseUrl}/v1/artifacts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      id: params.artifactId,
      header: encodeJsonBase64(params.headerJson),
      body: encodeJsonBase64(params.bodyJson),
      dataEncryptionKey: Buffer.from(params.dataEncryptionKeyBytes ?? new Uint8Array([1, 2, 3, 4])).toString('base64'),
    }),
  });
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
    throw new Error(`Expected 200 artifact create, received ${res.status}`);
  }
  return res.data;
}

export function buildEncryptedArtifactCreateRequestForCliAccessKey(params: Readonly<{
  artifactId: string;
  headerJson: unknown;
  bodyJson: unknown;
  cliAccessKey: CliAccessKey;
  accountRecipient?: CurrentArtifactRecipient;
  dataEncryptionKeyBytes?: Uint8Array;
  randomBytes?: (length: number) => Uint8Array;
}>): ArtifactCreateRequest {
  const dataEncryptionKey = params.dataEncryptionKeyBytes ?? new Uint8Array(randomBytes(32));
  if (dataEncryptionKey.length !== 32) {
    throw new Error(`Expected 32-byte artifact data encryption key, received ${dataEncryptionKey.length}`);
  }

  const entropy = params.randomBytes ?? randomBytes;
  const currentEnvelope = params.accountRecipient && prepareVerifiedOtherResourceRecipientEnvelopeV1({
    ...params.accountRecipient, purpose: 'artifact', dataKey: dataEncryptionKey, randomBytes: entropy,
  });
  const encryptedDataKey = currentEnvelope?.encryptedDataKey ?? Buffer.from(sealEncryptedDataKeyEnvelopeV1({
    purpose: 'artifact',
    suite: 'legacy',
    dataKey: dataEncryptionKey,
    recipientPublicKey: requireDataKeyAccessKey(params.cliAccessKey).publicKey,
    randomBytes: entropy,
  })).toString('base64');

  return {
    id: params.artifactId,
    header: encryptDataKeyBase64(params.headerJson, dataEncryptionKey),
    body: encryptDataKeyBase64(params.bodyJson, dataEncryptionKey),
    dataEncryptionKey: encryptedDataKey,
    ...(currentEnvelope ? { expectedOwnerContentPublicKeyFingerprint: currentEnvelope.recipientContentPublicKeyFingerprint } : {}),
  };
}

async function readCurrentArtifactRecipient(
  baseUrl: string, homeId: string, cliAccessKey: CliAccessKey,
): Promise<CurrentArtifactRecipient> {
  const accountId = readAccountIdFromToken(cliAccessKey.token);
  const storedRoot = 'encryption' in cliAccessKey ? cliAccessKey.encryption.contentRoot : undefined;
  if (!accountId || !storedRoot) throw new Error('Artifact fixture requires paired Account content custody');
  const contentRoot = Buffer.from(storedRoot, 'base64');
  try {
    if (contentRoot.byteLength !== 32) throw new Error('Invalid paired Account content root');
    const response = await fetchJson<unknown>(new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, baseUrl).href, {
      headers: { Authorization: `Bearer ${cliAccessKey.token}` },
    });
    if (response.status !== 200) throw new Error(`Artifact currentness returned HTTP ${response.status}`);
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(response.data);
    if (currentness.mode !== 'e2ee') throw new Error('Artifact fixture requires an E2EE Account');
    const target = await requireOwnAccountSealRecipientV1({
      signedXWingRecipient: currentness.signedXWingRecipient, homeId,
      own: { accountId, xWingPublicKey: await deriveAccountXWingDraft11PublicKey(contentRoot) },
    });
    return { recipient: target.recipient, kem: await loadXWingDraft11() };
  } finally {
    contentRoot.fill(0);
  }
}

export async function createEncryptedArtifactViaApi(params: Readonly<{
  baseUrl: string;
  token: string;
  artifactId: string;
  headerJson: unknown;
  bodyJson: unknown;
  cliAccessKey: CliAccessKey;
  homeId?: string;
  dataEncryptionKeyBytes?: Uint8Array;
  kind?: string;
}>): Promise<ArtifactRecord> {
  const request = buildEncryptedArtifactCreateRequestForCliAccessKey({
    artifactId: params.artifactId,
    headerJson: params.headerJson,
    bodyJson: params.bodyJson,
    cliAccessKey: params.cliAccessKey,
    dataEncryptionKeyBytes: params.dataEncryptionKeyBytes,
    ...(params.homeId ? { accountRecipient: await readCurrentArtifactRecipient(params.baseUrl, params.homeId, params.cliAccessKey) } : {}),
  });
  const res = await fetchJson<ArtifactRecord>(`${params.baseUrl}/v1/artifacts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...request, ...(params.kind === undefined ? {} : { kind: params.kind }) }),
  });
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
    throw new Error(`Expected 200 encrypted artifact create, received ${res.status}`);
  }
  return res.data;
}

export function decodeEncryptedArtifactJsonBase64ForCliAccessKey<T>(params: Readonly<{
  encryptedJsonBase64: string;
  dataEncryptionKeyBase64: string;
  cliAccessKey: CliAccessKey;
}>): T | null {
  const credentials = requireDataKeyAccessKey(params.cliAccessKey);
  const dataEncryptionKey = openEncryptedDataKeyEnvelopeV1({
    envelope: decodeBase64Bytes(params.dataEncryptionKeyBase64),
    recipientSecretKeyOrSeed: credentials.machineKey,
  });
  if (!dataEncryptionKey) return null;
  const decrypted = decryptDataKeyBase64(params.encryptedJsonBase64, dataEncryptionKey);
  return unwrapSerializedJsonValue(decrypted) as T | null;
}

/**
 * Reuses an existing E2EE artifact's data-encryption key and version preconditions.
 * This keeps a present-user test update on the same encrypted artifact path the
 * daemon consumes, rather than substituting a plaintext artifact write.
 */
export function buildEncryptedArtifactUpdateRequestForCliAccessKey(params: Readonly<{
  artifact: Pick<ArtifactRecord, 'dataEncryptionKey' | 'headerVersion' | 'bodyVersion'>;
  cliAccessKey: CliAccessKey;
  headerJson?: unknown;
  bodyJson?: unknown;
}>): ArtifactUpdateRequest {
  const updatesHeader = Object.hasOwn(params, 'headerJson');
  const updatesBody = Object.hasOwn(params, 'bodyJson');
  if (!updatesHeader && !updatesBody) {
    throw new Error('Encrypted artifact update requires a header or body');
  }

  const credentials = requireDataKeyAccessKey(params.cliAccessKey);
  const dataEncryptionKey = openEncryptedDataKeyEnvelopeV1({
    envelope: decodeBase64Bytes(params.artifact.dataEncryptionKey),
    recipientSecretKeyOrSeed: credentials.machineKey,
  });
  if (!dataEncryptionKey) {
    throw new Error('Unable to open artifact data encryption key');
  }

  return {
    ...(updatesHeader
      ? {
          header: encryptDataKeyBase64(params.headerJson, dataEncryptionKey),
          expectedHeaderVersion: params.artifact.headerVersion,
        }
      : {}),
    ...(updatesBody
      ? {
          body: encryptDataKeyBase64(params.bodyJson, dataEncryptionKey),
          expectedBodyVersion: params.artifact.bodyVersion,
        }
      : {}),
  };
}

export async function updateEncryptedArtifactViaApi(params: Readonly<{
  baseUrl: string;
  token: string;
  artifact: ArtifactRecord;
  cliAccessKey: CliAccessKey;
  headerJson?: unknown;
  bodyJson?: unknown;
}>): Promise<ArtifactUpdateResult> {
  const request = buildEncryptedArtifactUpdateRequestForCliAccessKey(params);
  return await updateArtifactRequestViaApi({
    baseUrl: params.baseUrl,
    token: params.token,
    artifactId: params.artifact.id,
    request,
  });
}

export async function updateArtifactViaApi(params: Readonly<{
  baseUrl: string;
  token: string;
  artifactId: string;
  headerJson?: unknown;
  expectedHeaderVersion?: number;
  bodyJson?: unknown;
  expectedBodyVersion?: number;
}>): Promise<ArtifactUpdateResult> {
  const request: ArtifactUpdateRequestAccumulator = {};
  if (Object.prototype.hasOwnProperty.call(params, 'headerJson')) {
    request.header = encodeJsonBase64(params.headerJson);
  }
  if (typeof params.expectedHeaderVersion === 'number') {
    request.expectedHeaderVersion = params.expectedHeaderVersion;
  }
  if (Object.prototype.hasOwnProperty.call(params, 'bodyJson')) {
    request.body = encodeJsonBase64(params.bodyJson);
  }
  if (typeof params.expectedBodyVersion === 'number') {
    request.expectedBodyVersion = params.expectedBodyVersion;
  }

  return await updateArtifactRequestViaApi({
    baseUrl: params.baseUrl,
    token: params.token,
    artifactId: params.artifactId,
    request,
  });
}

async function updateArtifactRequestViaApi(params: Readonly<{
  baseUrl: string;
  token: string;
  artifactId: string;
  request: ArtifactUpdateRequest;
}>): Promise<ArtifactUpdateResult> {
  const res = await fetchJson<ArtifactUpdateResult>(`${params.baseUrl}/v1/artifacts/${encodeURIComponent(params.artifactId)}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params.request),
  });
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
    throw new Error(`Expected 200 artifact update, received ${res.status}`);
  }
  return res.data;
}

export function decodeArtifactJsonBase64<T>(base64: string): T {
  return JSON.parse(Buffer.from(base64, 'base64').toString('utf8')) as T;
}

function encodeJsonBase64(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

function requireDataKeyAccessKey(accessKey: CliAccessKey): Readonly<{
  publicKey: Uint8Array;
  machineKey: Uint8Array;
}> {
  if (!('encryption' in accessKey)) {
    throw new Error('Encrypted artifact helpers require a data-key CLI access key');
  }
  return {
    publicKey: decodeBase64Bytes(accessKey.encryption.publicKey),
    machineKey: decodeBase64Bytes(accessKey.encryption.machineKey),
  };
}

function decodeBase64Bytes(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'));
}
