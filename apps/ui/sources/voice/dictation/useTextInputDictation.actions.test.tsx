import 'fake-indexeddb/auto';
import * as React from 'react';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred, createMachineFixture, createPlainMachineRowFixture, createRootLayoutFeaturesResponse, pressTestInstanceAsync, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { ApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { MachineLiveStreamRelayCapsV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { applyDictationToComposer } from '@/components/sessions/agentInput/applyDictationToComposer';
import { createBrowserAudioRecorderMediaDevices, createBrowserAudioRecorderStream, installBrowserAudioRecorderBoundary } from '@/dev/testkit/harness/browserAudioRecorder';

const recording = vi.hoisted(() => ({ starts: 0, stops: 0 }));
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// Only the external portal renderer is replaced; confirmation and approval stay real.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/utils/web/reactDomCjs', () => ({ requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }) }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/session/words', segments: ['(app)', 'session', '[id]'], params: { id: 'words' },
}).module);
vi.mock('expo-audio', async () => {
    const { loadExpoWebAudioRecorder } = await import('@/dev/testkit/harness/browserAudioRecorder');
    return {
        AudioModule: { AudioRecorderWeb: await loadExpoWebAudioRecorder(), setAudioModeAsync: async () => {} },
        RecordingPresets: { HIGH_QUALITY: { web: { mimeType: 'audio/webm' } } },
    };
});

let restoreRecorderObjectURL: (() => void) | undefined;

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installSessionActionRpcBoundary(request => machineRpc({
    method: request.method.slice(request.method.indexOf(':') + 1), payload: request.params,
}));
const recordingModule = await loadVitestModuleForNodeRequire(
    new URL('../runtime/mic/NativeMicSession.ts', import.meta.url),
    () => import('@/voice/runtime/mic/NativeMicSession'),
);
afterAll(() => recordingModule.dispose());
const { storage } = await import('@/sync/domains/state/storage');
const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { resolveRuntimeFeatureDecision } = await import('@/sync/domains/features/featureDecisionInputs');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { AppPaneProvider, useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
const { CurrentUiContextProvider, useOptionalCurrentUiContextReader, usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { useTextInputDictation } = await import('./useTextInputDictation');
const { useVoiceDictation, voiceDictationController } = await import('./useVoiceDictation');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
let unregister: (() => void) | undefined;
let restoredConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restorePopoverGlobals: (() => void) | undefined;

function ActionPort() {
    const reader = useOptionalCurrentUiContextReader();
    React.useEffect(() => {
        if (!reader) return;
        unregister = registerCurrentUiContextActionPort((surface, hostAction) => createCurrentUiContextVoiceToolPort({
            reader, invocationSurface: surface, hostAction, readProjection: () => null, readNavigationBinding: () => null,
        }));
        return unregister;
    }, [reader]);
    return null;
}

afterEach(async () => {
    await voiceDictationController.cancel();
    restoreRecorderObjectURL?.(); restoreRecorderObjectURL = undefined;
    await restoredConnection?.dispose(); restoredConnection = undefined;
    unregister?.(); unregister = undefined;
    await standardCleanup(); resetRuntimeFetch(); resetServerFeaturesClientForTests(); vi.unstubAllGlobals();
    restorePopoverGlobals?.(); restorePopoverGlobals = undefined;
    machineRpc.mockReset(); recording.starts = 0; recording.stops = 0;
});

describe('mounted field Dictation Actions', () => {
    it('captures only after approval, retries the same recording into editable text without Send, and refuses an unmounted field', async () => {
        const dictatedWords = `editable words ${'😀'.repeat(8_001)}`;
        restorePopoverGlobals = withPopoverWebGlobals();
        await home.reset();
        const serverUrl = 'https://dictation-action.test';
        const serverId = await home.addHome({ name: 'Dictation Home', serverUrl, serverIdentityId: 'dictation-home', accountId: 'alice', currentAccount: true });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'alice' };
        publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 0 });
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'dictation-home' } }, features: {
            voice: { enabled: true, happierVoice: { enabled: false } },
            machines: { enabled: true, liveStream: { ...createRootLayoutFeaturesResponse().features.machines.liveStream, enabled: true, serverRouted: { enabled: true } } },
        } });
        // Synthetic Home deployment input, rather than a reconstructed client policy.
        features.capabilities.machines.liveStream.serverRouted = { disabledReason: null,
            caps: MachineLiveStreamRelayCapsV1Schema.parse({ maxBitrateBps: 64000, maxFramesPerSecond: 50,
                maxFrameBytes: 16000, maxDurationMs: 60000, maxTotalBytes: 1000000,
                maxConcurrentStreamsPerAccount: 2, maxConcurrentStreamsPerSocket: 1, maxConcurrentStreamsPerMachine: 1 }) };
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        home.answer(serverId, '/v1/kv/bulk', { body: { values: [] } });
        restoredConnection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
            credentials: (await TokenStorage.getCredentialsForServerUrl(serverUrl))!,
            request: (url, init) => home.request(url, init) });
        await home.selectHomes([serverId]);
        storage.setState({ settingsScope: scope, profileScope: scope });
        storage.getState().applySettingsForScope(scope, { ...storage.getState().settings, experiments: true,
            featureToggles: { ...storage.getState().settings.featureToggles, voice: true, 'voice.agent': true,
                'execution.runs': true, 'voice.daemonInference': true },
            ...normalizeVoiceSettingsLocalDelta({ voice: voiceSettingsParse({ providerId: 'off', executionMachine: { mode: 'fixed', machineId: 'speech-machine' },
                dictation: { sttBinding: 'explicit', stt: { provider: 'local_neural', localNeural: { execution: 'daemon' } } } }) }, storage.getState().settings),
        }, 1);
        // Account refreshes must serve the same configured STT as the mounted field.
        home.answer(serverId, '/v2/account/settings', { body: {
            content: { t: 'plain', v: storage.getState().settings }, version: 1,
        } });
        const speechMachine = createMachineFixture({ id: 'speech-machine', storageMode: 'plain', active: true, activeAt: Date.now() });
        const speechMachineRow = createPlainMachineRowFixture({ id: speechMachine.id, accountId: 'alice' });
        speechMachine.access = speechMachineRow.access;
        home.answer(serverId, '/v1/machines', { body: [speechMachineRow] });
        home.answer(serverId, `/v1/machines/${speechMachine.id}`, { body: { machine: speechMachineRow } });
        home.answer(serverId, `/v1/machines/${speechMachine.id}/access`, { body: {
            machineId: speechMachine.id, custodian: speechMachineRow.access!.custodian, access: speechMachineRow.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        } });
        await publishMachineInventoryForTest(scope, [speechMachine]);
        expect(storage.getState().settingsScope).toEqual(scope);
        expect(storage.getState().settings.featureToggles.voice).toBe(true);
        expect(await resolveRuntimeFeatureDecision({ featureId: 'voice.daemonInference' })).toMatchObject({ state: 'enabled' });
        const blob = new Blob(['spoken-words'], { type: 'audio/webm' });
        setRuntimeFetch(async (url, init) => String(url) === 'blob:dictation-action'
            ? new Response(blob) : home.request(url, init));
        let permission: 'prompt' | 'granted' = 'prompt';
        let microphoneRefused = false;
        ({ restoreObjectURL: restoreRecorderObjectURL } = installBrowserAudioRecorderBoundary({
            onStart: () => { recording.starts += 1; },
            onStop: () => { recording.stops += 1; },
            uri: 'blob:dictation-action',
        }));
        vi.stubGlobal('navigator', { permissions: { query: async () => ({ state: permission }) },
            mediaDevices: createBrowserAudioRecorderMediaDevices(async () => {
                if (microphoneRefused) throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
                return createBrowserAudioRecorderStream();
            }) });

        let transcriptionFails = true;
        let spokenWords = dictatedWords;
        let pendingTranscription: Promise<void> | undefined;
        machineRpc.mockImplementation(async ({ method }: { method: string }) => {
            if (method.endsWith('upload.init')) return { success: true, uploadId: 'dictation-upload', chunkSizeBytes: 65536 };
            if (method.endsWith('upload.chunk') || method.endsWith('upload.abort')) return { success: true };
            if (method.endsWith('upload.finalize')) return { success: true, uploadId: 'dictation-upload', path: '/tmp/dictation.webm', sizeBytes: blob.size, sha256: 'abc' };
            if (method.endsWith('stt.transcribe')) {
                if (transcriptionFails) throw new Error('speech service unavailable');
                const text = spokenWords;
                await pendingTranscription;
                return { ok: true, requestId: 'dictation-request', text, language: 'en', modelPackId: null };
            }
            throw new Error(`Unexpected Dictation RPC: ${method}`);
        });
        const credentials = (await TokenStorage.getCredentialsForServerUrl(serverUrl))!;
        const pageEntity = { kind: 'workflow', label: 'Mounted Workflow', reference: { scope, draftId: 'mounted-workflow' } };
        function PageContext() {
            const enrichment = React.useMemo(() => ({ entity: pageEntity }), []);
            usePublishCurrentUiContext(enrichment);
            return null;
        }
        const { createSessionBoardDetailsTab } = await import('@/components/sessions/panes/details/sessionDetailsTabBuilders');
        const { useCurrentUiContextLocalCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        let dispatchPane!: ReturnType<typeof useAppPaneContext>['dispatch'];
        let setMenuOpen!: React.Dispatch<React.SetStateAction<boolean>>;
        function OverlayControls() {
            dispatchPane = useAppPaneContext(value => value.dispatch);
            const [menuOpen, setOpen] = React.useState(false);
            setMenuOpen = setOpen;
            useCurrentUiContextLocalCommands(menuOpen ? [{ key: 'beside-menu', title: 'Beside menu',
                invoke: () => ({ ok: true, result: null }) }] : [], { foregroundOverlay: true });
            return null;
        }
        const wrapper = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><ModalProvider><CurrentUiContextProvider><ActionPort />
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    <PageContext /><OverlayControls />{children}
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider></ModalProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>;
        let words = 'draft';
        const field = await renderHook(() => {
            const [enabled, setEnabled] = React.useState(true);
            const [presented, setPresented] = React.useState(true);
            const other = useTextInputDictation({ controlId: 'other-mounted-field', fieldLabel: 'Private notes', enabled: true,
                presented: true, editable: true, transcriptionSessionId: null, onTranscription: () => {} });
            return { ...useTextInputDictation({ controlId: 'mounted-field', fieldLabel: 'Reply to Claude…', enabled,
            presented, editable: true, transcriptionSessionId: null, onTranscription: text => {
                words = applyDictationToComposer({ input: null,
                    state: { text: words, selection: { start: words.length, end: words.length } }, text }).text;
            } }), other, setEnabled, setPresented };
        }, { wrapper });
        const findByTestId = (testID: string, tree = field.tree) => tree.root.findAllByProps({ testID })[0] ?? null;
        let focused: Promise<boolean> | undefined;
        await act(async () => { focused = field.getCurrent().onFocus(); });
        expect(await focused).toBe(true);
        const executor = createDefaultActionExecutor();
        const execute = async (...args: Parameters<typeof executor.execute>) => {
            let result: Awaited<ReturnType<typeof executor.execute>> | undefined;
            await act(async () => { result = await executor.execute(...args); });
            if (!result) throw new Error('Action did not settle');
            return result;
        };
        // The person's own Dictation start is direct (no confirmation); only agent callers need approval.
        const ui = { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: 'alice' };
        const agent = { ...ui, surface: 'agent' as const, authority: 'account_automation' as const,
            actionRequestId: 'dictation-start-request', defaultSessionMachineId: 'speech-machine' } satisfies ActionExecutorContext;
        const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
        const initial = await execute('ui.current_context.read', {}, ui);
        if (!initial.ok) throw new Error('Mounted page context unavailable');
        expect(CurrentUiContextSnapshotV1Schema.parse(initial.result).entity).toEqual(pageEntity);
        const previousStart = CurrentUiContextSnapshotV1Schema.parse(initial.result).commands[0]!.id;
        // Both surfaces leave the field visible, while their commands own the foreground.
        permission = 'granted';
        const renderIndependentField = vi.fn();
        function IndependentDictationField() {
            const { status, failure } = useVoiceDictation('independent-composer');
            renderIndependentField(status, failure);
            return null;
        }
        const independent = await renderScreen(<IndependentDictationField />);
        onTestFinished(independent.unmount);
        renderIndependentField.mockClear();
        for (const beside of ['pane', 'menu'] as const) {
            await act(async () => {
                if (beside === 'menu') setMenuOpen(true);
                else {
                    dispatchPane({ type: 'activateScope', scopeId: 'session:words' });
                    dispatchPane({ type: 'openDetailsTab', scopeId: 'session:words', tab: createSessionBoardDetailsTab(), openAs: 'pinned' });
                }
            });
            const context = await execute('ui.current_context.read', {}, ui);
            expect(context.ok).toBe(true);
            if (beside === 'pane') expect(context).toMatchObject({ result: { navigation: { area: 'workspace' } } });
            else expect(context).toMatchObject({ result: { commands: [expect.objectContaining({ title: 'Beside menu' })] } });
            if (context.ok) expect(CurrentUiContextSnapshotV1Schema.parse(context.result).commands.map(command => command.id)).not.toContain(previousStart);
            await act(async () => { await field.getCurrent().onPress(); });
            expect(voiceDictationController.getSnapshot()).toMatchObject({ sessionId: 'mounted-field', status: 'listening' });
            if (voiceDictationController.getSnapshot().status === 'listening') {
                await act(async () => { await field.getCurrent().onDiscard(); });
            }
            await act(async () => {
                if (beside === 'menu') setMenuOpen(false);
                else dispatchPane({ type: 'closeDetails', scopeId: 'session:words' });
            });
        }
        expect(renderIndependentField).not.toHaveBeenCalled();
        recording.starts = 0; recording.stops = 0;
        permission = 'prompt';
        await act(async () => { focused = field.getCurrent().other.onFocus(); });
        expect(await focused).toBe(true);
        expect(await execute('ui.voice_global.dictation.start', { commandId: previousStart }, ui))
            .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'dictation_field_unmounted' } });
        const otherContext = await execute('ui.current_context.read', {}, ui);
        await act(async () => { field.getCurrent().setEnabled(false); });
        expect(await execute('ui.current_context.read', {}, ui)).toEqual(otherContext);
        await act(async () => { field.getCurrent().setEnabled(true); });
        // Returning to an already-known field must rejoin the one command owner.
        await act(async () => { focused = field.getCurrent().onFocus(); });
        expect(await focused).toBe(true);
        const read = await execute('ui.current_context.read', {}, ui);
        expect(read).toMatchObject({ ok: true, result: { entity: pageEntity } });
        expect(read).toMatchObject({ ok: true, result: { commands: expect.arrayContaining([expect.objectContaining({ title: expect.any(String) })]) } });
        if (!read.ok || !read.result || typeof read.result !== 'object' || !('commands' in read.result)) throw new Error('Dictation commands absent');
        const commands = read.result.commands as readonly { id: string; title: string }[];
        expect(commands).toHaveLength(5);
        const start = commands[0]!.id;
        const finish = commands[1]!.id;
        const retry = commands[4]!.id;
        const consent = await execute('ui.voice_global.dictation.start', { commandId: start }, ui);
        expect(consent, JSON.stringify(consent))
            .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'dictation_consent_required' } });
        expect(recording.starts).toBe(0);
        // A refused microphone is the field's own recovery line with its one action, never a dialog.
        microphoneRefused = true;
        await act(async () => { await field.getCurrent().onPress(); });
        expect(field.getCurrent().notice).toMatchObject({ kind: 'microphone' });
        expect(field.getCurrent().notice?.action).toBeTruthy();
        expect(findByTestId('web-modal-button-0')).toBeNull();
        await act(async () => { field.getCurrent().onDismissNotice(); });
        expect(field.getCurrent().notice).toBeNull();
        microphoneRefused = false;
        // Some browsers never report a granted microphone, so the answer to this press is what counts.
        await act(async () => { await field.getCurrent().onPress(); });
        expect(field.getCurrent().notice).toBeNull();
        expect(voiceDictationController.getSnapshot()).toMatchObject({ sessionId: 'mounted-field', status: 'listening' });
        await act(async () => { await field.getCurrent().onDiscard(); });
        expect(voiceDictationController.getSnapshot()).toEqual({ sessionId: null, status: 'idle' });
        recording.starts = 0; recording.stops = 0;
        permission = 'granted';
        const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
        const receive = createUiClientActionReverseHandler({ serverId, accountId: 'alice', isCurrent: () => true });
        const cliContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } };
        const reviewCliStart = async (decision: 'reject' | 'approve') => {
            const liveContext = await execute('ui.current_context.read', {}, ui);
            if (!liveContext.ok) throw new Error('Mounted page context unavailable before review');
            const commandId = CurrentUiContextSnapshotV1Schema.parse(liveContext.result).commands[0]?.id;
            expect(commandId).toBeDefined();
            const cliReview = new AbortController();
            let earlyStartResult: Awaited<ReturnType<typeof receive>> | undefined;
            const cliStart = receive({ v: 1, actionId: 'ui.voice_global.dictation.start',
                input: { commandId }, context: cliContext }, { signal: cliReview.signal })
                .then(result => (earlyStartResult = result));
            try {
                const decisionButton = `actions.confirmation-review.decision-${decision}`;
                await waitForHomeGovernance(() => {
                    expect(earlyStartResult, JSON.stringify(earlyStartResult)).toBeUndefined();
                    expect(findByTestId(decisionButton)).not.toBeNull();
                });
                const review = JSON.stringify(field.tree.toJSON());
                expect(review.includes('Reply to Claude…'), 'Review names the focused field').toBe(true);
                expect(review.includes('Private notes'), 'Review does not name a different mounted field').toBe(false);
                expect(review.includes(commandId!), 'Review keeps the command ID private').toBe(false);
                expect(recording.starts).toBe(0);
                await pressTestInstanceAsync(findByTestId(decisionButton), decisionButton);
                await waitForHomeGovernance(() => {
                    expect(earlyStartResult, JSON.stringify(field.tree.toJSON())).toBeDefined();
                });
                return await cliStart;
            } finally {
                cliReview.abort();
                await cliStart;
            }
        };
        expect(await reviewCliStart('reject')).toMatchObject({ execution: { ok: false, errorCode: 'approval_canceled' } });
        expect(recording.starts).toBe(0);
        await waitForHomeGovernance(() => {
            expect(findByTestId('actions.confirmation-review.decision-approve')).toBeNull();
        });
        expect(await reviewCliStart('approve')).toMatchObject({ execution: { ok: true,
            result: { status: 'completed', dictationStatus: 'listening', inserted: false } } });
        expect(recording.starts).toBe(1);
        await act(async () => { await field.getCurrent().onDiscard(); });
        expect(voiceDictationController.getSnapshot()).toEqual({ sessionId: null, status: 'idle' });
        recording.starts = 0; recording.stops = 0;
        const approvalWait = new AbortController();
        const requested = executor.execute('ui.current_context.command.invoke', { commandId: start }, { ...agent, signal: approvalWait.signal });
        try {
            const approval = await waitForHomeGovernance(() => {
                const row = home.artifacts(serverId).list().find(item => {
                    const body = home.artifacts(serverId).readPlainBody(item.id);
                    return body !== null && ApprovalRequestSchema.safeParse(JSON.parse(body)).success;
                });
                expect(row).toBeDefined();
                return row!;
            });
            expect(JSON.parse(home.artifacts(serverId).readPlainBody(approval.id) ?? 'null'))
                .toMatchObject({ actionId: 'ui.voice_global.dictation.start', status: 'open',
                    executionOriginV1: { machineId: 'speech-machine' } });
            expect(recording.starts).toBe(0);
            const decided = await execute('approval.request.decide', { artifactId: approval.id, decision: 'approve' }, ui);
            expect(decided, JSON.stringify(decided))
                .toMatchObject({ ok: true, result: { status: 'executed', execution: {
                    ok: true, executedAtMs: expect.any(Number),
                    result: { status: 'completed', dictationStatus: 'listening', inserted: false },
                } } });
            const admitted = await requested;
            expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true, result: {
                kind: 'approval_request_created', artifactId: approval.id,
                actionId: 'ui.voice_global.dictation.start',
            } });
        } finally {
            approvalWait.abort();
            await requested;
        }
        expect(voiceDictationController.getSnapshot()).toMatchObject({ sessionId: 'mounted-field', status: 'listening' });
        expect(recording.starts).toBe(1);
        const enabledActions = storage.getState().settings.actionsSettingsV1;
        await act(async () => { storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            actions: {
                'ui.voice_global.dictation.finish': { disabledSurfaces: ['ui'] },
                'ui.voice_global.dictation.cancel': { disabledSurfaces: ['ui'] },
            } }) }); });
        expect(await execute('ui.voice_global.dictation.finish', { commandId: finish }, ui)).toMatchObject({ ok: false });
        await act(async () => { await field.getCurrent().onPress(); });
        expect(voiceDictationController.getSnapshot().status).toBe('listening');
        await pressTestInstanceAsync(findByTestId('web-modal-button-0'));
        await act(async () => { storage.getState().applySettingsLocal({ actionsSettingsV1: enabledActions }); });
        expect(await execute('ui.voice_global.dictation.retry', { commandId: retry }, agent))
            .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'dictation_cancelled' } });
        expect(voiceDictationController.getSnapshot().status).toBe('listening');
        expect(recording.stops).toBe(0);
        expect(await execute('ui.current_context.command.invoke', { commandId: finish }, agent))
            .toMatchObject({ ok: true, result: { value: { status: 'unavailable', code: 'dictation_cancelled' } } });
        expect(words).toBe('draft');
        expect(voiceDictationController.getSnapshot()).toMatchObject({ failure: { canRetry: true } });
        expect(await execute('ui.voice_global.dictation.retry', { commandId: retry }, agent))
            .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'dictation_cancelled' } });
        expect(voiceDictationController.getSnapshot()).toMatchObject({ failure: { canRetry: true } });
        await act(async () => {
            expect(await execute('ui.voice_global.dictation.dismiss', { commandId: commands[3]!.id }, ui))
                .toMatchObject({ ok: true, result: { status: 'completed', dictationStatus: 'idle' } });
        });
        expect(voiceDictationController.getSnapshot()).toMatchObject({ failure: { canRetry: true } });
        transcriptionFails = false;
        const observations: unknown[] = [];
        const unsubscribe = voiceDictationController.subscribe(() => observations.push(voiceDictationController.getSnapshot()));
        let finished: Awaited<ReturnType<typeof execute>> | undefined;
        await act(async () => { finished = await field.getCurrent().onRetry(); });
        unsubscribe();
        expect(finished, JSON.stringify({ finished, snapshot: voiceDictationController.getSnapshot(),
            recording, observations,
            methods: machineRpc.mock.calls.map(([request]) => request.method) }))
            .toMatchObject({ ok: true, result: { status: 'completed', dictationStatus: 'idle', inserted: true } });
        expect(words === `draft ${dictatedWords}`).toBe(true);
        expect(recording.starts).toBe(1);
        expect(home.requests.some(request => request.path.includes('/pending') || request.path.includes('/messages'))).toBe(false);
        await act(async () => { await field.getCurrent().onPress(); });
        expect(voiceDictationController.getSnapshot().status).toBe('listening');
        transcriptionFails = true;
        await execute('ui.current_context.command.invoke', { commandId: finish }, agent);
        expect(voiceDictationController.getSnapshot()).toMatchObject({ failure: { canRetry: true } });
        let discarded: Awaited<ReturnType<typeof receive>> | undefined;
        await act(async () => {
            discarded = await receive({ v: 1, actionId: 'ui.voice_global.dictation.cancel',
                input: { commandId: commands[2]!.id }, context: cliContext }, { signal: new AbortController().signal });
        });
        expect(discarded)
            .toMatchObject({ execution: { ok: true, result: { status: 'completed', dictationStatus: 'idle', inserted: false } } });
        expect(voiceDictationController.getSnapshot()).toEqual({ sessionId: null, status: 'idle' });
        expect(words === `draft ${dictatedWords}`).toBe(true);
        await act(async () => { await field.getCurrent().onPress(); });
        expect(voiceDictationController.getSnapshot()).toMatchObject({ sessionId: 'mounted-field', status: 'listening' });
        const stopsBeforeHide = recording.stops;
        transcriptionFails = false;
        await act(async () => { field.getCurrent().setPresented(false); });
        await waitForHomeGovernance(() => {
            expect(voiceDictationController.getSnapshot()).toEqual({ sessionId: null, status: 'idle' });
            expect(recording.stops).toBe(stopsBeforeHide + 1);
        });
        expect.soft(words === `draft ${dictatedWords} ${dictatedWords}`).toBe(true);
        await act(async () => { field.getCurrent().setEnabled(false); });
        expect(await execute('ui.current_context.read', {}, ui)).toMatchObject({ ok: true, result: { entity: pageEntity } });
        // Removing the production AppShell registration must disconnect the
        // Action even while the same focused field/controller are still mounted.
        unregister?.(); unregister = undefined;
        const startsBeforeUnregister = recording.starts;
        expect(await execute('ui.voice_global.dictation.start', { commandId: start }, ui))
            .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'dictation_field_unmounted' } });
        expect(recording.starts).toBe(startsBeforeUnregister);
        expect(voiceDictationController.getSnapshot().status).toBe('idle');
        await field.unmount();
        expect(await execute('ui.voice_global.dictation.start', { commandId: start }, ui))
            .toMatchObject({ ok: true, result: { status: 'unavailable', code: 'dictation_field_unmounted' } });
        expect(home.requests.some(request => request.path.includes('/pending') || request.path.includes('/messages'))).toBe(false);
        const { AgentInputDictationRecovery } = await import('@/components/sessions/agentInput/components/AgentInputDictationRecovery');
        const { AgentInputDictationButton } = await import('@/components/sessions/agentInput/components/AgentInputDictationButton');
        const { router } = await import('expo-router');
        const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
        let setInSetup!: React.Dispatch<React.SetStateAction<boolean>>;
        let setEditable!: React.Dispatch<React.SetStateAction<boolean>>;
        let setDictationEnabled!: React.Dispatch<React.SetStateAction<boolean>>;
        let setDraft!: React.Dispatch<React.SetStateAction<'grove' | 'orchard' | 'birch'>>;
        const drafts = { grove: 'Maple Grove', orchard: 'Maple Orchard', birch: 'Birch' };
        function SessionDictation({ draft }: { draft: keyof typeof drafts }) {
            const [editable, changeEditable] = React.useState(true);
            const [enabled, changeEnabled] = React.useState(true);
            setEditable = changeEditable;
            setDictationEnabled = changeEnabled;
            const dictation = useTextInputDictation({ controlId: draft, enabled,
                presented: true, editable, transcriptionSessionId: null,
                onTranscription: text => { drafts[draft] += ` ${text}`; } });
            return <>
                <AgentInputDictationButton status={dictation.status} onPress={dictation.onPress}
                    disabled={!dictation.available} cancelsListening={dictation.cancelsListening} />
                <AgentInputDictationRecovery {...dictation} />
            </>;
        }
        function SessionRoute() {
            const [inSetup, setSetup] = React.useState(false);
            setInSetup = setSetup;
            const [draft, selectDraft] = React.useState<keyof typeof drafts>('grove');
            setDraft = selectDraft;
            return inSetup ? null : <SessionDictation key={draft} draft={draft} />;
        }
        const screen = await renderScreen(<SessionRoute />, { wrapper });
        const openSetup = async () => {
            vi.mocked(router.push).mockImplementationOnce(href => {
                expect(href).toBe(SETTINGS_ROUTES.voiceDictation);
                setInSetup(true);
            });
            await screen.pressByTestIdAsync('agent-input-dictation-recovery-setup');
            expect(screen.findByTestId('agent-input-dictation')).toBeNull();
        };
        const expectNoRecovery = () => {
            expect(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeNull();
            expect(screen.findByTestId('agent-input-dictation-recovery-discard')).toBeNull();
        };
        const countTranscriptions = () => machineRpc.mock.calls.filter(([request]) => request.method.endsWith('stt.transcribe')).length;
        for (const phase of ['listening', 'transcribing'] as const) {
            const delayed = createDeferred<void>();
            const beforeFinish = countTranscriptions();
            const previousGrove = drafts.grove;
            const previousOrchard = drafts.orchard;
            const groveSpeech = `Grove words from ${phase}`;
            const orchardSpeech = `Orchard words from ${phase}`;
            spokenWords = groveSpeech;
            pendingTranscription = delayed.promise;
            try {
                await screen.pressByTestIdAsync('agent-input-dictation');
                expect(voiceDictationController.getSnapshot()).toMatchObject({ status: 'listening', sessionId: 'grove' });
                const stopsBeforeSwitch = recording.stops;
                if (phase === 'transcribing') {
                    await act(async () => { screen.pressByTestId('agent-input-dictation'); });
                    await waitForHomeGovernance(() => {
                        expect(countTranscriptions()).toBe(beforeFinish + 1);
                        expect(voiceDictationController.getSnapshot()).toMatchObject({ status: 'transcribing', sessionId: 'grove' });
                    });
                }
                await act(async () => { setDraft('orchard'); });
                expect(recording.stops).toBe(stopsBeforeSwitch + 1);
                expectNoRecovery();
                const startsBeforeOrchard = recording.starts;
                await act(async () => { screen.pressByTestId('agent-input-dictation'); });
                expect(recording.starts).toBe(startsBeforeOrchard);
                expect(drafts).toMatchObject({ grove: previousGrove, orchard: previousOrchard });
                await act(async () => { delayed.resolve(); });
                await waitForHomeGovernance(() => {
                    expect(voiceDictationController.getSnapshot()).toMatchObject({ status: 'listening', sessionId: 'orchard' });
                });
                spokenWords = orchardSpeech;
                await screen.pressByTestIdAsync('agent-input-dictation');
                expect(drafts.orchard).toBe(`${previousOrchard} ${orchardSpeech}`);
                expect(countTranscriptions()).toBe(beforeFinish + 2);
                await act(async () => { setDraft('grove'); });
                expect(drafts.grove).toBe(`${previousGrove} ${groveSpeech}`);
                expectNoRecovery();
                await act(async () => { setDraft('orchard'); });
                await act(async () => { setDraft('grove'); });
                expect(drafts.grove).toBe(`${previousGrove} ${groveSpeech}`);
                expect(countTranscriptions()).toBe(beforeFinish + 2);
            } finally {
                pendingTranscription = undefined;
                delayed.resolve();
            }
        }
        const { composerRefV1Key } = await import('@happier-dev/protocol/plugins/ui/composerRef');
        const { SessionAuthoringComposer } = await import('@/components/sessions/authoring/SessionAuthoringComposer');
        const { useNewSessionComposerDocument } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument');
        const { useNewSessionPromptAutomationState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionPromptAutomationState');
        const { useNewSessionPromptValue } = await import('@/components/sessions/new/hooks/screenModel/newSessionPromptStore');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { buildNewSessionDraftRowPresentation } = await import('@/components/sessions/drafts/newSessionDraftPresentation');
        const { deleteSessionDraft, getSessionDraftSnapshot, listNewSessionDraftProjections, reloadSessionDraftFromLocalPersistence, writeNewSessionDraft }
            = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const beta = 'dictation-beta';
        const storedDraft = (draftId: string) => readNewSessionDraftFromRepository({ scope, draftId });
        const draftRowText = (draftId: string) => {
            const row = listNewSessionDraftProjections(scope).find((draft) => draft.draftId === draftId);
            return row && buildNewSessionDraftRowPresentation(row).title;
        };
        const emptyAttachments = Object.freeze([]);
        const attachmentCatalog = Object.freeze({});
        function DurableDraft({ draftId, presented = true, isSubmitting = false, inputRef }: Readonly<{
            draftId: string;
            presented?: boolean;
            isSubmitting?: boolean;
            inputRef?: React.Ref<import('@/components/ui/forms/MultiTextInput').MultiTextInputHandle>;
        }>) {
            const saved = storedDraft(draftId);
            const { promptStore, setSessionPrompt } = useNewSessionPromptAutomationState({
                dataId: draftId, automationParam: undefined, persistedDraftEntryIntent: undefined,
                hydratedTempAuthoringDraft: null,
                hydratedPersistedAuthoringDraft: saved ? { displayText: saved.input } : null,
            });
            const document = useNewSessionComposerDocument({
                draftId, draftScope: scope, scopeKey: draftId, promptStore, setSessionPrompt,
                persistedAttachments: emptyAttachments, composerAttachmentEntriesById: attachmentCatalog,
                canSubmitRef: React.useRef(true), isSubmitting, isPresented: presented,
            });
            return <SessionAuthoringComposer ref={inputRef} composerRef={document.ref} dictationEnabled presented={presented} editable={!isSubmitting}
                value={useNewSessionPromptValue(promptStore)} onChangeText={setSessionPrompt}
                onDictationHandback={document.onDictationHandback}
                renderDictationAccessory={() => null} testID="durable-dictation-input" />;
        }
        const seedDraft = (draftId: string, text: string) =>
            writeNewSessionDraft({ scope, draftId, patch: { text }, materializationIntent: 'userEdit' });
        const startDraftDictation = async (draftId: string, sentence: string) => {
            const controlId = composerRefV1Key({ kind: 'newSession', instanceId: draftId });
            spokenWords = sentence;
            await act(async () => { await voiceDictationController.toggle({ controlId, transcriptionSessionId: null }); });
            expect(voiceDictationController.getSnapshot()).toMatchObject({ status: 'listening', sessionId: controlId });
        };
        const waitForDraftDictation = () => waitForHomeGovernance(() => {
            expect(voiceDictationController.getSnapshot()).toEqual({ sessionId: null, status: 'idle' });
        });
        seedDraft(beta, 'Draft Beta.');
        for (const sentences of [['The blue kettle stands by the window.'], ['The door is open.', 'The garden is quiet.']]) {
            const alpha = `dictation-alpha-${sentences.length}`;
            seedDraft(alpha, 'Draft Alpha.');
            const draftElement = (draftId: string) => <DurableDraft key={draftId} draftId={draftId} />;
            const draftScreen = await renderScreen(draftElement(alpha), { wrapper });
            let expected = 'Draft Alpha.';
            try {
                for (const sentence of sentences) {
                    await startDraftDictation(alpha, sentence);
                    await draftScreen.update(draftElement(beta));
                    await waitForDraftDictation();
                    await draftScreen.update(draftElement(alpha));
                    expected += ` ${sentence}`;
                    expect.soft(draftScreen.findByTestId('durable-dictation-input')?.props.value, 'first return to Alpha').toBe(expected);
                    expect.soft(draftRowText(alpha), 'Alpha sidebar row').toBe(expected);
                }
                await draftScreen.update(draftElement(beta));
                expect(draftRowText(beta)).toBe('Draft Beta.');
                await draftScreen.update(draftElement(alpha));
                expect.soft(draftScreen.findByTestId('durable-dictation-input')?.props.value, 'second return to Alpha').toBe(expected);
            } finally {
                await draftScreen.unmount();
            }
            await reloadSessionDraftFromLocalPersistence({ scope, address: { kind: 'newSession', draftId: alpha } });
            expect.soft(storedDraft(alpha)?.input, 'fresh load from stored bytes').toBe(expected);
        }

        for (const { route, followUp } of [
            { route: 'switch', followUp: false },
            { route: 'switch', followUp: true },
            { route: 'hide', followUp: false },
        ] as const) {
            const draftId = `dictation-fresh-${route}-${followUp}`;
            const address = { kind: 'newSession', draftId } as const;
            const inputRef = React.createRef<import('@/components/ui/forms/MultiTextInput').MultiTextInputHandle>();
            const freshDraft = (presented = true) => <DurableDraft key={draftId} draftId={draftId} presented={presented} inputRef={inputRef} />;
            const draftScreen = await renderScreen(freshDraft(), { wrapper });
            const first = 'The first thing I said.';
            const second = 'The next thing I said.';
            const fieldText = () => draftScreen.findByTestId('durable-dictation-input')?.props.value;
            try {
                expect(fieldText()).toBe('');
                expect(getSessionDraftSnapshot(scope, address)).toBeNull();
                await startDraftDictation(draftId, first);
                await draftScreen.update(route === 'switch' ? <DurableDraft key={beta} draftId={beta} /> : freshDraft(false));
                await waitForDraftDictation();
                await draftScreen.update(freshDraft());
                expect.soft(fieldText(), `first dictation in fresh draft after ${route}`).toBe(first);
                expect.soft(draftRowText(draftId), `fresh draft sidebar row after ${route}`).toBe(first);
                if (followUp) {
                    const end = inputRef.current?.getText().length ?? 0;
                    act(() => inputRef.current?.setSelection({ start: end, end }));
                    await startDraftDictation(draftId, second);
                    const controlId = composerRefV1Key({ kind: 'newSession', instanceId: draftId });
                    await act(async () => { await voiceDictationController.toggle({ controlId, transcriptionSessionId: null }); });
                    await waitForDraftDictation();
                    expect.soft(fieldText(), 'second dictation in visible fresh draft').toBe(`${first} ${second}`);
                    expect.soft(draftRowText(draftId), 'visible fresh draft sidebar row after second dictation').toBe(`${first} ${second}`);
                }
                await draftScreen.update(<DurableDraft key={beta} draftId={beta} />);
                await draftScreen.update(freshDraft());
                expect.soft(fieldText(), 'fresh draft after another switch').toBe(followUp ? `${first} ${second}` : first);
            } finally {
                await draftScreen.unmount();
            }
            await reloadSessionDraftFromLocalPersistence({ scope, address });
            expect.soft(storedDraft(draftId)?.input, 'fresh draft loaded from stored bytes').toBe(followUp ? `${first} ${second}` : first);
        }

        const inactive = 'dictation-inactive';
        seedDraft(inactive, 'Draft Inactive.');
        const inactiveScreen = await renderScreen(<DurableDraft key={inactive} draftId={inactive} />, { wrapper });
        try {
            await startDraftDictation(inactive, 'The field is hidden.');
            await inactiveScreen.update(<DurableDraft key={inactive} draftId={inactive} presented={false} />);
            await waitForDraftDictation();
            expect.soft(draftRowText(inactive), 'hidden draft').toBe('Draft Inactive. The field is hidden.');

            await inactiveScreen.update(<DurableDraft key={inactive} draftId={inactive} />);
            await startDraftDictation(inactive, 'The field was sending.');
            await inactiveScreen.update(<DurableDraft key={beta} draftId={beta} />);
            await waitForDraftDictation();
            await inactiveScreen.update(<DurableDraft key={inactive} draftId={inactive} isSubmitting />);
            expect.soft(draftRowText(inactive), 'sending draft').toBe('Draft Inactive. The field is hidden.');
            await inactiveScreen.update(<DurableDraft key={inactive} draftId={inactive} />);
            expect.soft(draftRowText(inactive), 'unlocked draft').toBe('Draft Inactive. The field is hidden. The field was sending.');

            await startDraftDictation(inactive, 'The field was deleted.');
            await inactiveScreen.update(<DurableDraft key={beta} draftId={beta} />);
            await waitForDraftDictation();
            await expect(deleteSessionDraft({ scope, address: { kind: 'newSession', draftId: inactive } })).resolves.toBe(true);
            await inactiveScreen.update(<DurableDraft key={inactive} draftId={inactive} />);
            expect.soft(draftRowText(inactive), 'deleted draft').toBeUndefined();
            expect.soft(inactiveScreen.findByTestId('durable-dictation-input')?.props.value, 'deleted draft composer').toBe('');
            expect(draftRowText(beta)).toBe('Draft Beta.');
        } finally {
            await inactiveScreen.unmount();
        }

        const groveBeforeRetry = drafts.grove;
        spokenWords = dictatedWords;

        transcriptionFails = true;
        await screen.pressByTestIdAsync('agent-input-dictation');
        expect(voiceDictationController.getSnapshot().status).toBe('listening');
        await screen.pressByTestIdAsync('agent-input-dictation');
        expect(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeTruthy();
        expect(screen.findByTestId('web-modal-button-0')).toBeNull();
        const originalActions = storage.getState().settings.actionsSettingsV1;
        try {
            await act(async () => { storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                actions: {
                    'ui.voice_global.dictation.retry': { disabledSurfaces: ['ui'] },
                    'ui.voice_global.dictation.cancel': { disabledSurfaces: ['ui'] },
                },
            }) }); });
            for (const operation of ['retry', 'discard']) {
                await screen.pressByTestIdAsync(`agent-input-dictation-recovery-${operation}`);
                const notice = screen.findByTestId('web-modal-button-0');
                expect.soft(notice, `${operation} refusal must be visible`).toBeTruthy();
                if (notice) await screen.pressByTestIdAsync('web-modal-button-0');
                expect.soft(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeTruthy();
                expect.soft(drafts.grove).toBe(groveBeforeRetry);
            }
        } finally {
            await act(async () => { storage.getState().applySettingsLocal({ actionsSettingsV1: originalActions }); });
        }
        const startsBeforeSetup = recording.starts;
        await openSetup();
        transcriptionFails = false;
        await act(async () => { setInSetup(false); });
        expect(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeTruthy();
        await screen.pressByTestIdAsync('agent-input-dictation-recovery-retry');
        expect(drafts.grove === `${groveBeforeRetry} ${dictatedWords}`).toBe(true);
        const groveAfterRetry = drafts.grove;
        expect(recording.starts).toBe(startsBeforeSetup);
        expect(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeNull();

        const { t } = await import('@/text');
        const noSpeechClose = 'agent-input-dictation-recovery-close';
        const expectNoSpeech = async (operation: string) => {
            expect.soft(screen.getTextContent(), operation).toContain(t('voiceAssistant.dictationNoSpeech'));
            const close = screen.findByTestId(noSpeechClose);
            expect.soft(close, operation).toBeTruthy();
            if (close) await screen.pressByTestIdAsync(noSpeechClose);
        };
        spokenWords = '';
        await screen.pressByTestIdAsync('agent-input-dictation');
        await screen.pressByTestIdAsync('agent-input-dictation');
        await expectNoSpeech('first finish with no speech');

        transcriptionFails = true;
        await screen.pressByTestIdAsync('agent-input-dictation');
        await screen.pressByTestIdAsync('agent-input-dictation');
        expect(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeTruthy();
        transcriptionFails = false;
        await screen.pressByTestIdAsync('agent-input-dictation-recovery-retry');
        expect(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeNull();
        await expectNoSpeech('retry with no speech');
        expect(drafts.grove).toBe(groveAfterRetry);
        spokenWords = dictatedWords;

        const requestsBeforeLock = countTranscriptions();
        await screen.pressByTestIdAsync('agent-input-dictation');
        expect(voiceDictationController.getSnapshot().status).toBe('listening');
        await act(async () => { setEditable(false); });
        expect(voiceDictationController.getSnapshot().status).toBe('idle');
        expect(countTranscriptions()).toBe(requestsBeforeLock);
        await act(async () => { setEditable(true); });

        const keepRecording = async () => {
            await screen.pressByTestIdAsync('agent-input-dictation');
            await screen.pressByTestIdAsync('agent-input-dictation');
            expect(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeTruthy();
        };
        transcriptionFails = true;
        await keepRecording();
        await act(async () => { setEditable(false); });
        await act(async () => { setEditable(true); });
        const keptAfterUnlock = screen.findByTestId('agent-input-dictation-recovery-retry');
        expect.soft(keptAfterUnlock, 'a brief input lock must preserve the recording').toBeTruthy();
        if (!keptAfterUnlock) await keepRecording();
        await screen.pressByTestIdAsync('agent-input-dictation-recovery-discard');
        expectNoRecovery();

        await keepRecording();
        await act(async () => { setDictationEnabled(false); });
        expectNoRecovery();
        await act(async () => { setDictationEnabled(true); });
        await keepRecording();
        const featureToggles = storage.getState().settings.featureToggles;
        try {
            await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { ...featureToggles, voice: false } }); });
            expectNoRecovery();
        } finally {
            await act(async () => { storage.getState().applySettingsLocal({ featureToggles }); });
        }
        expect(drafts.grove).toBe(groveAfterRetry);
        transcriptionFails = false;

        const actionsBeforeCancel = storage.getState().settings.actionsSettingsV1;
        await screen.pressByTestIdAsync('agent-input-dictation');
        expect(voiceDictationController.getSnapshot().status).toBe('listening');
        try {
            await act(async () => { storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                actions: { 'ui.voice_global.dictation.finish': { disabledSurfaces: ['ui'] } } }) }); });
            await screen.pressByTestIdAsync('agent-input-dictation');
            expect(voiceDictationController.getSnapshot()).toEqual({ sessionId: null, status: 'idle' });
            expect(drafts.grove === groveAfterRetry).toBe(true);
        } finally {
            await act(async () => { storage.getState().applySettingsLocal({ actionsSettingsV1: actionsBeforeCancel }); });
        }

        await screen.pressByTestIdAsync('agent-input-dictation');
        await act(async () => { setDraft('orchard'); });
        await waitForHomeGovernance(() => {
            expect(voiceDictationController.getSnapshot()).toEqual({ sessionId: null, status: 'idle' });
        });
        expect(drafts.grove === groveAfterRetry).toBe(true);

        transcriptionFails = true;
        await screen.pressByTestIdAsync('agent-input-dictation');
        await act(async () => { setDraft('birch'); });
        await waitForHomeGovernance(() => {
            expect(voiceDictationController.getSnapshot().failure).toMatchObject({ sessionId: 'orchard', canRetry: true });
        });
        // Keep the genuine STT failure and a different field's successful words across the same Account end.
        await act(async () => { setDraft('orchard'); });
        expect(screen.findByTestId('agent-input-dictation-recovery-retry')).toBeTruthy();
        await openSetup();
        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        try {
            await act(async () => { retireActiveServerAccountScopeLifetime(); });
            await waitForHomeGovernance(() => { expect(revoke).toHaveBeenCalledWith('blob:dictation-action'); });
            expect(voiceDictationController.getSnapshot()).toEqual({ sessionId: null, status: 'idle' });
            await act(async () => { setDraft('grove'); setInSetup(false); });
            expect(drafts.grove === groveAfterRetry).toBe(true);
            expectNoRecovery();
        } finally {
            revoke.mockRestore();
            await screen.unmount();
        }
        // A plugin mount's generated id cannot reopen the old mount's recording.
        await restoredConnection?.dispose();
        restoredConnection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', credentials,
            request: (url, init) => home.request(url, init) });
        const { PluginDictationButton } = await import('@/components/plugins/surfaces/PluginDictationButton');
        const insertPluginWords = vi.fn();
        const plugin = (key: string) => <PluginDictationButton key={key} testID="plugin-words" onTranscription={insertPluginWords} />;
        const pluginScreen = await renderScreen(plugin('old'), { wrapper });
        try {
            await pluginScreen.pressByTestIdAsync('plugin-words');
            expect(voiceDictationController.getSnapshot().status).toBe('listening');
            await pluginScreen.pressByTestIdAsync('plugin-words');
            expect(pluginScreen.findByTestId('plugin-words-retry')).toBeTruthy();
            await pluginScreen.update(plugin('new'));
            transcriptionFails = false;
            await pluginScreen.pressByTestIdAsync('plugin-words');
            expect(voiceDictationController.getSnapshot().status).toBe('listening');

            const startsBeforeReplacement = recording.starts;
            const stopsBeforeReplacement = recording.stops;
            const requestsBeforeReplacement = countTranscriptions();
            await pluginScreen.update(plugin('replacement'));
            await pluginScreen.pressByTestIdAsync('plugin-words');
            expect(voiceDictationController.getSnapshot().status).toBe('listening');
            expect(recording.starts).toBe(startsBeforeReplacement + 1);
            expect(recording.stops).toBe(stopsBeforeReplacement + 1);
            expect(countTranscriptions()).toBe(requestsBeforeReplacement);
            expect(insertPluginWords).not.toHaveBeenCalled();
        } finally {
            await pluginScreen.unmount();
        }
    });
});
