import type {
    VoiceVisualBrowserCondition as BrowserConditionResult,
    VoiceVisualRegionSample as RegionSample,
    VoiceVisualRunWatchResult,
    VoiceVisualSelection,
    VoiceVisualWatchKind as WatchKind,
    VoiceVisualWatchSource as WatchSource,
    VoiceVisualWatchState as WatchState,
    VoiceWatchEvent,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

export type { VoiceWatchEvent, VoiceWatchSource } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

/** The source supplies only the pixels inside the held region and retires an invalid mapping. */
export function createRegionWatchSource(
    signal: AbortSignal,
    baseline: Uint8Array,
    subscribe: (receive: (sample: RegionSample) => void, signal: AbortSignal) => () => void,
): WatchSource<'region'> {
    return {
        kind: 'region',
        signal,
        subscribe(receive, operation) {
            return subscribe(sample => {
                if (operation.aborted) return;
                if (sample.status === 'unavailable') {
                    receive(sample);
                    return;
                }
                const { pixels } = sample;
                if (pixels.length !== baseline.length) {
                    receive({ status: 'unavailable', code: 'region_geometry_changed' });
                } else if (pixels.some((value, index) => value !== baseline[index])) {
                    receive({ status: 'changed' });
                }
            }, operation);
        },
    };
}

function createConditionWatchSource<K extends 'run' | 'browser'>(
    kind: K,
    signal: AbortSignal,
    wait: (operation: AbortSignal) => Promise<VoiceWatchEvent<K>>,
    unavailableCode: string,
): WatchSource<K> {
    return {
        kind,
        signal,
        subscribe(receive, operation) {
            void wait(operation).then(receive, cause => {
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
    waitForCondition: (selection: VoiceVisualSelection, signal: AbortSignal) => Promise<BrowserConditionResult>,
): WatchSource<'browser'> {
    return createConditionWatchSource('browser', selection.signal, operation => waitForCondition(selection, operation), 'browser_condition_unavailable');
}

/** Owns one event-driven watch on one Voice attempt. Terminal events release only this watch's demand. */
export function createVoiceWatch(
    attempt: AbortSignal,
    publish: (state: WatchState) => void,
    reportCleanupError: (error: unknown) => void,
) {
    let stopActive: ((publishStop: boolean) => void) | undefined;

    function start<K extends WatchKind>(source: WatchSource<K>): void {
        if (attempt.aborted) return;
        stopActive?.(false);

        const { kind } = source;
        const operation = new AbortController();
        let release: (() => void) | undefined;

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
            operation.abort();
            if (release) unsubscribe(release);
            if (result) publish(result);
        }

        function retire(signal: AbortSignal, fallback: string) {
            const code = typeof signal.reason === 'string' ? signal.reason : fallback;
            settle({ kind, status: 'unavailable', code });
        }
        const retireAttempt = () => retire(attempt, 'tool_cancelled');
        const retireSource = () => retire(source.signal, 'target_unavailable');
        stopActive = publishStop => settle(publishStop ? { kind, status: 'stopped' } : undefined);
        if (source.signal.aborted) {
            retireSource();
            return;
        }

        attempt.addEventListener('abort', retireAttempt, { once: true });
        source.signal.addEventListener('abort', retireSource, { once: true });
        publish({ kind, status: 'watching' });
        if (operation.signal.aborted) return;
        try {
            release = source.subscribe(event => {
                if (event.status !== 'observing') settle({ kind, ...event });
            }, operation.signal);
        } catch (cause) {
            settle({ kind, status: 'unavailable', code: 'watch_subscription_failed', cause });
        }
        // A synchronous current-state delivery can finish the watch before subscribe returns.
        if (release && operation.signal.aborted) unsubscribe(release);
    }

    return { start, stop: () => stopActive?.(true) };
}
