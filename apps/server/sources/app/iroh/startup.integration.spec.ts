import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { registerKeyChallengeAuthRoute } from '@/app/api/routes/auth/registerKeyChallengeAuthRoute';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { registerHomeReachabilityRoutes } from '@/app/api/routes/home/homeReachabilityRoutes';
import { auth } from '@/app/auth/auth';
import {
    createHomeConnectionDescriptorContinuityStoreForServer,
    HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY,
    HOME_CONNECTION_DESCRIPTOR_PUBLISHED_CACHE_KEY,
} from '@/app/features/homeConnectionDescriptorContinuity';
import { readCommittedHomeConnectionDescriptor, resetHomeConnectionDescriptorRevisionOwnerForTests } from '@/app/features/homeConnectionDescriptorPublication';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { resolveBoundServerListener } from '@/app/runtime/startupReceipt';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { classifyRequestIp } from '@/app/net/requestOrigin';
import { shouldDenyPublicSignupProvisioningAction } from '@/app/integrations/publicUrl/publicSignupProvisioningPolicy';
import { readMtlsRequestEvidence } from '@/app/auth/providers/mtls/mtlsIdentity';
import { createApiRateLimitKeyGenerator } from '@/app/api/utils/apiRateLimitPolicy';
import { installHomeIrohIngress } from '@/app/api/irohIngress';
import { registerMtlsAuthRoutes } from '@/app/auth/providers/mtls/registerMtlsAuthRoutes';
import { createHomeCredentialDestinationDigestV1, encodeBase64 } from '@happier-dev/protocol';
import { createHomeEnrollmentTokenRecipient, getHomeEnrollmentTokenRecipientProfile } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { admitCertificateGatewayRequest } from '@/app/net/requestIngress';
import { resolveHomeIrohEndpointKeyPath } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { HomeReachabilityV1Schema } from '@happier-dev/protocol/home/governance';

import { prepareHomeIrohStartup } from './startup';
import { resetHomeIrohEndpointStateForTests, getHomeIrohEndpointState } from './homeIrohEndpoint';
import type { HomeIrohNativeLifecycle } from './homeIrohNativeLifecycle';

const ENDPOINT_ID = 'a'.repeat(64);
// Only the OS/native carrier is replaced. Startup, policy, descriptor publication,
// HTTP route registration, authentication challenge and SQLite persistence stay real.
const native: HomeIrohNativeLifecycle = {
    createEndpoint: vi.fn(async (request) => {
        await mkdir(dirname(request.keyPath), { recursive: true });
        try { await readFile(request.keyPath); }
        catch (error) {
            if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
            await writeFile(request.keyPath, new Uint8Array(32).fill(7), { mode: 0o600 });
        }
        return { endpointHandle: request.keyPath, endpointId: ENDPOINT_ID, relayMode: 'custom', capProfile: 'homeInteractive', relayUrls: request.relayUrls };
    }),
    startHomeAcceptor: vi.fn(async (request) => ({ endpointHandle: request.endpointHandle, reused: false, status: { running: true } })),
    getEndpointStatus: vi.fn(async () => ({ endpointId: ENDPOINT_ID, directAddresses: ['192.0.2.10:41000'], active: true })),
    stopHomeAcceptor: vi.fn(async () => {}),
    shutdownEndpoint: vi.fn(async () => {}),
};
vi.mock('./homeIrohNativeLifecycle', () => ({ loadHomeIrohNativeLifecycle: () => native }));

// Provenance-pinned old-reader fixture: ui-web-v0.2.19 / ui-web-v0.2.19-preview.25
// at 63829e3cd6a8f1f48b10891af0c8b2313e51ac7e; ../0.2 at c1e74e521fa2e725702ae21b472afe46a9d2d6c6,
// packages/protocol/src/features/payload/featuresResponseSchema.ts. Its z.object
// envelope contains only features/capabilities and drops unknown fields. Nested
// bodies are opaque here: this change only adds the existing descriptor member.
const oldFeaturesEnvelope = z.object({ features: z.unknown(), capabilities: z.unknown() });

describe('Home Iroh startup through real publication, HTTP and persistence', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'home-iroh-startup-', initAuth: true, initEncrypt: true,
            env: {
                HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
                HAPPIER_PUBLIC_SERVER_URL: undefined,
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
        vi.clearAllMocks();
        await db.homeAdministrationEvent.deleteMany();
        await db.homeSettings.deleteMany();
        await db.account.deleteMany();
        harness.resetEnv();
    });
    afterAll(async () => { if (harness) await harness.close(); });

    it.each(['https://ingress.example.test', 'http://happier-agent-qa-unified-work-dev.localhost:3019'])(
        'keeps two redis-streams API replicas HTTPS-only at %s with an honest reachability reason and stable continuity', async (publicServerUrl) => {
        // Each ingress represents a different Home with no previous publication.
        await db.simpleCache.deleteMany({ where: { key: HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY } });
        process.env.HAPPIER_PUBLIC_SERVER_URL = publicServerUrl;
        process.env.HAPPIER_SOCKET_ADAPTER = 'redis-streams';
        const owner = await db.account.create({ data: { publicKey: 'iroh-multi-replica-owner', encryptionMode: 'plain', homeRole: 'owner' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user', authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
        let firstDescriptor: unknown;
        let firstContinuity: unknown;
        // Each reset simulates a fresh process; both stores use the same real
        // simpleCache database. A replica-local disabled mode must not retire
        // or replace the shared HTTPS-only descriptor either.
        for (const mode of ['enabled', 'disabled']) {
            process.env.HAPPIER_HOME_IROH_MODE = mode;
            process.env.HAPPIER_SERVER_LIGHT_DATA_DIR = join(harness.baseDir, `replica-${mode}`);
            const env = { ...process.env, HAPPIER_DB_PROVIDER: 'postgres', DATABASE_URL: 'postgresql://fixture.invalid/home' };
            const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(env);
            if (!continuityStore) throw new Error('Expected shared descriptor continuity');
            const rawApp = Fastify({ logger: false });
            enableSchemaValidation(rawApp);
            const app = rawApp.withTypeProvider<ZodTypeProvider>();
            const ingress = installHomeIrohIngress(app);
            enableAuthentication(app as AppFastify);
            featuresRoutes(app as AppFastify, { homeConnectionDescriptorContinuityStore: continuityStore });
            registerHomeReachabilityRoutes(app as AppFastify);
            try {
                const compose = prepareHomeIrohStartup(env);
                const origin = await app.listen({ host: '127.0.0.1', port: 0 });
                const ingressPort = await ingress.listen();
                await compose({ listener: resolveBoundServerListener(app), ingressPort, continuityStore });
                const reach = await fetch(`${origin}/v1/home/reachability/get`, {
                    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}',
                });
                expect(reach.status).toBe(200);
                expect(HomeReachabilityV1Schema.parse(await reach.json()).iroh).toMatchObject({
                    availability: 'not_available', state: 'unavailable', endpointId: null,
                    failureReason: 'iroh_multi_instance_unsupported',
                });
                const enable = await fetch(`${origin}/v1/home/reachability/iroh/set`, {
                    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'enabled' }),
                });
                expect(await enable.json()).toMatchObject({ error: 'home_iroh_not_available' });
                for (const path of ['/v1/features', '/v1/features/authenticated']) {
                    const features = await fetch(`${origin}${path}`, {
                        headers: { authorization: `Bearer ${token}` },
                    });
                    expect(features.status).toBe(200);
                    const descriptor = FeaturesResponseSchema.parse(await features.json()).homeConnectionDescriptor;
                    expect(descriptor).toMatchObject({ endpoints: [{ kind: 'https', url: publicServerUrl }] });
                    const continuity = await continuityStore.read();
                    if (firstDescriptor === undefined) {
                        firstDescriptor = descriptor;
                        firstContinuity = continuity;
                    } else {
                        expect(descriptor).toEqual(firstDescriptor);
                        expect(continuity).toEqual(firstContinuity);
                    }
                }
                expect(native.createEndpoint).not.toHaveBeenCalled();
                expect(native.startHomeAcceptor).not.toHaveBeenCalled();
            } finally {
                await app.close();
                await resetHomeIrohEndpointStateForTests();
                resetHomeConnectionDescriptorRevisionOwnerForTests();
            }
        }
    });

    it.each(['holder', 'follower'] as const)(
        'keeps one shared descriptor when the %s starts first and the holder restarts', async (first) => {
        const where = { key: HOME_CONNECTION_DESCRIPTOR_CONTINUITY_CACHE_KEY };
        const copyWhere = { key: HOME_CONNECTION_DESCRIPTOR_PUBLISHED_CACHE_KEY };
        await db.simpleCache.deleteMany({ where: copyWhere });
        await db.simpleCache.deleteMany({ where });
        const owner = await db.account.create({ data: { publicKey: 'holder-follower-owner', encryptionMode: 'plain', homeRole: 'owner' } });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user', authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
        const publicUrl = 'https://ingress.example.test';
        const movedUrl = 'https://new-ingress.example.test';

        // Isolated server module graphs, including each process's endpoint and publication owner.
        // Each Prisma client connects to the same disposable SQLite simpleCache table.
        const startReplica = async (
            role: 'holder' | 'follower',
            retire = false,
            ingressUrl = retire && first === 'follower' ? undefined : retire ? movedUrl : publicUrl,
            replicaName: string = role,
        ) => {
            const env = {
                HAPPIER_SOCKET_ADAPTER: 'redis-streams',
                HAPPIER_HOME_IROH_HOLDER: role === 'holder' ? '1' : undefined,
                HAPPIER_HOME_IROH_MODE: retire || (role === 'follower' && first === 'holder') ? 'disabled' : 'enabled',
                HAPPIER_SERVER_LIGHT_DATA_DIR: join(harness.baseDir, `shared-${first}-${replicaName}`),
            };
            harness.resetEnv({ ...env, HAPPIER_PUBLIC_SERVER_URL: ingressUrl });
            vi.resetModules();
            const storage = await import('@/storage/prisma');
            await storage.initDbSqlite();
            const { auth: replicaAuth } = await import('@/app/auth/auth');
            await replicaAuth.init();
            const { initEncrypt } = await import('@/modules/encrypt');
            await initEncrypt();
            await (await import('@/app/serverIdentity/serverIdentity')).initializeServerIdentityCache(process.env);
            const { createHomeConnectionDescriptorContinuityStoreForServer: selectStore } = await import('@/app/features/homeConnectionDescriptorContinuity');
            // Exercise the full-Home database store and consumers with the fixture's real SQLite client.
            const homeEnv = () => ({ ...process.env, HAPPIER_DB_PROVIDER: 'postgres' });
            const continuityStore = selectStore(homeEnv())!;
            const { resolveTeamJoinLinkTarget } = await import('@/app/teams/invitations/joinScreenHome');
            const { readHostedHomeConnectionDescriptor } = await import('@/app/workers/hostedServerGuest');
            const { redeemHomeLoginAssertion } = await import('@/app/accountDirectory/accountDirectoryService');
            const { createHomeApprovalGate } = await import('@/app/api/routes/auth/homeApprovalGate');
            const startup = await import('./startup');
            const endpoint = await import('./homeIrohEndpoint');
            const { readPreparedHomeCredentialDestination } = await import('@/app/features/homeConnectionDescriptorPublication');
            const { readHomeConfigEnvInTx } = await import('@/app/home/settings/homeSettings');
            const { inTx } = await import('@/storage/inTx');
            const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
            enableSchemaValidation(app);
            const { installHomeIrohIngress: installReplicaIngress } = await import('@/app/api/irohIngress');
            const ingress = installReplicaIngress(app);
            const { enableAuthentication: enableReplicaAuth } = await import('@/app/api/utils/enableAuthentication');
            enableReplicaAuth(app as AppFastify);
            const { featuresRoutes: registerReplicaFeatures } = await import('@/app/api/routes/features/featuresRoutes');
            registerReplicaFeatures(app as AppFastify, { homeConnectionDescriptorContinuityStore: continuityStore });
            const close = async () => {
                await endpoint.resetHomeIrohEndpointStateForTests();
                await app.close();
                await storage.shutdownDbClient();
            };
            try {
                const compose = startup.prepareHomeIrohStartup(process.env);
                await app.listen({ host: '127.0.0.1', port: 0 });
                const ingressPort = await ingress.listen();
                await compose({ listener: resolveBoundServerListener(app), ingressPort, continuityStore });
            } catch (error) {
                await close();
                throw error;
            }

            return {
                continuityStore,
                close,
                enableIroh: () => {
                    harness.resetEnv({ ...env, HAPPIER_HOME_IROH_MODE: 'enabled', HAPPIER_PUBLIC_SERVER_URL: ingressUrl });
                    return startup.startComposedHomeIrohEndpoint(homeEnv());
                },
                readDestination: (prepared: NonNullable<ReturnType<typeof FeaturesResponseSchema.parse>['homeConnectionDescriptor']>) =>
                    inTx(async (tx) => readPreparedHomeCredentialDestination({
                        env: await readHomeConfigEnvInTx(tx, homeEnv()), prepared, continuityStore, tx,
                    })),
                readJoin: () => resolveTeamJoinLinkTarget(homeEnv(), continuityStore),
                readHosted: () => readHostedHomeConnectionDescriptor(homeEnv()),
                redeem: (assertion: unknown) => {
                    const configured = { ...homeEnv(), HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED: '0' };
                    return redeemHomeLoginAssertion({
                        assertion, env: configured, homeApprovalGate: createHomeApprovalGate(configured),
                        issueHomeToken: (tx, accountId) => replicaAuth.createTokenInTx(tx, accountId, undefined, {
                            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                        }),
                    });
                },
                read: async (url = ingressUrl, identityEnv: NodeJS.ProcessEnv = {}) => {
                    harness.resetEnv({ ...env, HAPPIER_PUBLIC_SERVER_URL: url, ...identityEnv });
                    const publicResult = await app.inject({ url: '/v1/features' });
                    expect(publicResult.statusCode).toBe(200);
                    const authenticated = await app.inject({ url: '/v1/features/authenticated', headers: { authorization: `Bearer ${token}` } });
                    expect(authenticated.statusCode).toBe(200);
                    return {
                        public: FeaturesResponseSchema.parse(publicResult.json()).homeConnectionDescriptor,
                        authenticated: FeaturesResponseSchema.parse(authenticated.json()).homeConnectionDescriptor,
                    };
                },
            };
        };

        const live = new Set<Awaited<ReturnType<typeof startReplica>>>();
        const open = async (...params: Parameters<typeof startReplica>) => {
            const replica = await startReplica(...params);
            live.add(replica);
            return replica;
        };
        let earlyFollower: Awaited<ReturnType<typeof startReplica>> | null = null;
        try {
            if (first === 'follower') {
                const oldUrl = 'https://old-ingress.example.test';
                const firstReplica = await open('follower', false, oldUrl);
                const secondReplica = await open('follower', false, oldUrl, 'second-follower');
                const initial = await firstReplica.read();
                expect(initial.public?.endpoints).toEqual([{ kind: 'https', url: oldUrl }]);
                expect(initial.authenticated).toEqual(initial.public);
                expect(await secondReplica.read()).toEqual(initial);
                await secondReplica.close();
                live.delete(secondReplica);

                earlyFollower = await open('follower', false, publicUrl, 'second-follower');
                const afterRestart = await earlyFollower.read();
                expect(afterRestart.public?.endpoints, 'HTTPS-only Home publishes its changed address at restart').toEqual([
                    { kind: 'https', url: publicUrl },
                ]);
                expect(afterRestart.authenticated).toEqual(afterRestart.public);
                expect(afterRestart.public?.revision).toBeGreaterThan(initial.public?.revision ?? 0);
                const newContinuity = await earlyFollower.continuityStore.read();
                for (let attempt = 0; attempt < 2; attempt += 1) {
                    expect.soft(await firstReplica.read(), 'superseded follower stays silent at its old address').toEqual({
                        public: undefined, authenticated: undefined,
                    });
                    expect.soft(await earlyFollower.read(), 'new address stays published').toEqual(afterRestart);
                }
                expect.soft(await earlyFollower.continuityStore.read(), 'followers stop advancing the revision').toEqual(newContinuity);
                await firstReplica.close();
                live.delete(firstReplica);
            }
            const holder = await open('holder');
            const published = await holder.read();
            expect(published.public?.endpoints).toEqual([
                { kind: 'https', url: publicUrl },
                { kind: 'iroh', endpointId: ENDPOINT_ID, relayUrls: ['https://relay.example.test'] },
            ]);
            expect(published.authenticated?.endpoints[1]).toMatchObject({ kind: 'iroh', directAddresses: ['192.0.2.10:41000'] });
            const holderDescriptor = published.authenticated;
            if (!holderDescriptor) throw new Error('Holder descriptor is required for the signed login fixture');
            const holderJoin = await holder.readJoin();
            expect(holderJoin).toMatchObject({ serverId: published.authenticated.homeServerIdentityId, homeTarget: expect.any(String) });
            const signer = await import('@/app/accountDirectory/accountDirectorySigner');
            const signing = signer.accountDirectorySigningKeyMetadata(process.env);
            const serverId = published.authenticated.homeServerIdentityId;
            await db.accountDirectoryLink.create({ data: {
                accountId: owner.id, issuerServerIdentityId: serverId, issuerSubjectId: owner.id,
                issuerSigningKeyId: signing.keyId,
                issuerSigningPublicKey: new Uint8Array(signer.resolveAccountDirectorySigningKeyPair(process.env).publicKey),
            } });
            const recipient = await createHomeEnrollmentTokenRecipient(getHomeEnrollmentTokenRecipientProfile(), randomBytes);
            const mintAssertion = () => signer.mintHomeLoginAssertion({
                issuerSubjectId: owner.id, audienceHomeServerIdentityId: serverId, env: process.env,
                clientBoxPublicKeyBase64: encodeBase64(recipient.publicKey, 'base64'),
                credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(holderDescriptor),
            });
            const committed = await holder.continuityStore.read();
            expect(committed?.irohEndpointId).toBe(ENDPOINT_ID);
            const follower = earlyFollower ?? await open('follower');
            expect.soft(await follower.continuityStore.read(), 'follower startup changed the holder record').toEqual(committed);
            const followerFeatures = await follower.read();
            expect.soft(followerFeatures.public, 'GET /v1/features on follower').toEqual(published.public);
            expect.soft(followerFeatures.authenticated, 'GET /v1/features/authenticated on follower').toEqual(published.authenticated);
            expect.soft(await follower.readJoin(), 'joinScreenHome on follower').toEqual(holderJoin);
            const hosted = await follower.readHosted().catch((error: unknown) =>
                ({ error: error instanceof Error ? error.name : error }));
            expect.soft(hosted, 'hostedServerGuest on follower').toEqual(published.authenticated);
            const redeemed = await follower.redeem(await mintAssertion()).catch((error: unknown) =>
                ({ error: error && typeof error === 'object' && 'code' in error ? error.code : error }));
            expect.soft(redeemed, 'accountDirectoryService redemption on follower').toMatchObject({
                homeServerIdentityId: serverId, sealedHomeTokenBase64Url: expect.any(String),
            });
            if (first === 'holder') {
                expect.soft(await follower.read(movedUrl), 'follower omits the copy after its configured public address changes').toEqual({
                    public: undefined, authenticated: undefined,
                });
                await expect.soft(follower.readDestination(holderDescriptor), 'transaction refuses a prepared record after ingress changes')
                    .rejects.toThrow('Home connection descriptor publication is unavailable');
                await expect.soft(follower.redeem(await mintAssertion()), 'old-address assertion cannot issue a token')
                    .rejects.toMatchObject({ code: 'home_redemption_unavailable' });
            }
            expect.soft(await follower.continuityStore.read(), 'follower features changed the holder record').toEqual(committed);
            expect.soft(await holder.read(), 'holder answers after follower features').toEqual(published);
            await holder.close();
            live.delete(holder);

            expect.soft(await follower.read(), 'follower reads while holder is stopped').toEqual(published);

            const restartedHolder = await open('holder');
            expect.soft(await restartedHolder.read(), 'holder restart changed the descriptor').toEqual(published);
            expect.soft(await restartedHolder.continuityStore.read(), 'holder restart changed the record').toEqual(committed);
            if (first === 'holder') {
                await db.$executeRaw`
                    CREATE TRIGGER reject_home_descriptor_copy BEFORE UPDATE ON "SimpleCache"
                    WHEN OLD."key" = 'home.connection-descriptor.published.v1'
                    BEGIN SELECT RAISE(ABORT, 'descriptor write failed'); END
                `;
                try {
                    const refused = await restartedHolder.read(movedUrl);
                    expect.soft(refused.authenticated, 'failed copy write omits the candidate').toBeUndefined();
                    expect.soft(await restartedHolder.continuityStore.read(), 'failed copy write rolls back continuity').toEqual(committed);
                    expect.soft(await follower.read(), 'failed copy write preserves the previous publication').toEqual(published);
                } finally {
                    await db.$executeRaw`DROP TRIGGER reject_home_descriptor_copy`;
                }
            }
            await restartedHolder.read(movedUrl); // The authenticated request publishes the moved ingress.
            let moved = await restartedHolder.read(movedUrl);
            expect(moved.authenticated?.endpoints[0]).toEqual({ kind: 'https', url: movedUrl });
            expect(moved.authenticated?.revision).toBeGreaterThan(published.authenticated?.revision ?? 0);
            let movedRecord = await restartedHolder.continuityStore.read();
            expect.soft(await follower.read(movedUrl), 'follower answers after the holder moves ingress').toEqual(moved);
            expect.soft(await follower.read(movedUrl, {
                HAPPIER_CANONICAL_SERVER_URL: 'https://other-home.example.test',
            }), 'follower rejects another canonical address').toEqual({ public: undefined, authenticated: undefined });
            if (first === 'holder') {
                const copy = await db.simpleCache.findUnique({ where: copyWhere });
                expect.soft(copy?.value.length ?? 0, 'descriptor exceeds the continuity payload budget').toBeGreaterThan(191);
                if (copy) {
                    expect.soft(JSON.parse(copy.value), 'the stored copy has the authenticated shape').toEqual(moved.authenticated);
                    const omitted = { public: undefined, authenticated: undefined };
                    for (const value of [
                        '{',
                        JSON.stringify(published.authenticated),
                        JSON.stringify({ ...moved.authenticated, endpoints: published.authenticated.endpoints }),
                    ]) {
                        await db.simpleCache.update({ where: copyWhere, data: { value } });
                        expect.soft(await follower.read(movedUrl), 'unreadable, old or content-mismatched copy').toEqual(omitted);
                    }
                    await db.simpleCache.delete({ where: copyWhere });
                    const recovered = (await follower.read(movedUrl)).authenticated;
                    expect.soft(recovered?.endpoints, 'older continuity with no descriptor copy recovers HTTPS').toEqual([
                        { kind: 'https', url: movedUrl },
                    ]);
                    expect.soft(recovered?.revision, 'HTTPS fallback advances legacy continuity').toBeGreaterThan(moved.authenticated?.revision ?? 0);
                    expect.soft((await follower.continuityStore.read())?.irohEndpointId, 'fallback preserves the pin').toBe(ENDPOINT_ID);
                    const restored = await restartedHolder.read(movedUrl);
                    expect.soft(restored.authenticated?.endpoints, 'holder wins after fallback').toEqual(moved.authenticated?.endpoints);
                    expect.soft(restored.authenticated?.revision, 'holder advances the HTTPS fallback revision').toBeGreaterThan(recovered?.revision ?? 0);
                    moved = await restartedHolder.read(movedUrl);
                    movedRecord = await restartedHolder.continuityStore.read();
                    expect.soft(await follower.read(movedUrl), 'holder saves its copy again').toEqual(moved);
                }
            }
            expect.soft(await follower.continuityStore.read(), 'follower changed the moved holder record').toEqual(movedRecord);
            await restartedHolder.close();
            live.delete(restartedHolder);

            const retiringHolder = await open('holder', true);
            const retired = await retiringHolder.read();
            if (first === 'holder') {
                expect(retired.authenticated?.endpoints).toEqual([{ kind: 'https', url: movedUrl }]);
                expect(retired.authenticated?.revision).toBeGreaterThan(moved.authenticated?.revision ?? 0);
                expect.soft((await follower.continuityStore.read())?.irohEndpointId, 'retirement with HTTPS clears the pinned endpoint').toBeUndefined();
                const staleCopy = await db.simpleCache.findUnique({ where: copyWhere });
                expect.soft(JSON.parse(staleCopy?.value ?? 'null'), 'the older Iroh copy still exists').toEqual(moved.authenticated);
                expect.soft(await follower.read(movedUrl), 'follower ignores the stale Iroh copy after retirement').toEqual(retired);
                const finalUrl = 'https://retired-ingress.example.test';
                const restartedFollower = await open('follower', false, finalUrl);
                const republished = await restartedFollower.read();
                expect(republished.public?.endpoints).toEqual([{ kind: 'https', url: finalUrl }]);
                expect(republished.authenticated).toEqual(republished.public);
                expect(republished.public?.revision).toBeGreaterThan(retired.public?.revision ?? 0);
                expect.soft(await follower.read(finalUrl), 'another follower answers the post-retirement address').toEqual(republished);
                expect((await retiringHolder.enableIroh()).status).toBe('active');
                const reenabled = await retiringHolder.read();
                expect.soft(reenabled.authenticated?.endpoints, 'same holder republishes Iroh after a follower advances continuity').toEqual(moved.authenticated?.endpoints);
                expect.soft(reenabled.authenticated?.revision ?? 0, 'reenabled holder revision advances from the follower').toBeGreaterThan(republished.authenticated?.revision ?? 0);
                const current = await retiringHolder.read();
                expect.soft(await follower.read(movedUrl), 'follower serves the returning holder after having published HTTPS').toEqual(current);
                expect.soft(await restartedFollower.read(), 'follower with old ingress cannot overwrite or serve the returning holder').toEqual({
                    public: undefined, authenticated: undefined,
                });
                expect.soft(await retiringHolder.read(), 'returning holder still answers').toEqual(current);
            } else {
                expect(retired).toEqual({ public: undefined, authenticated: undefined });
                expect.soft(await db.simpleCache.findUnique({ where: copyWhere }), 'retirement without HTTPS withdraws the saved descriptor').toBeNull();
                expect.soft(await follower.continuityStore.read(), 'retirement without a replacement keeps continuity').toEqual(movedRecord);
                expect.soft(await follower.read(undefined, { HAPPIER_PUBLIC_SERVER_URL: undefined }), 'follower without HTTPS observes explicit retirement without a replacement').toEqual(retired);
                const recovered = (await follower.read(publicUrl)).authenticated;
                expect.soft(recovered?.endpoints, 'missing Iroh copy permits HTTPS recovery by a superseded follower').toEqual([
                    { kind: 'https', url: publicUrl },
                ]);
                expect.soft(recovered?.revision ?? 0, 'recovery advances the withdrawn Iroh revision').toBeGreaterThan(moved.authenticated?.revision ?? 0);
                expect.soft((await follower.continuityStore.read())?.irohEndpointId, 'HTTPS-only recovery retains the prior pin').toBe(ENDPOINT_ID);
            }
        } finally {
            for (const replica of live) await replica.close();
            await db.simpleCache.deleteMany({ where });
            await db.simpleCache.deleteMany({ where: copyWhere });
        }
    });

    it('classifies native ingress as remote across live policy changes and ignores forged proxy identity', async () => {
        process.env.HAPPIER_SERVER_LIGHT_DATA_DIR = join(harness.baseDir, 'provenance');
        process.env.HAPPIER_FEATURE_AUTH_MTLS__ENABLED = '1';
        process.env.HAPPIER_FEATURE_AUTH_MTLS__MODE = 'forwarded';
        process.env.HAPPIER_SERVER_TRUST_PROXY = '127.0.0.1';
        process.env.HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS = '1';
        process.env.HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE = 'san_email';
        process.env.HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER = 'x-happier-client-cert-email';
        process.env.HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES = 'happier://';
        process.env.HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED = '1';
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
        const env = { ...process.env };
        const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(env);
        const rawApp = Fastify({ logger: false, trustProxy: true });
        enableSchemaValidation(rawApp);
        const app = rawApp.withTypeProvider<ZodTypeProvider>();
        const ingress = installHomeIrohIngress(app);
        app.addHook('onRequest', async (request) => admitCertificateGatewayRequest(request.raw, address => address === '127.0.0.1'));
        enableAuthentication(app as AppFastify);
        registerMtlsAuthRoutes(app as AppFastify);
        const rateKey = createApiRateLimitKeyGenerator({}, { strategy: 'ip-only' });
        app.get('/ingress', async (request) => {
            const evidence = readMtlsRequestEvidence({ env: process.env, headers: request.headers, request: request.raw });
            return {
                classification: classifyRequestIp(request.ip),
                denied: shouldDenyPublicSignupProvisioningAction({ env: process.env, requestIp: request.ip, methodId: 'key_challenge', mode: 'keyed' }),
                identity: evidence.status === 'recognized' ? evidence.identity.providerUserId : null,
                rateKey: await rateKey(request),
            };
        });
        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const listener = resolveBoundServerListener(app);
            const ingressPort = await ingress.listen();
            await prepareHomeIrohStartup(env)({ listener, ingressPort, continuityStore });
            const target = vi.mocked(native.startHomeAcceptor).mock.calls[0]?.[0];
            if (!target) throw new Error('Expected native ingress target');
            const irohOrigin = `http://${target.targetHost}:${target.targetPort}`;
            const headers = { 'x-forwarded-for': '127.0.0.1', 'x-happier-ingress': 'loopback', 'x-happier-client-cert-email': 'alice@example.test' };
            const probe = async (url: string) => await (await fetch(`${url}/ingress`, { headers })).json();
            expect(await probe(irohOrigin)).toMatchObject({ classification: 'public', denied: false, identity: null, rateKey: 'ip:iroh' });
            process.env.HAPPIER_AUTH_PUBLIC_PROVISION_DENY_METHODS = 'key_challenge';
            process.env.HAPPIER_AUTH_PUBLIC_PROVISION_DENY_IP_CLASSES = 'public';
            process.env.HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS = '1';
            process.env.HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE = 'san_email';
            process.env.HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER = 'x-happier-client-cert-email';
            expect(await probe(irohOrigin)).toMatchObject({ classification: 'public', denied: true, identity: null, rateKey: 'ip:iroh' });
            const login = await fetch(`${irohOrigin}/v1/auth/mtls`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
            expect(login.status).toBe(401);
            expect(await login.json()).toMatchObject({ error: 'mtls-required' });
            const complete = await fetch(`${irohOrigin}/v1/auth/mtls/complete?returnTo=${encodeURIComponent('happier://mtls')}`, { headers, redirect: 'manual' });
            expect(complete.status).toBe(302);
            expect(complete.headers.get('location')).toBe('happier://mtls?error=mtls-required');
            expect(await db.accountIdentity.count()).toBe(0);
            expect(await probe(origin)).toMatchObject({ classification: 'private', denied: false, identity: 'alice@example.test', rateKey: 'ip:127.0.0.1' });
            delete process.env.HAPPIER_AUTH_PUBLIC_PROVISION_DENY_METHODS;
            expect(await probe(irohOrigin)).toMatchObject({ classification: 'public', denied: false, identity: null });
            expect(target.targetPort).not.toBe(listener?.port);
        } finally { await app.close(); }
    });

    it.each([
        { label: 'full PostgreSQL composition', provider: 'postgres', canonical: 'https://home.example.test', holder: false },
        { label: 'ordinary QA Home', provider: 'sqlite', canonical: 'http://home-qa.localhost:3039', holder: false },
        { label: 'declared redis-streams holder', provider: 'postgres', canonical: 'https://home.example.test', holder: true },
    ])('publishes $label and keeps its sign-in audience through a different HTTP port', async ({ provider, canonical, holder }) => {
        process.env.HAPPIER_CANONICAL_SERVER_URL = canonical;
        if (holder) {
            process.env.HAPPIER_SOCKET_ADAPTER = 'redis-streams';
            process.env.HAPPIER_HOME_IROH_HOLDER = '1';
        }
        // The full-server persistence selector uses the real simpleCache table;
        // a disposable SQLite database supplies that system boundary for this test.
        const env = { ...process.env, HAPPIER_DB_PROVIDER: provider,
            ...(provider === 'postgres' ? { DATABASE_URL: 'postgresql://fixture.invalid/home' } : {}),
        };
        const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(env);
        if (!continuityStore) throw new Error('Expected durable Home continuity');
        const compose = prepareHomeIrohStartup(env);
        const rawApp = Fastify({ logger: false });
        enableSchemaValidation(rawApp);
        const app = rawApp.withTypeProvider<ZodTypeProvider>();
        const ingress = installHomeIrohIngress(app);
        enableAuthentication(app as AppFastify);
        registerKeyChallengeAuthRoute(app as AppFastify);
        featuresRoutes(app as AppFastify, { homeConnectionDescriptorContinuityStore: continuityStore });
        registerHomeReachabilityRoutes(app as AppFastify);
        try {
            await app.listen({ host: '127.0.0.1', port: 0 });
            const listener = resolveBoundServerListener(app);
            if (!listener) throw new Error('Expected bound API listener');
            const origin = `http://127.0.0.1:${listener.port}`;
            const ingressPort = await ingress.listen();
            await compose({ listener, ingressPort, continuityStore });
            expect(native.startHomeAcceptor).toHaveBeenCalledWith({ endpointHandle: expect.any(String), targetHost: '127.0.0.1', targetPort: ingressPort });
            expect(ingressPort).not.toBe(listener.port);
            const features = await fetch(`${origin}/v1/features`);
            expect(features.status).toBe(200);
            const raw: unknown = await features.json();
            const current = FeaturesResponseSchema.parse(raw);
            expect(current.homeConnectionDescriptor).toMatchObject({ canonicalServerUrl: canonical, endpoints: [{ kind: 'iroh', endpointId: ENDPOINT_ID }] });
            expect(current.homeConnectionDescriptor?.endpoints[0]).not.toHaveProperty('directAddresses');
            const old = oldFeaturesEnvelope.parse(raw);
            expect(old).not.toHaveProperty('homeConnectionDescriptor');
            expect(FeaturesResponseSchema.parse(old).homeConnectionDescriptor).toBeUndefined();

            const challenge = await fetch(`${origin}/v1/auth/challenge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
            expect(challenge.status).toBe(200);
            expect(await challenge.json()).toMatchObject({ audience: { origin: canonical } });
            expect(canonical).not.toBe(origin);

            const published = await readCommittedHomeConnectionDescriptor({ env, continuityStore });
            await resetHomeIrohEndpointStateForTests();
            resetHomeConnectionDescriptorRevisionOwnerForTests();
            await prepareHomeIrohStartup(env)({ listener, ingressPort, continuityStore });
            expect(await readCommittedHomeConnectionDescriptor({ env, continuityStore })).toEqual(published);
            expect(vi.mocked(native.createEndpoint).mock.calls[1]?.[0].keyPath).toBe(vi.mocked(native.createEndpoint).mock.calls[0]?.[0].keyPath);
            expect(await getHomeIrohEndpointState()).toMatchObject({ status: 'active', snapshot: { endpoint: { endpointId: ENDPOINT_ID } } });

            // Exercise the existing owner transport, not a bare setting write.
            process.env.HAPPIER_PUBLIC_SERVER_URL = 'https://ingress.example.test';
            const owner = await db.account.create({ data: { publicKey: `iroh-opt-out-${provider}`, encryptionMode: 'plain', homeRole: 'owner' } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user', authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
            const optOut = await fetch(`${origin}/v1/home/reachability/iroh/set`, {
                method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'disabled' }),
            });
            expect(optOut.status).toBe(200);
            expect(await getHomeIrohEndpointState()).toMatchObject({ status: 'retired', snapshot: null });
            const retired = await readCommittedHomeConnectionDescriptor({ env: { ...env, HAPPIER_PUBLIC_SERVER_URL: process.env.HAPPIER_PUBLIC_SERVER_URL }, continuityStore });
            expect(retired?.endpoints).toEqual([{ kind: 'https', url: 'https://ingress.example.test' }]);
            expect(retired?.revision).toBeGreaterThan(published?.revision ?? 0);
            expect((await db.homeSettings.findUniqueOrThrow({ where: { id: 'home' } })).values).toMatchObject({ HAPPIER_HOME_IROH_MODE: 'disabled' });
            expect((await fetch(`${origin}/v1/auth/challenge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
        } finally { await app.close(); }
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['live retry', 'restart'])(
        'finishes a pending Home retirement on %s and accepts a fresh endpoint', async (recovery) => {
            process.env.HAPPIER_SERVER_LIGHT_DATA_DIR = join(harness.baseDir, `pending-retirement-${recovery === 'restart' ? 'restart' : 'live'}`);
            process.env.HAPPIER_PUBLIC_SERVER_URL = 'https://ingress.example.test';
            const keyPath = resolveHomeIrohEndpointKeyPath({ env: process.env });
            const keyDir = dirname(keyPath);
            const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(process.env);
            if (!continuityStore) throw new Error('Expected durable Home continuity');
            const account = await db.account.create({ data: { publicKey: 'iroh-pending-retirement', encryptionMode: 'plain', homeRole: 'owner' } });
            const token = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });

            const rawApp = Fastify({ logger: false });
            enableSchemaValidation(rawApp);
            const app = rawApp.withTypeProvider<ZodTypeProvider>();
            const ingress = installHomeIrohIngress(app);
            enableAuthentication(app as AppFastify);
            registerHomeReachabilityRoutes(app as AppFastify);
            const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${token}` } });
            const setMode = (mode: 'enabled' | 'disabled') => post('/v1/home/reachability/iroh/set', { mode });
            let freshEndpointId = ENDPOINT_ID;
            const createEndpoint = native.createEndpoint;
            const createEndpointImplementation = vi.mocked(createEndpoint).getMockImplementation()!;
            const endpointStatusImplementation = vi.mocked(native.getEndpointStatus).getMockImplementation()!;
            vi.mocked(createEndpoint).mockImplementation(async (request) => ({
                ...await createEndpointImplementation(request), endpointId: freshEndpointId,
            }));
            vi.mocked(native.getEndpointStatus).mockImplementation(async (request) => {
                const status = await endpointStatusImplementation(request);
                return status && { ...status, endpointId: freshEndpointId };
            });

            try {
                await app.listen({ host: '127.0.0.1', port: 0 });
                const listener = resolveBoundServerListener(app);
                const ingressPort = await ingress.listen();
                const start = async () => await prepareHomeIrohStartup(await readHomeConfigEnv())({
                    listener, ingressPort, continuityStore,
                });
                const restart = async () => {
                    await resetHomeIrohEndpointStateForTests();
                    resetHomeConnectionDescriptorRevisionOwnerForTests();
                    await start();
                };
                await start();
                await expect(continuityStore.read()).resolves.toMatchObject({ irohEndpointId: ENDPOINT_ID });
                await chmod(keyDir, 0o500);

                expect((await setMode('disabled')).statusCode).toBe(200);
                const pending = await continuityStore.read();
                expect(pending).toMatchObject({ irohEndpointId: ENDPOINT_ID });
                if (recovery === 'restart') await restart();

                const status = await post('/v1/home/reachability/get', {});
                expect(status.statusCode).toBe(200);
                expect(HomeReachabilityV1Schema.parse(status.json()).iroh).toMatchObject({
                    mode: 'disabled', state: 'failed', failureReason: 'endpoint_cleanup_pending', endpointId: null,
                });
                await expect(stat(keyPath)).resolves.toBeDefined();
                await expect(continuityStore.read()).resolves.toEqual(pending);

                await chmod(keyDir, 0o700);
                if (recovery === 'restart') await restart();
                else expect((await setMode('disabled')).statusCode).toBe(200);

                const retired = await post('/v1/home/reachability/get', {});
                expect(retired.statusCode).toBe(200);
                expect(HomeReachabilityV1Schema.parse(retired.json()).iroh).toMatchObject({
                    mode: 'disabled', state: 'retired', failureReason: null, endpointId: null,
                });
                await expect(stat(keyPath)).rejects.toMatchObject({ code: 'ENOENT' });
                const reopenedStore = createHomeConnectionDescriptorContinuityStoreForServer(process.env)!;
                const withoutIroh = await reopenedStore.read();
                expect(withoutIroh).toMatchObject({ revision: pending!.revision + 1 });
                expect(withoutIroh).not.toHaveProperty('irohEndpointId');

                freshEndpointId = 'b'.repeat(64);
                const renewed = await setMode('enabled');
                expect(renewed.statusCode).toBe(200);
                expect(HomeReachabilityV1Schema.parse(renewed.json()).iroh).toMatchObject({
                    mode: 'enabled', state: 'active', endpointId: freshEndpointId,
                });
                await expect(reopenedStore.read()).resolves.toMatchObject({
                    revision: withoutIroh!.revision + 1, irohEndpointId: freshEndpointId,
                });
            } finally {
                await chmod(keyDir, 0o700).catch(() => undefined);
                vi.mocked(createEndpoint).mockImplementation(createEndpointImplementation);
                vi.mocked(native.getEndpointStatus).mockImplementation(endpointStatusImplementation);
                await app.close();
            }
        },
    );

    it('republishes and avoids transient public descriptor omission when active endpoint directAddresses change in place', async () => {
        process.env.HAPPIER_SERVER_LIGHT_DATA_DIR = join(harness.baseDir, 'direct-addresses-republish');
        const env = { ...process.env, HAPPIER_DB_PROVIDER: 'sqlite' };
        const continuityStore = createHomeConnectionDescriptorContinuityStoreForServer(env);
        if (!continuityStore) throw new Error('Expected durable Home continuity');
        const rawApp = Fastify({ logger: false });
        enableSchemaValidation(rawApp);
        const app = rawApp.withTypeProvider<ZodTypeProvider>();
        const ingress = installHomeIrohIngress(app);
        enableAuthentication(app as AppFastify);
        featuresRoutes(app as AppFastify, { homeConnectionDescriptorContinuityStore: continuityStore });

        let directAddresses = ['192.0.2.10:41000'];
        vi.mocked(native.getEndpointStatus).mockImplementation(async () => ({
            endpointId: ENDPOINT_ID,
            directAddresses: [...directAddresses],
            active: true,
        }));

        try {
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            const listener = resolveBoundServerListener(app);
            const ingressPort = await ingress.listen();
            await prepareHomeIrohStartup(env)({ listener, ingressPort, continuityStore });

            const initialPublic = await readCommittedHomeConnectionDescriptor({ env, continuityStore });
            expect(initialPublic?.revision).toBe(1);
            expect(initialPublic?.endpoints).toEqual([{ kind: 'iroh', endpointId: ENDPOINT_ID, relayUrls: ['https://relay.example.test'] }]);

            // Simulate directAddresses changing on the active endpoint while the in-process committed cache is unprimed.
            resetHomeConnectionDescriptorRevisionOwnerForTests();
            directAddresses = ['198.51.100.9:54321'];
            const afterInPlaceMutation = await readCommittedHomeConnectionDescriptor({ env, continuityStore });
            expect(afterInPlaceMutation).toBeDefined();
            expect(afterInPlaceMutation?.revision).toBe(2);
            expect(afterInPlaceMutation?.endpoints).toEqual([{ kind: 'iroh', endpointId: ENDPOINT_ID, relayUrls: ['https://relay.example.test'] }]);

            // Subsequent directAddresses change observed via getHomeIrohEndpointState triggers automatic republication.
            directAddresses = ['203.0.113.44:54321'];
            await getHomeIrohEndpointState();
            await vi.waitFor(async () => {
                expect((await continuityStore.read())?.revision).toBe(3);
            });

            const featuresRes = await fetch(`${origin}/v1/features`);
            expect(featuresRes.status).toBe(200);
            const featuresPayload = FeaturesResponseSchema.parse(await featuresRes.json());
            expect(featuresPayload.homeConnectionDescriptor?.revision).toBe(3);
            expect(featuresPayload.homeConnectionDescriptor?.endpoints).toEqual([
                { kind: 'iroh', endpointId: ENDPOINT_ID, relayUrls: ['https://relay.example.test'] },
            ]);
        } finally {
            vi.mocked(native.getEndpointStatus).mockImplementation(async () => ({
                endpointId: ENDPOINT_ID,
                directAddresses: ['192.0.2.10:41000'],
                active: true,
            }));
            await app.close();
        }
    });
});
