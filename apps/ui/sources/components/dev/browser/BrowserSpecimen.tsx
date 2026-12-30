import { presentBrowserBridgeStatus } from '@/components/browser/tabGroups/useBrowserBridgeStatus';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { DEFAULT_BROWSER_CONTEXT_TEXT_CAPABILITIES, type BrowserContextCapabilities, type BrowserRecordingCapabilities } from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import type { BrowserEventV1} from '@happier-dev/protocol/browser/events/v1';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';

import type { BrowserBridgeTabGroupSummaryV1 } from '@happier-dev/protocol/actions/browserBridgeActions';
import { BrowserShell } from '@/components/browser/BrowserShell';
import { BrowserTargetSwitcher } from '@/components/browser/surfaces/BrowserTargetSwitcher';
import { BrowserTabGroupsView, TabGroupCardView } from '@/components/browser/tabGroups/BrowserTabGroupsView';
import { ItemList } from '@/components/ui/lists/ItemList';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import { createBrowserAutomationControlService } from '@/sync/domains/browser/automation';
import type { BrowserLaunchpadRow } from '@/sync/domains/browser/targets';
import { createBrowserContextState } from '@/sync/domains/browser/context';
import { applyBrowserControlEvent, createBrowserControlState, type BrowserControlState } from '@/sync/domains/browser/control';
import { applyBrowserRecordingSessionSnapshot, createBrowserRecordingState } from '@/sync/domains/browser/recording';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useStorage } from '@/sync/domains/state/storage';
import type { BrowserShellAgentPresence } from '@/components/browser/copresence/BrowserShellPresence';
import type { BrowserStreamedSurfaceRuntime } from '@/components/browser/adapters/BrowserStreamedTarget';
import type { BrowserSandboxInstallOutcome } from '@/sync/domains/browser/firstUse/browserFirstUse';

import type { BrowserDiagnosticsInteractionControls } from '@/components/browser/diagnostics';

import { buildSpecimenDiagnosticsState } from './diagnosticsSpecimenEvents';
import { LUMEN_LOGIN_FRAME_DARK, LUMEN_LOGIN_FRAME_LIGHT } from './lumenLoginFrame';

/**
 * Dev-only specimen of the browser surfaces in lab `browser` (Q, A, K/H, ST) drawn through the real
 * `BrowserShell` at static props, so the lab and the app can be compared side by side without a
 * managed Chromium or a live stream. The streamed frame is the lab's own page (a fixture); the
 * controller state is driven through the real automation owner (a registered test owner stands in
 * for the daemon's controller events, W2C).
 */
const NOOP = () => undefined;
const SESSION = 'browser_session_specimen';

const LUMEN_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;font:13px -apple-system,Inter,sans-serif;background:#F4F2EE;color:#1D1B1A}
@media (prefers-color-scheme:dark){html,body{background:#161413;color:#ECE9E6}.f{background:#211E1C!important;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12)!important}}
main{height:100%;display:grid;place-items:center}.c{width:300px;display:flex;flex-direction:column;gap:10px}
.b{display:flex;align-items:center;gap:8px;font-weight:650;font-size:14px}.b i{width:22px;height:22px;border-radius:6px;background:linear-gradient(140deg,#41D1FF,#BD34FE)}
h4{margin:0;font-size:20px;font-weight:660}p{margin:0 0 6px;opacity:.6}.l{font-size:11.5px;font-weight:600;opacity:.75;margin-bottom:-4px}
.f{height:34px;border-radius:8px;background:#fff;box-shadow:inset 0 0 0 1px rgba(0,0,0,.14);display:flex;align-items:center;padding:0 10px;opacity:.6}
.g{height:36px;border-radius:8px;background:#5B3DF5;color:#fff;display:grid;place-items:center;font-weight:620;margin-top:4px}.a{text-align:center;opacity:.55;font-size:11.5px}
</style></head><body><main><div class="c"><div class="b"><i></i>Lumen</div><h4>Sign in</h4><p>Welcome back. Use your work email.</p><span class="l">Email</span><div class="f">you@company.com</div><span class="l">Password</span><div class="f"></div><div class="g">Sign in</div><div class="a">No account? Create one</div></div></main></body></html>`;
const LUMEN_URL = `data:text/html;charset=utf-8,${encodeURIComponent(LUMEN_HTML)}`;

/** Public reference content for the recording fixture, without a sign-in form or account data. */
function domainReferenceFrame(dark: boolean): string {
    const page = dark ? '#1c1a19' : '#fbfaf7';
    const text = dark ? '#ece9e6' : '#1d1b1a';
    const muted = dark ? '#b2aaa5' : '#625e59';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="450" viewBox="0 0 720 450">
<rect width="720" height="450" fill="${page}"/><g font-family="system-ui, sans-serif" fill="${text}">
<text x="48" y="65" font-size="20" font-weight="600">Internet Assigned Numbers Authority</text>
<path d="M48 91H672M48 196H672M48 274H672M48 352H672" stroke="${muted}" opacity=".26"/>
<text x="48" y="146" font-size="38" font-weight="650">Domain Names</text>
<text x="48" y="177" font-size="17" fill="${muted}">Reference information about the Domain Name System</text>
<text x="48" y="239" font-size="21">Root Zone Database</text>
<text x="48" y="317" font-size="21">Top-Level Domains</text>
<text x="48" y="395" font-size="21">Special-Use Domain Names</text></g></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const CONTEXT_CAPABILITIES = {
    enabled: true,
    available: true,
    supportedContextKinds: ['browserPageReference', 'browserAnnotation'],
    supportedAdapterKinds: ['externalUrl', 'localPreview', 'chromiumSidecar'],
    screenshot: { supported: true, requiresAttachmentUploads: true, maxBytes: 5_000_000 },
    text: DEFAULT_BROWSER_CONTEXT_TEXT_CAPABILITIES,
} as unknown as BrowserContextCapabilities;

const RECORDING_CAPABILITIES = {
    enabled: true,
    attachmentsEnabled: true,
    available: true,
    supportedCaptureKinds: ['nativeViewCapture', 'cdpScreencast', 'streamFrameCapture'],
    supportedMimeTypes: ['video/webm'],
    supportedAdapterKinds: ['externalUrl', 'chromiumSidecar'],
    maxFps: 12,
    audioSupported: false,
    cursorOverlaySupported: true,
    actionTimelineChaptersSupported: true,
    supportedRetentionClasses: ['preSend', 'attached'],
    disabledReasons: [],
    policyDeniedReasons: [],
} satisfies BrowserRecordingCapabilities;

type Controller = 'idle' | 'agent' | 'stopping' | 'human' | 'unsure';

/** The "Sign in" button in the stream fixture, normalized to the page (the daemon's `activeTarget`). */
const SIGN_IN_TARGET = { x: 0.5, y: 0.6319, width: 0.5, height: 0.045 } as const;
/** The Email field in the same fixture: the motion frame's second target, so the hand has somewhere to travel. */
const EMAIL_TARGET = { x: 0.5, y: 0.4719, width: 0.5, height: 0.0425 } as const;

/**
 * The daemon controller a streamed view reports (`controllerChanged`, W2C/W9/W10), per frame: the
 * agent clicking Sign in, the takeover still settling, the person driving, and the person driving
 * after an interrupted click whose effect the input owner could not confirm.
 */
function controllerState(controller: Controller, target: 'signIn' | 'email' = 'signIn') {
    const view = { browserSessionId: SESSION, viewId: 'view_1' };
    switch (controller) {
        case 'idle':
            return null;
        case 'agent':
            return target === 'email'
                ? { ...view, controller: 'agent', controlEpoch: 1, activeAutomationRequestId: 'specimen_fill', activeActionKind: 'fill', activeTarget: EMAIL_TARGET }
                : { ...view, controller: 'agent', controlEpoch: 1, activeAutomationRequestId: 'specimen_click', activeActionKind: 'click', activeTarget: SIGN_IN_TARGET };
        case 'stopping':
            return { ...view, controller: 'human', controlEpoch: 2, interruptionSettling: true };
        case 'human':
            return { ...view, controller: 'human', controlEpoch: 2, uncertain: false };
        case 'unsure':
            return { ...view, controller: 'human', controlEpoch: 2, uncertain: true };
    }
}

function buildState(kind: 'external' | 'streamed' | 'none', controller: Controller = 'idle', target: 'signIn' | 'email' = 'signIn', recording = false, chrome?: ChromeFixture): BrowserControlState {
    if (kind === 'none') return createBrowserControlState();
    const pageUrl = kind === 'external' ? LUMEN_URL : recording ? 'https://www.iana.org/' : 'http://localhost:5173/login';
    const viewTarget: BrowserViewTargetV1 = {
        kind: 'externalUrl',
        targetId: 'lumen',
        url: pageUrl,
        display: { title: recording ? 'Domain Names' : 'Lumen · Sign in', addressLabel: recording ? 'iana.org' : 'localhost:5173' },
    } as BrowserViewTargetV1;
    const adapterKind = kind === 'external' ? 'externalUrl' : chrome ? 'userBrowserExtension' : 'chromiumSidecar';
    const engineKind = kind === 'external' ? 'webIframe' : 'streamedSurface';
    const controlled = kind === 'streamed' ? controllerState(controller, target) : null;
    const events: readonly BrowserEventV1[] = [
        { kind: 'sessionCreated', eventId: 'e1', browserSessionId: SESSION, profileId: 'profile_1', occurredAt: 1 },
        {
            kind: 'viewOpened',
            eventId: 'e2',
            browserSessionId: SESSION,
            viewId: 'view_1',
            target: viewTarget,
            platform: 'web',
            currentUrl: pageUrl,
            adapterKind,
            engineKind,
            adapterCapabilities: {
                ...buildBrowserAdapterCapabilities({
                    adapterKind,
                    supportedTargetKinds: ['externalUrl'],
                    supportedRenderEngines: [engineKind],
                }),
                navigation: { canNavigate: true, canGoBack: true, canGoForward: false, canReload: true, canStop: false },
            },
            occurredAt: 2,
        },
        { kind: 'viewFocused', eventId: 'e3', browserSessionId: SESSION, viewId: 'view_1', occurredAt: 3 },
        {
            kind: 'navigationFinished',
            eventId: 'e4',
            browserSessionId: SESSION,
            viewId: 'view_1',
            navigationGeneration: 0,
            url: pageUrl,
            occurredAt: 4,
        },
        ...(controlled ? [{ kind: 'controllerChanged', eventId: 'e5', browserSessionId: SESSION, viewId: 'view_1', state: controlled, occurredAt: 5 }] : []),
        ...(chrome && chrome !== 'live' ? [{ kind: 'adapterUnavailable', eventId: 'e6', browserSessionId: SESSION, viewId: 'view_1', adapterKind, reasonCode: chrome, occurredAt: 6 }] : []),
    ] as unknown as readonly BrowserEventV1[];
    return events.reduce((state, event) => applyBrowserControlEvent(state, event), createBrowserControlState());
}

/** The person's Chrome: live, or ended for the reason its adapter gave. */
type ChromeFixture = 'live' | 'extension_disconnected' | 'tab_closed' | 'user_revoked';

const TAB_GROUPS: readonly BrowserBridgeTabGroupSummaryV1[] = [
    { browserSessionId: SESSION, groupId: 1, sessionId: SESSION, title: 'happier · Auth refactor', tabCount: 3, color: 'blue' },
    { browserSessionId: 'session_billing', groupId: 2, sessionId: 'session_billing', title: 'happier · Billing QA', tabCount: 2, color: 'orange' },
];

/** The phone's Tab groups page in each of its states, drawn through the page's own view and cards. */
function TabGroupsSpecimen(props: Readonly<{ state: 'working' | 'paused' | 'skipped' | 'empty' | 'offline' | 'coldOffline' | 'notInstalled'; underPageHead?: boolean }>) {
    const { theme } = useUnistyles();
    const frameUrl = theme.dark ? LUMEN_LOGIN_FRAME_DARK : LUMEN_LOGIN_FRAME_LIGHT;
    const [nowMs] = React.useState(Date.now);
    const notInstalled = props.state === 'notInstalled';
    const offline = props.state === 'offline' || props.state === 'coldOffline' || notInstalled;
    const status = notInstalled ? 'not_installed' : offline ? 'disconnected' : 'connected';
    const [auth, billing] = TAB_GROUPS;
    const groups = props.state === 'empty' || props.state === 'coldOffline' || notInstalled ? [] : [
        { ...auth!, lastStep: { kind: 'click' as const, target: 'Sign in', at: nowMs },
            ...(props.state === 'paused' ? { pausedTabCount: 1 } : {}),
            ...(props.state === 'skipped' ? { skippedTabs: [{ tabId: 9, title: 'Settings', reason: 'browser_page' as const }, { tabId: 10, title: 'Help center', reason: 'daemon_unavailable' as const }] } : {}) },
        { ...billing!, lastStep: { kind: 'scroll' as const, at: nowMs - 8 * 60_000 },
            ...(props.state === 'skipped' ? { tabCount: 1, skippedTabs: [{ tabId: 11, title: 'Invoices', reason: 'daemon_unavailable' as const }] } : {}) },
    ];
    return <ItemList>
        <BrowserTabGroupsView presentation={presentBrowserBridgeStatus(status, null, NOOP)} underPageHead={props.underPageHead} automationAvailable={!offline} machineName="MacBook Pro" groups={groups}
            bridge={{ status, attachedTabCount: groups.length }}
            renderGroup={group => <TabGroupCardView group={group} seenAtMs={offline ? nowMs - 12 * 60_000 : null}
                pictureUrl={group.browserSessionId === SESSION ? frameUrl : domainReferenceFrame(theme.dark)} onOpen={NOOP} />} />
    </ItemList>;
}

/** The phone Browser tab's launchpad (lab W): Running previews and Recent pages. */
const LAUNCHPAD_ROWS = [
    { id: 'web', section: 'running', sourceKind: 'localService', title: 'web', subtitle: 'localhost:5173 · Vite', detail: '', target: { kind: 'externalUrl', targetId: 'web', url: 'http://localhost:5173/' }, disabledReason: null, lastSeenAt: 3 },
    { id: 'storybook', section: 'running', sourceKind: 'localService', title: 'storybook', subtitle: 'localhost:6006 · Detected', detail: '', target: { kind: 'externalUrl', targetId: 'storybook', url: 'http://localhost:6006/' }, disabledReason: null, lastSeenAt: 2 },
    { id: 'docs', section: 'recent', sourceKind: 'recent', title: 'Docs · Sessions', subtitle: 'localhost:3000/docs/sessions', detail: '', target: { kind: 'externalUrl', targetId: 'docs', url: 'http://localhost:3000/docs/sessions' }, disabledReason: null, lastSeenAt: 1 },
    { id: 'settings', section: 'recent', sourceKind: 'recent', title: 'Settings · Appearance', subtitle: 'localhost:5173/settings/appearance', detail: '', target: { kind: 'externalUrl', targetId: 'settings', url: 'http://localhost:5173/settings/appearance' }, disabledReason: null, lastSeenAt: 0 },
] as unknown as readonly BrowserLaunchpadRow[];
const NO_LAUNCHPAD_ROWS: readonly BrowserLaunchpadRow[] = [];

const DAEMON_CONTROL = { sendCommand: async () => ({ ok: false, reason: 'unavailable' } as const) };

const BROWSER_ENABLED = {
    featureId: 'browser',
    state: 'enabled',
    blockedBy: null,
    blockerCode: 'none',
    diagnostics: [],
    evaluatedAt: 1,
    scope: { scopeKind: 'runtime' },
} satisfies NonNullable<React.ComponentProps<typeof BrowserShell>['browserFeatureDecision']>;

type StreamFixture = 'live' | 'connecting' | 'stalled' | 'ended' | 'unavailable';

/**
 * What the page asks of the person (human input): its dialog, file request and downloads as the
 * daemon projects them on the stream, and whether this viewer is the one in control. `letterbox`
 * draws a page another viewer's phone has sized (390 × 844).
 */
type HumanInputFixture = Readonly<{
    interaction?: NonNullable<NonNullable<BrowserStreamedSurfaceRuntime['input']>['interaction']>;
    controlling: boolean;
    letterbox?: boolean;
    editable?: boolean;
}>;

const NO_INTERACTION: NonNullable<HumanInputFixture['interaction']> = { dialog: null, fileChooser: null, downloads: [] };

function humanInput(fixture: HumanInputFixture): NonNullable<BrowserStreamedSurfaceRuntime['input']> {
    return {
        sourceId: 'specimen-source',
        streamId: 'specimen-stream',
        send: NOOP,
        sendInput: NOOP,
        saveDownload: NOOP,
        viewerInput: { controlling: fixture.controlling, controlEpoch: 2 },
        viewport: fixture.letterbox ? { width: 390, height: 844, deviceScaleFactor: 3 } : null,
        editableTarget: fixture.editable ? { editable: true, inputMode: 'email', multiline: false, secret: false } : null,
        interaction: fixture.interaction ?? NO_INTERACTION,
    };
}

function streamRuntime(fixture: StreamFixture, frameUrl: string, lastFrameAtMs?: number) {
    if (fixture === 'unavailable') return { machineName: 'MacBook Pro', playerState: null };
    const base = { selectedCodec: 'image.frame.v1', activeRenderer: 'mjpeg', decodedFrames: 1, droppedFrames: 0, bufferedBytes: 0, ...(lastFrameAtMs ? { lastFrameAtMs } : {}) } as const;
    switch (fixture) {
        case 'connecting':
            return { machineName: 'MacBook Pro', playerState: { ...base, phase: 'opening' as const } };
        case 'stalled':
            return { machineName: 'MacBook Pro', playerState: { ...base, phase: 'reconnecting' as const, lastFrameUrl: frameUrl } };
        case 'ended':
            return { machineName: 'MacBook Pro', playerState: { ...base, phase: 'stopped' as const, lastFrameUrl: frameUrl } };
        case 'live':
            return { machineName: 'MacBook Pro', playerState: { ...base, phase: 'playing' as const, lastFrameUrl: frameUrl } };
    }
}

/**
 * The agent identity the specimen's browser belongs to, through the same `useBrowserSessionAgentIdentity`
 * path production uses: a real Claude Session from this client's store when one is there, else the
 * Claude catalog identity (the capture context has no signed-in account, so its store is empty).
 */
function useSpecimenAgent(): BrowserShellAgentPresence {
    const sessionId = useStorage((state) => {
        for (const session of Object.values(state.sessions ?? {})) {
            if (session && readSessionPresentationAgentId(session) === 'claude') return session.id;
        }
        return null;
    });
    return React.useMemo(() => ({ sessionId: sessionId ?? 'specimen_session', knownAgentId: 'claude' }), [sessionId]);
}

function SpecimenShell(props: Readonly<{
    kind: 'external' | 'streamed' | 'none';
    controller: Controller;
    stream?: StreamFixture;
    target?: 'signIn' | 'email';
    /** The machine has no managed Chromium yet; `rows: false` is a launchpad with nothing detected. */
    prerequisite?: Readonly<{ rows: boolean }>;
    /** The typed first-use state of the agent's open, with what allowing the sandbox answers. */
    firstUse?: NonNullable<BrowserStreamedSurfaceRuntime['firstUse']>;
    sandboxAnswer?: BrowserSandboxInstallOutcome;
    human?: HumanInputFixture;
    /** Diagnostics for this view (open the drawer from ⋯). */
    diagnostics?: 'enabled' | 'disabled';
    recording?: boolean;
    /** The page is a tab of the person's Chrome, named by the target switcher above it. */
    chrome?: ChromeFixture;
}>) {
    const { theme } = useUnistyles();
    const frameUrl = props.recording ? domainReferenceFrame(theme.dark)
        : theme.dark ? LUMEN_LOGIN_FRAME_DARK : LUMEN_LOGIN_FRAME_LIGHT;
    const state = React.useMemo(() => buildState(props.kind, props.controller, props.target, props.recording, props.chrome), [props.chrome, props.controller, props.kind, props.target, props.recording]);
    const recordingState = React.useMemo(() => {
        const state = createBrowserRecordingState();
        return props.recording ? applyBrowserRecordingSessionSnapshot(state, {
            v: 1, recordingId: 'lumen-recording', browserSessionId: SESSION, viewId: 'view_1', profileId: 'profile_1',
            targetKind: 'externalUrl', adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface',
            captureKind: 'streamFrameCapture', fidelity: 'streamFrame', startedAtMs: Date.now() - 42_000,
            navigationGenerationStart: 0, status: 'recording', durationMs: 42_000, byteSize: 0, frameCount: 0,
            fps: RECORDING_CAPABILITIES.maxFps, mimeType: 'video/webm', retentionClass: 'preSend',
            redactionLevel: 'metadataOnly', policyState: 'allowed', actionChapters: [], relatedReferences: [],
        }) : state;
    }, [props.recording]);
    const controlService = React.useMemo(() => createBrowserAutomationControlService({ nowMs: () => 10_000 }), []);
    const [contextState, setContextState] = React.useState(createBrowserContextState);
    const agent = useSpecimenAgent();
    const diagnostics = React.useMemo(() => props.diagnostics
        ? specimenDiagnostics(props.diagnostics === 'enabled' ? SPECIMEN_INTERACTION_ENABLED : SPECIMEN_INTERACTION_DISABLED)
        : undefined, [props.diagnostics]);
    return (
        <BrowserShell
            browserSessionId={SESSION}
            platform="web"
            state={state}
            onCommand={NOOP}
            browserContext={{
                state: contextState,
                contextCapabilities: CONTEXT_CAPABILITIES,
                attachmentsUploadsEnabled: true,
                onStateChange: setContextState,
                nowMs: () => 10_000,
                daemonControl: DAEMON_CONTROL,
            }}
            launchpadRows={props.prerequisite?.rows === false ? NO_LAUNCHPAD_ROWS : LAUNCHPAD_ROWS}
            browserFeatureDecision={BROWSER_ENABLED}
            allowExternalUrlBrowsing
            onOpenTarget={NOOP}
            onNavigateInPlace={NOOP}
            onOpenPageInBrowser={props.chrome ? async () => undefined : undefined}
            headerAccessory={props.chrome ? <BrowserTargetSwitcher selectedTarget="userBrowser" extensionConnected={props.chrome !== 'extension_disconnected'}
                extensionAutomationAvailable={props.chrome !== 'extension_disconnected'}
                group={TAB_GROUPS[0]} machineName="MacBook Pro" session={{ id: SESSION, title: 'Auth refactor' }}
                onSelectTarget={NOOP} bridgePresentation={presentBrowserBridgeStatus(props.chrome !== 'extension_disconnected' ? 'connected' : props.stream === 'unavailable' ? 'not_installed' : 'disconnected', null, NOOP)} /> : null}
            browserRecording={{
                state: recordingState,
                recordingCapabilities: RECORDING_CAPABILITIES,
                enabled: true,
                onStartRecording: NOOP,
                onStopRecording: NOOP,
                onCancelRecording: NOOP,
            }}
            browserAutomation={{ controlService, enabled: true }}
            browserDiagnostics={diagnostics}
            agent={agent}
            onAllowBrowserSandbox={props.sandboxAnswer ? () => Promise.resolve(props.sandboxAnswer ?? null) : undefined}
            streamedBrowserRuntime={props.firstUse
                ? { machineName: 'MacBook Pro', playerState: null, firstUse: props.firstUse, onRetry: NOOP,
                    ...(props.firstUse === 'preparing' || props.firstUse === 'opening' ? { firstUseTargetUrl: 'http://localhost:5173/login' } : {}) }
                : props.prerequisite
                ? { machineName: 'MacBook Pro', playerState: null, unavailableReason: 'managed_package_missing' as const, onRetry: NOOP }
                : props.kind === 'streamed' ? { ...streamRuntime(props.stream ?? 'live', frameUrl, props.chrome && props.chrome !== 'live' ? Date.now() - 12 * 60_000 : undefined),
                    ...(props.human ? { input: humanInput(props.human) } : {}) } : null}
            testID={`browser-specimen-shell`}
        />
    );
}

/** Dev-only: Diagnostics with the page's tools allowed (an eval history) or still off (the Allow line). */
const SPECIMEN_INTERACTION_ENABLED: BrowserDiagnosticsInteractionControls = {
    state: 'enabled',
    ownerOnly: true,
    canEnable: true,
    pickerState: 'idle',
    onDisableInteraction: NOOP,
    onStartElementPicker: NOOP,
    evalConsole: {
        entries: [
            { evalRequestId: 'ev1', expression: "localStorage.getItem('lumen.theme')", objectGroupId: 'g1', status: 'completed',
                result: { type: 'string', value: 'dark', preview: [] } },
            { evalRequestId: 'ev2', expression: 'window.__LUMEN_FLAGS__', objectGroupId: 'g1', status: 'completed',
                result: { type: 'object', objectId: 'obj_flags', className: 'Object', description: 'Object', preview: [] } },
            { evalRequestId: 'ev3', expression: 'await fetch("/api/session").then(r => r.status)', objectGroupId: 'g1', status: 'failed', errorCode: 'eval_rejected' },
        ],
        objectProperties: {},
        onSubmitExpression: () => true,
        onExpandObject: () => true,
        onCancelEval: () => {},
    },
};
const SPECIMEN_INTERACTION_DISABLED: BrowserDiagnosticsInteractionControls = {
    state: 'disabled', ownerOnly: true, canEnable: true, pickerState: 'idle', onEnableInteraction: NOOP,
};

function specimenDiagnostics(interaction: BrowserDiagnosticsInteractionControls) {
    return {
        state: buildSpecimenDiagnosticsState(),
        interaction,
        requestEval: () => true,
        requestGetProperties: () => true,
        requestReleaseObjectGroup: () => true,
    };
}

type Frame = Readonly<{ id: string; title: string; render: () => React.ReactElement }>;

type MotionStep = Readonly<{ id: string; controller: Controller; stream: StreamFixture; target?: 'signIn' | 'email' }>;

/** The motion frame's steps, in the order a takeover happens (agent → stopping → you → hand back). */
const MOTION_STEPS: readonly MotionStep[] = [
    { id: 'idle', controller: 'idle', stream: 'live' },
    { id: 'agent', controller: 'agent', stream: 'live' },
    { id: 'agentEmail', controller: 'agent', stream: 'live', target: 'email' },
    { id: 'stopping', controller: 'stopping', stream: 'live' },
    { id: 'human', controller: 'human', stream: 'live' },
    { id: 'stalled', controller: 'agent', stream: 'stalled' },
    { id: 'connecting', controller: 'agent', stream: 'connecting' },
];

/**
 * M · motion: one mounted shell whose controller and stream move through the takeover, so a capture
 * can record each transition frame by frame (the steps are dev buttons above the frame).
 */
function MotionSpecimen() {
    const [step, setStep] = React.useState<MotionStep>(MOTION_STEPS[1]!);
    return (
        <View style={styles.motion}>
            <View style={styles.motionControls}>
                {MOTION_STEPS.map((candidate) => (
                    <RoundButton
                        key={candidate.id}
                        size="small"
                        display={candidate.id === step.id ? 'default' : 'secondary'}
                        title={candidate.id}
                        testID={`browser-specimen-M-step-${candidate.id}`}
                        onPress={() => setStep(candidate)}
                    />
                ))}
            </View>
            <View style={styles.frameBody}>
                <SpecimenShell kind="streamed" controller={step.controller} stream={step.stream} target={step.target} />
            </View>
        </View>
    );
}

const FRAMES: readonly Frame[] = [
    // Q draws the page as the stream fixture so the address reads like the lab's (an iframe of a
    // data: URL would show `data:` in the field); the chrome is the same shell either way.
    { id: 'Q', title: 'Q · quiet chrome', render: () => <SpecimenShell kind="streamed" controller="idle" /> },
    { id: 'R', title: 'Recording a Browser view', render: () => <SpecimenShell kind="streamed" controller="idle" recording /> },
    { id: 'QD', title: 'Q · Diagnostics, tools allowed', render: () => <SpecimenShell kind="streamed" controller="idle" diagnostics="enabled" /> },
    { id: 'QDo', title: 'Q · Diagnostics, tools off', render: () => <SpecimenShell kind="streamed" controller="idle" diagnostics="disabled" /> },
    { id: 'A', title: 'A · the agent is browsing', render: () => <SpecimenShell kind="streamed" controller="agent" /> },
    { id: 'K', title: 'K · stopping', render: () => <SpecimenShell kind="streamed" controller="stopping" /> },
    { id: 'H', title: 'H · you have control', render: () => <SpecimenShell kind="streamed" controller="human" /> },
    { id: 'U', title: 'U · last action uncertain', render: () => <SpecimenShell kind="streamed" controller="unsure" /> },
    { id: 'W', title: 'W · launchpad', render: () => <SpecimenShell kind="none" controller="idle" /> },
    { id: 'WM', title: 'W · launchpad, Chromium not installed', render: () => <SpecimenShell kind="none" controller="idle" prerequisite={{ rows: true }} /> },
    { id: 'WN', title: 'W · empty launchpad, Chromium not installed', render: () => <SpecimenShell kind="none" controller="idle" prerequisite={{ rows: false }} /> },
    { id: 'FUp', title: 'First use · preparing the browser', render: () => <SpecimenShell kind="none" controller="idle" prerequisite={{ rows: false }} firstUse="preparing" /> },
    { id: 'FUo', title: 'First use · waiting for the page', render: () => <SpecimenShell kind="none" controller="idle" prerequisite={{ rows: false }} firstUse="opening" /> },
    { id: 'FUf', title: 'First use · install failed', render: () => <SpecimenShell kind="none" controller="idle" prerequisite={{ rows: false }} firstUse="installFailed" /> },
    { id: 'FUs', title: 'First use · sandbox unavailable', render: () => <SpecimenShell kind="none" controller="idle" prerequisite={{ rows: false }} firstUse="sandboxUnavailable" sandboxAnswer={{ status: 'installed' }} /> },
    { id: 'FUq', title: 'First use · sandbox, system permission needed', render: () => <SpecimenShell kind="none" controller="idle" prerequisite={{ rows: false }} firstUse="sandboxUnavailable" sandboxAnswer={{ status: 'failed', code: 'os_authorization_required' }} /> },
    { id: 'FUx', title: 'First use · sandbox, install failed', render: () => <SpecimenShell kind="none" controller="idle" prerequisite={{ rows: false }} firstUse="sandboxUnavailable" sandboxAnswer={{ status: 'failed', code: 'sandbox_install_failed' }} /> },
    { id: 'STc', title: 'ST · connecting', render: () => <SpecimenShell kind="streamed" controller="agent" stream="connecting" /> },
    { id: 'STs', title: 'ST · stalled', render: () => <SpecimenShell kind="streamed" controller="agent" stream="stalled" /> },
    { id: 'STe', title: 'ST · ended', render: () => <SpecimenShell kind="streamed" controller="idle" stream="ended" /> },
    { id: 'STu', title: 'ST · unavailable', render: () => <SpecimenShell kind="streamed" controller="agent" stream="unavailable" /> },
    { id: 'CG', title: 'Chrome · the agent has control', render: () => <SpecimenShell kind="streamed" controller="agent" chrome="live" /> },
    { id: 'CGh', title: 'Chrome · you have control', render: () => <SpecimenShell kind="streamed" controller="human" chrome="live" human={{ controlling: true }} /> },
    { id: 'CGo', title: 'Chrome · not connected', render: () => <SpecimenShell kind="streamed" controller="agent" chrome="extension_disconnected" /> },
    { id: 'CGc', title: 'Chrome · tab closed', render: () => <SpecimenShell kind="streamed" controller="agent" chrome="tab_closed" /> },
    { id: 'CGt', title: 'Chrome · taken back in Chrome', render: () => <SpecimenShell kind="streamed" controller="agent" chrome="user_revoked" /> },
    { id: 'CGn', title: 'Chrome · not connected, no picture', render: () => <SpecimenShell kind="streamed" controller="agent" stream="unavailable" chrome="extension_disconnected" /> },
    { id: 'TG', title: 'Tab groups', render: () => <TabGroupsSpecimen state="working" /> },
    { id: 'TGp', title: 'Tab groups · paused', render: () => <TabGroupsSpecimen state="paused" /> },
    { id: 'TGs', title: 'Tab groups · tabs skipped, for each reason', render: () => <TabGroupsSpecimen state="skipped" /> },
    { id: 'TGe', title: 'Tab groups · none yet', render: () => <TabGroupsSpecimen state="empty" /> },
    { id: 'TGo', title: 'Tab groups · Chrome away, last pictures', render: () => <TabGroupsSpecimen state="offline" /> },
    { id: 'TGx', title: 'Tab groups · Chrome away', render: () => <TabGroupsSpecimen state="coldOffline" /> },
    { id: 'TGn', title: 'Tab groups · browser not connected yet', render: () => <TabGroupsSpecimen state="notInstalled" /> },
    { id: 'TGm', title: 'Tab groups · under the Machine page’s head', render: () => <TabGroupsSpecimen state="working" underPageHead /> },
    { id: 'M', title: 'M · motion (takeover, stream)', render: () => <MotionSpecimen /> },
    { id: 'Ha', title: 'Human input · page alert', render: () => <SpecimenShell kind="streamed" controller="agent" human={{ controlling: false,
        interaction: { ...NO_INTERACTION, dialog: { dialogId: 'd1', type: 'alert', message: 'Your session expired. Sign in again to keep your changes.' } } }} /> },
    { id: 'Hc', title: 'Human input · page confirm', render: () => <SpecimenShell kind="streamed" controller="human" human={{ controlling: true,
        interaction: { ...NO_INTERACTION, dialog: { dialogId: 'd2', type: 'confirm', message: 'Discard the draft “Q4 launch notes”? This can’t be undone.' } } }} /> },
    { id: 'Hp', title: 'Human input · page prompt', render: () => <SpecimenShell kind="streamed" controller="human" human={{ controlling: true,
        interaction: { ...NO_INTERACTION, dialog: { dialogId: 'd3', type: 'prompt', message: 'Name this workspace', defaultPrompt: 'Lumen design' } } }} /> },
    { id: 'Ho', title: 'Human input · another viewer answers', render: () => <SpecimenShell kind="streamed" controller="human" human={{ controlling: false,
        interaction: { ...NO_INTERACTION, dialog: { dialogId: 'd4', type: 'confirm', message: 'Discard the draft “Q4 launch notes”? This can’t be undone.' } } }} /> },
    { id: 'Hf', title: 'Human input · page asks for a file', render: () => <SpecimenShell kind="streamed" controller="human" human={{ controlling: true,
        interaction: { ...NO_INTERACTION, fileChooser: { chooserId: 'c1', multiple: false } } }} /> },
    { id: 'Hd', title: 'Human input · downloads', render: () => <SpecimenShell kind="streamed" controller="agent" human={{ controlling: false,
        interaction: { ...NO_INTERACTION, downloads: [
            { downloadId: 'dl1', name: 'lumen-invoice-2026-10.pdf', state: 'completed', receivedBytes: 184_320, totalBytes: 184_320 },
            { downloadId: 'dl2', name: 'brand-assets-final.zip', state: 'inProgress', receivedBytes: 23_400_000, totalBytes: 61_200_000 },
        ] } }} /> },
    { id: 'Hl', title: 'Human input · sized by another viewer', render: () => <SpecimenShell kind="streamed" controller="human" human={{ controlling: false, letterbox: true }} /> },
    { id: 'Hk', title: 'Human input · phone keyboard', render: () => <SpecimenShell kind="streamed" controller="human" human={{ controlling: true, editable: true }} /> },
];

export function BrowserSpecimen(props: Readonly<{ only: string | null; phone: boolean; fill?: boolean }>) {
    const frames = props.only ? FRAMES.filter((frame) => frame.id === props.only) : FRAMES;
    const grid = (
        <View style={[styles.grid, props.fill && styles.gridFill]}>
            {frames.map((frame) => (
                <View key={frame.id} testID={`browser-specimen-${frame.id}`} style={props.phone ? styles.framePhone : [styles.frame, props.fill && styles.frameFill]}>
                    {props.only ? null : <Text style={styles.caption}>{frame.title}</Text>}
                    <View style={styles.frameBody}>{frame.render()}</View>
                </View>
            ))}
        </View>
    );
    const content = props.only
        ? <View style={[styles.root, styles.content]}>{grid}</View>
        : <ScrollView style={styles.root} contentContainerStyle={styles.content}>{grid}</ScrollView>;
    return (
        <SurfaceStateSizeProvider size={props.phone ? 'phone' : 'details'}>
            {content}
        </SurfaceStateSizeProvider>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.inset },
    content: { padding: theme.space.s16, gap: theme.space.s24 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 22 },
    gridFill: { flex: 1, flexWrap: 'nowrap' },
    caption: {  ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.secondary, padding: theme.space.s8 },
    frame: {
        // The lab's Details body is 600 wide inside its hairlines; the frame's border sits outside it.
        width: 602,
        height: 720,
        overflow: 'hidden',
        backgroundColor: theme.colors.surface.base,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
    },
    framePhone: {
        width: '100%',
        height: 760,
        overflow: 'hidden',
        backgroundColor: theme.colors.surface.base,
    },
    frameBody: { flex: 1, minHeight: 0 },
    frameFill: { height: '100%' },
    motion: { flex: 1, minHeight: 0 },
    motionControls: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6, padding: theme.space.s8 },
}));
