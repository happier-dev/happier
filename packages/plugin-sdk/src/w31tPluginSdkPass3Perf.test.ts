import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    pageExternalSessionCandidatesByActivity,
    type ExternalSessionActivityPosition,
} from './sessions/external/activityPage.js';
import {
    createOpenAiRealtimeWebSocketDriver,
    type RealtimeWebSocketLike,
} from './voice/client/openAiRealtimeWebSocket.js';
import {
    createWorkflowActivityPublisher,
} from './sessions/workflowActivityPublisher.js';
import {
    SESSION_WORKFLOW_RUN_SNAPSHOT_PROJECTION_VERSION,
    type SessionActivityHeadlineBundleV1,
    type SessionWorkflowRunSnapshotV1,
} from './sessions/workState.js';
import {
    applyPluginUiThemeCssVariables,
    buildPluginUiThemeCssVariables,
} from './ui/themeCssVariables.js';
import { createSurfaceContextFixture } from './ui/surfaceContext.fixture.js';
import { redactReviewCommentSensitiveText } from './reviews/comments.js';

describe('W31-T Plugin-SDK Pass 3 performance cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('pageExternalSessionCandidatesByActivity keeps comparison reads linear O(N) instead of O(N log N)', async () => {
        const count = 4_000;
        let updatedAtReads = 0;
        const rawData = Array.from({ length: count }, (_, index) => ({
            ts: ((index * 2_654_435_761) >>> 0) % 100_000,
            id: `sess-${String(index).padStart(5, '0')}`,
        }));
        const entries: ExternalSessionActivityPosition[] = rawData.map(({ ts, id }) => ({
            remoteSessionId: id,
            get updatedAtMs() {
                updatedAtReads += 1;
                return ts;
            },
        }));

        const page = await pageExternalSessionCandidatesByActivity({
            entries,
            limit: 20,
            readRows: async (rows) => rows.map((row) => row.remoteSessionId),
        });
        const readsDuringPaging = updatedAtReads;

        const expectedIds = [...rawData]
            .sort((a, b) => b.ts - a.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .slice(0, 20)
            .map((r) => r.id);
        expect(page.candidates).toEqual(expectedIds);
        expect(page.next).toEqual({
            remoteSessionId: expectedIds[19],
            updatedAtMs: rawData.find((r) => r.id === expectedIds[19])!.ts,
        });
        // BEFORE: [...entries].sort(...) reads updatedAtMs ~90,000+ times (2 * N * log2(N)).
        // AFTER: bounded top-K heap reads updatedAtMs ~8,500 times (<= 16,000).
        expect(readsDuringPaging).toBeLessThan(16_000);

        // Also verify fallback when readRows excludes rows (returns null) and with `after` cursor.
        const pageWithExclusions = await pageExternalSessionCandidatesByActivity({
            entries,
            limit: 5,
            readRows: async (rows) => rows.map((row) => (
                row.remoteSessionId === expectedIds[0] || row.remoteSessionId === expectedIds[2]
                    ? null
                    : row.remoteSessionId
            )),
        });
        expect(pageWithExclusions.candidates).toEqual([
            expectedIds[1],
            expectedIds[3],
            expectedIds[4],
            expectedIds[5],
            expectedIds[6],
        ]);
        expect(pageWithExclusions.rowsRead).toBe(7);

        const pageAfter = await pageExternalSessionCandidatesByActivity({
            entries,
            after: page.next,
            limit: 10,
            readRows: async (rows) => rows.map((row) => row.remoteSessionId),
        });
        const expectedNext10 = [...rawData]
            .sort((a, b) => b.ts - a.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .slice(20, 30)
            .map((r) => r.id);
        expect(pageAfter.candidates).toEqual(expectedNext10);
    });

    it('openAiRealtimeWebSocket skips TextEncoder.encode on normal frames and avoids Array.shift when flushing early audio', async () => {
        const listeners = new Map<string, Set<(event: unknown) => void>>();
        const sent: string[] = [];
        let readyState = 1;
        const ws: RealtimeWebSocketLike = {
            get readyState() { return readyState; },
            bufferedAmount: 0,
            send(value: string) { sent.push(value); },
            close() {
                readyState = 3;
                emit('close', { code: 1000 });
            },
            addEventListener(type, listener) {
                let bucket = listeners.get(type);
                if (!bucket) { bucket = new Set(); listeners.set(type, bucket); }
                bucket.add(listener);
            },
            removeEventListener(type, listener) {
                listeners.get(type)?.delete(listener);
            },
        };
        const emit = (type: string, event: unknown) => {
            for (const listener of listeners.get(type) ?? []) listener(event);
        };

        const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
        const origShift = Array.prototype.shift;
        let shiftCalls = 0;
        const audioDeltas: string[] = [];
        const remoteCloses: string[] = [];

        const driver = createOpenAiRealtimeWebSocketDriver({
            auth: { kind: 'bearer_token', placement: 'authorization_header', value: 'tok' },
            model: 'gpt-realtime',
            conversationId: null,
            sessionUpdate: { type: 'session.update' },
            endpoint: 'wss://example.test/realtime',
            platform: 'ios',
            diagnosticPrefix: 'openai',
            createWebSocket: () => ws,
            onAudioDelta: (delta) => { audioDeltas.push(delta); return true; },
        });

        // Queue 80 early audio chunks before socket opens.
        for (let i = 0; i < 80; i += 1) {
            driver.sendAudioChunk(`chunk-${i}`);
        }

        const controller = new AbortController();
        const openPromise = driver.open({
            signal: controller.signal,
            onControl: () => {},
            onTransport: () => {},
            onRemoteClose: (reason) => { remoteCloses.push(reason); },
        });
        Array.prototype.shift = function (...args: []) {
            shiftCalls += 1;
            return origShift.apply(this, args);
        };
        try {
            emit('open', {});
            await openPromise;
        } finally {
            Array.prototype.shift = origShift;
        }

        // BEFORE: flushEarlyAudio calls earlyAudio.shift() 80 times (O(Q^2)).
        expect(shiftCalls).toBe(0);
        // session.update + 80 early chunks in exact FIFO order.
        expect(sent).toHaveLength(81);
        expect(JSON.parse(sent[1]!)).toEqual({ type: 'input_audio_buffer.append', audio: 'chunk-0' });
        expect(JSON.parse(sent[80]!)).toEqual({ type: 'input_audio_buffer.append', audio: 'chunk-79' });

        encodeSpy.mockClear();
        // Deliver 120 realistic inbound audio delta frames (~4 KiB each).
        const payload = JSON.stringify({
            type: 'response.output_audio.delta',
            delta: 'A'.repeat(4_000),
        });
        for (let i = 0; i < 120; i += 1) {
            emit('message', { data: payload });
        }
        expect(audioDeltas).toHaveLength(120);
        // BEFORE: TextEncoder.prototype.encode runs 120 times (allocating 120 Uint8Arrays).
        // AFTER: 0 TextEncoder.encode allocations because data.length * 3 <= 512 KiB.
        expect(encodeSpy).toHaveBeenCalledTimes(0);

        // Oversized (> 512 KiB) frame must still be rejected cleanly.
        const oversizedAscii = JSON.stringify({ type: 'response.output_audio.delta', delta: 'B'.repeat(512 * 1024) });
        emit('message', { data: oversizedAscii });
        expect(remoteCloses).toContain('openai_control_oversized');

        await driver.close({ code: 'user_stop' });
    });

    it('workflowActivityPublisher caches unchanged runs and skips redundant headline projections and JSON.stringify', async () => {
        const runCount = 30;
        const agentCount = 5;
        let unchangedAgentReads = 0;

        const snapshots = new Map<string, SessionWorkflowRunSnapshotV1>();
        for (let r = 0; r < runCount; r += 1) {
            const runId = `run-${r}`;
            const agents = Array.from({ length: agentCount }, (_, a) => ({
                id: `agent-${r}-${a}`,
                title: `Agent ${a}`,
                status: 'active' as const,
                updatedAt: 1000 + r,
            }));
            const snap: SessionWorkflowRunSnapshotV1 = {
                v: 1,
                projectionVersion: SESSION_WORKFLOW_RUN_SNAPSHOT_PROJECTION_VERSION,
                runId,
                backendId: 'claude',
                title: `Run ${r}`,
                status: 'active',
                recordRevision: '1',
                updatedAt: 1000 + r,
                totalAgents: agentCount,
                completedAgents: 0,
                phases: [],
                get agents() {
                    if (r > 0) unchangedAgentReads += 1;
                    return agents;
                },
            };
            snapshots.set(runId, snap);
        }

        const writeHeadlines = vi.fn(async (_bundle: SessionActivityHeadlineBundleV1) => {});
        const publisher = createWorkflowActivityPublisher({
            backendId: 'claude',
            commitRecord: async () => {},
            writeHeadlines,
        });

        // Initial seed of all 30 runs.
        await publisher.publish({ snapshots, changedRunIds: [...snapshots.keys()] });
        expect(writeHeadlines).toHaveBeenCalledTimes(1);

        // Now tick ONLY run-0 twenty times while runs 1..29 remain unchanged references.
        unchangedAgentReads = 0;
        for (let tick = 1; tick <= 20; tick += 1) {
            const updatedRun0: SessionWorkflowRunSnapshotV1 = {
                ...snapshots.get('run-0')!,
                updatedAt: 2000 + tick,
                completedAgents: tick % 5,
            };
            snapshots.set('run-0', updatedRun0);
            await publisher.publish({ snapshots, changedRunIds: ['run-0'] });
        }

        // BEFORE: unchanged runs 1..29 had projectWorkflowRunAgentActivityEntries re-run every tick (29 * 20 = 580 reads!).
        // AFTER: 0 reads of unchanged runs' `agents` across all 20 ticks!
        expect(unchangedAgentReads).toBe(0);

        // Now run 10 completely unchanged publishes (empty changedRunIds, same snapshot references).
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        stringifySpy.mockClear();
        for (let i = 0; i < 10; i += 1) {
            await publisher.publish({ snapshots, changedRunIds: [] });
        }
        // BEFORE: 10 full JSON.stringify(bundle) calls!
        // AFTER: 0 JSON.stringify calls when nothing changed!
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });

    it('themeCssVariables caches frozen theme projections and short-circuits unchanged applyPluginUiThemeCssVariables', () => {
        const { theme } = createSurfaceContextFixture({
            mount: {
                kind: 'destination',
                destination: { pluginId: 'com.acme.fixture', localId: 'settings' },
                container: 'settingsPage',
            },
            target: { kind: 'app' },
            locale: 'en',
            colorScheme: 'dark',
        });
        const frozenTheme = Object.freeze({
            ...theme,
            colors: Object.freeze({ ...theme.colors }),
            spacing: Object.freeze({ ...theme.spacing }),
            radii: Object.freeze({ ...theme.radii }),
            typography: Object.freeze({ ...theme.typography }),
        });

        const first = buildPluginUiThemeCssVariables(frozenTheme);
        const entriesSpy = vi.spyOn(Object, 'entries');
        entriesSpy.mockClear();

        for (let i = 0; i < 30; i += 1) {
            expect(buildPluginUiThemeCssVariables(frozenTheme)).toBe(first);
        }
        // BEFORE: 30 * 4 = 120 Object.entries() allocations + 30 fresh objects.
        expect(entriesSpy).toHaveBeenCalledTimes(0);

        const written = new Map<string, string>();
        const target = {
            style: {
                setProperty: (property: string, value: string) => { written.set(property, value); },
            },
        };
        applyPluginUiThemeCssVariables(frozenTheme, target);
        const keysSpy = vi.spyOn(Object, 'keys');
        entriesSpy.mockClear();
        keysSpy.mockClear();

        for (let i = 0; i < 30; i += 1) {
            applyPluginUiThemeCssVariables(frozenTheme, target);
        }
        // BEFORE: 30 full Object.keys + Object.entries diff loops even for identical theme reference!
        expect(entriesSpy).toHaveBeenCalledTimes(0);
        expect(keysSpy).toHaveBeenCalledTimes(0);
    });

    it('redactReviewCommentSensitiveText redacts secrets without compiling per-secret RegExp objects', () => {
        const secrets = Array.from({ length: 40 }, (_, i) => `sk-secret-token-${i}-xyz+.[a]`);
        const text = `Review note mentioning ${secrets[5]} and ${secrets[31]} twice: ${secrets[5]}.`;

        const OrigRegExp = globalThis.RegExp;
        let dynamicRegExpCompiles = 0;
        const TrackedRegExp = new Proxy(OrigRegExp, {
            construct(target, args, newTarget) {
                dynamicRegExpCompiles += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        vi.stubGlobal('RegExp', TrackedRegExp);
        try {
            // Measure baseline RegExp compiles with 0 redactedValues (from protocol helper) vs 40 redactedValues.
            redactReviewCommentSensitiveText(text);
            const baselinePerCall = dynamicRegExpCompiles;
            dynamicRegExpCompiles = 0;

            let redacted = '';
            for (let i = 0; i < 10; i += 1) {
                redacted = redactReviewCommentSensitiveText(text, { redactedValues: secrets });
            }
            expect(redacted).toBe('Review note mentioning [REDACTED] and [REDACTED] twice: [REDACTED].');
            // BEFORE: 40 * 10 = 400 extra dynamic `new RegExp(escapeRegExp(secret), 'g')` compilations!
            expect(dynamicRegExpCompiles - baselinePerCall * 10).toBe(0);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
