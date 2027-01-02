import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import Fastify from 'fastify';
import { parseEnvText } from '@happier-dev/cli-common/firstPartyRuntime/selfHostServerEnv';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Fastify as AppFastify } from '@/app/api/types';
import { installHomeIrohIngress } from '@/app/api/irohIngress';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createHomeConnectionDescriptorContinuityStoreForServer } from '@/app/features/homeConnectionDescriptorContinuity';
import { resetHomeConnectionDescriptorRevisionOwnerForTests } from '@/app/features/homeConnectionDescriptorPublication';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { resolveBoundServerListener } from '@/app/runtime/startupReceipt';
import { db } from '@/storage/db';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { createInferredTailscaleAddress } from '@/testkit/inferredTailscaleAddress';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '../../../../cli/src/features/serverFeaturesClient';
import { resolveReversePairingHome } from '../../../../ui/sources/auth/pairing/resolveReversePairingHome';
import { createPersonalHomeBackup } from '../../../../../packages/cli-common/src/firstPartyRuntime/personalHome/backup';
import { resolvePersonalHomeRuntimeArtifactPaths, resolvePersonalHomeRuntimeLayout } from '../../../../../packages/cli-common/src/firstPartyRuntime/personalHome/layout';
import { inspectPersonalHomeSanitizedConfigurationStorage, preparePersonalHomeSanitizedConfiguration } from '../../../../../packages/cli-common/src/firstPartyRuntime/personalHome/productionAdapters';
import { restorePersonalHomeBackup } from '../../../../../packages/cli-common/src/firstPartyRuntime/personalHome/restore';
import { refreshAuthenticatedServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '../../../../ui/sources/sync/api/capabilities/serverFeaturesClient';
import { adoptHomeProfile, getServerProfileById } from '../../../../ui/sources/sync/domains/server/serverProfiles';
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
const nativeWithKey = (id: string): HomeIrohNativeLifecycle => ({
    ...native,
    createEndpoint: async (request) => ({ ...await native.createEndpoint(request), endpointId: id }),
    getEndpointStatus: async () => ({ endpointId: id, directAddresses: [], active: true }),
});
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

describe('a Home restored from its own backup on a computer with a new connection key', () => {
    const releaseRelay = 'https://restore-release-relay.example.test';
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'home-restored-iroh-', initAuth: true, initEncrypt: true,
            env: {
                HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home',
                HAPPIER_IROH_RELAY_POLICY: 'automatic',
                HAPPIER_IROH_RELAY_URLS: undefined,
            },
        });
    }, 120_000);
    afterEach(async () => {
        vi.unstubAllGlobals();
        vi.mocked(loadHomeIrohNativeLifecycle).mockImplementation(() => native);
        resetServerFeaturesClientForTests();
        harness.resetEnv();
    });
    afterAll(async () => { if (harness) await harness.close(); });

    async function startHome(params: Readonly<{ dataDir: string; endpointId: string; port: number; anonymousSignup: '0' | '1' }>) {
        await resetHomeIrohEndpointStateForTests();
        resetHomeConnectionDescriptorRevisionOwnerForTests();
        vi.mocked(loadHomeIrohNativeLifecycle).mockImplementation(() => nativeWithKey(params.endpointId));
        process.env.HAPPIER_SERVER_LIGHT_DATA_DIR = params.dataDir;
        process.env.AUTH_ANONYMOUS_SIGNUP_ENABLED = params.anonymousSignup;
        delete process.env.HAPPIER_PUBLIC_SERVER_URL;
        const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(process.env);
        if (!continuityStore) throw new Error('Expected file-backed continuity');
        const app = Fastify({ logger: false });
        enableSchemaValidation(app);
        const ingress = installHomeIrohIngress(app);
        enableAuthentication(app as AppFastify);
        featuresRoutes(app as AppFastify, { homeConnectionDescriptorContinuityStore: continuityStore });
        const origin = await app.listen({ host: '127.0.0.1', port: params.port });
        process.env.HAPPIER_CANONICAL_SERVER_URL = origin;
        await prepareHomeIrohStartup(process.env)({
            listener: resolveBoundServerListener(app), ingressPort: await ingress.listen(), continuityStore,
        });
        return { origin, port: Number(new URL(origin).port), close: async () => { await app.close(); } };
    }

    it('stays the same Home for an App that knew it, while another Home and an older description do not', async () => {
        const layoutIn = (name: string) => resolvePersonalHomeRuntimeLayout({
            homeDir: join(harness.baseDir, name), platform: 'linux', mode: 'user',
            env: { HAPPIER_SERVER_LIGHT_DATA_DIR: join(harness.baseDir, name, 'data') },
        });
        vi.stubGlobal('__HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__', releaseRelay);
        const first = layoutIn('first-computer');
        const second = layoutIn('second-computer');
        await mkdir(first.publicFilesDir, { recursive: true });
        await mkdir(first.privateFilesDir, { recursive: true });
        await writeFile(first.databasePath, 'sqlite-fixture');
        await writeFile(first.masterSecretPath, 'master-secret-fixture');
        const identity = await initializeServerIdentityCache(process.env);
        if (!identity) throw new Error('Expected a Home identity');
        const account = await db.account.create({ data: { publicKey: 'restored-home-account', encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
        const keys = { first: '1'.repeat(64), second: '2'.repeat(64) };
        let running: Readonly<{ close: () => Promise<void> }> | null = null;
        const stop = async () => { await running?.close(); running = null; };
        try {
            const original = await startHome({ dataDir: first.dataDir, endpointId: keys.first, port: 0, anonymousSignup: '0' });
            running = original;
            const { origin, port } = original;
            const profile = await adoptHomeProfile({ descriptor: { serverUrl: origin, homeServerIdentityId: identity }, source: 'manual' });
            const openHome = async () => await refreshAuthenticatedServerFeaturesSnapshot({
                credentials: { token, secret: Buffer.alloc(32, 8).toString('base64url') }, serverId: profile.id, force: true,
                scopedTransport: { canonicalServerUrl: origin, runtimeOrigin: origin, carrier: 'https', release: async () => {} },
            });
            const knownKey = () => getServerProfileById(profile.id)?.homeConnectionDescriptor?.endpoints
                .flatMap((endpoint) => endpoint.kind === 'iroh' ? [endpoint.endpointId] : []);
            expect(await openHome()).toMatchObject({ status: 'ready' });
            expect(getServerProfileById(profile.id)?.homeConnectionDescriptor?.revision).toBe(1);
            expect(knownKey()).toEqual([keys.first]);
            await stop();

            const backup = await createPersonalHomeBackup({
                layout: first, outputPath: join(harness.baseDir, 'home.tar'), stagingDir: join(harness.baseDir, 'staging'),
                homeServerIdentityId: identity, schemaVersion: '1', happierVersion: '0.3.0', configuration: {},
                sqlite: { checkpoint: async () => ({ busy: 0 }), quickCheck: async () => true, close: async () => undefined },
            });
            // The new computer's empty runtime still accepts its first Account, so it announces nothing yet.
            running = await startHome({ dataDir: second.dataDir, endpointId: keys.second, port, anonymousSignup: '1' });
            await expect(readFile(resolvePersonalHomeRuntimeArtifactPaths(second).irohEndpointDescriptorPath)).rejects.toMatchObject({ code: 'ENOENT' });
            await stop();
            // The destination has been installed as a Personal Home and has its own server.env.
            const destinationEnvPath = join(second.configDir, 'server.env');
            await mkdir(second.configDir, { recursive: true });
            await writeFile(destinationEnvPath, 'HAPPIER_MANAGED_RELAY_PURPOSE=personal-home\n');
            const restored = await restorePersonalHomeBackup({
                layout: second, archivePath: backup.path, expectedHomeServerIdentityId: identity, confirmOverwrite: true,
                isSchemaSupported: async () => true,
                sqliteMaintenance: async () => ({ checkpoint: async () => ({ busy: 0 }), quickCheck: async () => true, close: async () => undefined }),
                runMigrations: async () => undefined,
                verifyStagedIdentity: async () => true,
                inspectConfigurationStorage: configuration => inspectPersonalHomeSanitizedConfigurationStorage(second, configuration),
                prepareConfiguration: configuration => preparePersonalHomeSanitizedConfiguration(second, configuration),
                startHome: async () => {
                    const env = parseEnvText(await readFile(destinationEnvPath, 'utf8'));
                    expect(env.HAPPIER_MANAGED_RELAY_PURPOSE).toBe('personal-home');
                    expect(env).not.toHaveProperty('HAPPIER_IROH_RELAY_URLS');
                    expect(env.HAPPIER_IROH_RELAY_POLICY ?? 'automatic').toBe('automatic');
                    Object.assign(process.env, env);
                    running = await startHome({ dataDir: second.dataDir, endpointId: keys.second, port, anonymousSignup: '0' });
                },
            });
            expect(restored).toMatchObject({ outcome: 'restored' });
            expect(await openHome()).toMatchObject({ status: 'ready' });
            expect(knownKey()).toEqual([keys.second]);
            const known = getServerProfileById(profile.id);
            expect(known?.homeConnectionDescriptor?.machineRelayUrls).toEqual([releaseRelay]);
            const answer = await (await fetch(`${origin}/v1/features/authenticated`, { headers: { authorization: `Bearer ${token}` } })).text();
            await stop();

            // The first computer comes back with its older description.
            running = await startHome({ dataDir: first.dataDir, endpointId: keys.first, port, anonymousSignup: '0' });
            expect(await openHome()).toMatchObject({ status: 'ready' });
            expect(getServerProfileById(profile.id)?.homeConnectionDescriptor).toEqual(known?.homeConnectionDescriptor);
            await stop();

            // Another Home answers at the same address.
            expect(answer).toContain(identity);
            const other = Fastify({ logger: false });
            running = { close: async () => { await other.close(); } };
            other.get('/v1/features/authenticated', async (_request, reply) => await reply.type('application/json')
                .send(answer.replaceAll(identity, `srv_${'f'.repeat(32)}`)));
            await other.listen({ host: '127.0.0.1', port });
            expect(await openHome()).toEqual({ status: 'error', reason: 'identity_conflict' });
            expect(getServerProfileById(profile.id)?.homeConnectionDescriptor).toEqual(known?.homeConnectionDescriptor);
        } finally {
            await stop();
        }
    });
});
