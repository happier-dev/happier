import { afterEach, describe, expect, it, vi } from 'vitest';

import { composeHomeConfigEnv } from '@/app/home/settings/homeConfigOverlay';
import {
    clearRuntimeHomeBaseEnv,
    freezeRuntimeHomeBaseEnv,
    readRuntimeHomeBaseEnv,
} from '@/app/home/settings/startupHomeEnv';
import {
    resolveServerFeatureGate,
    resolveServerFeaturePayloadReadOnly,
} from '@/app/features/catalog/resolveServerFeaturePayload';
import { serverFeatureRegistry } from '@/app/features/catalog/serverFeatureRegistry';
import { parseSessionMessageRole } from '@/app/session/messageRole/resolveSessionMessageRole';
import {
    parseStoredSessionLatestTurnStatus,
    projectStoredSessionOrigin,
} from '@/app/session/listing/rows';
import { projectSessionMessagePage } from '@/app/api/routes/session/sessionMessagePageProjection';
import { redactServerLogText, redactServerLogValue } from '@/utils/logging/redactServerLogValue';
import { withStatementTiming } from '@/storage/prismaDriverAdapters';
import { dispatchSocketPacket } from '@/app/api/socket/dispatchSocketPacket';
import { SessionMessageRoleSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { PrimaryTurnStatusV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SessionAwarenessOriginV1Schema } from '@happier-dev/protocol/sessions/awareness/projectionV1';

describe('W21-D Live V8 CPU Hotspot Cost Contracts', () => {
    afterEach(() => {
        clearRuntimeHomeBaseEnv();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('Hotspot #1: resolveServerFeatureGate / Payload perform 0 base-env reads across distinct request overlays when base is frozen, while still reacting to Home overrides and live process.env mutations when unfrozen', () => {
        let baseReadCount = 0;
        const backing: Record<string, string | undefined> = Object.freeze({
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        });
        const observedFrozenBase = Object.freeze(
            new Proxy(backing, {
                get(target, prop, receiver) {
                    baseReadCount += 1;
                    return Reflect.get(target, prop, receiver);
                },
                has(target, prop) {
                    baseReadCount += 1;
                    return Reflect.has(target, prop);
                },
            }),
        );

        const req1Overlay = composeHomeConfigEnv(
            { base: observedFrozenBase, settingsValues: {}, policyValues: {}, openedSecrets: {} },
            { snapshot: true },
        );
        const req2Overlay = composeHomeConfigEnv(
            { base: observedFrozenBase, settingsValues: {}, policyValues: {}, openedSecrets: {} },
            { snapshot: true },
        );
        expect(req1Overlay).not.toBe(req2Overlay);

        // Warm cache on req1Overlay.
        expect(resolveServerFeatureGate(req1Overlay, serverFeatureRegistry, 'automations')).toBe(true);
        const payload1 = resolveServerFeaturePayloadReadOnly(req1Overlay, serverFeatureRegistry);
        expect(payload1.features.automations.enabled).toBe(true);

        // Fresh request overlay (new revision, same frozen base, empty overrides): MUST perform 0 base reads!
        baseReadCount = 0;
        expect(resolveServerFeatureGate(req2Overlay, serverFeatureRegistry, 'automations')).toBe(true);
        const payload2 = resolveServerFeaturePayloadReadOnly(req2Overlay, serverFeatureRegistry);
        expect(payload2).toBe(payload1);
        expect(baseReadCount).toBe(0);

        // Live Home override changes take effect immediately on the next request overlay!
        const disabledBase = Object.freeze({});
        const openOverlay = composeHomeConfigEnv(
            { base: disabledBase, settingsValues: { HAPPIER_FEATURE_VOICE__ENABLED: true }, policyValues: {}, openedSecrets: {} },
            { snapshot: true },
        );
        const closedOverlay = composeHomeConfigEnv(
            { base: disabledBase, settingsValues: { HAPPIER_FEATURE_VOICE__ENABLED: false }, policyValues: {}, openedSecrets: {} },
            { snapshot: true },
        );
        expect(resolveServerFeatureGate(openOverlay, serverFeatureRegistry, 'voice')).toBe(true);
        expect(resolveServerFeatureGate(closedOverlay, serverFeatureRegistry, 'voice')).toBe(false);

        // Runtime freeze helper freezes a snapshot and clears cleanly.
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        freezeRuntimeHomeBaseEnv(process.env);
        expect(Object.isFrozen(readRuntimeHomeBaseEnv())).toBe(true);
        expect(readRuntimeHomeBaseEnv()?.HAPPIER_FEATURE_AUTOMATIONS__ENABLED).toBe('1');
        clearRuntimeHomeBaseEnv();
        expect(readRuntimeHomeBaseEnv()).toBeNull();

        // Live mutable process.env mutations still invalidate immediately when unfrozen!
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        expect(resolveServerFeatureGate(process.env, serverFeatureRegistry, 'automations')).toBe(true);
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '0');
        expect(resolveServerFeatureGate(process.env, serverFeatureRegistry, 'automations')).toBe(false);
    });

    it('Hotspot #2: direct row/projection parsers bypass lazyZodSchema Proxy traps on steady-state rows while keeping 100% validation parity', () => {
        // Warm once so lazy schemas are initialized if any path needs them.
        expect(parseSessionMessageRole('user')).toBe('user');
        expect(parseStoredSessionLatestTurnStatus('completed')).toBe('completed');
        expect(projectStoredSessionOrigin({ originKind: 'none', originRunId: null })).toEqual({ kind: 'none' });

        const roleSpy = vi.spyOn(SessionMessageRoleSchema, 'safeParse');
        const contentSpy = vi.spyOn(SessionStoredMessageContentSchema, 'safeParse');
        const turnStatusSpy = vi.spyOn(PrimaryTurnStatusV1Schema, 'safeParse');
        const originSpy = vi.spyOn(SessionAwarenessOriginV1Schema, 'safeParse');

        // Steady-state calls must NOT cross lazyZodSchema.safeParse Proxy traps!
        expect(parseSessionMessageRole('agent')).toBe('agent');
        expect(parseSessionMessageRole('event')).toBe('event');
        expect(parseSessionMessageRole('unknown')).toBe('unknown');
        expect(parseSessionMessageRole('invalid')).toBeNull();
        expect(parseSessionMessageRole(null)).toBeNull();
        expect(roleSpy).toHaveBeenCalledTimes(0);

        expect(parseStoredSessionLatestTurnStatus(null)).toBeNull();
        expect(parseStoredSessionLatestTurnStatus(undefined)).toBeNull();
        expect(parseStoredSessionLatestTurnStatus('in_progress')).toBe('in_progress');
        expect(parseStoredSessionLatestTurnStatus('waiting')).toBe('waiting');
        expect(parseStoredSessionLatestTurnStatus('failed')).toBe('failed');
        expect(parseStoredSessionLatestTurnStatus('bogus')).toBeNull();
        expect(turnStatusSpy).toHaveBeenCalledTimes(0);

        expect(projectStoredSessionOrigin({ originKind: 'none', originRunId: null })).toEqual({ kind: 'none' });
        expect(projectStoredSessionOrigin({ originKind: 'run_step', originRunId: 'run_1' })).toEqual({
            kind: 'run_step',
            runId: 'run_1',
        });
        expect(projectStoredSessionOrigin({ originKind: 'discussion', originRunId: null })).toBeUndefined();
        expect(originSpy).toHaveBeenCalledTimes(0);

        // Message page projection: canonical encrypted & plain rows bypass lazyZodSchema.safeParse; invalid still returns 503.
        const now = new Date();
        const page = projectSessionMessagePage({
            sessionId: 'sess_1',
            resultMessages: [
                {
                    id: 'm1',
                    sessionId: 'sess_1',
                    seq: 1,
                    localId: 'l1',
                    sidechainId: null,
                    messageRole: 'user',
                    content: { t: 'encrypted', c: 'abc123' },
                    toolOutputExpiredAfterDays: null,
                    deliveryResolution: null,
                    acceptedTurnKind: null,
                    acceptedTurnId: null,
                    turnStartWitnessId: null,
                    createdAt: now,
                    updatedAt: now,
                    sourceCreatedAt: null,
                    sourceUpdatedAt: null,
                    transcriptObservationProvenance: null,
                    surfaceItemReference: null,
                    inputAdmissionReceipt: null,
                    authorAccountId: null,
                },
                {
                    id: 'm2',
                    sessionId: 'sess_1',
                    seq: 2,
                    localId: 'l2',
                    sidechainId: null,
                    messageRole: 'agent',
                    content: { t: 'plain', v: { text: 'hi' } },
                    toolOutputExpiredAfterDays: null,
                    deliveryResolution: null,
                    acceptedTurnKind: null,
                    acceptedTurnId: null,
                    turnStartWitnessId: null,
                    createdAt: now,
                    updatedAt: now,
                    sourceCreatedAt: null,
                    sourceUpdatedAt: null,
                    transcriptObservationProvenance: null,
                    surfaceItemReference: null,
                    inputAdmissionReceipt: null,
                    authorAccountId: null,
                },
            ],
            hasMore: false,
            turnProjectionNextBeforeSeq: null,
            pageAccountActors: undefined,
            sessionListPreviewProjection: false,
            externalShareableProjection: false,
            turnProjection: false,
        });
        expect(page.status).toBe(200);
        expect(contentSpy).toHaveBeenCalledTimes(0);

        const badPage = projectSessionMessagePage({
            sessionId: 'sess_1',
            resultMessages: [
                {
                    id: 'm3',
                    sessionId: 'sess_1',
                    seq: 3,
                    localId: null,
                    sidechainId: null,
                    messageRole: null,
                    content: { t: 'encrypted', c: '' } as unknown as PrismaJson.SessionMessageContent,
                    toolOutputExpiredAfterDays: null,
                    deliveryResolution: null,
                    acceptedTurnKind: null,
                    acceptedTurnId: null,
                    turnStartWitnessId: null,
                    createdAt: now,
                    updatedAt: now,
                    sourceCreatedAt: null,
                    sourceUpdatedAt: null,
                    transcriptObservationProvenance: null,
                    surfaceItemReference: null,
                    inputAdmissionReceipt: null,
                    authorAccountId: null,
                },
            ],
            hasMore: false,
            turnProjectionNextBeforeSeq: null,
            pageAccountActors: undefined,
            sessionListPreviewProjection: false,
            externalShareableProjection: false,
            turnProjection: false,
        });
        expect(badPage).toEqual({
            status: 503,
            body: { error: 'session_transcript_stored_content_unavailable' },
        });
    });

    it('Hotspot #3: redactServerLogValue zero-clones clean log payloads while preserving 100% secret, capability URL, Error, toJSON, and circular redaction', () => {
        class FakeRequest {}
        const cleanRecord = {
            req: new FakeRequest(),
            statusCode: 200,
            method: 'POST',
            url: '/v2/sessions/sess_123/messages',
            durationMs: 14.2,
            tags: ['http', 'write'],
        };
        // Clean record returns identical reference (0 clone allocations)!
        expect(redactServerLogValue(cleanRecord)).toBe(cleanRecord);
        expect(redactServerLogValue('plain-text')).toBe('plain-text');
        expect(redactServerLogValue(42)).toBe(42);
        expect(redactServerLogValue(null)).toBeNull();

        // Credential keys (all case/separator forms) are redacted without mutating the source object.
        const dirty = {
            module: 'auth',
            Authorization: 'Bearer super-secret',
            'x-public-share-messages-access-token': 'tok-1',
            api_key: 'k1',
            apiKey: 'k2',
            'refresh-token': 'rt-1',
            clientSecret: 'cs-1',
            toJSON: () => ({ leaked: true }),
            nested: { password: 'pw', safe: 'ok', url: 'https://example.com/s/capSecret123?foo=bar' },
        };
        const redacted = redactServerLogValue(dirty) as Record<string, unknown>;
        expect(redacted).not.toBe(dirty);
        expect(redacted.Authorization).toBe('[redacted]');
        expect(redacted['x-public-share-messages-access-token']).toBe('[redacted]');
        expect(redacted.api_key).toBe('[redacted]');
        expect(redacted.apiKey).toBe('[redacted]');
        expect(redacted['refresh-token']).toBe('[redacted]');
        expect(redacted.clientSecret).toBe('[redacted]');
        expect('toJSON' in redacted).toBe(false);
        expect((redacted.nested as Record<string, unknown>).password).toBe('[redacted]');
        expect((redacted.nested as Record<string, unknown>).url).toBe('https://example.com/s/:lookup');
        expect(dirty.Authorization).toBe('Bearer super-secret');

        // Error credential scrubbing from error message and stack.
        const err = Object.assign(new Error('Failed with token tok_secret_999'), { token: 'tok_secret_999' });
        const redactedErr = redactServerLogValue(err) as Record<string, unknown>;
        expect(redactedErr.token).toBe('[redacted]');
        expect(redactedErr.message).toBe('Failed with token [redacted]');

        // Capability URL text redaction preserves all patterns.
        expect(redactServerLogText('/v2/sessions/abc/messages')).toBe('/v2/sessions/abc/messages');
        expect(redactServerLogText('https://h.dev/share/artifact/abc123?x=1')).toBe('https://h.dev/share/artifact/:lookup');
        expect(redactServerLogText('https://h.dev/auth/email/verify/secret99')).toBe('https://h.dev/auth/email/verify/:token');

        // Circular reference handling.
        const circular: Record<string, unknown> = { ok: true };
        circular.self = circular;
        const redactedCircular = redactServerLogValue(circular) as Record<string, unknown>;
        expect(redactedCircular.self).toBe('[Circular]');
    });

    it('Hotspot #4: withStatementTiming returns factory unwrapped when no observer/tracer is provided and observes timing cleanly when enabled', async () => {
        const rawFactory = {
            provider: 'postgres' as const,
            adapterName: 'test-adapter',
            connect: vi.fn(async () => ({
                provider: 'postgres' as const,
                adapterName: 'test-adapter',
                queryRaw: vi.fn(async () => ({ columnNames: [], columnTypes: [], rows: [] })),
                executeRaw: vi.fn(async () => 1),
                executeScript: vi.fn(async () => {}),
                startTransaction: vi.fn(async () => ({
                    provider: 'postgres' as const,
                    adapterName: 'test-adapter',
                    options: { usePhantomQuery: false },
                    queryRaw: vi.fn(async () => ({ columnNames: [], columnTypes: [], rows: [] })),
                    executeRaw: vi.fn(async () => 1),
                    commit: vi.fn(async () => {}),
                    rollback: vi.fn(async () => {}),
                })),
                dispose: vi.fn(async () => {}),
            })),
        };
        // Zero wrapper overhead when neither observeMs nor traceQuery is configured.
        expect(withStatementTiming(rawFactory)).toBe(rawFactory);

        const observed: number[] = [];
        const wrapped = withStatementTiming(rawFactory, (ms) => observed.push(ms));
        const adapter = await wrapped.connect();
        await adapter.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
        await adapter.executeRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
        const tx = await adapter.startTransaction();
        await tx.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
        await tx.executeRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
        expect(observed).toHaveLength(4);
    });

    it('Hotspot #5: dispatchSocketPacket skips listenerCount on fire-and-forget packets when tracing is disabled', () => {
        vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '0');
        freezeRuntimeHomeBaseEnv(process.env);
        const listenerCount = vi.fn(() => 1);
        const next = vi.fn();
        dispatchSocketPacket({ listenerCount }, ['transcript-stream-segment', { sid: 's1' }], next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(listenerCount).toHaveBeenCalledTimes(0);

        // Unknown method WITH ack callback still calls listenerCount and returns METHOD_NOT_FOUND!
        const missingSocket = { listenerCount: vi.fn(() => 0) };
        const ack = vi.fn();
        dispatchSocketPacket(missingSocket, ['unknown-method', {}, ack], next);
        expect(missingSocket.listenerCount).toHaveBeenCalledWith('unknown-method');
        expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: false, method: 'unknown-method' }));
    });
});
