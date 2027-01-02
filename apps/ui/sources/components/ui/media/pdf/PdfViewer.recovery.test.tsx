// @vitest-environment jsdom
import * as React from 'react';
import { Blob as NodeBlob } from 'node:buffer';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { Platform } from 'react-native';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';

import { renderHook, renderScreen } from '@/dev/testkit';
import { createSessionFileNativeTransferBoundary } from '@/components/sessions/files/sessionFileNativeTransferTestkit';
import { createSessionFilesViewFixture, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { transferMachine } from '@/components/sessions/files/sessionFileTransferTestkit';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { FindBar } from '@/components/ui/find/FindBar';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { KeyboardShortcutProvider, useFindSurfaceRuntime, useKeyboardCommand } from '@/keyboard/KeyboardShortcutProvider';
import type { PdfZoom } from './pdfZoom';
import { createPdfSliceAssembler } from './pdfNativeBridge';
import { clearLoadedPdfjsWebViewRuntime } from './pdfjsWebViewRuntime';
import { PdfViewer as NativePdfViewer } from './PdfViewer';
import { PdfViewer as WebPdfViewer } from './PdfViewer.web';
import { useFilePreviewSource, type FilePreviewSourceState, type UseFilePreviewSourceInput } from '../useFilePreviewSource';

const files = vi.hoisted(() => new Map<string, { exists: boolean; bytes: number[] }>());
const pages = vi.hoisted(() => [] as Array<{
    loaded: boolean; scripts: string[]; opened: Uint8Array | null; documentId: string | null; document: Document;
}>);
const appearance = vi.hoisted(() => ({ well: '#f0f0f0' }));
const protectedDocument = vi.hoisted(() => ({ active: false, webLoads: 0, textPages: [''] as string[] }));
const runtimeAsset = vi.hoisted(() => ({ reads: 0, failNext: false }));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const runtime = await createUnistylesMock();
    return { ...runtime, useUnistyles: () => {
        const { theme, rt } = runtime.useUnistyles();
        return { rt, theme: { ...theme, colors: { ...theme.colors, surface: { ...theme.colors.surface, inset: appearance.well } } } };
    } };
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
// The OS file API is the sink/read boundary; preview and PDF slice custody stay real.
vi.mock('expo-file-system', () => ({
    Paths: { cache: 'file:///pdf-recovery-cache' },
    Directory: class {
        readonly uri: string;
        constructor(parent: string | { uri: string }, name?: string) { this.uri = (typeof parent === 'string' ? parent : parent.uri) + (name ? '/' + name : ''); }
        create() {}
    },
    File: class {
        readonly uri: string;
        constructor(parent: string | { uri: string }, name?: string) {
            this.uri = (typeof parent === 'string' ? parent : parent.uri) + (name ? '/' + name : '');
            if (!files.has(this.uri)) files.set(this.uri, { exists: false, bytes: [] });
        }
        get exists() { return files.get(this.uri)!.exists; }
        get size() { return files.get(this.uri)!.bytes.length; }
        create() { files.get(this.uri)!.exists = true; }
        delete() { files.get(this.uri)!.exists = false; }
        async bytes() { return new Uint8Array(files.get(this.uri)!.bytes); }
        open() {
            const file = files.get(this.uri)!;
            return { offset: 0, writeBytes: (bytes: Uint8Array) => file.bytes.push(...bytes),
                async readBytes(length: number) { const value = new Uint8Array(file.bytes.slice(this.offset, this.offset + length)); this.offset += value.length; return value; },
                close() {} };
        }
    },
}));
vi.mock('./pdfjsWebViewBundle.generated', () => ({
    requirePdfjsWebViewBundleAsset: () => 'pdfjs-runtime-asset',
    PDFJS_WEBVIEW_BUNDLE_BYTES: 0,
}));
vi.mock('expo-asset', () => ({
    Asset: {
        fromModule: (asset: string) => ({
            localUri: `file:///app/assets/${asset}`,
            downloadAsync: async () => {
                runtimeAsset.reads += 1;
                if (runtimeAsset.failNext) {
                    runtimeAsset.failNext = false;
                    throw new Error('pdf runtime asset unavailable');
                }
            },
        }),
    },
}));
// Physical WebView loading/injection is the boundary; execute the real slice assembler.
vi.mock('react-native-webview', async () => {
    const React = await import('react');
    return { WebView: React.forwardRef(function WebView(props: Record<string, unknown>, ref) {
        const [page] = React.useState(() => {
            const value = { loaded: false, scripts: [] as string[], opened: null as Uint8Array | null,
                documentId: null as string | null, document: document.implementation.createHTMLDocument() };
            pages.push(value); return value;
        });
        const assembler = React.useRef<ReturnType<typeof createPdfSliceAssembler> | null>(null);
        const html = (props.source as { html: string }).html;
        React.useLayoutEffect(() => {
            page.loaded = false;
            page.opened = null;
            page.document.documentElement.innerHTML = html;
        }, [html, page]);
        React.useImperativeHandle(ref, () => ({ injectJavaScript(script: string) {
            page.scripts.push(script);
            if (!page.loaded) return;
            const post = (message: Record<string, unknown>) => {
                (props.onMessage as (event: unknown) => void)({ nativeEvent: { data: JSON.stringify({ ...message, documentId: page.documentId }) } });
            };
            Function('window', 'document', script)({
                __pdfRestore() {}, __pdfZoom() {}, __pdfDispose() {},
                __pdfBind(identity: string) { page.documentId = identity; },
                __pdfBegin(size: number) { assembler.current = createPdfSliceAssembler(size); },
                __pdfAppend(slice: string) { assembler.current!.append(slice); },
                __pdfOpen() {
                    page.opened = assembler.current!.finish();
                    post(protectedDocument.active
                        ? { type: 'password', reason: 'required' }
                        : { type: 'ready', pages: 1 });
                },
                __pdfUnlock(identity: string, value: string) {
                    if (identity !== page.documentId) throw new Error('Password sent to the wrong WebView');
                    post(value === 'read-page-one' ? { type: 'ready', pages: 1 } : { type: 'password', reason: 'incorrect' });
                },
            }, page.document);
        } }), [page, props.onMessage]);
        return React.createElement('WebView', { ...props, onLoadEnd: () => {
            page.loaded = true; (props.onLoadEnd as () => void)();
        } });
    }) };
});
// pdf.js is the library boundary. Loader, canvas owner, state and Find remain real.
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
    version: 'test', GlobalWorkerOptions: { workerSrc: '' },
    PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
    getDocument: () => {
        protectedDocument.webLoads++;
        const document = { numPages: protectedDocument.textPages.length,
        getPage: async (page: number) => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
            getTextContent: async () => ({ items: [{ str: protectedDocument.textPages[page - 1]! }] }), render: () => ({ promise: Promise.resolve(), cancel() {} }) }),
        };
        const ready = createDeferred<typeof document>();
        const task = { promise: ready.promise, onPassword: undefined as ((answer: (password: string) => void, reason: number) => void) | undefined,
            destroy: async () => { ready.reject(new Error('Closed PDF')); } };
        const reply = (value: string) => {
            if (value === 'read-page-one') ready.resolve(document);
            else queueMicrotask(() => task.onPassword?.(reply, 2));
        };
        if (protectedDocument.active) queueMicrotask(() => task.onPassword?.(reply, 1));
        else ready.resolve(document);
        return task;
    },
    TextLayer: class {
        textDivs: HTMLElement[] = [];
        constructor(private readonly input: { container: HTMLElement; textContentSource: { items: { str: string }[] } }) {}
        async render() {
            for (const item of this.input.textContentSource.items) {
                const span = document.createElement('span');
                span.textContent = item.str;
                this.input.container.append(span);
                this.textDivs.push(span);
            }
        }
        cancel() {}
    },
}));

describe('PDF rendered recovery', () => {
    let transfer: ReturnType<typeof createSessionFileNativeTransferBoundary>;
    let disposeWorkspace: (() => Promise<void>) | undefined;
    const bytes = new TextEncoder().encode('%PDF-1.7');
    beforeAll(prepareSessionFilesViewTestkit);
    beforeEach(() => {
        appearance.well = '#f0f0f0';
        Platform.OS = 'ios'; files.clear(); pages.length = 0;
        clearLoadedPdfjsWebViewRuntime();
        runtimeAsset.reads = 0;
        runtimeAsset.failNext = false;
        files.set('file:///app/assets/pdfjs-runtime-asset', { exists: true, bytes: Array.from(new TextEncoder().encode('/* pdfjs runtime */')) });
        protectedDocument.active = false; protectedDocument.webLoads = 0; protectedDocument.textPages = [''];
    });
    const setupWorkspace = async (platform: 'web' | 'ios' = 'ios') => {
        Platform.OS = platform;
        transfer = createSessionFileNativeTransferBoundary({ bytes, name: 'recovery.pdf' });
        const serverUrl = 'https://session-file-views.test';
        const serverIdentityId = 'srv_pdf_recovery';
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'alice', machineId: 'm1',
            actionId: 'daemon.filesystem.download', tokenEpoch: 0,
            execute: (input, { target }) => {
                if (target.kind !== 'machine') throw new Error('Expected the preview Machine target');
                return transfer.rpc({ targetId: target.machineId,
                    method: getActionSpec('daemon.filesystem.download').bindings!.rpcMethod!, payload: input });
            },
        });
        const machine = transferMachine({ id: 'm1', storageMode: 'plain', installationId: boundary.machine.installationId,
            installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey, replacedByMachineId: null, access: boundary.machine.access });
        const row = { ...boundary.machine, operationProtocolCapabilities: machine.operationProtocolCapabilities,
            operationProtocolCapabilitiesRevision: machine.operationProtocolCapabilitiesRevision,
            daemonState: encodePlainMachineStoredContent(machine.daemonState) };
        const fixture = await createSessionFilesViewFixture({ rootPath: '/repo', machine, serverIdentityId,
            credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'alice', provenance: { v: 1, kind: 'account', authority: 'present_user' }, tokenEpoch: 0 })).toString('base64url')}.signature` },
            machineCarrierOrigin: transfer.origin, rpc: transfer.rpc, request: async (url, init) => {
                const parsed = new URL(String(url));
                if (parsed.pathname === '/v1/machines') return Response.json([row]);
                if (parsed.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                    id => id === row.id ? row : null);
                if (parsed.pathname === '/v1/machines/m1') return Response.json({ machine: row });
                if (parsed.pathname.startsWith('/v1/actions/')) {
                    const response = await boundary.handle(parsed, init);
                    if (response) return response;
                }
                return transfer.request(url, init);
            } });
        disposeWorkspace = fixture.dispose;
        fixture.storage.getState().applySettingsLocal({ filesImagePreviewCacheMaxEntries: 10, filesImagePreviewCacheMaxTotalBytes: 1_000_000, filesImagePreviewMaxBytes: 1_000_000 });
        return fixture;
    };
    afterEach(async () => { await disposeWorkspace?.(); disposeWorkspace = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
    const base = { title: 'recovery.pdf', isActive: true, findSurfaceId: 'pdf-recovery', zoom: 'fit-width' as const, onZoomChange() {}, showPagePill: false };

    it.each(['web', 'ios'] as const)('unlocks %s in place without rereading the file and reopens locked', async (platform) => {
        const fixture = await setupWorkspace(platform);
        protectedDocument.active = true;
        const blobs = new Map<string, NodeBlob>();
        const fetchBlob = vi.fn(async (uri: string) => ({ ok: true, arrayBuffer: () => blobs.get(uri)!.arrayBuffer() }));
        if (platform === 'web') {
            vi.stubGlobal('Blob', NodeBlob);
            vi.stubGlobal('URL', class extends URL {
                static createObjectURL(blob: Blob | MediaSource) { const uri = `blob:pdf-locked-${blobs.size}`; blobs.set(uri, blob as unknown as NodeBlob); return uri; }
                static revokeObjectURL() {}
            });
            vi.stubGlobal('fetch', fetchBlob);
            vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
        }
        const pageInfo = vi.fn();
        const preview = vi.fn<(state: FilePreviewSourceState) => void>();
        const source: UseFilePreviewSourceInput = {
            enabled: true,
            source: { kind: 'workspace', scope: fixture.scope, filePath: 'protected.pdf' },
            cacheKey: `protected-${platform}`,
            mimeType: 'application/pdf',
            sizeBytes: bytes.length,
        };
        const Viewer = platform === 'web' ? WebPdfViewer : NativePdfViewer;
        const render = () => renderScreen(<Viewer {...base} source={source} onPageInfo={pageInfo} onPreviewChange={preview} />, {
            createNodeMock: ({ props }) => {
                const { dataSet } = props;
                return dataSet && typeof dataSet === 'object' && 'pdfViewer' in dataSet && dataSet.pdfViewer
                    ? document.createElement('div') : null;
            },
        });
        const bootNative = async (screen: Awaited<ReturnType<typeof render>>) => {
            if (platform !== 'ios') return;
            await vi.waitFor(() => expect(screen.findAllByType('WebView')).toHaveLength(1));
            await act(async () => screen.findByType('WebView').props.onLoadEnd());
        };
        const screen = await render();
        try {
            await vi.waitFor(() => {
                const result = preview.mock.lastCall?.[0];
                expect(result?.status, result?.status === 'error' ? result.error : undefined).toBe('loaded');
            });
            await bootNative(screen);
            await vi.waitFor(() => expect(screen.findByTestId('pdf-viewer-password-input')).not.toBeNull());
            expect(transfer.prepares).toHaveLength(1);
            expect(transfer.preparedPaths.map(path => path.replace(/^\/machine-transfers\/direct\/[^/]+\//, ''))).toEqual(['open', 'chunks/0', 'complete']);
            const preparedPaths = [...transfer.preparedPaths];
            const readsBefore = fetchBlob.mock.calls.length;
            const native = pages.at(-1);
            const answer = async (value: string, enter: boolean) => {
                await act(async () => screen.findByTestId('pdf-viewer-password-input')?.props.onChangeText(value));
                if (enter) await act(async () => screen.findByTestId('pdf-viewer-password-input')?.props.onSubmitEditing());
                else await screen.pressByTestIdAsync('pdf-viewer-password-action');
            };
            await answer('wrong', true);
            await vi.waitFor(() => expect(screen.findByTestId('pdf-viewer-password-input.error')).not.toBeNull());
            expect(screen.findByTestId('pdf-viewer-password-input')?.props.value).toBe('wrong');
            await answer('read-page-one', false);
            await vi.waitFor(() => expect(pageInfo).toHaveBeenLastCalledWith({ page: 1, total: 1 }));
            expect(screen.findByTestId('pdf-viewer-password-input')).toBeNull();
            expect(transfer.prepares).toHaveLength(1);
            expect(transfer.preparedPaths).toEqual(preparedPaths);
            if (platform === 'ios') {
                expect(pages).toEqual([native]);
                expect(native?.scripts.filter(script => script.startsWith('window.__pdfBegin'))).toHaveLength(1);
                expect(native?.scripts.filter(script => script.startsWith('window.__pdfUnlock'))).toHaveLength(2);
            } else {
                expect(readsBefore).toBe(1);
                expect(fetchBlob).toHaveBeenCalledTimes(readsBefore);
                expect(protectedDocument.webLoads).toBe(1);
            }
        } finally {
            await screen.unmount();
        }
        const reopened = await render();
        try {
            await bootNative(reopened);
            await vi.waitFor(() => expect(reopened.findByTestId('pdf-viewer-password-input')?.props.value).toBe(''));
        } finally {
            await reopened.unmount();
        }
    });

    it('keeps the open native PDF while applying the changed appearance to its page', async () => {
        const fixture = await setupWorkspace();
        const view = (title: string) => <NativePdfViewer {...base} title={title} source={{
            enabled: true, source: { kind: 'workspace', scope: fixture.scope, filePath: 'appearance.pdf' },
            cacheKey: 'appearance', mimeType: 'application/pdf', sizeBytes: bytes.length,
        }} />;
        const screen = await renderScreen(view(base.title));
        await vi.waitFor(() => expect(screen.findAllByType('WebView')).toHaveLength(1));
        await act(async () => screen.findByType('WebView').props.onLoadEnd());
        const page = pages.at(-1)!;
        await vi.waitFor(() => expect(page.opened).toEqual(bytes));
        const opened = page.opened;
        appearance.well = '#202020';
        await screen.update(view(base.title));
        expect(page.opened).toBe(opened);
        expect(page.document.head.textContent).toContain(appearance.well);
    });

    it('retries a failed native preview transfer and waits for the replacement WebView load', async () => {
        const fixture = await setupWorkspace();
        transfer.expireNextOpen();
        const preview = vi.fn<(state: FilePreviewSourceState) => void>();
        const screen = await renderScreen(<NativePdfViewer {...base} onPreviewChange={preview} source={{ enabled: true,
            source: { kind: 'workspace', scope: fixture.scope, filePath: 'native-retry.pdf' }, cacheKey: 'native-retry', mimeType: 'application/pdf', sizeBytes: bytes.length }} />);
        await vi.waitFor(() => expect(screen.findByTestId('pdf-viewer-failed')).not.toBeNull());
        expect(transfer.prepares).toHaveLength(1);
        await screen.pressByTestIdAsync('pdf-viewer-failed-action');
        await vi.waitFor(() => expect(transfer.prepares).toHaveLength(2));
        await vi.waitFor(() => {
            const result = preview.mock.lastCall?.[0];
            expect(result?.status, result?.status === 'error' ? result.error : undefined).toBe('loaded');
        });
        await vi.waitFor(() => expect(screen.findAllByType('WebView')).toHaveLength(1));
        expect(pages.at(-1)?.scripts).toEqual([]);
        await act(async () => screen.findByType('WebView').props.onLoadEnd());
        await vi.waitFor(() => expect(pages.at(-1)?.opened).toEqual(bytes));
        expect(screen.findByTestId('pdf-viewer-loading')).toBeNull();
        await screen.unmount();
    });

    it('loads again after cancel and binds byte injection to the new native WebView', async () => {
        const fixture = await setupWorkspace();
        const held = transfer.deferNextComplete();
        const source = { enabled: true, source: { kind: 'workspace' as const, scope: fixture.scope, filePath: 'native-cancel.pdf' },
            cacheKey: 'native-cancel', mimeType: 'application/pdf', sizeBytes: bytes.length };
        const previewState = vi.fn<(state: FilePreviewSourceState) => void>();
        const screen = await renderScreen(<NativePdfViewer {...base} source={source} onPreviewChange={previewState} />);
        // Boot can overlap a download, but no byte injection may borrow that page's readiness.
        const initialPage = screen.findAllByType('WebView')[0];
        if (initialPage) await act(async () => initialPage.props.onLoadEnd());
        await vi.waitFor(() => {
            const result = previewState.mock.lastCall?.[0];
            expect(result, result?.status === 'error' ? result.error : undefined).toMatchObject({ status: 'loading', progress: { receivedBytes: bytes.length } });
        });
        expect(screen.findByTestId('pdf-viewer-loading-cancel')).not.toBeNull();
        await screen.pressByTestIdAsync('pdf-viewer-loading-cancel');
        expect(screen.findByTestId('pdf-viewer-stopped')).not.toBeNull();
        await screen.pressByTestIdAsync('pdf-viewer-stopped-action');
        held.resolve();
        await vi.waitFor(() => expect(transfer.prepares).toHaveLength(2));
        // Observe the same canonical cache fill: readiness must still be false after bytes arrive.
        const preview = await renderHook(() => useFilePreviewSource(source));
        await vi.waitFor(() => expect(preview.getCurrent().status).toBe('loaded'));
        await act(async () => {});
        expect(pages.at(-1)?.scripts).toEqual([]);
        await act(async () => screen.findByType('WebView').props.onLoadEnd());
        await vi.waitFor(() => expect(pages.at(-1)?.opened).toEqual(bytes));
        expect(screen.findByTestId('pdf-viewer-stopped')).toBeNull();
        expect(screen.findByTestId('pdf-viewer-loading')).toBeNull();
        await preview.unmount();
        await screen.unmount();
    });

    it('retries a failed web preview materialization through the real preview and PDF owners', async () => {
        Platform.OS = 'web';
        vi.stubGlobal('Blob', NodeBlob);
        const blobs = new Map<string, NodeBlob>();
        let fail = true;
        vi.stubGlobal('URL', class extends URL {
            static createObjectURL(blob: Blob | MediaSource) {
                if (fail) throw new Error('blob allocation failed');
                const uri = `blob:pdf-recovery-${blobs.size}`; blobs.set(uri, blob as unknown as NodeBlob); return uri;
            }
            static revokeObjectURL() {}
        });
        vi.stubGlobal('fetch', async (uri: string) => ({ ok: true, arrayBuffer: () => blobs.get(uri)!.arrayBuffer() }));
        vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
        const containers: HTMLElement[] = [];
        const screen = await renderScreen(<WebPdfViewer {...base} source={{ enabled: true,
            source: { kind: 'bytes', bytes, name: 'web-retry.pdf' }, cacheKey: 'web-retry', mimeType: 'application/pdf' }} />,
        { createNodeMock: ({ props }) => {
            if (!props.dataSet) return null;
            const container = document.createElement('div'); containers.push(container); return container;
        } });
        await vi.waitFor(() => expect(screen.findByTestId('pdf-viewer-failed')).not.toBeNull());
        fail = false;
        await screen.pressByTestIdAsync('pdf-viewer-failed-action');
        await vi.waitFor(() => expect(containers.some(container => container.querySelector('[data-pdf-page="1"]'))).toBe(true));
        expect(screen.findByTestId('pdf-viewer-failed')).toBeNull();
        expect(screen.findByTestId('pdf-viewer-loading')).toBeNull();
        await screen.unmount();
    });

    async function renderWebStage() {
        Platform.OS = 'web';
        vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => bytes.buffer }));
        let notify!: IntersectionObserverCallback;
        vi.stubGlobal('IntersectionObserver', class {
            constructor(callback: IntersectionObserverCallback) { notify = callback; }
            observe() {} disconnect() {}
        });
        const container = document.createElement('div');
        Object.defineProperties(container, { clientWidth: { value: 800 }, clientHeight: { value: 900 } });
        const source = { enabled: true, source: { kind: 'uri' as const, uri: 'blob:pdf-stage' } };
        let openFind!: ReturnType<typeof useFindSurfaceRuntime>['open'];
        let execute!: ReturnType<typeof useKeyboardCommand>;
        function Reader() {
            const [zoom, setZoom] = React.useState<PdfZoom>('fit-page');
            openFind = useFindSurfaceRuntime().open;
            execute = useKeyboardCommand();
            return <WebPdfViewer {...base} presentation="stage" source={source} zoom={zoom} onZoomChange={setZoom} />;
        }
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <PluginSurfaceFocusEligibilityProvider active><Reader /></PluginSurfaceFocusEligibilityProvider>
        </KeyboardShortcutProvider>, { createNodeMock: ({ props }) => props.dataSet ? container : null });
        const page = (index = 1) => container.querySelector<HTMLElement>(`[data-pdf-page="${index}"]`)!;
        await vi.waitFor(() => expect(page()).not.toBeNull());
        const mountPage = (index: number) => notify([{ target: page(index), isIntersecting: true } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
        return { screen, container, page, mountPage, openFind, execute };
    }

    it('reveals the newly selected Find mark in both directions and when wrapping to a page that still has to render', async () => {
        protectedDocument.textPages = ['needle and needle', 'needle'];
        const { screen, container, page, mountPage, openFind } = await renderWebStage();
        // Browser layout places the two marks at distinct vertical positions.
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (!this.matches('[data-pdf-find-match]')) return new DOMRect();
            const matchIndex = [...this.closest('.pdf-page')!.querySelectorAll('[data-pdf-find-match]')].indexOf(this);
            return new DOMRect(0, this.closest('.pdf-page') === page(2) ? 450 : 500 + 200 * matchIndex, 0, 0);
        });
        Object.defineProperty(page(2), 'offsetTop', { value: 850 });
        try {
            await act(async () => { mountPage(1); expect(openFind(base.findSurfaceId)).toBe(true); });
            const findBar = () => screen.findByType(FindBar).props;
            await vi.waitFor(() => expect(findBar()).toBeTruthy());
            await act(async () => findBar().onQueryChange('needle'));
            await vi.waitFor(() => expect(findBar().status).toMatchObject({ kind: 'results', current: 1, total: 3 }));
            expect(container.scrollTop).toBe(200);
            const step = async (direction: -1 | 1) => {
                container.scrollTop = 0;
                await act(async () => findBar().onStep(direction));
            };
            await step(1);
            expect(container.scrollTop).toBe(400);
            await step(-1);
            expect(container.scrollTop).toBe(200);
            await step(-1);
            expect(container.scrollTop).toBe(550);
            await act(async () => mountPage(2));
            await vi.waitFor(() => expect(container.scrollTop).toBe(700));
            await step(1);
            expect(container.scrollTop).toBe(200);
        } finally { await screen.unmount(); }
    });

    it('applies the stage zoom keys to PDF pages starting from their real fitted scale', async () => {
        const { screen, page, execute } = await renderWebStage();
        try {
            expect(page().style.width).toBe('675px');
            const scenarios = [
                ['media.zoomIn', '750px'], ['media.zoomOut', '600px'],
                ['media.actualSize', '600px'], ['media.fit', '675px'],
                ['media.actualSize', '600px'],
            ] as const;
            for (const [command, width] of scenarios) {
                await act(async () => { expect(execute(command)).toBe(true); });
                expect(page().style.width).toBe(width);
            }
        } finally { await screen.unmount(); }
    });

    it('re-fits a fit-width web PDF when its column narrows, and leaves a chosen zoom alone', async () => {
        Platform.OS = 'web';
        vi.stubGlobal('Blob', NodeBlob);
        const blobs = new Map<string, NodeBlob>();
        vi.stubGlobal('URL', class extends URL {
            static createObjectURL(blob: Blob | MediaSource) { const uri = `blob:pdf-fit-${blobs.size}`; blobs.set(uri, blob as unknown as NodeBlob); return uri; }
            static revokeObjectURL() {}
        });
        vi.stubGlobal('fetch', async (uri: string) => ({ ok: true, arrayBuffer: () => blobs.get(uri)!.arrayBuffer() }));
        vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
        // ResizeObserver is the browser layout boundary: the test says when the column's box changed.
        const resized: Array<(entries?: ResizeObserverEntry[]) => void> = [];
        vi.stubGlobal('ResizeObserver', class {
            constructor(callback: ResizeObserverCallback) { resized.push((entries = []) => callback(entries, this as unknown as ResizeObserver)); }
            observe() {} unobserve() {} disconnect() {}
        });
        let columnWidth = 800;
        let hidden = false;
        let container: HTMLElement | null = null;
        const source = { enabled: true, source: { kind: 'bytes' as const, bytes, name: 'fit.pdf' }, cacheKey: 'fit', mimeType: 'application/pdf' };
        const nodeMock = { createNodeMock: ({ props }: { props: Record<string, unknown> }) => {
            if (!props.dataSet) return null;
            const element = document.createElement('div');
            Object.defineProperty(element, 'clientWidth', { get: () => columnWidth });
            Object.defineProperty(element, 'clientHeight', { get: () => hidden ? 0 : 1000 });
            Object.defineProperty(element, 'checkVisibility', { value: () => !hidden });
            container = element; return element;
        } };
        const pageWidth = () => (container?.querySelector<HTMLElement>('[data-pdf-page="1"]')?.style.width ?? null);
        const screen = await renderScreen(<WebPdfViewer {...base} source={source} />, nodeMock);
        await vi.waitFor(() => expect(pageWidth()).toBe('800px'));
        columnWidth = 400;
        act(() => { for (const notify of resized) notify(); });
        expect(pageWidth()).toBe('400px');
        // A retained pane hiding the viewer (display: none) reports the column 0×0: that is not a narrower
        // column, so the pages keep their fitted scale and are not re-rendered for it, nor again on show.
        hidden = true; columnWidth = 0;
        act(() => { for (const notify of resized) notify([{ contentRect: { width: 0, height: 0 } } as ResizeObserverEntry]); });
        expect(pageWidth()).toBe('400px');
        hidden = false; columnWidth = 400;
        act(() => { for (const notify of resized) notify([{ contentRect: { width: 400, height: 1000 } } as ResizeObserverEntry]); });
        expect(pageWidth()).toBe('400px');
        await screen.unmount();

        // A zoom the person chose (125%) is theirs: a narrower column scrolls instead of shrinking the pages.
        columnWidth = 800;
        const chosen = await renderScreen(<WebPdfViewer {...base} zoom={1.25} source={{ ...source, cacheKey: 'fit-chosen' }} />, nodeMock);
        await vi.waitFor(() => expect(pageWidth()).toBe('750px'));
        columnWidth = 400;
        act(() => { for (const notify of resized) notify(); });
        expect(pageWidth()).toBe('750px');
        await chosen.unmount();
    });

    it('waits for the current WebView when the source changes after a decoder failure', async () => {
        const nextBytes = new TextEncoder().encode('%PDF-2.0 replacement');
        const observed: FilePreviewSourceState[] = [];
        const onPreviewChange = (preview: FilePreviewSourceState) => { observed.push(preview); };
        const source = (name: string, bytes: Uint8Array): UseFilePreviewSourceInput => ({
            enabled: true, source: { kind: 'bytes', name, bytes }, mimeType: 'application/pdf',
        });
        const screen = await renderScreen(<NativePdfViewer {...base} source={source('first.pdf', bytes)} onPreviewChange={onPreviewChange} />);
        await vi.waitFor(() => {
            expect(observed.at(-1)).toMatchObject({ status: 'loaded' });
            expect(screen.findAllByType('WebView')).toHaveLength(1);
        });
        await act(async () => screen.findByType('WebView').props.onLoadEnd());
        await vi.waitFor(() => expect(pages.at(-1)?.opened).toEqual(bytes));
        await act(async () => screen.findByType('WebView').props.onMessage({ nativeEvent: { data: JSON.stringify({ type: 'state', state: 'error', documentId: pages.at(-1)?.documentId }) } }));
        expect(screen.findByTestId('pdf-viewer-failed')).not.toBeNull();
        const previousUri = observed.at(-1)?.uri;
        await screen.update(<NativePdfViewer {...base} source={source('replacement.pdf', nextBytes)} onPreviewChange={onPreviewChange} />);
        await vi.waitFor(() => {
            expect(observed.at(-1)).toMatchObject({ status: 'loaded' });
            expect(observed.at(-1)?.uri).not.toBe(previousUri);
        });
        await act(async () => {});
        expect(pages.at(-1)?.loaded).toBe(false);
        expect(pages.at(-1)?.scripts).toEqual([]);
        await act(async () => screen.findByType('WebView').props.onLoadEnd());
        await vi.waitFor(() => expect(pages.at(-1)?.opened).toEqual(nextBytes));
        expect(screen.findByTestId('pdf-viewer-failed')).toBeNull();
        await screen.unmount();
    });

    it('surfaces failure and recovers on Retry when reading the packaged PDF runtime asset fails transiently', async () => {
        runtimeAsset.failNext = true;
        const source: UseFilePreviewSourceInput = {
            enabled: true, source: { kind: 'bytes', name: 'retry.pdf', bytes }, mimeType: 'application/pdf',
        };
        const screen = await renderScreen(<NativePdfViewer {...base} source={source} />);
        await vi.waitFor(() => expect(screen.findByTestId('pdf-viewer-failed')).not.toBeNull());
        expect(pages).toHaveLength(0);
        expect(runtimeAsset.reads).toBe(1);

        await act(async () => screen.findByTestId('pdf-viewer-failed-action')!.props.onPress());
        await vi.waitFor(() => expect(screen.findAllByType('WebView')).toHaveLength(1));
        expect(runtimeAsset.reads).toBe(2);
        await act(async () => screen.findByType('WebView').props.onLoadEnd());
        await vi.waitFor(() => expect(pages.at(-1)?.opened).toEqual(bytes));
        expect(screen.findByTestId('pdf-viewer-failed')).toBeNull();
        await screen.unmount();
    });
});
