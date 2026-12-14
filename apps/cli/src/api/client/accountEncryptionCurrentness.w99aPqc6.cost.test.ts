import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';

import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
  ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
  ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
  AccountEncryptionCurrentnessResponseSchema,
  type AccountEncryptionCurrentnessResponse,
} from '@happier-dev/protocol/account/encryptionMode';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import * as currentnessClient from './accountEncryptionCurrentness';
import { runWithServerHttpBaseUrl } from './serverHttpBaseUrl';

const HOME_ID = 'srv_w99a_pqc6_cli_cost';
const ACCOUNT_ID = 'acct_w99a_pqc6_cli';

function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function deterministicBytes(seed: number) {
  let cursor = seed;
  return (length: number): Uint8Array => {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) {
      cursor = (cursor * 1664525 + 1013904223) >>> 0;
      out[i] = cursor & 0xff;
    }
    return out;
  };
}

function makeContentExactHttpEntityTag(serializedJson: string): string {
  return `"${createHash('sha256').update(serializedJson).digest('hex')}"`;
}

function matchesIfNoneMatch(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(',') : header;
  return raw.split(',').some(part => {
    const trimmed = part.trim();
    return trimmed === '*' || trimmed === etag || trimmed === `W/${etag}`;
  });
}

async function buildRealPqcCurrentnessPayload(input: Readonly<{
  seedByte: number;
  version: number;
  updatedAt: number;
  xWingPublicKey?: Uint8Array;
}>): Promise<AccountEncryptionCurrentnessResponse> {
  const xWingPublicKey = input.xWingPublicKey ?? (await createXWingDraft11Recipient(
    deriveAccountXWingSeedV1(new Uint8Array(32).fill(input.seedByte)),
  )).publicKey;
  const mlDsaSeed = new Uint8Array(32).fill(input.seedByte + 1);
  const digest = encodeBase64Url(new Uint8Array(32).fill(input.seedByte + 2));
  const ed25519Pk = encodeBase64Url(new Uint8Array(32).fill(input.seedByte + 3));
  const binding = {
    v: 2 as const,
    homeId: HOME_ID,
    accountId: ACCOUNT_ID,
    ed25519Pk,
    mlDsa65Pk: encodeBase64Url(await deriveAccountMlDsa65PublicKey(mlDsaSeed)),
    xWingDraft11Pk: encodeBase64Url(xWingPublicKey),
    previousBindingDigest: digest,
    historyDigest: digest,
    expectedPasswordRevision: null,
    passwordEnvelopeDigest: null,
  };
  const possessionSignature = encodeBase64Url(await signAccountMlDsa65(
    createAccountRecoveryRotationPossessionSigningInputV1(binding),
    mlDsaSeed,
    deterministicBytes(input.seedByte),
  ));
  return AccountEncryptionCurrentnessResponseSchema.parse({
    mode: 'e2ee',
    version: input.version,
    settingsVersion: input.version,
    pqEnrollmentAvailable: true,
    accountScopedWriteV2At: input.updatedAt,
    signingKeyFingerprint: `sign-fp-${input.seedByte}`,
    contentKeyFingerprint: `content-fp-${input.seedByte}`,
    rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(xWingPublicKey),
    updatedAt: input.updatedAt,
    recipientEnvelopeReadiness: { status: 'available' },
    recipientEd25519Pk: ed25519Pk,
    signedXWingRecipient: { binding, possessionSignature },
  });
}

type RecordedExchange = Readonly<{
  url: string;
  authorization: string | undefined;
  ifNoneMatch: string | undefined;
  statusCode: number;
  etag: string | null;
  responseBodyBytes: number;
}>;

async function startRealCurrentnessServer(initialPayload: AccountEncryptionCurrentnessResponse) {
  let payload = initialPayload;
  let emitEtag = true;
  let forceStatus: number | null = null;
  const revokedTokens = new Set<string>();
  const exchanges: RecordedExchange[] = [];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '/';
    const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
    const ifNoneMatch = typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined;

    if (req.method === 'POST' && url.endsWith('/v1/artifacts')) {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        const responseBody = JSON.stringify({
          ...parsed,
          ownerAccountId: ACCOUNT_ID,
          access: 'owner',
          encryptionMode: 'e2ee',
          publicAudience: 'none',
          headerVersion: 1,
          bodyVersion: 1,
          seq: 1,
          createdAt: 1,
          updatedAt: 1,
        });
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(responseBody);
      });
      return;
    }

    if (forceStatus !== null) {
      const statusCode = forceStatus;
      res.writeHead(statusCode, { 'cache-control': 'private, no-cache' });
      res.end();
      exchanges.push({ url, authorization, ifNoneMatch, statusCode, etag: null, responseBodyBytes: 0 });
      return;
    }

    const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : null;
    if (!token || revokedTokens.has(token)) {
      const body = JSON.stringify({ error: 'unauthorized' });
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      res.end(body);
      exchanges.push({ url, authorization, ifNoneMatch, statusCode: 401, etag: null, responseBodyBytes: Buffer.byteLength(body, 'utf8') });
      return;
    }

    const serialized = JSON.stringify(payload);
    const etag = emitEtag ? makeContentExactHttpEntityTag(serialized) : null;
    if (etag && matchesIfNoneMatch(ifNoneMatch, etag)) {
      res.writeHead(304, { etag, 'cache-control': 'private, no-cache' });
      res.end();
      exchanges.push({ url, authorization, ifNoneMatch, statusCode: 304, etag, responseBodyBytes: 0 });
      return;
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-cache',
    };
    if (etag) headers.etag = etag;
    const bodyBytes = Buffer.byteLength(serialized, 'utf8');
    res.writeHead(200, headers);
    res.end(serialized);
    exchanges.push({ url, authorization, ifNoneMatch, statusCode: 200, etag, responseBodyBytes: bodyBytes });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP listener address');
  }

  return {
    serverBaseUrl: `http://127.0.0.1:${address.port}`,
    exchanges,
    setPayload(next: AccountEncryptionCurrentnessResponse) { payload = next; },
    setEmitEtag(next: boolean) { emitEtag = next; },
    setForceStatus(next: number | null) { forceStatus = next; },
    revokeToken(token: string) { revokedTokens.add(token); },
    restoreToken(token: string) { revokedTokens.delete(token); },
    async close() {
      await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
    },
  };
}

function resetCacheIfAvailable(): void {
  const maybeReset = (currentnessClient as { resetAccountEncryptionCurrentnessHttpCacheForTests?: () => void })
    .resetAccountEncryptionCurrentnessHttpCacheForTests;
  maybeReset?.();
}

describe('W99A-PQC-6 CLI GET /v1/account/encryption/currentness conditional ETag / 304 cost & rotation contract', () => {
  afterEach(() => {
    resetCacheIfAvailable();
  });

  it('reuses validated ~8.8 KB payload on 0-byte 304, never serves a stale recipient after rotation, isolates tokens, and evicts on 401/missing-ETag', async () => {
    const initial = await buildRealPqcCurrentnessPayload({ seedByte: 11, version: 1, updatedAt: 1_000 });
    const rotated = await buildRealPqcCurrentnessPayload({ seedByte: 41, version: 2, updatedAt: 2_000 });
    expect(rotated.signedXWingRecipient?.binding.xWingDraft11Pk)
      .not.toBe(initial.signedXWingRecipient?.binding.xWingDraft11Pk);
    expect(rotated.rotatedContentKeyFingerprint).not.toBe(initial.rotatedContentKeyFingerprint);

    const server = await startRealCurrentnessServer(initial);
    try {
      const tokenA = 'cli-w99a-pqc6-token-a';
      const tokenB = 'cli-w99a-pqc6-token-b';

      // Call #1: cold GET -> 200 with ~8.8 KB signedXWingRecipient payload and ETag.
      const first = await currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      });
      expect(first).toEqual(initial);
      expect(server.exchanges).toHaveLength(1);
      expect(server.exchanges[0]!.url).toBe(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
      expect(server.exchanges[0]!.ifNoneMatch).toBeUndefined();
      expect(server.exchanges[0]!.statusCode).toBe(200);
      expect(server.exchanges[0]!.etag).toBeTruthy();
      expect(server.exchanges[0]!.responseBodyBytes).toBeGreaterThan(7_000);

      // Defensive clone check: mutating caller's result must not corrupt the cached value.
      (first as { version: number }).version = 999_999;

      // Call #2 (unchanged): must send If-None-Match, receive 304 with 0 body bytes, and return validated clone.
      const second = await currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      });
      console.log(
        `[W99A-PQC-6-METRIC] cli_bare call1_status=${server.exchanges[0]!.statusCode} call1_bytes=${server.exchanges[0]!.responseBodyBytes} call2_status=${server.exchanges[1]!.statusCode} call2_bytes=${server.exchanges[1]!.responseBodyBytes}`,
      );
      expect(second).toEqual(initial);
      expect(server.exchanges).toHaveLength(2);
      expect(server.exchanges[1]!.ifNoneMatch).toBe(server.exchanges[0]!.etag);
      expect(server.exchanges[1]!.statusCode).toBe(304);
      expect(server.exchanges[1]!.responseBodyBytes).toBe(0);

      // Rotation proof (P03 ORCH requirement): rotate signedXWingRecipient & rotatedContentKeyFingerprint on server.
      server.setPayload(rotated);

      // Call #3: sends old If-None-Match, server computes new ETag -> 200 with NEW recipient (NEVER 304 / NEVER stale).
      const afterRotation = await currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      });
      expect(afterRotation).toEqual(rotated);
      expect(afterRotation.signedXWingRecipient?.binding.xWingDraft11Pk)
        .toBe(rotated.signedXWingRecipient?.binding.xWingDraft11Pk);
      expect(afterRotation.rotatedContentKeyFingerprint).toBe(rotated.rotatedContentKeyFingerprint);
      expect(server.exchanges).toHaveLength(3);
      expect(server.exchanges[2]!.ifNoneMatch).toBe(server.exchanges[0]!.etag);
      expect(server.exchanges[2]!.statusCode).toBe(200);
      expect(server.exchanges[2]!.etag).toBeTruthy();
      expect(server.exchanges[2]!.etag).not.toBe(server.exchanges[0]!.etag);
      expect(server.exchanges[2]!.responseBodyBytes).toBeGreaterThan(7_000);

      // Call #4 (post-rotation unchanged): sends NEW If-None-Match -> 304 (0 bytes) with NEW recipient.
      const postRotation304 = await currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      });
      console.log(
        `[W99A-PQC-6-METRIC] cli_rotation call3_status=${server.exchanges[2]!.statusCode} call3_bytes=${server.exchanges[2]!.responseBodyBytes} call4_status=${server.exchanges[3]!.statusCode} call4_bytes=${server.exchanges[3]!.responseBodyBytes}`,
      );
      expect(postRotation304).toEqual(rotated);
      expect(server.exchanges).toHaveLength(4);
      expect(server.exchanges[3]!.ifNoneMatch).toBe(server.exchanges[2]!.etag);
      expect(server.exchanges[3]!.statusCode).toBe(304);
      expect(server.exchanges[3]!.responseBodyBytes).toBe(0);

      // Token isolation: tokenB must not send tokenA's If-None-Match.
      const otherTokenRead = await currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenB,
        serverBaseUrl: server.serverBaseUrl,
      });
      expect(otherTokenRead).toEqual(rotated);
      expect(server.exchanges[4]!.ifNoneMatch).toBeUndefined();
      expect(server.exchanges[4]!.statusCode).toBe(200);

      // Auth revocation (401): evicts tokenA's cached validator so a subsequent call sends NO If-None-Match.
      server.revokeToken(tokenA);
      await expect(currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      })).rejects.toBeInstanceOf(currentnessClient.AccountEncryptionCurrentnessUnavailableError);
      expect(server.exchanges[5]!.statusCode).toBe(401);

      server.restoreToken(tokenA);
      const afterAuthRestore = await currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      });
      expect(afterAuthRestore).toEqual(rotated);
      expect(server.exchanges[6]!.ifNoneMatch).toBeUndefined();
      expect(server.exchanges[6]!.statusCode).toBe(200);

      // Missing ETag on 200 clears prior cached validator.
      server.setEmitEtag(false);
      const noEtagRead = await currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      });
      expect(noEtagRead).toEqual(rotated);
      expect(server.exchanges[7]!.statusCode).toBe(200);

      server.setEmitEtag(true);
      await currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      });
      expect(server.exchanges[8]!.ifNoneMatch).toBeUndefined();

      // Corrupt 304 when no cached entry exists fails closed instead of returning undefined.
      resetCacheIfAvailable();
      server.setForceStatus(304);
      await expect(currentnessClient.fetchAccountEncryptionCurrentness({
        token: tokenA,
        serverBaseUrl: server.serverBaseUrl,
      })).rejects.toBeInstanceOf(currentnessClient.AccountEncryptionCurrentnessUnavailableError);
    } finally {
      await server.close();
    }
  });

  it('reuses the same canonical ETag/304 owner for ?recipient=seal reads without colliding with bare currentness', async () => {
    const initial = await buildRealPqcCurrentnessPayload({ seedByte: 61, version: 1, updatedAt: 3_000 });
    const rotated = await buildRealPqcCurrentnessPayload({ seedByte: 71, version: 2, updatedAt: 4_000 });
    const server = await startRealCurrentnessServer(initial);
    try {
      const sealReader = (currentnessClient as {
        fetchAccountSealEncryptionCurrentness?: (params: Readonly<{
          token?: string;
          authorizationHeaders?: Readonly<Record<string, string>>;
          serverBaseUrl?: string;
        }>) => Promise<AccountEncryptionCurrentnessResponse>;
      }).fetchAccountSealEncryptionCurrentness;
      expect(typeof sealReader).toBe('function');

      const token = 'cli-w99a-pqc6-seal-token';
      // Prime bare currentness cache first.
      await currentnessClient.fetchAccountEncryptionCurrentness({ token, serverBaseUrl: server.serverBaseUrl });
      expect(server.exchanges[0]!.url).toBe(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);

      // First ?recipient=seal read must not reuse the bare-path cache entry.
      const seal1 = await sealReader!({ token, serverBaseUrl: server.serverBaseUrl });
      expect(seal1).toEqual(initial);
      expect(server.exchanges[1]!.url).toBe(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
      expect(server.exchanges[1]!.ifNoneMatch).toBeUndefined();
      expect(server.exchanges[1]!.statusCode).toBe(200);
      expect(server.exchanges[1]!.responseBodyBytes).toBeGreaterThan(7_000);

      // Second ?recipient=seal read gets 304 (0 body bytes).
      const seal2 = await sealReader!({ token, serverBaseUrl: server.serverBaseUrl });
      expect(seal2).toEqual(initial);
      expect(server.exchanges[2]!.url).toBe(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
      expect(server.exchanges[2]!.ifNoneMatch).toBe(server.exchanges[1]!.etag);
      expect(server.exchanges[2]!.statusCode).toBe(304);
      expect(server.exchanges[2]!.responseBodyBytes).toBe(0);

      // Rotate recipient -> seal read sends old ETag and gets 200 with new recipient.
      server.setPayload(rotated);
      const seal3 = await sealReader!({ token, serverBaseUrl: server.serverBaseUrl });
      expect(seal3).toEqual(rotated);
      expect(server.exchanges[3]!.statusCode).toBe(200);
      expect(server.exchanges[3]!.etag).not.toBe(server.exchanges[1]!.etag);
    } finally {
      await server.close();
    }
  });

  it('preserves configured public URL prefix in signed seal currentness authorization path and serves 0-byte 304 on repeat via accountArtifactStore', async () => {
    const seedByte = 81;
    const accountEncryption = { type: 'legacy' as const, secret: new Uint8Array(32).fill(seedByte) };
    const xWingPublicKey = await readOwnAccountXWingPublicKey({ encryption: accountEncryption });
    if (!xWingPublicKey) throw new Error('Expected local X-Wing public key');
    const initial = await buildRealPqcCurrentnessPayload({ seedByte, version: 1, updatedAt: 5_000, xWingPublicKey });
    const server = await startRealCurrentnessServer(initial);
    try {
      const prefix = '/happier-subpath';
      const prefixedBaseUrl = `${server.serverBaseUrl}${prefix}`;
      const expectedPrefixedSealPath = `${prefix}${ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1}`;
      const token = 'cli-w99a-pqc6-prefixed-seal-token';
      const signedSealPaths: string[] = [];

      const store = createAccountArtifactStore({
        accountContent: {
          accountId: ACCOUNT_ID,
          encryption: accountEncryption,
        },
        serverIdentityId: HOME_ID,
        getAccountEncryptionMode: async () => 'e2ee',
      });

      const authorizationHeaders = async (req: Readonly<{ method: string; path: string }>) => {
        if (req.method === 'GET' && req.path.includes('/v1/account/encryption/currentness')) {
          signedSealPaths.push(req.path);
        }
        return { Authorization: `Bearer ${token}` };
      };

      await runWithServerHttpBaseUrl(prefixedBaseUrl, async () => {
        await store.create({ header: { title: 'Prefixed 1' }, body: 'body-1', authorizationHeaders });
        await store.create({ header: { title: 'Prefixed 2' }, body: 'body-2', authorizationHeaders });
      });

      console.log(
        `[W99A-PQC-6-METRIC] cli_prefixed_seal signed_paths=${JSON.stringify(signedSealPaths)} call1_status=${server.exchanges[0]?.statusCode} call1_bytes=${server.exchanges[0]?.responseBodyBytes} call2_status=${server.exchanges[1]?.statusCode} call2_bytes=${server.exchanges[1]?.responseBodyBytes}`,
      );

      expect(signedSealPaths).toEqual([expectedPrefixedSealPath, expectedPrefixedSealPath]);
      expect(server.exchanges).toHaveLength(2);
      expect(server.exchanges[0]!.url).toBe(expectedPrefixedSealPath);
      expect(server.exchanges[0]!.ifNoneMatch).toBeUndefined();
      expect(server.exchanges[0]!.statusCode).toBe(200);
      expect(server.exchanges[0]!.responseBodyBytes).toBeGreaterThan(7_000);
      expect(server.exchanges[1]!.url).toBe(expectedPrefixedSealPath);
      expect(server.exchanges[1]!.ifNoneMatch).toBe(server.exchanges[0]!.etag);
      expect(server.exchanges[1]!.statusCode).toBe(304);
      expect(server.exchanges[1]!.responseBodyBytes).toBe(0);
    } finally {
      await server.close();
    }
  });
});
