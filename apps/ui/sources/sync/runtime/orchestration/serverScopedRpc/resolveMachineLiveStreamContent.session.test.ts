import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { encodeBase64 } from '@/encryption/base64';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { storage } from '@/sync/domains/state/storage';
import { createMachineLiveStreamSocketTransport } from '@/sync/domains/machines/peer/mediation/stream/socketTransport';
import { Encryption } from '@/sync/encryption/encryption';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { resetSessionByIdHttpReadsForTests } from '@/sync/engine/sessions/sessionByIdHttp';
import { createSessionAccessFixture, createSessionFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { resolveMachineLiveStreamContent } from './resolveMachineLiveStreamContent';

// HTTP is the boundary: Session access projection, key admission and cipher stay real.
const fetchBoundary = vi.hoisted(() => vi.fn());
vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = {
        runtimeFetch: (...args: unknown[]) => fetchBoundary(...args),
        get runtimeFetchManualResponse() { return this.runtimeFetch; },
    };
    return mocked;
});

const initialStorageState = storage.getState();
afterEach(() => {
    fetchBoundary.mockReset();
    resetSessionByIdHttpReadsForTests();
    storage.setState(initialStorageState, true);
});
const requestUrl = (input: unknown) => input instanceof Request ? input.url : String(input);

describe('Session Browser live-stream content', () => {
    it.each(['stored Session', 'installed reader', 'row envelope', 'another Home', 'new Session'] as const)(
        'admits a plain Session report with evidence from $0',
        async evidence => {
            const sessionId = 'mode-session';
            const serverId = 'mode-home';
            const secret = new Uint8Array(32).fill(13);
            const encryption = await Encryption.create(secret);
            if (evidence === 'stored Session' || evidence === 'another Home') {
                storage.getState().applySessions([createSessionFixture({
                    id: sessionId, serverId: evidence === 'stored Session' ? serverId : 'other-home', encryptionMode: 'e2ee',
                })]);
            }
            if (evidence === 'installed reader') {
                await encryption.initializeSessions(new Map([[sessionId, new Uint8Array(32).fill(25)]]), { serverId });
            }
            const response = createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId }));
            fetchBoundary.mockImplementation(async () => Response.json({
                ...response, session: { ...response.session, dataEncryptionKey: evidence === 'row envelope'
                    ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                        suite: 'self', purpose: 'session', contentRoot: deriveAccountContentRootV2(secret),
                        dataKey: new Uint8Array(32).fill(25), randomBytes: length => new Uint8Array(length).fill(7),
                    }), 'base64') : null },
            }));
            const resolveContent = () => resolveMachineLiveStreamContent({
                machineId: 'owner-machine', targetServerId: serverId, targetServerUrl: 'https://mode-home.test',
                token: 'token', credentials: { token: 'token', secret: encodeBase64(secret, 'base64') }, encryption,
            }, sessionId);
            if (evidence === 'another Home' || evidence === 'new Session') {
                await expect(resolveContent()).resolves.toEqual({ mode: 'plain' });
                return;
            }

            const admitted = resolveContent();
            const outcome = admitted.catch(error => error);
            if (evidence === 'stored Session') {
                const emit = vi.fn();
                const deliver = vi.fn();
                const onError = vi.fn();
                const transport = createMachineLiveStreamSocketTransport({
                    emit, deliver, resolveContent: () => admitted, isCurrent: () => true, onError,
                });
                transport.send({
                    v: 1, sourceMachineId: 'owner-machine', targetMachineId: 'owner-machine', viewerSocketId: 'tab',
                    message: { kind: 'sideband_control', control: {
                        v: 1, streamId: 'stream', sourceId: 'viewer', eventId: 'event', kind: 'keyboard_text', text: 'sample input',
                    } },
                });
                await vi.waitFor(() => expect(emit).toHaveBeenCalled());
                expect(emit.mock.calls.map(([wire]) => wire.message.kind)).toEqual(['control']);
                expect(emit).toHaveBeenCalledWith(expect.objectContaining({
                    message: { kind: 'control', control: expect.objectContaining({
                        kind: 'stop', reasonCode: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED,
                    }) },
                }));
                expect(onError).toHaveBeenCalledWith(await outcome);
            }
            expect(await outcome).toBeInstanceOf(AccountModeDowngradeUnverifiedError);
        },
    );

    it('reads the Session through the certificate its Home requires', async () => {
        const sessionId = 'session-protected';
        const response = createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId,
            metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null, access: createSessionAccessFixture('view') }));
        const listener = 'http://127.0.0.1:49177';
        const certificateEndpoint: PreparedHomeCertificateEndpoint = {
            origin: 'https://session-browser.test', bindingId: 'stream-certificate',
            endpoint: {
                leaseId: 'stream-lease',
                requestUrl: upstream => `${listener}${new URL(upstream).pathname}${new URL(upstream).search}`,
                requestHeaders: headers => { const next = new Headers(headers); next.set('x-admission', 'stream'); return next; },
                socketDial: endpoint => ({ endpoint, extraHeaders: {} }),
                isListening: async () => true,
                release: async () => {},
            },
        };
        fetchBoundary.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => (
            requestUrl(input).startsWith(listener) && new Headers(init?.headers).get('x-admission') === 'stream'
                ? Response.json(response) : new Response(null, { status: 400 })
        ));
        await expect(resolveMachineLiveStreamContent({ machineId: 'owner-machine', targetServerId: 'home',
            targetServerUrl: 'https://session-browser.test', token: 'token', credentials: { token: 'token' },
            encryption: null, certificateEndpoint }, sessionId)).resolves.toEqual({ mode: 'plain' });
    });

    it.each(['plain', 'e2ee', 'missing-key'] as const)('uses the shared Session material without opening a Machine key (%s)', async mode => {
        const accountSecret = new Uint8Array(32).fill(7);
        const encryption = await Encryption.create(accountSecret);
        const sessionId = `session-${mode}`;
        const sessionKey = new Uint8Array(32).fill(9);
        const fixture = createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId,
            metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null, access: createSessionAccessFixture('view') }));
        const dataEncryptionKey = mode === 'missing-key' ? null : encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'session',
            suite: 'legacy',
            dataKey: sessionKey, recipientPublicKey: encryption.contentDataKey,
            randomBytes: length => new Uint8Array(length).fill(3),
        }), 'base64');
        const [metadata] = await new AES256Encryption(sessionKey).encrypt([{}]);
        const response = mode === 'plain' ? fixture : V2SessionByIdResponseSchema.parse({ session: {
            ...fixture.session, encryptionMode: 'e2ee', metadataLayoutVersion: 0,
            metadata: encodeBase64(metadata!, 'base64'), dataEncryptionKey,
        } });
        fetchBoundary.mockImplementation(async (input: RequestInfo | URL) => {
            if (requestUrl(input).includes('/machines')) throw new Error('Session Browser must not open Machine material');
            return Response.json(response);
        });
        const content = resolveMachineLiveStreamContent({ machineId: 'owner-machine', targetServerId: 'home',
            targetServerUrl: 'https://session-browser.test', token: 'token',
            credentials: mode === 'plain' ? { token: 'token' } : { token: 'token', secret: encodeBase64(accountSecret, 'base64') },
            encryption: mode === 'plain' ? null : encryption }, sessionId);
        if (mode === 'missing-key') await expect(content).rejects.toMatchObject({ code: 'stream_encryption_material_unavailable' });
        else {
            const resolved = await content;
            expect(resolved.mode).toBe(mode);
            if (resolved.mode === 'e2ee') {
                const cipher = resolved.cipher;
                if (!cipher) throw new Error('Expected the Session cipher');
                const [sealed] = await new AES256Encryption(sessionKey).encrypt([{ frame: 'private browser pixels' }]);
                expect(await cipher.decryptRaw(encodeBase64(sealed!, 'base64'))).toEqual({ frame: 'private browser pixels' });
            }
        }
        expect(fetchBoundary.mock.calls.some(([url]) => requestUrl(url).includes('/machines'))).toBe(false);
    });
});
