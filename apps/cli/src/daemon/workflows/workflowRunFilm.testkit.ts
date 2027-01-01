import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { buildActionExecuteResultFromRecordedApprovalExecution, createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '../../../../../packages/tests/src/testkit/actionExecutorBoundary';
import { createBrowserDaemonRuntimeActionExecutor } from '../browser/actions/runtimeActionExecutor';
import { createBrowserDaemonControlBroker } from '../browser/control/broker';
import { createBrowserDaemonControlRoutes } from '../browser/control/routes';
import { createBrowserRecordingRoutes } from '../browser/recording/routes';
import { createBrowserRecordingCdpScreencastCaptureAdapter } from '../browser/recording/adapters/cdpScreencast';
import { createBrowserRecordingDaemonService } from '../browser/recording/service';
import { createBrowserSidecarCdpControlAdapter } from '../browser/sidecar/controlAdapter';
import { resolveFfmpegStaticBinaryPath } from '../runtime/ffmpegStatic';
import { RECORDING_VIDEO_MIME_TYPE } from '../recording/ffmpegStreamEncoder';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { publishWorkflowTestFilm } from './workflowRunFilms';

/** Two seconds each of red, green and blue, encoded like a kept film. */
export async function createColourFilm(path: string): Promise<Buffer | undefined> {
    const binary = await resolveFfmpegStaticBinaryPath();
    if (!binary) return undefined;
    const colours = ['red', 'lime', 'blue'].flatMap(colour => ['-f', 'lavfi', '-i', `color=${colour}:s=64x48:r=12:d=2`]);
    await promisify(execFile)(binary, ['-y', '-loglevel', 'error', ...colours, '-filter_complex', 'concat=n=3', '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', path]);
    return await readFile(path);
}

export async function readPictureColour(picture: Uint8Array): Promise<string> {
    const binary = await resolveFfmpegStaticBinaryPath();
    const directory = await mkdtemp(join(tmpdir(), 'happier-picture-'));
    try {
        const path = join(directory, 'picture.jpg');
        await writeFile(path, picture);
        const { stdout } = await promisify(execFile)(binary!, ['-loglevel', 'error', '-i', path, '-vf', 'scale=1:1',
            '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer' });
        return ['red', 'green', 'blue'][stdout.indexOf(Math.max(...stdout))]!;
    } finally { await rm(directory, { recursive: true, force: true }); }
}

/** Opens a page in the test's own Browser, which its film follows. */
export const openFilmedPage: WorkflowDefinitionV1['blocks'][number] = {
    kind: 'action', id: 'open', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: {
        kind: { kind: 'literal', value: 'openView' }, platform: { kind: 'literal', value: 'web' },
        focus: { kind: 'literal', value: false }, engineOverride: { kind: 'literal', value: 'managed' },
        target: { kind: 'literal', value: { kind: 'externalUrl', targetId: 'website', url: 'https://example.test' } },
    },
};

/** Chromium and its encoder are the external boundaries; the Recorder and its executor run in full. */
export async function createFilmedBrowser(input: Readonly<{
    bytes: Uint8Array;
    /** How long the film had been running when it stopped. */
    stoppedAtOffsetMs?: number;
    beforeEncoderFinish?: () => Promise<void>;
    /** The host's other boundaries, such as its approvals. */
    host?: Parameters<typeof createActionExecutorBoundaryFixture>[0];
}>) {
    const directory = await mkdtemp(join(tmpdir(), 'happier-run-film-'));
    let films = 0;
    const recorder = createBrowserRecordingDaemonService({
        captureAdapters: [createBrowserRecordingCdpScreencastCaptureAdapter({
            transport: { async start({ onFrame }) {
                onFrame({ sessionId: 1, dataBase64: 'AA==', timestampMs: Date.now() });
                return { stop: async () => {} };
            } },
            encoderFactory: async () => ({
                appendFrame() {},
                async finish({ frameCount }) {
                    if (frameCount !== 1) throw new Error('Expected the Browser frame to reach the encoder');
                    await input.beforeEncoderFinish?.();
                    const path = join(directory, `film-${films++}.mp4`);
                    await writeFile(path, input.bytes);
                    return { byteSize: input.bytes.byteLength,
                        ...(input.stoppedAtOffsetMs === undefined ? {} : { playbackClock: { originMs: Date.now() - input.stoppedAtOffsetMs, lastOffsetMs: 6000 } }),
                        source: { kind: 'local-file', path, mimeType: RECORDING_VIDEO_MIME_TYPE }, cleanup: async () => { await rm(path); } };
                },
                discard: async () => {},
            }),
        })],
        mediaWriter: { persistRecording: async () => { throw new Error('Unexpected Session media save'); }, discardRecording: async () => {} },
    });
    const routes = createBrowserRecordingRoutes({ service: recorder, resolveStartContext: () => ({
        browserRecordingEnabled: true,
        recordingCapabilities: {
            enabled: true, attachmentsEnabled: true, available: true, supportedCaptureKinds: ['cdpScreencast'],
            supportedMimeTypes: [RECORDING_VIDEO_MIME_TYPE], supportedAdapterKinds: ['chromiumSidecar'], maxFps: 12, audioSupported: false,
            cursorOverlaySupported: true, actionTimelineChaptersSupported: true,
            supportedRetentionClasses: ['preSend'], disabledReasons: [], policyDeniedReasons: [],
        },
    }) });
    const broker = createBrowserDaemonControlBroker();
    const opened = new Set<string>();
    // Every test opens a Browser of its own.
    const startBrowser = (browserSessionId: string) => broker.registerAdapter(createBrowserSidecarCdpControlAdapter({
        browserSessionId, sidecarId: 'sidecar',
        transport: {
            openPage: async () => ({ targetId: 'page', sessionId: 'page' }),
            async dispatchBrowserCommand() { return { success: true }; },
            async dispatchPageCommand({ method, params }) {
                if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'document', url: 'https://example.test' } } };
                if (method === 'Runtime.evaluate' && params?.expression === 'document.readyState') return { result: { value: 'complete' } };
                return {};
            },
            subscribeCdpEvents: () => () => undefined,
        },
    }));
    const execute = createBrowserDaemonRuntimeActionExecutor({
        control: createBrowserDaemonControlRoutes({ broker }),
        featureGate: { isEnabled: () => true, refresh: async () => {} },
        resolveRunFilmRecorder: () => routes.beginRunFilm,
    });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        ...input.host,
        runtimeActionExecute: async args => {
            const { browserSessionId } = args.input as Readonly<{ browserSessionId?: string }>;
            if (browserSessionId && !opened.has(browserSessionId)) {
                opened.add(browserSessionId);
                startBrowser(browserSessionId);
            }
            return await execute(args);
        },
    }));
    return { directory, executor, finishedFilms: () => films, dispose: async () => {
        await recorder.dispose();
        await rm(directory, { recursive: true, force: true });
    } };
}

/** One failing test whose film goes to the Home through the real transport. */
export async function runFailingTestWithRecorder(input: Readonly<{
    runId: string;
    accountId: string;
    machineId: string;
    bytes: Uint8Array;
    askForOpen: boolean;
    serverHttpBaseUrl: string;
    token: string;
    createPublisherHeader: Parameters<typeof createWorkflowRunStorageClient>[0]['createPublisherHeader'];
}>) {
    let approval: ApprovalRequest | null = null;
    const { directory, executor, dispose } = await createFilmedBrowser({ bytes: input.bytes, host: {
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
            [BROWSER_VIEW_OPEN_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] },
        } }),
        // Artifact storage and Home currentness are the external approval boundaries in this fixture.
        approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'film-open-approval' }; },
        approvalsGet: async () => approval,
        approvalsUpdate: async ({ request }) => { approval = request; return { ok: true }; },
        isApprovalExecutionOriginCurrent: async () => true,
    } });
    const storage = createWorkflowRunStorageClient(input);
    let startUpload!: () => void;
    // The test's result never waits for the upload, only for the finished recording.
    const runSettled = new Promise<void>(resolve => { startUpload = resolve; });
    try {
        const store = createInMemoryWorkflowCoordinatorStore();
        let publication: Promise<void> | undefined;
        const coordinator = createTestWorkflowCoordinator({
            store, browserAccountId: input.accountId, rootInvocationRecordId: input.runId,
            action: { executor, buildContext: async ({ runId, authorization }) => ({
                surface: 'agent', authority: 'account_automation', bypassApprovals: !input.askForOpen,
                serverId: 'home', runtimeAccountId: input.accountId, defaultSessionMachineId: input.machineId,
                actionCaller: { kind: 'workflowRun', runId, authorization, authenticatedStarterV1: {
                    requestRef: 'film-manual-start', requester: { serverId: 'home', accountId: input.accountId },
                } },
            }),
                async observeApproval({ artifactId }) {
                    const open = store.list().find(row => row.blockId === 'open');
                    if (!input.askForOpen || open?.lifecycle !== 'waiting_for_approval') throw new Error('Expected the browser Open to Ask');
                    const decision = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
                        { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: input.accountId });
                    if (!decision.ok || !approval) throw new Error(`Open approval failed: ${JSON.stringify(decision)}`);
                    const result = buildActionExecuteResultFromRecordedApprovalExecution(approval);
                    if (!result?.ok) throw new Error(`Open replay failed: ${JSON.stringify(result)}`);
                    return result;
                },
                observeRun: async () => { throw new Error('A browser check does not launch a Run'); } },
            async executeStep(params) {
                await params.beforeInputAdmission();
                return { kind: 'failed', code: 'test_failed' };
            },
            resolveWorkspace: async () => ({ ok: true, workspace: { machineId: input.machineId, directory, checkoutRootPath: directory } }),
            publishTestFilm(params) {
                publication = publishWorkflowTestFilm({ ...params, runId: input.runId, accountId: input.accountId,
                    parentAttempt: 1, crypto: { mode: 'plain' }, executeStorage: storage.execute,
                    writeFilm: async (target, upload, bytes) => {
                        if (upload.file) await runSettled;
                        return storage.writeFilm(target, upload, bytes);
                    } });
                return publication;
            },
        });
        const definition: WorkflowDefinitionV1 = {
            version: 1, purpose: 'test', inputs: [],
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            blocks: [openFilmedPage, {
                kind: 'step', id: 'check', input: [], result: { kind: 'text' },
                document: { text: 'check', references: [], attachments: [] },
            }],
        };
        const result = await coordinator.run({ runId: input.runId, definition, inputs: {}, executionTarget: { kind: 'session' },
            authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } });
        startUpload();
        await publication;
        return { result, records: store.list() };
    } finally {
        startUpload();
        await dispose();
    }
}
