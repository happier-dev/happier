import { EventEmitter, once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';

import { createActionExecutor, FeaturesResponseSchema, type ActionExecuteResult, type ActionExecutorDeps, type ActionId } from '@happier-dev/protocol';
import { DaemonBrowserRecordingStartResultV1Schema, DaemonBrowserRecordingStopResultV1Schema } from '@happier-dev/protocol/browser/recording/v1';
import { MACHINE_LIVE_STREAM_AVCC_ENVELOPE_TAGS_V1 as avccTags } from '@happier-dev/protocol/machines/peer/mediation/stream/codecsV1';
import { resolveBrowserRecordingCaptureProfile } from '@happier-dev/protocol/browser/recording/captureProfiles';
import { projectReviewBeforeAfterV1 } from '@happier-dev/protocol/reviews/reviewBeforeAfterV1';
import { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';
import { materializeWorkflowSessionReview } from '../../workflows/reviewSessionStep';
import { captureWorkflowReviewV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as persistence from '@/persistence';
import { createDeferred } from '@/testkit/async/deferred';

import { createDaemonControlApp } from '../../controlServer';
import { joinReviewTryItReport } from '../../workflows/reviewTryItReport';
import { createSurfaceInputControl } from '../../surfaces/inputControl';
import { createDaemonRuntimeActionExecutor } from '../../runtimeActionExecutor';
import { createCliBrowserRuntimeActionExecutor } from '../actions/controlTransport';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createBrowserAutomationRoutes } from '../automation/routes';
import type { MachineLiveStreamCaptureStartInput } from '../../peer/mediation/stream/captureAdapter';
import { createMachineLiveStreamCaptureRegistry } from '../../peer/mediation/stream/captureRegistry';
import { createBrowserAutomationDaemonService } from '../automation/service';
import { createBrowserCdpScreencastProducer } from '../capture/cdpScreencast';
import type { BrowserSidecarCdpEventSubscriber } from '../sidecar/controlAdapter';
import { createBrowserRecordingCdpScreencastTransport } from './adapters/cdpScreencastTransport';
import { createFfmpegBrowserRecordingStreamFrameEncoderFactory, type BrowserRecordingFfmpegSpawn } from '../../recording/ffmpegStreamEncoder';
import { createBrowserRecordingDaemonRuntime } from './runtime';
import { resolveBrowserRecordingStartContext } from './startContext';
import { resolveFfmpegStaticBinaryPath } from '../../runtime/ffmpegStatic';

import { mp4HeaderFixture, writeH264EncoderProbeFixture } from '@/daemon/recording/h264Encoder.testkit';

vi.mock('node:child_process', async importOriginal => {
  const { stubH264EncoderProbe } = await import('@/daemon/recording/h264Encoder.testkit');
  return stubH264EncoderProbe(await importOriginal<typeof import('node:child_process')>());
});

vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, rm: vi.fn(actual.rm) };
});

const runFfmpeg = promisify(execFile);

const fixtureSource = new URL('../../../../../ui/sources/dev/testkit/fixtures/actionExecutorBoundary.ts', import.meta.url).href;
const { createActionExecutorBoundaryFixture }: {
    createActionExecutorBoundaryFixture(overrides: Partial<ActionExecutorDeps>): ActionExecutorDeps;
} = await import(fixtureSource);
const { parseSessionMediaMessageMeta } = await import(new URL(
    '../../../../../ui/sources/sync/domains/session/media/sessionMediaMessageMeta.ts', import.meta.url,
).href);

afterEach(() => { vi.restoreAllMocks(); });

// Only process creation and the CDP/network transports are replaced. The real Writable
// applies backpressure; the real recording owners persist and read the resulting file.
async function setup(options: { startupFrame?: boolean; missingEncoder?: boolean; encoderFails?: boolean; encoderAbrupt?: boolean;
    encoderAvailable?: () => boolean; realEncoder?: boolean; spawnRealEncoder?: BrowserRecordingFfmpegSpawn; capableEncoder?: string; encodedBytes?: number;
    nativeViewCapture?: boolean; automationChapters?: boolean; avccCapture?: boolean; automationViewId?: string; beforeCaptureStop?: () => Promise<void>; beforeCommitAttachment?: () => Promise<void> } = {}) {
    const directory = await mkdtemp(join(tmpdir(), 'happier-managed-recording-'));
    const binary = options.realEncoder || options.missingEncoder ? null
        : options.capableEncoder ?? await writeH264EncoderProbeFixture(directory);
    const attachments: Record<string, unknown>[] = [];
    let now = 1_000;
    const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
    const commands: string[] = [];
    const automation = createBrowserAutomationDaemonService({ now: () => now,
        adapter: createBrowserAutomationCdpAdapter({ transport: {
            ownsView: () => true,
            dispatchControlCommand: async command => ({ v: 1, commandId: command.commandId, status: 'dispatched',
                adapterKind: 'chromiumSidecar', events: [] }),
            dispatchInputCommand: async ({ payload }) => {
                if (payload.locator !== '#missing') return { ok: true };
                now += 24;
                return { ok: false, errorCode: 'selector_not_found' };
            },
            dispatchPageQuery: async ({ actionKind, payload }) => {
                if (actionKind !== 'getInteractionState') now += 20;
                if (actionKind === 'waitFor') return { ok: false, errorCode: 'timed_out' };
                if (actionKind === 'check') {
                    if (payload.locator === '#missing') return { ok: false, errorCode: 'selector_not_found' };
                    const met = payload.locator !== '#not-saved';
                    return { ok: true, data: { check: { met, expected: 'Visible', observed: met ? 'Visible' : 'Missing' } } };
                }
                return actionKind === 'queryElements' ? { ok: false, errorCode: 'selector_not_found' } : { ok: true, data: {} };
            },
        } }),
    });
    const automationRoutes = createBrowserAutomationRoutes({ service: automation });
    const chapterDelivered = vi.fn<(chapterId: string) => void>();
    const liveStreamCaptureRegistry = options.avccCapture ? createMachineLiveStreamCaptureRegistry() : undefined;
    let liveCapture: MachineLiveStreamCaptureStartInput | undefined;
    liveStreamCaptureRegistry?.register({
        sourceId: 'fixture-avcc', streamFamily: 'browser.streamed',
        capabilities: { v: 1, sourceId: 'fixture-avcc', sourceKind: 'screen', supportedCodecs: ['h264.avcc'],
            inputMode: 'none', sidebands: [], health: { status: 'available' } },
        adapter: { start: async input => {
            liveCapture = input;
            return { ok: true, session: { stop: () => {} } };
        } },
    });
    let avccSequence = 0;
    const avccFrame = (payload: Buffer, payloadKind: 'image_keyframe' | 'image_delta') => {
        if (!liveCapture) throw new Error('AVCC capture is unavailable.');
        return liveCapture.offerFrame({
            v: 1, streamId: liveCapture.streamId, sequence: ++avccSequence, timestampMs: now,
            codecId: 'h264.avcc', payloadKind, payloadEncoding: 'binary_base64',
            payloadBase64: payload.toString('base64'), payloadSizeBytes: payload.length,
        });
    };
    const resolveInputControl = options.automationChapters ? automation.getInputControl : () => control;
    const control = options.automationChapters ? automation.getInputControl({ browserSessionId: 'session', viewId: options.automationViewId ?? 'view' })
        : createSurfaceInputControl();
    const encoded: Buffer[] = [];
    let sequence = 0;
    const frame = (bytes = Buffer.alloc(256 * 1024, 1)) => {
        for (const listener of listeners) listener({ method: 'Page.screencastFrame', sessionId: 'cdp',
            params: { sessionId: ++sequence, data: bytes.toString('base64') } });
    };
    const contextCapture = {
        resolvePageHandle: () => ({ targetId: 'target', sessionId: 'cdp' }),
        subscribeCdpEvents: (listener: BrowserSidecarCdpEventSubscriber) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        transport: { dispatchPageCommand: async (command: { method: string }) => {
            commands.push(command.method);
            if (command.method === 'Page.stopScreencast') await options.beforeCaptureStop?.();
            if (command.method === 'Page.startScreencast' && options.startupFrame) frame();
            if (command.method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'overlay' };
            if (command.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
            if (command.method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
            return {};
        } },
    };
    const producer = createBrowserCdpScreencastProducer({ nowMs: () => now, contextCapture, resolveInputControl });
    const recording = createBrowserRecordingDaemonRuntime({ workingDirectory: directory, now: () => now,
        resolveInputControl,
        subscribeActionChapters: options.automationChapters
            ? (view, listener) => automation.subscribeActionChapters(view, entry => {
                chapterDelivered(entry.chapter.chapterId);
                listener(entry);
            }) : undefined,
        liveStreamCaptureRegistry,
        commitAttachment: async ({ meta }) => {
            // The transcript transport serializes metadata before acknowledging custody.
            attachments.push(JSON.parse(JSON.stringify(meta)));
            await options.beforeCommitAttachment?.();
        },
        cdpScreencast: { transport: createBrowserRecordingCdpScreencastTransport({ producer, contextCapture, resolveInputControl }) },
        ...(options.nativeViewCapture ? { nativeViewCapture: {
            // The desktop reverse-IPC boundary is present in the daemon even on a
            // headless host. This test never invokes its unrelated PNG producer.
            captureCommand: async () => ({ ok: false as const, reasonCode: 'captureUnsupported' }),
        } } : {}),
        streamFrameEncoderFactory: createFfmpegBrowserRecordingStreamFrameEncoderFactory({ workingDirectory: directory,
            ...(options.realEncoder ? { spawnFfmpeg: options.spawnRealEncoder } : {
            resolveFfmpegBinaryPath: async () => options.encoderAvailable?.() === false ? null : binary,
            spawnFfmpeg: (_binary: string, args: readonly string[]) => {
                const child = new EventEmitter();
                const chunks: Buffer[] = [];
                const stdin = new Writable({ highWaterMark: 16 * 1024,
                    // Stand in for compression, not raw MJPEG concatenation; retain
                    // only a frame signature while the real pipe applies pressure.
                    write: (chunk, _encoding, callback) => { chunks.push(Buffer.from(chunk.subarray(0, 4))); setImmediate(callback); },
                    final: callback => { void (async () => {
                        const bytes = options.encodedBytes === undefined
                            ? Buffer.concat([mp4HeaderFixture, ...chunks])
                            : Buffer.concat([mp4HeaderFixture, Buffer.alloc(options.encodedBytes - mp4HeaderFixture.length, 1)]);
                        encoded.push(bytes);
                        await writeFile(args.at(-1)!, bytes);
                        callback();
                        child.emit('close', options.encoderAbrupt ? null : options.encoderFails ? 1 : 0, options.encoderAbrupt ? 'SIGKILL' : null);
                    })().catch(callback); },
                });
                queueMicrotask(() => child.emit('spawn'));
                return Object.assign(child, { stdin, kill: () => { child.emit('close', null, 'SIGKILL'); return true; } });
            },
            }),
        }),
        resolveStartContext: resolveBrowserRecordingStartContext({ hasLiveStreamCaptureRegistry: Boolean(liveStreamCaptureRegistry),
            hasNativeViewCapture: options.nativeViewCapture === true, hasCdpScreencast: true }),
    });
    const runtimeActionExecute = createDaemonRuntimeActionExecutor({ env: { NODE_ENV: 'test' },
        resolveRouteOwners: () => ({ browserRecording: recording.routes, attachBrowserRecordingToComposer: recording.attachToComposer }),
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            attachments: { enabled: true, uploads: { enabled: true } },
            browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, context: { enabled: true }, recording: { enabled: true,
                attachments: { enabled: true } } },
        } }) }),
    });
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine',
        stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => ({ type: 'success', sessionId: 'session' }),
        requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'fixture-control', runtimeActionExecute });
    // Use the actual loopback HTTP boundary: daemon control can use bundled Undici
    // independently of global fetch. Recording assertions and routing stay unchanged.
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    vi.spyOn(persistence, 'readDaemonState').mockResolvedValue({ pid: 123, httpPort: Number(new URL(address).port),
        controlToken: 'fixture-control', startedAt: 1, startedWithCliVersion: '0.3.0' });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        runtimeActionExecute: createCliBrowserRuntimeActionExecutor({ sessionId: 'session' }),
    }));
    const execute = (id: ActionId, input: unknown, sessionId = 'session') => executor.execute(id, input, {
        surface: 'agent', defaultSessionId: sessionId, bypassApprovals: true,
    });
    const readAttachedMedia = async (mediaId: string) => {
        const media = attachments.flatMap(meta => parseSessionMediaMessageMeta(meta.happier)?.inlineMedia ?? [])
            .find(item => item.id === mediaId);
        if (!media || media.mediaKind !== 'video') throw new Error('Attached recording video is unavailable.');
        return readFile(join(directory, media.path));
    };
    const closePage = () => producer.closeView({ browserSessionId: 'session', viewId: 'view' }).catch(() => undefined);
    return { execute, automation, automationRoutes, chapterDelivered, recording, avccFrame, frame, closePage, commands,
        directory, encoded, control, attachments, readAttachedMedia,
        setNow: (value: number) => { now = value; },
        dispose: async () => {
            try { await recording.stop(); }
            finally {
                automation.dispose();
                await producer.dispose();
                await app.close();
                await rm(directory, { recursive: true, force: true });
            }
        },
    };
}

const start = { browserSessionId: 'session', viewId: 'view', profileId: 'profile', targetKind: 'externalUrl',
    adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface', captureKind: 'cdpScreencast', fidelity: 'cdp',
    navigationGeneration: 0, mimeType: 'video/mp4', retentionClass: 'preSend', recordingId: 'browser_recording_view_0_1000',
    mediaTarget: { sessionId: 'session', messageLocalId: 'recording' } } as const;

async function startRecording(runtime: Awaited<ReturnType<typeof setup>>, input: Omit<typeof start, 'viewId'> & { viewId: string } = start) {
    const result = await runtime.execute('browser.recording.start', input);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result).toMatchObject({ ok: true, result: { status: 'started' } });
    return 'browser_recording_view_0_1000';
}

function automate(runtime: Awaited<ReturnType<typeof setup>>, automationRequestId: string,
    actionKind: 'snapshot' | 'queryElements' | 'getInteractionState' | 'waitFor' = 'snapshot', viewId = 'view') {
    return runtime.automation.execute({ v: 1, browserSessionId: 'session', viewId,
        navigationGeneration: 0, automationRequestId, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'tester' },
        actionKind, payload: actionKind === 'queryElements' || actionKind === 'waitFor' ? { locator: '#missing' } : {}, timeoutMs: 5_000 });
}

describe('managed recording Action → private daemon IPC → capture → Session media', () => {
    it('keeps three same-view action chapters on the capture clock and in reopened Session media', async () => {
        const runtime = await setup({ automationChapters: true });
        try {
            const recordingId = await startRecording(runtime);
            runtime.setNow(1_100);
            await expect(automate(runtime, 'before-first-frame')).resolves.toMatchObject({ status: 'succeeded' });
            runtime.setNow(1_250);
            runtime.frame();
            runtime.setNow(1_400);
            await expect(automate(runtime, 'missing-button', 'queryElements')).resolves.toMatchObject({
                status: 'failed', errorCode: 'selector_not_found',
            });
            await expect(automate(runtime, 'other-view', 'snapshot', 'second')).resolves.toMatchObject({
                status: 'succeeded',
            });
            runtime.setNow(1_600);
            await expect(automate(runtime, 'after-dropped-frames')).resolves.toMatchObject({ status: 'succeeded' });
            const [beforeFrame, missingButton, afterFrames] = runtime.automation
                .getTimeline({ browserSessionId: 'session', viewId: 'view' }).entries;
            runtime.setNow(1_800);
            const stored = recordingResult(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }));
            expect(stored.actionChapters).toMatchObject([
                { chapterId: beforeFrame?.timelineEntryId, actionKind: 'snapshot',
                    startOffsetMs: 100, endOffsetMs: 120, status: 'succeeded', requesterClass: 'agent' },
                { chapterId: missingButton?.timelineEntryId, actionKind: 'queryElements',
                    startOffsetMs: 400, endOffsetMs: 420, status: 'failed', requesterClass: 'agent' },
                { chapterId: afterFrames?.timelineEntryId, actionKind: 'snapshot',
                    startOffsetMs: 600, endOffsetMs: 620, status: 'succeeded', requesterClass: 'agent' },
            ]);
            expect(await runtime.execute('browser.recording.listForView', { browserSessionId: 'session', viewId: 'view' }))
                .toMatchObject({ ok: true, result: [stored] });
            const reopened = parseSessionMediaMessageMeta(runtime.attachments[0]?.happier)?.inlineMedia;
            expect(reopened).toMatchObject([{ id: stored.mediaRef.mediaId, browserRecording: { actionChapters: stored.actionChapters } }]);
        } finally { await runtime.dispose(); }
    });

    it('correlates two same-kind Browser requests in a retained Run film by the original request IDs', async () => {
        const runtime = await setup({ automationChapters: true });
        try {
            const handle = await runtime.recording.routes.beginRunFilm!(start, 'admitted-requester');
            runtime.setNow(1_100);
            runtime.frame();
            runtime.setNow(1_200);
            await expect(automate(runtime, 'run-request-one')).resolves.toMatchObject({ status: 'succeeded' });
            runtime.setNow(1_300);
            await expect(automate(runtime, 'run-request-two')).resolves.toMatchObject({ status: 'succeeded' });
            runtime.setNow(1_400);
            const [first, second] = runtime.automation.getTimeline({ browserSessionId: 'session', viewId: 'view' }).entries;
            const film = await handle.finish();
            expect(film).toMatchObject({ kind: 'captured', chapters: [
                { chapterId: first?.timelineEntryId, automationRequestId: 'run-request-one',
                    startOffsetMs: 200, endOffsetMs: 220, stillOffsetMs: 299 },
                { chapterId: second?.timelineEntryId, automationRequestId: 'run-request-two',
                    startOffsetMs: 300, endOffsetMs: 320, stillOffsetMs: 400 },
            ] });
            expect(runtime.attachments).toEqual([]);
            if (film.kind === 'captured') await film.discard();
        } finally { await runtime.dispose(); }
    });

    it('saves Browser event IDs and dispatcher Action IDs without URL paths or click labels', async () => {
        const runtime = await setup({ automationChapters: true });
        try {
            const startedAtMs = Date.now();
            runtime.setNow(startedAtMs);
            const recordingId = await startRecording(runtime);
            runtime.frame();
            const view = { browserSessionId: 'session', viewId: 'view' };
            const request = { ...view, v: 1, navigationGeneration: 0, requestedBy: 'agent',
                requesterRef: { kind: 'agent', id: 'tester' }, timeoutMs: 5_000 } as const;
            const pathSecret = 'reset-code-bluebird';
            const labelSecret = 'Temporary password redkite';
            const url = `https://example.test/reset/${pathSecret}`;
            runtime.setNow(startedAtMs + 100);
            await expect(runtime.automationRoutes.dispatch('browser.automation.navigate', {
                ...request, automationRequestId: 'navigate', actionKind: 'navigate', payload: { url },
            })).resolves.toMatchObject({ status: 'succeeded' });
            runtime.setNow(startedAtMs + 200);
            await expect(runtime.automation.execute({ ...request, automationRequestId: 'click', actionKind: 'click',
                payload: { locator: '#submit', targetLabel: labelSecret },
            })).resolves.toMatchObject({ status: 'succeeded' });
            const entries = runtime.automation.getTimeline(view).entries;
            expect(entries).toMatchObject([
                { automationRequestId: 'navigate', targetSummary: { url } },
                { automationRequestId: 'click', targetSummary: { targetLabel: labelSecret } },
            ]);
            runtime.setNow(startedAtMs + 500);
            const stored = recordingResult(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }));
            const saved = parseSessionMediaMessageMeta(runtime.attachments[0]?.happier)?.inlineMedia?.[0]
                ?.browserRecording?.actionChapters;
            expect(saved).toEqual(stored.actionChapters);
            expect(saved?.[0]).not.toHaveProperty('automationRequestId');
            expect(saved).toMatchObject([
                { chapterId: entries[0]?.timelineEntryId, actionId: 'browser.automation.navigate' },
                { chapterId: entries[1]?.timelineEntryId },
            ]);
            expect.soft(JSON.stringify(saved)).not.toContain(pathSecret);
            expect.soft(JSON.stringify(saved)).not.toContain(labelSecret);
            expect.soft(saved?.[0]).not.toHaveProperty('targetSummary');
            expect.soft(saved?.[1]).not.toHaveProperty('targetSummary');
            expect.soft(saved?.[1]).not.toHaveProperty('actionId');
        } finally { await runtime.dispose(); }
    });

    it.each([
        { reason: 'selector_not_found', payload: { locator: '#missing' }, durationMs: 24, actionRequestIds: ['click-present', 'click-attempt'] },
        { reason: 'stale_navigation', payload: { x: 1, y: 1 }, durationMs: 0, actionRequestIds: ['click-present'] },
    ])('keeps the click that ends in $reason in the Run film', async ({ reason, payload, durationMs, actionRequestIds }) => {
        const runtime = await setup({ automationChapters: true });
        try {
            const handle = await runtime.recording.routes.beginRunFilm!(start, 'test-account');
            const view = { browserSessionId: start.browserSessionId, viewId: start.viewId };
            const request = { ...view, v: 1, requestedBy: 'system',
                requesterRef: { kind: 'workflow', id: 'test-run' }, timeoutMs: 5_000 } as const;
            const context = { authority: 'account_automation', defaultSessionId: view.browserSessionId,
                actionCaller: { kind: 'workflowRun', runId: 'test-run',
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'safe-yolo' } } } as const;
            runtime.frame();
            runtime.setNow(1_100);
            await expect(runtime.automationRoutes.dispatch('browser.automation.click', {
                ...request, automationRequestId: 'click-present', actionKind: 'click', payload: { locator: '#present' },
            }, context)).resolves.toMatchObject({ status: 'succeeded' });
            runtime.setNow(1_400);
            await expect(runtime.automationRoutes.dispatch('browser.automation.click', {
                ...request, automationRequestId: 'click-attempt', actionKind: 'click', payload,
            }, context)).resolves.toMatchObject({ status: 'failed', errorCode: reason, durationMs });
            const [present, attempted] = runtime.automation.getTimeline(view).entries;
            expect(attempted).toMatchObject({ automationRequestId: 'click-attempt' });
            if (reason === 'stale_navigation') {
                expect(attempted).not.toHaveProperty('startedAtMs');
                expect(attempted).not.toHaveProperty('finishedAtMs');
            }
            runtime.setNow(1_500);
            runtime.frame();
            const film = await handle.finish();
            expect(film).toMatchObject({ kind: 'captured', chapters: [
                { chapterId: present?.timelineEntryId, actionId: 'browser.automation.click', status: 'succeeded',
                    startOffsetMs: 100, endOffsetMs: 100 },
                { chapterId: attempted?.timelineEntryId, actionId: 'browser.automation.click', status: 'failed',
                    reason, startOffsetMs: 400, endOffsetMs: 400 + durationMs },
            ] });
            if (film.kind !== 'captured') throw new Error('Expected the Run film to be captured.');
            const actions = runtime.automation.readReviewActions(view);
            expect.soft(actions).toMatchObject([
                { requestId: 'click-present', timelineEntryId: present?.timelineEntryId, status: 'succeeded' },
                { requestId: 'click-attempt', timelineEntryId: attempted?.timelineEntryId, status: 'failed', errorCode: reason },
            ]);
            const { tryIt } = joinReviewTryItReport({
                round: { reviewId: 'review', roundOrdinal: 1 }, reviewerId: 'tester',
                tryIt: { app: { url: 'https://example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }] },
                answer: { tryIt: { notCovered: [], scenarios: [{ scenarioId: 'save-filter', title: 'Save a filter',
                    steps: [{ stepId: 'save', targetId: 'desktop', title: 'Click Save filter', verdict: 'failed',
                        requestIds: ['click-present', 'click-attempt'] }],
                }] } },
                views: new Map([['desktop', { actions, recordings: [
                    { recordingId: film.recordingId, coverage: 'complete', chapters: [...film.chapters] },
                ] }]]),
            });
            expect(tryIt.steps[0]?.moments).toEqual(film.chapters.map(({ chapterId }) => ({ recordingId: film.recordingId, chapterId })));
            expect(tryIt.steps[0]?.actions.map(({ requestId }) => requestId)).toEqual(actionRequestIds);
        } finally { await runtime.dispose(); }
    });

    it.each([
        { case: 'deciding chapter present', first: 0, last: 4, kept: true },
        { case: 'only the earlier technical check was recorded', first: 0, last: 0, kept: false },
        { case: 'only later checks were recorded', first: 2, last: 4, kept: false },
    ])('reopens the exact Check picture in Review when $case', async ({ first, last, kept }) => {
        const { readTryItMoment } = await import(new URL(
            '../../../../../ui/sources/components/reviews/tryIt/tryItReport.ts', import.meta.url,
        ).href) as { readTryItMoment: typeof import('@happier-dev/protocol/reviews/reviewTryItV1').readReviewTryItMomentV1 };
        const round = { reviewId: 'review', roundOrdinal: 1 };
        const reviewerId = 'tester';
        const invocationId = 'review-invocation';
        const view = { browserSessionId: start.browserSessionId,
            viewId: reviewTryItViewIdV1(round, reviewerId, 'desktop', invocationId) };
        const runtime = await setup({ automationChapters: true, automationViewId: view.viewId });
        try {
            const request = { ...view, v: 1, requestedBy: 'agent', requesterRef: { kind: 'session', id: view.browserSessionId },
                navigationGeneration: 0, timeoutMs: 5_000 } as const;
            const context = { authority: 'account_automation', defaultSessionId: view.browserSessionId } as const;
            const checks = [
                ['earlier', '#missing'], ['deciding', '#not-saved'], ['later', '#missing'],
                ['repeat', '#not-saved'], ['second-attempt', '#saved'],
            ] as const;
            let stored: ReturnType<typeof recordingResult> | undefined;
            for (const [index, [automationRequestId, locator]] of checks.entries()) {
                const at = 1_100 + index * 100;
                if (index === first) {
                    runtime.setNow(at - 50);
                    await startRecording(runtime, { ...start, viewId: view.viewId });
                    runtime.frame();
                }
                runtime.setNow(at);
                await expect(runtime.automationRoutes.dispatch('browser.automation.check', {
                    ...request, automationRequestId, actionKind: 'check', payload: { locator, expect: { kind: 'visible' } },
                }, context)).resolves.toMatchObject(locator === '#missing' ? { status: 'failed', errorCode: 'selector_not_found' }
                    : { status: 'succeeded', check: { met: locator === '#saved' } });
                if (index === last) {
                    await expect(runtime.automationRoutes.dispatch('browser.automation.snapshot', {
                        ...request, automationRequestId: 'told', actionKind: 'snapshot', payload: {},
                    }, context)).resolves.toMatchObject({ status: 'succeeded' });
                    runtime.setNow(at + 75);
                    runtime.frame();
                    stored = recordingResult(await runtime.execute('browser.recording.stop', {
                        recordingId: start.recordingId, navigationGenerationEnd: 0,
                    }));
                }
            }
            if (!stored) throw new Error('Expected retained Session recording.');
            const actions = runtime.automation.readReviewActions(view);
            const chapterFor = (id: string) => stored.actionChapters.find(chapter =>
                chapter.chapterId === actions.find(action => action.requestId === id)?.timelineEntryId);
            const sessionId = view.browserSessionId;
            const result = await materializeWorkflowSessionReview({
                sessionId, localInputId: 'input', context: { surface: 'agent' },
                agentId: 'claude', serverId: 'home', workspace: { machineId: 'machine', path: runtime.directory },
                comments: async () => { throw new Error('No finding is published'); },
                rawText: JSON.stringify({ reviewOutcome: 'complete', summary: 'Tried.', overviewMarkdown: 'Tried.', findings: [],
                    tryIt: { notCovered: [], scenarios: [{ scenarioId: 'save-filter', title: 'Save a filter', steps: [
                        { stepId: 'verify', targetId: 'desktop', title: 'Verify the filter', verdict: 'failed',
                            requestIds: ['earlier', 'deciding', 'later', 'repeat'] },
                        { stepId: 'verify', targetId: 'desktop', title: 'Verify the filter', verdict: 'passed',
                            attempt: 2, requestIds: ['second-attempt'] },
                        { stepId: 'look', targetId: 'desktop', title: 'Look at the page', verdict: 'passed', requestIds: ['told'] },
                    ] }] },
                }),
                params: { runId: 'run', step: { id: 'review' },
                    workspace: { machineId: 'machine', directory: runtime.directory, checkoutRootPath: runtime.directory },
                    invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step',
                        invocationPath: { blockId: 'review', scope: [] }, attempt: '0', logicalInvocationRecordId: invocationId },
                    input: { values: [{ reviewRound: round }, { kind: 'review_session.v1', reviewerId,
                        tryIt: { app: { url: 'https://example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }] } }] } },
                readTryItView: async requested => {
                    expect(requested).toEqual(view);
                    return {
                        actions: runtime.automation.readReviewActions(requested),
                        recordings: runtime.recording.service.listRecordingsForView(requested).map(recording => ({
                            recordingId: recording.recordingId, durationMs: recording.durationMs,
                            coverage: recording.outcomeReason === 'user_stopped' ? 'complete' : 'partial',
                            sessionId: runtime.recording.readMediaSessionId(recording.recordingId) ?? undefined,
                            mediaRef: recording.mediaRef,
                            chapters: recording.actionChapters.filter(chapter => chapter.requesterClass === 'agent'),
                        })),
                    };
                },
            });
            if (result.kind !== 'completed') throw new Error(`The tester did not complete: ${JSON.stringify(result)}`);
            const storedRunResult = join(runtime.directory, 'review-run-result.json');
            await writeFile(storedRunResult, JSON.stringify(result.result));
            const report = ReviewStartTerminalValueV1Schema.parse(JSON.parse(await readFile(storedRunResult, 'utf8')))
                .perEngineOutcome[0]?.tryIt;
            if (!report) throw new Error('Expected the stored Run result to contain Try it.');
            const [failed, retried, told] = report.steps;
            expect(failed).toMatchObject({ verdict: 'failed', verification: 'checked', observed: 'Missing' });
            expect(retried).toMatchObject({ verdict: 'passed', verification: 'checked', attempt: 2 });
            expect(told).toMatchObject({ verification: 'self_reported' });
            expect(readTryItMoment(report, told!)).toMatchObject({ atMs: chapterFor('told')!.endOffsetMs });
            const deciding = chapterFor('deciding');
            expect(Boolean(deciding)).toBe(kept);
            if (deciding) {
                expect(readTryItMoment(report, failed!)).toMatchObject({
                    startMs: deciding.startOffsetMs, atMs: deciding.endOffsetMs,
                    stillAtMs: deciding.stillOffsetMs ?? deciding.endOffsetMs,
                });
            } else {
                expect(readTryItMoment(report, failed!)).toBeNull();
            }
            const second = chapterFor('second-attempt');
            const secondMoment = readTryItMoment(report, retried!);
            if (second) expect(secondMoment).toMatchObject({ atMs: second.endOffsetMs });
            else expect(secondMoment).toBeNull();
            // Pre-identity reports can contain technical or surviving sibling chapters. Older single-check passes can still be shown.
            const legacy = { ...report, steps: report.steps.map(({ decidingChapterId: _deciding, ...step }) => step) };
            expect(readTryItMoment(legacy, legacy.steps[0]!)).toBeNull();
            expect(readTryItMoment(legacy, legacy.steps[1]!)).toEqual(secondMoment);
            expect(readTryItMoment(legacy, legacy.steps[2]!)).toEqual(readTryItMoment(report, told!));
            const compared = projectReviewBeforeAfterV1(report, { kind: 'unavailable', reason: 'run_not_found' });
            expect(compared.steps[0]?.after).toMatchObject(deciding ? {
                kind: 'session_recording', atMs: deciding.stillOffsetMs ?? deciding.endOffsetMs,
            } : { kind: 'unavailable', reason: 'capture_unavailable' });
        } finally { await runtime.dispose(); }
    });

    it('saves the successful retry as a test and keeps both click moments in Review', async () => {
        const runtime = await setup({ automationChapters: true });
        try {
            const handle = await runtime.recording.routes.beginRunFilm!(start, 'test-account');
            const view = { browserSessionId: start.browserSessionId, viewId: start.viewId };
            const request = { ...view, v: 1, requestedBy: 'agent', requesterRef: { kind: 'session', id: view.browserSessionId },
                navigationGeneration: 0, timeoutMs: 5_000 } as const;
            const context = { authority: 'account_automation', defaultSessionId: view.browserSessionId } as const;
            const click = { ...request, actionKind: 'click', payload: { locator: '#save-filter' } } as const;
            runtime.frame();
            runtime.setNow(1_100);
            await expect(runtime.automationRoutes.dispatch('browser.automation.click', {
                ...click, navigationGeneration: 1, automationRequestId: 'refused-click',
            }, context)).resolves.toMatchObject({ status: 'failed', errorCode: 'stale_navigation' });
            runtime.setNow(1_200);
            await expect(runtime.automationRoutes.dispatch('browser.automation.click', {
                ...click, automationRequestId: 'retried-click',
            }, context)).resolves.toMatchObject({ status: 'succeeded' });
            runtime.setNow(1_300);
            await expect(runtime.automationRoutes.dispatch('browser.automation.check', {
                ...request, automationRequestId: 'check-save', actionKind: 'check',
                payload: { locator: '#saved', expect: { kind: 'visible' } },
            }, context)).resolves.toMatchObject({ status: 'succeeded', check: { met: true } });
            runtime.setNow(1_500);
            runtime.frame();
            const film = await handle.finish();
            if (film.kind !== 'captured') throw new Error('Expected the Run film to be captured.');
            const [refused, retried] = film.chapters;
            expect(film.chapters).toMatchObject([
                { status: 'failed', reason: 'stale_navigation', actionKind: 'click', startOffsetMs: 100 },
                { status: 'succeeded', actionKind: 'click', startOffsetMs: 200 },
                { status: 'succeeded', actionKind: 'check' },
            ]);
            const round = { reviewId: 'review', roundOrdinal: 1 };
            const reviewerId = 'tester';
            const scenario = { scenarioId: 'save-filter', targetId: 'desktop', attempt: 1 };
            const { tryIt } = joinReviewTryItReport({
                round, reviewerId,
                tryIt: { app: { url: 'https://example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }] },
                answer: { tryIt: { notCovered: [], scenarios: [{ scenarioId: scenario.scenarioId, title: 'Save a filter',
                    steps: [
                        { stepId: 'save', targetId: scenario.targetId, title: 'Save the filter', verdict: 'passed',
                            requestIds: ['refused-click', 'retried-click'] },
                        { stepId: 'check', targetId: scenario.targetId, title: 'Verify the filter', verdict: 'passed', requestIds: ['check-save'] },
                    ],
                }] } },
                views: new Map([[scenario.targetId, { actions: runtime.automation.readReviewActions(view), recordings: [
                    { recordingId: film.recordingId, coverage: 'complete', chapters: [...film.chapters] },
                ] }]]),
            });
            expect.soft(tryIt.steps[0]).toMatchObject({ actions: [{ requestId: 'retried-click' }], moments: [
                { recordingId: film.recordingId, chapterId: refused?.chapterId },
                { recordingId: film.recordingId, chapterId: retried?.chapterId },
            ] });
            expect.soft(tryIt.steps[0]).not.toHaveProperty('reason');
            const { drafts } = captureWorkflowReviewV1({ scenarios: [scenario] }, tryIt);
            expect(drafts).toMatchObject([{ unresolved: [], definition: { blocks: [
                { kind: 'group', purpose: 'setup' },
                { actionId: 'browser.automation.click', input: { payload: { kind: 'literal', value: { locator: '#save-filter' } } } },
                { actionId: 'browser.automation.check' },
            ] } }]);
        } finally { await runtime.dispose(); }
    });

    it('saves the recording when an action during it times out', async () => {
        const runtime = await setup({ automationChapters: true });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            await expect(automate(runtime, 'slow', 'waitFor')).resolves.toMatchObject({ status: 'timed_out' });
            runtime.setNow(1_500);
            const stored = recordingResult(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }));
            expect(stored.actionChapters).toMatchObject([{ actionKind: 'waitFor', status: 'failed', reason: 'timed_out' }]);
        } finally { await runtime.dispose(); }
    });

    it('drops disjoint AVCC chapters and clips overlaps to the first and last muxed pictures', async () => {
        const runtime = await setup({ automationChapters: true, avccCapture: true });
        try {
            const recordingId = start.recordingId;
            expect(await runtime.execute('browser.recording.start', {
                ...start, targetKind: 'streamedBrowser', adapterKind: 'streamedBrowserSurface', captureKind: 'streamFrameCapture',
                captureSource: { kind: 'machineLiveStream', streamFamily: 'browser.streamed', sourceId: 'fixture-avcc' },
            })).toMatchObject({ ok: true, result: { status: 'started' } });
            const keyframe = Buffer.from([0, 0, 0, 2, avccTags.description, 0x01, 0, 0, 0, 2, avccTags.keyframe, 0x65]);
            const delta = Buffer.from([0, 0, 0, 2, avccTags.delta, 0x41]);
            runtime.setNow(1_100);
            expect(runtime.avccFrame(delta, 'image_delta')).toMatchObject({ ok: true });
            await automate(runtime, 'before-picture');
            runtime.setNow(1_290);
            await automate(runtime, 'overlaps-first-picture');
            runtime.setNow(1_300);
            expect(runtime.avccFrame(keyframe, 'image_keyframe')).toMatchObject({ ok: true });
            runtime.setNow(1_990);
            await automate(runtime, 'overlaps-last-picture');
            runtime.setNow(2_000);
            expect(runtime.avccFrame(keyframe, 'image_keyframe')).toMatchObject({ ok: true });
            runtime.setNow(2_100);
            await automate(runtime, 'after-picture');
            const [, firstOverlap, lastOverlap] = runtime.automation
                .getTimeline({ browserSessionId: 'session', viewId: 'view' }).entries;
            runtime.setNow(2_300);
            const stored = recordingResult(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }));
            expect(stored.frameCount).toBe(2);
            expect(stored.actionChapters).toMatchObject([
                { chapterId: firstOverlap?.timelineEntryId, startOffsetMs: 0, endOffsetMs: 10 },
                { chapterId: lastOverlap?.timelineEntryId, startOffsetMs: 690, endOffsetMs: 700 },
            ]);
        } finally { await runtime.dispose(); }
    });

    it('retires chapter delivery as soon as discard wins even when output removal fails', async () => {
        const runtime = await setup({ automationChapters: true });
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const removalFailure = new Error('fixture output removal failed');
        try {
            const recordingId = await startRecording(runtime);
            await expect(automate(runtime, 'before-discard')).resolves.toMatchObject({ status: 'succeeded' });
            expect(runtime.chapterDelivered).toHaveBeenCalledTimes(1);
            vi.mocked(rm).mockImplementationOnce(async () => {
                entered.resolve();
                await release.promise;
                throw removalFailure;
            });
            const discarded = runtime.recording.service.cancelRecording({ recordingId, reason: 'user_canceled' })
                .catch((error: unknown) => error);
            await entered.promise;
            await expect(automate(runtime, 'during-discard')).resolves.toMatchObject({ status: 'succeeded' });
            expect.soft(runtime.chapterDelivered).toHaveBeenCalledTimes(1);
            release.resolve();
            expect(await discarded).toBe(removalFailure);
            await expect(automate(runtime, 'after-discard-failure')).resolves.toMatchObject({ status: 'succeeded' });
            expect.soft(runtime.chapterDelivered).toHaveBeenCalledTimes(1);
        } finally {
            release.resolve();
            await runtime.dispose().catch((error: unknown) => { if (error !== removalFailure) throw error; });
        }
    });

    it.each([false, true])('carries MP4 through Agent Start and settles abrupt=%s before Session-media success', async encoderAbrupt => {
        const binaryDirectory = await mkdtemp(join(tmpdir(), 'happier-h264-capability-'));
        const binary = await writeH264EncoderProbeFixture(binaryDirectory);
        expect(resolveBrowserRecordingStartContext({ hasLiveStreamCaptureRegistry: false, hasNativeViewCapture: false,
            hasCdpScreencast: true })(start).recordingCapabilities.supportedMimeTypes)
            .toEqual(['video/mp4']);
        const runtime = await setup({ capableEncoder: binary, encoderAbrupt });
        try {
            expect(await runtime.execute('browser.recording.start', start)).toMatchObject({ ok: true,
                result: { status: 'started', recording: { mimeType: 'video/mp4' } } });
            runtime.frame();
            runtime.setNow(2_000);
            if (encoderAbrupt) {
                expect(await runtime.execute('browser.recording.stop', { recordingId: start.recordingId, navigationGenerationEnd: 0 }))
                    .toMatchObject({ ok: true, result: { status: 'failed', reason: 'capture_failed' } });
                expect(runtime.attachments).toEqual([]);
                expect(await runtime.execute('browser.recording.status', { recordingId: start.recordingId }))
                    .toMatchObject({ ok: true, result: { status: 'failed', outcomeReason: 'capture_failed' } });
                return;
            }
            expect(await runtime.execute('browser.recording.stop', { recordingId: start.recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                    mimeType: 'video/mp4', mediaRef: { mimeType: 'video/mp4', mediaKind: 'video' },
                } } });
            expect(runtime.attachments.flatMap(meta => parseSessionMediaMessageMeta(meta.happier)?.inlineMedia ?? []))
                .toEqual(expect.arrayContaining([expect.objectContaining({ mimeType: 'video/mp4', mediaKind: 'video' })]));
        } finally { await runtime.dispose(); await rm(binaryDirectory, { recursive: true, force: true }); }
    });

    it('accepts returned recording operands in their Session and explains another Session’s refusal', async () => {
        const runtime = await setup();
        try {
            const { recordingId: _requestedId, ...request } = start;
            const started = await runtime.execute('browser.recording.start', request);
            expect(started).toMatchObject({ ok: true, result: { status: 'started' } });
            if (!started.ok) throw new Error('Start refused');
            const result = DaemonBrowserRecordingStartResultV1Schema.parse(started.result);
            if (result.status !== 'started') throw new Error('Start unavailable');
            const { recordingId } = result.recording;
            runtime.frame();
            for (const [action, input] of [
                ['browser.recording.status', { recordingId }],
                ['browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }],
            ] as const) {
                expect(await runtime.execute(action, input, 'another-session'))
                    .toMatchObject({ ok: false, errorCode: 'permission_denied' });
            }
            expect(await runtime.execute('browser.recording.status', { recordingId }))
                .toMatchObject({ ok: true, result: { recordingId, status: 'recording' } });
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'finalized', recording: { frameCount: 1 } } });
            for (let attempt = 0; attempt < 2; attempt++) {
                const attached = await runtime.execute('browser.recording.attachToComposer', { recordingId, sessionId: 'session' });
                expect(attached, JSON.stringify(attached)).toMatchObject({ ok: true, result: { attachmentId: expect.any(String) } });
            }
            expect(runtime.attachments).toHaveLength(1);
        } finally { await runtime.dispose(); }
    });

    it('keeps the clip and frees the view when the page closes while it records', async () => {
        let pageGone = false;
        const runtime = await setup({ automationChapters: true,
            beforeCaptureStop: async () => { if (pageGone) throw new Error('Target closed'); } });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            const view = { browserSessionId: 'session', viewId: 'view' };
            const { maxEntries } = runtime.automation.getTimeline(view);
            if (maxEntries === undefined) throw new Error('Expected the Browser timeline entry limit.');
            const chapterCount = maxEntries + 1;
            await automate(runtime, 'action-0');
            const firstChapterId = runtime.automation.getTimeline(view).entries[0]?.timelineEntryId;
            for (let action = 1; action < chapterCount; action++) await automate(runtime, `action-${action}`);
            const remainingEntries = runtime.automation.getTimeline(view).entries;
            expect(remainingEntries[0]?.automationRequestId).toBe('action-1');
            pageGone = true;
            await runtime.closePage();
            await vi.waitFor(async () => expect(await runtime.execute('browser.recording.status', { recordingId }))
                .toMatchObject({ ok: true, result: { status: 'finalized', outcomeReason: 'session_closed', frameCount: 1 } }));
            expect(runtime.encoded).toHaveLength(1);
            const media = runtime.attachments.flatMap(meta => parseSessionMediaMessageMeta(meta.happier)?.inlineMedia ?? []);
            expect(media).toMatchObject([{ mediaKind: 'video', browserRecording: { outcomeReason: 'session_closed' } }]);
            const chapters = media[0]?.browserRecording?.actionChapters;
            expect(chapters).toHaveLength(chapterCount);
            expect(chapters?.[0]?.chapterId).toBe(firstChapterId);
            expect(chapters?.at(-1)?.chapterId).toBe(remainingEntries.at(-1)?.timelineEntryId);
            // The person's own Stop, sent a moment too late, gets that same clip.
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'finalized' } });

            pageGone = false;
            expect(await runtime.execute('browser.recording.start', { ...start, recordingId: 'browser_recording_view_0_2000' }))
                .toMatchObject({ ok: true, result: { status: 'started' } });
        } finally { await runtime.dispose(); }
    });

    it('reports a canceled recording as inactive when an agent subsequently stops it', async () => {
        const runtime = await setup();
        try {
            const recordingId = await startRecording(runtime);
            expect(await runtime.execute('browser.recording.cancel', { recordingId, reason: 'user_canceled' }))
                .toMatchObject({ ok: true, result: { status: 'canceled' } });
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: { code: 'browser_recording_not_active' } } });
        } finally { await runtime.dispose(); }
    });

    it.each(['captureStop', 'transcriptCommit'] as const)('keeps an admitted Stop prefix when private entry begins during %s', async phase => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const boundary = async () => { entered.resolve(); await release.promise; };
        const runtime = await setup(phase === 'captureStop'
            ? { automationChapters: true, beforeCaptureStop: boundary }
            : { automationChapters: true, beforeCommitAttachment: boundary });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame(Buffer.alloc(256 * 1024, 1));
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(2_000);
            const stopping = runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            await entered.promise;
            await expect(automate(runtime, 'during-stop', 'getInteractionState')).resolves.toMatchObject({ status: 'succeeded' });
            expect(runtime.chapterDelivered).not.toHaveBeenCalled();
            let drained = false;
            const hold = runtime.control.beginConfidentialityHold().then(() => { drained = true; });
            runtime.frame(Buffer.alloc(256 * 1024, 9));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(drained).toBe(false);
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: { code: 'browser_recording_policy_denied' } } });
            release.resolve();

            const stopped = await stopping;
            await hold;
            const outcomeReason = phase === 'captureStop' ? 'policy_revoked' : 'user_stopped';
            expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                outcomeReason, frameCount: 1, mediaRef: { mediaKind: 'video' },
            } } });
            expect(parseSessionMediaMessageMeta(runtime.attachments[0]?.happier)?.inlineMedia).toEqual([
                expect.objectContaining({ browserRecording: { outcomeReason } }),
            ]);
            const stored = recordingResult(stopped);
            expect(runtime.encoded[0]?.subarray(mp4HeaderFixture.length)).toEqual(Buffer.alloc(48, 1));
            expect(await runtime.readAttachedMedia(stored.mediaRef.mediaId)).toEqual(runtime.encoded[0]);
            expect(await runtime.execute('browser.recording.start', { ...start, recordingId: 'held_recording' }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: { code: 'browser_recording_policy_denied' } } });
        } finally { release.resolve(); await runtime.dispose(); }
    });

    it('keeps the public prefix as a successful privacy-stopped recording before confidential delivery', async () => {
        const runtime = await setup({ automationChapters: true });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame(Buffer.alloc(256 * 1024, 1));
            await new Promise<void>(resolve => setImmediate(resolve));
            await expect(automate(runtime, 'public-action')).resolves.toMatchObject({ status: 'succeeded' });
            const publicEventId = runtime.automation.getTimeline({ browserSessionId: 'session', viewId: 'view' })
                .entries[0]?.timelineEntryId;
            runtime.setNow(2_000);
            const hold = runtime.control.beginConfidentialityHold();
            runtime.frame(Buffer.alloc(256 * 1024, 9));
            await hold;
            runtime.frame(Buffer.alloc(256 * 1024, 9));
            await expect(runtime.automation.execute({ v: 1, browserSessionId: 'session', viewId: 'view',
                navigationGeneration: 0, automationRequestId: 'private-action', requestedBy: 'user',
                requesterRef: { kind: 'user', id: 'human' }, actionKind: 'getInteractionState', payload: {} }))
                .resolves.toMatchObject({ status: 'succeeded' });

            const stopped = await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                outcomeReason: 'policy_revoked', frameCount: 1, mediaRef: { mediaKind: 'video' },
            } } });
            const stored = recordingResult(stopped);
            expect(stored.actionChapters.map(chapter => chapter.chapterId)).toEqual([publicEventId]);
            expect(parseSessionMediaMessageMeta(runtime.attachments[0]?.happier)?.inlineMedia).toMatchObject([
                { browserRecording: { outcomeReason: 'policy_revoked', actionChapters: stored.actionChapters } },
            ]);
            expect(runtime.encoded[0]?.subarray(mp4HeaderFixture.length)).toEqual(Buffer.alloc(48, 1));
            expect(await runtime.readAttachedMedia(stored.mediaRef.mediaId)).toEqual(runtime.encoded[0]);
            expect(await runtime.execute('browser.recording.status', { recordingId })).toMatchObject({ ok: true,
                result: { status: 'finalized', outcomeReason: 'policy_revoked', mediaRef: stored.mediaRef } });
            expect(await runtime.execute('browser.recording.start', { ...start, recordingId: 'held_recording' }))
                .toMatchObject({ ok: true, result: { status: 'unavailable', reason: { code: 'browser_recording_policy_denied' } } });
        } finally { await runtime.dispose(); }
    });

    it('starts a no-cap managed recording using the profile published for its streamed UI view', async () => {
        const featureSource = new URL('../../../../../server/sources/app/features/browserFeature.ts', import.meta.url).href;
        const { resolveBrowserFeature } = await import(featureSource);
        const capabilities = FeaturesResponseSchema.parse(resolveBrowserFeature({})).capabilities.browser.recording;
        const profile = resolveBrowserRecordingCaptureProfile({
            recordingCapabilities: capabilities,
            adapterKind: 'streamedBrowserSurface',
            renderEngineKind: 'streamedSurface',
            captureSourceAvailable: true,
            retentionClass: 'preSend',
        });
        expect(profile).not.toBeNull();
        expect(capabilities).not.toHaveProperty('maxDurationMs');
        expect(capabilities).not.toHaveProperty('maxBytes');
        // The native-capture sibling offers PNG only and must not change what this recording stores.
        const runtime = await setup({ nativeViewCapture: true });
        try {
            const started = await runtime.execute('browser.recording.start', {
                ...start,
                ...profile,
                targetKind: 'streamedBrowser',
                captureSource: { kind: 'machineLiveStream', streamFamily: 'browser.streamed', sourceId: 'fixture-view' },
            });
            expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { status: 'started' } });
            runtime.frame();
            runtime.setNow(33_000);
            expect(await runtime.execute('browser.recording.stop', {
                recordingId: 'browser_recording_view_0_1000', navigationGenerationEnd: 0,
            })).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                durationMs: 32_000, outcomeReason: 'user_stopped', frameCount: 1,
            } } });
        } finally { await runtime.dispose(); }
    });

    it.each(['faster', 'sparser'] as const)('stores a real H.264 MP4 on the capture clock when frames arrive %s than declared FPS', async cadence => {
        const binary = await resolveFfmpegStaticBinaryPath();
        if (!binary) throw new Error('A usable packaged ffmpeg is required for the container timing contract.');
        const { stdout: jpeg } = await runFfmpeg(binary, ['-hide_banner', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'color=c=red:s=16x16', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'],
        { encoding: 'buffer' });
        const runtime = await setup({ realEncoder: true });
        try {
            const recordingId = await startRecording(runtime);
            const times = cadence === 'faster' ? Array.from({ length: 49 }, (_, index) => index * 1_000 / 24) : [0, 700, 1_500];
            for (const time of times) {
                runtime.setNow(1_000 + time);
                runtime.frame(jpeg);
            }
            runtime.setNow(3_057);
            const stopped = recordingResult(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 }));
            const path = join(runtime.directory, 'attached-recording.mp4');
            await writeFile(path, await runtime.readAttachedMedia(stopped.mediaRef.mediaId));
            const { stderr } = await runFfmpeg(binary, ['-hide_banner', '-i', path, '-f', 'null', '-']);
            expect(stderr).toMatch(/Video: h264\b/u);
            const duration = /Duration: (\d+):(\d+):([\d.]+)/u.exec(stderr);
            if (!duration) throw new Error('Stored MP4 did not expose a container duration.');
            const containerMs = (Number(duration[1]) * 3_600 + Number(duration[2]) * 60 + Number(duration[3])) * 1_000;
            expect(stopped.durationMs).toBe(2_057);
            expect(Math.abs(containerMs - stopped.durationMs)).toBeLessThanOrEqual(1_000 / 12);
        } finally { await runtime.dispose(); }
    });

    it('preserves the stored film and its final paint when Stop finds the FFmpeg reader stalled', async () => {
        const binary = await resolveFfmpegStaticBinaryPath();
        if (!binary) throw new Error('A usable packaged ffmpeg is required for the container timing contract.');
        const pictures = await Promise.all(['red', 'green', 'blue'].map(async color => {
            const { stdout } = await runFfmpeg(binary, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=16x16`,
                '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'], { encoding: 'buffer' });
            return stdout;
        }));

        async function record(binary: string, stalled: boolean) {
            const resumeReader = createDeferred<void>();
            const sourceStopping = createDeferred<void>();
            let holdReader = false;
            let input!: Writable;
            const runtime = await setup({
                realEncoder: true,
                beforeCaptureStop: async () => { sourceStopping.resolve(); },
                spawnRealEncoder: (executable, args, options) => {
                    const child = spawn(executable, args, options);
                    const sink = child.stdin;
                    if (!sink) throw new Error('Expected an FFmpeg input pipe.');
                    // Keep the first repeated picture in flight until the test releases the reader.
                    input = new Writable({
                        highWaterMark: 1,
                        write(chunk, _encoding, callback) {
                            if (holdReader) void resumeReader.promise.then(() => sink.write(chunk, callback));
                            else sink.write(chunk, callback);
                        },
                        final(callback) { sink.end(callback); },
                    });
                    sink.on('error', error => input.destroy(error));
                    return Object.assign(child, { stdin: input });
                },
            });
            try {
                const recordingId = await startRecording(runtime);
                runtime.frame(pictures[0]);
                await once(input, 'drain');
                holdReader = stalled;
                runtime.setNow(11_000);
                runtime.frame(pictures[1]);
                if (!stalled) await once(input, 'drain');
                runtime.setNow(11_100);
                runtime.frame(pictures[2]);
                runtime.setNow(12_000);
                const stopping = runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
                await sourceStopping.promise;
                await new Promise<void>(resolve => setImmediate(resolve));
                const queuedBytes = input.writableLength;
                if (stalled) expect(input.writableNeedDrain).toBe(true);
                holdReader = false;
                resumeReader.resolve();
                const stopped = recordingResult(await stopping);
                expect(stopped.durationMs).toBe(11_000);
                expect(stopped.frameCount).toBe(3);
                const path = join(runtime.directory, 'stalled-recording.mp4');
                await writeFile(path, await runtime.readAttachedMedia(stopped.mediaRef.mediaId));
                const { stdout, stderr } = await runFfmpeg(binary, ['-hide_banner', '-i', path,
                    '-vf', 'scale=1:1,format=rgb24,showinfo', '-fps_mode', 'passthrough',
                    '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer' });
                const log = stderr.toString();
                const timestamps = [...log.matchAll(/pts_time:\s*([\d.]+)/gu)].map(match => Number(match[1]));
                const rgb = Array.from({ length: stdout.length / 3 }, (_, slot) => {
                    const [r, g, b] = stdout.subarray(slot * 3, slot * 3 + 3);
                    return r! > g! && r! > b! ? 'red' : g! > b! ? 'green' : 'blue';
                });
                const changes = rgb.flatMap((color, slot) => rgb[slot - 1] === color ? [] : [[color, timestamps[slot]]]);
                return { queuedBytes, film: { duration: /Duration: ([\d:.]+)/u.exec(log)?.[1], frames: rgb.length, changes, final: rgb.at(-1) } };
            } finally {
                resumeReader.resolve();
                await runtime.dispose();
            }
        }

        const unstalled = await record(binary, false);
        const stalled = await record(binary, true);
        console.info('FFmpeg input and decoded film', JSON.stringify({ unstalled, stalled }));
        expect(unstalled.film).toEqual({ duration: '00:00:11.00', frames: 132, changes: [['red', 0], ['green', 10], ['blue', 10.0833]], final: 'blue' });
        expect(stalled.film).toEqual(unstalled.film);
        expect(stalled.queuedBytes).toBe(pictures[0]!.length);
    });

    it('names the missing encoder before capture and observes repair on the next admitted Start', async () => {
        let available = false;
        const runtime = await setup({ encoderAvailable: () => available });
        try {
            expect(await runtime.execute('browser.recording.start', start)).toMatchObject({ ok: true, result: {
                status: 'unavailable', reason: { code: 'encoder_unavailable' },
            } });
            expect(runtime.commands).toEqual([]);
            // Listed like every other capture that could not begin, and never as a running one.
            expect(await runtime.execute('browser.recording.listForView', { browserSessionId: 'session', viewId: 'view' })).toMatchObject({
                ok: true, result: [{ status: 'failed', outcomeReason: 'capture_unavailable', byteSize: 0 }],
            });
            available = true;
            const next = { ...start, recordingId: 'browser_recording_view_0_2000' };
            expect(await runtime.execute('browser.recording.start', next)).toMatchObject({ ok: true, result: { status: 'started' } });
            runtime.frame();
            expect(await runtime.execute('browser.recording.stop', {
                recordingId: next.recordingId, navigationGenerationEnd: 0,
            })).toMatchObject({ ok: true, result: { status: 'finalized' } });
        } finally { await runtime.dispose(); }
    });

    it.each([false, true])('stores an admitted large frame, including during startup=%s, and exposes terminal status/list', async startupFrame => {
        const runtime = await setup({ startupFrame });
        try {
            const recordingId = await startRecording(runtime);
            if (!startupFrame) runtime.frame();
            // A busy pipe is allowed to drain; incoming frames do not create another queue.
            runtime.frame();
            await new Promise<void>(resolve => setImmediate(resolve));
            // Fresh page changes reach the same encoder after the pipe drains.
            runtime.setNow(1_500);
            runtime.frame(Buffer.alloc(256 * 1024, 2));
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(2_000);
            const stopped = await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                frameCount: 2, mediaRef: { refKind: 'sessionMedia', mediaKind: 'video' },
            } } });
            const stored = recordingResult(stopped);
            expect(runtime.encoded[0]?.subarray(mp4HeaderFixture.length)).toEqual(Buffer.concat([Buffer.alloc(24, 1), Buffer.alloc(24, 2)]));
            expect(await runtime.readAttachedMedia(stored.mediaRef.mediaId)).toEqual(runtime.encoded[0]);
            expect(await runtime.execute('browser.recording.status', { recordingId })).toMatchObject({ ok: true, result: stored });
            expect(await runtime.execute('browser.recording.listForView', { browserSessionId: 'session', viewId: 'view' })).toMatchObject({ ok: true, result: [stored] });
            expect(await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 })).toEqual(stopped);
            expect(runtime.commands.filter(command => command === 'Page.startScreencast')).toHaveLength(1);
        } finally { await runtime.dispose(); }
    });

    it('records beyond the old duration and byte defaults when no caps are configured', async () => {
        const runtime = await setup({ encodedBytes: 16_000_001 });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(32_000);
            runtime.frame();
            runtime.setNow(33_000);
            const result = await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            expect(result).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                durationMs: 32_000, byteSize: 16_000_001, frameCount: 2,
            } } });
            const stopped = recordingResult(result);
            expect(stopped).toMatchObject({ durationMs: 32_000, byteSize: 16_000_001, frameCount: 2 });
            expect(stopped.outcomeReason).toBe('user_stopped');
            expect(stopped).not.toHaveProperty('maxDurationMs');
            expect(stopped).not.toHaveProperty('maxBytes');
        } finally { await runtime.dispose(); }
    });

    it('keeps recording until a delayed Stop without a cap outcome', async () => {
        const runtime = await setup();
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            await new Promise<void>(resolve => setImmediate(resolve));
            runtime.setNow(168_000);
            runtime.frame();
            const stopped = await runtime.execute('browser.recording.stop', { recordingId, navigationGenerationEnd: 0 });
            expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                durationMs: 167_000, outcomeReason: 'user_stopped', frameCount: 2, mediaRef: { mediaKind: 'video' },
            } } });
        } finally { await runtime.dispose(); }
    });

    it('refuses start when the capture encoder cannot store a recording', async () => {
        const runtime = await setup({ missingEncoder: true });
        try {
            expect(await runtime.execute('browser.recording.start', start)).toMatchObject({ ok: true, result: {
                status: 'unavailable', reason: { code: 'encoder_unavailable' },
            } });
            expect(runtime.commands).toEqual([]);
        } finally { await runtime.dispose(); }
    });

    it('exposes a capture failure through IPC and retains that terminal cause on retry, status and list', async () => {
        const runtime = await setup({ encoderFails: true });
        try {
            const recordingId = await startRecording(runtime);
            runtime.frame();
            runtime.setNow(2_000);
            const input = { recordingId, navigationGenerationEnd: 0 };
            const stopped = await runtime.execute('browser.recording.stop', input);
            expect(stopped).toMatchObject({ ok: true, result: { status: 'failed', reason: 'capture_failed' } });
            expect(await runtime.execute('browser.recording.stop', input)).toEqual(stopped);
            expect(await runtime.execute('browser.recording.status', { recordingId })).toMatchObject({ ok: true, result: {
                status: 'failed', outcomeReason: 'capture_failed',
            } });
            expect(await runtime.execute('browser.recording.listForView', { browserSessionId: 'session', viewId: 'view' })).toMatchObject({ ok: true, result: [{
                status: 'failed', outcomeReason: 'capture_failed',
            }] });
        } finally { await runtime.dispose(); }
    });
});

function recordingResult(result: ActionExecuteResult) {
    if (!result.ok) throw new Error('Expected successful recording Action');
    // The public Action schema is the strict consumer of the actual persisted result.
    const parsed = DaemonBrowserRecordingStopResultV1Schema.parse(result.result);
    if (parsed.status !== 'finalized' || !parsed.recording.mediaRef) throw new Error('Expected stored recording');
    return { ...parsed.recording, mediaRef: parsed.recording.mediaRef };
}
