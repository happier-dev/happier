import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import fastify from 'fastify';
import { expect, it } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonPluginStoredImageReadRequestSchema, DaemonPluginStoredImageReadResponseSchema } from '@happier-dev/protocol/daemon/pluginStoredImage';

import {
    createCredentialAccountEncryptionCurrentness,
    registerConnectedAccountEncryptionCurrentness,
} from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerMap } from '@/api/rpc/types';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

it('serves stored images from the admitted Account and refuses a guest or plugin without access', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'happier-plugin-stored-image-'));
    const home = fastify();
    const origin = 'http://stored-image-home.test';
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin });
    const accountId = 'image-fixture-account';
    const token = 'stored-image-fixture-token';
    const guestToken = 'stored-image-fixture-guest-token';
    const held = createCredentialAccountEncryptionCurrentness({ accountId, serverBaseUrl: origin, readToken: () => token });
    const unregister = registerConnectedAccountEncryptionCurrentness({ accountId, token, serverBaseUrl: origin }, held);
    let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
        const sessionId = 'image-session';
        const guestSessionId = 'image-guest-session';
        const guestAccountId = 'image-fixture-guest';
        const machineId = 'image-machine';
        const installationId = 'image-installation';
        const serverId = 'image-home';
        const bytesBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=';
        const bytes = Buffer.from(bytesBase64, 'base64');
        const path = `.happier/uploads/artifacts/${sessionId}/capture-1/screen.png`;
        const imagePath = join(cwd, path);
        await mkdir(dirname(imagePath), { recursive: true });
        await writeFile(imagePath, bytes);
        const guestPath = `.happier/uploads/artifacts/${guestSessionId}/capture-1/screen.png`;
        await mkdir(dirname(join(cwd, guestPath)), { recursive: true });
        await writeFile(join(cwd, guestPath), bytes);

        const requests: string[] = [];
        home.addHook('onRequest', async request => { requests.push(request.url); });
        home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        home.get(`/v2/sessions/${sessionId}`, async (request, reply) => {
            if (request.headers.authorization !== `Bearer ${token}`) return reply.code(404).send({});
            return { session: createSessionRecordFixture({
                id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: cwd }),
            }) };
        });
        home.get(`/v2/sessions/${guestSessionId}`, async (request, reply) => {
            if (request.headers.authorization !== `Bearer ${guestToken}`) return reply.code(404).send({});
            return { session: createSessionRecordFixture({
                id: guestSessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: cwd }),
            }) };
        });
        const allowed = 'acme.image-reader';
        const denied = 'acme.image-no-session-grant';
        runtime = await runWithServerHttpBaseUrl(origin, () => createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [allowed, denied].map(id => ({
                manifest: createPluginManifestV2Fixture({ id, activation: { events: [{ kind: 'startup' }] },
                    ...(id === allowed ? { hostAccess: { required: [{
                        id: 'session-image-read', capability: 'sessions', reason: 'Read images from Sessions on the selected Machine.',
                        scope: { access: ['read'], machineIds: [machineId] },
                    }], optional: [] } } : {}),
                }),
                files: { 'daemon.mjs': 'export function activate() {}' },
            })),
            runtimeOptions: { scopedActionRuntime: {
                credentials: { token, encryption: null },
                actionsSettingsProvider: createActionSettingsProvider(),
            } },
        }));
        const { registry } = runtime;
        const handlers: RpcHandlerMap = new Map();
        const sessionCustody = createRequesterSessionAccountContextCustody({
            trackedSessions: new Map(),
            serverId,
            machineId,
            externalActionAccountId: accountId,
            isRetired: () => false,
            // Fixture for the external Session-birth credential opener. The real custody owner
            // rejects a missing or mismatched attribution and retains the returned requester.
            resolveRequesterSessionRuntimeContext: async (requestedSessionId) => requestedSessionId === guestSessionId
                ? {
                    bootstrap: {
                        attribution: { serverId, accountId: guestAccountId, machineId, installationId },
                        credentials: { token: guestToken, encryption: null },
                        serverHttpBaseUrl: origin,
                    },
                } as unknown as RequesterSessionRuntimeContext
                : null,
        });
        registerDaemonContributionRegistryProjectionHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
            resolveRuntimeRegistry: async () => registry,
            sessionAccountContext: { serverId, withSessionAccountContext: sessionCustody.withSessionAccountContext },
        });
        const imageRequest = (callerPluginId: string, session: string, filePath: string) =>
            DaemonPluginStoredImageReadRequestSchema.parse({
                callerPluginId, expectedCallerOccurrenceId: registry.readPluginOccurrenceId?.(callerPluginId),
                media: { mediaId: 'capture-1', mediaKind: 'image', width: 1, height: 1, sizeBytes: bytes.length,
                    file: { sessionId: session, storage: 'session', path: filePath,
                        sha256: createHash('sha256').update(bytes).digest('hex'), mimeType: 'image/png' } },
            });
        const read = async (callerPluginId: string, actorAccountId = accountId, session = sessionId, filePath = path) => {
            const response = await runWithServerHttpBaseUrl(origin, () => handlers.get(RPC_METHODS.DAEMON_PLUGIN_STORED_IMAGE_READ)!(imageRequest(callerPluginId, session, filePath), {
                signal: new AbortController().signal,
                machineAdmission: { actorAccountId, custodianAccountId: accountId, machineId,
                    installationId, role: actorAccountId === accountId ? 'manage' : 'use', encryptionMode: 'plain' },
            }));
            return DaemonPluginStoredImageReadResponseSchema.parse(response);
        };

        held.connected({ refresh: false });
        await held.readWitness();
        requests.length = 0;
        const expected = { ok: true, image: { bytesBase64, mimeType: 'image/png', width: 1, height: 1 } };
        await expect(read(allowed)).resolves.toEqual(expected);
        await expect(read(allowed)).resolves.toEqual(expected);
        expect.soft(requests.filter(url => url === '/v1/account/encryption/currentness')).toHaveLength(0);
        expect(requests.some(url => url.startsWith(`/v2/sessions/${sessionId}`))).toBe(true);
        requests.length = 0;
        const refusal = await read(denied);
        expect.soft(refusal).toEqual({ ok: false, code: 'plugin_session_scope_unavailable' });
        expect(requests).toEqual([]);
        await expect(read(allowed, guestAccountId)).resolves.toEqual({ ok: false, code: 'requester_session_not_current' });
        expect(requests).toEqual([]);

        held.disconnected();
        await expect(read(allowed)).resolves.toEqual(expected);
        expect(requests.filter(url => url === '/v1/account/encryption/currentness')).toHaveLength(1);
        await expect(read(allowed, guestAccountId, guestSessionId, guestPath)).resolves.toEqual(expected);
    } finally {
        unregister();
        held.dispose();
        try { await runtime?.dispose(); } finally {
            restoreHttp();
            await home.close();
            await rm(cwd, { recursive: true, force: true });
        }
    }
});
