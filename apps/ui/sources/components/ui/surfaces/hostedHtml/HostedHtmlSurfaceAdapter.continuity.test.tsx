import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { PluginUiHostApiSurfaceContextV1Schema } from '@happier-dev/protocol/plugins/ui';
import * as React from 'react';
import { Linking, Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel, type PluginUiResourceProjection } from '@/sync/domains/plugins/ui/projection';
import { loadPluginUiHostSupport } from '@/components/plugins/hostApi/loadPluginUiHostSupport';
import { createQuestionPageRequestController } from '@/components/tools/renderers/workflow/questionPageRequestController';
import * as hostedDocument from '@/components/plugins/hostedWeb/buildHostedHtmlDocument';
import { HostedHtmlSurfaceAdapter, type CallerHostedHtmlRuntime } from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { createSessionCallerHostedHtmlRequestController } from './sessionCallerHostedHtmlRequestController';
import {
    createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import {
    DEFAULT_ACTIONS_SETTINGS_V1} from '@happier-dev/protocol/account/settings/accountSettings';


const observations = vi.hoisted(() => ({ frames: [] as Record<string, unknown>[] }));
// Physical browser frame only; the real caller adapter and shared bridge remain exercised.
vi.mock('@/components/browser/frame/BrowserViewFrame.web', () => ({
    BrowserViewFrame: (props: Readonly<{ engine: Record<string, unknown> }>) => {
        observations.frames.push(props.engine);
        const [document] = React.useState(() => ({}));
        return React.createElement('BrowserViewFrame', { document });
    },
}));

afterEach(() => { standardCleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); observations.frames = []; });

async function waitForCallerFrame() {
    // Await real lazy SDK initialization rather than spending the assertion's
    // polling budget on cold module transformation in the source harness.
    await act(async () => { await loadPluginUiHostSupport(); await vi.dynamicImportSettled(); });
    await vi.waitFor(async () => {
        await act(async () => { await Promise.resolve(); });
        expect(observations.frames.at(-1)?.html).toEqual(expect.any(String));
    });
    return observations.frames.at(-1)!;
}

it('opens caller links only through a current frame activation without adding Host API methods', async () => {
    // Browser/OS external opening is the only additional mocked boundary.
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    const linked = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context', 'watchContext'],
        createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    await renderScreen(<HostedHtmlSurfaceAdapter
        title="links" recordRevision="revision-a" approvalSubject="links"
        source={artifactHtmlBundleFromBodyV1('<a href="https://example.test/read">Read</a>')}
        requestedCapabilities={{ network: 'open' }} target={{ kind: 'app' }} runtime={runtime} testID="links-html"
    />);
    const frame = await waitForCallerFrame();
    const policy = String(frame.html).match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
    expect(policy).toContain('connect-src data: https:');
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const transport = frame.webMessageBridge as Readonly<{
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    const send = (sequence: number, kind: string, payload: unknown, trusted = false) => transport.onMessage(
        { data: { version: 1, identity, sequence, kind, payload }, origin: 'null' } as MessageEvent,
        { consumeTransientActivation: () => trusted },
    );
    await act(async () => { await send(1, 'ready', { ready: true }); });
    await send(2, 'openExternal', { url: 'https://example.test/read' });
    expect(opened.mock.calls.length + linked.mock.calls.length).toBe(0);
    expect(await send(3, 'openExternal', { url: 'https://example.test/read' }, true)).toMatchObject({ kind: 'ack' });
    expect(opened.mock.calls.length + linked.mock.calls.length).toBe(1);
    expect((opened.mock.calls[0] ?? linked.mock.calls[0])?.[0]).toBe('https://example.test/read');
    const negotiated = await send(4, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
    expect(negotiated).toMatchObject({ payload: { methods: ['context', 'watchContext'] } });
});

it('renders local content with unavailable optional methods and returns a typed unsupported call', async () => {
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context', 'watchContext'],
        createRequestController: () => ({ handleRequest: async () => { throw new Error('unsupported_call_reached_controller'); }, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const screen = await renderScreen(<HostedHtmlSurfaceAdapter
        title="Local interactive content" recordRevision="revision-a" approvalSubject="optional"
        source={artifactHtmlBundleFromBodyV1('<button>Local control</button>')}
        requestedCapabilities={{ hostMethods: ['readResource'], resources: [{ pluginId: 'acme.preview', localId: 'status' }] }}
        target={{ kind: 'app' }} runtime={runtime} testID="optional-html"
    />);
    const frame = await waitForCallerFrame();
    expect(frame.html).toContain('<button>Local control</button>');
    expect(screen.findByTestId('optional-html-unavailable')).toBeNull();
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const transport = frame.webMessageBridge as Readonly<{
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    const send = (sequence: number, kind: string, payload: unknown) => transport.onMessage(
        { data: { version: 1, identity, sequence, kind, payload }, origin: 'null' } as MessageEvent,
        { consumeTransientActivation: () => false },
    );
    await act(async () => { await send(1, 'ready', { ready: true }); });
    expect(await send(2, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' }))
        .toMatchObject({ payload: { methods: ['context', 'watchContext'] } });
    expect(await send(3, 'hostApi', {
        wireVersion: 1, kind: 'request', identity, requestId: 'optional-read', method: 'readResource',
        payload: { resource: { pluginId: 'acme.preview', localId: 'status' }, input: {} },
    })).toMatchObject({ payload: { kind: 'error', error: { code: 'unsupported_method' } } });
});

it('reports malformed local assets through the physical document owner and recovers with corrected source', async () => {
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: [],
        createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const render = (body: string) => <HostedHtmlSurfaceAdapter title="Asset validation" recordRevision={body}
        approvalSubject="assets" source={artifactHtmlBundleFromBodyV1(body)}
        target={{ kind: 'app' }} runtime={runtime} testID="asset-html" />;
    const screen = await renderScreen(render('<script src="missing.js"></script>'));
    await vi.waitFor(() => expect(screen.findByTestId('asset-html-error')).toBeTruthy());
    expect(screen.findByTestId('asset-html-error')).toBeTruthy();
    await screen.update(render('<p>Corrected source</p>'));
    const frame = await waitForCallerFrame();
    expect(frame.html).toContain('<p>Corrected source</p>');
    expect(screen.findByTestId('asset-html-error')).toBeNull();
});

it('replays the stored executable while each guest Action still requires the viewer approval owner', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'viewer-approval' }));
    // Persisting approval/mutation is the external boundary; keep the policy,
    // Action executor, request controller and guest bridge real.
    const sessionBoardAction = vi.fn(async () => { throw new Error('mutation_must_wait_for_approval'); });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        sessionBoardAction,
        approvalsCreate,
        isApprovalExecutionOriginCurrent: async () => true,
        readActionsSettings: () => DEFAULT_ACTIONS_SETTINGS_V1,
    }));
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'viewer-home', accountId: 'viewer-account', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['executeAction'],
        createRequestController: (publishResourceEvent) => createSessionCallerHostedHtmlRequestController({
            sessionId: 'session-a', serverId: 'viewer-home', serverIdentityId: 'viewer-home', accountId: 'viewer-account',
            executeHostAction: (actionId, input, context) => executor.execute(actionId, input, context),
            isAccountCurrent: () => true, isSessionCurrent: () => true, isSessionOwned: () => true, pluginTarget: null,
            publishResourceEvent, notify: () => undefined,
        }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const screen = await renderScreen(<HostedHtmlSurfaceAdapter
        sessionId="session-a" title="stored visual" recordRevision="revision-a" approvalSubject="stored-item"
        source={artifactHtmlBundleFromBodyV1('<main>stored</main>')}
        requestedCapabilities={{ hostMethods: ['executeAction'], actions: ['session.board.item.remove'], network: 'open' }}
        target={{ kind: 'session', sessionId: 'session-a' }} runtime={runtime} testID="request-html"
    />);
    expect(screen.findByTestId('request-html-approval')).toBeNull();
    const frame = await waitForCallerFrame();
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const transport = frame.webMessageBridge as Readonly<{
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    const send = (sequence: number, kind: string, payload: unknown) => transport.onMessage(
        { data: { version: 1, identity, sequence, kind, payload }, origin: 'null' } as MessageEvent,
        { consumeTransientActivation: () => false },
    );
    await act(async () => {
        await send(1, 'ready', { ready: true });
        await send(2, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
    });
    const actionReply = await send(3, 'hostApi', {
        wireVersion: 1, kind: 'request', identity, requestId: 'remove-item', method: 'executeAction',
        payload: { action: 'session.board.item.remove', input: {
            sessionId: 'session-a', itemId: 'stored-item', expectedItemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
        } },
    });
    expect(actionReply, JSON.stringify(actionReply)).toMatchObject({ kind: 'result', payload: { kind: 'result', result: {
        kind: 'approval_request_created', artifactId: 'viewer-approval',
    } } });
    expect(approvalsCreate).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
        executionOriginV1: expect.objectContaining({ authority: 'account_automation', accountId: 'viewer-account' }),
    }) }));
    expect(sessionBoardAction).not.toHaveBeenCalled();
    await expect(send(4, 'hostApi', {
        wireVersion: 1, kind: 'request', identity, requestId: 'proposal', method: 'proposeAnswer',
        payload: { values: ['choice-a'] },
    })).resolves.toMatchObject({ payload: { kind: 'error', error: { code: 'unsupported_method' } } });
});

it('materializes one caller document, retains it across equal inputs, and replaces changed source', async () => {
    // Observe actual full-document materializations (async or sync fast path); the builder still runs real logic.
    const asyncMaterializations = vi.spyOn(hostedDocument, 'buildHostedHtmlDocument');
    const syncMaterializations = vi.spyOn(hostedDocument, 'tryBuildHostedHtmlDocumentSync');
    const materializationCount = () => asyncMaterializations.mock.calls.length
        + syncMaterializations.mock.results.filter(result => result.type === 'return' && result.value !== null).length;
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context', 'watchContext'],
        createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    let source = artifactHtmlBundleFromBodyV1('<main>same document</main>');
    const requestedCapabilities = { hostMethods: ['context', 'watchContext'] };
    let branch = 'feature/ci';
    const render = () => <HostedHtmlSurfaceAdapter
        sessionId="session-a" title="same title" recordRevision="revision-a"
        approvalSubject="same-source" source={{ ...source }} requestedCapabilities={{ ...requestedCapabilities }}
        input={{ period: 'week' }}
        target={{ kind: 'session', sessionId: 'session-a', branch }}
        onIntrinsicHeightChange={() => {}}
        runtime={runtime} testID="probe-html"
    />;
    const screen = await renderScreen(render());
    const firstFrame = await waitForCallerFrame();
    expect(materializationCount()).toBe(1);
    const document = screen.tree.findByType('BrowserViewFrame').props.document;
    const posted: unknown[] = [];
    const transport = firstFrame.webMessageBridge as Readonly<{
        attachHostMessages: (send: (message: unknown) => void) => (() => void);
    }>;
    const detach = transport.attachHostMessages((message) => posted.push(message));
    await screen.update(render());
    await vi.waitFor(() => expect(screen.tree.findAllByType('BrowserViewFrame')).toHaveLength(1));
    expect(screen.tree.findByType('BrowserViewFrame').props.document).toBe(document);
    expect(observations.frames.at(-1)!.html).toBe(firstFrame.html);
    expect(materializationCount()).toBe(1);
    branch = 'next-branch';
    await screen.update(render());
    await vi.waitFor(() => expect(screen.tree.findAllByType('BrowserViewFrame')).toHaveLength(1));
    expect(screen.tree.findByType('BrowserViewFrame').props.document).toBe(document);
    expect(observations.frames.at(-1)!.html).toBe(firstFrame.html);
    detach();
    expect(posted).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ payload: expect.objectContaining({ kind: 'disconnected' }) }),
    ]));
    source = artifactHtmlBundleFromBodyV1('<main>replacement document</main>');
    await screen.update(render());
    await vi.waitFor(() => expect(observations.frames.at(-1)!.html).toContain('replacement document'));
    expect(materializationCount()).toBe(2);
});

it('keeps a page of a Document and its connection while its tab is hidden, and ends it there when access is withdrawn', async () => {
    let current = true;
    const retirements = new Set<() => void>();
    const retireWork = vi.fn();
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context'],
        createRequestController: () => ({ handleRequest: async () => null, retireWork, dispose: () => undefined }),
        lifetime: { isCurrent: () => current, onRetire: retire => { retirements.add(retire); return { dispose: () => { retirements.delete(retire); } }; } },
    };
    const source = artifactHtmlBundleFromBodyV1('<main>checklist</main>');
    const render = (shown: boolean) => <RetainedPanelSurface isActive={shown} suspendWhenHidden>
        <HostedHtmlSurfaceAdapter title="checklist" recordRevision="revision-a" approvalSubject="checklist"
            source={source} target={{ kind: 'app' }} runtime={runtime} testID="suspended-html" />
    </RetainedPanelSurface>;
    const screen = await renderScreen(render(true));
    let sequence = 0;
    /** What the one page gets when it asks the App what it can do. */
    const ask = async () => {
        const frame = await waitForCallerFrame();
        const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
        if (!encoded) throw new Error('expected_inline_frame_bootstrap');
        const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
        const transport = frame.webMessageBridge as Readonly<{
            onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
        }>;
        const send = (sequence: number, kind: string, payload: unknown) => transport.onMessage(
            { data: { version: 1, identity, sequence, kind, payload }, origin: 'null' } as MessageEvent,
            { consumeTransientActivation: () => false },
        );
        if (sequence === 0) await act(async () => { await send(++sequence, 'ready', { ready: true }); });
        return { identity, answer: await send(++sequence, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' }) };
    };
    const first = await ask();
    expect(first.answer).toMatchObject({ payload: { kind: 'negotiated' } });
    await screen.update(render(false));
    expect(await ask()).toMatchObject({ identity: first.identity, answer: { payload: { kind: 'negotiated' } } });
    await screen.update(render(true));
    expect(await ask()).toMatchObject({ identity: first.identity, answer: { payload: { kind: 'negotiated' } } });
    await screen.update(render(false));
    expect(retireWork).not.toHaveBeenCalled();
    await act(async () => { current = false; for (const retire of [...retirements]) retire(); });
    expect(retireWork).toHaveBeenCalledWith('stale_surface');
    expect((await ask()).answer).not.toMatchObject({ payload: { kind: 'negotiated' } });
    await screen.unmount();
    expect(retirements.size).toBe(0);
});

const previewStatus = { pluginId: 'acme.preview', localId: 'status' };
const sessionWorkRead = { hostRead: 'session.work.get', input: {} };
it.each([
    { page: 'a page that acts', resource: previewStatus, noticed: [
        ['executeAction', { action: 'session.board.item.remove', input: {} }], ['notify', { title: 'Look here', message: 'Now' }],
    ], capabilities: { hostMethods: ['readResource', 'executeAction', 'notify'], resources: [previewStatus], actions: ['session.board.item.remove'] } },
    { page: 'a page of work rows', resource: sessionWorkRead, noticed: [['openResource', { kind: 'sessionWorkRow', key: 'row-1' }]],
        capabilities: { network: 'none', hostMethods: ['readResource', 'watchResource'], resources: [sessionWorkRead] } },
])('lets $page in a hidden tab go on reading, but not notify, act or open anything until it is seen', async ({ resource, noticed, capabilities }) => {
    // Work rows open in a browser only; the suite's stand-in for React Native names no platform.
    const platform = Platform.OS;
    Platform.OS = 'web';
    onTestFinished(() => { Platform.OS = platform; });
    const reached: string[] = [];
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context', 'watchContext', 'readResource', 'watchResource', 'openResource', 'executeAction', 'notify'],
        createRequestController: () => ({ handleRequest: async request => { reached.push(request.method); return null; }, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const source = artifactHtmlBundleFromBodyV1('<main>board card</main>');
    const render = (shown: boolean) => <RetainedPanelSurface isActive={shown} suspendWhenHidden>
        <HostedHtmlSurfaceAdapter sessionId="session-a" title="card" recordRevision="revision-a" approvalSubject="card" source={source}
            requestedCapabilities={capabilities} target={{ kind: 'session', sessionId: 'session-a' }} runtime={runtime} testID="unseen-html" />
    </RetainedPanelSurface>;
    const screen = await renderScreen(render(true));
    const frame = await waitForCallerFrame();
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const transport = frame.webMessageBridge as Readonly<{
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    let sequence = 0;
    const send = (kind: string, payload: unknown) => transport.onMessage(
        { data: { version: 1, identity, sequence: ++sequence, kind, payload }, origin: 'null' } as MessageEvent,
        { consumeTransientActivation: () => true },
    );
    const request = (method: string, payload: unknown) => send('hostApi', {
        wireVersion: 1, kind: 'request', identity, requestId: `${method}-${sequence}`, method, payload,
    });
    await act(async () => {
        await send('ready', { ready: true });
        await send('hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.1.0' });
    });
    await screen.update(render(false));
    for (const [method, payload] of noticed) {
        expect(await request(String(method), payload), String(method)).toMatchObject({ payload: { kind: 'error', error: { code: 'unavailable' } } });
    }
    await request('readResource', { resource, input: {} });
    expect(reached).toEqual(['readResource']);
    await screen.update(render(true));
    for (const [method, payload] of noticed) await request(String(method), payload);
    expect(reached).toEqual(['readResource', ...noticed.map(([method]) => method)]);
});

it('gives a page that changed while it is open the same host environment as the first one', async () => {
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: [],
        createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const render = (body: string) => <HostedHtmlSurfaceAdapter title="checklist" recordRevision={body} approvalSubject="checklist"
        source={artifactHtmlBundleFromBodyV1(body)} target={{ kind: 'app' }} runtime={runtime} testID="changing-html" />;
    const posted: Array<{ kind?: string }> = [];
    // The engine attaches its delivery once and again only when it is lent another owner.
    let attached: unknown;
    let detach: (() => void) | undefined;
    const openGuest = async (body: string) => {
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(observations.frames.at(-1)?.html).toContain(body);
        });
        const frame = observations.frames.at(-1)!;
        const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
        if (!encoded) throw new Error('expected_inline_frame_bootstrap');
        const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
        const transport = frame.webMessageBridge as Readonly<{
            attachHostMessages: (send: (message: unknown) => void) => (() => void);
            onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
        }>;
        if (attached !== transport.attachHostMessages) {
            detach?.();
            attached = transport.attachHostMessages;
            detach = transport.attachHostMessages((message) => posted.push(message as never));
        }
        posted.length = 0;
        await act(async () => {
            await transport.onMessage({ data: { version: 1, identity, sequence: 1, kind: 'ready', payload: { ready: true } }, origin: 'null' } as MessageEvent,
                { consumeTransientActivation: () => false });
        });
        return posted.map((message) => message.kind);
    };
    const screen = await renderScreen(render('<main>before</main>'));
    await waitForCallerFrame();
    const first = await openGuest('<main>before</main>');
    expect(first.length).toBeGreaterThan(0);
    await screen.update(render('<main>after</main>'));
    expect(await openGuest('<main>after</main>')).toEqual(first);
    detach?.();
});

it('delivers the existing intrinsic height to a replacement presenter without reloading its frame', async () => {
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: [],
        createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const source = artifactHtmlBundleFromBodyV1('<main>long retained document</main>');
    const firstHeights: number[] = [];
    const nextHeights: number[] = [];
    let presenter = (height: number) => { firstHeights.push(height); };
    const render = () => <HostedHtmlSurfaceAdapter title="retained" recordRevision="revision-a" approvalSubject="retained"
        source={source} target={{ kind: 'app' }} runtime={runtime} onIntrinsicHeightChange={presenter} testID="retained-html" />;
    const screen = await renderScreen(render());
    const frame = await waitForCallerFrame();
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const transport = frame.webMessageBridge as Readonly<{
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    await act(async () => {
        await transport.onMessage({ data: { version: 1, identity, sequence: 1, kind: 'ready', payload: { ready: true } }, origin: 'null' } as MessageEvent,
            { consumeTransientActivation: () => false });
        await transport.onMessage({ data: { version: 1, identity, sequence: 2, kind: 'heightChanged', payload: { height: 2400 } }, origin: 'null' } as MessageEvent,
            { consumeTransientActivation: () => false });
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    expect(firstHeights).toEqual([2400]);
    presenter = height => { nextHeights.push(height); };
    await screen.update(render());
    expect(nextHeights).toEqual([2400]);
    expect(observations.frames.at(-1)!.html).toBe(frame.html);
});

it('asks for room for the line that says a Work page needs permission', async () => {
    let refuse: ((code: 'action_disabled') => void) | undefined;
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context', 'watchContext', 'readResource', 'watchResource', 'openResource'],
        createRequestController: (_publish, mount) => {
            refuse = mount?.onWorkRefusal;
            return { handleRequest: async () => null, dispose: () => undefined };
        },
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const heights: number[] = [];
    const screen = await renderScreen(<HostedHtmlSurfaceAdapter sessionId="session-a" title="work" recordRevision="revision-a"
        approvalSubject="work" source={artifactHtmlBundleFromBodyV1('<main>work</main>')}
        requestedCapabilities={{ network: 'none', hostMethods: ['readResource', 'watchResource'], resources: [{ hostRead: 'session.work.get', input: {} }] }}
        target={{ kind: 'session', sessionId: 'session-a' }} runtime={runtime} testID="work-html"
        onIntrinsicHeightChange={height => { heights.push(height); }} />);
    const frame = await waitForCallerFrame();
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const transport = frame.webMessageBridge as Readonly<{
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    await act(async () => {
        for (const [sequence, kind, payload] of [[1, 'ready', { ready: true }], [2, 'heightChanged', { height: 130 }]] as const) {
            await transport.onMessage({ data: { version: 1, identity, sequence, kind, payload }, origin: 'null' } as MessageEvent,
                { consumeTransientActivation: () => false });
        }
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        refuse?.('action_disabled');
    });
    const line = screen.tree.root.findAll(node => node.props.testID === 'work-html-work-line' && typeof node.props.onLayout === 'function')[0];
    await act(async () => { line?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 88 } } }); });
    expect(heights).toEqual([130, 218]);
});

it('bootstraps caller HTML with the canonical host environment before reveal', async () => {
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context', 'watchContext'],
        createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    await renderScreen(<HostedHtmlSurfaceAdapter
        sessionId="session-a" title="environment" recordRevision="revision-a"
        approvalSubject="environment-source" source={artifactHtmlBundleFromBodyV1('<main>environment</main>')}
        requestedCapabilities={{ hostMethods: ['context', 'watchContext'] }}
        target={{ kind: 'session', sessionId: 'session-a' }}
        runtime={runtime} testID="environment-html"
    />);
    const frame = await waitForCallerFrame();
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const transport = frame.webMessageBridge as Readonly<{
        attachHostMessages: (send: (message: unknown) => void) => (() => void);
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    const posted: Array<{ payload?: { kind?: string; surface?: Record<string, unknown> } }> = [];
    const detach = transport.attachHostMessages((message) => posted.push(message as never));
    const receipt = { consumeTransientActivation: () => false };
    const send = async (sequence: number, kind: string, payload: unknown) => await transport.onMessage(
        { data: { version: 1, identity, sequence, kind, payload }, origin: 'null' } as MessageEvent,
        receipt,
    );
    await send(1, 'ready', { ready: true });
    // Negotiation establishes the API; actual context reads own environment facts.
    const negotiated = await send(2, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' }) as
        { payload?: { kind?: string; surface?: Record<string, unknown> } };
    expect(negotiated.payload?.kind).toBe('negotiated');
    expect(negotiated.payload).not.toHaveProperty('surface');
    const context = await send(3, 'hostApi', {
        wireVersion: 1, kind: 'request', identity, requestId: 'environment-context', method: 'context',
    }) as { payload?: { result?: { surface?: Record<string, unknown> } } };
    const surface = context.payload!.result!.surface!;
    // The same environment facts every installed surface receives, from the one producer.
    expect(surface).toMatchObject({
        direction: expect.stringMatching(/^(ltr|rtl)$/),
        colorScheme: expect.stringMatching(/^(light|dark)$/),
        contrast: expect.stringMatching(/^(normal|high)$/),
        textScale: expect.any(Number),
        reducedMotion: expect.any(Boolean),
        locale: expect.any(String),
        safeAreaInsets: expect.objectContaining({ top: expect.any(Number) }),
        theme: expect.any(Object),
    });
    // The actual context reader must admit the complete host environment.
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse(surface).success).toBe(true);
    expect(surface).toMatchObject({
        mount: { kind: 'embedded', role: 'callerHostedHtml', presentation: 'content' },
        target: { kind: 'session', sessionId: 'session-a' },
        accountEncryptionMode: 'plain',
        translations: {},
    });
    detach();
});

it('says that a page is loading while its mounted frame is still blank', async () => {
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context', 'watchContext'],
        createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const screen = await renderScreen(<HostedHtmlSurfaceAdapter title="Slow page" recordRevision="slow-1" approvalSubject="slow"
        source={artifactHtmlBundleFromBodyV1('<main>Slow page</main>')} requestedCapabilities={undefined}
        target={{ kind: 'app' }} runtime={runtime} testID="slow-html" />);
    try {
        const frame = await waitForCallerFrame();
        expect(screen.findByTestId('slow-html-loading')).not.toBeNull();
        await act(async () => { (frame.onLoad as () => void)(); });
        expect(screen.findByTestId('slow-html-loading')).toBeNull();
    } finally { await screen.unmount(); }
});

it('mounts the physical caller frame synchronously without extra loading commits once guest bootstrap is warmed', async () => {
    const { buildHostedHtmlDocument } = await import('@/components/plugins/hostedWeb/buildHostedHtmlDocument');
    await buildHostedHtmlDocument(artifactHtmlBundleFromBodyV1('<p>warm</p>'), {
        identity: { instanceId: 'warm-id', mountNonce: 'warm-nonce' },
        frameOrigin: 'null',
        hostOrigin: 'https://app.example.com',
    });
    observations.frames.length = 0;
    let commits = 0;
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['context', 'watchContext'],
        createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    const screen = await renderScreen(
        <React.Profiler id="hosted-html-mount" onRender={() => { commits += 1; }}>
            <HostedHtmlSurfaceAdapter
                title="Sync mount" recordRevision="sync-1" approvalSubject="sync-subject"
                source={artifactHtmlBundleFromBodyV1('<main>Sync ready</main>')}
                requestedCapabilities={{ hostMethods: ['context'] }}
                target={{ kind: 'app' }} runtime={runtime} testID="sync-html"
            />
        </React.Profiler>,
    );
    try {
        expect(observations.frames.length).toBeGreaterThanOrEqual(1);
        expect(commits).toBeLessThanOrEqual(2);
    } finally {
        await screen.unmount();
    }
});

it('retains the document and its global watch while a contextual Resource follows its binding', async () => {
    const source = artifactHtmlBundleFromBodyV1('<main>Resource preview</main>');
    const digest = `sha256:${'a'.repeat(64)}` as const;
    const pluginId = 'acme.preview';
    const localIds = ['status', 'global'] as const;
    const resources = localIds.map(localId => ({ pluginId, localId }));
    const requestedCapabilities = { hostMethods: ['watchResource'], resources };
    let occurrenceId = 'first';
    const opened: Array<{ occurrenceId: string; resourceId: string }> = [];
    const closed: string[] = [];
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'viewer-home', accountId: 'viewer-account', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        admittedHostMethods: ['watchResource'],
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
        createRequestController: (publishResourceEvent, mount) => createSessionCallerHostedHtmlRequestController({
            sessionId: 'session-a', serverId: 'viewer-home', serverIdentityId: 'viewer-home', accountId: 'viewer-account',
            surfaceTarget: mount?.target,
            executeHostAction: async () => ({ ok: true, result: null }),
            isAccountCurrent: () => true, isSessionCurrent: () => true, isSessionOwned: () => true,
            pluginTarget: {
                machineId: 'machine-a', serverId: 'viewer-home', isCurrent: () => true,
                get projection(): PluginUiProjectionModel {
                    return {
                        ...EMPTY_PLUGIN_UI_PROJECTION,
                        installedPackagesById: {
                            [pluginId]: { id: pluginId, displayName: 'Preview', enabled: true, occurrenceId,
                                source: { kind: 'localPath', locator: pluginId } },
                        },
                        resourcesById: Object.fromEntries<PluginUiResourceProjection>(localIds.map(id => [`${pluginId}/${id}`, {
                            pluginId, id, digest, contentType: 'application/json', resourceKind: 'config',
                            path: `${id}.json`, scope: id === 'global' ? 'global' : 'session',
                        }])),
                    };
                },
            },
            publishResourceEvent, notify: () => {},
            watchResource: {
                open: async (_machine, request) => {
                    if (!('callerPluginId' in request) || !('localId' in request.resource)) throw new Error('Expected plugin Resource');
                    opened.push({ occurrenceId: request.expectedCallerOccurrenceId!, resourceId: request.resource.localId });
                    return { supported: true, result: { ok: true, subscriptionId: request.subscriptionId, digest } };
                },
                next: async (_machine, { signal }) => new Promise(resolve => {
                    signal?.addEventListener('abort', () => resolve({ supported: false, reason: 'aborted' }), { once: true });
                }),
                close: async (_machine, request) => { closed.push(request.subscriptionId); },
            },
        }),
    };
    const render = (headOid: string) => <HostedHtmlSurfaceAdapter
        sessionId="session-a" title="Resource preview" recordRevision="initial" approvalSubject="preview" testID="resource-preview-html"
        source={source} requestedCapabilities={requestedCapabilities}
        target={{ kind: 'session', sessionId: 'session-a', headOid }} runtime={runtime} />;
    const screen = await renderScreen(render('abc123'));
    const frame = await waitForCallerFrame();
    const document = screen.tree.findByType('BrowserViewFrame').props.document;
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    const transport = frame.webMessageBridge as Readonly<{
        attachHostMessages: (send: (message: unknown) => void) => (() => void);
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    const posted: unknown[] = [];
    const detach = transport.attachHostMessages(message => posted.push(message));
    let sequence = 0;
    const send = (kind: string, payload: unknown) => transport.onMessage(
        { data: { version: 1, identity, sequence: ++sequence, kind, payload }, origin: 'null' } as MessageEvent,
        { consumeTransientActivation: () => false },
    );
    const watch = async (localId: typeof localIds[number], subscriptionId: string = localId) => {
        const response = await send('hostApi', {
            wireVersion: 1, kind: 'subscribe', identity, requestId: `watch-${sequence}`, subscriptionId, method: 'watchResource',
            payload: { resource: { pluginId, localId } },
        });
        expect(response).toMatchObject({ payload: { kind: 'result', result: { subscriptionId } } });
    };
    const expired = () => posted.filter(message => JSON.stringify(message).includes('expired_resource'));
    try {
        await send('ready', { ready: true });
        await send('hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
        await watch('status');
        await watch('global');

        await screen.update(render('abc123'));
        expect(closed).toHaveLength(0);

        await screen.update(render('def456'));
        expect(screen.tree.findByType('BrowserViewFrame').props.document).toBe(document);
        expect(closed).toHaveLength(1);
        expect(expired()).toHaveLength(1);

        occurrenceId = 'second';
        await watch('status', 'reopened');
        expect(opened.at(-1)).toEqual({ occurrenceId: 'second', resourceId: 'status' });
        expect(expired()).toHaveLength(1);
    } finally { detach(); }
});

it('admits only question-form proposals from an embedded question page', async () => {
    const received: unknown[] = [];
    const runtime: CallerHostedHtmlRuntime = {
        serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
        purpose: 'questionPage',
        admittedHostMethods: ['context', 'watchContext'],
        createRequestController: () => createQuestionPageRequestController(proposal => {
            if (proposal.values?.includes('stale-choice')) return false;
            received.push(proposal);
            return true;
        }),
        lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
    };
    await renderScreen(<HostedHtmlSurfaceAdapter
        sessionId="session-a" title="question" recordRevision="revision-a" approvalSubject="question-key"
        source={artifactHtmlBundleFromBodyV1('<main>question</main>')}
        requestedCapabilities={{ hostMethods: ['executeAction', 'readResource', 'notify'], network: 'open' }}
        target={{ kind: 'session', sessionId: 'session-a' }} runtime={runtime} testID="question-html"
    />);
    const frame = await waitForCallerFrame();
    const policy = String(frame.html).match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
    for (const directive of ['connect-src data:;', 'img-src data:;', "style-src 'unsafe-inline' data:;", "form-action 'none'"]) {
        expect(policy).toContain(directive);
    }
    const encoded = String(frame.html).match(/Object\.freeze\((\{.*?\})\),writable:false/)?.[1];
    if (!encoded) throw new Error('expected_inline_frame_bootstrap');
    const { identity } = JSON.parse(encoded) as { identity: { instanceId: string; mountNonce: string } };
    let sequence = 0;
    const transport = frame.webMessageBridge as Readonly<{
        onMessage: (event: MessageEvent, receipt: { consumeTransientActivation(): boolean }) => unknown;
    }>;
    const send = async (kind: string, payload: unknown) => await transport.onMessage(
        { data: { version: 1, identity, sequence: ++sequence, kind, payload }, origin: 'null' } as MessageEvent,
        { consumeTransientActivation: () => false },
    );
    await send('ready', { ready: true });
    const negotiation = await send('hostApi', {
        wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.13.0',
    });
    expect(negotiation).toMatchObject({ payload: { methods: ['context', 'watchContext', 'proposeAnswer'] } });
    const request = (requestId: string, method: string, payload: unknown) => send('hostApi', {
        wireVersion: 1, kind: 'request', identity, requestId, method, payload,
    });
    for (const action of ['session.message.send', 'session.user_action.answer']) {
        await expect(request(action, 'executeAction', { action, input: { sessionId: 'session-a' } }))
            .resolves.toMatchObject({ payload: { kind: 'error', error: { code: 'unsupported_method' } } });
    }
    await expect(request('permission', 'respondToSessionPermission', { requestId: 'approval' }))
        .resolves.toMatchObject({ payload: { kind: 'error', error: { code: 'unsupported_method' } } });
    await expect(request('invalid', 'proposeAnswer', { values: [17] }))
        .resolves.toMatchObject({ payload: { kind: 'error', error: { code: 'invalid_payload' } } });
    await expect(request('refused', 'proposeAnswer', { values: ['stale-choice'] }))
        .resolves.toMatchObject({ payload: { kind: 'error', error: { code: 'denied' } } });
    expect(received).toHaveLength(0);
    await expect(request('proposal', 'proposeAnswer', { values: ['choice-a'] }))
        .resolves.toMatchObject({ payload: { kind: 'result', result: null } });
    expect(received).toEqual([{ values: ['choice-a'] }]);
});
