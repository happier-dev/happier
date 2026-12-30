import { createPageEditLoader, type PageEditResult, type PageEditSelection } from '../../../../../../../packages/visitor-script/src/pageEdits';
import { createPageHover } from './hoverPage';
import { createPageSelectionRect } from './selectionRectPage';
import { createPageWriting } from './writeOnPage';
import { listPageParts, readPagePart, type CollectPagePartReferences } from './partFactsPage';
import type { PageEditorPreviewReply, PageEditorPreviewRequest } from './preview';

const previewKey = Symbol.for('happier.pageEditPreview');
const unavailable = { kind: 'unavailable' } as const;

function visualReply(result: PageEditResult): PageEditorPreviewReply {
    if (result.status === 'shown') return { kind: 'applied' };
    if (result.status !== 'couldnt_show' || result.reason === 'policy') return unavailable;
    if (result.reason === 'removed') return { kind: 'removed' };
    if (!result.editId) return unavailable;
    if (result.reason === 'not_found' || result.reason === 'match_count') {
        return { kind: 'partNotFound', editId: result.editId, zero: result.reason === 'not_found' };
    }
    return { kind: 'unsupportedEdit', editId: result.editId };
}

function createRuntime(document: Document, owner: string) {
    const location = document.defaultView!.location;
    let visual: PageEditSelection | undefined;
    let visualResult: PageEditorPreviewReply = unavailable;
    let attempt: {
        selection: PageEditSelection;
        settle: (reply: PageEditorPreviewReply) => void;
    } | undefined;

    function clearAttempt() {
        attempt?.settle(unavailable);
        attempt = undefined;
    }

    const loader = createPageEditLoader({
        document,
        assetScope: null,
        trackingAllowed: () => attempt !== undefined,
        capture(_name, revisionId) {
            if (attempt?.selection.id === revisionId) attempt.settle({ kind: 'eventCount', count: 1 });
        },
        report(result) {
            if (result.id === visual?.id) visualResult = visualReply(result);
            if (result.status === 'event_missing' && result.id === attempt?.selection.id) attempt.settle(unavailable);
        },
    });

    const writing = createPageWriting(document, loader.pauseObservation);
    const selection = createPageSelectionRect(document, writing.cancel);
    let hover: ReturnType<typeof createPageHover> | undefined;
    let listed: readonly Element[] = [];
    // Counting can target parts that exist only in the published variant.
    const readPart = <T>(read: () => T) => visual?.assetScope ? read() : loader.readWithoutEdits(read);
    return {
        owner,
        selection,
        writing,
        async list(): Promise<PageEditorPreviewReply> {
            const window = document.defaultView!;
            if (document.readyState !== 'complete') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
            const { elements, parts } = readPart(() => listPageParts(document));
            listed = elements;
            return { kind: 'parts', parts };
        },
        pick(request: Extract<PageEditorPreviewRequest, { kind: 'pick' }>, collect: CollectPagePartReferences) {
            selection.clear();
            return readPagePart(document, 'listed' in request ? listed[request.listed] : request.point, collect, readPart,
                (element, rect) => selection.pick(request.selectionId, element, rect, request.keepSelectionVisibleOnResize));
        },
        hover(collect: CollectPagePartReferences) {
            hover ??= createPageHover(document);
            return hover.next(point => writing.active() ? unavailable : readPagePart(document, point, collect, readPart, () => {}));
        },
        async apply(request: Extract<PageEditorPreviewRequest, { kind: 'apply' }>): Promise<PageEditorPreviewReply> {
            writing.cancel();
            const published = request.publishedPage;
            if (published && visual?.id === published.address && !attempt) return visualResult;
            clearAttempt();
            if (published && visual?.id !== published.address) {
                visual = { id: published.address, assetScope: published.assetScope,
                    revision: { ...published.revision, events: [] } };
                visualResult = unavailable;
            } else if (!published) {
                visual = request.edits.length ? { id: request.revisionId, revision: {
                    v: 1, paths: [location.pathname], edits: request.edits, events: [],
                } } : undefined;
                visualResult = visual ? unavailable : { kind: 'applied' };
            }
            await loader.apply(visual ? [visual] : []);
            return visualResult;
        },
        async event(request: Extract<PageEditorPreviewRequest, { kind: 'event' }>): Promise<PageEditorPreviewReply> {
            writing.cancel();
            clearAttempt();
            let settle!: (reply: PageEditorPreviewReply) => void;
            const captured = new Promise<PageEditorPreviewReply>(resolve => { settle = resolve; });
            // Keep the visual selection in the canonical loader while trying this rule privately.
            const selection: PageEditSelection = { id: request.attemptId, revision: {
                v: 1, paths: [location.pathname], edits: [], events: [request.rule],
            } };
            const active = { selection, settle };
            attempt = active;
            try {
                await loader.apply(visual ? [visual, selection] : [selection]);
                return await captured;
            } finally {
                if (attempt === active) {
                    attempt = undefined;
                    await loader.apply(visual ? [visual] : []);
                }
            }
        },
        dispose() {
            hover?.dispose();
            selection.clear();
            clearAttempt();
            loader.dispose();
        },
    };
}

export async function runPageEditPreview(
    document: Document, request: PageEditorPreviewRequest, collect?: CollectPagePartReferences,
): Promise<PageEditorPreviewReply> {
    const runtime = Reflect.get(document, previewKey) as ReturnType<typeof createRuntime> | undefined;
    switch (request.kind) {
        case 'write': {
            if (runtime?.owner !== request.owner) return unavailable;
            const element = runtime.selection.element(request.selectionId);
            if (!element || element !== document.elementFromPoint(request.point.x, request.point.y)) return { kind: 'differentPart' };
            return runtime.writing.start(request.selectionId, element, request.point);
        }
        case 'awaitWriting':
            return runtime?.owner === request.owner ? await runtime.writing.wait(request.selectionId) : unavailable;
        case 'pressWhileWriting':
            if (runtime?.owner !== request.owner) return unavailable;
            runtime.writing.press(request.selectionId, document.elementFromPoint(request.point.x, request.point.y));
            return { kind: 'applied' };
    }
    if (request.kind === 'follow') {
        const rect = runtime?.owner === request.owner ? await runtime.selection.follow(request.selectionId) : null;
        return { kind: 'selectionRect', rect };
    }
    if (request.kind === 'clearSelection') {
        if (runtime?.owner === request.owner) runtime.selection.clear(request.selectionId);
        return { kind: 'applied' };
    }
    if (request.kind === 'dispose') {
        if (runtime?.owner === request.owner) {
            runtime.dispose();
            Reflect.deleteProperty(document, previewKey);
        }
        return { kind: 'applied' };
    }

    let current = runtime;
    if (current?.owner !== request.owner) {
        current?.dispose();
        current = createRuntime(document, request.owner);
        Reflect.set(document, previewKey, current);
    }
    if (request.kind === 'pick') return collect ? current.pick(request, collect) : unavailable;
    if (request.kind === 'list') return current.list();
    if (request.kind === 'hover') return collect ? current.hover(collect) : unavailable;
    return request.kind === 'apply' ? current.apply(request) : current.event(request);
}
