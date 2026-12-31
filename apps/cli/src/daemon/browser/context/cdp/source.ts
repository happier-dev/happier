import { buildBrowserElementDescriptionFunction } from '@happier-dev/peer-mediation/browser/collector/elements';
import { parseLocator } from '@happier-dev/protocol/browser/automation/locators';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RenderStyleObservationResultV1Schema, RenderStyleObservationV1Schema, type RenderStyleObservationV1 } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
import { collectFixedRenderStyles } from '@happier-dev/protocol/plugins/ui/collectFixedRenderStyles';
import { logger } from '@/ui/logger';

import { browserCdpOperationFailure } from '../../automation/cdpOperationFailure';
import type { BrowserContextCaptureScope, BrowserContextSource, BrowserContextSourceSelectedElementResult, BrowserContextSourceTargetRef } from '../capture';
import type { BrowserScreenshotCaptureGeometry } from '../../sidecar/context/capture';
import type { SurfaceInputControl } from '../../../surfaces/inputControl';
import type { SidecarSummaryContextKind } from '../../sidecar/context/capture';
import { redactSidecarContextUrl } from '../../sidecar/diagnostics/redaction';
import type { BrowserFocusedCredentialTargetV1 } from '@happier-dev/protocol/browser/context/v1';
import type {
    BrowserContextCdpPageHandle,
    BrowserContextCdpTransport,
    BrowserContextCdpViewResolver,
} from './transport';
import type { BrowserContextScreenshotMediaWriter } from './screenshotMedia';
import { captureSnapshotMasking, snapshotTextMasker } from './snapshotMasking';
import {
    interactiveElementsExpression,
    parseAxNodes,
    parseInteractiveElements,
} from './snapshotEvaluators';

/**
 * Daemon-side diagnostics summarizer seam (Part 2). Network/console summaries are NOT produced by a
 * live DOM query — they are serialized from the redacted diagnostics ring buffer. The producer only
 * knows the seam; the ring buffer owns redaction + capping.
 */
export type BrowserContextDiagnosticsSummarizer = (input: Readonly<{
    browserSessionId: string;
    viewId: string;
    navigationGeneration: number;
    kind: Extract<SidecarSummaryContextKind, 'browserNetworkSummary' | 'browserConsoleSummary'>;
}>) => Readonly<{ summary: string; truncated?: boolean }> | null;

export type CdpBrowserContextSourceInput = Readonly<{
    readFocusedCredentialTarget?: (view: Readonly<{ browserSessionId: string; viewId: string }>) => Promise<BrowserFocusedCredentialTargetV1 | undefined>;
    transport: BrowserContextCdpTransport;
    resolveView: BrowserContextCdpViewResolver;
    resolveInputControl?: (view: BrowserContextSourceTargetRef) => SurfaceInputControl | undefined;
    prepareObservation?: (view: BrowserContextSourceTargetRef) => Promise<void>;
    screenshotMediaWriter: BrowserContextScreenshotMediaWriter;
    summarizeDiagnostics?: BrowserContextDiagnosticsSummarizer;
}>;

const ADAPTER_UNAVAILABLE = {
    ok: false as const,
    reason: 'adapter_unavailable' as const,
} satisfies Readonly<{ ok: false; reason: 'adapter_unavailable' }>;

const CAPTURE_FAILED = {
    ok: false as const,
    reason: 'capture_failed' as const,
} satisfies Readonly<{ ok: false; reason: 'capture_failed' }>;

function screenshotOperationFailure(scope: BrowserContextCaptureScope, error?: unknown) {
    const { errorCode } = browserCdpOperationFailure(scope, error);
    if (errorCode !== 'user_canceled' && errorCode !== 'timed_out') return;
    return {
        ...CAPTURE_FAILED,
        disabledReason: errorCode === 'user_canceled' ? 'Screenshot capture was canceled.' : 'Screenshot capture timed out.',
        failure: {
            errorCode,
            failureCause: projectActionFailureCauseV1({ code: errorCode }, 'browser.context.captureScreenshot', { allowUnknownErrorCode: true }),
            retryable: false,
        },
    };
}

function record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

function stringField(value: unknown, field: string): string | undefined {
    const r = record(value);
    const v = r?.[field];
    return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function evaluateString(result: unknown): string | undefined {
    const r = record(result);
    const evalResult = record(r?.result);
    if (evalResult?.type !== 'string') return undefined;
    const value = evalResult.value;
    return typeof value === 'string' ? value : undefined;
}

// Returns the raw by-value result of a `Runtime.evaluate` (used by the combined snapshot for
// structured values like the interactive-element array). Never throws — non-object results yield
// undefined and the caller defaults to empty.
function evaluateValue(result: unknown): unknown {
    const r = record(result);
    const evalResult = record(r?.result);
    return evalResult ? evalResult.value : undefined;
}

// inner dimensions include scrollbars; CDP clientWidth/clientHeight exclude them.
const SCREENSHOT_VIEWPORT = `({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY,
    documentHeight: document.scrollingElement?.scrollHeight, timeOrigin: performance.timeOrigin, hidden: document.hidden })`;

function readSize(value: Record<string, unknown> | null) {
    const { width, height } = value ?? {};
    return typeof width === 'number' && Number.isFinite(width) && width > 0
        && typeof height === 'number' && Number.isFinite(height) && height > 0 ? { width, height } : undefined;
}

function readPosition(value: Record<string, unknown> | null) {
    const { x, y } = value ?? {};
    return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
        ? { x, y } : undefined;
}

export async function captureCdpViewportPng(
    transport: BrowserContextCdpTransport,
    handle: BrowserContextCdpPageHandle,
    scope?: BrowserContextCaptureScope,
): Promise<string | undefined> {
    const captured = await transport.dispatchPageCommand({
        ...handle, ...scope, method: 'Page.captureScreenshot',
        params: { format: 'png', captureBeyondViewport: false },
    });
    return stringField(captured, 'data');
}

/** Fixed projection for an inert Design document. Input is data, never a selector or source. */
export async function observeCdpDesignStyles(
    transport: BrowserContextCdpTransport,
    handle: BrowserContextCdpPageHandle,
    request: RenderStyleObservationV1,
    scope?: BrowserContextCaptureScope,
) {
    const operation = RenderStyleObservationV1Schema.parse(request);
    const response = await transport.dispatchPageCommand({
        ...handle, ...scope, method: 'Runtime.evaluate', params: {
            expression: `(() => {
                const root = document.querySelector('[data-sc-finite-host]')?.shadowRoot ?? document;
                return (${collectFixedRenderStyles.toString()})(document, root, root.querySelector('[data-sc-frame]'),
                    ${JSON.stringify(operation)}, location.pathname);
            })()`,
            returnByValue: true,
        },
    });
    return RenderStyleObservationResultV1Schema.parse(evaluateValue(response));
}

function readSettled<T>(result: PromiseSettledResult<T>): T {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
}

function collapseWhitespace(value: string): string {
    return value.replace(/\s+/gu, ' ').trim();
}

function readCurrentHistoryEntry(history: unknown): Record<string, unknown> | null {
    const r = record(history);
    const currentIndex = r?.currentIndex;
    const entries = r?.entries;
    if (typeof currentIndex !== 'number' || !Number.isInteger(currentIndex) || !Array.isArray(entries)) {
        return null;
    }
    return record(entries[currentIndex]);
}

function readBoxModelRect(model: unknown): Readonly<{ x: number; y: number; width: number; height: number }> | null {
    const r = record(model);
    const box = record(r?.model);
    const content = box?.content;
    if (!Array.isArray(content) || content.length < 8) return null;
    const coords = content.filter((value): value is number => typeof value === 'number');
    if (coords.length < 8) return null;
    const [x0, y0, x1, , , y2] = coords;
    const width = typeof box?.width === 'number' ? box.width : x1 - x0;
    const height = typeof box?.height === 'number' ? box.height : y2 - y0;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    return { x: x0, y: y0, width, height };
}

// Legacy selected-element capture reads a page-owned selector slot. Current pickers return
// their selection directly, so an absent slot must settle as an actionable refusal.
const SELECTED_ELEMENT_SELECTOR_EXPRESSION =
    "(() => { const s = window.__happierBrowserContextSelectedSelector; return typeof s === 'string' ? s : undefined; })()";

function selectedElementFailure(
    errorCode: 'browser_context_element_not_selected' | 'browser_context_selected_element_detached' | 'browser_context_capture_failed',
    disabledReason: string,
    phase: string,
    error?: unknown,
): Extract<BrowserContextSourceSelectedElementResult, { ok: false }> {
    return { ...CAPTURE_FAILED, disabledReason, failure: {
        errorCode,
        failureCause: error === undefined
            ? projectActionFailureCauseV1({ code: errorCode }, phase, { allowUnknownErrorCode: true })
            : projectActionFailureCauseV1(error, phase),
        retryable: error !== undefined,
    } };
}

// Reads the page favicon href from the document head. Metadata only.
const FAVICON_EXPRESSION =
    "(() => { const l = document.querySelector(\"link[rel~='icon']\"); return l && l.href ? l.href : undefined; })()";

// Reads visible body text. Full snapshots preserve it; summary capture applies its summary budget.
const DOM_TEXT_EXPRESSION =
    "(() => { const b = document.body; return b && b.innerText ? b.innerText : ''; })()";

export function createCdpBrowserContextSource(input: CdpBrowserContextSourceInput): BrowserContextSource {
    function resolve(view: Readonly<{ browserSessionId: string; viewId: string }>): BrowserContextCdpPageHandle | null {
        return input.resolveView({ browserSessionId: view.browserSessionId, viewId: view.viewId });
    }

    async function dispatch(
        handle: BrowserContextCdpPageHandle,
        method: string,
        params?: Record<string, unknown>,
        scope?: BrowserContextCaptureScope,
    ): Promise<unknown> {
        return input.transport.dispatchPageCommand({
            ...handle,
            method,
            ...(params ? { params } : {}),
            ...(scope?.signal ? { signal: scope.signal } : {}),
            ...(scope?.deadlineMs !== undefined ? { deadlineMs: scope.deadlineMs } : {}),
        });
    }

    async function evaluate(handle: BrowserContextCdpPageHandle, expression: string, scope?: BrowserContextCaptureScope): Promise<unknown> {
        return dispatch(handle, 'Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: false,
        }, scope);
    }

    async function readMasking(handle: BrowserContextCdpPageHandle, scope: BrowserContextCaptureScope) {
        return captureSnapshotMasking((method, params) => dispatch(handle, method, params, scope));
    }

    const source: BrowserContextSource = {
        async readPrivacyState(view, purpose) {
            const handle = resolve(view);
            if (!handle) return ADAPTER_UNAVAILABLE;
            try {
                const masking = await readMasking(handle, view);
                const blocked = purpose === 'screenshot' ? masking.hasSensitiveScreenshotContent : masking.hasSensitiveFields;
                return { ok: true, privacyState: blocked ? 'sensitiveFieldsPresent' : null };
            } catch (error) {
                return (purpose === 'screenshot' ? screenshotOperationFailure(view, error) : undefined) ?? CAPTURE_FAILED;
            }
        },
        async capturePage(view) {
            const handle = resolve(view);
            if (!handle) return ADAPTER_UNAVAILABLE;

            try {
                // Drain every started read before releasing the admitted observation, even on failure.
                const [history, favicon] = await Promise.allSettled([
                    dispatch(handle, 'Page.getNavigationHistory'),
                    evaluate(handle, FAVICON_EXPRESSION),
                ]);
                const entry = readCurrentHistoryEntry(readSettled(history));
                const url = stringField(entry, 'url');
                const title = stringField(entry, 'title');
                const faviconUrl = evaluateString(readSettled(favicon));
                return {
                    ok: true,
                    ...(handle.profileId ? { profileId: handle.profileId } : {}),
                    ...(url ? { url } : {}),
                    ...(title ? { title } : {}),
                    ...(faviconUrl ? { faviconUrl } : {}),
                    targetId: handle.targetId,
                    targetKind: 'externalUrl',
                };
            } catch {
                return CAPTURE_FAILED;
            }
        },

        async captureScreenshot(view) {
            const handle = resolve(view);
            if (!handle) return ADAPTER_UNAVAILABLE;

            let pngBase64: string | undefined;
            let geometry: BrowserScreenshotCaptureGeometry;
            let designStyles: BrowserScreenshotDesignStylesV1 | undefined;
            const { signal, deadlineMs } = view;
            try {
                if (!view.wholePage) pngBase64 = await captureCdpViewportPng(input.transport, handle, { signal, deadlineMs });
                const measured = record(evaluateValue(await evaluate(handle, SCREENSHOT_VIEWPORT, view)));
                const viewport = readSize(measured);
                const scroll = readPosition(measured);
                geometry = { viewport, scroll, ...(viewport && scroll ? { seen: { ...scroll, ...viewport }, wholePage: false } : {}) };
                if (view.wholePage) {
                    const documentHeight = measured?.documentHeight;
                    const timeOrigin = measured?.timeOrigin;
                    if (!viewport || !scroll || typeof documentHeight !== 'number' || !Number.isFinite(documentHeight)
                        || typeof timeOrigin !== 'number' || !Number.isFinite(timeOrigin)) return CAPTURE_FAILED;
                    const move = `(x, y) => { if (performance.timeOrigin !== ${timeOrigin}) throw Error();
                        scrollTo({ left: x, top: y, behavior: 'instant' }); }`;
                    const visit = async (y: number) => {
                        const result = await dispatch(handle, 'Runtime.evaluate', {
                            expression: `(async () => {
                                (${move})(0, ${y});
                                // Let the scroll and IntersectionObserver delivery reach the page.
                                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                                return true;
                            })()`,
                            returnByValue: true, awaitPromise: true,
                        }, view);
                        if (evaluateValue(result) !== true) throw new Error('Screenshot scroll failed');
                    };
                    const hidden = measured?.hidden === true;
                    try {
                        if (hidden) {
                            // Keep Chromium rendering this background page without activating its tab.
                            await dispatch(handle, 'Emulation.setFocusEmulationEnabled', { enabled: true }, view);
                        }
                        // Walk the document that was open at capture time. A page may append
                        // more content, including an infinite feed with no final bottom.
                        const end = Math.max(0, documentHeight - viewport.height);
                        for (let y = 0; y < end; y += viewport.height) await visit(y);
                        await visit(end);
                        if (end > 0) await visit(0);
                        // Scrolling can load protected fields even after initial admission.
                        if ((await readMasking(handle, view)).hasSensitiveScreenshotContent) {
                            return { ok: false, reason: 'sensitive_fields_present' };
                        }
                        const content = record(record(await dispatch(handle, 'Page.getLayoutMetrics', undefined, view))?.cssContentSize);
                        const origin = readPosition(content);
                        const size = readSize(content);
                        if (!origin || !size) return CAPTURE_FAILED;
                        // Chrome's content width can exclude the scrollbar from the requested viewport.
                        const seen = { ...origin, ...size, width: Math.max(viewport.width, size.width) };
                        pngBase64 = stringField(await dispatch(handle, 'Page.captureScreenshot', {
                            format: 'png', captureBeyondViewport: true, clip: { ...seen, scale: 1 },
                        }, view), 'data');
                        geometry = { viewport, scroll, seen, wholePage: true };
                    } finally {
                        // The original document's cleanup must also run when the Action is canceled.
                        const restored = await evaluate(handle, `(${move})(${scroll.x}, ${scroll.y})`).catch(() => undefined);
                        if (!restored || record(restored)?.exceptionDetails) {
                            logger.warn('[browser] Could not restore page position after screenshot.');
                        }
                        if (hidden) {
                            await dispatch(handle, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {
                                logger.warn('[browser] Could not release background rendering after screenshot.');
                            });
                        }
                    }
                }
                if (view.includeDesignStyles) {
                    const styles = BrowserScreenshotDesignStylesV1Schema.safeParse(evaluateValue(await evaluate(handle, `(() => {
                        const body = document.body && getComputedStyle(document.body);
                        const button = document.querySelector('button, [role="button"]');
                        const action = button && getComputedStyle(button);
                        return {
                            foreground: body?.color, background: body?.backgroundColor,
                            'font-family': body?.fontFamily, 'font-size': body?.fontSize, 'font-weight': body?.fontWeight,
                            'line-height': body?.lineHeight, 'spacing-page': body?.paddingTop,
                            'radius-button': action?.borderTopLeftRadius, 'color-button': action?.backgroundColor,
                        };
                    })()`, view).catch(() => undefined)));
                    if (styles.success) designStyles = styles.data;
                }
            } catch (error) {
                return screenshotOperationFailure(view, error) ?? CAPTURE_FAILED;
            }
            const failure = screenshotOperationFailure(view);
            if (failure) return failure;
            if (!pngBase64 || input.resolveInputControl?.(view)?.isObservationHeld()) return CAPTURE_FAILED;
            const written = await input.screenshotMediaWriter.write({
                browserSessionId: view.browserSessionId,
                viewId: view.viewId,
                navigationGeneration: view.navigationGeneration,
                pngBase64,
            });
            if (!written.ok) {
                return {
                    ok: false,
                    reason: 'capture_failed',
                    ...(written.disabledReason ? { disabledReason: written.disabledReason } : {}),
                };
            }
            return { ok: true, ...(handle.profileId ? { profileId: handle.profileId } : {}), media: written.media,
                ...geometry, ...(designStyles ? { designStyles } : {}) };
        },

        async captureSummary(view) {
            const handle = resolve(view);
            if (view.kind === 'browserNetworkSummary' || view.kind === 'browserConsoleSummary') {
                if (!input.summarizeDiagnostics) return ADAPTER_UNAVAILABLE;
                const summary = input.summarizeDiagnostics({
                    browserSessionId: view.browserSessionId,
                    viewId: view.viewId,
                    navigationGeneration: view.navigationGeneration,
                    kind: view.kind,
                });
                if (!summary) return ADAPTER_UNAVAILABLE;
                return { ok: true, ...(handle?.profileId ? { profileId: handle.profileId } : {}), summary: summary.summary, ...(summary.truncated ? { truncated: true } : {}) };
            }
            if (!handle) return ADAPTER_UNAVAILABLE;

            try {
                const evaluated = evaluateString(await evaluate(handle, DOM_TEXT_EXPRESSION)) ?? '';
                const summary = collapseWhitespace(evaluated);
                return { ok: true, ...(handle.profileId ? { profileId: handle.profileId } : {}), summary };
            } catch {
                return CAPTURE_FAILED;
            }
        },

        async captureSelectedElement(view) {
            const handle = resolve(view);
            if (!handle) return ADAPTER_UNAVAILABLE;

            let phase = 'browser.context.selected_element.selection';
            try {
                const selection = record(await evaluate(handle, SELECTED_ELEMENT_SELECTOR_EXPRESSION));
                const selectedValue = record(selection?.result);
                if (selection?.exceptionDetails || (selectedValue?.type !== 'string' && selectedValue?.type !== 'undefined')) {
                    return selectedElementFailure('browser_context_capture_failed',
                        'The browser could not read the selected element.', phase);
                }
                const selectorPath = evaluateString(selection);
                if (!selectorPath) return selectedElementFailure('browser_context_element_not_selected',
                    'No selected element was supplied. Pick an element and pass its pickerResult to capture its context.', phase);

                const locator = parseLocator(selectorPath);
                if (locator.strategy !== 'css' && locator.strategy !== 'read-only') return selectedElementFailure(
                    'browser_context_element_not_selected', 'Pick an element and pass its pickerResult to capture its context.', phase);

                phase = 'browser.context.selected_element.document';
                const document = await dispatch(handle, 'DOM.getDocument', { depth: 0 });
                const rootNodeId = record(record(document)?.root)?.nodeId;
                if (typeof rootNodeId !== 'number') return selectedElementFailure('browser_context_capture_failed',
                    'The browser did not return a document for element capture.', phase);

                phase = 'browser.context.selected_element.resolve';
                const queried = await dispatch(handle, 'DOM.querySelector', {
                    nodeId: rootNodeId,
                    selector: locator.selector,
                });
                const nodeId = record(queried)?.nodeId;
                if (typeof nodeId !== 'number' || nodeId === 0) return selectedElementFailure('browser_context_selected_element_detached',
                    'The selected browser element is no longer available. Pick it again.', phase);

                phase = 'browser.context.selected_element.describe';
                const remote = record(await dispatch(handle, 'DOM.resolveNode', { nodeId }));
                const objectId = stringField(record(remote?.object), 'objectId');
                if (!objectId) return selectedElementFailure('browser_context_selected_element_detached',
                    'The selected element is no longer available.', phase);
                try {
                    const [description, boxModel] = await Promise.allSettled([
                        dispatch(handle, 'Runtime.callFunctionOn', {
                            objectId, functionDeclaration: buildBrowserElementDescriptionFunction(), returnByValue: true,
                        }),
                        dispatch(handle, 'DOM.getBoxModel', { nodeId }),
                    ]);
                    phase = 'browser.context.selected_element.geometry';
                    const rect = readBoxModelRect(readSettled(boxModel));

                    phase = 'browser.context.selected_element.describe';
                    const picked = record(evaluateValue(readSettled(description)));
                    const reference = stringField(picked, 'selectorPath');
                    if (!reference) return selectedElementFailure('browser_context_capture_failed',
                        'The browser could not describe the selected element.', phase);
                    const accessibleName = stringField(picked, 'accessibleName');
                    return {
                        ok: true,
                        ...(handle.profileId ? { profileId: handle.profileId } : {}),
                        selectorPath: reference,
                        ...(rect ? { rect } : {}),
                        ...(accessibleName ? { accessibleName } : {}),
                    };
                } finally {
                    await dispatch(handle, 'Runtime.releaseObject', { objectId }).catch(() => undefined);
                }
            } catch (error) {
                return selectedElementFailure('browser_context_capture_failed',
                    'The browser could not capture the selected element. Try capturing it again.', phase, error);
            }
        },

        async captureSnapshot(view) {
            const handle = resolve(view);
            if (!handle) return ADAPTER_UNAVAILABLE;

            try {
                const masking = await readMasking(handle, view);
                const mask = snapshotTextMasker(masking);
                const [history, credentialTarget, text, controls, tree] = await Promise.allSettled([
                    dispatch(handle, 'Page.getNavigationHistory', undefined, view),
                    input.readFocusedCredentialTarget?.(view),
                    evaluate(handle, DOM_TEXT_EXPRESSION, view),
                    evaluate(handle, interactiveElementsExpression(), view),
                    (async () => {
                        await dispatch(handle, 'Accessibility.enable', undefined, view);
                        return dispatch(handle, 'Accessibility.getFullAXTree', undefined, view);
                    })(),
                ]);
                // URL/title from navigation history (metadata).
                const entry = readCurrentHistoryEntry(readSettled(history));
                const url = redactSidecarContextUrl(stringField(entry, 'url'));
                const title = stringField(entry, 'title');
                const focusedCredentialTarget = readSettled(credentialTarget);

                // Preserve the full page text after whitespace normalization.
                const rawText = evaluateString(readSettled(text)) ?? '';
                const visibleText = collapseWhitespace(mask(rawText));

                // Interactive elements with complete synthesized selectors + layout rects.
                const interactive = parseInteractiveElements(
                    evaluateValue(readSettled(controls)), mask,
                );

                // AX owns current values; the privacy census owns field classification.
                const ax = parseAxNodes(
                    readSettled(tree),
                    masking,
                );

                // Console summary from the redacted diagnostics ring (never a live DOM query).
                const consoleSummary = input.summarizeDiagnostics?.({
                    browserSessionId: view.browserSessionId,
                    viewId: view.viewId,
                    navigationGeneration: view.navigationGeneration,
                    kind: 'browserConsoleSummary',
                }) ?? null;

                // Keep raw pixels in memory until the late privacy census settles. A page
                // with masked fields (or a semantic-only read) has a useful structural
                // snapshot with no pixel artifact.
                const includeScreenshot = view.includeScreenshot !== false;
                let pngBase64: string | undefined;
                if (includeScreenshot) {
                    try {
                        const captured = masking.hasSensitiveFields ? null : await dispatch(handle, 'Page.captureScreenshot', {
                            format: 'png',
                            captureBeyondViewport: false,
                        }, view);
                        pngBase64 = stringField(captured, 'data');
                    } catch {
                        // Screenshot is best-effort; the structural snapshot still resolves without it.
                    }
                }

                const after = await readMasking(handle, view);
                if (masking.hasSensitiveFields !== after.hasSensitiveFields
                    || masking.values.length !== after.values.length
                    || masking.values.some((value, index) => value !== after.values[index])) return CAPTURE_FAILED;
                let media;
                if (includeScreenshot && pngBase64 && !input.resolveInputControl?.(view)?.isObservationHeld()) {
                    const written = await input.screenshotMediaWriter.write({
                        browserSessionId: view.browserSessionId, viewId: view.viewId,
                        navigationGeneration: view.navigationGeneration, pngBase64,
                    });
                    if (written.ok) media = written.media;
                }
                return {
                    ok: true,
                    ...(url ? { url: mask(url) } : {}),
                    ...(title ? { title: mask(title) } : {}),
                    visibleText,
                    ...(focusedCredentialTarget ? { focusedCredentialTarget } : {}),
                    axNodes: ax.nodes.map(node => ({ ...node, ...(node.name ? { name: mask(node.name) } : {}),
                        ...(node.value !== undefined ? { value: mask(node.value) } : {}) })),
                    ...(ax.truncated ? { axNodesTruncated: true } : {}),
                    interactiveElements: interactive.elements,
                    ...(interactive.truncated ? { interactiveElementsTruncated: true } : {}),
                    ...(consoleSummary ? { consoleSummary: mask(consoleSummary.summary) } : {}),
                    ...(consoleSummary?.truncated ? { consoleTruncated: true } : {}),
                    ...(media ? { media } : {}),
                };
            } catch {
                return CAPTURE_FAILED;
            }
        },
    };
    async function observe<T>(view: BrowserContextSourceTargetRef, read: () => Promise<T>): Promise<T | typeof CAPTURE_FAILED> {
        if (input.prepareObservation) await input.prepareObservation(view);
        const control = input.resolveInputControl?.(view);
        return control ? await control.observeWhile(read) ?? CAPTURE_FAILED : read();
    }
    return {
        readPrivacyState: (view, purpose) => observe(view, () => source.readPrivacyState!(view, purpose)),
        capturePage: view => observe(view, () => source.capturePage(view)),
        captureScreenshot: view => observe(view, () => source.captureScreenshot(view)),
        captureSummary: view => observe(view, () => source.captureSummary(view)),
        captureSelectedElement: view => observe(view, () => source.captureSelectedElement(view)),
        captureSnapshot: view => observe(view, () => source.captureSnapshot!(view)),
    };
}
import { BrowserScreenshotDesignStylesV1Schema, type BrowserScreenshotDesignStylesV1 } from '@happier-dev/protocol/browser/context/v1';
