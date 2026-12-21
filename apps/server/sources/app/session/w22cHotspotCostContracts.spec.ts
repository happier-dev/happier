import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';

import {
    clearRuntimeHomeBaseEnv,
    freezeRuntimeHomeBaseEnv,
} from '@/app/home/settings/startupHomeEnv';
import { isSessionCollaborationEnabled } from '@/app/session/access/sessionAccess';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import {
    annotateWebLatencyQuery,
    recordWebLatencyPhase,
    timeWebLatencyPhase,
    withWebLatencyDriverStatements,
    withWebLatencyProducerTrace,
    withWebLatencyTrace,
} from '@/utils/webLatencyTrace';
import {
    admitResponse,
    orderAsDeclared,
} from '@/app/api/utils/enableSchemaValidation';
import { instrumentRedisClient } from '@/app/monitoring/metrics/instrumentRedisClient';
import { register } from '@/app/monitoring/metrics/registry';
import {
    admitSessionTranscriptSurfaceItemReferenceInTx,
    compareSessionMessageContentAndRole,
} from '@/app/session/sessionTranscriptWrite';
import {
    buildSessionInputAdmissionReceipt,
    readRetainedCommittedSessionInputMachineTarget,
    readStoredSessionInputAdmissionReceipt,
} from '@/app/session/messages/sessionInputAdmission';
import { projectAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountEncryptionCurrentness';
import { SessionTranscriptSurfaceItemReferenceInputV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { SessionMessageRoleSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import {
    SessionInputAdmissionReceiptV1Schema,
    SessionInputMachineTargetV1Schema,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';

async function readRedisCounter(name: string, command: string, label: string, value: string): Promise<number> {
    const metrics = await register.getMetricsAsJSON();
    const metric = metrics.find((entry) => entry.name === name);
    if (!metric) return 0;
    const match = metric.values.find(
        (v) => v.labels?.command === command && v.labels?.[label] === value,
    );
    return match ? Number(match.value) : 0;
}

describe('W22-C Live V8 CPU Hotspot Cost Contracts', () => {
    beforeEach(() => {
        clearRuntimeHomeBaseEnv();
        register.resetMetrics();
    });

    afterEach(() => {
        clearRuntimeHomeBaseEnv();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('Hotspot #1: isSessionCollaborationEnabled reads frozen runtime base env with 0 tracked-env key scans while staying live when unfrozen', () => {
        vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
        // Warm once against frozen runtime base env.
        freezeRuntimeHomeBaseEnv(process.env);
        expect(isSessionCollaborationEnabled()).toBe(true);

        // With frozen base env active, repeated calls must NOT read mutable process.env!
        const envSpy = vi.spyOn(process, 'env', 'get');
        for (let i = 0; i < 20; i += 1) {
            expect(isSessionCollaborationEnabled()).toBe(true);
        }
        expect(envSpy).toHaveBeenCalledTimes(0);
        envSpy.mockRestore();

        // When unfrozen (tests), live process.env mutations take effect immediately.
        clearRuntimeHomeBaseEnv();
        vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', 'sharing.session');
        expect(isSessionCollaborationEnabled()).toBe(false);
        vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
        expect(isSessionCollaborationEnabled()).toBe(true);
    });

    it('Hotspot #2: getDbProviderFromEnv uses O(1) frozen-base fast path without reading mutable process.env per query', () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        freezeRuntimeHomeBaseEnv(process.env);

        // Warm once on frozen base.
        expect(getDbProviderFromEnv(process.env, 'sqlite')).toBe('postgres');

        // Steady-state calls with process.env must NOT touch process.env getters!
        const readSpy = vi.fn();
        const frozenEnvProxy = Object.freeze(new Proxy({ HAPPIER_DB_PROVIDER: 'mysql' } as NodeJS.ProcessEnv, {
            get(target, prop, receiver) {
                readSpy(prop);
                return Reflect.get(target, prop, receiver);
            },
        }));
        expect(getDbProviderFromEnv(frozenEnvProxy, 'postgres')).toBe('mysql');
        readSpy.mockClear();
        for (let i = 0; i < 20; i += 1) {
            expect(getDbProviderFromEnv(frozenEnvProxy, 'postgres')).toBe('mysql');
        }
        expect(readSpy).toHaveBeenCalledTimes(0);

        // Unfrozen process.env stays 100% reactive to live test env mutations.
        clearRuntimeHomeBaseEnv();
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'sqlite');
        expect(getDbProviderFromEnv(process.env, 'postgres')).toBe('sqlite');
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        expect(getDbProviderFromEnv(process.env, 'sqlite')).toBe('postgres');
    });

    it('Hotspot #3: webLatencyTrace performs 0 AsyncLocalStorage.getStore() calls when tracing is disabled', async () => {
        vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '0');
        freezeRuntimeHomeBaseEnv(process.env);

        // Warm once.
        recordWebLatencyPhase('http.GET./v2/changes', 1.2);

        const getStoreSpy = vi.spyOn(AsyncLocalStorage.prototype, 'getStore');
        recordWebLatencyPhase('http.GET./v2/changes', 1.2);
        expect(annotateWebLatencyQuery('SELECT 1')).toBe('SELECT 1');
        expect(withWebLatencyDriverStatements(() => 'direct')).toBe('direct');
        expect(withWebLatencyProducerTrace('bg.tick', () => 'bg')).toBe('bg');
        expect(await timeWebLatencyPhase('db.Session.findMany', () => Promise.resolve(42))).toBe(42);
        expect(getStoreSpy).toHaveBeenCalledTimes(0);

        // Sync throw inside timeWebLatencyPhase still rejects asynchronously when tracing is off.
        await expect(
            timeWebLatencyPhase('db.Session.findMany', () => {
                throw new Error('sync-boom');
            }),
        ).rejects.toThrow('sync-boom');

        // Re-enabling tracing in tests (unfrozen) immediately restores tracing behavior.
        getStoreSpy.mockRestore();
        clearRuntimeHomeBaseEnv();
        vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
        await withWebLatencyTrace('req-w22c', async () => {
            await timeWebLatencyPhase('db.Session.findMany', () => {
                expect(annotateWebLatencyQuery('SELECT 1')).toContain('happier-web-latency:req-w22c:');
            });
        });
    });

    it('Hotspot #4: orderAsDeclared avoids Object.hasOwn scans on skipped optional keys and admitResponse bypasses lazyZodSchema Proxy', () => {
        const schema = z.object({
            id: z.string(),
            opt1: z.optional(z.string()),
            opt2: z.optional(z.string()),
            opt3: z.optional(z.string()),
            opt4: z.optional(z.string()),
            opt5: z.optional(z.string()),
            opt6: z.optional(z.string()),
            seq: z.number(),
            nested: z.optional(z.object({ a: z.string(), b: z.optional(z.number()), c: z.number() })),
        });
        const orderedObj = { id: 's1', seq: 7, nested: { a: 'x', c: 2 }, extra: true };
        // Warm once.
        expect(orderAsDeclared(schema, orderedObj)).toBe(orderedObj);

        const hasOwnSpy = vi.spyOn(Object, 'hasOwn');
        const keysSpy = vi.spyOn(Object, 'keys');
        expect(orderAsDeclared(schema, orderedObj)).toBe(orderedObj);
        expect(keysSpy).toHaveBeenCalledTimes(0);
        // Zero Object.hasOwn calls for skipped optional keys on already-ordered plain objects!
        expect(hasOwnSpy).toHaveBeenCalledTimes(0);
        hasOwnSpy.mockRestore();
        keysSpy.mockRestore();

        // Out-of-order and post-passthrough declared keys still reorder identically.
        const postPassthrough = { id: 's1', extra: true, seq: 7 };
        expect(Object.keys(orderAsDeclared(schema, postPassthrough))).toEqual(['id', 'seq', 'extra']);
        const reversed = { seq: 7, id: 's1', extra: true };
        expect(Object.keys(orderAsDeclared(schema, reversed))).toEqual(['id', 'seq', 'extra']);

        // admitResponse unwraps lazyZodSchema once and skips lazy Proxy parse on steady-state calls.
        const lazySchema = lazyZodSchema(() => z.object({ ok: z.boolean() }));
        expect(admitResponse(lazySchema, { ok: true })).toEqual({ ok: true });
        const parseSpy = vi.spyOn(lazySchema, 'parse');
        expect(admitResponse(lazySchema, { ok: false })).toEqual({ ok: false });
        expect(parseSpy).toHaveBeenCalledTimes(0);
    });

    it('Hotspot #5: instrumentRedisClient handles 0..5 args, sync, Promise, thenable, and error paths accurately', async () => {
        const client = instrumentRedisClient({
            ping: () => 'PONG',
            get: async (k: string) => `val:${k}`,
            setEx: async (k: string, ttl: number, v: string) => `${k}:${ttl}:${v}`,
            xadd: async (stream: string, id: string, f1: string, v1: string, f2: string, v2: string) =>
                `${stream}:${id}:${f1}=${v1}:${f2}=${v2}`,
            thenable: (x: number) => ({
                then(onFulfilled?: (v: number) => unknown) {
                    return Promise.resolve(onFulfilled ? onFulfilled(x * 2) : x * 2);
                },
            }),
            boomSync: () => {
                throw new Error('connection closed');
            },
            boomAsync: async () => {
                throw new Error('command timeout');
            },
        });

        expect(client.ping()).toBe('PONG');
        await expect(client.get('k1')).resolves.toBe('val:k1');
        await expect(client.setEx('k1', 60, 'v1')).resolves.toBe('k1:60:v1');
        await expect(client.xadd('s', '*', 'a', '1', 'b', '2')).resolves.toBe('s:*:a=1:b=2');
        await expect(client.thenable(21)).resolves.toBe(42);
        expect(() => client.boomSync()).toThrow('connection closed');
        await expect(client.boomAsync()).rejects.toThrow('command timeout');

        expect(await readRedisCounter('redis_commands_total', 'ping', 'result', 'ok')).toBe(1);
        expect(await readRedisCounter('redis_commands_total', 'xadd', 'result', 'ok')).toBe(1);
        expect(await readRedisCounter('redis_command_failures_total', 'boomSync', 'reason', 'connection')).toBe(1);
        expect(await readRedisCounter('redis_command_failures_total', 'boomAsync', 'reason', 'timeout')).toBe(1);
    });

    it('Hotspot #6: clean server lazyZodSchema callers unwrap concrete schemas once and skip wasted null/undefined parses', async () => {
        // Warm once.
        expect(compareSessionMessageContentAndRole({
            existing: { content: { t: 'plain', v: 'hi' }, messageRole: 'user' },
            candidate: { content: { t: 'plain', v: 'hi' }, messageRole: 'user' },
        }).kind).toBe('match');
        expect(readStoredSessionInputAdmissionReceipt({ v: 1, issuer: 'authenticatedMachine' })).toEqual({
            v: 1,
            issuer: 'authenticatedMachine',
        });
        expect(readRetainedCommittedSessionInputMachineTarget({
            id: 's1',
            accountId: 'a1',
            runtimeMachineTarget: {
                homeId: 'h1',
                accountId: 'a1',
                sessionId: 's1',
                machineId: 'm1',
                installationId: 'i1',
            },
        })).toMatchObject({ machineId: 'm1' });
        const currentnessInput = {
            publicKey: null,
            encryptionMode: 'plain',
            contentPublicKey: null,
            contentPublicKeySig: null,
            encryptionModeUpdatedAt: new Date(1_700_000_000_000),
            seq: 12,
            settingsVersion: 3,
        };
        expect(projectAccountEncryptionCurrentnessFromRow(currentnessInput)?.mode).toBe('plain');
        buildSessionInputAdmissionReceipt({ issuer: 'authenticatedMachine' });

        const surfaceSpy = vi.spyOn(SessionTranscriptSurfaceItemReferenceInputV1Schema, 'safeParse');
        const roleSpy = vi.spyOn(SessionMessageRoleSchema, 'safeParse');
        const receiptSafeSpy = vi.spyOn(SessionInputAdmissionReceiptV1Schema, 'safeParse');
        const receiptParseSpy = vi.spyOn(SessionInputAdmissionReceiptV1Schema, 'parse');
        const targetSpy = vi.spyOn(SessionInputMachineTargetV1Schema, 'safeParse');
        const currentnessSpy = vi.spyOn(AccountEncryptionCurrentnessResponseSchema, 'parse');

        // Steady-state calls must NOT cross lazyZodSchema Proxy traps!
        expect(await admitSessionTranscriptSurfaceItemReferenceInTx({} as never, {
            sessionId: 's1',
            sessionEncryptionMode: 'plain',
            surfaceItemReference: undefined,
        })).toBeUndefined();
        expect(compareSessionMessageContentAndRole({
            existing: { content: { t: 'plain', v: 'hi' }, messageRole: 'agent' },
            candidate: { content: { t: 'plain', v: 'hi' }, messageRole: 'agent' },
        }).kind).toBe('match');
        expect(readStoredSessionInputAdmissionReceipt(null)).toBeUndefined();
        expect(readStoredSessionInputAdmissionReceipt({ v: 1, issuer: 'authenticatedMachine' })?.issuer).toBe('authenticatedMachine');
        expect(buildSessionInputAdmissionReceipt({ issuer: 'authenticatedMachine' }).issuer).toBe('authenticatedMachine');
        expect(readRetainedCommittedSessionInputMachineTarget({
            id: 's1',
            accountId: 'a1',
            runtimeMachineTarget: {
                homeId: 'h1',
                accountId: 'a1',
                sessionId: 's1',
                machineId: 'm1',
                installationId: 'i1',
            },
        })).toMatchObject({ machineId: 'm1' });
        expect(projectAccountEncryptionCurrentnessFromRow(currentnessInput)?.version).toBe(12);

        expect(surfaceSpy).toHaveBeenCalledTimes(0);
        expect(roleSpy).toHaveBeenCalledTimes(0);
        expect(receiptSafeSpy).toHaveBeenCalledTimes(0);
        expect(receiptParseSpy).toHaveBeenCalledTimes(0);
        expect(targetSpy).toHaveBeenCalledTimes(0);
        expect(currentnessSpy).toHaveBeenCalledTimes(0);
    });
});
