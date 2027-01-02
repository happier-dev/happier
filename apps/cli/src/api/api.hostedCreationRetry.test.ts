import { afterEach, expect, it, vi } from 'vitest';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('axios', async importOriginal => {
    const actual = await importOriginal<typeof import('axios')>();
    return { ...actual, default: { ...actual.default, get, post } };
});

import { ApiClient } from './api';
import { readHomeRefusalCode } from './client/httpStatusError';
import { parseServerFeatures } from '@/features/serverFeaturesParse';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('uses each calling Session retry policy when a shared API client creates Sessions', async () => {
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_MAX_ATTEMPTS', '3');
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_BASE_DELAY_MS', '0');
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_MAX_DELAY_MS', '0');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {}, capabilities: { encryption: {
        storagePolicy: 'plaintext_only', allowAccountOptOut: false, defaultAccountMode: 'plain',
    } } }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    get.mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } });
    const attempts = new Map<string, number>();
    post.mockImplementation(async (_url: string, body: { tag: string }) => {
        attempts.set(body.tag, (attempts.get(body.tag) ?? 0) + 1);
        const error = new Error('server unavailable');
        throw Object.assign(error, { isAxiosError: true, response: { status: 503 } });
    });
    const api = await ApiClient.create({ token: 'retry-scope-token', encryption: null });
    await runWithServerHttpBaseUrl('https://retry-scope.test', () => Promise.all([1, 2].map(maxAttempts =>
        runInHostedSessionScope({ environment: {
            NODE_ENV: 'test',
            HAPPIER_API_CREATE_SESSION_RETRY_MAX_ATTEMPTS: String(maxAttempts),
            HAPPIER_API_CREATE_SESSION_RETRY_BASE_DELAY_MS: '0', HAPPIER_API_CREATE_SESSION_RETRY_MAX_DELAY_MS: '0',
        } }, async () => {
            await Promise.resolve();
            await expect(api.getOrCreateSession({ tag: `scope-${maxAttempts}`,
                metadata: { path: '/tmp', host: 'localhost' }, state: null })).rejects.toMatchObject({ response: { status: 503 } });
        }))));
    await runWithServerHttpBaseUrl('https://retry-scope.test', () => expect(api.getOrCreateSession({ tag: 'host',
        metadata: { path: '/tmp', host: 'localhost' }, state: null })).rejects.toMatchObject({ response: { status: 503 } }));
    expect([...attempts.values()].sort()).toEqual([1, 2, 3]);
});

it('keeps the accepted birth body and surfaces a late Home encryption refusal after a lost receipt', async () => {
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_BASE_DELAY_MS', '0');
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_MAX_DELAY_MS', '0');
    const features = parseServerFeatures({ features: {}, capabilities: { encryption: {
        storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
    } } });
    if (!features) throw new Error('Invalid Home features fixture');
    const bodies: unknown[] = [];
    post.mockReset();
    post.mockImplementationOnce(async (_url: string, body: unknown) => {
        bodies.push(body);
        throw Object.assign(new Error('Connection closed after dispatch'), { isAxiosError: true, code: 'ECONNRESET' });
    });
    post.mockImplementationOnce(async (_url: string, body: unknown) => {
        bodies.push(body);
        throw Object.assign(new Error('Home refused the Session'), {
            isAxiosError: true, response: {
                status: 400, data: { error: 'invalid-params', code: 'storage_policy_requires_e2ee' },
            },
        });
    });
    const api = await ApiClient.create({ token: 'pending-birth-test-token', encryption: null });
    await runWithServerHttpBaseUrl('https://pending-birth.test', async () => {
        const prepared = await api.preparePendingSessionCreation({
            tag: 'pending-birth',
            metadata: { path: '/test/workspace', host: 'localhost' },
            state: null,
        }, {
            acceptedOfflineAccountMode: 'plain',
            serverFeaturesSnapshot: { status: 'ready', features },
            accountEncryptionCurrentness: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
                updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
            },
        });
        expect(prepared.attachPayload).toMatchObject({
            encryptionMode: 'plain',
            snapshot: {
                metadata: { v: 1 },
                metadataVersion: 0,
                ownerMetadata: { workspace: { path: '/test/workspace', host: 'localhost' } },
            },
        });
        const result = await prepared.submit(new AbortController().signal).catch(error => error);
        expect(readHomeRefusalCode(result)).toBe('storage_policy_requires_e2ee');
        expect(bodies).toEqual([
            expect.objectContaining({ preparedFinalSessionId: prepared.sessionId, encryptionMode: 'plain', dataEncryptionKey: null }),
            expect.objectContaining({ preparedFinalSessionId: prepared.sessionId, encryptionMode: 'plain', dataEncryptionKey: null }),
        ]);
        expect(bodies[1]).toEqual(bodies[0]);
    });
});

it('retries a rate-limited pending birth with the same request and creates one Session', async () => {
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_MAX_ATTEMPTS', '2');
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_BASE_DELAY_MS', '0');
    const features = parseServerFeatures({ features: {}, capabilities: { encryption: {
        storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
    } } });
    if (!features) throw new Error('Invalid Home features fixture');
    type BirthBody = {
        tag: string;
        preparedFinalSessionId: string;
        sharedMetadata: { ciphertext: string };
        ownerMetadata: unknown;
    };
    const accepted = new Map<string, string>();
    post.mockReset();
    post.mockRejectedValueOnce(Object.assign(new Error('Home is busy'), {
        isAxiosError: true, response: { status: 429 },
    }));
    post.mockImplementation(async (_url: string, body: BirthBody) => {
        accepted.set(body.tag, body.preparedFinalSessionId);
        return { status: 200, data: { created: true, session: {
            id: body.preparedFinalSessionId, seq: 1, encryptionMode: 'plain', metadata: body.sharedMetadata.ciphertext,
            ownerMetadata: body.ownerMetadata, metadataLayoutVersion: 1, metadataVersion: 0,
            agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
        } } };
    });
    const api = await ApiClient.create({ token: 'rate-limited-birth-token', encryption: null });
    await runWithServerHttpBaseUrl('https://pending-birth-retry.test', async () => {
        const prepared = await api.preparePendingSessionCreation({
            tag: 'pending-birth-retry', metadata: { path: '/test/workspace', host: 'localhost' }, state: null,
        }, {
            acceptedOfflineAccountMode: 'plain',
            serverFeaturesSnapshot: { status: 'ready', features },
            accountEncryptionCurrentness: {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
                updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
            },
        });
        await expect(prepared.submit(new AbortController().signal)).resolves.toMatchObject({ id: prepared.sessionId });
        const bodies = post.mock.calls.map(([, body]) => body);
        expect(bodies).toHaveLength(2);
        expect(bodies[0]).toMatchObject({ tag: 'pending-birth-retry', preparedFinalSessionId: prepared.sessionId });
        expect(bodies[1]).toEqual(bodies[0]);
        expect([...accepted]).toEqual([['pending-birth-retry', prepared.sessionId]]);
    });
});

it.each([
    { reply: '429', status: 429 },
    { reply: 'confirmed rollback', status: 503,
        data: { error: 'database_transaction_conflict_exhausted', statusCode: 503 } },
    { reply: 'plain 500', status: 500 },
    { reply: 'lost reply as Home shuts down', homeShuttingDown: true },
])('settles a Workflow birth after $reply', async ({ status, data, homeShuttingDown }) => {
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_MAX_ATTEMPTS', '2');
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_BASE_DELAY_MS', '0');
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_MAX_DELAY_MS', '0');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {}, capabilities: { encryption: {
        storagePolicy: 'plaintext_only', allowAccountOptOut: false, defaultAccountMode: 'plain',
    } } })));
    get.mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } });

    const accepted = new Map<string, string>();
    post.mockReset().mockRejectedValueOnce(Object.assign(new Error('Home did not finish the exchange'), {
        isAxiosError: true,
        ...(homeShuttingDown ? { code: 'ECONNRESET' } : { response: { status, data } }),
    }));
    post.mockImplementation(async (_url: string, body: {
        tag: string; sharedMetadata: { ciphertext: string }; ownerMetadata: unknown;
    }) => {
        const id = 'workflow-birth-' + (accepted.size + 1);
        accepted.set(body.tag, id);
        return { status: 200, data: { created: true, session: {
            id, seq: 1, encryptionMode: 'plain', metadata: body.sharedMetadata.ciphertext,
            ownerMetadata: body.ownerMetadata, metadataLayoutVersion: 1, metadataVersion: 0,
            agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
        } } };
    });
    const unsubscribe = vi.fn();
    const subscribe = vi.fn<HomeReadConnection['subscribe']>(listener => {
        if (homeShuttingDown) listener({ phase: 'shutting_down' });
        return unsubscribe;
    });
    const api = await ApiClient.create({ token: 'workflow-birth-token', encryption: null });
    await runWithServerHttpBaseUrl('https://workflow-birth.test', async () => {
        const result = api.getOrCreateSession({
            tag: 'workflow-birth', metadata: { path: '/test/workspace', host: 'localhost' }, state: null,
            signal: new AbortController().signal,
            homeReadConnection: { read: () => ({ phase: 'online', lastConnectedAt: 1 }), subscribe },
        });
        if (homeShuttingDown) {
            await expect(result).rejects.toMatchObject({ code: 'outcome_unknown', cause: { code: 'ECONNRESET' } });
            expect(unsubscribe).toHaveBeenCalledOnce();
        } else {
            await expect(result).resolves.toMatchObject({ id: 'workflow-birth-1' });
        }
        expect(subscribe).toHaveBeenCalledTimes(homeShuttingDown ? 1 : 0);
        const bodies = post.mock.calls.map(([, body]) => body);
        expect(bodies[0]).toMatchObject({ tag: 'workflow-birth' });
        if (homeShuttingDown) {
            expect(bodies).toHaveLength(1);
            expect(accepted.size).toBe(0);
        } else {
            expect(bodies).toEqual([bodies[0], bodies[0]]);
            expect([...accepted]).toEqual([['workflow-birth', 'workflow-birth-1']]);
        }
    });
});

it.each([
    {
        variation: 'additive fields',
        origin: { kind: 'discussion', discussionParticipant: { discussionId: 'discussion-1', participantSlotId: 'slot-1', futureHint: true }, futureHint: true },
    },
    { variation: 'unfamiliar origin', origin: { kind: 'future_origin' } },
    { variation: 'incomplete known origin', origin: { kind: 'discussion' }, refusal: 'discussionParticipant' },
    { variation: 'unfamiliar policy', origin: { kind: 'future_origin' }, policy: { preset: 'future_policy' }, refusal: 'preset' },
])('reads create and rejoin answers from a newer Home ($variation)', async ({ origin, policy, refusal }) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {}, capabilities: { encryption: {
        storagePolicy: 'plaintext_only', allowAccountOptOut: false, defaultAccountMode: 'plain',
    } } }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    get.mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } });
    let created = true;
    post.mockImplementation(async (_url: string, body: { sharedMetadata: { ciphertext: string }; ownerMetadata: unknown }) => ({
        status: 200,
        data: {
            created, futureHint: true,
            organizationPlacement: { folderId: 'folder-1', tagIds: ['tag-1', 'new-tag'], futureHint: true },
            ...(created ? { launchWitness: { v: 1, accountEncryptionMode: 'plain', projectKey: null,
                acceptedTeamCredentialBinding: null, pendingExecutionRunIds: [], futureHint: true } } : {}),
            session: { id: 'session-newer-home', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
                encryptionMode: 'plain', dataEncryptionKey: null, metadataLayoutVersion: 1, metadataVersion: 1,
                metadata: JSON.stringify({ ...JSON.parse(body.sharedMetadata.ciphertext), futureHint: true }),
                ownerMetadata: body.ownerMetadata, agentState: null, agentStateVersion: 0, share: null,
                manager: { sessionId: 'lead-session', futureHint: true, ...(policy ? { policy } : {}) }, origin, futureHint: true },
        },
    }));
    const api = await ApiClient.create({ token: 'test-token', encryption: null });
    await runWithServerHttpBaseUrl('https://newer-birth.test', async () => {
        const options = { tag: 'newer-birth', metadata: { path: '/test/workspace', host: 'localhost' },
            state: null, requestLaunchWitness: true };
        if (refusal) {
            await expect(api.getOrCreateSession(options)).rejects.toThrow(refusal);
            return;
        }
        const expectedOrigin = origin.kind === 'discussion'
            ? { kind: 'discussion', discussionParticipant: { discussionId: 'discussion-1', participantSlotId: 'slot-1' } }
            : undefined;
        for (const disposition of ['created', 'rejoined'] as const) {
            created = disposition === 'created';
            const result = await api.getOrCreateSession(options);
            expect(result).toMatchObject({
                id: 'session-newer-home', manager: { sessionId: 'lead-session' }, metadata: { path: '/test/workspace' },
                sessionCreationOutcome: { disposition, organizationPlacement: { folderId: 'folder-1', tagIds: ['tag-1', 'new-tag'] } },
            });
            expect(result?.manager).toEqual({ sessionId: 'lead-session' });
            expect(result?.origin).toEqual(expectedOrigin);
            if (created) {
                expect(result?.launchWitness).toMatchObject({ accountEncryptionMode: 'plain',
                    rawSession: { id: 'session-newer-home', manager: { sessionId: 'lead-session' } } });
                expect(result?.launchWitness?.rawSession.origin).toEqual(expectedOrigin);
            } else {
                expect(result?.launchWitness).toBeUndefined();
            }
        }
    });
});
