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
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

it('serves stored images from the held Account identity and refuses a plugin with no Session read grant', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'happier-plugin-stored-image-'));
    const home = fastify();
    const origin = 'http://stored-image-home.test';
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin });
    const accountId = 'image-fixture-account';
    const token = 'stored-image-fixture-token';
    const held = createCredentialAccountEncryptionCurrentness({ accountId, serverBaseUrl: origin, readToken: () => token });
    const unregister = registerConnectedAccountEncryptionCurrentness({ accountId, token, serverBaseUrl: origin }, held);
    let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
        const sessionId = 'image-session';
        const machineId = 'image-machine';
        const bytesBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=';
        const bytes = Buffer.from(bytesBase64, 'base64');
        const path = `.happier/uploads/artifacts/${sessionId}/capture-1/screen.png`;
        const imagePath = join(cwd, path);
        await mkdir(dirname(imagePath), { recursive: true });
        await writeFile(imagePath, bytes);

        const requests: string[] = [];
        home.addHook('onRequest', async request => { requests.push(request.url); });
        home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        home.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
            id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: cwd }),
        }) }));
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
        registerDaemonContributionRegistryProjectionHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
            resolveRuntimeRegistry: async () => registry,
        });
        const read = async (callerPluginId: string) => {
            const request = DaemonPluginStoredImageReadRequestSchema.parse({
                callerPluginId, expectedCallerOccurrenceId: registry.readPluginOccurrenceId?.(callerPluginId),
                media: { mediaId: 'capture-1', mediaKind: 'image', width: 1, height: 1, sizeBytes: bytes.length,
                    file: { sessionId, storage: 'session', path, sha256: createHash('sha256').update(bytes).digest('hex'), mimeType: 'image/png' } },
            });
            const response = await runWithServerHttpBaseUrl(origin, () => handlers.get(RPC_METHODS.DAEMON_PLUGIN_STORED_IMAGE_READ)!(request));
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

        held.disconnected();
        await expect(read(allowed)).resolves.toEqual(expected);
        expect(requests.filter(url => url === '/v1/account/encryption/currentness')).toHaveLength(1);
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
