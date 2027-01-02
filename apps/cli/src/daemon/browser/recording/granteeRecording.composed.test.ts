import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { createActionExecutor, createPlainSessionOwnerMetadataEnvelopeV1, FeaturesResponseSchema,
    type ActionId, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol';
import { BROWSER_RECORDING_ACTION_IDS_V1 as RECORDING } from '@happier-dev/protocol/actions/recordingActionIds';
import { demuxMachineLiveStreamAvccPayload } from '@happier-dev/protocol/machines/peer/mediation/stream/codecsV1';
import { ReviewTryItReportV1Schema } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';
import { collectReviewTryItViews, joinReviewTryItReport, type ReadReviewTryItViewFacts } from '@/daemon/workflows/reviewTryItReport';
import { BrowserCommandDispatchResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createDaemonSessionMutationCustody } from '@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonRuntimeActionExecutor } from '@/daemon/runtimeActionExecutor';
import { createBrowserRoutePublication } from '../control/routePublication';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createProductBrowserSidecarControlAdapterFactory } from '../sidecar/productSource';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from '../sidecar/launchOwner';
import type { BrowserSidecarCdpEventSubscriber } from '../sidecar/controlAdapter';
import type { BrowserDaemonControlRoutes } from '../control/routes';
import type { BrowserRecordingDaemonRuntime } from './runtime';
import { createFfmpegBrowserRecordingStreamFrameEncoderFactory } from '../../recording/ffmpegStreamEncoder';
import { simulatorCaptureStreamFamilyV1 } from '@happier-dev/protocol/devices/simulator/v1';
import { createAndroidScrcpyAvccConverter } from '@/daemon/devices/simulator/android/stream';
import { createSimulatorFrameProducerCaptureAdapter } from '@/daemon/devices/simulator/capture/adapter';
import { createMachineLiveStreamCaptureRegistry } from '@/daemon/peer/mediation/stream/captureRegistry';
import { resolveFfmpegStaticBinaryPath } from '@/daemon/runtime/ffmpegStatic';
import { mp4HeaderFixture, writeH264EncoderProbeFixture } from '@/daemon/recording/h264Encoder.testkit';

vi.mock('node:child_process', async importOriginal => {
  const { stubH264EncoderProbe } = await import('@/daemon/recording/h264Encoder.testkit');
  return stubH264EncoderProbe(await importOriginal<typeof import('node:child_process')>());
});

const environment = vi.hoisted(() => ({ home: '' }));
vi.mock('@/configuration', async importOriginal => {
    const actual = await importOriginal<typeof import('@/configuration')>();
    return { ...actual, configuration: new Proxy(actual.configuration, { get(target, key, receiver) {
        if (environment.home && key === 'happyHomeDir') return environment.home;
        if (environment.home && key === 'activeServerDir') return join(environment.home, 'server');
        if (environment.home && key === 'logsDir') return join(environment.home, 'logs');
        return Reflect.get(target, key, receiver);
    } }) };
});

it.for([
    { account: 'owner', surface: 'ui', explicitTarget: true },
    { account: 'grantee', surface: 'ui', explicitTarget: true },
    { account: 'owner', surface: 'agent', explicitTarget: false },
    { account: 'owner', surface: 'ui', explicitTarget: true, lateChromium: true },
    { account: 'owner', surface: 'ui', explicitTarget: true, reported: true },
    { account: 'owner', surface: 'ui', explicitTarget: true, simulator: 'stop' },
    { account: 'owner', surface: 'ui', explicitTarget: true, simulator: 'device close' },
    { account: 'owner', surface: 'ui', explicitTarget: true, simulator: 'session stop' },
] as const)('finalizes $account frames from $surface into their own Session ($simulator, install Chromium: $lateChromium)', async (scenario, { skip }) => {
    const { account, surface, explicitTarget } = scenario;
    const simulator = 'simulator' in scenario ? scenario.simulator : null;
    const lateChromium = 'lateChromium' in scenario;
    let chromiumInstalled = !lateChromium;
    const run = promisify(execFile);
    const ffmpeg = simulator ? await resolveFfmpegStaticBinaryPath() ?? '/usr/bin/ffmpeg' : null;
    if (ffmpeg && !(await run(ffmpeg, ['-version']).then(() => true, () => false))) {
        return skip(true, 'FFmpeg is required for playback verification');
    }
    const encoded = ffmpeg && (await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=32x32:r=12',
        '-frames:v', '8', '-c:v', 'libx264', '-tune', 'zerolatency', '-f', 'h264', 'pipe:1'], { encoding: 'buffer' })).stdout;
    const chunks = encoded ? createAndroidScrcpyAvccConverter({ maxBufferedBytes: encoded.length }).push(encoded).chunks : [];
    if (simulator) expect(chunks.flatMap(frame => demuxMachineLiveStreamAvccPayload(frame.payload).chunks.map(chunk => chunk.type)))
        .toEqual(expect.arrayContaining(['description', 'keyframe', 'delta']));
    const root = await mkdtemp(join(tmpdir(), 'recording-grantee-'));
    environment.home = root;
    const sessionId = `${account}-recording-session`;
    const browserSessionId = lateChromium ? `${sessionId}-chromium` : sessionId;
    const token = `${account}-fixture`;
    const nativePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
    const metadata = createTestMetadata({ path: root, machineId: 'machine' });
    const sessionFor = (id: string) => ({ ...createSessionNotificationContextFixture(id), encryptionMode: 'plain',
        metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: metadata }) });
    const readSessionAccountId = (id: string) => id === sessionId || id === browserSessionId ? account : null;
    const reads: string[] = [];
    const messages: { token: string; body: Record<string, unknown> }[] = [];
    const server = createServer(async (request, response) => {
        const bearer = request.headers.authorization ?? '';
        response.setHeader('Content-Type', 'application/json');
        if (request.url?.startsWith('/v2/sessions/')) {
            reads.push(bearer);
            const requestedSessionId = request.url.split('/')[3]!.split('?')[0]!;
            if (bearer !== `Bearer ${token}` || !readSessionAccountId(requestedSessionId)) {
                response.statusCode = 404; response.end(JSON.stringify({ error: 'Session not found' })); return;
            }
            if (request.method === 'POST') {
                const chunks: Buffer[] = [];
                for await (const chunk of request) chunks.push(Buffer.from(chunk));
                const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
                messages.push({ token: bearer, body });
                response.end(JSON.stringify({ didWrite: true, message: { id: 'message', seq: 1,
                    localId: body.localId, content: body.content, createdAt: 1, updatedAt: 1 } }));
            } else response.end(JSON.stringify({ session: sessionFor(requestedSessionId) }));
        } else if (request.url?.includes('encryption/currentness')) {
            response.end(JSON.stringify({ mode: 'plain', version: 1, updatedAt: 0,
                signingKeyFingerprint: null, contentKeyFingerprint: null }));
        } else response.end(JSON.stringify({ mode: 'plain', updatedAt: 0 }));
    });
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture did not bind');
    const serverBaseUrl = `http://127.0.0.1:${address.port}`;
    const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
    let frameCount = 0;
    const profiles = createBrowserProfileStore({ storageRootDirectory: root,
        partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    const factory = createProductBrowserSidecarControlAdapterFactory({ profileStore: profiles, readSessionAccountId,
        resolveManagedCandidate: async () => chromiumInstalled ? ({ source: 'managedBrowserPackage', executablePath: '/fixture/chrome',
            discoveryKind: 'managedRuntime', available: true, provenance: { origin: 'managed_package',
                pinnedVersion: '127.0.6533.88', channel: 'stable', integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' } }) : null,
        createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...input,
            // Genuine OS/process and CDP boundaries; profile selection, namespacing and recording stay real.
            spawnProcess: () => {
                const child = new EventEmitter(); const stderr = new PassThrough();
                return Object.assign(child, { pid: 4242, stderr,
                    stdio: [null, null, stderr, new PassThrough(), new PassThrough()],
                    kill: () => { child.emit('exit', 0, 'SIGTERM'); return true; } });
            },
            connectTransport: async () => ({ transport: {
                openPage: async () => ({ targetId: 'target', sessionId: 'cdp' }),
                dispatchBrowserCommand: async (command: Readonly<{ method: string }>) =>
                command.method === 'Browser.close' ? Promise.reject(new Error('fixture_refused')) : { success: true },
                subscribeCdpEvents: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
                dispatchPageCommand: async command => {
                    if (command.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
                    if (command.method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'overlay' };
                    if (command.method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
                    if (command.method === 'Page.startScreencast') for (const listener of listeners) listener({
                        method: 'Page.screencastFrame', sessionId: 'cdp', params: { sessionId: 1,
                            data: Buffer.from('fixture-jpeg').toString('base64') } });
                    return {};
                },
            } }),
        }),
    });
    const binary = await writeH264EncoderProbeFixture(root);
    const encoder = createFfmpegBrowserRecordingStreamFrameEncoderFactory({ workingDirectory: root,
        resolveFfmpegBinaryPath: async () => binary, spawnFfmpeg: (_binary, args) => {
            const child = new EventEmitter();
            const stdin = new Writable({ write(_bytes, _encoding, done) { frameCount++; done(); },
                final(done) { void writeFile(args.at(-1)!, mp4HeaderFixture)
                    .then(() => { done(); child.emit('close', 0, null); }, done); } });
            queueMicrotask(() => child.emit('spawn'));
            return Object.assign(child, { stdin, kill: () => { child.emit('close', null, 'SIGKILL'); return true; } });
        } });
    const sourceId = 'android-emulator-test';
    const streamFamily = simulatorCaptureStreamFamilyV1(sourceId)!;
    const captureRegistry = createMachineLiveStreamCaptureRegistry();
    let loseDevice: () => void = () => { throw new Error('device was not started'); };
    if (simulator) captureRegistry.register({
        sourceId, streamFamily,
        capabilities: { v: 1, sourceId, sourceKind: 'simulator', supportedCodecs: ['h264.avcc'], maxFramesPerSecond: 30,
            inputMode: 'none', sidebands: [], health: { status: 'available' } },
        adapter: createSimulatorFrameProducerCaptureAdapter({ sourceId, sourceCodecs: ['h264.avcc'],
            producer: { async start(input) {
                const startedAtMs = Date.now();
                chunks.forEach((chunk, index) => input.emitFrame({
                    codecId: 'h264.avcc', payload: chunk.payload, keyframe: chunk.keyframe,
                    timestampMs: startedAtMs + Math.round(index * 1000 / 12),
                }));
                loseDevice = () => input.fail('android_scrcpy_raw_stream_ended');
                return { stop: async () => {} };
            } },
        }),
    });
    let recording: BrowserRecordingDaemonRuntime | null = null;
    let control: BrowserDaemonControlRoutes | null = null;
    let readTryItView: ReadReviewTryItViewFacts | null = null;
    let readRecordingRoutes: (() => BrowserRecordingDaemonRuntime['routes'] | null) | null = null;
    const ownerCustody = createDaemonSessionMutationCustody({ credentials: { token: 'owner-fixture', encryption: null } });
    const features = FeaturesResponseSchema.parse({ features: { browser: { enabled: true,
        viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true },
        recording: { enabled: true, attachments: { enabled: true } } } } });
    const createPublication = () => createBrowserRoutePublication({ params: {
        machineId: 'machine', credentials: { token: 'owner-fixture', encryption: null }, serverBaseUrl,
        currentMachineHost: metadata.host, currentMachineHomeDir: metadata.homeDir,
        processEnv: {}, getApiMachineForSessions: () => null, browserSidecarControlAdapterFactory: factory,
        browserRecordingStreamFrameEncoderFactory: ffmpeg ? createFfmpegBrowserRecordingStreamFrameEncoderFactory({
            workingDirectory: root, resolveFfmpegBinaryPath: async () => ffmpeg,
        }) : encoder,
        liveStreamCaptureRegistry: captureRegistry,
        ...(lateChromium ? { desktopBrowserRecordingNativeViewCaptureInvoke: async ({ outputPath }) => {
            const path = join(root, outputPath);
            await writeFile(path, nativePng);
            return { ok: true, frame: { path, mimeType: 'image/png', width: 1, height: 1, sizeBytes: nativePng.length } };
        } } : {}),
        daemonSessionMutationCustody: ownerCustody,
        onBrowserControlRoutesReady: value => { control = value; },
        onBrowserRecordingRuntimeReady: value => { recording = value; },
        onReviewTryItViewReaderReady: value => { readTryItView = value; },
    }, readSessionAccountId, runtimeActionRouteProviderTarget: {
        setBrowserRecordingRoutesProvider: provider => { readRecordingRoutes = provider; },
    }, setGuardBrowserResourceOwner: () => {},
        shutdownSignal: new AbortController().signal, resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    let publication = createPublication();
    let retained = 0;
    // Admitted host-private ingress fixture, never caller-authored Action input or mocked domain logic.
    const authorization = { binding: { accountId: account }, requesterAccountProjection: { [requesterActionContext]: {
        credentials: { token, encryption: null }, serverHttpBaseUrl: serverBaseUrl,
        savedSecretOperationContext: { machineAdmission: { actorAccountId: account, custodianAccountId: 'owner', role: 'use' } },
        retain: () => { retained++; return async () => { retained--; }; },
    } } } as unknown as ExternalActionExecutionAuthorizationV1;
    const dispatch = createDaemonRuntimeActionExecutor({ env: {}, resolveRouteOwners: () => ({
        browserControl: control, browserRecording: readRecordingRoutes?.(),
    }), resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    const executor = createActionExecutor({ runtimeActionExecute: args => dispatch({ ...args, context: {
        ...args.context, ...(account === 'grantee' ? { externalActionExecutionAuthorization: authorization } : {}),
    } }) });
    const invoke = (id: ActionId, input: unknown, defaultSessionId = sessionId) => runWithServerHttpBaseUrl(serverBaseUrl, () => executor.execute(id, input, {
        authority: surface === 'agent' ? 'account_automation' : 'present_user', surface, defaultSessionId, bypassApprovals: true,
    }));
    try {
        await publication.refreshBrowserRouteOwners();
        if (simulator) {
            const start = { browserSessionId: sessionId, viewId: sourceId, profileId: sourceId,
                targetKind: 'simulatorPreview', adapterKind: 'simulatorPreview', renderEngineKind: 'streamedSurface',
                captureKind: 'streamFrameCapture', fidelity: 'streamFrame', navigationGeneration: 0,
                mimeType: 'video/mp4', retentionClass: 'preSend', recordingId: 'simulator-recording',
                mediaTarget: { sessionId, messageLocalId: 'simulator-recording' },
                captureSource: { kind: 'machineLiveStream', streamFamily, sourceId },
            };
            const outsider = createActionExecutor({ runtimeActionExecute: args => dispatch({ ...args, context: {
                ...args.context, machineAdmission: { actorAccountId: 'outsider', custodianAccountId: 'owner', machineId: 'machine',
                    installationId: 'installation', role: 'use', encryptionMode: 'plain' },
            } }) });
            const refused = await runWithServerHttpBaseUrl(serverBaseUrl, () => outsider.execute(RECORDING.start, start, {
                authority: 'present_user', surface: 'ui', defaultSessionId: sessionId, bypassApprovals: true,
            }));
            expect(refused).toMatchObject({ ok: false, errorCode: 'profile_policy_denied' });
            expect(messages).toHaveLength(0);
            expect(await invoke(RECORDING.start, start)).toMatchObject({ ok: true, result: { status: 'started' } });
            if (simulator === 'session stop') {
                await publication.endSimulatorRecordingsForStoppedSession('another-session');
                expect(await invoke(RECORDING.status, { recordingId: start.recordingId }))
                    .toMatchObject({ ok: true, result: { status: 'recording' } });
                await runWithServerHttpBaseUrl(serverBaseUrl, () => publication.endSimulatorRecordingsForStoppedSession(sessionId));
                expect(await invoke(RECORDING.status, { recordingId: start.recordingId }))
                    .toMatchObject({ ok: true, result: { status: 'finalized', outcomeReason: 'session_closed', mediaRef: { mediaKind: 'video' } } });
                expect(messages).toHaveLength(1);
            } else if (simulator === 'device close') {
                runWithServerHttpBaseUrl(serverBaseUrl, loseDevice);
            } else {
                expect(await invoke(RECORDING.stop, { recordingId: start.recordingId, navigationGenerationEnd: 0 }))
                    .toMatchObject({ ok: true, result: { status: 'finalized' } });
            }
            await vi.waitFor(() => expect(messages).toHaveLength(1));
            const list = await invoke(RECORDING.list, { browserSessionId: sessionId, viewId: sourceId });
            expect(list).toMatchObject({ ok: true, result: [{ status: 'finalized', mediaRef: { mediaKind: 'video' } }] });
            const files = await import('node:fs/promises').then(fs => fs.readdir(root, { recursive: true }));
            const clip = files.find(file => String(file).endsWith('.mp4'));
            if (!clip || !ffmpeg) throw new Error('Session MP4 was not saved');
            const playback = await run(ffmpeg, ['-v', 'error', '-xerror', '-i', resolve(root, String(clip)),
                '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer' });
            expect(playback.stdout.length).toBe(chunks.filter(chunk => chunk.type !== 'description').length * 32 * 32 * 3);
            return;
        }
        const nativeRecordingId = 'before-chromium';
        if (lateChromium) {
            const native = await invoke(RECORDING.start, {
                browserSessionId: sessionId, viewId: 'native-view', profileId: 'native-profile', targetKind: 'externalUrl',
                adapterKind: 'externalUrl', renderEngineKind: 'desktopWebView', captureKind: 'nativeViewCapture',
                fidelity: 'nativeCallback', navigationGeneration: 0, mimeType: 'image/png', retentionClass: 'preSend',
                recordingId: nativeRecordingId, mediaTarget: { sessionId, messageLocalId: 'native-message' },
            });
            expect(native).toMatchObject({ ok: true, result: { status: 'started' } });
            chromiumInstalled = true;
            await publication.refreshBrowserRouteOwners();
        }
        const round = { reviewId: 'review', roundOrdinal: 1 };
        const reviewerId = 'qa';
        const invocationRecordId = 'exploration';
        const targetId = 'desktop';
        const viewId = 'reported' in scenario ? reviewTryItViewIdV1(round, reviewerId, targetId, invocationRecordId) : 'view';
        const opened = await invoke('browser.view.open', { kind: 'openView', commandId: 'open', browserSessionId,
            viewId, platform: 'web', target: { kind: 'externalUrl', targetId: 'fixture', url: 'https://example.test' } }, browserSessionId);
        expect(opened).toMatchObject({ ok: true, result: { status: 'dispatched' } });
        if (!opened.ok) throw new Error('Browser open refused');
        const openResult = BrowserCommandDispatchResultV1Schema.parse(opened.result);
        if (openResult.status !== 'dispatched') throw new Error('Browser open unavailable');
        const profileId = openResult.events.find(event => event.kind === 'sessionCreated')?.profileId;
        if (!profileId) throw new Error('Browser open did not publish its profile');
        const startRequest = { browserSessionId, viewId,
            profileId, targetKind: 'externalUrl', adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface',
            captureKind: 'cdpScreencast', fidelity: 'cdp', navigationGeneration: 0, mimeType: 'video/mp4', retentionClass: 'preSend',
            recordingId: 'recording', ...(explicitTarget ? { mediaTarget: { sessionId: browserSessionId, messageLocalId: 'recording-message' } } : {}) };
        const started = await invoke('browser.recording.start', startRequest, browserSessionId);
        expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { status: 'started' } });
        await new Promise<void>(ready => setImmediate(ready));
        expect(frameCount).toBeGreaterThan(0);
        const retainedWhileRecording = retained;
        if ('reported' in scenario) {
            const again = async (recordingId: string) => expect(await invoke(RECORDING.start, { ...startRequest, recordingId,
                mediaTarget: { sessionId: browserSessionId, messageLocalId: recordingId } })).toMatchObject({ ok: true, result: { status: 'started' } });
            const read = (readTryItView as ReadReviewTryItViewFacts | null)!;
            expect((await read({ browserSessionId, viewId })).recordings).toMatchObject([
                { recordingId: 'recording', coverage: 'unavailable' },
            ]);
            const tryItInput = { app: { url: 'https://example.test' }, targets: [{ targetId, kind: 'browser' as const }], exploreApp: true as const };
            const views = await runWithServerHttpBaseUrl(serverBaseUrl, () => collectReviewTryItViews({
                round, reviewerId, invocationRecordId, sessionId: browserSessionId, tryIt: tryItInput, read,
            }));
            expect(views.get(targetId)?.recordings).toMatchObject([
                { recordingId: 'recording', coverage: 'partial', sessionId: browserSessionId, mediaRef: { mediaKind: 'video' } },
            ]);
            expect(messages.map(message => message.body.localId)).toEqual(['recording-message']);
            await again('stopped');
            expect(await invoke(RECORDING.stop, { recordingId: 'stopped', navigationGenerationEnd: 0 })).toMatchObject({ ok: true, result: { status: 'finalized' } });
            await again('unsaved');
            // The Session's folder no longer takes files.
            const uploads = join(root, '.happier', 'uploads');
            await rm(uploads, { recursive: true, force: true });
            await writeFile(uploads, '');
            expect(await invoke(RECORDING.stop, { recordingId: 'unsaved', navigationGenerationEnd: 0 })).toMatchObject({ ok: true, result: { status: 'failed' } });
            const facts = await read({ browserSessionId, viewId });
            const { tryIt } = joinReviewTryItReport({ round, reviewerId, answer: null,
                tryIt: tryItInput, views: new Map([[targetId, facts]]) });
            expect(ReviewTryItReportV1Schema.parse(tryIt).recordings.map(({ recordingId, coverage, outcomeReason }) => ({ recordingId, coverage, outcomeReason }))).toEqual([
                { recordingId: 'recording', coverage: 'partial', outcomeReason: 'session_closed' },
                { recordingId: 'stopped', coverage: 'complete', outcomeReason: undefined },
                { recordingId: 'unsaved', coverage: 'unavailable', outcomeReason: 'media_persistence_failed' },
            ]);
            return;
        }
        if (lateChromium) {
            const stopped = await invoke(RECORDING.stop, { recordingId: nativeRecordingId, navigationGenerationEnd: 0 });
            expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
                byteSize: nativePng.length, mediaRef: { mediaKind: 'image' },
            } } });
            const files = await import('node:fs/promises').then(fs => fs.readdir(root, { recursive: true }));
            const image = files.find(file => file.endsWith('.png'));
            expect(image).toBeDefined();
            expect(await readFile(resolve(root, String(image)))).toEqual(nativePng);
            expect(messages.map(message => message.body.localId)).toEqual(['native-message']);
        }
        const stopped = await invoke('browser.recording.stop', { recordingId: 'recording', navigationGenerationEnd: 0 }, browserSessionId);
        expect(stopped.ok, stopped.ok ? undefined : stopped.errorCode).toBe(true);
        expect(stopped).toMatchObject({ ok: true, result: { status: 'finalized', recording: {
            frameCount: expect.any(Number), byteSize: mp4HeaderFixture.length, mediaRef: { mediaKind: 'video' } } } });
        if (lateChromium) {
            expect(messages.map(message => message.body.localId)).toEqual(['native-message', 'recording-message']);
            return;
        }
        expect(reads.every(value => value === `Bearer ${token}`)).toBe(true);
        expect(messages).toHaveLength(1); expect(messages[0]?.token).toBe(`Bearer ${token}`);
        expect(messages[0]?.body.localId).toBe(explicitTarget ? 'recording-message' : 'recording');
        expect(messages[0]?.body.content).toMatchObject({ t: 'plain', v: { meta: {
            happier: { payload: { media: [{ mediaKind: 'video', sizeBytes: mp4HeaderFixture.length }] } },
        } } });
        if (account === 'grantee') {
            expect(retainedWhileRecording).toBe(1);
            expect(retained).toBe(0);
        }
        const files = await import('node:fs/promises').then(fs => fs.readdir(root, { recursive: true }));
        const video = files.find(file => String(file).endsWith('.mp4'));
        expect(video).toBeDefined();
        expect(await readFile(resolve(root, String(video)))).toEqual(mp4HeaderFixture);
        if (account === 'owner') {
            expect(await invoke('browser.recording.start', { ...startRequest, recordingId: 'deleting',
                ...(explicitTarget ? { mediaTarget: { sessionId, messageLocalId: 'deleting-message' } } : {}) }))
                .toMatchObject({ ok: true, result: { status: 'started' } });
            await publication.purgeBrowserStorageForSessionDeleted(sessionId);
            const runtime = recording as BrowserRecordingDaemonRuntime | null;
            expect(await runtime?.routes.getRecordingStatus({ recordingId: 'deleting' }))
                .toMatchObject({ status: 'discarded', outcomeReason: 'session_closed' });
            expect(messages).toHaveLength(1);
            const afterDeletion = await import('node:fs/promises').then(fs => fs.readdir(root, { recursive: true }));
            expect(afterDeletion.filter(file => file.endsWith('.mp4'))).toEqual([video]);
        }
        if (account === 'grantee') {
            expect(await invoke('browser.recording.start', { ...startRequest, recordingId: 'retired' }))
                .toMatchObject({ ok: true, result: { status: 'started' } });
            expect(retained).toBe(1);
            publication.retire();
            await publication.dispose();
            expect(retained).toBe(0);
            expect(await invoke(RECORDING.status, { recordingId: 'retired' })).toMatchObject({
                ok: false, errorCode: 'runtime_action_disabled',
                error: 'runtime_action_disabled:browser:browser_recording_route_unavailable',
            });
            publication = createPublication();
            await publication.refreshBrowserRouteOwners();
            const reopened = await invoke('browser.view.open', { kind: 'openView', commandId: 'reopen',
                browserSessionId: sessionId, viewId: 'current-view', platform: 'web',
                target: { kind: 'externalUrl', targetId: 'fixture', url: 'https://example.test' } });
            expect(reopened).toMatchObject({ ok: true, result: { status: 'dispatched' } });
            if (!reopened.ok) throw new Error('Browser reopen refused');
            const reopenResult = BrowserCommandDispatchResultV1Schema.parse(reopened.result);
            if (reopenResult.status !== 'dispatched') throw new Error('Browser reopen unavailable');
            const currentProfileId = reopenResult.events.find(event => event.kind === 'sessionCreated')?.profileId;
            if (!currentProfileId) throw new Error('Browser reopen did not publish its profile');
            const current = await invoke(RECORDING.start, { ...startRequest, viewId: 'current-view',
                profileId: currentProfileId, recordingId: 'current' });
            expect(current, JSON.stringify(current)).toMatchObject({ ok: true, result: { status: 'started' } });
            expect(await invoke(RECORDING.status, { recordingId: 'current' }))
                .toMatchObject({ ok: true, result: { status: 'recording' } });
        }
    } finally {
        await publication.dispose();
        await ownerCustody.close();
        await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
        await rm(root, { recursive: true, force: true });
    }
});
