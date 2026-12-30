import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    AccountPqEnrollmentMutationResponseV1Schema,
    createAccountPqEnrollmentSigningInput,
    createAccountPqPossessionSigningInput,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { BinaryBlobReferenceV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import * as base64Module from '@/encryption/base64';
import type { ResourceFilePreviewBytes } from '@/components/ui/media/useFilePreviewSource';
import { storage } from '@/sync/domains/state/storage';
import { Encryption } from '@/sync/encryption/encryption';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { createBinaryContentEncryption, hashBinaryContent, sealBinaryBytes } from '@/sync/encryption/binaryContent';
import { resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { createDiscussionActionAdapter, createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { createDiscussionAttachmentPreviewInput } from '@/sync/ops/discussions/discussionAttachmentPreview';
import { clearDiscussionRepositoryRegistryForTests, getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { makeShareEligibleForTest } from '../../../../../server/sources/testkit/shareEligibility.testkit';
import { db } from '../../../../../server/sources/storage/db';
import { registerDiscussionRoutes } from '../../../../../server/sources/app/api/routes/discussions/registerDiscussionRoutes';
import { registerAccountEncryptionRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';

// Browser HTTP is this suite's platform boundary; native URI custody has its own real-sink tests.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const toBase64Url = (value: Uint8Array) => Buffer.from(value).toString('base64url');

function previewBytes(result: ResourceFilePreviewBytes): Uint8Array {
    if (result instanceof Uint8Array) return result;
    if ('bytes' in result) return result.bytes;
    throw new Error('Expected binary Attachment preview bytes');
}

// Real PNG header followed by deterministic pseudo-image bytes so every test blob is a valid-looking 204.8 KB PNG.
function makePngBytes(index: number, sizeBytes = 204_800): Uint8Array {
    const bytes = new Uint8Array(sizeBytes);
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    bytes.set(sig, 0);
    for (let i = sig.length; i < sizeBytes; i++) {
        bytes[i] = ((i * 31) + (index * 97) + 13) & 0xff;
    }
    return bytes;
}

function makeReference(bytes: Uint8Array): BinaryBlobReferenceV1 {
    return {
        blobId: randomUUID(),
        mime: 'image/png',
        sizeBytes: bytes.byteLength,
        sha256: hashBinaryContent(bytes),
    };
}

function makeAttachmentContent(name: string, reference: BinaryBlobReferenceV1) {
    return {
        v: 1 as const,
        parts: [{
            t: 'attachment' as const,
            attachment: {
                kind: 'file' as const,
                id: reference.blobId,
                name,
                file: reference,
            },
        }],
    };
}

async function createEnrolledE2eeAccount(
    app: ReturnType<typeof createAuthenticatedTestApp>,
    secret: Uint8Array,
) {
    const encryption = await Encryption.create(secret);
    const incumbent = tweetnacl.sign.keyPair.fromSeed(secret);
    const account = await db.account.create({
        data: {
            publicKey: Buffer.from(incumbent.publicKey).toString('hex'),
            encryptionMode: 'e2ee',
            contentPublicKey: Buffer.from(encryption.contentDataKey),
            contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                accountSigningSecretKey: incumbent.secretKey,
                contentPublicKey: encryption.contentDataKey,
            })),
        },
    });
    const prepareRes = await app.inject({
        method: 'PATCH',
        url: '/v1/account/encryption',
        headers: { 'x-test-user-id': account.id },
        payload: { operation: 'prepare_pq_enrollment' },
    });
    if (prepareRes.statusCode !== 200) throw new Error(`Prepare PQ enrollment failed: ${prepareRes.statusCode} ${prepareRes.body}`);
    const prepared = AccountPqEnrollmentMutationResponseV1Schema.parse(prepareRes.json());
    if (prepared.status !== 'ready') throw new Error('Expected PQ enrollment preparation');
    const homeId = prepared.homeId;
    const root = deriveAccountContentRootV2(secret);
    const signingSeed = deriveAccountSigningSeedV2(secret);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
    const binding = {
        v: 1 as const,
        homeId,
        accountId: account.id,
        ed25519Pk: prepared.ed25519Pk,
        predecessorInstallations: prepared.predecessorInstallations,
        mlDsa65Pk: toBase64Url(await deriveAccountMlDsa65PublicKey(signingSeed)),
        xWingDraft11Pk: toBase64Url(recipient.publicKey),
    };
    const enrollRes = await app.inject({
        method: 'PATCH',
        url: '/v1/account/encryption',
        headers: { 'x-test-user-id': account.id },
        payload: {
            operation: 'enroll_pq',
            mlDsa65Pk: binding.mlDsa65Pk,
            xWingDraft11Pk: binding.xWingDraft11Pk,
            incumbentSignature: toBase64Url(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), incumbent.secretKey)),
            possessionSignature: toBase64Url(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, randomBytes)),
        },
    });
    if (enrollRes.statusCode !== 200) throw new Error(`Enroll PQ failed: ${enrollRes.statusCode} ${enrollRes.body}`);
    const enrolled = AccountPqEnrollmentMutationResponseV1Schema.parse(enrollRes.json());
    if (enrolled.status !== 'enrolled') throw new Error('Expected PQ enrollment');
    const currentnessRes = await app.inject({
        method: 'GET',
        url: '/v1/account/encryption/currentness',
        headers: { 'x-test-user-id': account.id, 'x-happier-account-stored-content-protocol': '4' },
    });
    if (currentnessRes.statusCode !== 200) throw new Error(`Currentness failed: ${currentnessRes.statusCode} ${currentnessRes.body}`);
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(currentnessRes.json());
    return { account, encryption, homeId, currentness };
}

async function injectFastifyRoute(
    app: ReturnType<typeof createAuthenticatedTestApp>,
    request: Readonly<{ method: string; url: URL; accountId: string | null; headers: Headers; body: unknown }>,
    httpLog?: Array<{ method: string; path: string; status: number }>,
): Promise<Response> {
    const headers: Record<string, string> = {
        'x-test-user-id': request.accountId ?? '',
        'x-happier-account-stored-content-protocol': '4',
    };
    const accept = request.headers.get('accept');
    if (accept) headers.accept = accept;
    const ifNoneMatch = request.headers.get('if-none-match');
    if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch;
    const contentType = request.headers.get('content-type');
    if (contentType) headers['content-type'] = contentType;
    const res = await app.inject({
        method: request.method as 'GET' | 'POST' | 'PUT' | 'DELETE',
        url: request.url.pathname + request.url.search,
        headers,
        ...(request.body === undefined ? {} : { payload: JSON.stringify(request.body) }),
    });
    httpLog?.push({ method: request.method, path: request.url.pathname, status: res.statusCode });
    const outHeaders = new Headers();
    for (const [k, v] of Object.entries(res.headers)) {
        if (Array.isArray(v)) outHeaders.set(k, v.join(', '));
        else if (v !== undefined) outHeaders.set(k, String(v));
    }
    const body = res.statusCode === 204 || res.statusCode === 304 ? null : new Uint8Array(res.rawPayload);
    return new Response(body, { status: res.statusCode, headers: outHeaders });
}

function createFastifyRequestAdapter(
    app: ReturnType<typeof createAuthenticatedTestApp>,
    accountId: string,
) {
    return async (path: string, init?: RequestInit): Promise<Response> => {
        const headers: Record<string, string> = {
            'x-test-user-id': accountId,
            'x-happier-account-stored-content-protocol': '4',
        };
        const initHeaders = new Headers(init?.headers);
        initHeaders.forEach((value, key) => { headers[key] = value; });
        let payload: string | Buffer | undefined;
        if (init?.body !== undefined && init?.body !== null) {
            if (typeof init.body === 'string') {
                payload = init.body;
            } else {
                const raw = new Uint8Array(await new Response(init.body).arrayBuffer());
                payload = Buffer.from(raw);
            }
        }
        const response = await app.inject({
            method: (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH',
            url: path,
            headers,
            ...(payload === undefined ? {} : { payload }),
        });
        const responseHeaders = new Headers();
        for (const [k, v] of Object.entries(response.headers)) {
            if (Array.isArray(v)) responseHeaders.set(k, v.join(', '));
            else if (v !== undefined) responseHeaders.set(k, String(v));
        }
        const body = response.statusCode === 204 || response.statusCode === 304 ? null : new Uint8Array(response.rawPayload);
        return new Response(body, { status: response.statusCode, headers: responseHeaders });
    };
}

function expectCreatedDiscussion(result: unknown): Readonly<{ discussion: Readonly<{ id: string }>; firstMessage: Readonly<{ id: string }> }> {
    if (!result || typeof result !== 'object' || !('discussion' in result) || !('firstMessage' in result)) {
        throw new Error(`Create failed: ${JSON.stringify(result)}`);
    }
    const record = result as { discussion?: { id?: unknown }; firstMessage?: { id?: unknown } };
    if (typeof record.discussion?.id !== 'string' || typeof record.firstMessage?.id !== 'string') {
        throw new Error(`Create failed: ${JSON.stringify(result)}`);
    }
    return { discussion: { id: record.discussion.id }, firstMessage: { id: record.firstMessage.id } };
}

function expectPostedMessage(result: unknown, label: string): Readonly<{ message: Readonly<{ id: string }> }> {
    if (!result || typeof result !== 'object' || !('message' in result)) {
        throw new Error(`${label} failed: ${JSON.stringify(result)}`);
    }
    const record = result as { message?: { id?: unknown } };
    if (typeof record.message?.id !== 'string') {
        throw new Error(`${label} failed: ${JSON.stringify(result)}`);
    }
    return { message: { id: record.message.id } };
}

describe('Discussion inline attachment preview direct read (real SQLite + Fastify + UI E2EE)', () => {
    let database: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;

    beforeAll(async () => {
        database = await createLightSqliteHarness({
            tempDirPrefix: 'happier-disc-preview-direct-',
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
        });
        app = createAuthenticatedTestApp({ bodyLimit: 16 * 1024 * 1024 });
        featuresRoutes(app);
        registerDiscussionRoutes(app);
        registerAccountEncryptionRoutes(app);
        await app.ready();
    }, 180_000);

    afterEach(() => {
        vi.restoreAllMocks();
        clearDiscussionRepositoryRegistryForTests();
    });

    afterAll(async () => {
        await app?.close();
        if (database) await database.close();
    });

    it('reads 5 inline E2EE PNGs on an already-opened Discussion in 5 HTTP (N), 0 summary/message reads, 0 redundant DEK/message decrypts, and 0 redundant UI Base64 round-trips', async () => {
        const secret = new Uint8Array(32).fill(41);
        const { account: owner, encryption: seedEncryption, homeId, currentness: ownerCurrentness } = await createEnrolledE2eeAccount(app, secret);
        const serverRequest = createFastifyRequestAdapter(app, owner.id);
        const scope = { serverId: 'disc-preview-perf', accountId: owner.id };

        const pngs = Array.from({ length: 5 }, (_, index) => {
            const bytes = makePngBytes(index);
            const reference = makeReference(bytes);
            return { index, name: `inline-${index}.png`, bytes, reference };
        });

        const seedExecute = (attachmentSource: { reference: BinaryBlobReferenceV1; bytes: Uint8Array; name: string }) =>
            createDiscussionActionAdapter({
                accountE2eeCustody: 'absent',
                scope,
                serverIdentityId: homeId,
                accountMode: 'e2ee',
                encryption: seedEncryption,
                availability: 'available',
                attachmentSources: [{
                    reference: attachmentSource.reference,
                    source: { kind: 'memory', name: attachmentSource.name, bytes: attachmentSource.bytes },
                }],
                request: serverRequest,
            });

        const created = await seedExecute(pngs[0]!)({
            actionId: 'discussion.create',
            input: {
                creationLocalId: randomUUID(),
                title: 'Inline preview performance thread',
                firstMessage: {
                    localId: randomUUID(),
                    content: makeAttachmentContent(pngs[0]!.name, pngs[0]!.reference),
                },
            },
            context: { surface: 'ui', serverId: scope.serverId },
        });
        const createdResult = expectCreatedDiscussion(created);
        const discussionId = createdResult.discussion.id;
        const messageIds: string[] = [createdResult.firstMessage.id];

        for (let i = 1; i < pngs.length; i++) {
            const posted = await seedExecute(pngs[i]!)({
                actionId: 'discussion.post',
                input: {
                    discussionId,
                    localId: randomUUID(),
                    content: makeAttachmentContent(pngs[i]!.name, pngs[i]!.reference),
                },
                context: { surface: 'ui', serverId: scope.serverId },
            });
            messageIds.push(expectPostedMessage(posted, `Post ${i}`).message.id);
        }

        const httpLog: Array<{ method: string; path: string; status: number }> = [];
        const credentials = {
            token: createServedHomeAccountToken(owner.id, true),
            secret: base64Module.encodeBase64(secret, 'base64url'),
        };
        const homes = await serveAccountHomes({
            homes: [{
                key: 'home',
                serverUrl: 'https://disc-preview-perf.test',
                serverIdentityId: homeId,
                accountId: owner.id,
                accountMode: 'e2ee',
                currentAccount: true,
                credentials,
                encryptionCurrentness: () => ownerCurrentness,
            }],
            route: request => injectFastifyRoute(app, request, httpLog),
        });

        try {
            const home = homes.homes.home!;
            const uiScope = { serverId: home.id, accountId: owner.id };
            // Admit the Home's live Encryption owner (as syncEngine does on sign-in/restore).
            const scopedEncryption = await resolveScopedAccountEncryption({
                serverId: home.id,
                serverUrl: home.serverUrl,
                credentials,
            });
            expect(scopedEncryption).not.toBeNull();

            const client = createDiscussionClient({ scope: uiScope, availability: 'available' });
            const repository = getDiscussionRepository({ scope: uiScope, address: { serverId: home.id }, client });
            await repository.refreshDiscussion(discussionId);
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('ready');
            expect(repository.getSnapshot().threads[discussionId]?.messages).toHaveLength(5);

            // Reset counters AFTER the Discussion is already open.
            httpLog.length = 0;
            const homeHttpBefore = homes.httpRequests.length;
            const dekUnwrapSpy = vi.spyOn(Encryption.prototype as unknown as { openDataKeyEnvelopes: (...args: unknown[]) => unknown }, 'openDataKeyEnvelopes');
            const messageDecryptSpy = vi.spyOn(AES256Encryption.prototype, 'decrypt');
            const binaryDecryptSpy = vi.spyOn(AES256Encryption.prototype, 'decryptBytes');
            let largeEncodeBase64Calls = 0;
            let largeEncodeBase64Bytes = 0;
            let largeDecodeBase64Calls = 0;
            let largeDecodeBase64Chars = 0;
            const origEncodeBase64 = base64Module.encodeBase64;
            const origDecodeBase64 = base64Module.decodeBase64;
            vi.spyOn(base64Module, 'encodeBase64').mockImplementation((buffer, variant) => {
                if (buffer.byteLength >= 1024) {
                    largeEncodeBase64Calls++;
                    largeEncodeBase64Bytes += buffer.byteLength;
                }
                return origEncodeBase64(buffer, variant);
            });
            vi.spyOn(base64Module, 'decodeBase64').mockImplementation((value, variant) => {
                if (value.length >= 1024) {
                    largeDecodeBase64Calls++;
                    largeDecodeBase64Chars += value.length;
                }
                return origDecodeBase64(value, variant);
            });

            // Staggered inline preview reads across all 5 images.
            for (let i = 0; i < pngs.length; i++) {
                const preview = createDiscussionAttachmentPreviewInput({
                    repository,
                    client,
                    discussionId,
                    messageId: messageIds[i]!,
                    reference: pngs[i]!.reference,
                    name: pngs[i]!.name,
                    enabled: true,
                });
                if (!('readBytes' in preview.source)) throw new Error('Expected resource preview source');
                const bytes = await preview.source.readBytes(new AbortController().signal);
                expect(Buffer.from(previewBytes(bytes)).equals(Buffer.from(pngs[i]!.bytes))).toBe(true);
            }

            const summaryGets = httpLog.filter(r => r.method === 'GET' && r.path === `/v1/discussions/${discussionId}`);
            const messageGets = httpLog.filter(r => r.method === 'GET' && r.path === `/v1/discussions/${discussionId}/messages`);
            const attachmentGets = httpLog.filter(r => r.method === 'GET' && r.path.startsWith(`/v1/discussions/${discussionId}/messages/`) && r.path.includes('/attachments/'));
            const discussionHttp = httpLog.filter(r => r.path.startsWith(`/v1/discussions/${discussionId}`));
            const previewHomeHttp = homes.httpRequests.slice(homeHttpBefore);
            const settingsHttp = previewHomeHttp.filter(r => r.path.includes('/settings'));
            const featuresHttp = previewHomeHttp.filter(r => r.path.includes('/features'));

            console.info('DISCUSSION_PREVIEW_METRICS', JSON.stringify({
                discussionHttpTotal: discussionHttp.length,
                summaryGets: summaryGets.length,
                messageGets: messageGets.length,
                attachmentGets: attachmentGets.length,
                settingsHttp: settingsHttp.length,
                featuresHttp: featuresHttp.length,
                dekUnwraps: dekUnwrapSpy.mock.calls.length,
                messageDecrypts: messageDecryptSpy.mock.calls.length,
                binaryDecrypts: binaryDecryptSpy.mock.calls.length,
                largeEncodeBase64Calls,
                largeEncodeBase64Bytes,
                largeDecodeBase64Calls,
                largeDecodeBase64Chars,
            }));

            // Cost contracts: 5 discussion HTTP (N), 0 policy settings/features HTTP, 0 summary reads, 0 message reads, 0 redundant DEK/message decrypts, 0 UI Base64 re-encode/decode.
            expect(settingsHttp).toHaveLength(0);
            expect(featuresHttp).toHaveLength(0);
            expect(summaryGets).toHaveLength(0);
            expect(messageGets).toHaveLength(0);
            expect(attachmentGets).toHaveLength(5);
            expect(discussionHttp).toHaveLength(5);
            expect(dekUnwrapSpy).toHaveBeenCalledTimes(0);
            expect(messageDecryptSpy).toHaveBeenCalledTimes(0);
            expect(binaryDecryptSpy).toHaveBeenCalledTimes(5);
            expect(largeEncodeBase64Calls).toBe(0);
            expect(largeEncodeBase64Bytes).toBe(0);
            // Only the 5 wire-response Base64 decodes inside openBinaryContent; 0 redundant UI preview decodes.
            expect(largeDecodeBase64Calls).toBe(5);
        } finally {
            await homes.dispose();
        }
    });

    it('refuses cleanly and purges on access revocation, removed attachment, deleted attachment, tampered blob, and mode/key mismatch', async () => {
        const ownerSecret = new Uint8Array(32).fill(51);
        const readerSecret = new Uint8Array(32).fill(52);
        const { account: owner, encryption: ownerEnc, homeId } = await createEnrolledE2eeAccount(app, ownerSecret);
        const { account: reader, currentness: readerCurrentness } = await createEnrolledE2eeAccount(app, readerSecret);
        await makeShareEligibleForTest(owner.id, [reader.id]);

        const ownerReq = createFastifyRequestAdapter(app, owner.id);

        const imgBytes = makePngBytes(99, 8192);
        const imgRef = makeReference(imgBytes);
        const img2Bytes = makePngBytes(100, 8192);
        const img2Ref = makeReference(img2Bytes);
        const img3Bytes = makePngBytes(101, 8192);
        const img3Ref = makeReference(img3Bytes);

        const makeOwnerAdapter = (attachmentSource?: { reference: BinaryBlobReferenceV1; bytes: Uint8Array; name: string }) =>
            createDiscussionActionAdapter({
                accountE2eeCustody: 'absent',
                scope: { serverId: 'disc-sec', accountId: owner.id },
                serverIdentityId: homeId,
                accountMode: 'e2ee',
                encryption: ownerEnc,
                availability: 'available',
                ...(attachmentSource ? {
                    attachmentSources: [{
                        reference: attachmentSource.reference,
                        source: { kind: 'memory', name: attachmentSource.name, bytes: attachmentSource.bytes },
                    }],
                } : {}),
                request: ownerReq,
            });

        const created = await makeOwnerAdapter({ reference: imgRef, bytes: imgBytes, name: 'one.png' })({
            actionId: 'discussion.create',
            input: {
                creationLocalId: randomUUID(),
                title: 'Shared security thread',
                participants: [{ kind: 'account', accountId: reader.id }],
                firstMessage: { localId: randomUUID(), content: makeAttachmentContent('one.png', imgRef) },
            },
            context: { surface: 'ui', serverId: 'disc-sec' },
        });
        const createdResult = expectCreatedDiscussion(created);
        const discussionId = createdResult.discussion.id;
        const msg1Id = createdResult.firstMessage.id;

        const posted2 = await makeOwnerAdapter({ reference: img2Ref, bytes: img2Bytes, name: 'two.png' })({
            actionId: 'discussion.post',
            input: { discussionId, localId: randomUUID(), content: makeAttachmentContent('two.png', img2Ref) },
            context: { surface: 'ui', serverId: 'disc-sec' },
        });
        const msg2Id = expectPostedMessage(posted2, 'Post 2').message.id;

        const posted3 = await makeOwnerAdapter({ reference: img3Ref, bytes: img3Bytes, name: 'three.png' })({
            actionId: 'discussion.post',
            input: { discussionId, localId: randomUUID(), content: makeAttachmentContent('three.png', img3Ref) },
            context: { surface: 'ui', serverId: 'disc-sec' },
        });
        const msg3Id = expectPostedMessage(posted3, 'Post 3').message.id;

        let tamperNextAttachment = false;
        let wrongKeyNextAttachment = false;
        let plainModeMismatchNextAttachment = false;
        const readerCredentials = {
            token: createServedHomeAccountToken(reader.id, true),
            secret: base64Module.encodeBase64(readerSecret, 'base64url'),
        };
        const homes = await serveAccountHomes({
            homes: [{
                key: 'home',
                serverUrl: 'https://disc-preview-sec.test',
                serverIdentityId: homeId,
                accountId: reader.id,
                accountMode: 'e2ee',
                currentAccount: true,
                credentials: readerCredentials,
                encryptionCurrentness: () => readerCurrentness,
            }],
            route: async request => {
                if (request.method === 'GET' && request.path.includes('/attachments/')) {
                    if (tamperNextAttachment) {
                        tamperNextAttachment = false;
                        return Response.json({
                            blobId: imgRef.blobId,
                            content: { t: 'encrypted', c: base64Module.encodeBase64(new Uint8Array(64).fill(7)) },
                        });
                    }
                    if (wrongKeyNextAttachment) {
                        wrongKeyNextAttachment = false;
                        const rotatedKey = new Uint8Array(32).fill(222);
                        const sealed = await sealBinaryBytes(imgBytes, 'e2ee', createBinaryContentEncryption(rotatedKey));
                        return Response.json({
                            blobId: imgRef.blobId,
                            content: { t: 'encrypted', c: base64Module.encodeBase64(sealed) },
                        });
                    }
                    if (plainModeMismatchNextAttachment) {
                        plainModeMismatchNextAttachment = false;
                        return Response.json({
                            blobId: imgRef.blobId,
                            content: { t: 'plain', v: base64Module.encodeBase64(imgBytes) },
                        });
                    }
                }
                return injectFastifyRoute(app, request);
            },
        });

        try {
            const home = homes.homes.home!;
            const uiScope = { serverId: home.id, accountId: reader.id };
            await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: home.serverUrl, credentials: readerCredentials });
            const client = createDiscussionClient({ scope: uiScope, availability: 'available' });
            const repository = getDiscussionRepository({ scope: uiScope, address: { serverId: home.id }, client });
            await repository.refreshDiscussion(discussionId);
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('ready');

            const makePreview = (messageId: string, reference: BinaryBlobReferenceV1, name: string) => {
                const input = createDiscussionAttachmentPreviewInput({
                    repository, client, discussionId, messageId, reference, name, enabled: true,
                });
                if (!('readBytes' in input.source)) throw new Error('Expected resource preview');
                return input.source;
            };

            // 1. Tampered ciphertext refuses fail-closed.
            tamperNextAttachment = true;
            await expect(makePreview(msg1Id, imgRef, 'one.png').readBytes(new AbortController().signal))
                .rejects.toMatchObject({ code: 'binary_content_unavailable' });

            // 2. Rotated / wrong DEK refuses fail-closed.
            wrongKeyNextAttachment = true;
            await expect(makePreview(msg1Id, imgRef, 'one.png').readBytes(new AbortController().signal))
                .rejects.toMatchObject({ code: 'binary_content_unavailable' });

            // 3. Removed attachment (real server removal) refuses with discussion_attachment_removed.
            const removed = await makeOwnerAdapter()({
                actionId: 'discussion.attachment.remove',
                input: { discussionId, messageId: msg2Id, blobId: img2Ref.blobId },
                context: { surface: 'ui', serverId: 'disc-sec' },
            });
            expect(removed).toMatchObject({ blobId: img2Ref.blobId, removedByAccountId: owner.id });
            await expect(makePreview(msg2Id, img2Ref, 'two.png').readBytes(new AbortController().signal))
                .rejects.toMatchObject({ code: 'discussion_attachment_removed' });

            // 4. Mode mismatch refuses fail-closed AND invalidates the held key context (retires lifetime).
            const modePreview = makePreview(msg1Id, imgRef, 'one.png');
            let modeRetired = 0;
            const modeSub = modePreview.lifetime.onRetire(() => { modeRetired++; });
            plainModeMismatchNextAttachment = true;
            await expect(modePreview.readBytes(new AbortController().signal))
                .rejects.toMatchObject({ code: 'binary_account_mode_mismatch' });
            expect(modePreview.lifetime.isCurrent()).toBe(false);
            expect(modeRetired).toBe(1);
            modeSub.dispose();

            // Re-hydrate thread after mode-mismatch invalidation before testing deleted attachment + access revocation.
            await repository.refreshDiscussion(discussionId);
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('ready');

            // 5. Deleted attachment row (404 discussion_not_found from real Fastify) refuses cleanly.
            await db.discussionAttachment.delete({ where: { blobId: img3Ref.blobId } });
            await expect(makePreview(msg3Id, img3Ref, 'three.png').readBytes(new AbortController().signal))
                .rejects.toMatchObject({ code: 'discussion_not_found' });

            // Re-hydrate thread to verify real access revocation from owner.
            await repository.refreshDiscussion(discussionId);
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('ready');

            // 6. Access revoked by owner: real 403/404 from attachment endpoint refuses, purges Discussion, and retires preview.
            const livePreview = makePreview(msg1Id, imgRef, 'one.png');
            let retired = 0;
            const sub = livePreview.lifetime.onRetire(() => { retired++; });
            const revokeRes = await makeOwnerAdapter()({
                actionId: 'discussion.participant.remove',
                input: { discussionId, participant: { kind: 'account', accountId: reader.id } },
                context: { surface: 'ui', serverId: 'disc-sec' },
            });
            expect(revokeRes).toMatchObject({ changed: true, grants: [] });
            await expect(livePreview.readBytes(new AbortController().signal))
                .rejects.toMatchObject({ code: expect.stringMatching(/^(discussion_read_denied|discussion_not_found)$/) });
            expect(livePreview.lifetime.isCurrent()).toBe(false);
            expect(retired).toBe(1);
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('revoked');
            sub.dispose();
        } finally {
            await homes.dispose();
        }
    });

    it('falls back cleanly to canonical verification when message is cold or reference is unverified', async () => {
        const secret = new Uint8Array(32).fill(61);
        const { account: owner, encryption: enc, homeId, currentness } = await createEnrolledE2eeAccount(app, secret);
        const serverReq = createFastifyRequestAdapter(app, owner.id);

        const imgBytes = makePngBytes(7, 4096);
        const imgRef = makeReference(imgBytes);
        const coldBytes = makePngBytes(8, 4096);
        const coldRef = makeReference(coldBytes);
        const makeSeed = (attachmentSource: { reference: BinaryBlobReferenceV1; bytes: Uint8Array; name: string }) =>
            createDiscussionActionAdapter({
                accountE2eeCustody: 'absent',
                scope: { serverId: 'disc-cold', accountId: owner.id },
                serverIdentityId: homeId,
                accountMode: 'e2ee',
                encryption: enc,
                availability: 'available',
                attachmentSources: [{ reference: attachmentSource.reference, source: { kind: 'memory', name: attachmentSource.name, bytes: attachmentSource.bytes } }],
                request: serverReq,
            });
        const created = await makeSeed({ reference: imgRef, bytes: imgBytes, name: 'first.png' })({
            actionId: 'discussion.create',
            input: {
                creationLocalId: randomUUID(),
                title: 'Cold fallback thread',
                firstMessage: { localId: randomUUID(), content: makeAttachmentContent('first.png', imgRef) },
            },
            context: { surface: 'ui', serverId: 'disc-cold' },
        });
        const createdResult = expectCreatedDiscussion(created);
        const discussionId = createdResult.discussion.id;
        const messageId = createdResult.firstMessage.id;

        const httpLog: Array<{ method: string; path: string; status: number }> = [];
        const credentials = {
            token: createServedHomeAccountToken(owner.id, true),
            secret: base64Module.encodeBase64(secret, 'base64url'),
        };
        const homes = await serveAccountHomes({
            homes: [{
                key: 'home',
                serverUrl: 'https://disc-preview-cold.test',
                serverIdentityId: homeId,
                accountId: owner.id,
                accountMode: 'e2ee',
                currentAccount: true,
                credentials,
                encryptionCurrentness: () => currentness,
            }],
            route: request => injectFastifyRoute(app, request, httpLog),
        });

        try {
            const home = homes.homes.home!;
            const uiScope = { serverId: home.id, accountId: owner.id };
            await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: home.serverUrl, credentials });
            const client = createDiscussionClient({ scope: uiScope, availability: 'available' });
            const repository = getDiscussionRepository({ scope: uiScope, address: { serverId: home.id }, client });

            await repository.refreshDiscussion(discussionId);
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('ready');
            const readAttachmentSpy = vi.spyOn(client, 'readAttachment');

            // 1. Cold message (not yet in repository.getSnapshot().threads[discussionId].messages) falls back to canonical readAttachment and succeeds.
            const coldPost = await makeSeed({ reference: coldRef, bytes: coldBytes, name: 'cold.png' })({
                actionId: 'discussion.post',
                input: { discussionId, localId: randomUUID(), content: makeAttachmentContent('cold.png', coldRef) },
                context: { surface: 'ui', serverId: 'disc-cold' },
            });
            const coldPostResult = expectPostedMessage(coldPost, 'Cold post');
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('ready');
            readAttachmentSpy.mockClear();
            const coldPreview = createDiscussionAttachmentPreviewInput({
                repository,
                client,
                discussionId,
                messageId: coldPostResult.message.id,
                reference: coldRef,
                name: 'cold.png',
                enabled: true,
            });
            if (!('readBytes' in coldPreview.source)) throw new Error('Expected resource preview');
            const coldResult = await coldPreview.source.readBytes(new AbortController().signal);
            expect(Buffer.from(previewBytes(coldResult)).equals(Buffer.from(coldBytes))).toBe(true);
            expect(readAttachmentSpy).toHaveBeenCalledTimes(1);

            // 2. Minimal client without readAttachmentBytes falls back to canonical readAttachment and succeeds.
            const legacyClient = { readAttachment: client.readAttachment };
            const legacyPreview = createDiscussionAttachmentPreviewInput({
                repository,
                client: legacyClient,
                discussionId,
                messageId,
                reference: imgRef,
                name: 'first.png',
                enabled: true,
            });
            if (!('readBytes' in legacyPreview.source)) throw new Error('Expected resource preview');
            const bytes = await legacyPreview.source.readBytes(new AbortController().signal);
            expect(Buffer.from(previewBytes(bytes)).equals(Buffer.from(imgBytes))).toBe(true);

            // 3. Unverified / forged reference (wrong sha256) against loaded thread MUST NOT take direct path and MUST refuse fail-closed.
            httpLog.length = 0;
            readAttachmentSpy.mockClear();
            const forgedPreview = createDiscussionAttachmentPreviewInput({
                repository,
                client,
                discussionId,
                messageId,
                reference: { ...imgRef, sha256: '0'.repeat(64) },
                name: 'forged.png',
                enabled: true,
            });
            if (!('readBytes' in forgedPreview.source)) throw new Error('Expected resource preview');
            await expect(forgedPreview.source.readBytes(new AbortController().signal))
                .rejects.toMatchObject({ code: 'discussion_content_unavailable' });
            expect(readAttachmentSpy).toHaveBeenCalledTimes(1);
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('locked');
        } finally {
            await homes.dispose();
        }
    });

    it('enforces saved UI Action policy for discussion.attachment.read on both warm and cold previews with identical refusal code and 0 HTTP calls', async () => {
        const secret = new Uint8Array(32).fill(71);
        const { account: owner, encryption: enc, homeId, currentness } = await createEnrolledE2eeAccount(app, secret);
        const serverReq = createFastifyRequestAdapter(app, owner.id);

        const warmBytes = makePngBytes(11, 4096);
        const warmRef = makeReference(warmBytes);
        const coldBytes = makePngBytes(12, 4096);
        const coldRef = makeReference(coldBytes);
        const makeSeed = (attachmentSource: { reference: BinaryBlobReferenceV1; bytes: Uint8Array; name: string }) =>
            createDiscussionActionAdapter({
                accountE2eeCustody: 'absent',
                scope: { serverId: 'disc-policy', accountId: owner.id },
                serverIdentityId: homeId,
                accountMode: 'e2ee',
                encryption: enc,
                availability: 'available',
                attachmentSources: [{ reference: attachmentSource.reference, source: { kind: 'memory', name: attachmentSource.name, bytes: attachmentSource.bytes } }],
                request: serverReq,
            });
        const created = await makeSeed({ reference: warmRef, bytes: warmBytes, name: 'warm.png' })({
            actionId: 'discussion.create',
            input: {
                creationLocalId: randomUUID(),
                title: 'Action policy admission thread',
                firstMessage: { localId: randomUUID(), content: makeAttachmentContent('warm.png', warmRef) },
            },
            context: { surface: 'ui', serverId: 'disc-policy' },
        });
        const createdResult = expectCreatedDiscussion(created);
        const discussionId = createdResult.discussion.id;
        const warmMessageId = createdResult.firstMessage.id;

        const httpLog: Array<{ method: string; path: string; status: number }> = [];
        const credentials = {
            token: createServedHomeAccountToken(owner.id, true),
            secret: base64Module.encodeBase64(secret, 'base64url'),
        };
        const homes = await serveAccountHomes({
            homes: [{
                key: 'home',
                serverUrl: 'https://disc-preview-policy.test',
                serverIdentityId: homeId,
                accountId: owner.id,
                accountMode: 'e2ee',
                currentAccount: true,
                credentials,
                encryptionCurrentness: () => currentness,
            }],
            route: request => injectFastifyRoute(app, request, httpLog),
        });

        try {
            const home = homes.homes.home!;
            const uiScope = { serverId: home.id, accountId: owner.id };
            await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: home.serverUrl, credentials });
            const client = createDiscussionClient({ scope: uiScope, availability: 'available' });
            const repository = getDiscussionRepository({ scope: uiScope, address: { serverId: home.id }, client });

            // Load warm message into repository; post cold message afterwards so it stays absent from repository.messages.
            await repository.refreshDiscussion(discussionId);
            expect(repository.getSnapshot().threads[discussionId]?.status).toBe('ready');
            const coldPost = await makeSeed({ reference: coldRef, bytes: coldBytes, name: 'cold.png' })({
                actionId: 'discussion.post',
                input: { discussionId, localId: randomUUID(), content: makeAttachmentContent('cold.png', coldRef) },
                context: { surface: 'ui', serverId: 'disc-policy' },
            });
            const coldMessageId = expectPostedMessage(coldPost, 'Cold post').message.id;

            const readBytesSpy = vi.spyOn(client, 'readAttachmentBytes');
            const readAttachmentSpy = vi.spyOn(client, 'readAttachment');

            const readCode = async (messageId: string, reference: BinaryBlobReferenceV1, name: string): Promise<string | null> => {
                const preview = createDiscussionAttachmentPreviewInput({
                    repository, client, discussionId, messageId, reference, name, enabled: true,
                });
                if (!('readBytes' in preview.source)) throw new Error('Expected resource preview');
                try {
                    await preview.source.readBytes(new AbortController().signal);
                    return null;
                } catch (error) {
                    return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'unknown';
                }
            };

            const applyActionSettings = (actions: Record<string, unknown>, version: number) => {
                const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions });
                homes.replaceAccountSettings('home', { settings: { actionsSettingsV1 }, version });
                const state = storage.getState();
                state.applySettings({ ...state.settings, actionsSettingsV1 }, version);
            };

            // 1. Action disabled globally in saved Action settings ({ enabled: false }): warm AND cold refuse identically with 0 HTTP calls.
            applyActionSettings({ 'discussion.attachment.read': { enabled: false } }, 2);
            httpLog.length = 0;
            readBytesSpy.mockClear();
            readAttachmentSpy.mockClear();

            const coldDisabledCode = await readCode(coldMessageId, coldRef, 'cold.png');
            const coldDisabledHttp = httpLog.filter(r => r.path.startsWith(`/v1/discussions/${discussionId}`));
            httpLog.length = 0;
            const warmDisabledCode = await readCode(warmMessageId, warmRef, 'warm.png');
            const warmDisabledHttp = httpLog.filter(r => r.path.startsWith(`/v1/discussions/${discussionId}`));

            expect(coldDisabledCode).toBe('action_disabled');
            expect(warmDisabledCode).toBe(coldDisabledCode);
            expect(readAttachmentSpy).toHaveBeenCalledTimes(1);
            expect(readBytesSpy).toHaveBeenCalledTimes(1);
            expect(coldDisabledHttp).toHaveLength(0);
            expect(warmDisabledHttp).toHaveLength(0);

            // 2. Action disabled on the UI surface ({ disabledSurfaces: ['ui'] }): warm AND cold refuse identically with 0 HTTP calls.
            applyActionSettings({ 'discussion.attachment.read': { disabledSurfaces: ['ui'] } }, 3);
            httpLog.length = 0;
            readBytesSpy.mockClear();
            readAttachmentSpy.mockClear();

            const coldUiDisabledCode = await readCode(coldMessageId, coldRef, 'cold.png');
            const coldUiDisabledHttp = httpLog.filter(r => r.path.startsWith(`/v1/discussions/${discussionId}`));
            httpLog.length = 0;
            const warmUiDisabledCode = await readCode(warmMessageId, warmRef, 'warm.png');
            const warmUiDisabledHttp = httpLog.filter(r => r.path.startsWith(`/v1/discussions/${discussionId}`));

            expect(coldUiDisabledCode).toBe('action_disabled');
            expect(warmUiDisabledCode).toBe(coldUiDisabledCode);
            expect(readAttachmentSpy).toHaveBeenCalledTimes(1);
            expect(readBytesSpy).toHaveBeenCalledTimes(1);
            expect(coldUiDisabledHttp).toHaveLength(0);
            expect(warmUiDisabledHttp).toHaveLength(0);

            // 3. Re-enabling discussion.attachment.read restores warm direct preview in 1 attachment HTTP GET.
            applyActionSettings({}, 4);
            httpLog.length = 0;
            readBytesSpy.mockClear();
            readAttachmentSpy.mockClear();
            const restored = createDiscussionAttachmentPreviewInput({
                repository, client, discussionId, messageId: warmMessageId, reference: warmRef, name: 'warm.png', enabled: true,
            });
            if (!('readBytes' in restored.source)) throw new Error('Expected resource preview');
            const restoredBytes = await restored.source.readBytes(new AbortController().signal);
            expect(Buffer.from(previewBytes(restoredBytes)).equals(Buffer.from(warmBytes))).toBe(true);
            expect(readBytesSpy).toHaveBeenCalledTimes(1);
            expect(readAttachmentSpy).toHaveBeenCalledTimes(0);
            expect(httpLog.filter(r => r.path.startsWith(`/v1/discussions/${discussionId}`))).toHaveLength(1);
        } finally {
            await homes.dispose();
        }
    });
});
