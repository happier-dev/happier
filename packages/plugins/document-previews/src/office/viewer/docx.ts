import { createElement, useLayoutEffect, useRef, useSyncExternalStore, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DocxEditorProps, DocxEditorRef, DocxPluginDefinition } from '@betteroffice/docx-react';
import type { Document } from '@betteroffice/docx/types/document';
import type { DocxParagraphText } from '@betteroffice/docx/yrs';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { OfficePlace } from '../address.js';
import { docxParagraphAt, docxParagraphIndex } from '../docxAddress.js';
import { docxTyping } from '../typing/docx.js';
import type { CreateOfficeAdapter, OfficeMark, OfficeParagraphName, OfficeRect, OfficeRemark, OfficeRemarks, OfficeSelection, OfficeTextLook } from './adapter.js';
import { wordParagraphName } from './wordNames.js';
import { wordScreenPage } from './wordScreenPage.js';

type DocxPlace = Extract<OfficePlace, { format: 'docx' }>;
type DocxMark = OfficeMark & { place: DocxPlace };
type DocxOverlayProps = ComponentProps<NonNullable<DocxPluginDefinition<readonly KeptSpace[]>['overlay']>>;
type MountedEditor = {
    element: HTMLDivElement; root: Root; pointed: boolean; latestRead: number;
    sessionId?: string;
    review?: WordMarks;
    geometry?: DocxOverlayProps['geometry'];
};
type Before = { text: string; look: WordLook; family?: string; room?: { zoom: number; height: number } };
type WordMarks = {
    marks: readonly DocxMark[];
    befores: ReadonlyMap<number, Before>;
    drawn: () => void;
};
type WordStyleResolver = ReturnType<typeof import('@betteroffice/docx/styles').createStyleResolver>;
type WordUtils = typeof import('@betteroffice/docx/utils');
type WordLook = Omit<OfficeTextLook, 'rect' | 'padding'> & {
    margins?: Readonly<{ left: number; right: number }>;
    columnWidth: number;
    /** How far apart lines stand, in the letters' own line height. */
    lineSpacing: number;
};
type WordReview = Awaited<ReturnType<DocxEditorRef['readReview']>>;
/** A comment with the replies under it, and where the letter marks it. */
type WordRange = WordReview['comments'][number]['anchors'][number];
type RemarkThread = { remarks: readonly OfficeRemark[]; anchors: readonly Readonly<Record<'accepted' | 'original', WordRange>>[] };
type WordRemarks = { version: string; threads: readonly RemarkThread[] };
type PlacedRemarks = { thread: RemarkThread; rects: readonly OfficeRect[] };
type WordFormatting = {
    document: Document;
    styles: WordStyleResolver;
    utils: WordUtils;
    paragraphs: readonly DocxParagraphText[];
};
/** Room in the letter under a paragraph, in pixels at zoom 1: for its words from before, or for the field over it. */
type KeptSpace = { kind: 'before' | 'field'; paragraph: number; sessionId: string; height: number; text?: string };

const scrollSelector = '.docx-editor__scroll-container';
const overlaySelector = '[data-plugin-overlays]';
const defaultPageMarginTwips = 1440;
const defaultPageWidthTwips = 12240;
const defaultColumnSpaceTwips = 720;
const beforeGap = 14;
/** What is brought into view keeps this much of the letter around it. */
const revealAir = 20;
/** The width below which the page around it is a phone's as well: there the paper is the whole screen. */
const phoneWidth = 480;
/** What the viewer keeps free on each side of a paper it fits to the screen. */
const viewerSide = 20;
const paneSide = 35;

/** A comment's place counts both the words a tracked change took out and the new ones; the drawn page is asked without the one or the other. */
function without({ story, start, end }: WordRange, left: readonly WordRange[]): WordRange {
    const counted = ({ paraId, offset }: WordRange['start']) => ({ paraId, offset: offset - left.reduce((sum, gone) => {
        if (gone.story !== story) return sum;
        const from = gone.start.paraId === paraId ? gone.start.offset : gone.end.paraId === paraId ? 0 : offset;
        const to = gone.end.paraId === paraId ? gone.end.offset : offset;
        return sum + Math.max(0, Math.min(to, offset) - from);
    }, 0) });
    return { story, start: counted(start), end: counted(end) };
}

/** Who wrote first stands first, each with its replies. */
function remarkThreads({ comments, revisions }: WordReview): readonly RemarkThread[] {
    const changed = (kind: 'deletion' | 'insertion') => revisions.flatMap(({ sites }) => sites.filter(site => site.kind === kind).map(({ range }) => range));
    const deleted = changed('deletion'), inserted = changed('insertion');
    const known = new Map(comments.map(comment => [comment.id, comment]));
    const rootOf = (comment: WordReview['comments'][number]) => {
        const passed = new Set<number>();
        let root = comment;
        while (root.parentId !== null && known.has(root.parentId) && !passed.has(root.id)) {
            passed.add(root.id);
            root = known.get(root.parentId)!;
        }
        return root;
    };
    const ordered = [...comments].sort((one, other) => (one.date ?? '').localeCompare(other.date ?? '') || one.id - other.id);
    return ordered.filter(comment => rootOf(comment) === comment).map(root => ({
        anchors: root.anchors.map(range => ({ accepted: without(range, deleted), original: without(range, inserted) })),
        remarks: [root, ...ordered.filter(comment => comment !== root && rootOf(comment) === root)]
            .map(({ id, author, date, text, done }) => ({ id, author, date, text, reply: id !== root.id, resolved: id === root.id && done })),
    }));
}

/** The library gives its worker a minute to answer, so that minute starts once the page has the worker's files.
 *  A file that didn't come is asked for again by the worker, which reports it. */
async function startupFiles(container: HTMLElement) {
    await Promise.allSettled([...container.ownerDocument.querySelectorAll<HTMLMetaElement>('meta[name="happier-deferred-preload"]')]
        .map(hint => fetch(hint.content)));
}

/** The editor can fit the paper once its pane has a layout box. */
function wordPaneWidth(container: HTMLElement, opening: AbortSignal): number | Promise<number> {
    if (container.clientWidth && container.clientHeight) return container.clientWidth;
    return new Promise((resolve, reject) => {
        function stop() {
            size.disconnect();
            opening.removeEventListener('abort', abort);
        }
        function abort() {
            stop();
            reject(opening.reason);
        }
        const size = new ResizeObserver(() => {
            if (!container.clientWidth || !container.clientHeight) return;
            stop();
            resolve(container.clientWidth);
        });
        opening.addEventListener('abort', abort, { once: true });
        size.observe(container);
    });
}

function storyParagraph(paragraph: number) {
    const { story, paraId } = docxParagraphAt(paragraph);
    return { story, paraId };
}

function paragraphAnchor(place: Pick<DocxPlace, 'paragraph'>, sessionId: string) {
    return { kind: 'paragraph', paragraph: { kind: 'session', sessionId, ...storyParagraph(place.paragraph) } } as const;
}

/** The first words of a paragraph as the viewer has drawn them: with the typeface that stands in for a missing one. */
function drawnWords({ dom }: DocxOverlayProps['geometry'], paragraph: number, pageIndex: number) {
    return dom.pagesContainer.querySelector<HTMLElement>(
        `.layout-page-mirror[data-page-index="${pageIndex}"] .layout-paragraph[data-para-id="${docxParagraphAt(paragraph).paraId}"]`,
    )?.querySelector<HTMLElement>('.layout-run-text:not(.layout-list-marker)');
}

function paragraphLook(document: Document, styles: WordStyleResolver, utils: WordUtils, paragraph: number): WordLook | undefined {
    const body = document.package.document;
    const block = body.content.find(item => item.type === 'paragraph' && item.sourceOrdinal === paragraph)
        ?? body.content[paragraph];
    if (block?.type !== 'paragraph') return undefined;
    const style = styles.resolveParagraphStyle(block.formatting?.styleId);
    const format = { ...style.paragraphFormatting, ...block.formatting };
    // The worker's current body and parsed section blocks have different object identities.
    const section = body.sections?.find(item => item.content.some(
        entry => entry.type === 'paragraph' && entry.sourceOrdinal === paragraph,
    ))?.properties ?? body.finalSectionProperties;
    const first = block.content.find(item => item.type === 'run' && !item.formatting?.hidden
        && item.content.some(part => part.type === 'text' && part.text));
    const run = first?.type === 'run' ? first.formatting : undefined;
    const charStyle = styles.getRunStyleOwnProperties(run?.styleId);
    const text = { ...style.runFormatting, ...charStyle, ...run };
    const font = { ...style.runFormatting?.fontFamily, ...charStyle?.fontFamily, ...run?.fontFamily };
    const cssColor = (value: Parameters<WordUtils['resolveColorToHex']>[0]) => {
        const hex = utils.resolveColorToHex(value, document.package.theme);
        return hex && `#${hex}`;
    };
    const alignment = format.alignment;
    const marginLeft = (section?.marginLeft ?? defaultPageMarginTwips) + (section?.gutter ?? 0);
    const marginRight = section?.marginRight ?? defaultPageMarginTwips;
    const columns = section?.columnCount ?? 1;
    const inner = (section?.pageWidth ?? defaultPageWidthTwips) - marginLeft - marginRight;
    return {
        columnWidth: utils.twipsToPixels((inner - (columns - 1) * (section?.columnSpace ?? defaultColumnSpaceTwips)) / columns
            - (format.indentLeft ?? 0) - (format.indentRight ?? 0)),
        align: alignment === 'both' ? 'justify' : alignment === 'left' || alignment === 'right' || alignment === 'center' ? alignment : undefined,
        fontFamily: font.ascii ?? font.hAnsi,
        fontSize: text.fontSize === undefined ? undefined : utils.halfPointsToPixels(text.fontSize),
        fontWeight: text.bold === undefined ? undefined : text.bold ? 700 : 400,
        italic: text.italic,
        kerning: Boolean(text.kerning && (text.fontSize ?? 0) >= text.kerning),
        letterSpacing: text.spacing ? utils.twipsToPixels(text.spacing) : undefined,
        color: cssColor(text.color),
        background: cssColor(format.shading?.fill ?? section?.background?.color),
        direction: format.bidi === undefined ? undefined : format.bidi ? 'rtl' : 'ltr',
        lineHeight: format.lineSpacingRule === 'exact' && format.lineSpacing !== undefined ? utils.twipsToPixels(format.lineSpacing) : undefined,
        lineSpacing: (format.lineSpacingRule ?? 'auto') === 'auto' && format.lineSpacing ? format.lineSpacing / 240 : 1,
        ...(columns === 1 && {
            margins: {
                left: utils.twipsToPixels(marginLeft + (format.indentLeft ?? 0)),
                right: utils.twipsToPixels(marginRight + (format.indentRight ?? 0)),
            },
        }),
    };
}

export const createOfficeAdapter: CreateOfficeAdapter = (container, { signal, onMissingFonts, beforeLabel, remarksLabel }) => {
    let active: MountedEditor | undefined;
    let api: DocxEditorRef | undefined;
    let readFormatting: (() => Promise<WordFormatting>) | undefined;
    let edition: AbortController | undefined;
    let disposed = false;
    let selection: OfficeSelection | null = null;
    /** Names the typeface that stands in for a missing one, for words the page itself draws. */
    let standIn: ReturnType<typeof import('./wordFonts.js').wordStandIns> | undefined;
    let pendingMarks: AbortController | undefined;
    let screenPage: Awaited<ReturnType<typeof wordScreenPage>> = null;
    let layers: { place: DocxPlace | null; paragraphLook?: WordLook; paragraphName?: OfficeParagraphName; fieldHeight?: number; remarks?: WordRemarks; pressedRemarks?: readonly RemarkThread[] } = {
        place: null,
    };
    const selectionListeners = new Set<(value: OfficeSelection | null) => void>();
    const remarkListeners = new Set<(value: OfficeRemarks | null, allPlaceless: boolean) => void>();
    let pressedRemarks: OfficeRemarks | null = null;
    let allPlaceless = false;
    /** Where the comments stand on the drawn pages, in the overlay's own pixels. */
    let placedRemarks: readonly PlacedRemarks[] = [];
    const layerListeners = new Set<() => void>();
    const readLayers = () => layers;
    function subscribeLayers(listener: () => void) {
        layerListeners.add(listener);
        return () => { layerListeners.delete(listener); };
    }
    /** What the page speaks of: the paragraph somebody pressed, or the change that came after that. */
    let spoken: 'place' | 'change' = 'place';
    /** Brings that into view. What is longer than the page stays where any of it shows. */
    function reveal() {
        const scroll = active?.element.querySelector<HTMLElement>(scrollSelector);
        const parts = scroll && [spoken === 'place' ? '.office-docx-place' : '[data-current=true]:is(.office-docx-mark, .office-docx-before)'].flatMap(part => [...scroll.querySelectorAll(part)]);
        if (!scroll || !parts?.length) return;
        // The browser follows the cursor by moving the page's own frame. The letter moves instead.
        const stage = container.parentElement;
        if (field && stage?.scrollTop) {
            const before = scroll.scrollTop;
            scroll.scrollTop += stage.scrollTop;
            stage.scrollTop -= scroll.scrollTop - before;
        }
        const frame = scroll.getBoundingClientRect();
        const boxes = parts.map(part => part.getBoundingClientRect());
        const first = Math.min(...boxes.map(box => box.top));
        const top = first - revealAir - frame.top;
        // The field grows at once; the letter under it only after a pause.
        const bottom = Math.max(first + (field?.offsetHeight ?? 0), ...boxes.map(box => box.bottom)) + revealAir - frame.top;
        const fits = bottom - top <= scroll.clientHeight;
        if (fits ? top < 0 : top > scroll.clientHeight - 2 * revealAir || bottom < 2 * revealAir) scroll.scrollTop += top;
        else if (fits && bottom > scroll.clientHeight) scroll.scrollTop += bottom - scroll.clientHeight;
    }
    /** Whether the whole paragraph can be read where the letter stands now. */
    async function standsInView(paragraph: number) {
        const mount = active;
        const answers = mount?.sessionId ? await mount.geometry?.readAnchorGeometries([paragraphAnchor({ paragraph }, mount.sessionId)]) : undefined;
        const answer = answers?.[0];
        const scroll = mount?.element.querySelector(scrollSelector)?.getBoundingClientRect();
        const layer = mount?.element.querySelector(overlaySelector)?.getBoundingClientRect();
        if (!answer?.ok || !scroll || !layer) return false;
        const rects = answer.rects.length ? answer.rects : [answer.anchor];
        return rects.every(rect => layer.top + rect.y >= scroll.top && layer.top + rect.y + rect.height <= scroll.bottom);
    }
    /** The height the field gives its words, without the edge and the air that stand around the paragraph. */
    function measureField() {
        const style = field && getComputedStyle(field);
        const fieldHeight = field && style ? field.offsetHeight - 2 * (field.clientTop + Number.parseFloat(style.paddingTop)) : 0;
        if (fieldHeight !== (layers.fieldHeight ?? 0)) updateLayers({ ...layers, fieldHeight });
    }
    // The bar and the card take their room from the letter: what they speak of must not end up behind its edge.
    let height = 0;
    let field: HTMLElement | null = null;
    const room = new ResizeObserver(entries => {
        const before = height;
        height = container.clientHeight;
        if (entries.some(entry => entry.target === field)) measureField();
        if (height < before || entries.some(entry => entry.target === field)) reveal();
    });
    room.observe(container);
    function updateLayers(value: typeof layers) {
        layers = value;
        for (const listener of layerListeners) listener();
    }
    function publish(next: OfficeSelection | null) {
        if (JSON.stringify(selection) === JSON.stringify(next)) return;
        selection = next;
        for (const listener of selectionListeners) listener(selection);
    }

    function publishRemarks(next: OfficeRemarks | null, placeless = allPlaceless) {
        if (allPlaceless === placeless && JSON.stringify(pressedRemarks) === JSON.stringify(next)) return;
        pressedRemarks = next;
        allPlaceless = placeless;
        for (const listener of remarkListeners) listener(next, placeless);
    }
    function closeRemarks() {
        if (layers.pressedRemarks) updateLayers({ ...layers, pressedRemarks: undefined });
        publishRemarks(null);
    }
    /** Opens what people wrote at a point of the letter, or closes it where nobody wrote anything. */
    function pressRemarks(x: number, y: number) {
        const there = placedRemarks.filter(({ rects }) => rects.some(rect => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height));
        updateLayers({ ...layers, pressedRemarks: there.length ? there.map(({ thread }) => thread) : undefined });
    }

    function keepSpace(context: DocxOverlayProps['context'], kind: KeptSpace['kind'], spaces: readonly KeptSpace[]) {
        const differs = (state: readonly KeptSpace[]) => JSON.stringify(state.filter(space => space.kind === kind)) !== JSON.stringify(spaces);
        if (differs(context.state)) void context.run(current => {
            if (differs(current.state)) current.setState([...current.state.filter(space => space.kind !== kind), ...spaces]);
        });
    }

    /** The paragraph as it was, under the new one: the layout keeps its height free, so it covers nothing. */
    function Befores({ context, geometry, sessionId, review, visible, anchors }: DocxOverlayProps & {
        sessionId: string; review: WordMarks | undefined; visible: boolean;
        anchors: ReadonlyMap<number, ReturnType<DocxOverlayProps['geometry']['getAnchorGeometry']>>;
    }) {
        const box = useRef<HTMLDivElement>(null);
        const zoom = geometry.layout.zoom;
        useLayoutEffect(() => {
            const spaces: KeptSpace[] = [...box.current?.querySelectorAll<HTMLElement>(':scope > *') ?? []].flatMap(element => {
                const paragraph = Number(element.dataset.paragraph);
                const before = review?.befores.get(paragraph);
                if (!before) return [];
                if (before.room?.zoom !== zoom) before.room = { zoom, height: Math.ceil(element.offsetHeight / zoom) + beforeGap };
                return [{ kind: 'before' as const, paragraph, sessionId, text: before.text, height: before.room.height }];
            });
            keepSpace(context, 'before', spaces);
        });
        return createElement('div', { ref: box }, review?.marks.map(mark => {
            const before = review.befores.get(mark.place.paragraph);
            if (!before || mark.kind !== 'change') return null;
            const { look, family, text } = before;
            const located = anchors.get(mark.place.paragraph);
            const last = located?.ok ? located.rects.at(-1) : undefined;
            if (!last && !before.room) return null;
            const page = last && geometry.getPageRect(last.pageIndex);
            const field = context.state.find(space => space.kind === 'field' && space.paragraph === mark.place.paragraph && space.sessionId === sessionId);
            return createElement('div', {
                key: mark.place.paragraph, className: 'office-docx-before', 'data-testid': 'office-paragraph-before',
                'data-paragraph': mark.place.paragraph, 'data-current': mark.current, dir: look.direction,
                style: {
                    position: 'absolute', pointerEvents: 'none', width: look.columnWidth * zoom, fontSize: (look.fontSize ?? 16) * zoom * .82,
                    fontFamily: family,
                    ...(look.kerning ? {} : { fontKerning: 'none', fontVariantLigatures: 'none' }), letterSpacing: look.letterSpacing && look.letterSpacing * zoom,
                    left: last ? look.margins && page ? page.x + look.margins.left * zoom
                        : Math.min(...(located?.ok ? located.rects : [last]).map(({ x }) => x)) : 0,
                    top: last ? last.y + last.height + (beforeGap + (field?.height ?? 0)) * zoom : 0,
                    visibility: last && visible ? undefined : 'hidden', '--w-gap': `${beforeGap * zoom}px`,
                },
            }, createElement('small', null, beforeLabel), createElement('p', null, text));
        }));
    }

    /** The marks themselves are drawn by the viewer; these give a press and the keyboard their places. */
    function Remarks({ geometry, mount, sessionId, remarks, pressed }: Pick<DocxOverlayProps, 'geometry'> & {
        mount: MountedEditor; sessionId: string; remarks: WordRemarks; pressed: readonly RemarkThread[] | undefined;
    }) {
        const placed = remarks.threads.flatMap((thread): PlacedRemarks[] => {
            const rects = thread.anchors.flatMap(({ accepted, original }) => {
                const { story, start, end } = accepted;
                const words = start.paraId !== end.paraId || end.offset > start.offset;
                // The words, or those that were taken out; a picture has none, so the words around it stand for it, or else its edge.
                const targets: Parameters<typeof geometry.getAnchorGeometry>[0][] = [
                    { kind: 'range', version: remarks.version, range: words ? { ...accepted, view: 'accepted' } : { ...original, view: 'original' } },
                    { kind: 'paragraph', paragraph: { kind: 'session', sessionId, story, paraId: start.paraId } },
                ];
                const located = targets.map(target => geometry.getAnchorGeometry(target)).filter(answer => answer.ok);
                return (located.find(({ rects }) => rects.some(rect => rect.width > 1)) ?? located[0])?.rects ?? [];
            }).map(({ x, y, width, height }) => ({ x: x - 3, y: y - 3, width: width + 6, height: height + 6 }));
            return rects.length ? [{ thread, rects }] : [];
        }).sort((one, other) => one.rects[0]!.y - other.rects[0]!.y || one.rects[0]!.x - other.rects[0]!.x);
        useLayoutEffect(() => {
            placedRemarks = placed;
            const shown = pressed && placed.filter(({ thread }) => pressed.includes(thread));
            const layer = mount.element.querySelector(overlaySelector)?.getBoundingClientRect();
            // A page on its way has no places for a moment; what is open stays.
            if (pressed && (!shown?.length || !layer)) return;
            if (!pressed || !shown || !layer) return publishRemarks(null);
            const frame = container.getBoundingClientRect();
            publishRemarks({
                remarks: pressed.flatMap(thread => thread.remarks),
                // A comment without a place of its own stays readable at the first one that has one.
                placeless: pressed.includes(placed[0]!.thread)
                    ? remarks.threads.filter(thread => !placed.some(one => one.thread === thread)).flatMap(thread => thread.remarks) : [],
                rects: shown.flatMap(({ rects }) => rects.map(rect => ({ ...rect, x: rect.x + layer.left - frame.left, y: rect.y + layer.top - frame.top }))),
            });
        });
        // Comments at the same words open together, so they have one place.
        const places = placed.filter(({ rects: [first] }, index) => placed.findIndex(({ rects: [other] }) => other!.x === first!.x && other!.y === first!.y) === index);
        return places.map(({ thread, rects: [first] }) => createElement('button', {
            key: thread.remarks[0]!.id, type: 'button', className: 'office-docx-remark', 'data-testid': 'office-remark', 'data-open': pressed?.includes(thread) || undefined,
            'aria-haspopup': 'dialog', 'aria-label': [remarksLabel, thread.remarks[0]!.author].filter(Boolean).join(': '),
            style: { position: 'absolute', pointerEvents: 'none', left: first!.x, top: first!.y, width: first!.width, height: first!.height },
            // The letter's own keys stay out of it.
            onKeyDown: (event: { stopPropagation(): void }) => event.stopPropagation(),
            onClick: (event: { stopPropagation(): void }) => {
                event.stopPropagation();
                pressRemarks(first!.x + first!.width / 2, first!.y + first!.height / 2);
            },
        }));
    }

    function Overlay({ context, geometry, mount }: DocxOverlayProps & { mount: MountedEditor }) {
        const { place, paragraphLook, paragraphName, fieldHeight = 0, remarks, pressedRemarks: pressed } = useSyncExternalStore(subscribeLayers, readLayers);
        const { sessionId, review } = mount;
        const current = context.snapshot.layout?.id === geometry.layout.id;
        const shown = active === mount;
        useLayoutEffect(() => { mount.geometry = geometry; }, [geometry, mount]);
        const selected = shown && current && place && sessionId ? geometry.getAnchorGeometry(paragraphAnchor(place, sessionId)) : null;
        const reviewGeometry = context.geometry;
        const anchors = new Map(current && sessionId ? review?.marks.map(({ place }) => [
            place.paragraph, geometry.getAnchorGeometry(paragraphAnchor(place, sessionId)),
        ] as const) : undefined);
        const placed = [...anchors.values()].every(anchor => anchor.ok || anchor.failure.code !== 'pending');
        const reviewDrawn = placed && current && !!sessionId && [...review?.befores ?? []].every(([paragraph, before]) => {
            const anchor = anchors.get(paragraph);
            // Without a line beneath which to put the earlier words, there is no reservation to wait for.
            if (!anchor?.ok || !anchor.rects.length) return true;
            const kept = context.state.find(space => space.kind === 'before' && space.paragraph === paragraph && space.sessionId === sessionId);
            if (!kept || kept.text !== before.text) return false;
            const box = reviewGeometry?.getAnchorGeometry({ kind: 'reservation', id: `before-${paragraph}` });
            return box?.ok === true || box?.failure.code === 'missing-target' && !!geometry.layout.reservationsVersion;
        });
        useLayoutEffect(() => {
            if (reviewDrawn) review?.drawn();
        }, [reviewDrawn, review]);
        useLayoutEffect(() => {
            if (active !== mount || !api) return;
            if (!place) return publish(null);
            if (!selected?.ok) return;
            const layer = mount.element.querySelector(overlaySelector)?.getBoundingClientRect();
            if (!layer) return;
            const frame = container.getBoundingClientRect();
            const dx = layer.left - frame.left;
            const dy = layer.top - frame.top;
            const rects = selected.rects.map(({ x, y, width, height }) => ({ x: x + dx, y: y + dy, width, height }));
            const first = selected.rects[0] ?? selected.anchor;
            const page = geometry.getPageRect(first.pageIndex);
            const zoom = geometry.layout.zoom;
            const run = drawnWords(geometry, place.paragraph, first.pageIndex);
            const { margins, lineSpacing = 1, ...format }: Partial<WordLook> = paragraphLook ?? {};
            const fontSize = run?.style.fontSize ? Number.parseFloat(run.style.fontSize) : format.fontSize;
            const fontWeight = run?.style.fontWeight;
            let rect: OfficeRect | undefined;
            if (page && margins) {
                const left = margins.left * zoom;
                const right = margins.right * zoom;
                const last = selected.rects.filter(fragment => fragment.pageIndex === first.pageIndex).at(-1) ?? first;
                rect = { x: page.x + left + dx, y: first.y + dy, width: page.width - left - right, height: last.y + last.height - first.y };
            }
            const fontFamily = run?.style.fontFamily || format.fontFamily;
            const weight = fontWeight === 'bold' ? 700 : fontWeight && fontWeight !== 'normal' ? Number(fontWeight) : format.fontWeight;
            const italic = run?.style.fontStyle ? run.style.fontStyle === 'italic' : format.italic;
            const font = fontFamily && standIn?.resolve(fontFamily, (weight ?? 400) >= 600, italic === true);
            if (font && font.pending) return;
            const second = selected.rects[1];
            // One line says nothing about the next; most typefaces stand about 1.15 of their size apart.
            const pitch = second?.pageIndex === first.pageIndex && second.y > first.y ? second.y - first.y
                : fontSize && fontSize * zoom * 1.15 * lineSpacing;
            const look: OfficeTextLook = {
                ...format,
                fontFamily: font ? font.family : fontFamily,
                color: run?.style.color || format.color,
                fontSize: fontSize === undefined ? undefined : fontSize * zoom,
                fontWeight: weight,
                italic,
                direction: run?.dir === 'rtl' || run?.dir === 'ltr' ? run.dir : format.direction,
                letterSpacing: format.letterSpacing && format.letterSpacing * zoom,
                lineHeight: format.lineHeight === undefined ? pitch : format.lineHeight * zoom,
                rect,
            };
            publish({ kind: 'paragraph', place, rects, look, ...(paragraphName && { paragraph: paragraphName }) });
        });
        // Pressed, and again when it grows under what is typed.
        const tall = selected?.ok ? selected.rects.reduce((sum, rect) => sum + rect.height, 0) : 0;
        // What follows moves down for a field that is taller than its paragraph.
        const over = selected?.ok ? Math.ceil((fieldHeight - tall) / geometry.layout.zoom) : 0;
        useLayoutEffect(() => {
            // While a layout is on its way nothing says how tall the paragraph is; letting go of the room then would ask for the next one.
            if (!shown || place && !selected?.ok) return;
            keepSpace(context, 'field', place && sessionId && over > 0 ? [{ kind: 'field', paragraph: place.paragraph, sessionId, height: over }] : []);
        });
        useLayoutEffect(() => { if (tall && spoken === 'place') reveal(); }, [place?.paragraph, tall]);
        const marks = reviewDrawn ? review?.marks ?? [] : [];
        const waiting = shown ? marks.find(mark => mark.kind === 'change' && mark.current) : undefined;
        const waitingAt = waiting?.place.paragraph;
        const waitingLocated = waitingAt !== undefined && anchors.get(waitingAt)?.ok === true;
        // Once when the change is marked, and again when its words from before have their room.
        const withBefore = context.state.some(space => space.kind === 'before' && space.paragraph === waitingAt && space.sessionId === sessionId);
        useLayoutEffect(() => {
            if (!shown) return;
            spoken = waitingAt === undefined ? 'place' : 'change';
            if (waitingAt !== undefined) reveal();
        }, [shown, waitingAt, waitingLocated, withBefore]);
        if (!current || !sessionId) return null;
        return [shown && remarks?.threads.length ? createElement(Remarks, { key: 'remarks', geometry, mount, sessionId, remarks, pressed }) : null, createElement(Befores, {
            key: 'before', context, geometry, sessionId, review, visible: reviewDrawn, anchors,
        }), ...(selected?.ok ? selected.rects : []).map(({ x, y, width, height }, index) => createElement('div', {
            key: `place:${index}`, className: 'office-docx-place', 'aria-hidden': true,
            style: { position: 'absolute', pointerEvents: 'none', left: x, top: y, width, height },
        })), ...marks.flatMap(mark => {
            const located = anchors.get(mark.place.paragraph);
            if (!located?.ok) return [];
            // One mark for the lines of a page, so the bar beside them has no gaps.
            const pages = [...new Set(located.rects.map(line => line.pageIndex))].map(pageIndex => {
                const lines = located.rects.filter(line => line.pageIndex === pageIndex);
                const x = Math.min(...lines.map(line => line.x)), y = Math.min(...lines.map(line => line.y));
                return { x, y, width: Math.max(...lines.map(line => line.x + line.width)) - x, height: Math.max(...lines.map(line => line.y + line.height)) - y };
            });
            return pages.map(({ x, y, width, height }, index) => createElement('div', {
                key: `${mark.place.paragraph}:${mark.kind}:${index}`, className: 'office-docx-mark', 'aria-hidden': true,
                'data-kind': mark.kind, 'data-paragraph': mark.place.paragraph, 'data-current': mark.current,
                style: { position: 'absolute', pointerEvents: 'none', left: x, top: y, width, height },
            }));
        })];
    }

    async function placeMarks(mount: MountedEditor, incoming: readonly OfficeMark[], formatting: () => Promise<WordFormatting>, waiting: AbortSignal) {
        const byParagraph = new Map<string, DocxMark>();
        for (const mark of incoming) {
            if (mark.place.format !== 'docx' || mark.after === null) continue;
            const key = `${mark.place.paragraph}:${mark.kind}`;
            if (!byParagraph.has(key) || mark.current) byParagraph.set(key, { ...mark, place: mark.place });
        }
        const marks = [...byParagraph.values()];
        const changed = marks.filter(mark => mark.kind === 'change' && (mark.beforeText ?? mark.before));
        const source = changed.length ? await formatting().catch(() => undefined) : undefined;
        if (waiting.aborted) return;
        const befores = new Map<number, Before>();
        const fonts = new Set<Promise<void>>();
        for (const mark of changed) {
            const { paragraph } = mark.place;
            const look = source && paragraphLook(source.document, source.styles, source.utils, paragraph);
            if (!look) continue;
            const font = look.fontFamily ? standIn?.resolve(look.fontFamily, false, false) : undefined;
            if (font?.pending) fonts.add(font.pending);
            befores.set(paragraph, { text: mark.beforeText ?? String(mark.before), look, family: font?.family ?? look.fontFamily });
        }
        // While a face is on its way, a previous review keeps its own measured words and space.
        let cancel!: () => void;
        const promise = new Promise<void>(resolve => { cancel = resolve; });
        waiting.addEventListener('abort', cancel, { once: true });
        try {
            await Promise.race([Promise.all(fonts), promise]);
            if (waiting.aborted) return;
            mount.review = { marks, befores, drawn: cancel };
            updateLayers({ ...layers });
            if (marks.length) await promise;
        } finally {
            waiting.removeEventListener('abort', cancel);
        }
    }

    function editor() {
        if (!api) throw new PluginError({ code: 'office_viewer_unavailable' });
        return api;
    }

    function unmount(mount: MountedEditor) {
        mount.element.remove();
        queueMicrotask(() => mount.root.unmount());
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        signal.removeEventListener('abort', dispose);
        room.disconnect();
        edition?.abort();
        if (active) unmount(active);
        active = undefined;
        api = undefined;
        selectionListeners.clear();
        remarkListeners.clear();
        layerListeners.clear();
    }
    signal.addEventListener('abort', dispose, { once: true });

    return {
        ...docxTyping(editor),
        async open(bytes, openingMarks) {
            if (disposed || signal.aborted) throw new DOMException('Office viewer closed', 'AbortError');
            pendingMarks?.abort();
            edition?.abort();
            const staged = new AbortController();
            edition = staged;
            const opening = staged.signal;
            api = undefined;
            publish(null);
            closeRemarks();
            const [{ DocxEditor, defineDocxPlugin }, fonts, { canRenderFont }, { reportWordFonts, wordStandIns }] = await Promise.all([
                import('@betteroffice/docx-react'), import('@betteroffice/fonts'), import('@betteroffice/docx/utils'), import('./wordFonts.js'),
                import('@betteroffice/docx-react/styles.css'), startupFiles(container),
            ]);
            opening.throwIfAborted();
            const width = await wordPaneWidth(container, opening);
            opening.throwIfAborted();
            const phone = width <= phoneWidth;
            const page = await wordScreenPage(bytes, phone ? { width, margin: 24 }
                : { width: width - 2 * paneSide, margin: 48 });
            opening.throwIfAborted();
            // Drawn for white like a sheet (office.css); a letter with a picture stays light.
            const parts = new TextDecoder('latin1').decode(bytes);
            container.toggleAttribute('data-pictures', parts.includes('word/media/'));
            const commented = parts.includes('word/comments.xml');
            fonts.configureFontCdn({ baseUrl: false, remote: 'off' });
            standIn ??= wordStandIns(fonts, canRenderFont, () => { if (!disposed) updateLayers({ ...layers }); });
            // Both the file prop and the vendor's buffer reload replace the visible editor with a loader.
            const element = container.ownerDocument.createElement('div');
            Object.assign(element.style, { position: 'absolute', inset: phone ? `0 -${viewerSide}px` : '0' });
            if (active || openingMarks) {
                element.style.visibility = 'hidden';
                element.inert = true;
            }
            // The viewer puts its cursor into the first paragraph by itself; only a person points at one.
            const mount: MountedEditor = { element, root: createRoot(container.appendChild(element)), pointed: false, latestRead: 0 };
            for (const type of ['pointerdown', 'keydown']) element.addEventListener(type, () => { mount.pointed = true; }, { capture: true });
            // Pressing where the cursor still stands changes no selection.
            element.addEventListener('click', event => {
                if (active !== mount) return;
                if (!layers.place) void select();
                // The keyboard's press on a comment's own place says which one it means.
                const layer = (event.target as Element).closest('.office-docx-remark') ? null : element.querySelector(overlaySelector)?.getBoundingClientRect();
                if (layer && layers.remarks) pressRemarks(event.clientX - layer.left, event.clientY - layer.top);
            }, { capture: true });
            let readingRemarks = 0;
            async function readRemarks(instance: DocxEditorRef) {
                if (!commented) return;
                const reading = ++readingRemarks;
                const review = await instance.readReview();
                if (opening.aborted || active !== mount || reading !== readingRemarks) return;
                const threads = remarkThreads(review);
                updateLayers({ ...layers, remarks: { version: review.version, threads }, pressedRemarks: undefined });
                publishRemarks(pressedRemarks, threads.length > 0 && threads.every(thread => !thread.anchors.length));
            }
            let formatting: Promise<WordFormatting> | undefined;
            const readOwnFormatting = (instance: DocxEditorRef) => formatting ??= Promise.all([
                instance.readDocument(), import('@betteroffice/docx/styles'), import('@betteroffice/docx/utils'),
                instance.readParagraphs({ story: 'body', view: 'accepted' }).catch(() => undefined),
            ]).then(([{ document }, { createStyleResolver }, utils, read]) => ({
                document, styles: createStyleResolver(document.package.styles), utils,
                paragraphs: read?.ok ? read.paragraphs : [],
            }));
            async function select(paraId?: string | null) {
                const instance = api;
                if (!instance || opening.aborted) return;
                if (paraId === undefined) spoken = 'place';
                const revision = ++mount.latestRead;
                const id = paraId === undefined ? (await instance.readSelectionInfo())?.paraId : paraId;
                const paragraph = id ? docxParagraphIndex(id) : null;
                const result = paragraph === null ? null : await instance.readParagraphs({
                    story: 'body', view: 'accepted', paraIds: [docxParagraphAt(paragraph).paraId],
                });
                if (opening.aborted || revision !== mount.latestRead) return;
                const resolved = result?.ok ? result.paragraphs[0] : undefined;
                const place: DocxPlace | null = paragraph !== null && resolved ? { format: 'docx', paragraph, text: resolved.text } : null;
                const source = place ? await readOwnFormatting(instance).catch(() => undefined) : undefined;
                if (opening.aborted || revision !== mount.latestRead) return;
                updateLayers({
                    ...layers, place,
                    paragraphLook: place && source ? paragraphLook(source.document, source.styles, source.utils, place.paragraph) : undefined,
                    paragraphName: id && place && source ? wordParagraphName(source.paragraphs, id) : undefined,
                });
                if (!place) publish(null);
            }
            let editorRef: DocxEditorRef | null = null;
            let openingReview: Promise<void> | undefined;
            let reviewUpdate: AbortController | undefined;
            function prepareReview(instance: DocxEditorRef) {
                if (!openingMarks || openingReview) return;
                const identify = instance.getParagraphIdentities().then(({ sessionId }) => {
                    opening.throwIfAborted();
                    mount.sessionId = sessionId;
                    updateLayers({ ...layers });
                });
                openingMarks(next => {
                    if (opening.aborted || active === mount) return;
                    reviewUpdate?.abort();
                    reviewUpdate = new AbortController();
                    const waiting = AbortSignal.any([opening, reviewUpdate.signal]);
                    openingReview = next.then(async marks => {
                        if (waiting.aborted) return;
                        await Promise.all([placeMarks(mount, marks, () => readOwnFormatting(instance), waiting), identify]);
                    });
                    void openingReview.catch(() => undefined);
                });
                void identify.catch(() => undefined);
            }
            const plugins = [defineDocxPlugin({
                id: 'happier-office', createState: (): readonly KeptSpace[] => [],
                reservations: ({ state, snapshot }) => state.length === 0 ? null : {
                    version: snapshot.version,
                    items: state.map(({ kind, paragraph, sessionId, height }) => ({
                        id: `${kind}-${paragraph}`, kind: 'block', side: 'after', height,
                        anchor: { kind: 'paragraph', paragraph: { kind: 'session', sessionId, ...storyParagraph(paragraph) } },
                    })),
                },
                overlay: props => createElement(Overlay, { ...props, mount }),
                async onEvent(_context, event) {
                    if (event.type === 'load' && editorRef) void prepareReview(editorRef);
                    if (event.type === 'document-change') {
                        formatting = undefined;
                        if (active === mount && api) void readRemarks(api).catch(() => undefined);
                    }
                    if (mount.pointed && (event.type === 'selection-change' || event.type === 'document-change')) await select();
                },
            })];
            try {
                await new Promise<void>((resolve, reject) => {
                    function finish(error?: unknown) {
                        opening.removeEventListener('abort', abort);
                        if (error === undefined) resolve();
                        else reject(error);
                    }
                    const abort = () => finish(opening.reason);
                    opening.addEventListener('abort', abort, { once: true });
                    mount.root.render(createElement<DocxEditorProps & { ref: (instance: DocxEditorRef | null) => void }>(DocxEditor, {
                        ref: instance => { editorRef = instance; },
                        file: page?.bytes ?? new Uint8Array(bytes), plugins, showToolbar: false, showFileOpen: false, showZoomControl: false,
                        showOutlineButton: false, downloadOnSave: false, onSaveRequest: () => false,
                        // Tracked changes and comments are marked in the text; the library's strip of boxes beside the paper stays away.
                        commentsSidebarOpen: false,
                        onReady(instance) {
                            if (opening.aborted) return;
                            void (async () => {
                                prepareReview(instance);
                                const old = active;
                                const priorScroll = old?.element.querySelector(scrollSelector);
                                const scroll = element.querySelector(scrollSelector);
                                if (priorScroll && scroll) {
                                    if (priorScroll.scrollTop > scroll.scrollHeight - scroll.clientHeight) {
                                        await instance.whenLayoutComplete();
                                        opening.throwIfAborted();
                                    }
                                    scroll.scrollTop = priorScroll.scrollTop;
                                    scroll.scrollLeft = priorScroll.scrollLeft;
                                }
                                // The file is ready to show once its newest review has committed.
                                while (openingReview) {
                                    const drawing = openingReview;
                                    await drawing;
                                    if (drawing === openingReview) break;
                                }
                                mount.sessionId ??= (await instance.getParagraphIdentities()).sessionId;
                                opening.throwIfAborted();
                                active = mount;
                                screenPage = page;
                                api = instance;
                                readFormatting = () => readOwnFormatting(instance);
                                element.style.removeProperty('visibility');
                                element.inert = false;
                                if (old) unmount(old);
                                const previousPlace = layers.place;
                                placedRemarks = [];
                                publishRemarks(null, false);
                                updateLayers({ ...layers, place: null, paragraphLook: undefined, paragraphName: undefined, remarks: undefined, pressedRemarks: undefined });
                                void readRemarks(instance).catch(() => undefined);
                                finish();
                                if (previousPlace) void select(docxParagraphAt(previousPlace.paragraph).paraId).catch(() => {
                                    if (!opening.aborted) publish(null);
                                });
                                if (onMissingFonts) {
                                    void reportWordFonts(instance, fonts, opening, onMissingFonts).catch(() => {
                                        // Font inventory is supplementary to the opened document.
                                    });
                                }
                            })().catch(finish);
                        },
                        onError(error, info) {
                            if (info?.recoverable || active === mount) return;
                            // The library names this failure only in its message.
                            staged.abort(/ did not answer .+ within \d+ms/u.test(error.message)
                                ? new PluginError({ code: 'office_viewer_slow', message: error.message }) : error);
                        },
                    }));
                });
            } finally {
                if (active !== mount) unmount(mount);
            }
        },
        onSelect(listener) {
            selectionListeners.add(listener);
            listener(selection);
            return () => { selectionListeners.delete(listener); };
        },
        onRemarks(listener) {
            remarkListeners.add(listener);
            listener(pressedRemarks, allPlaceless);
            return () => { remarkListeners.delete(listener); };
        },
        openRemarks() {
            if (!allPlaceless || !layers.remarks) return;
            const { threads } = layers.remarks;
            updateLayers({ ...layers, pressedRemarks: threads });
            publishRemarks({ remarks: [], placeless: threads.flatMap(thread => thread.remarks), rects: [] });
        },
        closeRemarks,
        clearSelection() {
            if (active) {
                active.pointed = false;
                active.latestRead++;
            }
            updateLayers({ ...layers, place: null, paragraphLook: undefined, paragraphName: undefined });
            publish(null);
        },
        followField(next) {
            if (field) room.unobserve(field);
            field = next;
            if (field) room.observe(field);
            else measureField();
        },
        onParts: () => () => {},
        async showPart() {},
        find: { kind: 'document', async open() { await editor().commands.execute('find', null); } },
        async goTo(place) {
            if (place.format !== 'docx') throw new PluginError({ code: 'office_place_unavailable' });
            // The library puts the paragraph at the top edge even where it can be read already.
            if (await standsInView(place.paragraph)) return;
            if (!await editor().scrollToParagraph(docxParagraphAt(place.paragraph).paraId)) {
                throw new PluginError({ code: 'office_place_unavailable' });
            }
        },
        mark(marks) {
            pendingMarks?.abort();
            if (!active || !readFormatting || !edition || edition.signal.aborted) return;
            const update = new AbortController();
            pendingMarks = update;
            return placeMarks(active, marks, readFormatting, AbortSignal.any([edition.signal, update.signal]));
        },
        async nameParagraph(place) {
            if (place.format !== 'docx' || !readFormatting) return undefined;
            const { paragraphs } = await readFormatting();
            return wordParagraphName(paragraphs, docxParagraphAt(place.paragraph).paraId);
        },
        async save() {
            const bytes = await editor().save();
            if (!bytes) throw new PluginError({ code: 'office_save_unavailable' });
            return screenPage?.restore(new Uint8Array(bytes)) ?? new Uint8Array(bytes);
        },
        dispose,
    };
};
