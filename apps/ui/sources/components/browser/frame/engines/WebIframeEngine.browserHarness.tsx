import '@/unistyles';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { artifactHtmlBundleFromBodyV1, type ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { buildArtifactHtmlDocumentV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { ARTIFACT_HTML_WORKER_MODULE_URL_BANNER_V1, ARTIFACT_HTML_WORKER_MODULE_URL_NAME_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlWorkerScriptV1';
import { HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT } from '../../../plugins/hostedWeb/guestBootstrap.generated';
import { validatePluginHostedWebBridgeMessage } from '../../../plugins/hostedWeb/bridge';
import { WebIframeEngine } from './WebIframeEngine';
import { resolvePluginHostedWebFrameGrants } from '../../../plugins/hostedWeb/sandbox';
import type { BrowserFrameMessageReceipt, BrowserFrameNavigationCommand, BrowserFrameNavigationState } from '../types';
import { HostedHtmlSurfaceAdapter, type CallerHostedHtmlRuntime } from '../../../ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { HostedHtmlMcpAppSurface } from '../../../ui/surfaces/hostedHtml/HostedHtmlMcpAppSurface';
import { createSessionCallerHostedHtmlRequestController } from '../../../ui/surfaces/hostedHtml/sessionCallerHostedHtmlRequestController';
import { createQuestionPageRequestController } from '../../../tools/renderers/workflow/questionPageRequestController';
import { UnistylesRuntime } from 'react-native-unistyles';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { projectWork, type WorkItem, type WorkOpenTarget } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { registerMountedWorkReadOwner } from '@/sync/ops/actions/mountedWorkReadAction';
import { SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { projectSelectedHostedWebBrowserArtifactAvailability } from '@/sync/domains/plugins/availability/hostedWebArtifactLease';
import type { PluginSelectedArtifactLease } from '@/sync/domains/plugins/availability/artifactLease';
import { replyToHostedArtifactResourceRequest } from '@/components/plugins/hostedWeb/replyToHostedArtifactResourceRequest';
import { PluginUiArtifactDigestV1Schema } from '@happier-dev/protocol/plugins/ui';
import { PLUGIN_UI_HOST_API_BASE_VERSION_V1, PLUGIN_UI_HOST_API_WIRE_VERSION_V1 } from '@happier-dev/protocol/plugins/ui';

const root = createRoot(document.getElementById('root')!);
const events: string[] = [];
const activations: boolean[] = [];
const rejections: string[] = [];
const identity = { instanceId: 'browser-visual', mountNonce: 'browser-nonce' };
let sendHost: ((message: unknown) => void) | null = null;
const heights: number[] = [];
const bridge = {
    targetOrigin: '*', allowWildcardTargetOrigin: true, exactDocumentChannel: true,
    onMessage: (event: MessageEvent, receipt: BrowserFrameMessageReceipt) => {
        const result = validatePluginHostedWebBridgeMessage({
            message: event.data, origin: event.origin, expectedOrigin: 'null', identity,
            allowedMessageKinds: new Set(['ready']),
        });
        if (!result.ok) { rejections.push(result.code); return; }
        const envelope = result.envelope;
        events.push(envelope.kind);
        activations.push(receipt.consumeTransientActivation());
        return { version: 1 as const, identity, sequence: 0, requestSequence: envelope.sequence, kind: 'ack' as const, payload: envelope.payload };
    },
    attachHostMessages: (send: (message: unknown) => void) => {
        sendHost = send;
        return () => { events.push('detached'); sendHost = null; };
    },
};

function mount(body: string, network: 'none' | 'open', networkOrigins?: string[], generatedSdk = false) {
    mountBundle(artifactHtmlBundleFromBodyV1(body), {
        requestedCapabilities: networkOrigins ? { networkOrigins } : { network },
        ...(generatedSdk ? {
            bootstrapConfig: { identity, hostOrigin: 'null', frameOrigin: 'null' },
            guestBootstrapScript: HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT,
        } : {}),
    });
}

const callerRuntime: CallerHostedHtmlRuntime = {
    serverIdentityId: 'browser-home', accountId: 'browser-account', accountEncryptionMode: 'plain', hostOrigin: location.origin,
    admittedHostMethods: ['context', 'watchContext'],
    lifetime: { isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
    createRequestController: publishResourceEvent => createSessionCallerHostedHtmlRequestController({
        serverId: 'browser-home', serverIdentityId: 'browser-home', accountId: 'browser-account',
        isAccountCurrent: () => true, isSessionCurrent: () => true, pluginTarget: null, publishResourceEvent,
        executeHostAction: async () => { throw new Error('Presentation must not execute an Action'); },
        notify: () => undefined,
    }),
};

function CallerPresentation(props: { body: string }) {
    const [height, setHeight] = React.useState(280);
    return <div style={{ height, display: 'flex', flexDirection: 'column' }}><HostedHtmlSurfaceAdapter title="Caller presentation" recordRevision="1"
        approvalSubject="browser-presentation" source={artifactHtmlBundleFromBodyV1(props.body)} target={{ kind: 'app' }}
        runtime={callerRuntime} testID="caller" onIntrinsicHeightChange={value => { heights.push(value); setHeight(value); }} /></div>;
}

function mountQuestionPage(body: string) {
    const source = { ...artifactHtmlBundleFromBodyV1(body), requestedCapabilities: { network: 'open' as const } };
    root.render(<div style={{ height: 280, display: 'flex', flexDirection: 'column' }}>
        <HostedHtmlSurfaceAdapter sessionId="session-a" title="Question page" recordRevision="question-1" approvalSubject="question-key"
            source={source} requestedCapabilities={source.requestedCapabilities} target={{ kind: 'session', sessionId: 'session-a' }}
            runtime={{ ...callerRuntime, purpose: 'questionPage', admittedHostMethods: [],
                createRequestController: () => createQuestionPageRequestController(() => false) }} testID="question" />
    </div>);
}

function mountCaller(body: string) {
    heights.length = 0;
    root.render(<CallerPresentation body={body} />);
}

let arrangeMovable: (next: Readonly<{ shown?: boolean; last?: boolean }>) => void = () => undefined;
/** A document page in a tab, beside another tab. `last` moves its element behind the other one. */
function MovablePage({ body }: Readonly<{ body: string }>) {
    const [at, setAt] = React.useState({ shown: true, last: false });
    arrangeMovable = next => setAt(current => ({ ...current, ...next }));
    const [source] = React.useState(() => artifactHtmlBundleFromBodyV1(body));
    const page = <div key="page" style={{ height: 280 }}><RetainedPanelSurface isActive={at.shown} suspendWhenHidden>
        <HostedHtmlSurfaceAdapter title="Movable" recordRevision="1" approvalSubject="browser-movable" source={source}
            target={{ kind: 'app' }} runtime={callerRuntime} testID="movable" />
    </RetainedPanelSurface></div>;
    const other = <p key="other">Another tab</p>;
    return <>{at.last ? [other, page] : [page, other]}</>;
}

function mountMovable(body: string) { root.render(<MovablePage body={body} />); }

const connectResource = { pluginId: 'acme.preview', localId: 'status' };
const connectDigest = `sha256:${'a'.repeat(64)}` as const;
const connectDeclaration = {
    hostMethods: ['executeAction', 'readResource'],
    actions: [SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1],
    resources: [connectResource],
};
const connectRuntime: CallerHostedHtmlRuntime = {
    ...callerRuntime,
    admittedHostMethods: [...callerRuntime.admittedHostMethods, 'executeAction', 'readResource'],
    createRequestController: publishResourceEvent => createSessionCallerHostedHtmlRequestController({
        sessionId: 'connect-session', serverId: 'browser-home', serverIdentityId: 'browser-home', accountId: 'browser-account',
        isAccountCurrent: () => true, isSessionCurrent: () => true, isSessionOwned: () => true,
        publishResourceEvent, notify: () => undefined,
        readActionsSettings: async () => normalizeActionsSettingsV1({ v: 1, actions: {} }),
        // These are the host Action and daemon Resource boundaries. Admission, wire and response decoding are real.
        executeHostAction: async () => ({ ok: true, result: { action: 'Ran declared Action' } }),
        pluginTarget: { machineId: 'browser-machine', serverId: 'browser-home', isCurrent: () => true, projection: {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            installedPackagesById: {
                [connectResource.pluginId]: {
                    id: connectResource.pluginId, displayName: 'Preview', enabled: true,
                    source: { kind: 'localPath', locator: connectResource.pluginId }, occurrenceId: 'browser-preview',
                },
            },
            resourcesById: {
                [`${connectResource.pluginId}/${connectResource.localId}`]: {
                    id: connectResource.localId, pluginId: connectResource.pluginId, resourceKind: 'config',
                    path: 'status.json', digest: connectDigest, contentType: 'application/json', scope: 'session',
                },
            },
        } },
        readResource: async (_machine, request) => ({ supported: true, result: {
            ok: true, resource: request.resource, kind: 'config', contentType: 'application/json',
            digest: connectDigest, bytesBase64: btoa(JSON.stringify({ resource: 'Read declared Resource' })),
        } }),
    }),
};

function mountConnectCaller(body: string) {
    root.render(<div style={{ height: 280, display: 'flex', flexDirection: 'column' }}>
        <HostedHtmlSurfaceAdapter title="Connect caller" recordRevision="1" approvalSubject="browser-connect"
            sessionId="connect-session" target={{ kind: 'session', sessionId: 'connect-session' }}
            source={artifactHtmlBundleFromBodyV1(body)} requestedCapabilities={connectDeclaration}
            runtime={connectRuntime} testID="connect-caller" />
    </div>);
}

const workScope = { serverId: 'browser-home', accountId: 'browser-work-viewer' };
const workSessionId = 'browser-work-lead';
const workTarget = { kind: 'session' as const, sessionId: workSessionId };
const workDeclaration = {
    network: 'none', hostMethods: ['readResource', 'watchResource'], resources: [{ hostRead: 'session.work.get', input: {} }],
};
const openedWorkRows: WorkOpenTarget[] = [];
let updateCallerWork: (title: string) => void = () => undefined;
const workCallerRuntime: CallerHostedHtmlRuntime = {
    ...callerRuntime,
    accountId: workScope.accountId,
    admittedHostMethods: ['context', 'watchContext', 'readResource', 'watchResource', 'openResource'],
    createRequestController: (publishResourceEvent, mount) => {
        const options = {
            sessionId: workSessionId, serverId: workScope.serverId, serverIdentityId: 'browser-home', accountId: workScope.accountId,
            isAccountCurrent: () => true, isSessionCurrent: () => true, isSessionOwned: () => false, isContentForeign: () => true,
            pluginTarget: null, surfaceTarget: mount?.target, mountInstanceKey: mount?.mountInstanceKey, publishResourceEvent,
            sessionWork: mount?.sessionWork === true,
            openWorkRow: (item: WorkItem) => { openedWorkRows.push(item.open); },
            readActionsSettings: async () => normalizeActionsSettingsV1({ v: 1, actions: {}, callerSurfacePolicies: {
                foreign_session_html: { 'session.work.get': 'allowed' },
            } }),
            executeHostAction: async () => { throw new Error('The Work guest must read its mounted owner'); },
            notify: () => undefined,
        };
        return createSessionCallerHostedHtmlRequestController(options);
    },
};

function projectCallerWork(title: string) {
    const now = Date.now();
    const reportSession = createSessionListRenderableSessionFixture({ id: 'browser-work-report', active: true,
        activeAt: now, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now });
    return projectWork({
        sessionId: workSessionId,
        reportSessions: [{ sessionId: reportSession.id, managerSessionId: workSessionId, title, agentId: null,
            facts: [], statusFacts: readSessionWorkStatusFacts(reportSession, now), stalled: false, archived: false }],
        agentEntries: [], managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set(),
        describeAgentStatus: entry => entry.status,
        describeProgress: ({ completed, total }) => `${completed} of ${total}`,
    });
}

function CallerWork(props: { source: ArtifactHtmlBundleV1 }) {
    const [active, setActive] = React.useState(true);
    React.useLayoutEffect(() => {
        let current = true;
        let projection = projectCallerWork('Preparing report');
        const listeners = new Set<() => void>();
        updateCallerWork = title => {
            projection = projectCallerWork(title);
            for (const listener of listeners) listener();
        };
        const read = () => ({ projection, transcriptLoaded: true, managedRuns: { phase: 'loaded' as const, refreshFailed: false } });
        const owner = {
            scope: workScope, sessionId: workSessionId, isCurrent: () => current, read,
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
            readGuest: read,
        };
        const unregister = registerMountedWorkReadOwner(owner);
        return () => { current = false; unregister(); };
    }, []);
    return <>
        <button onClick={() => setActive(false)}>Park Work</button>
        <button onClick={() => {
            const shell = document.querySelector<HTMLIFrameElement>('iframe[data-testid="work-caller"]');
            shell?.contentWindow?.frames[0]?.postMessage('try-work-open', '*');
        }}>App control</button>
        <PluginSurfaceFocusEligibilityProvider active={active} currentUiContextActive>
            <div style={{ height: 280, display: 'flex', flexDirection: 'column' }}>
                <HostedHtmlSurfaceAdapter sessionId={workSessionId} title="Caller Work" recordRevision="1" approvalSubject="browser-work"
                    source={props.source} requestedCapabilities={workDeclaration} target={workTarget} contentFromAnotherPerson
                    runtime={workCallerRuntime} testID="work-caller" />
            </div>
        </PluginSurfaceFocusEligibilityProvider>
    </>;
}

function mountCallerWork(body: string) {
    openedWorkRows.length = 0;
    root.render(<CallerWork source={artifactHtmlBundleFromBodyV1(body)} />);
}

function mountWidget(source: ArtifactHtmlBundleV1, viewportHeight: number) {
    root.render(<div style={{ width: 336 }}>
        <WidgetFrame testID="board-widget" title="Board widget" placement="board" frameStyle="card"
            bodyHeight="fixed" viewportHeight={viewportHeight}
            widgetPresentation={{ size: 'wide', footprint: { columns: 2, columnSpan: 2, rowSpan: 1, height: 'compact', width: 'full' } }}
            body={{ kind: 'content', children: <HostedHtmlSurfaceAdapter
                title="Board widget" recordRevision="1" approvalSubject="board-widget" source={source}
                target={{ kind: 'app' }} runtime={callerRuntime} testID="widget-guest" /> }} />
    </div>);
}

const appToolCalls: string[] = [];
let setAppVisible: (visible: boolean) => void = () => undefined;
function McpApp({ html, connectDomains }: Readonly<{ html: string; connectDomains: readonly string[] }>) {
    const [visible, setVisible] = React.useState(true);
    setAppVisible = setVisible;
    const [mcpApp] = React.useState(() => ({ mountKey: 'browser-app', html, csp: { connectDomains }, input: { month: 'May' },
        result: { content: [{ type: 'text', text: 'Sales 42' }] },
        callTool: async (name: string) => { appToolCalls.push(name); return { ok: true as const, result: { content: [{ type: 'text', text: `${name} answered` }] } }; } }));
    return <React.Activity mode={visible ? 'visible' : 'hidden'}>
        <HostedHtmlMcpAppSurface title="Sales" testID="mcp-app" mcpApp={mcpApp} fallback={<p id="fallback">Ordinary result</p>} />
    </React.Activity>;
}

function mountMcpApp(html: string, connectDomains: readonly string[]) {
    appToolCalls.length = 0;
    root.render(<McpApp html={html} connectDomains={connectDomains} />);
}

const runtimeResourceReadPaths: string[] = [];
const runtimeResourceCounts = { documentBytes: 0 };
let expireRuntimeResourceLease = () => {};

async function mountRuntimeResources() {
    runtimeResourceReadPaths.length = 0;
    runtimeResourceCounts.documentBytes = 0;
    const prefix = 'hosted-web/fixture/';
    const entry = prefix + 'index.html';
    const makeFile = (name: string, value: string) => [prefix + name, new TextEncoder().encode(value)] as const;
    const verify = `const verify = async (url = './large.wasm') => {
        const response = await fetch(url);
        const bytes = new Uint8Array(await response.arrayBuffer());
        return response.headers.get('content-type') === 'application/wasm'
            && bytes.length === 25_907_162 && bytes.every((value, index) => value === index % 251);
    };`;
    const worker = `${ARTIFACT_HTML_WORKER_MODULE_URL_BANNER_V1}
        ${verify}
        verify(new URL('./large.wasm', ${ARTIFACT_HTML_WORKER_MODULE_URL_NAME_V1})).then(value => postMessage(value), error => postMessage(error.code));`;
    const bytes = new Uint8Array(25_907_162);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 251;
    const contents = new Map<string, Uint8Array>([
        makeFile('index.html', '<link rel="preload" as="script" href="./preloaded.worker-TEST.js"><p id="ready">Starting</p><p id="page"></p><p id="worker"></p><p id="unknown"></p><p id="expired"></p><script type="module" src="./app.js"></script>'),
        makeFile('app.js', `
            ${verify}
            globalThis.readPage = async () => { document.querySelector('#page').textContent = String(await verify()); };
            globalThis.readWorker = (preloaded) => {
                const url = preloaded ? new URL('./preloaded.worker-TEST.js', import.meta.url) : new URL('./engine.worker-TEST.js', import.meta.url);
                const worker = new Worker(url, { type: 'module' });
                worker.onmessage = event => { document.querySelector('#worker').textContent = String(event.data); worker.terminate(); };
            };
            const probe = (name, output) => fetch(name).then(
                () => { document.querySelector(output).textContent = 'unexpectedly allowed'; },
                error => { document.querySelector(output).textContent = error.code ?? error.name; },
            );
            globalThis.readUnknown = () => probe('./undeclared.wasm', '#unknown');
            globalThis.abortResourceRequest = () => {
                const request = new XMLHttpRequest();
                const events = [];
                request.onabort = () => events.push('abort');
                request.onloadend = () => document.querySelector('#expired').textContent = events.join(',');
                request.open('GET', './pending.wasm');
                request.send();
                try { request.send(); } catch (error) { events.push(error.name); }
                request.abort();
            };
            globalThis.readPending = () => probe('./pending.wasm', '#expired');
            document.querySelector('#ready').textContent = 'Started';
        `),
        makeFile('engine.worker-TEST.js', worker),
        makeFile('preloaded.worker-TEST.js', worker),
        [prefix + 'large.wasm', bytes],
        [prefix + 'pending.wasm', new Uint8Array([0])],
        [prefix + 'policy-denied.bin', new Uint8Array([255])],
    ]);
    const digest = PluginUiArtifactDigestV1Schema.parse('sha256:' + 'a'.repeat(64));
    const files = [...contents].map(([relativePath, body]) => ({ relativePath, digest, byteSize: body.byteLength }));
    let current = true;
    const revocations = new Set<() => void>();
    expireRuntimeResourceLease = () => {
        current = false;
        revocations.forEach(listener => listener());
    };
    // This fixture supplies the already selected lease just as the browser does
    // after real acquisition. Existing lease tests cover selection and byte verification.
    const lease: PluginSelectedArtifactLease = {
        artifact: { pluginId: 'com.acme.fixture', contributionId: 'fixture', artifactId: 'fixture', tier: 'hostedWeb',
            platform: 'web', digest, hostUiApiRange: '^1.0.0', releaseVersion: '1.0.0' },
        sourceKind: 'appExact',
        artifactGraph: { tier: 'hostedWeb', artifactId: 'fixture', digest, hostUiApiRange: '^1.0.0',
            entry, builtWith: { staging: 'staticDirectory' }, files },
        files,
        async readFile(path) {
            runtimeResourceReadPaths.push(path.slice(prefix.length));
            if (!current) return { kind: 'unavailable', code: 'artifact_lease_revoked' };
            const file = files.find(item => item.relativePath === path);
            const bytes = contents.get(path);
            if (!file || !bytes) return { kind: 'unavailable', code: 'artifact_file_not_declared' };
            if (path === prefix + 'pending.wasm' && runtimeResourceCounts.documentBytes > 0) return new Promise(resolve => {
                const revoke = () => { revocations.delete(revoke); resolve({ kind: 'unavailable', code: 'artifact_lease_revoked' }); };
                revocations.add(revoke);
            });
            return { kind: 'available', file, bytes: bytes.slice() };
        },
        isCurrent: () => current,
        onRevoke(listener) { revocations.add(listener); return { dispose() { revocations.delete(listener); } }; },
        releaseFiles() {},
        dispose: () => expireRuntimeResourceLease(),
    };
    const result = await projectSelectedHostedWebBrowserArtifactAvailability({ lease, isCurrent: () => current });
    if (result.kind !== 'available') throw new Error(result.code);
    const html = buildArtifactHtmlDocumentV1(result.handle.bundle, {
        generatedArtifactNonce: identity.mountNonce,
        pluginAuthored: true,
        bootstrapConfig: { identity, hostOrigin: 'null', frameOrigin: 'null' },
        guestBootstrapScript: HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT,
        deferredResources: result.handle.deferredResources,
    });
    runtimeResourceCounts.documentBytes = new TextEncoder().encode(html).byteLength;
    renderFrame({ html }, undefined, {
        ...bridge,
        onMessage(event, receipt) {
            if (replyToHostedArtifactResourceRequest(event.data, receipt, result.handle.readResource)) return;
            const response = bridge.onMessage(event, receipt);
            if (response) sendHost?.({ version: 1, direction: 'hostToFrame', identity, sequence: 0, origin: 'null', kind: 'bootstrap',
                payload: { identity, apiVersion: PLUGIN_UI_HOST_API_BASE_VERSION_V1, wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1 } });
            return response;
        },
    });
}

function disconnectRuntimeResourceHost() {
    sendHost?.({ version: 1, direction: 'hostToFrame', identity, sequence: 1, kind: 'hostApi',
        payload: { wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1, identity, kind: 'disconnected', reason: 'host_disposed' } });
}

function mountBundle(bundle: ArtifactHtmlBundleV1, options: Parameters<typeof buildArtifactHtmlDocumentV1>[1] = {}) {
    // The same grant owner the plugin host adapter uses.
    renderFrame({ html: buildArtifactHtmlDocumentV1(bundle, options) }, resolvePluginHostedWebFrameGrants(
        { scripts: true, sameOrigin: false, popups: false, topNavigation: false, mixedContent: false }, options.pluginAuthored));
}

function renderFrame(source: { html: string }, grants: Readonly<{ sandbox: string; allow?: 'fullscreen' }> = { sandbox: 'allow-scripts' }, messageBridge: typeof bridge = bridge) {
    events.length = 0;
    activations.length = 0;
    rejections.length = 0;
    root.render(<WebIframeEngine title="Authored visual" testID="guest" {...source}
        {...grants} revokeOnUnexpectedNavigation webMessageBridge={messageBridge}
        onLoad={() => events.push('load')}
        onUnexpectedNavigation={() => events.push('retired')} />);
}

function mountPreview(url: string) {
    const reports: BrowserFrameNavigationState[] = [];
    let loads = 0;
    let commandId = 0;
    let navigationKey: string | undefined;
    let navigationGeneration = 1;
    const renderPreview = (navigationCommand?: BrowserFrameNavigationCommand) => root.render(<WebIframeEngine
        localPreview title="Private preview" url={url} testID="preview" sandbox="allow-scripts allow-same-origin"
        navigationKey={navigationKey} navigationCommand={navigationCommand}
        diagnostics={{ browserSessionId: 'browser-session', viewId: 'preview', navigationGeneration,
            collectorId: 'collector', nonce: 'navigation-nonce', collectorVersion: '1.0.0', sourceOrigin: new URL(url).origin,
            navigationOnly: true, webPostMessageTargetOrigin: location.origin, onEvents: () => undefined }}
        onLoad={() => { loads += 1; }}
        onNavigationStateChange={report => reports.push(report)}
    />);
    Object.assign(globalThis, { previewFrameHarness: {
        reports,
        loads: () => loads,
        command: (kind: BrowserFrameNavigationCommand['kind']) => {
            commandId += 1;
            if (kind === 'reload') {
                navigationGeneration += 1;
                navigationKey = String(commandId);
                renderPreview();
            } else {
                renderPreview({ kind, commandId: String(commandId) });
            }
        },
    } });
    renderPreview();
}

Object.assign(globalThis, { hostedFrameHarness: { mountRuntimeResources, runtimeResourceReadPaths, runtimeResourceCounts,
    expireRuntimeResourceLease: () => expireRuntimeResourceLease(), disconnectRuntimeResourceHost,
    mountPreview, mount, mountBundle, mountCaller, mountQuestionPage, mountCallerWork, mountConnectCaller, openedWorkRows, mountWidget, mountMcpApp, appToolCalls, mountMovable,
    arrangeMovable: (next: Readonly<{ shown?: boolean; last?: boolean }>) => arrangeMovable(next),
    updateCallerWork: (title: string) => updateCallerWork(title),
    showMcpApp: (visible: boolean) => setAppVisible(visible), heights, events, activations, rejections,
    setCallerTheme: (theme: 'light' | 'dark') => UnistylesRuntime.setTheme(theme),
    push: (message: unknown) => sendHost?.(message) } });
