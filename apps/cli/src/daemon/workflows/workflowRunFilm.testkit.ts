import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { createBrowserRecordingDaemonService } from '../browser/recording/service';
import { createBrowserSidecarCdpControlAdapter } from '../browser/sidecar/controlAdapter';
import { RECORDING_VIDEO_MIME_TYPE } from '../recording/ffmpegStreamEncoder';
import { workflowBrowserSessionId } from './workflowBrowserPreparation';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { publishWorkflowTestFilm } from './workflowRunFilms';

/** Chromium and its encoder are the external boundaries; Recorder and the Home transport run in full. */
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
    const directory = await mkdtemp(join(tmpdir(), 'happier-run-film-'));
    const path = join(directory, 'film.mp4');
    const storage = createWorkflowRunStorageClient(input);
    let startUpload!: () => void;
    // The test's result never waits for the upload, only for the finished recording.
    const runSettled = new Promise<void>(resolve => { startUpload = resolve; });
    const recorder = createBrowserRecordingDaemonService({
        captureAdapters: [{
            captureKind: 'cdpScreencast',
            start: async () => ({ status: 'started' }),
            async stop() {
                await writeFile(path, input.bytes);
                return { durationMs: 1000, byteSize: input.bytes.byteLength, frameCount: 12, fps: 12, mimeType: RECORDING_VIDEO_MIME_TYPE,
                    source: { kind: 'local-file', path, mimeType: RECORDING_VIDEO_MIME_TYPE }, cleanup: async () => { await rm(path); } };
            },
            discard: async () => {},
        }],
        mediaWriter: { persistRecording: async () => { throw new Error('Unexpected Session media save'); }, discardRecording: async () => {} },
    });
    try {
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
        broker.registerAdapter(createBrowserSidecarCdpControlAdapter({
            browserSessionId: workflowBrowserSessionId(input.runId, input.accountId), sidecarId: 'sidecar',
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
        let approval: ApprovalRequest | null = null;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
                [BROWSER_VIEW_OPEN_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] },
            } }),
            // Artifact storage and Home currentness are the external approval boundaries in this fixture.
            approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'film-open-approval' }; },
            approvalsGet: async () => approval,
            approvalsUpdate: async ({ request }) => { approval = request; return { ok: true }; },
            isApprovalExecutionOriginCurrent: async () => true,
            runtimeActionExecute: createBrowserDaemonRuntimeActionExecutor({
                control: createBrowserDaemonControlRoutes({ broker }),
                featureGate: { isEnabled: () => true, refresh: async () => {} },
                resolveRunFilmRecorder: () => routes.beginRunFilm,
            }),
        }));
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
                    parentAttempt: 1, crypto: { mode: 'plain' },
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
            blocks: [{
                kind: 'action', id: 'open', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: {
                    kind: { kind: 'literal', value: 'openView' }, platform: { kind: 'literal', value: 'web' },
                    focus: { kind: 'literal', value: false }, engineOverride: { kind: 'literal', value: 'managed' },
                    target: { kind: 'literal', value: { kind: 'externalUrl', targetId: 'website', url: 'https://example.test' } },
                },
            }, {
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
        await recorder.dispose();
        await rm(directory, { recursive: true, force: true });
    }
}
