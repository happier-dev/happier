/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { ImageMarksDocumentV1 } from '@happier-dev/protocol';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

installPopoverCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });
// The platform resolver's choice under Vitest, which doesn't pick `.web` files. The web canvas's own graph
// reaches this module again (through the keyboard owner and MediaStage), so the factory must not await it:
// it hands out a component that renders the web canvas once the test has loaded it.
const webCanvas = vi.hoisted(() => ({ Canvas: null as null | React.ComponentType<{ annotator: ImageAnnotator }> }));
vi.mock('@/components/ui/media/annotation/AnnotatorCanvas', () => ({
    AnnotatorCanvas: (props: { annotator: ImageAnnotator }) => (webCanvas.Canvas ? <webCanvas.Canvas {...props} /> : null),
}));
webCanvas.Canvas = (await import('@/components/ui/media/annotation/AnnotatorCanvas.web')).AnnotatorCanvas;

vi.mock('@/components/ui/forms/MultiTextInput', async () => await import('@/components/ui/forms/MultiTextInput.web'));

const { BrowserAnnotatorBar, BrowserAnnotatorMount, BrowserAnnotatorStage, useBrowserAnnotatorHost } = await import('./BrowserAnnotator');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
import type { BrowserAnnotatorSession } from './BrowserAnnotator';
import type { ImageAnnotator } from '@/components/ui/media/annotation';

const source = { uri: 'data:image/png;base64,AA', width: 800, height: 600, scale: 2 };
const blank: ImageMarksDocumentV1 = { v: 1, image: { width: 800, height: 600, scale: 2 }, marks: [] };
const marked: ImageMarksDocumentV1 = { ...blank, marks: [{ id: 'e', kind: 'element', rect: { x: 10, y: 10, width: 40, height: 40 }, label: 'TotalRow', color: 'red' }] };

/** The browser's side of a picture: it is up once the test says so. */
const pictureLoads = new Map<string, () => void>();
class LoadedOnDemand {
    onload: ((event: unknown) => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 800;
    naturalHeight = 600;
    decode = async () => {};
    set src(uri: string) { pictureLoads.set(uri, () => this.onload?.({ target: this })); }
}
const load = (uri: string) => act(async () => { pictureLoads.get(uri)?.(); await Promise.resolve(); });

const held = (id: string, uri: string): BrowserAnnotatorSession => ({
    source: { ...source, uri }, document: blank, comment: '', pageLabel: '', heldPictureId: id, onCancel: () => {},
    guidance: { ...blank, marks: [{ id: `mark-${id}`, kind: 'arrow', from: { x: 0, y: 0 }, to: { x: 80, y: 60 }, color: 'red', size: 'm' }] },
});

function Host(props: Readonly<{ session: BrowserAnnotatorSession; pageRect?: Parameters<typeof useBrowserAnnotatorHost>[1] }>) {
    const { annotator, onAnnotator, control } = useBrowserAnnotatorHost(props.session, props.pageRect ?? null);
    return (
        <>
            <BrowserAnnotatorMount key={props.session.heldPictureId ?? props.session.draftId} session={props.session} onAnnotator={onAnnotator}
                editingPaused={control.attach.busy} />
            {annotator ? <BrowserAnnotatorBar annotator={annotator} phone={false} onClose={control.close} attach={control.attach} escapeScope={control.escapeScope} /> : null}
            {annotator ? <BrowserAnnotatorStage annotator={annotator} session={props.session} phone={false} control={control} /> : null}
        </>
    );
}

function mount(overrides: Partial<BrowserAnnotatorSession> = {}) {
    const calls: string[] = [];
    const session: BrowserAnnotatorSession = {
        source,
        draftId: 'test-draft',
        document: blank,
        comment: '',
        pageLabel: 'Fieldnote — Checkout',
        onDocumentChange: () => calls.push('document'),
        onCommentChange: async (comment) => { calls.push(`comment:${comment}`); return { ok: true }; },
        onAttach: async () => { calls.push('attach'); return { ok: true }; },
        onCancel: () => calls.push('cancel'),
        ...overrides,
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<Host session={session} />));
    return { container, root, calls };
}

const byTestId = (container: Element, id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (node: HTMLElement | null) => act(async () => { node?.click(); await Promise.resolve(); });

describe('BrowserAnnotator', () => {
    beforeAll(() => {
        const rect = new DOMRect(0, 0, 1, 16);
        Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [rect] });
        Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => rect });
    });
    afterAll(() => {
        Reflect.deleteProperty(Range.prototype, 'getClientRects');
        Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    });
    afterEach(() => { document.body.replaceChildren(); });

    it('offers Element only with a page to ask, and lands the comment before one attach', async () => {
        const plain = mount();
        expect(byTestId(plain.container, 'annotator-tool-element')).toBeNull();
        const asked = mount({ element: { activate: () => () => {}, hover: () => {}, pick: async () => null } });
        expect(byTestId(asked.container, 'annotator-tool-element')?.getAttribute('aria-checked')).toBe('true');
        await press(byTestId(plain.container, 'browser-annotator-attach'));
        expect(plain.calls).toEqual(['attach']);
    });

    it('leaves at once when nothing would be lost and asks first when marks would', async () => {
        const clean = mount();
        await press(byTestId(clean.container, 'browser-annotator-close'));
        expect(clean.calls).toEqual(['cancel']);
        const dirty = mount({ document: marked });
        await press(byTestId(dirty.container, 'browser-annotator-close'));
        expect(dirty.calls).toEqual([]);
        expect(byTestId(dirty.container, 'browser-annotator-keep')).not.toBeNull();
        await press(byTestId(dirty.container, 'browser-annotator-keep'));
        expect(byTestId(dirty.container, 'browser-annotator-keep')).toBeNull();
        await press(byTestId(dirty.container, 'browser-annotator-close'));
        await press(byTestId(dirty.container, 'browser-annotator-discard'));
        expect(dirty.calls).toEqual(['cancel']);
    });

    describe('pictures Voice marked', () => {
        const region = { left: 0, top: 0, width: 640, height: 800 };
        // React Native Web keeps one observer for the whole module.
        const layouts = new Set<() => void>();
        const layOut = () => act(async () => { for (const notify of [...layouts]) notify(); await new Promise(resolve => setTimeout(resolve, 0)); });
        const flights: Keyframe[][] = [];
        beforeEach(() => {
            vi.stubGlobal('Image', LoadedOnDemand);
            pictureLoads.clear();
            flights.length = 0;
            vi.stubGlobal('ResizeObserver', class {
                private readonly nodes = new Set<Element>();
                private readonly notify = () => { for (const target of this.nodes) this.callback([{ target }]); };
                constructor(private readonly callback: (entries: readonly { target: Element }[]) => void) { layouts.add(this.notify); }
                observe(node: Element) { this.nodes.add(node); }
                unobserve(node: Element) { this.nodes.delete(node); }
                disconnect() { layouts.delete(this.notify); }
            });
            // jsdom lays nothing out: every box is the pane, except the picture, which has the size it was given.
            vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(608);
            vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(768);
            vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
                return (this.dataset.testid === 'browser-annotator-picture'
                    ? { left: 16, top: 172, width: Number.parseFloat(this.style.width), height: Number.parseFloat(this.style.height) }
                    : region) as DOMRect;
            });
            HTMLElement.prototype.animate = function (frames: Keyframe[]) { flights.push(frames); return {} as Animation; } as never;
        });
        afterEach(() => {
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
            delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
        });

        const open = async (session: BrowserAnnotatorSession, pageRect?: React.ComponentProps<typeof Host>['pageRect']) => {
            const container = document.createElement('div');
            document.body.appendChild(container);
            const root = createRoot(container);
            const show = (next: BrowserAnnotatorSession) => act(async () => { root.render(<Host session={next} pageRect={pageRect} />); });
            await show(session);
            const unmount = () => act(async () => root.unmount());
            return { container, show, unmount };
        };
        /** Only what a person can see: nothing inside a transparent box. */
        const seen = (container: Element, uri: string) => [...container.querySelectorAll<HTMLElement>('img')].some((picture) => {
            for (let node: HTMLElement | null = picture; node && node !== container; node = node.parentElement) {
                if (node !== picture && getComputedStyle(node).opacity === '0') return false;
            }
            return picture.getAttribute('src') === uri;
        });
        const top = (container: Element) => [...container.querySelectorAll('img')].at(-1)?.getAttribute('src');
        const A = 'data:image/png;base64,AAAA';
        const B = 'data:image/png;base64,BBBB';

        it.each([{ ok: true }, { ok: false }])('pauses marks and comment until Attach settles ($ok)', async (result) => {
            let latest = marked;
            const changes: ImageMarksDocumentV1[] = [];
            const pending = createDeferred<Readonly<{ ok: boolean }>>();
            const onAttach = vi.fn(() => pending.promise);
            const session: BrowserAnnotatorSession = {
                source, draftId: 'test-draft', document: marked, comment: 'Check the total', pageLabel: 'Checkout',
                onDocumentChange: (next) => { changes.push(next); latest = next; },
                onCancel: () => {},
                onAttach,
            };
            const container = document.createElement('div');
            document.body.appendChild(container);
            const root = createRoot(container);
            SVGElement.prototype.animate = () => ({} as Animation);
            try {
                await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}><Host session={session} /></KeyboardShortcutProvider>));
                await layOut();
                await load(source.uri);
                const input = container.querySelector<HTMLElement>('[contenteditable]')!;
                expect(input.textContent).toBe('Check the total');
                await press(byTestId(container, 'annotator-tool-arrow'));
                const canvas = container.querySelector<SVGSVGElement>('svg[data-testid="annotator-canvas"]')!;
                canvas.setPointerCapture = () => {};
                canvas.getBoundingClientRect = () => new DOMRect(0, 0, 608, 456);
                const draw = async (x: number) => await act(async () => {
                    for (const [type, end] of [['pointerdown', false], ['pointermove', true], ['pointerup', true]] as const) {
                        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x + (end ? 60 : 0), clientY: end ? 130 : 50 });
                        Object.defineProperty(event, 'pointerId', { value: 1 });
                        Object.defineProperty(event, 'pointerType', { value: 'mouse' });
                        canvas.dispatchEvent(event);
                    }
                });
                await draw(70);
                expect(latest.marks).toHaveLength(2);
                const original = latest;
                await press(byTestId(container, 'browser-annotator-attach'));
                expect(onAttach).toHaveBeenCalledTimes(1);
                await draw(230);
                await press(byTestId(container, 'annotator-undo'));
                await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', {
                    bubbles: true, cancelable: true, key: 'z', code: 'KeyZ', ctrlKey: true,
                })); });
                expect({ changes, commentEditable: input.getAttribute('contenteditable') }).toEqual({
                    changes: [original], commentEditable: 'false',
                });
                await act(async () => pending.resolve(result));
                if (!result.ok) {
                    expect(input.textContent).toBe('Check the total');
                    expect(input.getAttribute('contenteditable')).toBe('true');
                    await press(byTestId(container, 'annotator-undo'));
                    expect(latest).toEqual(marked);
                }
            } finally {
                await act(async () => root.unmount());
                Reflect.deleteProperty(SVGElement.prototype, 'animate');
            }
        });

        it('keeps overlapping attachments busy only in their own views', async () => {
            const firstUpload = createDeferred<Readonly<{ ok: boolean }>>();
            const secondUpload = createDeferred<Readonly<{ ok: boolean }>>();
            const first: BrowserAnnotatorSession = {
                source: { ...source, uri: A }, draftId: 'draft-view-a', document: marked, comment: 'First view', pageLabel: 'Checkout',
                onCancel: () => {}, onAttach: () => firstUpload.promise,
            };
            const second: BrowserAnnotatorSession = {
                ...first, source: { ...source, uri: B }, draftId: 'draft-view-b', comment: 'Second view',
                onAttach: () => secondUpload.promise,
            };
            const { container, show, unmount } = await open(first);
            const editable = () => container.querySelector('[contenteditable]')?.getAttribute('contenteditable');
            try {
                await layOut();
                await load(A);
                await press(byTestId(container, 'browser-annotator-attach'));
                expect(editable()).toBe('false');

                await show(second);
                await load(B);
                expect(editable()).toBe('true');
                await press(byTestId(container, 'browser-annotator-attach'));
                expect(editable()).toBe('false');

                await show(first);
                expect(editable()).toBe('false');
                await show(second);
                await act(async () => firstUpload.resolve({ ok: true }));
                expect(editable()).toBe('false');
                await act(async () => secondUpload.resolve({ ok: false }));
                expect(editable()).toBe('true');
                expect(container.querySelector('[contenteditable]')?.textContent).toBe('Second view');
            } finally {
                await act(async () => {
                    firstUpload.resolve({ ok: false });
                    secondUpload.resolve({ ok: false });
                });
                await unmount();
            }
        });

        it('leaves the live page in view until the first picture is loaded and has its size', async () => {
            const { container } = await open(held('a', A));
            const stage = byTestId(container, 'browser-annotator-stage')!;
            expect(getComputedStyle(stage).opacity).toBe('0');
            await layOut();
            expect(getComputedStyle(stage).opacity).toBe('0');
            const picture = byTestId(container, 'browser-annotator-picture')!;
            expect([picture.style.width, picture.style.height]).toEqual(['608px', '456px']);
            await load(A);
            expect(getComputedStyle(stage).opacity).not.toBe('0');
            expect(seen(container, A)).toBe(true);
        });

        it('starts the still where the page stood, in its own proportions', async () => {
            await open(held('a', A), { x: 0, y: 0, width: 640, height: 480 });
            await layOut();
            expect(flights).toEqual([]);
            await load(A);
            expect(flights).toHaveLength(1);
            const [, scaleX, scaleY] = /scale\(([\d.]+), ([\d.]+)\)/.exec(String(flights[0]![0]!.transform))!;
            expect(Number(scaleX)).toBeCloseTo(Number(scaleY), 2);
        });

        it('keeps the old picture up until the next one is loaded, then changes once', async () => {
            const { container, show } = await open(held('a', A));
            await layOut();
            await load(A);
            flights.length = 0;
            const stage = byTestId(container, 'browser-annotator-stage')!;
            await show(held('b', B));
            expect(byTestId(container, 'browser-annotator-stage')).toBe(stage);
            expect(seen(container, A)).toBe(true);
            expect(top(container)).toBe(A);
            const picture = byTestId(container, 'browser-annotator-picture')!;
            expect([picture.style.width, picture.style.height]).toEqual(['608px', '456px']);
            await load(B);
            expect(seen(container, A)).toBe(false);
            expect(seen(container, B)).toBe(true);
            expect(byTestId(container, 'browser-annotator-picture')).toBe(picture);
            expect(flights).toEqual([]);
        });

        it('shows a picture that fails to load as it is, so the person can still leave it', async () => {
            const { container } = await open(held('a', A));
            await layOut();
            expect(getComputedStyle(byTestId(container, 'browser-annotator-stage')!).opacity).toBe('0');
            pictureLoads.clear();
            vi.stubGlobal('Image', class { onerror: (() => void) | null = null; set src(uri: string) { pictureLoads.set(uri, () => this.onerror?.()); } });
            const failing = await open(held('b', B));
            await layOut();
            await load(B);
            expect(getComputedStyle(byTestId(failing.container, 'browser-annotator-stage')!).opacity).not.toBe('0');
        });
    });
});
