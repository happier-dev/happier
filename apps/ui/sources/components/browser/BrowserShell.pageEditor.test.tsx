import { BrowserDiagnosticsEvalResultV1Schema, type BrowserDiagnosticsEvalRequestV1 } from '@happier-dev/protocol/browser/diagnostics/v1';
import type { BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import type { DeploymentReadTransportV1 } from '@happier-dev/deployments';
import * as React from 'react';
import { View } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import { createBrowserAnnotationCaptureProvider, createBrowserContextState } from '@/sync/domains/browser/context';
import * as reducer from '@/sync/domains/browser/control/reducer';
import { initialLiveStreamPlayerState } from '@/sync/domains/machines/peer/mediation/stream/player';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { BrowserStreamedSurfaceRuntime } from './adapters/BrowserStreamedTarget';
import { BrowserShell } from './BrowserShell';
import { BrowserViewHost } from './BrowserViewHost';
import { usePageBarFoldsChrome } from '@/components/navigation/mobile/chrome/pageBarChromeFold';
import { SideChatInFlowLauncherContext, useSideChatTitleRowClaims } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { ProjectPageBackProvider, useProjectPageBack, useProjectPageBackRegistration } from '@/components/projects/detail/projectPageBack';
import { createBrowserDiagnosticsUiStore } from '@/sync/domains/browser/diagnostics/store';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { openPageEditor, type OpenPageEditorRequest } from './pageEditor/openPageEditor';

const windowSize = vi.hoisted(() => ({ width: 390, height: 844 }));
const transport = vi.hoisted(() => ({
    listEnvironments: vi.fn<DeploymentReadTransportV1['listEnvironments']>(),
    readEnvironment: vi.fn<DeploymentReadTransportV1['readEnvironment']>(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ ...windowSize, scale: 3, fontScale: 1 }) });
});
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, credentials: null }) }));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('@/components/projects/deployments/deploymentReadTransport', () => ({ createDeploymentReadTransport: () => transport }));

const address = 'https://site.test/shop';
const lifetime: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'nora' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };

function managedPage(controlled = false) {
    const events: readonly BrowserEventV1[] = [{ kind: 'sessionCreated', eventId: 'e1', browserSessionId: 'browser', profileId: 'profile', occurredAt: 1 }, {
        kind: 'viewOpened', eventId: 'e2', browserSessionId: 'browser', viewId: 'shop', target: { kind: 'externalUrl', targetId: 'page', url: address },
        platform: 'web', currentUrl: address, adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
        adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }), occurredAt: 2,
    }, { kind: 'viewFocused', eventId: 'e3', browserSessionId: 'browser', viewId: 'shop', occurredAt: 3 }, ...(controlled ? [{ kind: 'controllerChanged' as const, eventId: 'e4', browserSessionId: 'browser', viewId: 'shop', occurredAt: 4,
        navigationGeneration: 0, state: { browserSessionId: 'browser', viewId: 'shop', controller: 'human' as const, controlEpoch: 1 } }] : [])];
    return events.reduce((state, event) => reducer.applyBrowserControlEvent(state, event), reducer.createBrowserControlState());
}

const held: BrowserStreamedSurfaceRuntime = { machineName: null, playerState: null, input: { sourceId: 'shop', streamId: 'nora', send: () => {},
    viewport: { width: 1280, height: 800, deviceScaleFactor: 1 }, viewerInput: { controlling: true, controlEpoch: 1 } } };

type BrowserProps = Partial<React.ComponentProps<typeof BrowserShell>>;

function Browser(props: BrowserProps) {
    const [context, setContext] = React.useState(createBrowserContextState);
    const latest = React.useRef(context);
    latest.current = context;
    const capture = React.useMemo(() => createBrowserAnnotationCaptureProvider({ captureScreenshot: async () => ({ ok: true,
        snapshot: { bytes: new Uint8Array([1]), mimeType: 'image/png', width: 40, height: 30, sizeBytes: 1 } }) }), []);
    return <BrowserShell browserSessionId="browser" platform="web" state={managedPage()} headerAccessory={<View testID="which-browser" />} accountLifetime={lifetime} onCommand={() => {}} testID="browser-shell" {...props} browserContext={{
        state: context, readState: () => latest.current, onStateChange: setContext, attachmentsUploadsEnabled: true, annotationCaptureProvider: capture, accountScope: lifetime.scope,
        contextCapabilities: { enabled: true, available: true, supportedContextKinds: ['browserPageReference', 'browserAnnotation'], supportedAdapterKinds: ['chromiumSidecar'],
            screenshot: { supported: true, requiresAttachmentUploads: true }, text: { maxSelectionChars: 2048, maxSummaryChars: 8192 }, disabledReasons: [], policyDeniedReasons: [] },
        commitAnnotation: async () => ({ ok: false, reason: 'not_attached' }),
    }} />;
}
const browser = (props: BrowserProps = {}) => renderScreen(<Browser {...props} />);
const openEditor = (more: Partial<OpenPageEditorRequest> = {}) => act(async () => { await openPageEditor({ projectSourceId: 'site', environmentId: 'production', address, ...more }, { lifetime, open: async (_target, { onOpened }) => {
    onOpened({ browserSessionId: 'browser', viewId: 'shop' });
    return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [], outcome: 'workspaceTab' } };
} }); });

/** The computer's side of the page: a button that is pressed, and written into with the second press until `leave`. */
function managedPageWithButton() {
    const part = { kind: 'button', tag: 'button', partName: 'Buy', words: 'Buy', target: { kind: 'selector', selector: '#buy', matchCount: 1 }, styles: {},
        rect: { x: 1, y: 2, width: 30, height: 20 }, fallback: null, matchCount: 1, parents: [], previous: null, next: null, pageColors: [], linkAddress: null, imageAddress: null, sameParts: 1 };
    const written = createDeferred<unknown>(), nothingMore = new Promise<never>(() => {});
    const answers: Record<string, unknown> = { pick: { kind: 'picked', part }, write: { kind: 'writing' }, awaitWriting: written.promise, follow: nothingMore, hover: nothingMore };
    const picked: unknown[] = [];
    const execute = async (_id: string, raw: unknown) => {
        const request = raw as BrowserDiagnosticsEvalRequestV1;
        const command: { kind?: string; point?: unknown } = JSON.parse(/document, (\{[^\n]*\})/u.exec(request.expression)?.[1] ?? '{}');
        if (command.kind === 'pick') picked.push(command.point);
        const reply = await (answers[command.kind ?? ''] ?? { kind: 'applied' });
        return { ok: true as const, result: BrowserDiagnosticsEvalResultV1Schema.parse({ v: 1, evalRequestId: request.evalRequestId, viewId: request.viewId,
            navigationGeneration: request.navigationGeneration, status: 'completed', tier: 'cdp', audited: true, result: { type: 'string', value: JSON.stringify(reply) } }) };
    };
    return {
        picked,
        leave: (text: string) => written.resolve({ kind: 'written', text }),
        props: {
            browserDiagnostics: { state: createBrowserDiagnosticsUiStore(), executeForManagedDocument: (_scope, ...args) => execute(args[0], args[1]),
                requestEval: () => false, requestGetProperties: () => false, requestReleaseObjectGroup: () => false },
            streamedBrowserRuntime: { machineName: null, playerState: null, input: { sourceId: 'source', streamId: 'stream', send: () => {},
                viewport: { width: 1280, height: 800, deviceScaleFactor: 1, emulation: { kind: 'fitViewer' } } } },
        } satisfies BrowserProps,
    };
}

describe('changing a page in the Browser', () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    beforeEach(() => {
        transport.readEnvironment.mockResolvedValue({ ok: false, failure: { code: 'not_found', retryable: false } });
        transport.listEnvironments.mockResolvedValue({ ok: true, value: { items: [], nextCursor: null } });
    });

    it.each(['missing', 'ended'] as const)('reopens a page of the editor through its original managed open (%s)', async (standing) => {
        const refresh = vi.fn();
        const navigateInPlace = vi.fn();
        const absent = standing === 'ended' ? { machineName: null, onRetry: refresh,
            playerState: { ...initialLiveStreamPlayerState, phase: 'stopped' as const } } : { machineName: null, playerState: null, terminal: true, missingView: true as const, onRetry: refresh };
        const operations: string[] = [];
        const screen = await browser({ streamedBrowserRuntime: absent, onNavigateInPlace: navigateInPlace });
        try {
            await act(async () => {
                await openPageEditor({ projectSourceId: 'site', environmentId: 'production', address }, {
                    lifetime, open: async (_target, { liveRequestRules, onOpened }) => {
                        expect(liveRequestRules?.services[0]).toMatchObject({ mode: 'answers', unanswered: 'pass' });
                        operations.push('rules', 'open');
                        onOpened({ browserSessionId: 'browser', viewId: 'shop',
                            setLiveRequestRules: async () => ({ ok: true, changed: true }),
                            reload: async () => ({ status: 'dispatched' }),
                        });
                        return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar',
                            events: [], outcome: 'workspaceTab' } };
                    },
                });
            });
            expect(screen.findByTestId('page-editor.row')).toBeTruthy();
            const card = screen.findByType(SurfaceStateCard);
            await act(async () => { await card.props.action.onPress(); });
            expect(operations).toEqual(['rules', 'open', 'rules', 'open']);
            expect(screen.findByTestId('page-editor.row')).toBeTruthy();
            expect(refresh).toHaveBeenCalledOnce();
            expect(navigateInPlace).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it.each([390, 1440])('is offered in the page’s menu and says when the website is not one of yours at width %i', async (width) => {
        windowSize.width = width;
        const screen = await browser();
        await screen.pressByTestIdAsync('browser-shell-overflow');
        await screen.pressByTestIdAsync('browser-shell-overflow-item-change-page');
        expect(screen.findByTestId('page-editor.noEnvironment')).toBeTruthy();
        expect(screen.findByTestId('browser-shell-address')).toBeTruthy();
        await screen.pressByTestIdAsync('page-editor.not-ready.close');
        expect(screen.findByTestId('page-editor.noEnvironment')).toBeFalsy();
    });

    it.each([390, 1440])('keeps the address while the page is changed and gives the Browser back on close at width %i', async (width) => {
        windowSize.width = width;
        const screen = await browser();
        await openEditor();
        expect(screen.findByTestId('page-editor.row')).toBeTruthy();
        expect(screen.findByTestId('browser-shell-address')).toBeTruthy();
        expect(Boolean(screen.findByTestId('browser-shell-bottom-bar'))).toBe(false);
        await screen.pressByTestIdAsync('page-editor.close');
        expect(screen.findByTestId('page-editor.row')).toBeFalsy();
        expect(Boolean(screen.findByTestId('browser-shell-bottom-bar'))).toBe(width === 390);
    });

    it('has the phone to itself, and Back leaves the editor before it leaves the page', async () => {
        windowSize.width = 390;
        const leavePage = vi.fn();
        function Details() { useProjectPageBack(true, leavePage, 'details'); return null; }
        function Project({ page }: Readonly<{ page: boolean }>) {
            const { onBack, ownBar, register } = useProjectPageBackRegistration();
            const sideChat = useSideChatTitleRowClaims(true);
            const dockFolds = usePageBarFoldsChrome();
            return <SideChatInFlowLauncherContext.Provider value={{ ...sideChat, launcher: null }}><ProjectPageBackProvider value={register}>
                <View testID="back" {...{ onBack }} />
                {ownBar ? null : <View testID="project-bar" />}
                {dockFolds ? null : <View testID="project-dock" />}
                {sideChat.claimant ? null : <View testID="side-chat-button" />}
                <Details />{page ? <Browser /> : null}
            </ProjectPageBackProvider></SideChatInFlowLauncherContext.Provider>;
        }
        const screen = await renderScreen(<Project page />);
        const goBack = () => act(async () => { screen.findByTestId('back')!.props.onBack(); });
        const around = () => ['project-bar', 'project-dock', 'side-chat-button'].map(id => Boolean(screen.findByTestId(id)));
        expect(around()).toEqual([true, true, true]);
        await openEditor();
        expect(around()).toEqual([false, false, false]);
        await goBack();
        expect(screen.findByTestId('page-editor.row')).toBeFalsy();
        expect(around()).toEqual([true, true, true]);
        expect(leavePage).not.toHaveBeenCalled();
        await goBack();
        expect(leavePage).toHaveBeenCalledOnce();

        await openEditor();
        expect(around()).toEqual([false, false, false]);
        await act(async () => { screen.update(<Project page={false} />); });
        expect(around()).toEqual([true, true, true]);
    });

    it.each([390, 1440])('only shows who gets which page and leaves the page under the pointer at width %i', async (width) => {
        windowSize.width = width;
        const screen = await browser();
        await openEditor({ look: { versionId: 'a', us: true, names: [], share: 0 } });
        expect(screen.findByTestId('page-look')).toBeTruthy();
        expect(screen.findByTestId('browser-shell-address')).toBeTruthy();
        expect(screen.findByTestId('page-editor.row')).toBeFalsy();
        expect(screen.findByTestId('page-editor.stage')).toBeFalsy();
        expect(screen.root.findByType(BrowserViewHost).props.onPagePress).toBeUndefined();
        await screen.pressByTestIdAsync('page-look.back');
        expect(screen.findByTestId('page-look')).toBeFalsy();
    });

    it('says that somebody types on the page, so that the keys go to its own text', async () => {
        windowSize.width = 1440;
        // The number fields ask the browser's own element type, which this renderer lacks.
        vi.stubGlobal('HTMLInputElement', class {});
        const page = managedPageWithButton();
        const screen = await browser(page.props);
        await openEditor();
        const press = screen.root.findByType(BrowserViewHost).props.onPagePress;
        if (!press) throw new Error('Expected a page editor press handler');
        await act(async () => { await press({ x: 5, y: 5 }, { width: 1280, height: 800 }); });
        await vi.waitFor(() => expect(screen.findByTestId('page-editor.selected')).toBeTruthy());
        expect(press.writing).toBe(false);
        await act(async () => { void press({ x: 5, y: 5 }, { width: 1280, height: 800 }); });
        await vi.waitFor(() => expect(press.writing).toBe(true));
        await act(async () => { page.leave('Buy now'); });
        await vi.waitFor(() => expect(press.writing).toBe(false));
    });

    it.each([['moves and is sent smaller', 1, 960], ['is sent at the size of the page to a fine screen', 2, 1280]] as const)('finds what was pressed while the picture %s', async (_case, deviceScaleFactor, width) => {
        windowSize.width = 1440;
        vi.stubGlobal('HTMLInputElement', class {});
        const page = managedPageWithButton();
        const input = { ...page.props.streamedBrowserRuntime.input, viewport: { width: 1280, height: 800, deviceScaleFactor } };
        const screen = await browser({ ...page.props, streamedBrowserRuntime: { ...page.props.streamedBrowserRuntime, input } });
        await openEditor();
        const press = screen.root.findByType(BrowserViewHost).props.onPagePress!;
        await act(async () => { await press({ x: width / 2, y: width / 4 }, { width, height: width * 800 / 1280 }); });
        await vi.waitFor(() => expect(page.picked).toEqual([{ x: 640, y: 320 }]));
    });

    it('leaves only the editor over a page the person has: no choice of browser and nobody to hand it back to', async () => {
        windowSize.width = 1440;
        const screen = await browser({ state: managedPage(true), streamedBrowserRuntime: held });
        const around = () => ['which-browser', 'browser-shell-presence'].map(id => Boolean(screen.findByTestId(id)));
        expect(around()).toEqual([true, true]);
        await openEditor();
        expect(around()).toEqual([false, false]);
        await screen.pressByTestIdAsync('page-editor.close');
        expect(around()).toEqual([true, true]);
    });

    it('stops changing the page when somebody marks it up', async () => {
        installImageAnnotationCanvasBoundary();
        windowSize.width = 1440;
        const screen = await browser();
        await openEditor();
        expect(screen.root.findByType(BrowserViewHost).props.onPagePress).toBeTypeOf('function');
        await screen.pressByTestIdAsync('browser-shell-mark-up');
        await vi.waitFor(() => expect(screen.findByTestId('browser-annotator-stage')).toBeTruthy());
        expect(screen.root.findByType(BrowserViewHost).props.onPagePress).toBeUndefined();
        expect(screen.findByTestId('page-editor.row')).toBeFalsy();
    });
});
