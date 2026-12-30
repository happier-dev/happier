import React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { collectUnexpectedRawTextNodes, createRootLayoutFeaturesResponse, renderScreen } from '@/dev/testkit';
import { resolveSessionComposerSendActions } from '@/sync/domains/session/control/submitMode';
import type { Session } from '@/sync/domains/state/storageTypes';
import { installAgentInputCommonModuleMocks } from './agentInputTestHelpers';
import type { AutocompleteSuggestion } from '@/components/autocomplete/autocompleteTypes';
import type { AgentInputAttachmentsRowItem } from './agentInputContracts';
import { flattenTestStyle } from '@/dev/testkit/harness/popoverHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';

// Exercise the installed color codec used by the real composer surface.
vi.unmock('color');

type MultiTextInputSelection = { start: number; end: number };
// Cold imports belong to fixture setup, not the timeout of the first selected interaction test.
beforeAll(async () => { await import('./AgentInput'); }, 600_000);
type MultiTextInputState = { text: string; selection: MultiTextInputSelection };
const multiTextInputHandleMocks = vi.hoisted(() => ({
    blur: vi.fn(),
    focus: vi.fn(),
    setTextAndSelection: vi.fn(),
}));
const multiTextInputRenderCount = vi.hoisted(() => ({ value: 0 }));
const recognition = vi.hoisted(() => ({
    listeners: new Map<string, (event: unknown) => void>(),
    text: 'dictated',
    permission: 'granted' as 'granted' | 'denied',
    start: vi.fn(),
    stop: vi.fn(),
}));
const modalAlertMock = vi.hoisted(() => vi.fn());
/**
 * The suite renders against keys, which is what keeps its assertions independent
 * of copy — but a key carries no Agent name, so every render lands in the
 * "sentence does not interpolate" branch and the mark can only be trailing. One
 * test needs a sentence that really names the Agent to exercise the other side.
 */
const translateOverride = vi.hoisted(() => ({
    fn: null as null | ((key: string, params?: Record<string, unknown>) => string),
}));

// The Agent mark is a rendering boundary that reaches the generated Agent
// catalog, which this composer harness does not install. Stub it so the send
// button's own contract — the accessible name, and which mark it draws — is
// what the test exercises.
vi.mock('@/agents/registry/AgentIcon', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/agents/registry/AgentIcon')>()),
    AgentIcon: (props: Record<string, unknown>) => React.createElement('AgentIcon', props),
    AgentGlyphSlotMark: (props: Record<string, unknown>) => React.createElement('AgentGlyphSlotMark', props),
}));

installAgentInputCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('View', props, props.children),
            Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Text', props, props.children),
            Pressable: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Pressable', props, props.children),
            ScrollView: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('ScrollView', props, props.children),
            ActivityIndicator: (props: Record<string, unknown>) =>
                React.createElement('ActivityIndicator', props, null),
            Platform: {
                OS: 'web',
                select: (v: any) => v.web ?? v.default ?? null,
            },
            useWindowDimensions: () => ({ width: 800, height: 600 }),
            Dimensions: {
                get: () => ({ width: 800, height: 600, scale: 1, fontScale: 1 }),
            },
        });
    },
    icons: async () => {
        return {
            Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props, null),
            Octicons: (props: Record<string, unknown>) => React.createElement('Octicons', props, null),
        };
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key, params) => translateOverride.fn?.(key, params) ?? key,
        });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: (...args) => modalAlertMock(...args),
            },
        }).module;
    },
});

vi.mock('expo-image', () => ({
    Image: (props: Record<string, unknown>) => React.createElement('Image', props, null),
}));

// This focused composer graph does not exercise Markdown; the third-party
// patched streaming module is a genuine package boundary and may be absent
// before the UI postinstall lane publishes it.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => [],
}));

vi.mock('@/components/tools/shell/permissions/PermissionFooter', () => ({
    PermissionFooter: () => null,
}));

// Expo's recognizer is the speech SDK boundary. Capture admission, Dictation,
// mounted field Actions and selection insertion remain real.
vi.mock('expo-speech-recognition', () => ({ ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: () => true,
    requestPermissionsAsync: async () => ({ granted: recognition.permission === 'granted' }),
    addListener: (name: string, listener: (event: unknown) => void) => {
        recognition.listeners.set(name, listener);
        return { remove: () => recognition.listeners.delete(name) };
    },
    start: () => {
        recognition.start();
        recognition.listeners.get('audiostart')?.({});
    },
    stop: () => {
        recognition.stop();
        recognition.listeners.get('result')?.({ isFinal: true, results: [{ transcript: recognition.text }] });
        recognition.listeners.get('end')?.({});
    },
} }));

const featureEnabledState: Record<string, boolean> = { voice: true };

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureEnabledState[featureId] === true,
}));

vi.mock('@/components/ui/forms/MultiTextInput', () => ({
    MultiTextInput: React.forwardRef((props: Record<string, unknown>, ref) => {
        multiTextInputRenderCount.value += 1;
        React.useImperativeHandle(ref, () => ({
            setTextAndSelection: (
                text: string,
                selection: MultiTextInputSelection,
            ) => {
                multiTextInputHandleMocks.setTextAndSelection(text, selection);
                const onChangeText = props.onChangeText as ((value: string) => void) | undefined;
                const onStateChange = props.onStateChange as ((state: MultiTextInputState) => void) | undefined;
                onChangeText?.(text);
                onStateChange?.({ text, selection });
            },
            focus: multiTextInputHandleMocks.focus,
            blur: multiTextInputHandleMocks.blur,
            setDropCaret: () => {},
        }));
        return React.createElement('MultiTextInput', props, null);
    }),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
    Switch: (props: Record<string, unknown>) => React.createElement('Switch', props, null),
}));

vi.mock('@/components/ui/theme/haptics', () => ({
    hapticsLight: () => {},
    hapticsError: () => {},
}));

vi.mock('@/components/ui/feedback/Shaker', () => ({
    Shaker: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement(React.Fragment, null, props.children),
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: () => null,
}));


vi.mock('@/components/autocomplete/applySuggestion', () => ({
    applySuggestion: (text: string) => ({ text, cursorPosition: text.length }),
}));

vi.mock('@/components/ui/popover', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/popover')>(),
    Popover: ({ open, children }: { open: boolean; children: (args: { maxHeight: number }) => React.ReactNode }) =>
        open ? children({ maxHeight: 400 }) : null,
    PopoverScope: ({ children }: any) => React.createElement(React.Fragment, null, children),
    MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS: {},
}));

vi.mock('@/components/ui/overlays/FloatingOverlay', () => ({
    FloatingOverlay: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/ui/scroll/useScrollEdgeFades', () => ({
    useScrollEdgeFades: () => ({
        canScrollX: false,
        visibility: { left: false, right: false },
        onViewportLayout: () => {},
        onContentSizeChange: () => {},
        onScroll: () => {},
        onMomentumScrollEnd: () => {},
    }),
}));

vi.mock('@/components/ui/scroll/ScrollEdgeFades', () => ({
    ScrollEdgeFades: () => null,
}));

vi.mock('@/components/ui/scroll/ScrollEdgeIndicators', () => ({
    ScrollEdgeIndicators: () => null,
}));

vi.mock('@/components/sessions/sourceControl/status', () => ({
    SourceControlStatusBadge: () => null,
    useHasMeaningfulScmStatus: () => false,
}));

const softKeyboard = vi.hoisted(() => ({ height: 0 }));
vi.mock('@/hooks/ui/useKeyboardHeight', () => ({
    useKeyboardHeight: () => softKeyboard.height,
}));

vi.mock('@/sync/domains/sessionControl/sessionModeControl', () => ({
    computeSessionModePickerControl: () => null,
}));

vi.mock('@/sync/domains/sessionControl/configOptionsControl', () => ({
    computeAcpConfigOptionControls: () => null,
}));

/** Stands in for a host that owns the field's top-right corner (§2.3). */
function HostFieldAccessory() {
    return React.createElement('View', { testID: 'host-field-accessory' });
}

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const deviceModule = await loadVitestModuleForNodeRequire(
    new URL('../../../voice/input/DeviceSttController.ts', import.meta.url),
    () => import('@/voice/input/DeviceSttController'),
);
let accountScope: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;
afterAll(async () => { deviceModule.dispose(); await network.dispose(); });

async function renderDictationComposer(element: React.ReactElement) {
    network.resetRequests();
    const home = await network.addHome('https://composer-dictation.test', 'composer-account', {
        serverIdentityId: 'composer-dictation-home',
    });
    const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    await setActiveServerId(home.id);
    accountScope = await activateStorageAccountScope({ serverId: home.id, accountId: home.accountId });
    const { storage } = await import('@/sync/domains/state/storage');
    const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
    storage.setState({ settingsScope: { serverId: home.id, accountId: home.accountId }, settings: {
        ...storage.getState().settings,
        experiments: true,
        featureToggles: { ...storage.getState().settings.featureToggles, voice: true },
        voice: voiceSettingsParse({ dictation: { sttBinding: 'explicit', stt: { provider: 'device' } } }),
    } });
    const features = createRootLayoutFeaturesResponse({
        capabilities: { serverIdentity: { serverIdentityId: 'composer-dictation-home' } },
        features: { voice: { enabled: true } },
    });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features } });
    network.setHttpResponder(async input => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        if (path === '/v2/account/settings') return Response.json({
            content: { t: 'plain', v: storage.getState().settings }, version: 1,
        });
        return null;
    });
    vi.stubGlobal('navigator', {
        permissions: { query: async () => ({ state: recognition.permission }) },
        mediaDevices: { getUserMedia: async () => {
            if (recognition.permission === 'denied') throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
            return { getTracks: () => [{ stop() {} }] };
        } },
    });
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const screen = await renderMountedCurrentUiContext(element);
    // Focus publishes the field's real commands before the subsequent press,
    // as the browser does before clicking its Dictation control.
    await act(async () => { screen.root.findByType('MultiTextInput' as never).props.onFocus?.(); });
    return screen;
}

describe('AgentInput (send button accessibility)', () => {
    it('queues a draft from the armed model submit control', async () => {
        const { AgentInput } = await import('./AgentInput');
        const onSend = vi.fn();
        const screen = await renderScreen(<AgentInput
            sessionId="session-1" value="Deliver after this turn" placeholder="Type"
            onChangeText={() => {}} onSend={onSend}
            armedRouteContinuation={{ modelLabel: 'Next model' }}
            sendMenuModes={['server_pending']} autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        try {
            const send = screen.findByTestId('session-composer-send');
            expect(send?.props.onLongPress).toBeTypeOf('function');
            await act(async () => { send?.props.onLongPress(); });
            await act(async () => { screen.pressByTestId('agent-input-send-option-server_pending'); });
            expect(onSend).toHaveBeenCalledExactlyOnceWith({ deliveryIntent: 'server_pending' });
        } finally { await screen.unmount(); }
    });

    it('exposes available send choices to assistive technology and dismisses without changing the draft', async () => {
        const { AgentInput } = await import('./AgentInput');
        const { Popover } = await import('@/components/ui/popover');
        const onSend = vi.fn();
        const onChangeText = vi.fn();
        const screen = await renderScreen(<AgentInput
            sessionId="session-1"
            value="Keep this draft"
            placeholder="Type"
            onChangeText={onChangeText}
            onSend={onSend}
            sendMenuModes={['server_pending', 'interrupt']}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        const send = screen.findByTestId('session-composer-send');
        await act(async () => { send?.props.onAccessibilityAction({ nativeEvent: { actionName: 'longpress' } }); });
        expect(screen.findByTestId('agent-input-send-option-server_pending')).toBeTruthy();
        expect(screen.findByTestId('agent-input-send-option-agent_queue')).toBeNull();
        await act(async () => {
            screen.root.findAllByType(Popover).find((popover) => popover.props.open)?.props.onRequestClose?.();
        });
        expect(screen.findByTestId('agent-input-send-option-server_pending')).toBeNull();
        expect(onSend).not.toHaveBeenCalled();
        expect(onChangeText).not.toHaveBeenCalled();
        await act(async () => { screen.pressByTestId('session-composer-send'); });
        expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined);
        await screen.unmount();
    });

    it.each([true, false])('explains unavailable Steer only for a busy Agent without support (%s)', async (supported) => {
        const { AgentInput } = await import('./AgentInput');
        const session = {
            active: true,
            presence: 'online',
            latestTurnStatus: 'in_progress',
            pendingVersion: 2,
            metadata: { version: '999.0.0' },
            agentState: { capabilities: { inFlightSteerSupported: supported, inFlightSteerAvailable: supported } },
        } as Session;
        const { modes, steeringUnsupported } = resolveSessionComposerSendActions({ session, configuredMode: 'server_pending' });
        // The button says what pressing it does: with Steer saved but unsupported the message waits.
        expect(resolveSessionComposerSendActions({ session, configuredMode: 'agent_queue' }).queues).toBe(!supported);
        expect(resolveSessionComposerSendActions({ session, configuredMode: 'interrupt' }).queues).toBe(false);
        const onSend = vi.fn();
        const screen = await renderScreen(<AgentInput
            sessionId="session-1" value="Keep this draft" placeholder="Type"
            onChangeText={() => {}} onSend={onSend}
            sendMenuModes={modes} sendMenuSteeringUnsupported={steeringUnsupported}
            autocompleteKinds={[]} autocompleteSuggestions={async () => []}
        />);
        try {
            const send = screen.findByTestId('session-composer-send');
            await act(async () => { send?.props.onLongPress(); });
            const steer = screen.findHostByTestId('agent-input-send-option-agent_queue');
            expect(steer).not.toBeNull();
            expect(steer?.props.disabled === true).toBe(!supported);
            expect(screen.getTextContent().includes('agentInput.sendOptions.steeringUnsupported')).toBe(!supported);
            expect(screen.findByTestId('agent-input-send-option-server_pending')).toBeTruthy();
            if (!supported) {
                await act(async () => { screen.pressByTestId('agent-input-send-option-agent_queue'); });
                expect(onSend).not.toHaveBeenCalled();
            }
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { value: '', submitDictation: true },
        { value: '', showAbortButton: true, onAbort: () => {} },
        { value: 'draft', disabled: true },
        { value: 'draft', isSending: true },
        { value: 'draft', armedContinuationTarget: { agentId: 'claude', label: 'Claude' } },
    ])('keeps send choices off non-send or unavailable controls: %j', async (props) => {
        const { AgentInput } = await import('./AgentInput');
        const screen = await renderScreen(<AgentInput
            {...props}
            sessionId="session-1"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            sendMenuModes={['server_pending', 'interrupt']}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        // A running turn's empty composer turns this control into the Stop, which keeps the Stop's id.
        const control = screen.findByTestId('session-composer-send') ?? screen.findByTestId('agent-input-abort');
        expect(control).toBeTruthy();
        expect(control?.props.onLongPress).toBeUndefined();
        expect(screen.findByTestId('agent-input-send-option-server_pending')).toBeNull();
        await screen.unmount();
    });

    it.each(['agent_queue', 'server_pending', 'interrupt'] as const)(
        'opens send choices without submitting and sends once with the selected %s intent',
        async (mode) => {
            const { AgentInput } = await import('./AgentInput');
            const onSend = vi.fn();
            const onChangeText = vi.fn();
            const screen = await renderScreen(<AgentInput
                sessionId="session-1"
                value="Keep this draft"
                placeholder="Type"
                onChangeText={onChangeText}
                onSend={onSend}
                sendMenuModes={['agent_queue', 'server_pending', 'interrupt']}
                autocompleteKinds={[]}
                autocompleteSuggestions={async () => []}
            />);

            const send = screen.findByTestId('session-composer-send');
            expect(send?.props.onLongPress).toBeTypeOf('function');
            await act(async () => { send?.props.onLongPress(); });
            expect(onSend).not.toHaveBeenCalled();
            expect(onChangeText).not.toHaveBeenCalled();
            expect(screen.findByTestId(`agent-input-send-option-${mode}`)).toBeTruthy();

            await act(async () => { screen.pressByTestId(`agent-input-send-option-${mode}`); });
            expect(onSend).toHaveBeenCalledExactlyOnceWith({ deliveryIntent: mode });
            expect(screen.findByTestId(`agent-input-send-option-${mode}`)).toBeNull();
            expect(onChangeText).not.toHaveBeenCalledWith('');
            await screen.unmount();
        },
    );


    afterEach(async () => {
        const { voiceDictationController } = await import('@/voice/dictation/voiceDictationRuntime');
        await voiceDictationController.cancel();
        accountScope?.dispose(); accountScope = undefined;
        vi.unstubAllGlobals();
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ localSettings: { ...storage.getState().localSettings, composerKeepFocusAfterSend: false } });
        softKeyboard.height = 0;
        translateOverride.fn = null;
        featureEnabledState.voice = true;
        recognition.text = 'dictated';
        recognition.permission = 'granted';
        vi.clearAllMocks();
    });

    it('does not present a live permission badge above an editable workflow step', async () => {
        const { WorkflowStepEditor } = await import('@/components/workflows/editor/WorkflowStepEditor');
        const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
        const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { createWorkflowAuthoringComposerCustody } = await import('@/components/sessions/authoring/authoringComposerCustody');
        const { getPermissionModeBadgeLabelForAgentType } = await import('@/sync/domains/permissions/permissionModeOptions');
        const { SessionInstrumentStrip } = await import('./instrumentStrip');
        const draft = createWorkflowEditorDraft({ draftId: 'workflow-authoring-badge', defaults: {
            permissionMode: 'read-only',
        } });
        const step = draft.blocks[0];
        if (step?.kind !== 'step') throw new Error('The default draft must contain an Agent step');
        const screen = await renderScreen(<WorkflowStepEditor
            draft={draft} step={step} ordinal={1} total={1} actions={[]} validation={validateWorkflowEditorDraft(draft)}
            composerCustody={createWorkflowAuthoringComposerCustody(draft.draftId)}
            composerScope={{ kind: 'machine', machineId: null }}
            testIDPrefix="workflow-authoring-badge"
            onSelect={() => {}} onCustomize={() => {}} onChangeDocument={vi.fn()} onChangeInput={vi.fn()}
        />);
        const badgeLabel = getPermissionModeBadgeLabelForAgentType('claude', 'read-only');
        // Permission choices remain in the engine picker. Only the live
        // status strip above the authored prompt must omit this badge.
        const stripType = 'type' in SessionInstrumentStrip ? SessionInstrumentStrip.type : SessionInstrumentStrip;
        const strips = screen.root.findAll((node) => node.type === stripType);
        expect(strips).toHaveLength(1);
        expect(strips[0]?.findAll((node) => typeof node.type === 'string' && String(node.type) === 'Text' && node.children.includes(badgeLabel))).toHaveLength(0);
        const { VoiceComposerPlanetMount } = await import('@/components/voice/composer/VoiceComposerPlanetMount');
        const voiceMountType = 'type' in VoiceComposerPlanetMount ? VoiceComposerPlanetMount.type : VoiceComposerPlanetMount;
        expect(screen.root.findAll((node) => node.type === voiceMountType)).toHaveLength(0);
        expect(screen.findByTestId('agent-input-dictation')).not.toBeNull();
        await screen.unmount();
    });

    it.each(['agent', 'wait'] as const)('reads the full frozen %s document through the real composer without writing, voice or submit', async (kind) => {
        const { WorkflowStepEditor } = await import('@/components/workflows/editor/WorkflowStepEditor');
        const { WorkflowWaitBlockEditor } = await import('@/components/workflows/editor/WorkflowWaitBlockEditor');
        const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
        const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { createWorkflowAuthoringComposerCustody } = await import('@/components/sessions/authoring/authoringComposerCustody');
        const { readComposerPresentationSnapshot, applyComposerPresentationTransaction } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const document = {
            text: `Review @issue\n${'Full frozen paragraph\n'.repeat(40)}The final line`,
            references: [{ kind: 'partner.reference', ref: 'partner:issue-42', token: '@issue', label: 'Frozen issue #42' }],
            attachments: [{
                v: 1 as const,
                instanceId: 'frozen-attachment',
                attachment: { pluginId: 'acme.issues', localId: 'issue' },
                key: 'issue-42',
                value: { issueId: 42 },
                presentation: { label: 'Attached issue #42', typeLabel: 'Issue' },
            }],
        };
        const result = { kind: 'text' as const };
        const step = { kind: 'step' as const, id: 'frozen-step', document, input: [], result };
        const wait = { kind: 'wait' as const, id: 'frozen-step', document, result };
        const draft = createWorkflowEditorDraft({ draftId: `frozen-${kind}`, name: 'Frozen workflow', blocks: [kind === 'agent' ? step : wait] });
        const composerCustody = createWorkflowAuthoringComposerCustody(draft.draftId);
        const onWrite = vi.fn();
        const common = {
            draft, ordinal: 1, total: 1, actions: [], composerCustody,
            composerScope: { kind: 'machine' as const, machineId: null },
            editable: false, onSelect: () => {}, testIDPrefix: 'frozen',
        };
        const screen = await renderScreen(kind === 'agent'
            ? <WorkflowStepEditor {...common} step={step} validation={validateWorkflowEditorDraft(draft)} onChangeDocument={onWrite} onChangeInput={onWrite} onCustomize={() => {}} />
            : <WorkflowWaitBlockEditor {...common} block={wait} onChangeBlock={onWrite} />);

        // These are real rendered content nodes, not a mocked AgentInput prop inspection.
        const prompt = screen.findHostByTestId('agent-input-read-only-text');
        expect(prompt?.props.selectable).toBe(true);
        // Placed references render inline as chips; the complete authored paragraph still reads through.
        expect(screen.getTextContent()).toContain(document.text.slice(document.text.indexOf('\n') + 1));
        const card = screen.findByTestId('agent-input-material-surface');
        // Embedded in a step, the host card owns the edge and the document adds none. A Wait has no such card.
        expect(flattenTestStyle(card?.props.style)).toMatchObject({ width: '100%', alignSelf: 'stretch', borderWidth: kind === 'agent' ? 0 : 1 });
        expect(flattenTestStyle(prompt?.props.style)).toMatchObject({ textAlign: 'left' });
        // Who runs the step is the card header's engine chip; the prompt itself carries none.
        expect(screen.findByTestId('agent-input-agent-chip')).toBeNull();
        expect(screen.getTextContent()).toContain('Frozen issue #42');
        expect(screen.getTextContent()).toContain('Attached issue #42');
        expect(screen.root.findAll((node) => String(node.type) === 'MultiTextInput')).toHaveLength(0);
        expect(screen.root.findAll((node) => typeof node.props.testID === 'string' && /(?:composer-send|dictation|voice-composer|attachment-remove)/u.test(node.props.testID))).toHaveLength(0);
        const ref = composerCustody.entryFor(step.id).ref;
        const snapshot = readComposerPresentationSnapshot(ref);
        expect(snapshot).toMatchObject({
            text: document.text,
            references: [{ ...document.references[0], start: 7, end: 13 }],
            attachments: [{ instanceId: 'frozen-attachment' }],
            state: { editable: false, submittable: false },
        });
        if (!snapshot) throw new Error('Frozen document must retain its canonical composer identity');
        await act(async () => {
            expect(applyComposerPresentationTransaction({
                ref, transaction: { expectedRevision: snapshot.revision, operations: [{ kind: 'text.set', text: 'Changed' }] },
            })).toEqual({ status: 'notEditable' });
        });
        expect(onWrite).not.toHaveBeenCalled();
        expect(readComposerPresentationSnapshot(ref)?.text).toBe(document.text);
        await screen.unmount();
    });

    it('keeps contributed chips in a reading composer and suppresses a supplied submit callback without a writer', async () => {
        const { ScopedAuthoringComposer } = await import('@/components/sessions/authoring/ScopedAuthoringComposer');
        const { createWorkflowAuthoringComposerCustody } = await import('@/components/sessions/authoring/authoringComposerCustody');
        const { Text } = await import('@/components/ui/text/Text');
        const onSubmit = vi.fn();
        const onAgentClick = vi.fn();
        const screen = await renderScreen(<ScopedAuthoringComposer
            custody={createWorkflowAuthoringComposerCustody('read-only-chips').entryFor('step')}
            scope={{ kind: 'machine', machineId: null }}
            document={{ text: 'Frozen text', references: [], attachments: [] }}
            attachmentsEnabled
            placeholder="Read"
            onSubmit={onSubmit}
            agentInputContext={{ agentType: 'claude', engineLabel: 'Frozen engine', onAgentClick }}
            extraActionChips={[{ key: 'contribution', controlId: 'shortcuts',
                placement: { id: 'shortcuts:contribution', title: 'Contributed context', defaultPlacement: 'pinned' },
                render: () => <Text>Contributed context</Text> }]}
        />);
        expect(screen.root.findAll((node) => String(node.type) === 'Text' && node.children.includes('Contributed context'))).not.toHaveLength(0);
        expect(screen.root.findAll((node) => String(node.type) === 'MultiTextInput')).toHaveLength(0);
        expect(screen.root.findAll((node) => typeof node.props.testID === 'string' && /(?:composer-send|dictation|voice-composer)/u.test(node.props.testID))).toHaveLength(0);
        expect(onSubmit).not.toHaveBeenCalled();
        expect(flattenTestStyle(screen.findByTestId('agent-input-material-surface')?.props.style)).toMatchObject({ width: '100%', alignSelf: 'stretch' });
        const engine = screen.findByTestId('agent-input-agent-chip');
        expect(engine?.props.disabled).toBe(true);
        expect(onAgentClick).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('does not request autocomplete suggestions before focus, then follows focused text state', async () => {
        const { AgentInput } = await import('./AgentInput');
        const autocompleteSuggestions = vi.fn(async (_query: string) => []);
        const screen = await renderScreen(<AgentInput
            sessionId="session-1" value="@src" placeholder="Type"
            onChangeText={() => {}} onSend={() => {}}
            autocompleteKinds={['file', 'vendorPlugin']}
            autocompleteSuggestions={autocompleteSuggestions}
        />);
        expect(autocompleteSuggestions).not.toHaveBeenCalled();
        const input = screen.root.findByType('MultiTextInput' as any);
        await act(async () => { input.props.onFocus?.(); });
        await vi.waitFor(() => expect(autocompleteSuggestions).toHaveBeenLastCalledWith(
            '@src', expect.any(AbortSignal), expect.any(Function),
        ));
        await act(async () => {
            input.props.onChangeText?.('@/src');
            input.props.onStateChange?.({ text: '@/src', selection: { start: 5, end: 5 } });
        });
        await vi.waitFor(() => expect(autocompleteSuggestions).toHaveBeenLastCalledWith(
            '@/src', expect.any(AbortSignal), expect.any(Function),
        ));
        await screen.unmount();
    });

    /**
     * A host that mounts several composers names each one. The name has to
     * land on the real text input — a label on a wrapper view is never read
     * when assistive technology focuses the field itself.
     */
    /**
     * A host that grants a Session control (an embed's Change model) without text submission
     * keeps the composer's controls and drops the field and send entirely; no text box is shown
     * that could never be sent.
     */
    it('renders only its controls in the controls-only presentation', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
            sessionId="session-1"
            value=""
            placeholder="Type"
            inputPresentation="controlsOnly"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        expect(screen.root.findAllByType('MultiTextInput' as any)).toHaveLength(0);
        expect(screen.root.findAll((node) => node.props.testID === 'session-composer-send')).toHaveLength(0);

        await screen.unmount();
    });

    it('names the real text input with the host-supplied input label', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
            value=""
            placeholder="Type"
            inputAccessibilityLabel="Analyze, step 1 of 2"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        const input = screen.root.findByType('MultiTextInput' as any);
        expect(input.props.accessibilityLabel).toBe('Analyze, step 1 of 2');

        await screen.unmount();
    });

    // F-U5-UI live: the Session composer and the Run form's composer pass no host label, so the web
    // editor was an unnamed combobox; its visible prompt is the name a reader hears.
    it('names the text input by its prompt when the host supplies no label', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
            value=""
            placeholder="What should they focus on?"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        const input = screen.root.findByType('MultiTextInput' as any);
        expect(input.props.accessibilityLabel).toBe('What should they focus on?');

        await screen.unmount();
    });

    it('publishes one real combobox relationship for the active suggestion identity', async () => {
        const { AgentInput } = await import('./AgentInput');
        const suggestions = [{ kind: 'slashCommand', key: 'help', text: '/help' }] satisfies AutocompleteSuggestion[];
        const screen = await renderScreen(<AgentInput
            sessionId="session-1" value="/h" placeholder="Type"
            onChangeText={() => {}} onSend={() => {}}
            autocompleteKinds={['slashCommand']}
            autocompleteSuggestions={async () => suggestions}
        />);
        const input = screen.root.findByType('MultiTextInput' as any);
        await act(async () => { input.props.onFocus?.(); });
        await vi.waitFor(() => expect(input.props.accessibilityState).toEqual({ expanded: true }));
        expect(input.props.accessibilityRole).toBe('combobox');
        expect(input.props['aria-haspopup']).toBe('listbox');
        expect(input.props['aria-autocomplete']).toBe('list');
        expect(input.props['aria-controls']).toBe('agent-input-command-menu:list:listbox');
        expect(input.props['aria-activedescendant']).toBe('agent-input-command-menu:list:command-menu-root:option:slashCommand:help');
        await screen.unmount();
    });

    it('keeps a mounted attachment surface update local to its subtree', async () => {
        let publishSurfaceRevision: ((revision: number) => void) | null = null;
        function DynamicAttachmentSurface() {
            const [revision, setRevision] = React.useState(0);
            publishSurfaceRevision = setRevision;
            return React.createElement(
                'Text',
                { testID: 'dynamic-attachment-surface' },
                'Surface revision ',
                revision,
            );
        }
        const attachmentRowItems = [{
            kind: 'surface',
            key: 'dynamic-surface',
            label: 'Dynamic surface',
            sizing: 'content',
            renderedContent: <DynamicAttachmentSurface />,
        }] satisfies readonly AgentInputAttachmentsRowItem[];
        const { AgentInput } = await import('./AgentInput');
        multiTextInputRenderCount.value = 0;

        const screen = await renderScreen(<AgentInput
            sessionId="session-1"
            value="draft text"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
            attachmentRowItems={attachmentRowItems}
        />);
        const inputRendersBeforeSurfaceUpdate = multiTextInputRenderCount.value;

        await act(async () => {
            publishSurfaceRevision?.(1);
        });

        expect(screen.findByTestId('dynamic-attachment-surface')?.props.children).toEqual([
            'Surface revision ',
            1,
        ]);
        expect(multiTextInputRenderCount.value).toBe(inputRendersBeforeSurfaceUpdate);
        await screen.unmount();
    });

    it('names the armed Agent switch on the control that commits it', async () => {
        // Pressing send with a target armed does not only send: it stops the
        // current runtime and continues this Session with that Agent. The words
        // live on the send control, at the moment of consequence, and they live
        // there whether or not the Agent's mark is drawn — a glyph reads as
        // nothing to a screen reader.
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    armedContinuationTarget={{ agentId: 'codex', label: 'Codex' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        if (!send) throw new Error('session-composer-send not found');
        // `t` is stubbed to its key here; the rendered words are asserted against
        // the real catalog in agentContinuationSubmitPresentation.test.ts.
        expect(send.props.accessibilityLabel).toBe('session.agentContinuation.sendLabel');

        await screen.unmount();
    });

    it('keeps the ordinary send name when no Agent switch is armed', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        if (!send) throw new Error('session-composer-send not found');
        expect(send.props.accessibilityLabel).toBe('common.send');

        await screen.unmount();
    });

    it('draws every armed Agent\u2019s own mark, with no per-Agent exception', async () => {
        // A mixed treatment would silently rank Agents as recognisable or not.
        // The reader has just seen this exact mark beside the Agent’s name in
        // the rail, so it is never met cold.
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    armedContinuationTarget={{ agentId: 'kimi', label: 'Kimi' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        if (!send) throw new Error('session-composer-send not found');
        expect(send.props.accessibilityLabel).toBe('session.agentContinuation.sendLabel');
        const marks = send.findAllByType('AgentIcon' as any);
        expect(marks.map((node) => node.props?.agentId)).toEqual(['kimi']);
        expect(send.findAllByType('Icon' as any).some((node) => node.props?.name === 'arrow-up'))
            .toBe(false);

        await screen.unmount();
    });

    it('becomes a button that names the switch, not a circle with a glyph in it', async () => {
        // The armed control is the app's standard rounded button growing around its
        // logo and label, not a bespoke pill: it renders the words as well as the
        // mark, so the consequence is legible without a screen reader.
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    armedContinuationTarget={{ agentId: 'codex', label: 'Codex' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        if (!send) throw new Error('session-composer-send not found');
        const texts = send.findAllByType('Text' as any)
            .flatMap((node) => (typeof node.props?.children === 'string' ? [node.props.children] : []));
        expect(texts).toContain('session.agentContinuation.sendLabel');
        expect(send.findAllByType('AgentIcon' as any).map((node) => node.props?.agentId)).toEqual(['codex']);

        await screen.unmount();
    });

    it('closes the armed label with the mark instead of spelling the Agent after it', async () => {
        // "Continue with [mark]", not "[mark] Continue with Claude". The mark
        // stands where the sentence names the Agent, so the identity is carried
        // once — by the logo — and the button stays as narrow as the switch is.
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    armedContinuationTarget={{ agentId: 'codex', label: 'Codex' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        if (!send) throw new Error('session-composer-send not found');
        // The spoken sentence still names the Agent in words — a glyph reads as
        // nothing to a screen reader, and this press commits an Agent switch.
        expect(send.props.accessibilityLabel).toBe('session.agentContinuation.sendLabel');
        // English closes with the Agent, so the mark follows the words.
        const hostType = (node: { type: unknown }) => String(node.type);
        const drawnOrder = send.findAll(
            (node) => hostType(node) === 'AgentIcon'
                || (hostType(node) === 'Text' && typeof node.props?.children === 'string'),
        );
        expect(drawnOrder.map(hostType)).toEqual(['Text', 'AgentIcon']);

        await screen.unmount();
    });

    it('opens the armed label with the mark in a language that opens with the Agent', async () => {
        // Japanese is "{Agent} で続ける" — the name leads, so the mark that
        // stands in for it must lead too. Pinned to the trailing slot this reads
        // as broken grammar, and with only the English case above the placement
        // logic could be replaced by the constant 'trailing' and stay green.
        translateOverride.fn = (key, params) => (
            key === 'session.agentContinuation.sendLabel'
                ? `${String(params?.agent ?? '')} \u3067\u7d9a\u3051\u308b`
                : key
        );
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    armedContinuationTarget={{ agentId: 'codex', label: 'Codex' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        if (!send) throw new Error('session-composer-send not found');
        expect(send.props.accessibilityLabel).toBe('Codex \u3067\u7d9a\u3051\u308b');
        const hostType = (node: { type: unknown }) => String(node.type);
        const drawnOrder = send.findAll(
            (node) => hostType(node) === 'AgentIcon'
                || (hostType(node) === 'Text' && typeof node.props?.children === 'string'),
        );
        expect(drawnOrder.map(hostType)).toEqual(['AgentIcon', 'Text']);
        // The name is lifted out of the drawn words — the mark carries it.
        expect(drawnOrder
            .flatMap((node) => (typeof node.props?.children === 'string' ? [node.props.children] : [])))
            .toEqual(['\u3067\u7d9a\u3051\u308b']);

        await screen.unmount();
    });

    it('submits the armed switch on an untouched composer', async () => {
        const { AgentInput } = await import('./AgentInput');
        const onSend = vi.fn();

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={onSend}
                    armedContinuationTarget={{ agentId: 'codex', label: 'Codex' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        if (!send) throw new Error('session-composer-send not found');
        expect(send.props.accessibilityLabel).toBe('session.agentContinuation.sendLabel');
        expect(send.findAllByType('AgentIcon' as any).map((node) => node.props?.agentId)).toEqual(['codex']);
        expect(send.props.disabled).toBe(false);
        expect(send.props.accessibilityState?.disabled).toBe(false);
        expect(send.props.accessibilityHint).toBeUndefined();

        await screen.pressByTestIdAsync('session-composer-send');
        expect(onSend).toHaveBeenCalled();

        await screen.unmount();
    });

    it('submits an armed switch instead of stopping from an empty composer', async () => {
        featureEnabledState.voice = false;
        const { AgentInput } = await import('./AgentInput');
        const onAbort = vi.fn();
        const onSend = vi.fn();

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={onSend}
                    onAbort={onAbort}
                    showAbortButton={true}
                    armedContinuationTarget={{ agentId: 'codex', label: 'Codex' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        if (!send) throw new Error('session-composer-send not found');
        expect(send.props.accessibilityLabel).toBe('session.agentContinuation.sendLabel');
        expect(send.findAllByType('AgentIcon' as any).length).toBe(1);
        // The disc sends the switch, so the turn's one Stop is the rail chip.
        expect(screen.findAllHostsByTestId('agent-input-abort')).toHaveLength(1);

        await screen.pressByTestIdAsync('session-composer-send');
        expect(onAbort).not.toHaveBeenCalled();
        expect(onSend).toHaveBeenCalled();

        await screen.unmount();
    });

    // An armed model changes with the next message (7a7fe09ae97), so it needs one to send.
    it('sends an armed model change with the next message, not with an empty composer', async () => {
        const { AgentInput } = await import('./AgentInput');
        const onSend = vi.fn();
        const composer = (value: string) => <AgentInput
            sessionId="session-1" value={value} placeholder="Type"
            onChangeText={() => {}} onSend={onSend}
            armedRouteContinuation={{ modelLabel: 'Other model' }}
            autocompleteKinds={[]} autocompleteSuggestions={async () => []}
        />;
        const screen = await renderScreen(composer(''));
        const waiting = screen.findByTestId('session-composer-send');
        expect(waiting?.props.accessibilityState?.disabled).toBe(true);
        waiting?.props.onPress?.();
        expect(onSend).not.toHaveBeenCalled();
        expect(waiting?.props.accessibilityHint).toBe('agentInput.model.applyTimingNextMessage');
        await screen.update(composer('hello'));
        expect(screen.findByTestId('session-composer-send')?.props.accessibilityHint).toBeUndefined();
        expect(screen.findByTestId('session-composer-send')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('session-composer-send');
        expect(onSend).toHaveBeenCalled();
        await screen.unmount();
    });

    it.each([{ modelLabel: 'Other model' }, { sourceLabel: 'Other source' }])('keeps Stop while the turn runs and %o waits for the next message', async (armedRouteContinuation) => {
        featureEnabledState.voice = false;
        const { AgentInput } = await import('./AgentInput');
        const onAbort = vi.fn();
        const onSend = vi.fn();
        const onUnarmRoute = vi.fn();
        const composer = (value: string) => <AgentInput
            sessionId="session-1" value={value} placeholder="Type"
            onChangeText={() => {}} onSend={onSend}
            onAbort={onAbort} showAbortButton={true}
            armedRouteContinuation={armedRouteContinuation} onUnarmRoute={onUnarmRoute}
            autocompleteKinds={[]} autocompleteSuggestions={async () => []}
        />;
        let screen = await renderScreen(composer(''));

        // Nothing typed: the disc has nothing to send, so it is the turn's Stop.
        expect(screen.findAllHostsByTestId('agent-input-abort')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('session-composer-send')).toHaveLength(0);
        expect(screen.findByTestId('agent-input-abort')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('agent-input-abort');
        expect(onAbort).toHaveBeenCalledTimes(1);
        expect(onSend).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('agent-input-route-unarm');
        expect(onUnarmRoute).toHaveBeenCalledTimes(1);
        await screen.unmount();

        // A message typed: Send applies the change and Stop stands beside it.
        screen = await renderScreen(composer('hello'));
        expect(screen.findAllHostsByTestId('agent-input-abort')).toHaveLength(1);
        await screen.pressByTestIdAsync('session-composer-send');
        expect(onSend).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('agent-input-abort');
        expect(onAbort).toHaveBeenCalledTimes(2);
        await screen.unmount();
    });

    it('keeps an unknown existing Session engine neutral instead of branding its policy default', async () => {
        const { AgentInput } = await import('./AgentInput');
        const screen = await renderScreen(<AgentInput
            sessionId="unknown-session" value="" placeholder="Type"
            metadata={{ path: '/repo', host: 'home' }} agentLabel="status.unknown" onAgentClick={() => {}}
            onChangeText={() => {}} onSend={() => {}}
            autocompleteKinds={[]} autocompleteSuggestions={async () => []}
        />);
        const chip = screen.findByTestId('agent-input-agent-chip');
        expect(chip?.findAllByType('AgentIcon' as any).map(node => node.props.agentId)).toEqual([null]);
        expect(chip?.props.accessibilityLabel).toBe('status.unknown');
        await screen.unmount();
    });

    it('names the armed engine on the chip before anything has been typed', async () => {
        // Selection IS the arming: there is no confirm step, so the chip reports the
        // choice the moment the rail is used. Requiring a keystroke first reinstates
        // a confirm step made of typing — the reader picks another Agent, the rail
        // ticks it, and the composer goes on naming the one that is running.
        //
        // The send control answers the same question here — it is still the send,
        // just an inert one — so it names the same Agent. Only Dictation or Stop
        // taking the button changes that answer.
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    agentType="codex"
                    onAgentClick={() => {}}
                    armedContinuationTarget={{ agentId: 'claude', label: 'Claude', modelLabel: 'Sonnet 4.6' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const chip = screen.findByTestId('agent-input-agent-chip');
        if (!chip) throw new Error('agent-input-agent-chip not found');
        expect(chip.findAllByType('AgentGlyphSlotMark' as any).map((node) => node.props?.agentId)).toEqual(['claude']);
        expect(chip.findAllByType('Text' as any)
            .flatMap((node) => (typeof node.props?.children === 'string' ? [node.props.children] : [])))
            .toContain('Sonnet 4.6');
        expect(screen.findByTestId('session-composer-send')?.props.accessibilityLabel)
            .toBe('session.agentContinuation.sendLabel');

        await screen.unmount();
    });

    it('names the armed engine and model on the chip, and agrees with the send control', async () => {
        // Selection IS the selection. A picker showing a checkmark on Sonnet 4.6
        // while the chip still read GPT 5.6 Sol was telling the reader two different
        // things about one decision.
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    agentType="codex"
                    onAgentClick={() => {}}
                    armedContinuationTarget={{ agentId: 'claude', label: 'Claude', modelLabel: 'Sonnet 4.6' }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const chip = screen.findByTestId('agent-input-agent-chip');
        if (!chip) throw new Error('agent-input-agent-chip not found');
        expect(chip.findAllByType('AgentGlyphSlotMark' as any).map((node) => node.props?.agentId)).toEqual(['claude']);
        expect(chip.findAllByType('Text' as any)
            .flatMap((node) => (typeof node.props?.children === 'string' ? [node.props.children] : [])))
            .toContain('Sonnet 4.6');
        // The pair must hold: a chip claiming an armed target while the button does
        // not announce it would be the same contradiction in the other direction.
        expect(screen.findByTestId('session-composer-send')?.props.accessibilityLabel)
            .toBe('session.agentContinuation.sendLabel');

        await screen.unmount();
    });

    it('uses the selected external Agent catalog mark on the continuation submit control', async () => {
        const { AgentInput } = await import('./AgentInput');
        const entry = {
            agentId: 'plugin:acme.review',
            qualifiedId: 'acme.plugin/review',
            identity: { pluginId: 'acme.plugin', localId: 'review' },
            isBuiltIn: false,
        };
        const screen = await renderScreen(<AgentInput
            sessionId="session-1"
            value="ship it"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            agentType="codex"
            agentPickerOptions={[{
                id: 'agent:acme.plugin/review',
                label: 'Acme Review',
                icon: React.createElement('AgentCatalogIdentityIcon', {
                    entry,
                    machineId: 'machine-a',
                    serverId: 'server-a',
                    current: true,
                }),
            }]}
            agentPickerSelectedOptionId="agent:acme.plugin/review"
            armedContinuationTarget={{
                agentId: 'plugin:acme.review',
                backendTargetKey: 'agent:acme.plugin/review',
                label: 'Acme Review',
            }}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        const mark = screen.findByTestId('agent-input-continuation-submit-logo');
        expect(mark?.type).toBe('AgentCatalogIdentityIcon');
        expect(mark?.props).toMatchObject({
            entry,
            machineId: 'machine-a',
            serverId: 'server-a',
            current: true,
        });
        expect(screen.findByTestId('session-composer-send')?.props.accessibilityLabel)
            .toBe('session.agentContinuation.sendLabel');

        await screen.update(<AgentInput
            sessionId="session-1"
            value="ship it"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            agentType="codex"
            agentPickerOptions={[{
                id: 'agent:other.plugin/review',
                label: 'Other Review',
                icon: React.createElement('AgentCatalogIdentityIcon', {
                    entry: { ...entry, identity: { pluginId: 'other.plugin', localId: 'review' } },
                    machineId: 'machine-a',
                    serverId: 'server-a',
                    current: true,
                }),
            }]}
            agentPickerSelectedOptionId="agent:other.plugin/review"
            armedContinuationTarget={{
                agentId: 'plugin:acme.review',
                backendTargetKey: 'agent:acme.plugin/review',
                label: 'Acme Review',
            }}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        expect(screen.findByTestId('agent-input-continuation-submit-logo')).toBeNull();
    });

    it('names the armed Agent while it is still on that Agent\u2019s own model settings', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    agentType="codex"
                    onAgentClick={() => {}}
                    armedContinuationTarget={{ agentId: 'claude', label: 'Claude', modelLabel: null }}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const chip = screen.findByTestId('agent-input-agent-chip');
        expect(chip?.findAllByType('Text' as any)
            .flatMap((node) => (typeof node.props?.children === 'string' ? [node.props.children] : [])))
            .toContain('Claude');

        await screen.unmount();
    });

    it('returns the chip to the public running engine without owner metadata when the switch is disarmed', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="ship it"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    agentType="codex"
                    onAgentClick={() => {}}
                    armedContinuationTarget={null}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const chip = screen.findByTestId('agent-input-agent-chip');
        if (!chip) throw new Error('agent-input-agent-chip not found');
        expect(chip.findAllByType('AgentGlyphSlotMark' as any).map((node) => node.props?.agentId)).toEqual(['codex']);
        const labels = chip.findAllByType('Text' as any)
            .flatMap((node) => (typeof node.props?.children === 'string' ? [node.props.children] : []));
        expect(labels).not.toContain('Sonnet 4.6');
        expect(labels).not.toContain('Claude');

        await screen.unmount();
    });

    it('hides the voice icon when voice is disabled (no text)', async () => {
        featureEnabledState.voice = false;
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        expect(send).toBeTruthy();
        if (!send) throw new Error('session-composer-send not found');

        const images = send.findAllByType('Image' as any);
        expect(images.length).toBe(0);

        const octicons = send.findAllByType('Icon' as any);
        expect(octicons.some((n) => n.props?.name === 'arrow-up')).toBe(true);

        await screen.unmount();
    });

    it('shows a stop icon when the session can be aborted and the composer is empty', async () => {
        featureEnabledState.voice = false;
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    onAbort={() => {}}
                    showAbortButton={true}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('agent-input-abort');
        expect(send).toBeTruthy();
        if (!send) throw new Error('agent-input-abort not found');

        // Both icon families now render as a single `Icon` type, so the original
        // pair of family-scoped queries collapsed into one. Asserting the same
        // query is both true and false for 'stop' is unsatisfiable — what the
        // test actually guarantees is that the button shows Stop and does NOT
        // still offer Send.
        const icons = send.findAllByType('Icon' as any);
        expect(icons.some((n) => n.props?.name === 'stop')).toBe(true);
        expect(icons.some((n) => n.props?.name === 'arrow-up')).toBe(false);
        expect(send.props.accessibilityLabel).toBe('agentInput.stopCodingTurn');

        await screen.unmount();
    });

    it('runs abort from the empty composer stop button', async () => {
        featureEnabledState.voice = false;
        const { AgentInput } = await import('./AgentInput');
        const onAbort = vi.fn();
        const onSend = vi.fn();

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={onSend}
                    onAbort={onAbort}
                    showAbortButton={true}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('agent-input-abort');
        expect(send).toBeTruthy();
        if (!send) throw new Error('agent-input-abort not found');
        expect(send.props.accessibilityState?.disabled).toBe(false);

        await screen.pressByTestIdAsync('agent-input-abort');

        expect(onAbort).toHaveBeenCalledTimes(1);
        expect(onSend).not.toHaveBeenCalled();

        await screen.unmount();
    });

    it('offers exactly one Stop while a turn runs: the trailing button when empty, the rail chip once there is text', async () => {
        // P3 §3.3: empty input keeps the trailing Stop; nonempty input keeps Send (queue) plus the separate
        // stop chip; never two equivalent Stops at once. The Stop keeps its one test id wherever it sits.
        featureEnabledState.voice = false;
        const { AgentInput } = await import('./AgentInput');
        const render = (value: string, isSendDisabled = false) => renderScreen(<AgentInput
                    sessionId="session-1"
                    value={value}
                    isSendDisabled={isSendDisabled}
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    onAbort={() => {}}
                    showAbortButton={true}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);
        const stopControls = (screen: Awaited<ReturnType<typeof render>>) => screen.tree.root.findAll((node) =>
            typeof node.type === 'string' && node.props?.accessibilityLabel === 'agentInput.stopCodingTurn');
        const iconNames = (screen: Awaited<ReturnType<typeof render>>) =>
            screen.tree.root.findAllByType('Icon' as any).map((node) => node.props?.name);

        const empty = await render('');
        expect(stopControls(empty)).toHaveLength(1);
        expect(empty.findAllHostsByTestId('agent-input-abort')).toHaveLength(1);
        expect(iconNames(empty)).toContain('stop');
        expect(iconNames(empty)).not.toContain('octagon-x');
        await empty.unmount();

        const typed = await render('Queue this next');
        expect(stopControls(typed)).toHaveLength(1);
        expect(typed.findAllHostsByTestId('agent-input-abort')).toHaveLength(1);
        expect(iconNames(typed)).toContain('octagon-x');
        expect(iconNames(typed)).toContain('arrow-up');
        expect(typed.findByTestId('session-composer-send')?.props.accessibilityLabel).not.toBe('agentInput.stopCodingTurn');
        await typed.unmount();

        // A disabled disc (uploading, resuming) cannot stop: the rail keeps the one Stop, still pressable.
        const locked = await render('', true);
        expect(stopControls(locked)).toHaveLength(1);
        expect(iconNames(locked)).toContain('octagon-x');
        expect(iconNames(locked)).not.toContain('stop');
        expect(locked.findByTestId('agent-input-abort')?.props.disabled).not.toBe(true);
        await locked.unmount();
    });

    it('sets an accessible label for session creation context (no sessionId)', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    value="hello"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('new-session-composer-send');
        expect(send).toBeTruthy();
        if (!send) throw new Error('new-session-composer-send not found');
        expect(send.props.role).toBe('button');
        expect(send.props.accessibilityLabel).toBe('newSession.title');
        await screen.unmount();
    });

    it('prefers an explicit submit accessibility label override when provided', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    value="hello"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    submitAccessibilityLabel="automations.create.createButtonTitle"
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('new-session-composer-send');
        expect(send).toBeTruthy();
        if (!send) throw new Error('new-session-composer-send not found');
        expect(send.props.role).toBe('button');
        expect(send.props.accessibilityLabel).toBe('automations.create.createButtonTitle');
        await screen.unmount();
    });

    it('sets an accessibility hint when send is disabled because input is empty (no sessionId, no mic)', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('new-session-composer-send');
        expect(send).toBeTruthy();
        if (!send) throw new Error('new-session-composer-send not found');
        expect(send.props.accessibilityHint).toBe('session.inputPlaceholder');
        await screen.unmount();
    });

    it('does not set the empty-input accessibility hint when there is sendable auxiliary content', async () => {
        const { AgentInput } = await import('./AgentInput');
        const onSend = vi.fn();

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={onSend}
                    hasSendableAttachments={true}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        expect(send).toBeTruthy();
        if (!send) throw new Error('session-composer-send not found');
        expect(send.props.accessibilityHint).toBeUndefined();

        await screen.pressByTestIdAsync('session-composer-send');
        expect(onSend).toHaveBeenCalledTimes(1);

        await screen.unmount();
    });

    it('submits staged changes without text and keeps an ordinary empty composer disabled', async () => {
        const { AgentInput } = await import('./AgentInput');
        const onSend = vi.fn();
        const render = (hasSendableChanges?: boolean) => renderScreen(<AgentInput
            sessionId="session-1"
            value=""
            placeholder="Type"
            onChangeText={() => {}}
            onSend={onSend}
            hasSendableChanges={hasSendableChanges}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        const empty = await render();
        expect(empty.findByTestId('session-composer-send')?.props.accessibilityState?.disabled).toBe(true);
        await empty.unmount();

        const staged = await render(true);
        expect(staged.findByTestId('session-composer-send')?.props.accessibilityState?.disabled).toBe(false);
        await staged.pressByTestIdAsync('session-composer-send');
        expect(onSend).toHaveBeenCalledTimes(1);
    });

    it('uses the latest onSend callback after rerendering', async () => {
        const { AgentInput } = await import('./AgentInput');
        const firstOnSend = vi.fn();
        const secondOnSend = vi.fn();

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="hello"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={firstOnSend}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        await screen.update(
            <AgentInput
                sessionId="session-1"
                value="hello"
                placeholder="Type"
                onChangeText={() => {}}
                onSend={secondOnSend}
                autocompleteKinds={[]}
                autocompleteSuggestions={async () => []}
            />,
        );

        await screen.pressByTestIdAsync('session-composer-send');

        expect(firstOnSend).not.toHaveBeenCalled();
        expect(secondOnSend).toHaveBeenCalledTimes(1);

        await screen.unmount();
    });

    it('uses the session creation label when value is empty (no sessionId, no mic)', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('new-session-composer-send');
        expect(send).toBeTruthy();
        if (!send) throw new Error('new-session-composer-send not found');
        expect(send.props.role).toBe('button');
        expect(send.props.accessibilityLabel).toBe('newSession.title');
        await screen.unmount();
    });

    it('sets an accessible label for message sending context (sessionId present)', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value="hello"
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        expect(send).toBeTruthy();
        if (!send) throw new Error('session-composer-send not found');
        expect(send.props.role).toBe('button');
        expect(send.props.accessibilityLabel).toBe('common.send');
        await screen.unmount();
    });

    it('keeps the voice icon visible while mic is enabled and inactive (no text)', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    // §2.3: a composer that owns the field's top-right corner moves
                    // dictation into it. This one hands the corner to the host, which is
                    // what keeps the microphone on the submit button.
                    fieldAccessory={<HostFieldAccessory />}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        const send = screen.findByTestId('session-composer-send');
        const { VoiceComposerPlanetMount } = await import('@/components/voice/composer/VoiceComposerPlanetMount');
        const voiceMountType = 'type' in VoiceComposerPlanetMount ? VoiceComposerPlanetMount.type : VoiceComposerPlanetMount;
        expect(screen.root.findAll((node) => node.type === voiceMountType)).toHaveLength(1);
        expect(send).toBeTruthy();
        if (!send) throw new Error('session-composer-send not found');
        const images = send.findAllByType('Image' as any);
        expect(images.length).toBe(1);

        const octicons = send.findAllByType('Icon' as any);
        expect(octicons.some((n) => n.props?.name === 'arrow-up')).toBe(false);

        await screen.unmount();
    });

    it('shows a stop control while mic is enabled and active (no text)', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderDictationComposer(<AgentInput
                    sessionId="session-1"
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    // §2.3: a composer that owns the field's top-right corner moves
                    // dictation into it. This one hands the corner to the host, which is
                    // what keeps the microphone on the submit button.
                    fieldAccessory={<HostFieldAccessory />}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                />);

        await screen.pressByTestIdAsync('session-composer-send');
        await vi.waitFor(() => expect(recognition.start).toHaveBeenCalledOnce());
        const send = screen.findByTestId('session-composer-send');
        expect(send).toBeTruthy();
        if (!send) throw new Error('session-composer-send not found');
        const images = send.findAllByType('Image' as any);
        expect(images.length).toBe(0);

        const ionicons = send.findAllByType('Icon' as any);
        expect(ionicons.some((n) => n.props?.name === 'stop-circle')).toBe(true);

        const octicons = send.findAllByType('Icon' as any);
        expect(octicons.some((n) => n.props?.name === 'arrow-up')).toBe(false);

        await screen.unmount();
    });

    it('inserts one dictated utterance at the live selection without sending or starting conversational Voice', async () => {
        const { AgentInput } = await import('./AgentInput');
        const onChangeText = vi.fn();
        const onSend = vi.fn();

        const screen = await renderDictationComposer(<AgentInput
            sessionId="session-1"
            voiceAffordance="dictation"
            value=""
            placeholder="Type"
            onChangeText={onChangeText}
            onSend={onSend}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        const { VoiceComposerPlanetMount } = await import('@/components/voice/composer/VoiceComposerPlanetMount');
        const voiceMountType = 'type' in VoiceComposerPlanetMount ? VoiceComposerPlanetMount.type : VoiceComposerPlanetMount;
        expect(screen.root.findAll((node) => node.type === voiceMountType)).toHaveLength(0);
        expect(screen.findByTestId('agent-input-dictation')).not.toBeNull();
        await screen.pressByTestIdAsync('agent-input-dictation');
        await vi.waitFor(() => expect(recognition.start).toHaveBeenCalledOnce());
        await screen.update(<AgentInput
            sessionId="session-1"
            voiceAffordance="dictation"
            value="before selected after"
            placeholder="Type"
            onChangeText={onChangeText}
            onSend={onSend}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        const input = screen.root.findByType('MultiTextInput' as any);

        await act(async () => {
            input.props.onStateChange?.({
                text: 'before selected after',
                selection: { start: 7, end: 15 },
            });
        });
        await screen.pressByTestIdAsync('agent-input-dictation');

        expect(recognition.stop).toHaveBeenCalledOnce();
        expect(multiTextInputHandleMocks.setTextAndSelection).toHaveBeenLastCalledWith(
            'before dictated after',
            { start: 15, end: 15 },
        );
        expect(multiTextInputHandleMocks.focus).toHaveBeenCalled();
        expect(onChangeText).toHaveBeenLastCalledWith('before dictated after');
        expect(onSend).not.toHaveBeenCalled();

        await screen.unmount();
    });

    it('reports a completed Dictation attempt when no speech was detected', async () => {
        const { AgentInput } = await import('./AgentInput');
        recognition.text = '';

        const screen = await renderDictationComposer(<AgentInput
            sessionId="session-1"
            value="existing"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        await screen.pressByTestIdAsync('agent-input-dictation');
        await vi.waitFor(() => expect(recognition.start).toHaveBeenCalledOnce());
        await screen.pressByTestIdAsync('agent-input-dictation');

        expect(screen.getTextContent()).toContain('voiceAssistant.dictationNoSpeech');
        expect(screen.findByTestId('agent-input-dictation-recovery')).not.toBeNull();
        expect(modalAlertMock).not.toHaveBeenCalled();
        expect(multiTextInputHandleMocks.setTextAndSelection).not.toHaveBeenCalled();

        await screen.unmount();
    });

    it('does not stack a generic Dictation alert over the microphone permission prompt', async () => {
        const { AgentInput } = await import('./AgentInput');
        recognition.permission = 'denied';

        const screen = await renderDictationComposer(<AgentInput
            sessionId="session-1"
            value=""
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        await screen.pressByTestIdAsync('agent-input-dictation');

        expect(recognition.start).not.toHaveBeenCalled();
        expect(modalAlertMock).not.toHaveBeenCalled();

        await screen.unmount();
    });

    it('explains that conversational Voice must end before Dictation can start', async () => {
        const { AgentInput } = await import('./AgentInput');
        const { voiceCaptureAdmissionController } = await import('@/voice/runtime/input/VoiceCaptureAdmissionController');
        const conversation = voiceCaptureAdmissionController.acquire('conversation');
        if (conversation.status !== 'acquired') throw new Error('Expected the conversation to acquire its microphone');

        const screen = await renderDictationComposer(<AgentInput
            sessionId="session-1"
            value=""
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        try {
            await screen.pressByTestIdAsync('agent-input-dictation');
            expect(screen.getTextContent()).toContain('voiceAssistant.dictationErrors.microphoneOwnedByVoice');
            expect(recognition.start).not.toHaveBeenCalled();
            expect(modalAlertMock).not.toHaveBeenCalled();
        } finally { await screen.unmount(); conversation.lease.release(); }
    });

    it('presents and consumes an asynchronous Dictation capture failure', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderDictationComposer(<AgentInput
            sessionId="session-1"
            value=""
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);
        await screen.pressByTestIdAsync('agent-input-dictation');
        await vi.waitFor(() => expect(recognition.start).toHaveBeenCalledOnce());
        await act(async () => { recognition.listeners.get('error')?.({ error: 'audio-capture' }); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('settingsVoice.local.machineErrors.speech_recognition_unavailable'));
        const { voiceDictationController } = await import('@/voice/dictation/voiceDictationRuntime');
        expect(voiceDictationController.getSnapshot().failure).toBeUndefined();
        expect(modalAlertMock).not.toHaveBeenCalled();
        expect(multiTextInputHandleMocks.setTextAndSelection).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('agent-input-dictation-recovery-close');
        expect(screen.findByTestId('agent-input-dictation-recovery')).toBeNull();

        await screen.unmount();
    });

    it('keeps existing-session text visible until send acknowledgement', async () => {
        const { AgentInput } = await import('./AgentInput');

        const onChangeText = vi.fn();
        const onSend = vi.fn();

        const screen = await renderScreen(<AgentInput
            sessionId="session-1"
            value="Hello world"
            placeholder="Type"
            onChangeText={onChangeText}
            onSend={onSend}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        screen.pressByTestId('session-composer-send');

        expect(onSend).toHaveBeenCalledTimes(1);
        expect(onChangeText).not.toHaveBeenCalledWith('');

        await screen.unmount();
    });

    it('does not clear the session composer immediately when sending attachments', async () => {
        const { AgentInput } = await import('./AgentInput');

        const onChangeText = vi.fn();
        const onSend = vi.fn();

        const screen = await renderScreen(<AgentInput
            sessionId="session-1"
            value="Describe this image"
            placeholder="Type"
            onChangeText={onChangeText}
            onSend={onSend}
            hasSendableAttachments={true}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        screen.pressByTestId('session-composer-send');

        expect(onSend).toHaveBeenCalledTimes(1);
        expect(onChangeText).not.toHaveBeenCalledWith('');

        await screen.unmount();
    });

    it('blurs the existing-session composer when sending with text', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
            sessionId="session-1"
            value="Hello world"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        screen.pressByTestId('session-composer-send');

        expect(multiTextInputHandleMocks.blur).toHaveBeenCalledTimes(1);

        await screen.unmount();
    });

    it('does not blur the new-session composer when sending with text', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
            value="Hello world"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        screen.pressByTestId('new-session-composer-send');

        expect(multiTextInputHandleMocks.blur).not.toHaveBeenCalled();

        await screen.unmount();
    });

    it('keeps the session composer focused after sending when the person asked for that', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ localSettings: { ...storage.getState().localSettings, composerKeepFocusAfterSend: true } });
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
            sessionId="session-1"
            value="Hello world"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        screen.pressByTestId('session-composer-send');

        expect(multiTextInputHandleMocks.blur).not.toHaveBeenCalled();
        expect(multiTextInputHandleMocks.focus).toHaveBeenCalled();
        await screen.unmount();
    });

    // Owner 2026-11-11 (phone 05–07): 0.2's accessory above the composer, a chevron that lowers the keyboard and a pin
    // that keeps it across sends, was missing; the new-session composer had neither.
    it('shows the keyboard accessory above a new-session composer only while the soft keyboard is open', async () => {
        const { AgentInput } = await import('./AgentInput');
        const render = () => <AgentInput
            value="Hello world"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={() => {}}
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />;
        const closed = await renderScreen(render());
        expect(closed.findByTestId('agent-input-keep-keyboard')).toBeNull();
        expect(closed.findByTestId('agent-input-dismiss-keyboard')).toBeNull();
        await closed.unmount();

        softKeyboard.height = 291;
        const screen = await renderScreen(render());
        expect(screen.findByTestId('agent-input-dismiss-keyboard')).not.toBeNull();
        expect(screen.findByTestId('agent-input-keep-keyboard')?.props.accessibilityState).toEqual({ checked: false });
        await screen.unmount();
    });

    it('offers Send and start another from the new-session send menu, and sends with that choice', async () => {
        const onSend = vi.fn();
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
            value="Hello world"
            placeholder="Type"
            onChangeText={() => {}}
            onSend={onSend}
            newSessionAfterSendMode="open"
            autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
        />);

        const send = screen.findByTestId('new-session-composer-send');
        await act(async () => { send?.props.onAccessibilityAction({ nativeEvent: { actionName: 'longpress' } }); });
        await screen.pressByTestIdAsync('agent-input-send-option-startAnother');

        expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ afterSend: 'startAnother' }));
        await screen.unmount();
    });

    it('does not leave raw string children under non-Text host views on web', async () => {
        const { AgentInput } = await import('./AgentInput');

        const screen = await renderScreen(<AgentInput
                    value=""
                    placeholder="Type"
                    onChangeText={() => {}}
                    onSend={() => {}}
                    autocompleteKinds={[]}
                    autocompleteSuggestions={async () => []}
                    machineName="Machine"
                    currentPath="/tmp/project"
                    permissionMode="default"
                    onPermissionModeChange={() => {}}
                    agentType="codex"
                    onAgentClick={() => {}}
                />);

        expect(collectUnexpectedRawTextNodes(screen.tree.toJSON())).toEqual([]);
        await screen.unmount();
    });
});

describe('AgentInput human typing presence', () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        cleanups.splice(0).reverse().forEach((cleanup) => cleanup());
    });

    async function openComposer() {
        const { AgentInput } = await import('./AgentInput');
        const { SessionHumanPresenceVisibleReplaceV1Schema} = await import('@happier-dev/protocol/sessions');
        const { attachSessionHumanPresenceSocket } = await import('@/sync/domains/session/humanPresence/sessionHumanPresenceRuntime');
        const { markSessionSurfaceHidden, markSessionSurfaceVisible } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const sent: unknown[] = [];
        markSessionSurfaceVisible('typing-session', 'typing-home');
        cleanups.push(() => markSessionSurfaceHidden('typing-session', 'typing-home'));
        cleanups.push(attachSessionHumanPresenceSocket({
            serverId: 'typing-home',
            accountId: 'typing-self',
            transport: {
                isConnected: () => true,
                subscribeStatus: () => () => {},
                subscribeSnapshot: () => () => {},
                sendWithAck: async (_event, payload) => ({
                    v: 1,
                    ok: true,
                    admittedSessionIds: SessionHumanPresenceVisibleReplaceV1Schema.parse(payload).sessionIds,
                }),
                send: (event, payload) => {
                    if (event === 'session-human-presence:typing-set') sent.push(payload);
                },
            },
        }));
        const initialProps = {
            sessionId: 'typing-session',
            sessionTypingPresence: { serverId: 'typing-home', canSubmitAgentInput: true },
            value: 'Saved draft',
            placeholder: 'Type',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
        };
        const screen = await renderScreen(<AgentInput {...initialProps} />);
        const input = () => screen.root.findByProps({ testID: 'session-composer-input' });
        const focus = async () => act(async () => { input().props.onFocus(); });
        const edit = async (text: string) => act(async () => {
            input().props.onStateChange({ text, selection: { start: text.length, end: text.length } });
            input().props.onChangeText(text);
        });
        return { screen, sent, input, focus, edit, initialProps, AgentInput };
    }

    it('publishes only actual focused edits and clears on blur without transmitting draft content', async () => {
        const { screen, sent, input, focus, edit, initialProps, AgentInput } = await openComposer();
        expect(sent).toEqual([]);
        await focus();
        await screen.update(<AgentInput {...initialProps} value="Hydrated replacement" />);
        await act(async () => {
            input().props.onStateChange({ text: 'Hydrated replacement', selection: { start: 0, end: 0 } });
        });
        expect(sent).toEqual([]);
        await edit('Private composing text');
        expect(sent).toEqual([{ v: 1, sessionId: 'typing-session', typing: true }]);
        await act(async () => { input().props.onBlur(); });
        expect(sent.at(-1)).toEqual({ v: 1, sessionId: 'typing-session', typing: false });
        await edit('Not focused');
        expect(sent).toHaveLength(2);
        await screen.unmount();
    });

    it.each(['clear', 'send', 'access loss', 'disabled', 'hidden', 'session change', 'unmount'] as const)(
        'stops active typing on %s', async (reason) => {
            const { screen, sent, focus, edit, initialProps, AgentInput } = await openComposer();
            await focus();
            await edit('Composing');
            expect(sent.at(-1)).toEqual({ v: 1, sessionId: 'typing-session', typing: true });
            if (reason === 'clear') await edit('   ');
            if (reason === 'send') await screen.pressByTestIdAsync('session-composer-send');
            if (reason === 'access loss') await screen.update(<AgentInput {...initialProps}
                sessionTypingPresence={{ serverId: 'typing-home', canSubmitAgentInput: false }} />);
            if (reason === 'disabled') await screen.update(<AgentInput {...initialProps} disabled />);
            if (reason === 'hidden') await screen.update(<AgentInput {...initialProps} surfacePresentation={{ get: () => false, subscribe: () => () => {} }} />);
            if (reason === 'session change') await screen.update(<AgentInput {...initialProps} sessionId="another-session" />);
            if (reason === 'unmount') await screen.unmount();
            expect(sent.at(-1)).toEqual({ v: 1, sessionId: 'typing-session', typing: false });
            if (reason !== 'unmount') await screen.unmount();
        },
    );

    it('never starts for view-only or sessionless composers', async () => {
        const { screen, sent, focus, edit, initialProps, AgentInput } = await openComposer();
        await screen.update(<AgentInput {...initialProps}
            sessionTypingPresence={{ serverId: 'typing-home', canSubmitAgentInput: false }} />);
        await focus();
        await edit('Read-only');
        expect(sent).toEqual([]);
        await screen.update(<AgentInput {...initialProps} sessionId={undefined} />);
        const input = screen.root.findByProps({ testID: 'new-session-composer-input' });
        await act(async () => {
            input.props.onFocus();
            input.props.onStateChange({ text: 'New Session', selection: { start: 11, end: 11 } });
        });
        expect(sent).toEqual([]);
        await screen.unmount();
    });

    it('keeps another active input typing when an idle composer for the same Session mounts and unmounts', async () => {
        const { screen, sent, focus, edit, initialProps, AgentInput } = await openComposer();
        await focus();
        await edit('Active input');
        const idle = await renderScreen(<AgentInput {...initialProps} value="" />);
        await idle.unmount();
        expect(sent).toEqual([{ v: 1, sessionId: 'typing-session', typing: true }]);
        await screen.unmount();
        expect(sent.at(-1)).toEqual({ v: 1, sessionId: 'typing-session', typing: false });
    });
});
