import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeSessionKeyDigestV1, openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    createSessionOwnerMetadataV1,
    projectSessionSharedMetadataV1} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import {
    openSessionOwnerDisplayEnvelopeV1,
    openSessionSharedDisplayEnvelopeV1,
    SessionDisplayProjectionV1Schema,
} from '@happier-dev/protocol/sessions';
import { describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createServedHomeAccountToken } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type {
    ServerAccountRequestAuthority,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

import { createHostedSystemSessionEnsurer, createSessionCreateOrLoad, type SessionCreateOrLoadInput } from './hostedSystemSession';

const SERVER_BASIS = Object.freeze({ serverId: 'server-a', generation: 41 });
const ACCOUNT_A_AUTHORITY = {
    scope: { serverId: 'server-a', accountId: 'account-a' },
    context: { token: 'account-a-token' },
} as unknown as ServerAccountRequestAuthority;

function encodeBytes(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes));
}

function createDataKeyCredentials(token = 'token'): AuthCredentials {
    const contentKeyPair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(12));
    return {
        token,
        encryption: {
            publicKey: encodeBytes(contentKeyPair.publicKey),
            machineKey: encodeBytes(contentKeyPair.secretKey),
        },
    };
}

function createLegacyCredentials(token = 'token'): AuthCredentials {
    return {
        token,
        secret: encodeBytes(new Uint8Array(32).fill(13)),
    };
}

function plainOwnerEnvelope(metadata: Readonly<Record<string, unknown>>) {
    const created = createSessionOwnerMetadataV1({ metadata });
    if (!created.ok) throw new Error('test metadata must be supported');
    return createPlainSessionOwnerMetadataEnvelopeV1(created.ownerMetadata);
}

function sessionResponse(input: Readonly<{
    id: string;
    metadata: string;
    ownerMetadata: unknown;
    encryptionMode: 'plain' | 'e2ee';
    dataEncryptionKey: string | null;
    created?: boolean;
}>): Response {
    return new Response(JSON.stringify({
        created: input.created ?? true,
        session: {
            id: input.id,
            seq: 0,
            createdAt: 10,
            updatedAt: 10,
            active: false,
            activeAt: 10,
            encryptionMode: input.encryptionMode,
            metadata: input.metadata,
            metadataVersion: 0,
            metadataLayoutVersion: 1,
            ownerMetadata: input.ownerMetadata,
            share: null,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: input.dataEncryptionKey,
        },
    }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

function createEncryptionFixture() {
    return {
        openEncryption: vi.fn(async (key: Uint8Array | null) => ({
            encrypt: vi.fn(async ([value]: unknown[]) => [
                new TextEncoder().encode(`sealed:${key ? [...key].join(',') : 'legacy'}:${JSON.stringify(value)}`),
            ]),
        })),
        sealOwnResourceDataKey: vi.fn(async (key: Uint8Array) =>
            new Uint8Array([...key].reverse())),
    };
}

describe('createHostedSystemSessionEnsurer', () => {
    it('seals current-only layout-1 owner metadata and display on the existing SELF birth request', async () => {
        const credentials = createLegacyCredentials();
        const contentRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(13));
        const material = { type: 'contentRoot' as const, contentRoot };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const routes: string[] = [];
        const result = await createSessionCreateOrLoad({
            credentials, accountMode: 'e2ee', encryption,
            accountOwnerContent: { material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 123 }) },
            selfBirthTarget: { machineId: 'target-machine', installationId: 'target-installation' },
            tag: 'current-owner', metadata: { name: 'Rooted Session', path: '/private/birth' },
            randomBytes: tweetnacl.randomBytes, assertCurrent: () => {},
            request: async (path, init) => {
                routes.push(path);
                const body = JSON.parse(String(init.body));
                const dataKey = await encryption.decryptEncryptionKey(body.dataEncryptionKey, { dataKeyPurpose: 'session' });
                if (!dataKey) throw new Error('Expected the Session data key');
                expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', material, envelope: body.ownerMetadata }))
                    .toMatchObject({ ok: true, ownerMetadata: { workspace: { path: '/private/birth' },
                        sessionId: body.preparedFinalSessionId, sessionKeyDigest: computeSessionKeyDigestV1(body.preparedFinalSessionId, dataKey) } });
                expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', material, envelope: body.displayProjectionV1.owner }))
                    .toMatchObject({ ok: true });
                return sessionResponse({
                    id: 'known-by-home', metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata,
                    dataEncryptionKey: body.dataEncryptionKey, encryptionMode: 'e2ee', created: false,
                });
            },
        });
        expect(result).toMatchObject({ disposition: 'rejoined', session: { id: 'known-by-home' } });
        expect(routes).toEqual(['/v1/sessions']);
    });

    it('sends a purpose-bound SELF envelope before the Home allocates a Session ID', async () => {
        const credentials = createLegacyCredentials();
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const routes: string[] = [];
        const result = await createSessionCreateOrLoad({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials),
            credentials, accountMode: 'e2ee', encryption,
            selfBirthTarget: { machineId: 'target-machine', installationId: 'target-installation' },
            tag: 'self-birth', metadata: { name: 'Rooted Session' }, randomBytes: tweetnacl.randomBytes, assertCurrent: () => {},
            request: async (path, init) => {
                routes.push(path);
                expect(new Headers(init.headers).get(SESSION_LAUNCH_HEADER_V1)).toBe(
                    JSON.stringify({ machineId: 'target-machine', installationId: 'target-installation' }));
                const body = JSON.parse(String(init.body));
                expect(body).not.toHaveProperty('sessionId');
                const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(body.dataEncryptionKey);
                expect(envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
                const dataKey = await encryption.decryptEncryptionKey(body.dataEncryptionKey, { dataKeyPurpose: 'session' });
                expect(dataKey).toBeInstanceOf(Uint8Array);
                const codec = await encryption.openEncryption(dataKey);
                const metadata = { name: 'Rooted Session' };
                expect(await codec.decrypt([decodeBase64(body.sharedMetadata.ciphertext, 'base64')]))
                    .toEqual([projectSessionSharedMetadataV1({ metadata, agentState: null })]);
                return sessionResponse({ id: 'allocated-by-home', metadata: body.sharedMetadata.ciphertext,
                    ownerMetadata: body.ownerMetadata, encryptionMode: 'e2ee', dataEncryptionKey: body.dataEncryptionKey });
            },
        });
        expect(result).toMatchObject({ disposition: 'created', session: { id: 'allocated-by-home' } });
        expect(routes).toEqual(['/v1/sessions']);
    });

    it.each(['plain', 'e2ee'] as const)('publishes only timing from opened private birth metadata (%s)', async accountMode => {
        let posted: Record<string, unknown> | undefined;
        const credentials = accountMode === 'plain' ? { token: 'requester-token' } : createDataKeyCredentials();
        const encryption = accountMode === 'e2ee' ? await createEncryptionFromAuthCredentials(credentials) : null;
        await createSessionCreateOrLoad({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture(accountMode, credentials),
            credentials, accountMode, encryption,
            tag: 'timing-birth', metadata: { path: '/private-workspace', host: 'private-host',
                forkV1: { v: 1, parentSessionId: 'private-parent', parentCutoffSeqInclusive: 7,
                    strategy: 'private-strategy', requestId: 'private-request', createdAtMs: 123 } },
            randomBytes: length => new Uint8Array(length).fill(4), assertCurrent: () => {},
            // Home is the boundary; envelope and timing preparation remain real.
            request: async (_path, init) => {
                expect(new Headers(init.headers).has(SESSION_LAUNCH_HEADER_V1)).toBe(false);
                const body = JSON.parse(String(init.body));
                posted = body;
                return sessionResponse({ id: 'timing-birth', metadata: body.sharedMetadata.ciphertext,
                    ownerMetadata: body.ownerMetadata, encryptionMode: accountMode, dataEncryptionKey: body.dataEncryptionKey });
            },
        });
        expect(posted?.usageTimingV1).toEqual({ v: 1,
            metadata: { v: 1, minMs: 123, maxMs: 123 },
            agentState: { v: 1, minMs: null, maxMs: null } });
    });

    it.each(['plain', 'e2ee'] as const)('creates a template Session with the ordinary Account bearer (%s)', async accountMode => {
        const tag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'browser-template-copy' });
        let posted: Record<string, unknown> | undefined;
        const result = await createSessionCreateOrLoad({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture(accountMode, accountMode === 'plain' ? { token: 'requester-token' } : createDataKeyCredentials('requester-token')),
            credentials: accountMode === 'plain' ? { token: 'requester-token' } : createDataKeyCredentials('requester-token'),
            accountMode, encryption: accountMode === 'e2ee' ? createEncryptionFixture() : null,
            tag, metadata: { name: 'My copy' }, randomBytes: length => new Uint8Array(length).fill(4), assertCurrent: () => {},
            request: async (_path, init) => {
                const body = JSON.parse(String(init.body));
                posted = body;
                expect(new Headers(init.headers).get('Authorization')).toBe('Bearer requester-token');
                return sessionResponse({ id: 'committed-bot', metadata: body.sharedMetadata.ciphertext,
                    ownerMetadata: body.ownerMetadata, encryptionMode: accountMode, dataEncryptionKey: body.dataEncryptionKey });
            },
        });
        expect(posted).not.toHaveProperty('templateRequesterAuthorization');
        expect(result).toMatchObject({ disposition: 'created', session: { id: 'committed-bot', encryptionMode: accountMode } });
    });
    it('refuses a plain birth receipt for an encrypted App Session', async () => {
        const credentials = createLegacyCredentials();
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        await expect(createSessionCreateOrLoad({
            credentials, accountMode: 'e2ee', encryption,
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials),
            tag: 'encrypted-app-birth', metadata: { name: 'Encrypted Session' },
            randomBytes: tweetnacl.randomBytes, assertCurrent: () => {},
            request: async (_path, init) => {
                const body = JSON.parse(String(init.body));
                expect(body.encryptionMode).toBe('e2ee');
                return sessionResponse({
                    id: body.preparedFinalSessionId, metadata: '{"v":1}', ownerMetadata: body.ownerMetadata,
                    encryptionMode: 'plain', dataEncryptionKey: null,
                });
            },
        })).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
    });

    it('returns the server-selected row and refuses stale requester preparation', async () => {
        let current = true;
        const input = {
            credentials: { token: 'requester-token' }, accountMode: 'plain', encryption: null,
            accountOwnerContent: { material: null, writePolicy: admitAccountWritePolicy({ mode: 'plain' }) },
            tag: 'action:requester-creation', metadata: {},
            randomBytes: (length: number) => new Uint8Array(length),
            assertCurrent: () => { if (!current) throw new Error('scope_changed'); },
            request: async () => sessionResponse({ id: 'returned-session', metadata: '{}',
                ownerMetadata: plainOwnerEnvelope({ name: 'Retained row' }), encryptionMode: 'plain',
                dataEncryptionKey: null, created: false }),
        } satisfies SessionCreateOrLoadInput;
        const result = await createSessionCreateOrLoad(input);
        expect(result).toMatchObject({ disposition: 'rejoined', session: { id: 'returned-session',
            ownerMetadata: plainOwnerEnvelope({ name: 'Retained row' }), dataEncryptionKey: null } });
        await expect(createSessionCreateOrLoad({ ...input, request: async () => {
            current = false;
            return input.request();
        } })).rejects.toThrow('scope_changed');
    });
    it('binds create/load dispatch to the captured account credential and server generation', async () => {
        const credentials = createDataKeyCredentials('account-a-token');
        const request = vi.fn(async (...args: unknown[]) => {
            const init = args[1] as RequestInit | undefined;
            const authority = args[2] as {
                expectedActiveServer?: { serverId?: string; generation?: number };
            } | undefined;
            const headers = new Headers(init?.headers);
            expect(headers.get('Authorization')).toBe('Bearer account-a-token');
            expect(authority?.expectedActiveServer).toEqual({
                serverId: 'server-a',
                generation: 41,
            });
            const body = JSON.parse(String(init?.body));
            return sessionResponse({
                id: 'history-account-a',
                metadata: body.sharedMetadata.ciphertext,
                ownerMetadata: body.ownerMetadata,
                encryptionMode: 'e2ee',
                dataEncryptionKey: body.dataEncryptionKey,
            });
        });
        const hydrate = vi.fn(async (sessionId: string) => ({
            kind: 'available' as const,
            sessionId,
        }));
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'e2ee' as const })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length).fill(3)),
            request,
            hydrate,
            isScopeCurrent: vi.fn(() => true),
        });
        const input = {
            scopeKey: 'server-a/account-a',
            credentials,
            encryption: createEncryptionFixture(),
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1 as const, key: 'voice_transcript_history', hidden: true },
            },
        };

        await expect(ensurer.ensure(input)).resolves.toEqual({
            sessionId: 'history-account-a',
        });
        expect(hydrate).toHaveBeenCalledWith(
            'history-account-a',
            ACCOUNT_A_AUTHORITY,
        );
    });

    it('creates and hydrates an inactive plaintext hosted system session', async () => {
        const encryption = createEncryptionFixture();
        const hydrate = vi.fn(async () => ({ kind: 'available' as const, sessionId: 'history-plain' }));
        const request = vi.fn(async (_path: string, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body));
            const createdOwner = createSessionOwnerMetadataV1({
                metadata: {
                    systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
                },
            });
            expect(createdOwner.ok).toBe(true);
            if (!createdOwner.ok) throw new Error('test metadata must be supported');
            expect(body).toEqual({
                tag: 'system:voice-transcript-history:v1',
                metadataLayoutVersion: 1,
                sharedMetadata: {
                    ciphertext: JSON.stringify(projectSessionSharedMetadataV1({
                        metadata: {
                            systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
                        },
                        agentState: null,
                    })),
                },
                ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(
                    createdOwner.ownerMetadata,
                ),
                displayProjectionV1: {
                    v: 1,
                    sourceMetadataVersion: 0,
                    metadataLayoutVersion: 1,
                    shared: { t: 'plain', v: { v: 1, audience: 'shared', purpose: 'session_shared_display', display: { v: 1 } } },
                    owner: { t: 'plain', v: { v: 1, audience: 'owner', purpose: 'session_owner_display', display: { v: 1, hiddenSystemSession: true } } },
                },
                agentState: null,
                usageTimingV1: { v: 1,
                    metadata: { v: 1, minMs: null, maxMs: null },
                    agentState: { v: 1, minMs: null, maxMs: null } },
                dataEncryptionKey: null,
                encryptionMode: 'plain',
            });
            return sessionResponse({
                id: 'history-plain',
                metadata: body.sharedMetadata.ciphertext,
                ownerMetadata: body.ownerMetadata,
                encryptionMode: 'plain',
                dataEncryptionKey: null,
            });
        });
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'plain' as const })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length).fill(7)),
            request,
            hydrate,
            isScopeCurrent: vi.fn(() => true),
        });

        await expect(ensurer.ensure({
            scopeKey: 'server-a/account-a',
            credentials: { token: 'token', secret: 'secret' },
            encryption,
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
            },
        })).resolves.toEqual({ sessionId: 'history-plain' });

        expect(encryption.openEncryption).not.toHaveBeenCalled();
        expect(encryption.sealOwnResourceDataKey).not.toHaveBeenCalled();
        expect(hydrate).toHaveBeenCalledWith(
            'history-plain',
            ACCOUNT_A_AUTHORITY,
        );
    });

    it('uses a per-session data key for data-key credentials and hydrates the canonical race winner', async () => {
        const encryption = createEncryptionFixture();
        const credentials = createDataKeyCredentials();
        const request = vi.fn(async (_path: string, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body));
            const dataKey = encryption.sealOwnResourceDataKey.mock.calls[0]?.[0];
            expect(dataKey).toBeInstanceOf(Uint8Array);
            if (!dataKey) throw new Error('Expected canonical resource data key');
            expect(body.encryptionMode).toBe('e2ee');
            expect(body.metadataLayoutVersion).toBe(1);
            expect(body.sharedMetadata).toEqual({
                ciphertext: btoa(`sealed:${[...dataKey].join(',')}:${JSON.stringify(
                    projectSessionSharedMetadataV1({
                        metadata: {
                            systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
                        },
                        agentState: null,
                    }),
                )}`),
            });
            expect(body.ownerMetadata).toMatchObject({
                t: 'encrypted',
                c: expect.any(String),
            });
            expect(body.agentState).toBeNull();
            expect(body).not.toHaveProperty('metadata');
            expect(body.dataEncryptionKey).toBe(
                btoa(String.fromCharCode(...[...dataKey].reverse())),
            );
            return sessionResponse({
                id: 'history-race-winner',
                metadata: body.sharedMetadata.ciphertext,
                ownerMetadata: body.ownerMetadata,
                encryptionMode: 'e2ee',
                dataEncryptionKey: 'server-winner-envelope',
            });
        });
        const hydrate = vi.fn(async () => ({
            kind: 'available' as const,
            sessionId: 'history-race-winner',
        }));
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'e2ee' as const })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length).fill(8)),
            request,
            hydrate,
            isScopeCurrent: vi.fn(() => true),
        });

        await expect(ensurer.ensure({
            scopeKey: 'server-a/account-a',
            credentials,
            encryption,
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
            },
        })).resolves.toEqual({ sessionId: 'history-race-winner' });

        const dataKey = encryption.sealOwnResourceDataKey.mock.calls[0]?.[0];
        expect(dataKey).toBeInstanceOf(Uint8Array);
        expect(encryption.openEncryption).toHaveBeenCalledWith(dataKey);
        expect(hydrate).toHaveBeenCalledWith(
            'history-race-winner',
            ACCOUNT_A_AUTHORITY,
        );
    });

    it.each(['legacy', 'dataKey'] as const)('creates transferable fresh display envelopes for restored %s credentials without a Session ID', async (credentialType) => {
        const credentials = credentialType === 'legacy' ? createLegacyCredentials() : createDataKeyCredentials();
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const restoredEncryption = await createEncryptionFromAuthCredentials(credentials);
        const request = vi.fn(async (_path: string, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body));
            expect(body.encryptionMode).toBe('e2ee');
            expect(body.dataEncryptionKey).toEqual(expect.any(String));
            const openedDataKey = await restoredEncryption.decryptEncryptionKey(
                body.dataEncryptionKey, { dataKeyPurpose: undefined },
            );
            expect(openedDataKey).toBeInstanceOf(Uint8Array);
            expect(openedDataKey).toHaveLength(32);
            if (!openedDataKey) throw new Error('Expected the created Session content key');
            const display = SessionDisplayProjectionV1Schema.parse(body.displayProjectionV1);
            expect(display).toMatchObject({ sourceMetadataVersion: 0, metadataLayoutVersion: 1,
                shared: { t: 'encrypted' }, owner: { t: 'encrypted' } });
            const sessionEncryptor = await restoredEncryption.openEncryption(openedDataKey);
            expect(await openSessionSharedDisplayEnvelopeV1({
                sessionMode: 'e2ee', envelope: display.shared,
                decryptPayload: async (ciphertext) => (await sessionEncryptor
                    .decrypt([decodeBase64(ciphertext, 'base64')]))[0],
            })).toEqual({ ok: true, display: { v: 1, summaryText: 'Shared title' } });
            expect(openSessionOwnerDisplayEnvelopeV1({
                accountMode: 'e2ee', envelope: display.owner,
                material: resolveAccountScopedCryptoMaterialFromCredentials(credentials),
            })).toEqual({ ok: true, display: { v: 1, path: '/private/project', host: 'owner-host',
                homeDir: '/private/home', name: 'Private name', hiddenSystemSession: true } });
            expect(openSessionOwnerDisplayEnvelopeV1({
                accountMode: 'e2ee', envelope: display.owner,
                material: { type: 'legacy', secret: openedDataKey },
            })).toMatchObject({ ok: false });
            expect(body).not.toHaveProperty('sessionId');
            expect(body).not.toHaveProperty('id');
            return sessionResponse({
                id: 'history-legacy-e2ee',
                metadata: body.sharedMetadata.ciphertext,
                ownerMetadata: body.ownerMetadata,
                encryptionMode: 'e2ee',
                dataEncryptionKey: body.dataEncryptionKey,
            });
        });
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'e2ee' as const })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length).fill(9)),
            request,
            hydrate: vi.fn(async (sessionId: string) => ({
                kind: 'available' as const,
                sessionId,
            })),
            isScopeCurrent: vi.fn(() => true),
        });

        await ensurer.ensure({
            scopeKey: 'server-a/account-a',
            credentials,
            encryption,
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
                path: '/private/project', host: 'owner-host', homeDir: '/private/home', name: 'Private name',
                summary: { text: 'Shared title', updatedAt: 1 },
            },
        });

    });

    it('does not create an E2EE hosted session when the owner envelope cannot be sealed', async () => {
        const encryption = {
            ...createEncryptionFixture(),
            sealOwnResourceDataKey: vi.fn(async () => null),
        };
        const request = vi.fn();

        await expect(createSessionCreateOrLoad({
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', createLegacyCredentials()),
            credentials: createLegacyCredentials(),
            accountMode: 'e2ee',
            encryption,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
            },
            randomBytes: (length: number) => new Uint8Array(length).fill(9),
            request,
            assertCurrent: () => undefined,
        })).rejects.toThrow('Account encryption material is required');

        expect(encryption.openEncryption).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
    });

    it.each([
        { accountMode: 'plain', historyMode: 'e2ee' },
        { accountMode: 'e2ee', historyMode: 'plain' },
    ] as const)('loads retained Voice history ($historyMode) for a $accountMode Account', async ({ accountMode, historyMode }) => {
        const credentials = accountMode === 'e2ee' ? createDataKeyCredentials() : { token: 'token' };
        const hydrate = vi.fn(async () => ({
            kind: 'available' as const,
            sessionId: 'history-retained',
        }));
        const request = vi.fn(async (_path: string, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body));
            expect(body.encryptionMode).toBe(accountMode);
            return sessionResponse({
                id: 'history-retained',
                metadata: body.sharedMetadata.ciphertext,
                ownerMetadata: body.ownerMetadata,
                encryptionMode: historyMode,
                dataEncryptionKey: historyMode === 'e2ee' ? 'retained-session-key' : null,
                created: false,
            });
        });
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: accountMode })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length)),
            request,
            hydrate,
            isScopeCurrent: vi.fn(() => true),
        });

        await expect(ensurer.ensure({
            scopeKey: 'server-a/account-a',
            credentials,
            encryption: accountMode === 'e2ee' ? createEncryptionFixture() : null,
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
            },
        })).resolves.toEqual({ sessionId: 'history-retained' });
        expect(hydrate).toHaveBeenCalledWith(
            'history-retained',
            ACCOUNT_A_AUTHORITY,
        );
    });

    it('coalesces only concurrent acquisition and allows deletion followed by recreation', async () => {
        const encryption = createEncryptionFixture();
        let resolveFirst!: (response: Response) => void;
        const firstResponse = new Promise<Response>((resolve) => {
            resolveFirst = resolve;
        });
        const request = vi.fn()
            .mockImplementationOnce(async () => await firstResponse)
            .mockImplementationOnce(async (_path: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body));
                return sessionResponse({
                    id: 'history-recreated',
                    metadata: body.sharedMetadata.ciphertext,
                    ownerMetadata: body.ownerMetadata,
                    encryptionMode: 'plain',
                    dataEncryptionKey: null,
                });
            });
        const hydrate = vi.fn(async (sessionId: string) => ({
            kind: 'available' as const,
            sessionId,
        }));
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'plain' as const })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length)),
            request,
            hydrate,
            isScopeCurrent: vi.fn(() => true),
        });
        const input = {
            scopeKey: 'server-a/account-a',
            credentials: { token: 'token', secret: 'secret' } as const,
            encryption,
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1 as const, key: 'voice_transcript_history', hidden: true },
            },
        };

        const first = ensurer.ensure(input);
        const concurrent = ensurer.ensure(input);
        await vi.waitFor(() => {
            expect(request).toHaveBeenCalledTimes(1);
        });
        resolveFirst(sessionResponse({
            id: 'history-original',
            metadata: JSON.stringify(projectSessionSharedMetadataV1({
                metadata: input.metadata,
                agentState: null,
            })),
            ownerMetadata: plainOwnerEnvelope(input.metadata),
            encryptionMode: 'plain',
            dataEncryptionKey: null,
        }));
        await expect(Promise.all([first, concurrent])).resolves.toEqual([
            { sessionId: 'history-original' },
            { sessionId: 'history-original' },
        ]);

        await expect(ensurer.ensure(input)).resolves.toEqual({
            sessionId: 'history-recreated',
        });
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('rejects unavailable hydration and does not retain a failed acquisition', async () => {
        const encryption = createEncryptionFixture();
        const request = vi.fn(async (_path: string, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body));
            return sessionResponse({
                id: 'history-unavailable',
                metadata: body.sharedMetadata.ciphertext,
                ownerMetadata: body.ownerMetadata,
                encryptionMode: 'plain',
                dataEncryptionKey: null,
            });
        });
        const hydrate = vi.fn()
            .mockResolvedValueOnce({
                kind: 'retryable_failure' as const,
                sessionId: 'history-unavailable',
                cause: 'server_unavailable' as const,
            })
            .mockResolvedValueOnce({
                kind: 'available' as const,
                sessionId: 'history-unavailable',
            });
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'plain' as const })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length)),
            request,
            hydrate,
            isScopeCurrent: vi.fn(() => true),
        });
        const input = {
            scopeKey: 'server-a/account-a',
            credentials: { token: 'token', secret: 'secret' } as const,
            encryption,
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1 as const, key: 'voice_transcript_history', hidden: true },
            },
        };

        await expect(ensurer.ensure(input)).rejects.toThrow('could not be hydrated');
        await expect(ensurer.ensure(input)).resolves.toEqual({
            sessionId: 'history-unavailable',
        });
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('does not relabel a current invalid-params 400 as an upgrade failure', async () => {
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'plain' as const })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length)),
            request: vi.fn(async () => new Response(JSON.stringify({
                error: 'invalid-params',
            }), {
                status: 400,
                headers: { 'Content-Type': 'application/json' },
            })),
            hydrate: vi.fn(),
            isScopeCurrent: vi.fn(() => true),
        });

        await expect(ensurer.ensure({
            scopeKey: 'server-a/account-a',
            credentials: { token: 'token' },
            encryption: null,
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
            },
        })).rejects.toEqual(expect.not.objectContaining({
            code: 'client-upgrade-required',
        }));
    });

    it('rejects a successful layout-zero create-or-load response before hydration', async () => {
        const hydrate = vi.fn();
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: vi.fn(async () => ({ mode: 'plain' as const })),
            randomBytes: vi.fn((length: number) => new Uint8Array(length)),
            request: vi.fn(async () => new Response(JSON.stringify({
                created: false,
                session: {
                    id: 'legacy-layout-zero',
                    seq: 0,
                    createdAt: 10,
                    updatedAt: 10,
                    active: false,
                    activeAt: 10,
                    encryptionMode: 'plain',
                    metadata: '{}',
                    metadataVersion: 0,
                    agentState: null,
                    agentStateVersion: 0,
                    dataEncryptionKey: null,
                },
            }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            })),
            hydrate,
            isScopeCurrent: vi.fn(() => true),
        });

        await expect(ensurer.ensure({
            scopeKey: 'server-a/account-a',
            credentials: { token: 'token' },
            encryption: null,
            serverBasis: SERVER_BASIS,
            authority: ACCOUNT_A_AUTHORITY,
            tag: 'system:voice-transcript-history:v1',
            metadata: {
                systemSessionV1: { v: 1, key: 'voice_transcript_history', hidden: true },
            },
        })).rejects.toThrow('Invalid Session create/load response');
        expect(hydrate).not.toHaveBeenCalled();
    });
});


it.each([{ accountMode: 'plain', recipientReady: false }, { accountMode: 'e2ee', recipientReady: false },
    { accountMode: 'e2ee', recipientReady: true }] as const)('preserves selected access, organization and Team binding on atomic browser birth ($accountMode/$recipientReady)', async ({ accountMode, recipientReady }) => {
    const credentials = accountMode === 'plain' ? { token: 'token' } : createDataKeyCredentials();
    const encryption = accountMode === 'plain' ? null : await createEncryptionFromAuthCredentials(credentials);
    const initialAccess = { grants: [{ subject: { kind: 'account' as const, accountId: 'recipient' }, accessLevel: 'view' as const, canApprovePermissions: false }] };
    const organizationPlacement = { folderId: 'folder', tagIds: ['tag'] };
    const homeId = 'srv_browser_birth';
    const recoverySecret = new Uint8Array(32).fill(52);
    const signedXWingRecipient = recipientReady ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId, accountId: 'recipient', recoverySecret, randomBytes: tweetnacl.randomBytes,
    }) : null;
    const calls: string[] = [];
    let posted: unknown;
    await createSessionCreateOrLoad({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture(accountMode, credentials), credentials, accountMode, encryption, tag: 'selected-birth', metadata: { name: 'Bot' },
        initialAccess, primaryTeamId: 'team', organizationPlacement, teamCredentialBindings: [], manager: { sessionId: 'lead' },
        recipientHomeId: homeId,
        randomBytes: tweetnacl.randomBytes, assertCurrent: () => {},
        request: async (path, init) => {
            calls.push(path);
            if (path === '/v2/sessions/access-grants/prepare-initial-recipient') return Response.json(signedXWingRecipient ? {
                kind: 'other', recipientAccountId: 'recipient', recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk,
                pqEnrollment: signedXWingRecipient,
            } : { kind: 'unavailable', recipientAccountId: 'recipient', reason: 'encryption_setup_required' });
            const body = JSON.parse(String(init.body)); posted = body;
            if (recipientReady) {
                const key = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(body.initialAccess.grants[0].accountEnvelopeInput.encryptedDataKey, 'base64'),
                    recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret))),
                    kem: await loadXWingDraft11(), purpose: 'session' });
                expect(key).toEqual(await encryption!.decryptEncryptionKey(body.dataEncryptionKey, { dataKeyPurpose: undefined }));
                const codec = await encryption!.openEncryption(key);
                const [shared] = await codec.decrypt([decodeBase64(body.sharedMetadata.ciphertext, 'base64')]);
                expect(shared).toMatchObject({ teamShareStatementV1: { v: 1, teamIds: ['team'] } });
            }
            return sessionResponse({ id: 'selected-bot', metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata,
                encryptionMode: accountMode, dataEncryptionKey: body.dataEncryptionKey });
        },
    });
    expect(posted).toMatchObject({ initialAccess, primaryTeamId: 'team', organizationPlacement, teamCredentialBindings: [], manager: { sessionId: 'lead' } });
    expect(calls).toEqual(accountMode === 'plain' ? ['/v1/sessions'] : ['/v2/sessions/access-grants/prepare-initial-recipient', '/v1/sessions']);
});

describe('hosted system Session key format', () => {
    const HISTORY_METADATA = { systemSessionV1: { v: 1 as const, key: 'voice_transcript_history', hidden: true } };

    /** Ensures the Voice history Session through the real owner-content resolver; Home's HTTP is the boundary. */
    async function ensureHistorySession(input: Readonly<{
        credentials: AuthCredentials;
        homeIdentityId?: string;
        encryption: Awaited<ReturnType<typeof createEncryptionFromAuthCredentials>>;
        currentness: Pick<AccountEncryptionIdentity, 'mode'> & Partial<AccountEncryptionIdentity>;
        retainedEnvelope?: string;
        refuseFresh?: true;
    }>): Promise<Readonly<{ dataEncryptionKey: string; launchHeader: string | null; ownerMetadata: unknown }>> {
        let posted: Readonly<{ dataEncryptionKey: string; launchHeader: string | null; ownerMetadata: unknown }> | undefined;
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: async () => input.currentness,
            randomBytes: tweetnacl.randomBytes,
            request: async (_path, init) => {
                const body = JSON.parse(String(init.body));
                posted = { dataEncryptionKey: body.dataEncryptionKey, ownerMetadata: body.ownerMetadata,
                    launchHeader: new Headers(init.headers).get(SESSION_LAUNCH_HEADER_V1) };
                if (input.refuseFresh) return Response.json({
                    error: 'The Session owner metadata format is unavailable', code: 'metadata_privacy_upgrade_required',
                }, { status: 409 });
                return sessionResponse({ id: input.retainedEnvelope ? 'retained-voice-history' : 'voice-history',
                    metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata, encryptionMode: 'e2ee',
                    dataEncryptionKey: input.retainedEnvelope ?? body.dataEncryptionKey, created: input.retainedEnvelope === undefined });
            },
            hydrate: async sessionId => ({ kind: 'available' as const, sessionId }),
            isScopeCurrent: () => true,
        });
        const result = ensurer.ensure({ scopeKey: 'server-a/account-a', credentials: input.credentials, encryption: input.encryption,
            serverBasis: SERVER_BASIS, authority: ACCOUNT_A_AUTHORITY, ...(input.homeIdentityId ? { homeIdentityId: input.homeIdentityId } : {}),
            tag: 'system:voice-transcript-history:v1',
            metadata: HISTORY_METADATA });
        if (input.refuseFresh) {
            await expect(result).rejects.toMatchObject({ status: 409, code: 'metadata_privacy_upgrade_required' });
        } else {
            await expect(result).resolves.toEqual({ sessionId: input.retainedEnvelope ? 'retained-voice-history' : 'voice-history' });
        }
        if (!posted) throw new Error('Expected one Session birth request');
        return posted;
    }

    it('writes Voice history from a content-only linked device after recovery rotation', async () => {
        const secret = new Uint8Array(32).fill(17);
        const locator = new Uint8Array(32).fill(29);
        const rotatedRoot = deriveAccountContentRootV2(secret);
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(rotatedRoot));
        const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey);
        const signingKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(locator);
        const admission = { signingKeyFingerprint, contentKeyFingerprint: rotatedContentKeyFingerprint,
            readHistory: { readContent: async () => { throw new Error('A new Session needs no recovery history'); } } };
        const token = createServedHomeAccountToken('rotated-account', true);
        const credentials = { token, rotatedContent: { contentRoot: encodeBase64(rotatedRoot), recoveryLocator: encodeBase64(locator) } };
        const encryption = await createEncryptionFromAuthCredentials(credentials, admission);
        const pairedKeys = tweetnacl.box.keyPair();
        const otherDevice = await createEncryptionFromAuthCredentials({ token, encryption: {
            publicKey: encodeBase64(pairedKeys.publicKey), machineKey: encodeBase64(pairedKeys.secretKey),
            contentRoot: encodeBase64(rotatedRoot) } }, admission);
        try {
            const posted = await ensureHistorySession({ credentials, encryption, currentness: {
                mode: 'e2ee', updatedAt: 1, signingKeyFingerprint,
                contentKeyFingerprint: signingKeyFingerprint, rotatedContentKeyFingerprint, accountScopedWriteV2At: 12,
            } });
            expect(posted.launchHeader).toBeNull();
            const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(posted.dataEncryptionKey);
            expect(envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
            const creatorKey = await encryption.decryptEncryptionKey(posted.dataEncryptionKey, { dataKeyPurpose: 'session' });
            const otherDeviceKey = await otherDevice.decryptEncryptionKey(posted.dataEncryptionKey, { dataKeyPurpose: 'session' });
            // Booleans only: a failing matcher must never print key bytes.
            expect(creatorKey instanceof Uint8Array && otherDeviceKey instanceof Uint8Array
                && encodeBase64(creatorKey) === encodeBase64(otherDeviceKey)).toBe(true);
        } finally {
            encryption.retireAccountMaterial();
            otherDevice.retireAccountMaterial();
        }
    });

    it('uses the enrolled root for Voice history while its owner metadata still uses the predecessor policy', async () => {
        const recoverySecret = new Uint8Array(32).fill(41);
        const accountId = 'account-a';
        const homeId = 'srv_hosted_history';
        const token = createServedHomeAccountToken(accountId, true);
        const root = deriveAccountContentRootV2(recoverySecret);
        const accountCredentials = createDataKeyCredentials(token);
        if (!('encryption' in accountCredentials) || !accountCredentials.encryption) throw new Error('Expected paired credentials');
        const credentials = { token, encryption: { ...accountCredentials.encryption, contentRoot: encodeBase64(root) } };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
            homeId, accountId, recoverySecret, randomBytes: tweetnacl.randomBytes,
        });
        try {
            const posted = await ensureHistorySession({ credentials, encryption, homeIdentityId: homeId, currentness: {
                mode: 'e2ee', accountScopedWriteV2At: null, pqEnrollmentAvailable: true,
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(credentials.encryption.publicKey, 'base64')),
                signedXWingRecipient: enrollment,
            } });
            expect(posted.launchHeader).toBeNull();
            const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(posted.dataEncryptionKey);
            expect(envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
            expect(envelope && openEncryptedDataKeyEnvelopeV1({ envelope, contentRoot: root, purpose: 'session' }) !== null).toBe(true);
            expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: posted.ownerMetadata,
                material: { type: 'dataKey', machineKey: decodeBase64(credentials.encryption.machineKey, 'base64') },
            })).toMatchObject({ ok: true, ownerMetadata: { system: { systemSessionV1: HISTORY_METADATA.systemSessionV1 } } });
        } finally {
            encryption.retireAccountMaterial();
        }
    });

    it.each(['enrolled', 'unchanged'] as const)('prepares Voice history once more when Home refuses the older key format (Account then %s)', async then => {
        const recoverySecret = new Uint8Array(32).fill(41);
        const accountId = 'account-a';
        const homeId = 'srv_hosted_history';
        const token = createServedHomeAccountToken(accountId, true);
        const { encryption: keys } = createDataKeyCredentials(token) as Extract<AuthCredentials, { encryption: unknown }>;
        const credentials = { token, encryption: { ...keys, contentRoot: encodeBase64(deriveAccountContentRootV2(recoverySecret)) } };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const older = { mode: 'e2ee' as const, accountScopedWriteV2At: null };
        const enrolled = { ...older, pqEnrollmentAvailable: true,
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(keys!.publicKey, 'base64')),
            signedXWingRecipient: await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId, accountId, recoverySecret, randomBytes: tweetnacl.randomBytes }) };
        const births: Array<{ tag: string; format: number | null }> = [];
        const ensurer = createHostedSystemSessionEnsurer({
            fetchAccountEncryptionCurrentness: async () => births.length > 0 && then === 'enrolled' ? enrolled : older,
            randomBytes: tweetnacl.randomBytes,
            request: async (_path, init) => {
                const body = JSON.parse(String(init.body));
                const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(body.dataEncryptionKey);
                const format = envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope);
                births.push({ tag: body.tag, format });
                if (format !== ENCRYPTED_DATA_KEY_SELF_TAG) return Response.json({
                    error: 'Session metadata privacy upgrade required', code: 'metadata_privacy_upgrade_required',
                }, { status: 409 });
                return sessionResponse({ id: 'voice-history', metadata: body.sharedMetadata.ciphertext,
                    ownerMetadata: body.ownerMetadata, encryptionMode: 'e2ee', dataEncryptionKey: body.dataEncryptionKey });
            },
            hydrate: async sessionId => ({ kind: 'available' as const, sessionId }),
            isScopeCurrent: () => true,
        });
        try {
            const ensured = ensurer.ensure({ scopeKey: 'server-a/account-a', credentials, encryption, serverBasis: SERVER_BASIS,
                authority: ACCOUNT_A_AUTHORITY, homeIdentityId: homeId, tag: 'voice-history', metadata: HISTORY_METADATA });
            if (then === 'enrolled') await expect(ensured).resolves.toEqual({ sessionId: 'voice-history' });
            else await expect(ensured).rejects.toMatchObject({ status: 409, code: 'metadata_privacy_upgrade_required' });
            expect(births).toEqual([{ tag: 'voice-history', format: ENCRYPTED_DATA_KEY_LEGACY_TAG },
                ...(then === 'enrolled' ? [{ tag: 'voice-history', format: ENCRYPTED_DATA_KEY_SELF_TAG }] : [])]);
        } finally {
            encryption.retireAccountMaterial();
        }
    });

    it('keeps the predecessor format until enrollment and rejoins retained Voice history on a predecessor-only device', async () => {
        const accountId = 'account-a';
        const homeId = 'srv_hosted_history';
        const credentials = createDataKeyCredentials(createServedHomeAccountToken(accountId, true));
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        try {
            const posted = await ensureHistorySession({ credentials, encryption, currentness: { mode: 'e2ee' } });
            expect(posted.launchHeader).toBeNull();
            const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(posted.dataEncryptionKey);
            expect(envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_LEGACY_TAG);
            if (!('encryption' in credentials) || !credentials.encryption) throw new Error('Expected paired credentials');
            const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId, accountId, recoverySecret: new Uint8Array(32).fill(41), randomBytes: tweetnacl.randomBytes,
            });
            const enrolledInput = {
                credentials, encryption, homeIdentityId: homeId,
                currentness: {
                    mode: 'e2ee', accountScopedWriteV2At: null, pqEnrollmentAvailable: true,
                    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(credentials.encryption.publicKey, 'base64')),
                    signedXWingRecipient: enrollment,
                },
            } satisfies Parameters<typeof ensureHistorySession>[0];
            const candidate = await ensureHistorySession({ ...enrolledInput, retainedEnvelope: posted.dataEncryptionKey });
            expect(candidate.dataEncryptionKey !== posted.dataEncryptionKey).toBe(true);
            await ensureHistorySession({ ...enrolledInput, refuseFresh: true });
        } finally {
            encryption.retireAccountMaterial();
        }
    });
});
