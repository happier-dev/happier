import type { ImageMarksDocumentV1, ImageMarksImageV1, ImageRectV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import type {
    VoiceVisualBrowserCondition as BrowserConditionResult,
    VoiceVisualComputerBinding,
    VoiceVisualComputerFrameSubscription,
    VoiceVisualComputerWatchSource,
    VoiceVisualRunWatchResult,
    VoiceVisualSelection,
    VoiceVisualWatchKind as WatchKind,
    VoiceVisualWatchSource as WatchSource,
    VoiceVisualWatchState as WatchState,
    VoiceWatchEvent,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

export type { VoiceWatchEvent, VoiceWatchSource } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

type Region = Readonly<ImageRectV1>;
type HeldRegion = Readonly<{ image: ImageMarksImageV1; region: Region }>;

function markBounds(mark: ImageMarksDocumentV1['marks'][number]): readonly Readonly<{ x: number; y: number }>[] {
    switch (mark.kind) {
        case 'arrow': return [mark.from, mark.to];
        case 'freehand': case 'highlighter': return mark.points;
        case 'text': case 'step': return [mark.at];
        default: return [mark.rect, { x: mark.rect.x + mark.rect.width, y: mark.rect.y + mark.rect.height }];
    }
}

/** The crop or bounds of the person's marks in held image pixels, when they marked an area. */
export function readHeldRegion(document: ImageMarksDocumentV1): Region | null {
    const { width, height } = document.image;
    const clip = (rect: ImageRectV1): Region | null => {
        const x = Math.floor(rect.x);
        const y = Math.floor(rect.y);
        const x0 = Math.max(0, x);
        const y0 = Math.max(0, y);
        const x1 = Math.min(width, rect.width === 0 ? x + 1 : Math.ceil(rect.x + rect.width));
        const y1 = Math.min(height, rect.height === 0 ? y + 1 : Math.ceil(rect.y + rect.height));
        return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
    };
    if (document.crop) return clip(document.crop);
    const points = document.marks.flatMap(markBounds);
    if (!points.length) return null;
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    // A single point or a straight line still watches the pixel row or column it covers.
    return clip({ x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y });
}

/** Select pixels in the decoded frame's own dimensions. Without a held picture, watch the whole frame. */
function frameRegion(frame: Readonly<{ width: number; height: number }>, held: HeldRegion | null): Region {
    if (!held) return { x: 0, y: 0, width: frame.width, height: frame.height };
    const { image, region } = held;
    const scaleX = frame.width / image.width;
    const scaleY = frame.height / image.height;
    const x0 = Math.max(0, Math.floor(region.x * scaleX));
    const y0 = Math.max(0, Math.floor(region.y * scaleY));
    const x1 = Math.min(frame.width, Math.ceil((region.x + region.width) * scaleX));
    const y1 = Math.min(frame.height, Math.ceil((region.y + region.height) * scaleY));
    return {
        x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0),
    };
}

/** Compare only the selected pixels, shared by Watch and live desktop guidance. */
export function subscribeComputerRegionChanges(
    subscribeFrames: VoiceVisualComputerFrameSubscription,
    held: HeldRegion | null,
    receive: (event: VoiceWatchEvent<'region'>) => void,
    operation: AbortSignal,
    continueOnChange = false,
): () => void {
    let baseline: Uint8Array | undefined;
    let width = 0;
    let height = 0;
    return subscribeFrames(frame => {
        if (operation.aborted) return;
        if (frame.status === 'unavailable') {
            receive(frame);
            return;
        }
        const current = baseline;
        if (current && (width !== frame.width || height !== frame.height)) {
            receive({ status: 'unavailable', code: 'region_geometry_changed' });
            return;
        }
        width = frame.width;
        height = frame.height;
        let changed = false;
        if (current) {
            for (let byte = 0; byte < frame.rgba.length; byte += 1) {
                if (frame.rgba[byte] !== current[byte]) {
                    changed = true;
                    break;
                }
            }
            if (!changed) return;
        }
        // Copy only the seed or the next baseline of a continuing watch.
        if (!current || continueOnChange) {
            baseline = current ?? new Uint8Array(frame.rgba.length);
            baseline.set(frame.rgba);
        }
        if (!current) receive({ status: 'observing' });
        else if (changed) receive({ status: 'changed' });
    }, operation, frame => frameRegion(frame, held));
}

/**
 * Watch what the person marked on the held Computer picture, else the whole picture, in the share's live frames. The share's lifetime ends the
 * watch on Stop sharing, retirement or disconnect; an unavailable frame (stream ended, hidden source) ends it with its code.
 */
export function createComputerRegionWatchSource(
    binding: VoiceVisualComputerBinding,
    subscribeFrames: VoiceVisualComputerFrameSubscription,
    continueOnChange = false,
): VoiceVisualComputerWatchSource | null {
    if (binding.signal.aborted) return null;
    const marked = binding.marks.readChosen();
    const region = marked && readHeldRegion(marked.person);
    if (marked && !region && (marked.person.crop || marked.person.marks.length)) return null;
    const held = marked && region ? { image: marked.picture.image, region } : null;
    return {
        kind: 'region',
        area: held ? 'marked_region' : 'whole_picture',
        signal: binding.signal,
        continueOnChange,
        subscribe(receive, operation) {
            return subscribeComputerRegionChanges(subscribeFrames, held, receive, operation, continueOnChange);
        },
    };
}

function createConditionWatchSource<K extends 'run' | 'browser'>(
    kind: K,
    signal: AbortSignal,
    wait: (operation: AbortSignal, observing: () => void) => Promise<VoiceWatchEvent<K>>,
    unavailableCode: string,
    continueOnChange = false,
): WatchSource<K> {
    return {
        kind,
        signal,
        continueOnChange,
        subscribe(receive, operation) {
            const observe = async () => {
                while (!operation.aborted) {
                    const event = await wait(operation, () => receive({ status: 'observing' }));
                    receive(event);
                    if (!continueOnChange || event.status !== 'changed') return;
                }
            };
            void observe().catch(cause => {
                if (!operation.aborted) receive({ status: 'unavailable', code: unavailableCode, cause });
            });
            return undefined;
        },
    };
}

/** Use the existing terminal wait and release only this watch's demand. */
export function createRunWatchSource(
    signal: AbortSignal,
    waitForTerminal: (signal: AbortSignal) => Promise<VoiceVisualRunWatchResult>,
): WatchSource<'run'> {
    return createConditionWatchSource('run', signal, waitForTerminal, 'run_wait_unavailable');
}

/** Start the reviewed condition on the selected document using the existing Browser wait. */
export function createBrowserWatchSource(
    selection: VoiceVisualSelection,
    waitForCondition: (selection: VoiceVisualSelection, signal: AbortSignal, observing: () => void) => Promise<BrowserConditionResult>,
    continueOnChange = false,
): WatchSource<'browser'> {
    return createConditionWatchSource('browser', selection.signal, (operation, observing) => waitForCondition(selection, operation, observing),
        'browser_condition_unavailable', continueOnChange);
}

type WatchSurface = Readonly<{
    publish(state: WatchState): void;
    reportCleanupError(error: unknown): void;
}>;

/** Each mounted surface owns its watch. Ending the Voice attempt retires all of them. */
export function createVoiceWatch(attempt: AbortSignal) {
    return (publish: WatchSurface['publish'], reportCleanupError: WatchSurface['reportCleanupError'], surface?: AbortSignal) => {
        let stopActive: ((publishStop: boolean) => void) | undefined;

        function start<K extends WatchKind>(source: WatchSource<K>, ready?: (code: string | null) => void): void {
            if (attempt.aborted || surface?.aborted) {
                ready?.('tool_cancelled');
                return;
            }
            stopActive?.(false);

            const { kind } = source;
            const operation = new AbortController();
            let release: (() => void) | undefined;
            function finishStart(code: string | null) {
                const complete = ready;
                ready = undefined;
                complete?.(code);
            }
            const watching = () => {
                publish({ kind, status: 'watching' });
                finishStart(null);
            };

            function unsubscribe(dispose: () => void) {
                try {
                    dispose();
                } catch (error) {
                    reportCleanupError(error);
                }
            }

            function settle(result?: WatchState): void {
                if (operation.signal.aborted) return;
                stopActive = undefined;
                attempt.removeEventListener('abort', retireAttempt);
                source.signal.removeEventListener('abort', retireSource);
                surface?.removeEventListener('abort', unmount);
                operation.abort();
                if (release) unsubscribe(release);
                if (result) publish(result);
                finishStart(result?.status === 'unavailable' ? result.code : 'tool_cancelled');
            }

            function retire(signal: AbortSignal, fallback: string) {
                const code = typeof signal.reason === 'string' ? signal.reason : fallback;
                settle({ kind, status: 'unavailable', code });
            }
            const retireAttempt = () => retire(attempt, 'tool_cancelled');
            const retireSource = () => retire(source.signal, 'target_unavailable');
            const unmount = () => settle();
            stopActive = publishStop => settle(publishStop ? { kind, status: 'stopped' } : undefined);
            if (source.signal.aborted) {
                retireSource();
                return;
            }

            attempt.addEventListener('abort', retireAttempt, { once: true });
            source.signal.addEventListener('abort', retireSource, { once: true });
            surface?.addEventListener('abort', unmount, { once: true });
            if (kind !== 'region' && !ready) watching();
            if (operation.signal.aborted) return;
            try {
                release = source.subscribe(event => {
                    if (operation.signal.aborted) return;
                    if (event.status === 'observing') {
                        if (kind === 'region' || ready) watching();
                        return;
                    }
                    if (event.status === 'changed' && source.continueOnChange) publish({ kind, ...event });
                    else settle({ kind, ...event });
                }, operation.signal);
            } catch (cause) {
                settle({ kind, status: 'unavailable', code: 'watch_subscription_failed', cause });
            }
            // A synchronous current-state delivery can finish the watch before subscribe returns.
            if (release && operation.signal.aborted) unsubscribe(release);
        }

        return { start, isActive: () => stopActive !== undefined, stop() { stopActive?.(true); } };
    };
}
