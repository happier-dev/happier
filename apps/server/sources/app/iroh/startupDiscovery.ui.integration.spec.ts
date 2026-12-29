import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Fastify as AppFastify } from '@/app/api/types';
import { installHomeIrohIngress } from '@/app/api/irohIngress';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createHomeConnectionDescriptorContinuityStoreForServer } from '@/app/features/homeConnectionDescriptorContinuity';
import { resetHomeConnectionDescriptorRevisionOwnerForTests } from '@/app/features/homeConnectionDescriptorPublication';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { resolveBoundServerListener } from '@/app/runtime/startupReceipt';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { createInferredTailscaleAddress } from '@/testkit/inferredTailscaleAddress';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '../../../../cli/src/features/serverFeaturesClient';
import { resolveReversePairingHome } from '../../../../ui/sources/auth/pairing/resolveReversePairingHome';
import { readHomeIrohEndpointLifecycleState, resetHomeIrohEndpointStateForTests } from './homeIrohEndpoint';
import { loadHomeIrohNativeLifecycle, type HomeIrohNativeLifecycle } from './homeIrohNativeLifecycle';
import { prepareHomeIrohStartup } from './startup';

const endpointId = 'a'.repeat(64);
const native: HomeIrohNativeLifecycle = {
    createEndpoint: async (request) => {
        await mkdir(dirname(request.keyPath), { recursive: true });
        await writeFile(request.keyPath, new Uint8Array(32).fill(7), { mode: 0o600 });
        return { endpointHandle: request.keyPath, endpointId, relayMode: 'custom', capProfile: 'homeInteractive', relayUrls: request.relayUrls };
    },
    getEndpointStatus: async () => ({ endpointId, directAddresses: [], active: true }),
    startHomeAcceptor: vi.fn(async (request) => ({ endpointHandle: request.endpointHandle, reused: false, status: { running: true } })),
    stopHomeAcceptor: async () => {},
    shutdownEndpoint: async () => {},
};
vi.mock('./homeIrohNativeLifecycle', () => ({ loadHomeIrohNativeLifecycle: vi.fn(() => native) }));

describe('Home discovery after optional Iroh startup fails', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'home-discovery-iroh-', initAuth: true, initEncrypt: true,
            env: {
                HAPPIER_MANAGED_RELAY_PURPOSE: undefined,
                AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
                HAPPIER_IROH_RELAY_POLICY: 'automatic',
                HAPPIER_IROH_RELAY_URLS: 'https://relay.example.test',
            },
        });
        await initializeServerIdentityCache(process.env);
    }, 120_000);
    afterEach(async () => {
        await resetHomeIrohEndpointStateForTests();
        resetHomeConnectionDescriptorRevisionOwnerForTests();
        harness.resetEnv();
    });
    afterAll(async () => { if (harness) await harness.close(); });

    it('publishes the late inferred HTTPS ingress for the first anonymous lookup when Iroh cannot start', async () => {
        process.env.HAPPIER_SERVER_LIGHT_DATA_DIR = join(harness.baseDir, 'fresh-inferred');
        const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(process.env);
        if (!continuityStore) throw new Error('Expected file-backed continuity');

        const address = await createInferredTailscaleAddress();
        const app = Fastify({ logger: false });
        try {
            enableSchemaValidation(app);
            installHomeIrohIngress(app);
            enableAuthentication(app as AppFastify);
            featuresRoutes(app as AppFastify, { homeConnectionDescriptorContinuityStore: continuityStore });
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const listener = resolveBoundServerListener(app);
            if (!listener) throw new Error('Expected bound API listener');

            Object.assign(process.env, address.env, {
                HAPPIER_CANONICAL_SERVER_URL: origin,
                HAPPIER_RELAY_ACCESS_INFER_PUBLIC_URL: '0',
            });
            delete process.env.HAPPIER_PUBLIC_SERVER_URL;
            await address.infer(null);
            const startupEnv = await readHomeConfigEnv();
            expect(startupEnv.HAPPIER_PUBLIC_SERVER_URL).toBeUndefined();

            const inferredUrl = 'https://late.home.example.test';
            const inference = address.infer(inferredUrl);
            await prepareHomeIrohStartup(startupEnv)({
                listener,
                ingressPort: null,
                continuityStore,
                resolveCurrentEnv: readHomeConfigEnv,
                publicAddressInference: inference.then(() => true),
            });
            await inference;
            expect(readHomeIrohEndpointLifecycleState().failureReason).toBe('api_listen_port_unavailable');

            await vi.waitFor(async () => {
                await expect(continuityStore.read()).resolves.toMatchObject({ revision: 1 });
            });
            const lookup = await fetchServerFeaturesSnapshot({ serverUrl: origin });
            expect(lookup.status).toBe('ready');
            if (lookup.status !== 'ready') throw new Error('Expected public Home features');
            expect(lookup.features.homeConnectionDescriptor).toMatchObject({
                canonicalServerUrl: origin,
                revision: 1,
                endpoints: [{ kind: 'https', url: inferredUrl }],
            });
        } finally {
            await app.close();
            await address.close();
        }
    });

    describe.each(['fresh', 'retained'] as const)('with %s continuity', (continuity) => {
        it.each([
            ['missing ingress', 'api_listen_port_unavailable'],
            ['missing exposure', 'exposure_proof_missing'],
            ['acceptor refused', 'acceptor_not_running'],
            ['native unavailable', 'native_error'],
        ] as const)(
            'supports the first anonymous lookup and pairing when startup has %s', async (failure, failureReason) => {
                process.env.HAPPIER_SERVER_LIGHT_DATA_DIR = join(harness.baseDir, continuity, failure);
                const store = createHomeConnectionDescriptorContinuityStoreForServer(process.env);
                if (!store) throw new Error('Expected file-backed continuity');
                const write = vi.fn(store.write);
                const continuityStore = { ...store, write };
                const app = Fastify({ logger: false });
                enableSchemaValidation(app);
                const ingress = installHomeIrohIngress(app);
                enableAuthentication(app as AppFastify);
                featuresRoutes(app as AppFastify, { homeConnectionDescriptorContinuityStore: continuityStore });

                try {
                    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
                    process.env.HAPPIER_CANONICAL_SERVER_URL = origin;
                    process.env.HAPPIER_PUBLIC_SERVER_URL = origin;
                    const listener = resolveBoundServerListener(app);
                    if (!listener) throw new Error('Expected bound API listener');
                    const ingressPort = failure === 'missing ingress' ? null : await ingress.listen();

                    if (continuity === 'retained') {
                        await prepareHomeIrohStartup(process.env)({ listener, ingressPort: ingressPort ?? await ingress.listen(), continuityStore });
                        await expect(store.read()).resolves.toMatchObject({ revision: 1, irohEndpointId: endpointId });
                        await resetHomeIrohEndpointStateForTests();
                        resetHomeConnectionDescriptorRevisionOwnerForTests();
                        write.mockClear();
                    }

                    if (failure === 'acceptor refused') {
                        vi.mocked(native.startHomeAcceptor).mockRejectedValueOnce(new Error('Fixture acceptor unavailable'));
                    } else if (failure === 'native unavailable') {
                        vi.mocked(loadHomeIrohNativeLifecycle).mockImplementationOnce(() => { throw new Error('Fixture loader unavailable'); });
                    }
                    await prepareHomeIrohStartup(process.env)({
                        listener: failure === 'missing exposure' ? null : listener,
                        ingressPort,
                        continuityStore,
                    });

                    expect(readHomeIrohEndpointLifecycleState().failureReason).toBe(failureReason);

                    const publicRequests = vi.fn<typeof fetch>(async (url, init) => await fetch(url, init));
                    const lookup = await fetchServerFeaturesSnapshot({ serverUrl: origin, fetchImpl: publicRequests });
                    expect(lookup.status).toBe('ready');
                    if (lookup.status !== 'ready') throw new Error('Expected public Home features');
                    const descriptor = lookup.features.homeConnectionDescriptor;
                    const serverIdentityId = readServerIdentityIdFromFeaturesSnapshot(lookup);
                    expect(serverIdentityId).toBeTruthy();
                    expect(publicRequests).toHaveBeenCalledTimes(1);
                    const [url, request] = publicRequests.mock.calls[0]!;
                    expect(new URL(String(url)).pathname).toBe('/v1/features');
                    expect(new Headers(request?.headers).get('authorization')).toBeNull();
                    expect(descriptor).toMatchObject({
                        homeServerIdentityId: serverIdentityId,
                        canonicalServerUrl: origin,
                        revision: continuity === 'retained' ? 2 : 1,
                        endpoints: [{ kind: 'https', url: origin }],
                    });
                    expect(resolveReversePairingHome({
                        id: 'first-device', name: 'Home', serverUrl: origin,
                        source: 'stack-env', createdAt: 1, updatedAt: 1, lastUsedAt: 0,
                    }, { serverIdentityId: serverIdentityId ?? null, ...(descriptor ? { descriptor } : {}) })).toEqual({
                        descriptor, requiresAuthenticatedObservation: true,
                    });
                    expect(write).toHaveBeenCalledTimes(1);
                    const retained = await store.read();
                    if (continuity === 'retained') expect(retained?.irohEndpointId).toBe(endpointId);
                } finally {
                    await app.close();
                }
            },
        );
    });
});
