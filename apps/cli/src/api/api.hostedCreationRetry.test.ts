import { afterEach, expect, it, vi } from 'vitest';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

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
        expect(prepared.attachPayload.encryptionMode).toBe('plain');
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
