import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';

import {
    admitResponse,
    enableSchemaValidation,
    orderAsDeclared,
} from '@/app/api/utils/enableSchemaValidation';
import {
    createTrackedEnvProxy,
    matchesTrackedEnvSnapshot,
    resolveServerFeatureGate,
    resolveServerFeaturePayloadReadOnly,
} from '@/app/features/catalog/resolveServerFeaturePayload';
import { serverFeatureRegistry } from '@/app/features/catalog/serverFeatureRegistry';
import { composeHomeConfigEnv } from '@/app/home/settings/homeConfigOverlay';

describe('W19-B Hot-Path JS cost & parity contracts', () => {
    it('matchesTrackedEnvSnapshot fast-paths matching frozen HomeConfigOverlay revisions with 0 base reads while preserving immediate invalidation on mutable base changes', () => {
        let baseReads = 0;
        const frozenBacking: Record<string, string | undefined> = Object.freeze({
            HAPPIER_FEATURE_VOICE__ENABLED: '1',
            HAPPIER_FEATURE_SHARING__SESSION_ENABLED: '1',
        });
        const frozenOverlay = composeHomeConfigEnv(
            {
                base: frozenBacking,
                settingsValues: { HAPPIER_FEATURE_VOICE__ENABLED: false },
                policyValues: {},
                openedSecrets: {},
            },
            { snapshot: true },
        );

        const tracker = createTrackedEnvProxy(frozenOverlay);
        expect(tracker.proxy.HAPPIER_FEATURE_VOICE__ENABLED).toBe('1');
        expect(tracker.proxy.HAPPIER_FEATURE_SHARING__SESSION_ENABLED).toBe('1');
        expect(tracker.proxy.HAPPIER_FEATURE_TEAMS__ENABLED).toBeUndefined();
        const snapshot = tracker.snapshot(false);
        expect(snapshot).not.toBeNull();
        expect(matchesTrackedEnvSnapshot(frozenOverlay, snapshot!, false)).toBe(true);

        // Mutable base with frozen overrides: matching overlay revision must skip re-checking keys shadowed by overrides,
        // while still observing mutations to un-overridden base keys immediately.
        const mutableBase: Record<string, string | undefined> = {};
        let overriddenBaseReads = 0;
        let unoverriddenBaseReads = 0;
        let unoverriddenValue: string | undefined = '1';
        Object.defineProperties(mutableBase, {
            HAPPIER_FEATURE_VOICE__ENABLED: {
                enumerable: true,
                configurable: true,
                get() {
                    overriddenBaseReads += 1;
                    return undefined;
                },
            },
            HAPPIER_FEATURE_SHARING__SESSION_ENABLED: {
                enumerable: true,
                configurable: true,
                get() {
                    unoverriddenBaseReads += 1;
                    return unoverriddenValue;
                },
            },
        });
        const mutableOverlay = composeHomeConfigEnv(
            {
                base: mutableBase,
                settingsValues: { HAPPIER_FEATURE_VOICE__ENABLED: true },
                policyValues: {},
                openedSecrets: {},
            },
            { snapshot: true },
        );
        const mutableTracker = createTrackedEnvProxy(mutableOverlay);
        expect(mutableTracker.proxy.HAPPIER_FEATURE_VOICE__ENABLED).toBe('true');
        expect(mutableTracker.proxy.HAPPIER_FEATURE_SHARING__SESSION_ENABLED).toBe('1');
        const mutableSnapshot = mutableTracker.snapshot(false)!;

        overriddenBaseReads = 0;
        unoverriddenBaseReads = 0;
        expect(matchesTrackedEnvSnapshot(mutableOverlay, mutableSnapshot, false)).toBe(true);
        // Overridden key is frozen inside the same overlay revision; only the unoverridden base key is checked.
        expect(overriddenBaseReads).toBe(0);
        expect(unoverriddenBaseReads).toBe(1);

        // Mutating the unoverridden base key invalidates immediately.
        unoverriddenValue = '0';
        expect(matchesTrackedEnvSnapshot(mutableOverlay, mutableSnapshot, false)).toBe(false);

        // Frozen base with matching revision: 0 getter reads on warm match!
        const countedFrozenBase = Object.freeze(
            Object.defineProperty({} as Record<string, string | undefined>, 'HAPPIER_FEATURE_VOICE__ENABLED', {
                enumerable: true,
                get() {
                    baseReads += 1;
                    return '1';
                },
            }),
        );
        const countedFrozenOverlay = composeHomeConfigEnv(
            { base: countedFrozenBase, settingsValues: {}, policyValues: {}, openedSecrets: {} },
            { snapshot: true },
        );
        const frozenTracker = createTrackedEnvProxy(countedFrozenOverlay);
        expect(frozenTracker.proxy.HAPPIER_FEATURE_VOICE__ENABLED).toBe('1');
        const countedSnapshot = frozenTracker.snapshot(false)!;
        baseReads = 0;
        expect(matchesTrackedEnvSnapshot(countedFrozenOverlay, countedSnapshot, false)).toBe(true);
        expect(baseReads).toBe(0);

        // End-to-end gate + payload cache correctness with frozen and mutable overlays.
        const e2eMutableBase: Record<string, string | undefined> = { HAPPIER_FEATURE_VOICE__ENABLED: '1' };
        const e2eOverlay = composeHomeConfigEnv(
            { base: e2eMutableBase, settingsValues: {}, policyValues: {}, openedSecrets: {} },
            { snapshot: true },
        );
        expect(resolveServerFeatureGate(e2eOverlay, serverFeatureRegistry, 'voice')).toBe(true);
        expect(resolveServerFeaturePayloadReadOnly(e2eOverlay, serverFeatureRegistry).features.voice.enabled).toBe(true);
        e2eMutableBase.HAPPIER_FEATURE_VOICE__ENABLED = '0';
        expect(resolveServerFeatureGate(e2eOverlay, serverFeatureRegistry, 'voice')).toBe(false);
        expect(resolveServerFeaturePayloadReadOnly(e2eOverlay, serverFeatureRegistry).features.voice.enabled).toBe(false);
    });

    it('enableSchemaValidation unwraps lazy schemas once on first traffic without breaking cold startup or fail-closed validation', async () => {
        let bodyConstructs = 0;
        let responseConstructs = 0;
        let bodyValidations = 0;
        let responseValidations = 0;

        const bodySchema = lazyZodSchema(() => {
            bodyConstructs += 1;
            return z.strictObject({
                text: z.string().check(z.minLength(1)),
            }).check(z.refine(() => {
                bodyValidations += 1;
                return true;
            }));
        });
        const responseSchema = lazyZodSchema(() => {
            responseConstructs += 1;
            return z.strictObject({
                id: z.string(),
                text: z.string(),
            }).check(z.refine(() => {
                responseValidations += 1;
                return true;
            }));
        });

        const app = fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        const routeSchema = {
            body: bodySchema,
            response: { 200: responseSchema },
        };
        app.post('/echo', {
            schema: routeSchema,
        }, async (request) => {
            if (request.body.text === 'bad-response') {
                return { id: '1', text: 'ok', leaked: true } as never;
            }
            if (request.body.text === 'admitted') {
                return admitResponse(responseSchema, { id: '2', text: 'admitted' });
            }
            return { id: '1', text: request.body.text };
        });

        try {
            await app.ready();
            // Cold startup preserved.
            expect({ bodyConstructs, responseConstructs }).toEqual({ bodyConstructs: 0, responseConstructs: 0 });

            // Spy on the route's deferred z.lazy parser handles: after the first hit unwraps to concrete,
            // steady-state requests and responses must NOT invoke z.lazy's getter repeatedly.
            const deferredBodyDef = (routeSchema.body as unknown as { _zod?: { def?: { getter: () => unknown } } })._zod?.def;
            const deferredRespDef = (routeSchema.response[200] as unknown as { _zod?: { def?: { getter: () => unknown } } })._zod?.def;
            const bodyGetterSpy = deferredBodyDef && typeof deferredBodyDef.getter === 'function'
                ? vi.spyOn(deferredBodyDef, 'getter')
                : null;
            const respGetterSpy = deferredRespDef && typeof deferredRespDef.getter === 'function'
                ? vi.spyOn(deferredRespDef, 'getter')
                : null;

            const first = await app.inject({ method: 'POST', url: '/echo', payload: { text: 'hello' } });
            expect(first.statusCode).toBe(200);
            expect(first.json()).toEqual({ id: '1', text: 'hello' });
            expect({ bodyConstructs, responseConstructs, bodyValidations, responseValidations }).toEqual({
                bodyConstructs: 1,
                responseConstructs: 1,
                bodyValidations: 1,
                responseValidations: 1,
            });
            bodyGetterSpy?.mockClear();
            respGetterSpy?.mockClear();

            // Second request still validates both input and unadmitted output WITHOUT touching z.lazy getter!
            const second = await app.inject({ method: 'POST', url: '/echo', payload: { text: 'world' } });
            expect(second.statusCode).toBe(200);
            expect(second.json()).toEqual({ id: '1', text: 'world' });
            expect({ bodyValidations, responseValidations }).toEqual({ bodyValidations: 2, responseValidations: 2 });
            expect(bodyGetterSpy?.mock.calls.length ?? 0).toBe(0);
            expect(respGetterSpy?.mock.calls.length ?? 0).toBe(0);

            // Fail-closed on bad input and bad output.
            const badInput = await app.inject({ method: 'POST', url: '/echo', payload: { text: '' } });
            expect(badInput.statusCode).toBe(400);
            const badOutput = await app.inject({ method: 'POST', url: '/echo', payload: { text: 'bad-response' } });
            expect(badOutput.statusCode).toBe(500);
            expect(badOutput.json().code).toBe('FST_ERR_RESPONSE_SERIALIZATION');

            // Admitted response skips duplicate response parse.
            const beforeAdmitted = responseValidations;
            const admitted = await app.inject({ method: 'POST', url: '/echo', payload: { text: 'admitted' } });
            expect(admitted.statusCode).toBe(200);
            expect(admitted.json()).toEqual({ id: '2', text: 'admitted' });
            expect(responseValidations).toBe(beforeAdmitted + 1);
        } finally {
            await app.close();
        }
    });

    it('orderAsDeclared avoids Object.keys allocations on already-ordered plain objects while reordering out-of-order objects identically', () => {
        const itemSchema = z.object({
            id: z.string(),
            seq: z.number(),
            nested: z.optional(z.object({ a: z.string(), b: z.number() })),
        });
        const listSchema = z.object({
            items: z.array(itemSchema),
            nextCursor: z.nullable(z.string()),
        });

        const alreadyOrdered = {
            items: [
                { id: 's1', seq: 1, nested: { a: 'x', b: 1 } },
                { id: 's2', seq: 2 },
            ],
            nextCursor: null,
        };
        // Warm WeakMap caches once.
        expect(orderAsDeclared(listSchema, alreadyOrdered)).toBe(alreadyOrdered);

        const keysSpy = vi.spyOn(Object, 'keys');
        try {
            const result = orderAsDeclared(listSchema, alreadyOrdered);
            expect(result).toBe(alreadyOrdered);
            expect(keysSpy).not.toHaveBeenCalled();
        } finally {
            keysSpy.mockRestore();
        }

        // Out-of-order object is still reordered accurately with passthrough keys trailing.
        const outOfOrder = {
            extraTop: true,
            nextCursor: 'c1',
            items: [
                { seq: 1, nested: { b: 2, a: 'y', extraNested: 1 }, id: 's1', extraItem: 'z' },
            ],
        };
        const reordered = orderAsDeclared(listSchema, outOfOrder);
        expect(Object.keys(reordered)).toEqual(['items', 'nextCursor', 'extraTop']);
        expect(Object.keys(reordered.items[0]!)).toEqual(['id', 'seq', 'nested', 'extraItem']);
        expect(Object.keys(reordered.items[0]!.nested!)).toEqual(['a', 'b', 'extraNested']);
    });
});
