import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { BrowserRequestRulesSetOutputV1Schema, type BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { BrowserCommandDispatchResultV1AnswerSchema } from '@happier-dev/protocol/browser/control/v1';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import {
    BrowserDiagnosticsEvalResultV1AnswerSchema,
    type BrowserDiagnosticsEvalRequestV1,
    type BrowserDiagnosticsEvalResultV1,
    type BrowserDiagnosticsReleaseObjectGroupRequestV1,
} from '@happier-dev/protocol/browser/diagnostics/v1';
import { BROWSER_ELEMENT_POSITION_RUNTIME, BROWSER_ELEMENT_REFERENCE_RUNTIME } from '@happier-dev/protocol/browser/automation/locators';
import { z } from 'zod';

import { randomUUID } from '@/platform/randomUUID';
import { browserPickerPointInCss, browserPickerRectInImage } from '@/sync/domains/browser/context/elementPickerAnnotationBridge';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { pageEditorEffectTarget } from './draft';
import { emptyPageEditorRequestRules, pageEditorInstalledTagsExpression, preparePageEditorPreviewRules } from './previewDelivery';
import { listedPagePartsSchema, pageEditorRectSchema, pickedPagePartSchema } from './partFacts';
import type {
    PageEditorElementEdit,
    PageEditorEntry,
    PageEditorPart,
    PageEditorPartStore,
    PageEditorPick,
    PageEditorListedPart,
    PageEditorPoint,
    PageEditorEventRule,
    PageEditorPolicyBlock,
    PageEditorPreviewResult,
    PageEditorPublishedPage,
    PageEditorRect,
    PageEditorRectStore,
    PageEditorWriteReply,
} from './types';

type PreviewView = Readonly<{
    browserSessionId: string;
    viewId: string;
    navigationGeneration: number;
    currentUrl: string;
}>;

type PreviewInput = Readonly<{
    view: PreviewView;
    execute: (...args: Parameters<FrontDoorActionExecute>) => ReturnType<FrontDoorActionExecute>;
    actionContext?: Parameters<FrontDoorActionExecute>[2];
    keepSelectionVisibleOnResize?: boolean;
    loaderSource: string;
    imageScale?: number | null;
    capture?: () => Promise<string | null>;
    delivery?: { environmentId: string; pageAddress: string;
        setLiveRequestRules?: (rules: BrowserRequestRulesV1) => Promise<unknown>;
        reload?: () => Promise<unknown> };
}>;

export type PageEditorPreviewSnapshot = Readonly<{
    preview: Readonly<Partial<Record<string, PageEditorPreviewResult>>>;
    blocked: PageEditorPolicyBlock | null;
}>;

export type PageEditorPreviewOperation =
    | Readonly<{ kind: 'ok' }>
    | Readonly<{ kind: 'approvalNeeded'; approvalId: string }>
    | Readonly<{ kind: 'refused'; failure: ActionExecuteFailure }>
    | Readonly<{ kind: 'unavailable'; errorCode?: BrowserDiagnosticsEvalResultV1['errorCode'] }>;

type PreviewEdit = PageEditorElementEdit & { id: string };
type PreviewEvent = PageEditorEventRule & { id: string };

export type PageEditorPreviewRequest = { owner: string } & (
    | { kind: 'apply'; revisionId: string; edits: PreviewEdit[]; publishedPage?: PageEditorPublishedPage }
    | { kind: 'event'; attemptId: string; rule: PreviewEvent }
    | { kind: 'list' }
    | { kind: 'pick'; selectionId: string; keepSelectionVisibleOnResize?: boolean } & ({ point: PageEditorPoint } | { listed: number })
    | { kind: 'write'; point: PageEditorPoint; selectionId: string }
    | { kind: 'awaitWriting'; selectionId: string }
    | { kind: 'pressWhileWriting'; point: PageEditorPoint; selectionId: string }
    | { kind: 'follow'; selectionId: string }
    | { kind: 'clearSelection'; selectionId: string }
    | { kind: 'hover' }
    | { kind: 'dispose' }
);

const pageResultSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('applied') }),
    z.object({ kind: z.literal('unavailable') }),
    z.object({ kind: z.literal('removed') }),
    z.object({ kind: z.literal('unsupportedEdit'), editId: z.string() }),
    z.object({ kind: z.literal('partNotFound'), editId: z.string(), zero: z.boolean() }),
    z.object({ kind: z.literal('eventCount'), count: z.number().int().nonnegative() }),
    z.object({ kind: z.literal('noElement') }),
    z.object({ kind: z.literal('frame') }),
    z.object({ kind: z.literal('selectionRect'), rect: pageEditorRectSchema.nullable() }),
    z.object({ kind: z.literal('differentPart') }),
    z.object({ kind: z.literal('writing') }),
    z.object({ kind: z.literal('written'), text: z.string() }),
    pickedPagePartSchema,
    listedPagePartsSchema,
]);
export type PageEditorPreviewReply = z.infer<typeof pageResultSchema>;

const unavailable = { kind: 'unavailable' } as const;
const ok = { kind: 'ok' } as const;
const emptyPreview: PageEditorPreviewSnapshot = { preview: {}, blocked: null };

function readPageReply(value: unknown): PageEditorPreviewReply {
    if (typeof value !== 'string') return unavailable;
    try {
        const parsed = pageResultSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : unavailable;
    } catch {
        return unavailable;
    }
}

function readAddress(input: string): URL | null {
    try {
        const url = new URL(input);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
    } catch {
        return null;
    }
}

/** One editor bound to the admitted managed view and the document being edited. */
export function createPageEditorPreview({
    view, execute, actionContext, loaderSource, imageScale = 1, capture, delivery, keepSelectionVisibleOnResize,
}: PreviewInput) {
    const address = readAddress(view.currentUrl);
    const owner = randomUUID();
    const scope = {
        v: 1, browserSessionId: view.browserSessionId, viewId: view.viewId,
        navigationGeneration: view.navigationGeneration, tier: 'cdp', objectGroupId: owner,
        diagnosticsInteractionEnabled: true,
    } as const;
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, ...actionContext } as const;
    const listeners = new Set<() => void>();
    let snapshot = emptyPreview;
    let events = new Map<string, PreviewEvent>();
    let applyTail: Promise<PageEditorPreviewOperation> = Promise.resolve(ok);
    let revision: string | null = null;
    let latestEvent: string | null = null;
    let displayed: false | 'confirmed' | 'intercepted' = false;
    let issued = false;
    let disposed = false;
    let selectionId: string | null = null;
    let picking: Promise<unknown> = Promise.resolve();
    let following: Promise<void> = Promise.resolve();
    let pendingFollow: { selectionId: string; evalRequestId: string } | null = null;
    let rect: PageEditorRect | null = null;
    const rectListeners = new Set<() => void>();
    const selectedRect: PageEditorRectStore = {
        getSnapshot: () => rect,
        subscribe(listener) {
            rectListeners.add(listener);
            return () => { rectListeners.delete(listener); };
        },
    };

    let watching = false;
    let pointerInside = true;
    let under: PageEditorPart | null = null;
    let hovered: PageEditorPart | null = null;
    const hoverListeners = new Set<() => void>();
    const hoveredPart: PageEditorPartStore = {
        getSnapshot: () => hovered,
        subscribe(listener) {
            hoverListeners.add(listener);
            return () => { hoverListeners.delete(listener); };
        },
    };

    function updateHover() {
        const next = pointerInside ? under : null;
        if (hovered === next) return;
        hovered = next;
        hoverListeners.forEach(listener => listener());
    }

    /** One evaluation waits in the page for the next part, so a moving pointer costs nothing until it reaches one. */
    async function watchHover() {
        if (watching || !imageScale) return;
        const scale = imageScale;
        watching = true;
        await applyTail;
        while (!disposed) {
            const result = await evaluate({ kind: 'hover', owner });
            const reply = result.kind === 'reply' ? result.reply : unavailable;
            if (disposed) return;
            under = reply.kind === 'picked' ? { ...reply.part, rect: browserPickerRectInImage(reply.part.rect, scale) } : null;
            updateHover();
            if (reply.kind !== 'picked' && reply.kind !== 'noElement') break;
        }
        watching = false;
    }

    function updateRect(next: PageEditorRect | null) {
        if (rect === next) return;
        rect = next;
        rectListeners.forEach(listener => listener());
    }

    function update(next: PageEditorPreviewSnapshot) {
        snapshot = next;
        listeners.forEach(listener => listener());
    }

    async function evaluateValue(expression: string, evalRequestId = randomUUID()): Promise<
        Exclude<PageEditorPreviewOperation, { kind: 'ok' }> | { kind: 'value'; value: unknown }
    > {
        if (!address) return unavailable;
        const request = { ...scope, evalRequestId, expression: `(async () => {
            if (location.origin !== ${JSON.stringify(address.origin)} || location.pathname !== ${JSON.stringify(address.pathname)}) return;
            return await (${expression});
        })()` } satisfies BrowserDiagnosticsEvalRequestV1 & { browserSessionId: string };
        try {
            issued = true;
            const result = await execute('browser.diagnostics.eval', request, context);
            if (!result.ok) return { kind: 'refused', failure: result };
            const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
            if (approval.success) return { kind: 'approvalNeeded', approvalId: approval.data.artifactId };
            const parsed = BrowserDiagnosticsEvalResultV1AnswerSchema.safeParse(result.result);
            if (!parsed.success || parsed.data.evalRequestId !== request.evalRequestId || parsed.data.viewId !== scope.viewId
                || parsed.data.navigationGeneration !== scope.navigationGeneration || parsed.data.tier !== scope.tier) return unavailable;
            if (parsed.data.status !== 'completed') return { kind: 'unavailable', errorCode: parsed.data.errorCode };
            return { kind: 'value', value: parsed.data.result?.value };
        } catch (error) {
            const failure = readActionFailureEnvelope(error);
            return failure ? { kind: 'refused', failure } : unavailable;
        }
    }

    async function evaluate(command: PageEditorPreviewRequest, evalRequestId?: string) {
        if (!loaderSource.trim()) return unavailable;
        const reads = command.kind === 'pick' || command.kind === 'hover';
        const result = await evaluateValue(`(async () => {
            ${loaderSource}
            ${reads ? BROWSER_ELEMENT_POSITION_RUNTIME + BROWSER_ELEMENT_REFERENCE_RUNTIME : ''}
            return JSON.stringify(await happierPageEditPreview.runPageEditPreview(
                document, ${JSON.stringify(command)}${reads ? ', collectBrowserElementReferences' : ''}
            ));
        })()`, evalRequestId);
        return result.kind === 'value' ? { kind: 'reply' as const, reply: readPageReply(result.value) } : result;
    }

    let needsReload = false;
    async function setDelivery(rules: BrowserRequestRulesV1, shouldReload: () => boolean) {
        try {
            const response = await delivery?.setLiveRequestRules?.(rules);
            const refused = ActionExecuteFailureSchema.safeParse(response);
            if (refused.success) return { kind: 'refused', failure: refused.data } as const;
            const applied = BrowserRequestRulesSetOutputV1Schema.safeParse(response);
            if (!applied.success || applied.data.changed === undefined) return unavailable;
            needsReload ||= applied.data.changed;
            if (!needsReload || !shouldReload()) return { kind: 'unchanged' } as const;
            const reload = await delivery?.reload?.();
            const failure = ActionExecuteFailureSchema.safeParse(reload);
            if (failure.success) return { kind: 'refused', failure: failure.data } as const;
            const dispatched = BrowserCommandDispatchResultV1AnswerSchema.safeParse(reload);
            if (!dispatched.success || dispatched.data.status !== 'dispatched') return unavailable;
            needsReload = false;
            return { kind: 'reloaded' } as const;
        } catch (error) {
            const failure = readActionFailureEnvelope(error);
            return failure ? { kind: 'refused', failure } as const : unavailable;
        }
    }

    let readInstalledTags: Promise<readonly [string, string][] | null> | undefined;
    function installedTags() {
        return readInstalledTags ??= evaluateValue(pageEditorInstalledTagsExpression).then(result => {
            if (result.kind !== 'value' || typeof result.value !== 'string') return null;
            const tags = z.array(z.tuple([z.string(), z.string()])).safeParse(JSON.parse(result.value));
            return tags.success ? tags.data : null;
        }, () => null);
    }

    function clearSelection() {
        const previous = selectionId;
        selectionId = null;
        if (previous) {
            picking = picking.then(async () => {
                const result = await evaluate({ kind: 'clearSelection', owner, selectionId: previous });
                if (result.kind === 'reply' && result.reply.kind === 'applied') return;
                if (pendingFollow?.selectionId !== previous) return;
                const request = { ...scope, evalRequestId: pendingFollow.evalRequestId,
                    expression: 'void 0', action: 'cancel' } satisfies BrowserDiagnosticsEvalRequestV1 & { browserSessionId: string };
                await Promise.resolve().then(() => execute('browser.diagnostics.eval', request, context)).catch(() => undefined);
            });
        }
        updateRect(null);
    }

    /** The parts of the page as it is shown; null when it could not be read. */
    async function list(): Promise<readonly PageEditorListedPart[] | null> {
        await applyTail;
        const result = disposed ? unavailable : await evaluate({ kind: 'list', owner });
        return !disposed && result.kind === 'reply' && result.reply.kind === 'parts' ? result.reply.parts : null;
    }

    function pick(at: PageEditorPoint | Readonly<{ listed: number }>): Promise<PageEditorPick> {
        clearSelection();
        if (!imageScale || disposed || 'x' in at && (!Number.isFinite(at.x) || !Number.isFinite(at.y))) return Promise.resolve(unavailable);
        const scale = imageScale;
        const id = randomUUID();
        selectionId = id;
        const request = picking.then(async (): Promise<PageEditorPick> => {
            await applyTail;
            if (selectionId !== id) return unavailable;
            const result = await evaluate({
                kind: 'pick', owner, selectionId: id, keepSelectionVisibleOnResize,
                ...('listed' in at ? at : { point: browserPickerPointInCss(at, scale) }),
            });
            if (selectionId !== id) return unavailable;
            const reply = result.kind === 'reply' ? result.reply : unavailable;
            if (reply.kind !== 'picked') {
                selectionId = null;
                return reply.kind === 'frame' || reply.kind === 'noElement' ? reply : unavailable;
            }
            const part = { ...reply.part, rect: browserPickerRectInImage(reply.part.rect, scale) };
            following = following.then(async () => {
                // A new press waits for the previous follow to settle before admitting another.
                while (selectionId === id) {
                    const evalRequestId = randomUUID();
                    pendingFollow = { selectionId: id, evalRequestId };
                    const response = await evaluate({ kind: 'follow', owner, selectionId: id }, evalRequestId);
                    pendingFollow = null;
                    if (selectionId !== id) return;
                    const next = response.kind === 'reply' && response.reply.kind === 'selectionRect'
                        ? response.reply.rect : null;
                    if (!next) {
                        clearSelection();
                        return;
                    }
                    updateRect(browserPickerRectInImage(next, scale));
                }
            });
            updateRect(part.rect);
            return { kind: 'picked', part };
        });
        picking = request;
        return request;
    }

    async function write(point: PageEditorPoint, onStarted?: () => void): Promise<PageEditorWriteReply> {
        const id = selectionId;
        if (!id) return { kind: 'differentPart' };
        if (!imageScale || disposed) return unavailable;
        const result = await evaluate({ kind: 'write', owner, selectionId: id, point: browserPickerPointInCss(point, imageScale) });
        if (selectionId !== id) return unavailable;
        if (result.kind !== 'reply') return result;
        if (result.reply.kind === 'differentPart') return result.reply;
        if (result.reply.kind !== 'writing') return unavailable;
        onStarted?.();
        const done = await evaluate({ kind: 'awaitWriting', owner, selectionId: id });
        if (selectionId !== id) return unavailable;
        if (done.kind !== 'reply') return done;
        if (done.reply.kind === 'written') return done.reply;
        return done.reply.kind === 'applied' ? ok : unavailable;
    }

    async function pressWhileWriting(point: PageEditorPoint): Promise<void> {
        const id = selectionId;
        if (!id || !imageScale || disposed) return;
        await evaluate({ kind: 'pressWhileWriting', owner, selectionId: id, point: browserPickerPointInCss(point, imageScale) });
    }

    function apply(entries: readonly PageEditorEntry[], device: 'computers' | 'phones', publishedPage?: PageEditorPublishedPage): Promise<PageEditorPreviewOperation> {
        if (disposed) return Promise.resolve(unavailable);
        const nextId = randomUUID();
        const edits: PreviewEdit[] = [];
        const visible: PageEditorEntry[] = [];
        let blocked: PageEditorPolicyBlock | null = null;
        events = new Map();
        for (const entry of entries) {
            const { id, hidden, payload, device: route } = entry;
            if (hidden || (route !== 'both' && route !== device)) continue;
            visible.push(entry);
            if (payload.kind === 'event') {
                events.set(id, { ...payload.rule, id });
            } else if (payload.kind === 'css' || payload.kind === 'script') {
                const what = payload.kind === 'css' ? 'versionStyle' : 'versionScript';
                blocked = { kind: 'exactDeliveryUnavailable', what: blocked && blocked.what !== what ? 'versionCode' : what };
            } else {
                edits.push({ ...payload, id, target: pageEditorEffectTarget({ ...entry, payload }) });
            }
        }
        displayed = false;
        revision = nextId;
        latestEvent = null;
        update({ preview: {}, blocked: delivery ? null : blocked });
        // Keep mutations in request order. Superseded queued drafts never run.
        applyTail = applyTail.then(async () => {
            if (disposed || revision !== nextId) return unavailable;
            if (!publishedPage && delivery && address) {
                const original = new URL(delivery.pageAddress);
                const isCurrent = () => !disposed && revision === nextId;
                const tags = blocked && address.pathname === original.pathname ? await installedTags() : null;
                const rules = tags && preparePageEditorPreviewRules({ ...delivery, tags, entries: visible });
                if (!isCurrent()) return unavailable;
                const result = await setDelivery(rules || emptyPageEditorRequestRules(original.origin), isCurrent);
                if (!isCurrent()) return unavailable;
                if (result.kind === 'reloaded') return ok;
                if (result.kind !== 'unchanged') {
                    update({ preview: {}, blocked });
                    if (blocked || result.kind !== 'unavailable') return result;
                }
                if (rules) {
                    // Installing rules can finish before the visitor script applies the edits.
                    displayed = 'intercepted';
                    return ok;
                }
                if (blocked) update({ preview: {}, blocked });
            }
            if (!issued && !publishedPage && edits.length === 0) {
                displayed = 'confirmed';
                return ok;
            }
            const result = await evaluate({ kind: 'apply', owner, revisionId: nextId, edits,
                ...(publishedPage ? { publishedPage } : {}) });
            if (disposed || revision !== nextId) return unavailable;
            if (result.kind !== 'reply') return result;
            const { reply } = result;
            if (reply.kind !== 'applied' && reply.kind !== 'removed'
                && reply.kind !== 'unsupportedEdit' && reply.kind !== 'partNotFound') return unavailable;
            let preview: PageEditorPreviewSnapshot['preview'] = {};
            if (reply.kind === 'applied' || reply.kind === 'removed') {
                displayed = reply.kind === 'applied' ? 'confirmed' : false;
                preview = Object.fromEntries(edits.map(({ id }) => [id, { kind: reply.kind }]));
            } else {
                const edit = edits.find(entry => entry.id === reply.editId);
                if (edit) preview = { [edit.id]: reply.kind === 'unsupportedEdit' ? { kind: reply.kind }
                    : { kind: reply.kind, expected: edit.target.matchCount, actual: reply.zero ? 0 : null } };
            }
            update({ preview, blocked });
            return ok;
        });
        return applyTail;
    }

    async function tryEvent(entryId: string): Promise<PageEditorPreviewOperation> {
        const current = revision;
        const rule = events.get(entryId);
        if (disposed || !rule) return unavailable;
        const attemptId = randomUUID();
        latestEvent = attemptId;
        await applyTail;
        if (disposed || current !== revision || latestEvent !== attemptId || !displayed) return unavailable;
        const { [entryId]: previous, ...otherResults } = snapshot.preview;
        if (previous) update({ ...snapshot, preview: otherResults });
        // The loader binds the event in the page and replies on its capture callback.
        const result = await evaluate({ kind: 'event', owner, attemptId, rule });
        if (disposed || current !== revision || latestEvent !== attemptId) return unavailable;
        if (result.kind !== 'reply') return result;
        if (result.reply.kind !== 'eventCount') return unavailable;
        update({ ...snapshot, preview: { ...snapshot.preview, [entryId]: result.reply } });
        return ok;
    }

    return {
        getSnapshot: () => snapshot,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        apply,
        picker: {
            list, pick, selectedRect, hoveredPart, watchHover, clearSelection, write, pressWhileWriting,
            pointer(inside: boolean) {
                pointerInside = inside;
                updateHover();
                // A dropped connection ends the wait in the page; the pointer coming back starts it again.
                if (inside) void watchHover();
            },
        },
        tryEvent,
        async picture() {
            const current = revision;
            await applyTail;
            if (disposed || current !== revision || displayed !== 'confirmed' || snapshot.blocked || !capture) return null;
            const uri = await capture();
            return !disposed && current === revision ? uri : null;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            clearSelection();
            listeners.clear();
            rectListeners.clear();
            hoverListeners.clear();
            if (!issued) return;
            void Promise.all([applyTail, picking]).then(async () => {
                const result = await evaluate({ kind: 'dispose', owner });
                const release = { ...scope, releaseRequestId: randomUUID() } satisfies BrowserDiagnosticsReleaseObjectGroupRequestV1 & { browserSessionId: string };
                await execute('browser.diagnostics.releaseObjectGroup', release, context).catch(() => undefined);
                return result;
            });
        },
    };
}
