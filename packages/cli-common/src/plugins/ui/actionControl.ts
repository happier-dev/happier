import type {
    PluginUiActionControlExecutionV1,
    PluginUiActionControlPreparationV1,
    PluginUiActionControlPresentationV1,
    PluginUiActionControlRequestV1,
} from '@happier-dev/protocol/plugins/ui/actionControl';
import { isPluginError, PluginError, readPluginErrorRequestIdV1 } from '../errors.js';
import { mergeAbortSignals } from '../http/service.js';
import type { Disposable } from '../registration/contracts.js';

type PluginUiActionControlModule = typeof import('@happier-dev/protocol/plugins/ui/actionControl');
type ActionExecutionResultModule = typeof import('@happier-dev/protocol/actions/actionExecutionResult');

let pluginUiActionControlPromise: Promise<PluginUiActionControlModule> | undefined;
function loadPluginUiActionControl(): Promise<PluginUiActionControlModule> {
    return (pluginUiActionControlPromise ??= import('@happier-dev/protocol/plugins/ui/actionControl').catch(error => {
        pluginUiActionControlPromise = undefined;
        throw error;
    }));
}

let actionExecutionResultPromise: Promise<ActionExecutionResultModule> | undefined;
function loadActionExecutionResult(): Promise<ActionExecutionResultModule> {
    return (actionExecutionResultPromise ??= import('@happier-dev/protocol/actions/actionExecutionResult').catch(error => {
        actionExecutionResultPromise = undefined;
        throw error;
    }));
}

export type PluginUiActionControlPresentation = Readonly<PluginUiActionControlPresentationV1>;
export type PluginUiActionControlPreparation = Readonly<PluginUiActionControlPreparationV1>;
export type PluginUiActionControlExecution = Readonly<PluginUiActionControlExecutionV1>;
export type PluginUiActionControlController = Readonly<{
    prepare(options: Readonly<{ signal: AbortSignal }>): PluginUiActionControlPreparation | null | Promise<PluginUiActionControlPreparation | null>;
    onSettled(execution: PluginUiActionControlExecution): void;
}>;
export type PluginUiActionControl = Disposable & Readonly<{
    update(presentation: PluginUiActionControlPresentation): Promise<void>;
}>;

/** Shared callback custody for the direct and framed physical carriers. */
export async function createPluginUiActionControlBinding(params: Readonly<{
    controller: PluginUiActionControlController;
    signal?: AbortSignal;
    withdrawalSignal?: AbortSignal;
    lifetimeSignal: AbortSignal;
    subscribe(
        listener: (event: unknown, subscriptionId: string) => void,
        onRetire: () => void,
        signal: AbortSignal,
    ): Promise<Disposable & Readonly<{ subscriptionId: string }>>;
    request(request: PluginUiActionControlRequestV1, signal: AbortSignal): Promise<unknown>;
}>): Promise<PluginUiActionControl> {
    const lifetime = new AbortController();
    let subscription: (Disposable & Readonly<{ subscriptionId: string }>) | undefined;
    let pending: {
        requestId: string;
        cancelPreparation?: () => void;
        finish?: (execution: PluginUiActionControlExecution) => void;
    } | undefined;
    const signals = [params.signal, params.withdrawalSignal, params.lifetimeSignal];
    const retire = () => {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        pending?.cancelPreparation?.();
        for (const signal of signals) signal?.removeEventListener('abort', dispose);
    };
    const dispose = () => {
        retire();
        return subscription?.dispose();
    };
    for (const signal of signals) signal?.addEventListener('abort', dispose, { once: true });
    if (signals.some(signal => signal?.aborted)) retire();
    const assertActive = () => {
        if (lifetime.signal.aborted) throw new PluginError({ code: 'aborted' });
    };
    const settle = (execution: PluginUiActionControlExecution) => {
        // A controller's presenter cannot restart preparation or corrupt custody.
        try { params.controller.onSettled(execution); } catch { /* Isolate author callback failure. */ }
    };
    try {
        assertActive();
        const {
            PluginUiActionControlEventV1Schema,
            PluginUiActionControlExecutionV1Schema,
            PluginUiActionControlPreparationV1Schema,
            PluginUiActionControlPresentationV1Schema,
        } = await loadPluginUiActionControl();
        assertActive();
        subscription = await params.subscribe((value, subscriptionId) => {
            if (lifetime.signal.aborted) return;
            const parsed = PluginUiActionControlEventV1Schema.safeParse(value);
            if (!parsed.success) {
                void dispose();
                throw new PluginError({ code: 'invalid_payload' });
            }
            const event = parsed.data;
            if (event.kind === 'settled') {
                if (pending?.requestId === event.requestId) pending.finish?.(event.execution);
                return;
            }
            if (pending?.requestId === event.requestId) return;
            pending?.cancelPreparation?.();
            const abort = new AbortController();
            const cancelPreparation = () => abort.abort();
            const preparation: NonNullable<typeof pending> = {
                requestId: event.requestId,
                cancelPreparation,
                finish(execution) {
                    preparation.finish = undefined;
                    preparation.cancelPreparation = undefined;
                    settle(execution);
                    abort.abort();
                },
            };
            pending = preparation;
            const current = () => !lifetime.signal.aborted && pending === preparation && preparation.finish !== undefined;
            void (async () => {
                let input: PluginUiActionControlPreparationV1 | null;
                try {
                    // A ready input is submitted in this same turn: preparing may redraw the page
                    // without this control, and that must not take the press back.
                    const preparing = params.controller.prepare({ signal: abort.signal });
                    const prepared = preparing && 'then' in preparing ? await preparing : preparing;
                    input = prepared === null ? null : PluginUiActionControlPreparationV1Schema.parse(prepared);
                } catch (error) {
                    if (!current()) return;
                    // Null relinquishes this exact host preparation. Its acknowledgement
                    // cannot turn local validation failure into an automatic retry.
                    const finish = preparation.finish;
                    preparation.finish = undefined;
                    void params.request({ kind: 'prepared', subscriptionId, requestId: event.requestId, preparation: null }, lifetime.signal).catch(() => undefined);
                    finish?.(isPluginError(error) ? {
                        ok: false,
                        errorCode: error.code,
                        error: error.message,
                        requestId: readPluginErrorRequestIdV1(error),
                        details: error.details,
                        failureCause: error.data.failureCause,
                        effectAttempted: error.data.effectAttempted,
                    } : {
                        ok: false,
                        errorCode: 'preparation_failed',
                        error: error instanceof Error ? error.message || 'preparation_failed' : 'preparation_failed',
                    });
                    return;
                }
                if (!current()) return;
                const executionCancellation = mergeAbortSignals([params.lifetimeSignal, params.signal]);
                try {
                    // Once submitted, the request owns settlement independently of
                    // the control subscription. Withdrawal removes the button but
                    // cannot discard the result of an already-admitted mutation.
                    if (input !== null) preparation.cancelPreparation = undefined;
                    const result = await params.request({ kind: 'prepared', subscriptionId, requestId: event.requestId, preparation: input }, executionCancellation.signal ?? params.lifetimeSignal);
                    if (!preparation.finish) return;
                    if (result === null || result === undefined) {
                        if (current()) preparation.cancelPreparation = cancelPreparation;
                        else cancelPreparation();
                        return;
                    }
                    preparation.finish(PluginUiActionControlExecutionV1Schema.parse(result));
                } catch (error) {
                    if (!preparation.finish) return;
                    if (input !== null && params.lifetimeSignal.aborted) {
                        // Mount retirement can lose the receipt after the submitted effect ran.
                        const { projectUnexpectedActionFailureV1 } = await loadActionExecutionResult();
                        preparation.finish?.(PluginUiActionControlExecutionV1Schema.parse({ ...projectUnexpectedActionFailureV1(null), requestId: event.requestId }));
                        return;
                    }
                    const aborted = executionCancellation.signal?.aborted === true;
                    preparation.finish({ ok: false, errorCode: aborted ? 'aborted' : isPluginError(error) ? error.code : 'action_outcome_unknown',
                        error: aborted ? 'aborted' : error instanceof Error ? error.message || 'action_outcome_unknown' : 'action_outcome_unknown' });
                } finally {
                    executionCancellation.dispose();
                }
            })();
        }, retire, lifetime.signal);
        if (lifetime.signal.aborted) { await subscription.dispose(); assertActive(); }
        const established = subscription;
        return Object.freeze({
            dispose,
            update: async (presentation: PluginUiActionControlPresentation) => {
                assertActive();
                const parsed = PluginUiActionControlPresentationV1Schema.safeParse(presentation);
                if (!parsed.success) throw new PluginError({ code: 'invalid_payload' });
                await params.request({ kind: 'update', subscriptionId: established.subscriptionId, presentation: parsed.data }, lifetime.signal);
            },
        });
    } catch (error) {
        retire();
        throw error;
    }
}
