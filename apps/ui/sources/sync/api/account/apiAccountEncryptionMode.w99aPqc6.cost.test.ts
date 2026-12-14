import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
    ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    AccountEncryptionCurrentnessResponseSchema,
    type AccountEncryptionCurrentnessResponse,
} from '@happier-dev/protocol/account/encryptionMode';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import {
    fetchAccountEncryptionCurrentness,
    invalidateAccountEncryptionModeCache,
} from './apiAccountEncryptionMode';

const HOME_ID = 'srv_w99a_pqc6_ui_cost';
const ACCOUNT_ID = 'acct_w99a_pqc6_ui';

function encodeBase64Url(bytes: Uint8Array): string {
    return encodeBase64(bytes, 'base64url');
}

function makeTestJwt(sub: string): string {
    const header = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ alg: 'none', typ: 'JWT' })));
    const payload = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ sub })));
    return `${header}.${payload}.sig`;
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
}>): Promise<AccountEncryptionCurrentnessResponse> {
    const xWing = await createXWingDraft11Recipient(
        deriveAccountXWingSeedV1(new Uint8Array(32).fill(input.seedByte)),
    );
    const mlDsaSeed = new Uint8Array(32).fill(input.seedByte + 1);
    const digest = encodeBase64Url(new Uint8Array(32).fill(input.seedByte + 2));
    const ed25519Pk = encodeBase64Url(new Uint8Array(32).fill(input.seedByte + 3));
    const binding = {
        v: 2 as const,
        homeId: HOME_ID,
        accountId: ACCOUNT_ID,
        ed25519Pk,
        mlDsa65Pk: encodeBase64Url(await deriveAccountMlDsa65PublicKey(mlDsaSeed)),
        xWingDraft11Pk: encodeBase64Url(xWing.publicKey),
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
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(xWing.publicKey),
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
        endpointUrl: `http://127.0.0.1:${address.port}`,
        exchanges,
        setPayload(next: AccountEncryptionCurrentnessResponse) { payload = next; },
        setEmitEtag(next: boolean) { emitEtag = next; },
        setForceStatus(next: number | null) { forceStatus = next; },
        revokeToken(token: string) { revokedTokens.add(token); },
        restoreToken(token: string) { revokedTokens.delete(token); },
        async close() {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
        },
    };
}

describe('W99A-PQC-6 UI GET /v1/account/encryption/currentness conditional ETag / 304 cost & rotation contract', () => {
    afterEach(async () => {
        resetHttpConditionalCacheForTests();
        invalidateAccountEncryptionModeCache();
        resetRuntimeFetch();
        const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        await resetServerReachabilitySupervisors();
        const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        await stopAllEndpointSupervisorsForTests();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('sends If-None-Match, reuses ~8.8 KB payload on 0-byte 304, refreshes on recipient rotation, isolates tokens, and evicts on 401/missing-ETag', async () => {
        const initial = await buildRealPqcCurrentnessPayload({ seedByte: 21, version: 1, updatedAt: 10_000 });
        const rotated = await buildRealPqcCurrentnessPayload({ seedByte: 51, version: 2, updatedAt: 20_000 });
        expect(rotated.signedXWingRecipient?.binding.xWingDraft11Pk)
            .not.toBe(initial.signedXWingRecipient?.binding.xWingDraft11Pk);
        expect(rotated.rotatedContentKeyFingerprint).not.toBe(initial.rotatedContentKeyFingerprint);

        const server = await startRealCurrentnessServer(initial);
        try {
            setRuntimeFetch(globalThis.fetch);
            const credentialsA: AuthCredentials = { token: makeTestJwt('acct-w99a-a') };
            const credentialsB: AuthCredentials = { token: makeTestJwt('acct-w99a-b') };
            const requestA = createServerFetchAtEndpoint({ endpointUrl: server.endpointUrl, credentials: credentialsA });
            const requestB = createServerFetchAtEndpoint({ endpointUrl: server.endpointUrl, credentials: credentialsB });

            // Call #1: cold GET -> 200 with ~8.8 KB signedXWingRecipient payload and ETag.
            const first = await fetchAccountEncryptionCurrentness(credentialsA, { request: requestA });
            expect(first).toEqual(initial);
            expect(server.exchanges).toHaveLength(1);
            expect(server.exchanges[0]!.url).toBe(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
            expect(server.exchanges[0]!.ifNoneMatch).toBeUndefined();
            expect(server.exchanges[0]!.statusCode).toBe(200);
            expect(server.exchanges[0]!.etag).toBeTruthy();
            expect(server.exchanges[0]!.responseBodyBytes).toBeGreaterThan(7_000);

            // Defensive clone check: mutating caller's result must not corrupt the cached value.
            (first as { version: number }).version = 888_888;

            // Call #2 (unchanged): sends If-None-Match, gets 304 (0 body bytes), returns identical validated payload.
            const second = await fetchAccountEncryptionCurrentness(credentialsA, { request: requestA });
            console.log(
                `[W99A-PQC-6-METRIC] ui_bare call1_status=${server.exchanges[0]!.statusCode} call1_bytes=${server.exchanges[0]!.responseBodyBytes} call2_status=${server.exchanges[1]!.statusCode} call2_bytes=${server.exchanges[1]!.responseBodyBytes}`,
            );
            expect(second).toEqual(initial);
            expect(server.exchanges).toHaveLength(2);
            expect(server.exchanges[1]!.ifNoneMatch).toBe(server.exchanges[0]!.etag);
            expect(server.exchanges[1]!.statusCode).toBe(304);
            expect(server.exchanges[1]!.responseBodyBytes).toBe(0);

            // Rotation proof (P03 ORCH requirement): rotate signedXWingRecipient & rotatedContentKeyFingerprint on server.
            server.setPayload(rotated);

            // Call #3: sends old If-None-Match -> server computes new ETag -> 200 with NEW recipient (NEVER 304 / NEVER stale).
            const afterRotation = await fetchAccountEncryptionCurrentness(credentialsA, { request: requestA });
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

            // Call #4 (post-rotation unchanged): sends NEW If-None-Match -> 304 (0 body bytes) with NEW recipient.
            const postRotation304 = await fetchAccountEncryptionCurrentness(credentialsA, { request: requestA });
            console.log(
                `[W99A-PQC-6-METRIC] ui_rotation call3_status=${server.exchanges[2]!.statusCode} call3_bytes=${server.exchanges[2]!.responseBodyBytes} call4_status=${server.exchanges[3]!.statusCode} call4_bytes=${server.exchanges[3]!.responseBodyBytes}`,
            );
            expect(postRotation304).toEqual(rotated);
            expect(server.exchanges).toHaveLength(4);
            expect(server.exchanges[3]!.ifNoneMatch).toBe(server.exchanges[2]!.etag);
            expect(server.exchanges[3]!.statusCode).toBe(304);
            expect(server.exchanges[3]!.responseBodyBytes).toBe(0);

            // Token isolation: credentialsB must not reuse credentialsA's validator.
            const otherAccountRead = await fetchAccountEncryptionCurrentness(credentialsB, { request: requestB });
            expect(otherAccountRead).toEqual(rotated);
            expect(server.exchanges[4]!.ifNoneMatch).toBeUndefined();
            expect(server.exchanges[4]!.statusCode).toBe(200);

            // Auth revocation (401): evicts cached validator so subsequent call sends NO If-None-Match.
            server.revokeToken(credentialsA.token);
            await expect(fetchAccountEncryptionCurrentness(credentialsA, { request: requestA }))
                .rejects.toMatchObject({ status: 401, code: 'unauthorized' });
            expect(server.exchanges[5]!.statusCode).toBe(401);

            server.restoreToken(credentialsA.token);
            const afterAuthRestore = await fetchAccountEncryptionCurrentness(credentialsA, { request: requestA });
            expect(afterAuthRestore).toEqual(rotated);
            expect(server.exchanges[6]!.ifNoneMatch).toBeUndefined();
            expect(server.exchanges[6]!.statusCode).toBe(200);

            // Missing ETag on 200 clears prior cached validator.
            server.setEmitEtag(false);
            await expect(fetchAccountEncryptionCurrentness(credentialsA, { request: requestA })).resolves.toEqual(rotated);
            expect(server.exchanges[7]!.statusCode).toBe(200);

            server.setEmitEtag(true);
            await expect(fetchAccountEncryptionCurrentness(credentialsA, { request: requestA })).resolves.toEqual(rotated);
            expect(server.exchanges[8]!.ifNoneMatch).toBeUndefined();

            // Corrupt 304 when no cached entry exists fails closed instead of returning undefined.
            resetHttpConditionalCacheForTests();
            server.setForceStatus(304);
            await expect(fetchAccountEncryptionCurrentness(credentialsA, { request: requestA }))
                .rejects.toMatchObject({ status: 304, code: 'account-encryption-currentness-unavailable' });
        } finally {
            await server.close();
        }
    });
});
