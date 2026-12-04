import { randomUUID } from '@/platform/randomUUID';
import { syncReliabilityTelemetry } from '@/sync/runtime/syncReliabilityTelemetry';

// New Session web picker ready median 5,882.9 ms plus 2,375.0 ms A/A noise.
// .project/tmp/MACHINE-PICKER-PERF-1204/paired-result.json
const PICKER_READY_BUDGET_MS = 8257.9;
const machineOptionSelector = '[data-testid^="new-session-machine-option:"]';

export function startMachinePickerOpenTelemetry() {
    const interactionId = randomUUID();
    const startedAtMs = Date.now();
    const started = performance.now();
    let reported = false;
    let cancelled = false;
    let stopWatching: (() => void) | undefined;

    function observe(root: HTMLElement): () => void {
        if (cancelled || reported) return () => {};
        let frame: number | null = null;
        const isReady = () => root.isConnected && root.querySelector(machineOptionSelector) !== null
            && root.getBoundingClientRect().height > 0;
        const dispose = () => {
            mutations.disconnect();
            resize?.disconnect();
            if (frame !== null) cancelAnimationFrame(frame);
            frame = null;
        };
        const check = () => {
            if (cancelled || reported || frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                if (!isReady()) return;
                frame = requestAnimationFrame(() => {
                    frame = null;
                    if (cancelled || reported || !isReady()) return;
                    reported = true;
                    dispose();
                    const durationMs = performance.now() - started;
                    const overBudget = durationMs > PICKER_READY_BUDGET_MS;
                    const mark = { interactionId, startedAtMs, durationMs, budgetMs: PICKER_READY_BUDGET_MS,
                        status: overBudget ? 'over_budget' : 'within_budget' };
                    syncReliabilityTelemetry.record('ui.machinePicker.ready', mark);
                    if (overBudget) console.warn('[journey] New Session machine picker ready exceeded its budget', {
                        interactionId, durationMs, budgetMs: PICKER_READY_BUDGET_MS,
                    });
                });
            });
        };
        const mutations = new MutationObserver(check);
        const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
        mutations.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-testid'] });
        resize?.observe(root);
        check();
        stopWatching = dispose;
        return dispose;
    }

    return {
        observe,
        cancel: () => {
            cancelled = true;
            stopWatching?.();
        },
    };
}
