import type {
    DesktopOverlayInvoke,
    VoiceVisualGuidanceSource as GuidanceSource,
    VoiceVisualGuidanceTerminal as Terminal,
    VoiceVisualHeldPoint as HeldPoint,
    VoiceVisualOverlayInput as OverlayInput,
    VoiceVisualOverlayPresentation as OverlayPresentation,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

export type { DesktopGuidancePlacement, DesktopOverlayInvoke } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

/** Call in the overlay webview after its first transparent frame is painted. */
export function acknowledgeDesktopGuidancePaint(invokeFromOverlay: DesktopOverlayInvoke): Promise<void> {
    return invokeFromOverlay('desktop_native_overlay_ready');
}

type OverlayLifecycle = { active?: symbol; pending: Promise<void> };
const overlayLifecycles = new WeakMap<DesktopOverlayInvoke, OverlayLifecycle>();

function enqueueLifecycle(lifecycle: OverlayLifecycle, command: () => Promise<void>): Promise<void> {
    const result = lifecycle.pending.then(command);
    lifecycle.pending = result.catch(() => {});
    return result;
}

/** Present the held picture in the generic native overlay. The native host owns focus release and fallback errors. */
export async function showDesktopGuidance(
    invoke: DesktopOverlayInvoke,
    source: GuidanceSource,
    presentation: OverlayPresentation,
) {
    const retired = { code: 'picture_retired' };
    if (source.signal.aborted) return { ok: false, error: retired } as const;
    const lifecycle: OverlayLifecycle = overlayLifecycles.get(invoke) ?? { pending: Promise.resolve() };
    overlayLifecycles.set(invoke, lifecycle);
    const instance = Symbol();

    // Native close targets the owner's current overlay. Order opens and closes across guidance instances.
    async function closeOverlay(terminal: Terminal): Promise<Terminal> {
        try {
            await enqueueLifecycle(lifecycle, async () => {
                if (lifecycle.active !== instance) return;
                delete lifecycle.active;
                await invoke('desktop_native_overlay_close');
            });
            return terminal;
        } catch (cleanupError) {
            return { ...terminal, cleanupError };
        }
    }

    try {
        await enqueueLifecycle(lifecycle, async () => {
            if (source.signal.aborted) throw retired;
            await invoke('desktop_native_overlay_open', { ...presentation, bounds: source.initial.bounds });
            lifecycle.active = instance;
        });
    } catch (error) {
        return { ok: false, error } as const;
    }
    if (source.signal.aborted) {
        const { cleanupError } = await closeOverlay(retired);
        return { ok: false, error: retired, ...(cleanupError === undefined ? {} : { cleanupError }) } as const;
    }

    let finish!: (terminal: Terminal) => void;
    const done = new Promise<Terminal>(resolve => { finish = resolve; });
    let pending = Promise.resolve();
    let stopped = false;
    let unsubscribe: (() => void) | undefined;

    function stop(terminal: Terminal): void {
        if (stopped) return;
        stopped = true;
        source.signal.removeEventListener('abort', retirePicture);
        void pending.then(async () => {
            try {
                unsubscribe?.();
            } catch (cleanupError) {
                terminal = { ...terminal, cleanupError };
            }
            finish(await closeOverlay(terminal));
        });
    }

    function enqueue(command: () => Promise<void>): Promise<void> {
        const result = pending.then(() => {
            if (stopped || lifecycle.active !== instance) throw { code: 'surface_unavailable' };
            return command();
        });
        // The native operation's failure is returned to its caller without breaking teardown.
        pending = result.catch(() => {});
        return result;
    }

    const retirePicture = () => stop(retired);
    source.signal.addEventListener('abort', retirePicture, { once: true });
    try {
        unsubscribe = source.subscribe(async placement => {
            if (placement?.pictureKey !== source.initial.pictureKey) {
                retirePicture();
                return;
            }
            try {
                await enqueue(() => invoke('desktop_native_overlay_set_bounds', { bounds: placement.bounds }));
            } catch (error) {
                stop({ code: 'native_failure', error });
            }
        });
    } catch (error) {
        stop({ code: 'source_unavailable', error });
    }

    return {
        ok: true, done,
        close() {
            stop({ code: 'stopped' });
            return done;
        },
        point(mark: HeldPoint): boolean {
            if (stopped || mark.pictureKey !== source.initial.pictureKey) return false;
            source.recordPoint(mark);
            return true;
        },
        setInput: (input: OverlayInput) => enqueue(() => invoke('desktop_native_overlay_set_input', { input })),
    } as const;
}
