import '@/unistyles';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { artifactHtmlBundleFromBodyV1, type ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { buildArtifactHtmlDocumentV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { HOSTED_HTML_GUEST_BOOTSTRAP_SCRIPT } from '../../../plugins/hostedWeb/guestBootstrap.generated';
import { validatePluginHostedWebBridgeMessage } from '../../../plugins/hostedWeb/bridge';
import { WebIframeEngine } from './WebIframeEngine';
import { resolvePluginHostedWebFrameGrants } from '../../../plugins/hostedWeb/sandbox';
import type { BrowserFrameMessageReceipt, BrowserFrameNavigationCommand, BrowserFrameNavigationState } from '../types';
import { HostedHtmlSurfaceAdapter, type CallerHostedHtmlRuntime } from '../../../ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { HostedHtmlMcpAppSurface } from '../../../ui/surfaces/hostedHtml/HostedHtmlMcpAppSurface';
import { createSessionCallerHostedHtmlRequestController } from '../../../ui/surfaces/hostedHtml/sessionCallerHostedHtmlRequestController';
import { UnistylesRuntime } from 'react-native-unistyles';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';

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

function mountCaller(body: string) {
    heights.length = 0;
    root.render(<CallerPresentation body={body} />);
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

function mountBundle(bundle: ArtifactHtmlBundleV1, options: Parameters<typeof buildArtifactHtmlDocumentV1>[1] = {}) {
    // The same grant owner the plugin host adapter uses.
    renderFrame({ html: buildArtifactHtmlDocumentV1(bundle, options) }, resolvePluginHostedWebFrameGrants(
        { scripts: true, sameOrigin: false, popups: false, topNavigation: false, mixedContent: false }, options.pluginAuthored));
}

function renderFrame(source: { html: string }, grants: Readonly<{ sandbox: string; allow?: 'fullscreen' }> = { sandbox: 'allow-scripts' }) {
    events.length = 0;
    activations.length = 0;
    rejections.length = 0;
    root.render(<WebIframeEngine title="Authored visual" testID="guest" {...source}
        {...grants} revokeOnUnexpectedNavigation webMessageBridge={bridge}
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

Object.assign(globalThis, { hostedFrameHarness: { mountPreview, mount, mountBundle, mountCaller, mountWidget, mountMcpApp, appToolCalls,
    showMcpApp: (visible: boolean) => setAppVisible(visible), heights, events, activations, rejections,
    setCallerTheme: (theme: 'light' | 'dark') => UnistylesRuntime.setTheme(theme),
    push: (message: unknown) => sendHost?.(message) } });
