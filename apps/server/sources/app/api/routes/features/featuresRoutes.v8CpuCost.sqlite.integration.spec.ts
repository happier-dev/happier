import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import type { HomeHostFact } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import {
    accountDirectorySigningKeyMetadata,
    resolveAccountDirectorySigningKeyPair,
} from '@/app/accountDirectory/accountDirectorySigner';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import {
    admitImmutableResponse,
    admitResponse,
    enableSchemaValidation,
    orderAsDeclared,
} from '@/app/api/utils/enableSchemaValidation';
import { resolveServerFeaturePayload, resolveServerFeatureGate } from '@/app/features/catalog/resolveServerFeaturePayload';
import { serverFeatureRegistry } from '@/app/features/catalog/serverFeatureRegistry';
import { featuresSchema } from '@/app/features/types';
import { composeHomeConfigEnv } from '@/app/home/settings/homeConfigOverlay';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { featuresRoutes } from './featuresRoutes';

describe('W18-B features / signer / overlay / schema-validation V8 CPU cost contracts', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-features-v8-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('reuses frozen accountDirectorySigningKeyMetadata for the same HANDY_MASTER_SECRET and invalidates immediately on rotation', () => {
        const env = { HANDY_MASTER_SECRET: 'w18b-signing-key-secret-a' };
        const first = accountDirectorySigningKeyMetadata(env);
        const second = accountDirectorySigningKeyMetadata({ HANDY_MASTER_SECRET: '  w18b-signing-key-secret-a  ' });
        expect(second).toBe(first);
        expect(Object.isFrozen(first)).toBe(true);

        const rotated = accountDirectorySigningKeyMetadata({ HANDY_MASTER_SECRET: 'w18b-signing-key-secret-b' });
        expect(rotated).not.toBe(first);
        expect(rotated.keyId).not.toBe(first.keyId);

        // KeyPair callers remain isolated from cross-caller buffer mutation.
        const pairA = resolveAccountDirectorySigningKeyPair(env);
        const origByte = pairA.publicKey[0]!;
        pairA.publicKey[0] = origByte ^ 0xff;
        const pairB = resolveAccountDirectorySigningKeyPair(env);
        expect(pairB.publicKey[0]).toBe(origByte);
    });

    it('validates featuresSchema once across repeated warm GET /v1/features/authenticated calls and invalidates immediately on state changes', async () => {
        harness.resetEnv({
            HANDY_MASTER_SECRET: 'w18b-features-route-master-secret',
            HAPPIER_PUBLIC_SERVER_URL: undefined,
            HAPPIER_RELAY_ACCESS_INFER_PUBLIC_URL: '0',
            HAPPIER_TAILSCALE_INFER_PUBLIC_URL: '0',
            HAPPIER_AUTH_PUBLIC_PROVISION_DENY_METHODS: undefined,
        });

        let homeSearchState: { enabled: true } | undefined = undefined;
        let resolveHostFact!: (fact: HomeHostFact) => void;
        const hostFactPromise = new Promise<HomeHostFact>((resolve) => {
            resolveHostFact = resolve;
        });

        const zodRunSpy = vi.spyOn(featuresSchema._zod, 'run');
        const featuresParseSpy = vi.spyOn(featuresSchema, 'parse');
        const featuresSafeParseSpy = vi.spyOn(featuresSchema, 'safeParse');

        try {
            await withAuthenticatedTestApp(
                (app) => featuresRoutes(app, {
                    resolveHomeSearchCapability: () => homeSearchState,
                    resolveHomeHostFact: () => hostFactPromise,
                }),
                async (app) => {
                    // Cold call populates the admitted response cache.
                    const cold = await app.inject({
                        method: 'GET',
                        url: '/v1/features/authenticated',
                        headers: { 'x-test-user-id': 'account_1' },
                    });
                    expect(cold.statusCode).toBe(200);
                    expect(cold.json().homeHostFact).toEqual({ kind: 'unknown' });

                    // Reset spies after warm-up: 10 repeated identical requests must do 0 Zod parses
                    // (neither Fastify serializer zodCore.safeParse nor featuresSchema.parse/safeParse).
                    zodRunSpy.mockClear();
                    featuresParseSpy.mockClear();
                    featuresSafeParseSpy.mockClear();

                    for (let i = 0; i < 10; i += 1) {
                        const warm = await app.inject({
                            method: 'GET',
                            url: '/v1/features/authenticated',
                            headers: { 'x-test-user-id': 'account_1' },
                        });
                        expect(warm.statusCode).toBe(200);
                        expect(warm.body).toBe(cold.body);
                    }
                    expect(zodRunSpy).toHaveBeenCalledTimes(0);
                    expect(featuresParseSpy).toHaveBeenCalledTimes(0);
                    expect(featuresSafeParseSpy).toHaveBeenCalledTimes(0);

                    // Instant invalidation 1: async hostFact resolution updates immediately.
                    const knownHostFact: HomeHostFact = {
                        kind: 'known',
                        machineName: 'w18b-box.local',
                        platform: 'linux',
                        mobility: 'stationary',
                    };
                    resolveHostFact(knownHostFact);
                    await Promise.resolve();
                    const afterHostFact = await app.inject({
                        method: 'GET',
                        url: '/v1/features/authenticated',
                        headers: { 'x-test-user-id': 'account_1' },
                    });
                    expect(afterHostFact.statusCode).toBe(200);
                    expect(afterHostFact.json().homeHostFact).toEqual(knownHostFact);

                    // Instant invalidation 2: homeSearch capability change updates immediately.
                    homeSearchState = { enabled: true };
                    const afterSearch = await app.inject({
                        method: 'GET',
                        url: '/v1/features/authenticated',
                        headers: { 'x-test-user-id': 'account_1' },
                    });
                    expect(afterSearch.statusCode).toBe(200);
                    expect(afterSearch.json().capabilities.homeSearch).toEqual({ enabled: true });

                    // Instant invalidation 3: process.env feature flag flip updates immediately.
                    process.env.HAPPIER_FEATURE_VOICE__ENABLED = '0';
                    const afterEnvFlip = await app.inject({
                        method: 'GET',
                        url: '/v1/features/authenticated',
                        headers: { 'x-test-user-id': 'account_1' },
                    });
                    expect(afterEnvFlip.statusCode).toBe(200);
                    expect(afterEnvFlip.json().features.voice.enabled).toBe(false);
                },
            );
        } finally {
            zodRunSpy.mockRestore();
            featuresParseSpy.mockRestore();
            featuresSafeParseSpy.mockRestore();
        }
    });

    it('unwraps read-only HomeConfigOverlay snapshots without Proxy traps while reflecting base and overlay changes immediately', () => {
        const base: Record<string, string | undefined> = {
            HAPPIER_FEATURE_VOICE__ENABLED: '1',
        };
        const overlay1 = composeHomeConfigEnv(
            { base, settingsValues: {}, policyValues: {}, openedSecrets: {} },
            { snapshot: true },
        );
        const overlay2 = composeHomeConfigEnv(
            { base, settingsValues: {}, policyValues: {}, openedSecrets: {} },
            { snapshot: true },
        );

        expect(resolveServerFeatureGate(overlay1, serverFeatureRegistry, 'voice')).toBe(true);
        expect(resolveServerFeatureGate(overlay2, serverFeatureRegistry, 'voice')).toBe(true);

        // Mutating base env invalidates immediately even on an existing snapshot.
        base.HAPPIER_FEATURE_VOICE__ENABLED = '0';
        expect(resolveServerFeatureGate(overlay2, serverFeatureRegistry, 'voice')).toBe(false);
        expect(resolveServerFeaturePayload(overlay2, serverFeatureRegistry).features.voice.enabled).toBe(false);

        // Restoring base env invalidates immediately.
        base.HAPPIER_FEATURE_VOICE__ENABLED = '1';
        expect(resolveServerFeatureGate(overlay2, serverFeatureRegistry, 'voice')).toBe(true);
    });

    it('pre-serializes immutable admitted responses once while preserving orderAsDeclared and fail-closed validation', async () => {
        const concrete = z.strictObject({
            first: z.string(),
            nested: z.optional(z.object({ a: z.number(), b: z.string() })),
            items: z.array(z.object({ x: z.number(), y: z.string() })),
        });
        const schema = lazyZodSchema(() => concrete);
        const ordered = orderAsDeclared(concrete, {
            items: [{ y: 'two', x: 1 }],
            nested: { b: 'bee', a: 2 },
            first: 'one',
            passthrough: true,
        });
        expect(Object.keys(ordered)).toEqual(['first', 'nested', 'items', 'passthrough']);
        expect(Object.keys(ordered.nested!)).toEqual(['a', 'b']);
        expect(Object.keys(ordered.items[0]!)).toEqual(['x', 'y']);

        // Already-ordered object keeps its exact identity (0 allocations).
        expect(orderAsDeclared(concrete, ordered)).toBe(ordered);

        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        const otherSchema = lazyZodSchema(() => z.object({ first: z.string(), items: z.array(z.unknown()), extra: z.boolean() }));
        const cached = admitResponse(schema, { first: 'one', items: [{ x: 1, y: 'two' }] });
        const immutableCached = admitImmutableResponse(schema, { first: 'frozen', items: [{ x: 2, y: 'three' }] });
        expect(Object.isFrozen(immutableCached)).toBe(true);
        expect(Object.isFrozen(immutableCached.items)).toBe(true);

        app.get('/cached', { schema: { response: { 200: schema } } }, async () => cached);
        app.get('/immutable', { schema: { response: { 200: schema } } }, async () => immutableCached);
        app.get('/foreign-immutable', { schema: { response: { 200: schema } } }, async () =>
            admitImmutableResponse(otherSchema, { first: 'bad', items: [], extra: true }) as never);
        try {
            await app.ready();
            expect((await app.inject('/cached')).json()).toEqual({ first: 'one', items: [{ x: 1, y: 'two' }] });

            // Pre-serialized immutable response skips JSON.stringify on warm serialization.
            const stringifySpy = vi.spyOn(JSON, 'stringify');
            try {
                const res = await app.inject('/immutable');
                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual({ first: 'frozen', items: [{ x: 2, y: 'three' }] });
                expect(stringifySpy).not.toHaveBeenCalled();
            } finally {
                stringifySpy.mockRestore();
            }

            // Immutable admission under a different schema still fails closed.
            const foreign = await app.inject('/foreign-immutable');
            expect(foreign.statusCode).toBe(500);
            expect(foreign.json().code).toBe('FST_ERR_RESPONSE_SERIALIZATION');
        } finally {
            await app.close();
        }
    });
});
