import fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import { reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnly } from '@/persistence';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

describe('daemon control server: /continue-with-replay (integration)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('creates a replay-seeded session and spawns it via existingSessionId', async () => {
        const api = fastify({ logger: false });
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account', session: 'account-terminal', tokenEpoch: 1, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
        const previousSessionId = 'sess-prev-1';
        const createdSessionId = 'sess-replay-child-1';

        const now = Date.now();
        const baseSession = (id: string) => ({
            id,
            seq: 1,
            createdAt: now,
            updatedAt: now,
            active: false,
            activeAt: 0,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ tag: id, path: '/tmp/project-a', flavor: 'claude' }),
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            dataEncryptionKey: null,
        });

        api.get('/v1/features', async () => {
            return {
                features: {},
                capabilities: {
                    encryption: {
                        storagePolicy: 'plaintext_only',
                        allowAccountOptOut: false,
                        defaultAccountMode: 'plain',
                        plainAccountSettingsAtRest: 'server_sealed',
                        plainAccountCredentialsAtRest: 'server_sealed',
                    },
                },
            };
        });

        api.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        api.get('/v2/sessions/:id', async (req, reply) => {
            const id = String((req.params as any).id);
            if (id !== previousSessionId && id !== createdSessionId) {
                reply.code(404);
                return { error: 'Session not found' };
            }
            return { session: baseSession(id) };
        });

        api.get('/v1/sessions/:id/messages', async (req) => {
            const id = String((req.params as any).id);
            if (id !== previousSessionId) {
                return { messages: [], hasMore: false };
            }
            return {
                hasMore: false,
                messages: [
                    {
                        id: 'message-1',
                        seq: 1,
                        createdAt: now,
                        content: {
                            t: 'plain',
                            v: {
                                role: 'user',
                                content: { type: 'text', text: 'Hello from the previous session.' },
                                meta: {},
                            },
                        },
                    },
                ],
            };
        });

        api.post('/v1/sessions', async (req) => {
            const body = (req.body ?? {}) as any;
            return {
                session: {
                    ...baseSession(createdSessionId),
                    metadata: typeof body.metadata === 'string' ? body.metadata : baseSession(createdSessionId).metadata,
                },
            };
        });

        const address = await api.listen({ host: '127.0.0.1', port: 0 });
        const serverUrl = address.replace(/\/+$/, '');

        const envScope = createEnvKeyScope([
            'HAPPIER_HOME_DIR',
            'HAPPIER_SERVER_URL',
            'HAPPIER_LOCAL_SERVER_URL',
            'HAPPIER_PUBLIC_SERVER_URL',
        ]);
        const homeDir = await createTempDir('happier-cli-daemon-control-replay-integration-');
        envScope.patch({
            HAPPIER_HOME_DIR: homeDir,
            HAPPIER_SERVER_URL: serverUrl,
            HAPPIER_LOCAL_SERVER_URL: serverUrl,
            HAPPIER_PUBLIC_SERVER_URL: '',
        });
        reloadConfiguration();

        await writeCredentialsTokenOnly({ token });

        const { createDaemonControlApp } = await import('./controlServer');

        let observedSpawn: SpawnSessionOptions | null = null;
        const app = createDaemonControlApp({
            getChildren: () => [],
            machineId: 'machine_local',
            stopSession: async () => ({ status: 'not_found' as const }),
            spawnSession: async (options) => {
                observedSpawn = options;
                return { type: 'success', sessionId: createdSessionId };
            },
            requestShutdown: () => {},
            onHappySessionWebhook: () => {},
            controlToken: 'test-token',
        });

        try {
            await app.ready();
            const res = await app.inject({
                method: 'POST',
                url: '/continue-with-replay',
                headers: {
                    'Content-Type': 'application/json',
                    'x-happier-daemon-token': 'test-token',
                },
                payload: JSON.stringify({
                    directory: '/tmp/project-a',
                    agent: 'claude',
                    replay: {
                        previousSessionId,
                        strategy: 'recent_messages',
                        recentMessagesCount: 1,
                        maxSeedChars: 2000,
                    },
                }),
            });

            expect(res.statusCode).toBe(200);
            expect(res.json()).toEqual({
                success: true,
                sessionId: createdSessionId,
                approvedNewDirectoryCreation: true,
            });

            expect(observedSpawn).toMatchObject({
                directory: '/tmp/project-a',
                backendTarget: {
                    kind: 'backend',
                    backendId: 'claude',
                    sourceKind: 'built_in',
                },
                existingSessionId: createdSessionId,
            });
        } finally {
            await app.close();
            await api.close();
            envScope.restore();
            await removeTempDir(homeDir);
        }
    });

    it('preserves recognized spawn error codes when replay spawn throws coded errors', async () => {
        const api = fastify({ logger: false });
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account', session: 'account-terminal', tokenEpoch: 1, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
        const previousSessionId = 'sess-prev-coded-error';
        const createdSessionId = 'sess-replay-child-coded-error';

        const now = Date.now();
        const baseSession = (id: string) => ({
            id,
            seq: 1,
            createdAt: now,
            updatedAt: now,
            active: false,
            activeAt: 0,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ tag: id, path: '/tmp/project-coded-error', flavor: 'claude' }),
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            dataEncryptionKey: null,
        });

        api.get('/v1/features', async () => {
            return {
                features: {},
                capabilities: {
                    encryption: {
                        storagePolicy: 'plaintext_only',
                        allowAccountOptOut: false,
                        defaultAccountMode: 'plain',
                        plainAccountSettingsAtRest: 'server_sealed',
                        plainAccountCredentialsAtRest: 'server_sealed',
                    },
                },
            };
        });

        api.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        api.get('/v2/sessions/:id', async (req, reply) => {
            const id = String((req.params as { id?: unknown }).id);
            if (id !== previousSessionId && id !== createdSessionId) {
                reply.code(404);
                return { error: 'Session not found' };
            }
            return { session: baseSession(id) };
        });

        api.get('/v1/sessions/:id/messages', async (req) => {
            const id = String((req.params as { id?: unknown }).id);
            if (id !== previousSessionId) {
                return { messages: [], hasMore: false };
            }
            return {
                hasMore: false,
                messages: [
                    {
                        id: 'message-1',
                        seq: 1,
                        createdAt: now,
                        content: {
                            t: 'plain',
                            v: {
                                role: 'user',
                                content: { type: 'text', text: 'Hello from the previous session.' },
                                meta: {},
                            },
                        },
                    },
                ],
            };
        });

        api.post('/v1/sessions', async (req) => {
            const body = (req.body ?? {}) as { metadata?: unknown };
            return {
                session: {
                    ...baseSession(createdSessionId),
                    metadata: typeof body.metadata === 'string' ? body.metadata : baseSession(createdSessionId).metadata,
                },
            };
        });

        const address = await api.listen({ host: '127.0.0.1', port: 0 });
        const serverUrl = address.replace(/\/+$/, '');

        const envScope = createEnvKeyScope([
            'HAPPIER_HOME_DIR',
            'HAPPIER_SERVER_URL',
            'HAPPIER_LOCAL_SERVER_URL',
            'HAPPIER_PUBLIC_SERVER_URL',
        ]);
        const homeDir = await createTempDir('happier-cli-daemon-control-replay-coded-error-');
        envScope.patch({
            HAPPIER_HOME_DIR: homeDir,
            HAPPIER_SERVER_URL: serverUrl,
            HAPPIER_LOCAL_SERVER_URL: serverUrl,
            HAPPIER_PUBLIC_SERVER_URL: '',
        });
        reloadConfiguration();

        await writeCredentialsTokenOnly({ token });

        const { createDaemonControlApp } = await import('./controlServer');
        const app = createDaemonControlApp({
            getChildren: () => [],
            machineId: 'machine_local',
            stopSession: async () => ({ status: 'not_found' as const }),
            spawnSession: async () => {
                throw Object.assign(new Error('provider preflight failed'), {
                    code: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
                });
            },
            requestShutdown: () => {},
            onHappySessionWebhook: () => {},
            controlToken: 'test-token',
        });

        try {
            await app.ready();
            const res = await app.inject({
                method: 'POST',
                url: '/continue-with-replay',
                headers: {
                    'Content-Type': 'application/json',
                    'x-happier-daemon-token': 'test-token',
                },
                payload: JSON.stringify({
                    directory: '/tmp/project-coded-error',
                    agent: 'claude',
                    replay: {
                        previousSessionId,
                        strategy: 'recent_messages',
                        recentMessagesCount: 1,
                        maxSeedChars: 2000,
                    },
                }),
            });

            expect(res.statusCode).toBe(500);
            const body = res.json();
            expect(body).toEqual({
                success: false,
                error: 'provider preflight failed',
                errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
            });
            expect(body.errorCode).not.toBe(SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED);
        } finally {
            await app.close();
            await api.close();
            envScope.restore();
            await removeTempDir(homeDir);
        }
    });

    it('returns not_authenticated when replay session creation hits terminal auth', async () => {
        const api = fastify({ logger: false });
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account', session: 'account-terminal', tokenEpoch: 1, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
        const previousSessionId = 'sess-prev-auth';

        const now = Date.now();
        const previousSession = {
            id: previousSessionId,
            seq: 1,
            createdAt: now,
            updatedAt: now,
            active: false,
            activeAt: 0,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ tag: previousSessionId, path: '/tmp/project-auth', flavor: 'claude' }),
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 1,
            dataEncryptionKey: null,
        };

        api.get('/v1/features', async () => {
            return {
                features: {},
                capabilities: {
                    encryption: {
                        storagePolicy: 'plaintext_only',
                        allowAccountOptOut: false,
                        defaultAccountMode: 'plain',
                        plainAccountSettingsAtRest: 'server_sealed',
                        plainAccountCredentialsAtRest: 'server_sealed',
                    },
                },
            };
        });

        api.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        api.get('/v2/sessions/:id', async (req, reply) => {
            const id = String((req.params as { id?: unknown }).id);
            if (id !== previousSessionId) {
                reply.code(404);
                return { error: 'Session not found' };
            }
            return { session: previousSession };
        });

        api.get('/v1/sessions/:id/messages', async () => {
            return {
                hasMore: false,
                messages: [
                    {
                        id: 'message-1',
                        seq: 1,
                        createdAt: now,
                        content: {
                            t: 'plain',
                            v: {
                                role: 'user',
                                content: { type: 'text', text: 'Hello from the previous session.' },
                                meta: {},
                            },
                        },
                    },
                ],
            };
        });

        api.post('/v1/sessions', async (_req, reply) => {
            reply.code(403);
            return {};
        });

        const address = await api.listen({ host: '127.0.0.1', port: 0 });
        const serverUrl = address.replace(/\/+$/, '');

        const envScope = createEnvKeyScope([
            'HAPPIER_HOME_DIR',
            'HAPPIER_SERVER_URL',
            'HAPPIER_LOCAL_SERVER_URL',
            'HAPPIER_PUBLIC_SERVER_URL',
        ]);
        const homeDir = await createTempDir('happier-cli-daemon-control-replay-auth-');
        envScope.patch({
            HAPPIER_HOME_DIR: homeDir,
            HAPPIER_SERVER_URL: serverUrl,
            HAPPIER_LOCAL_SERVER_URL: serverUrl,
            HAPPIER_PUBLIC_SERVER_URL: '',
        });
        reloadConfiguration();

        await writeCredentialsTokenOnly({ token });

        const { createDaemonControlApp } = await import('./controlServer');
        const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'unused' }));
        const app = createDaemonControlApp({
            getChildren: () => [],
            machineId: 'machine_local',
            stopSession: async () => ({ status: 'not_found' as const }),
            spawnSession,
            requestShutdown: () => {},
            onHappySessionWebhook: () => {},
            controlToken: 'test-token',
        });

        try {
            await app.ready();
            const res = await app.inject({
                method: 'POST',
                url: '/continue-with-replay',
                headers: {
                    'Content-Type': 'application/json',
                    'x-happier-daemon-token': 'test-token',
                },
                payload: JSON.stringify({
                    directory: '/tmp/project-auth',
                    agent: 'claude',
                    replay: {
                        previousSessionId,
                        strategy: 'recent_messages',
                        recentMessagesCount: 1,
                        maxSeedChars: 2000,
                    },
                }),
            });

            expect(res.statusCode).toBe(403);
            expect(res.json()).toEqual({
                success: false,
                error: 'not_authenticated',
            });
            expect(spawnSession).not.toHaveBeenCalled();
        } finally {
            await app.close();
            await api.close();
            envScope.restore();
            await removeTempDir(homeDir);
        }
    });
});
