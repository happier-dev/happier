import { describe, expect, it, vi } from 'vitest';
import { PluginUiActionControlEventV1Schema, type PluginUiActionControlRequestV1 } from '@happier-dev/protocol/plugins/ui/actionControl';
import { PluginError } from '../errors.js';
import { createPluginUiActionControlBinding, type PluginUiActionControlExecution } from './actionControl.js';
import { invokePluginUiActionBinding } from './actionBinding.js';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(complete => { resolve = complete; });
    return { promise, resolve };
}

describe('mounted Action preparation refusals', () => {
    it.each(['direct', 'framed'] as const)('preserves the typed refusal in %s delivery without submitting an effect', async (delivery) => {
        const details = { phase: 'watch', requestId: 'original-1' };
        const onSettled = vi.fn<(execution: PluginUiActionControlExecution) => void>();
        const requests: PluginUiActionControlRequestV1[] = [];
        const event = PluginUiActionControlEventV1Schema.parse({ kind: 'prepare', requestId: 'gesture-1' });
        let publish: (() => void) | undefined;
        const control = await createPluginUiActionControlBinding({
            lifetimeSignal: new AbortController().signal,
            controller: {
                prepare() {
                    throw new PluginError({
                        code: 'plugin_resource_transport_unavailable',
                        message: 'Unavailable',
                        details,
                        effectAttempted: false,
                    });
                },
                onSettled,
            },
            async subscribe(listener) {
                publish = () => listener(delivery === 'framed' ? JSON.parse(JSON.stringify(event)) : event, 'binding');
                return { subscriptionId: 'binding', dispose() {} };
            },
            async request(request) {
                requests.push(request);
                return null;
            },
        });
        try {
            if (!publish) throw new Error('Action gesture subscription was not mounted');
            publish();
            expect(onSettled).toHaveBeenCalledExactlyOnceWith({
                ok: false,
                errorCode: 'plugin_resource_transport_unavailable',
                error: 'Unavailable',
                details,
                requestId: 'original-1',
                failureCause: undefined,
                effectAttempted: false,
            });
            expect(requests).toEqual([
                { kind: 'prepared', subscriptionId: 'binding', requestId: 'gesture-1', preparation: null },
            ]);
        } finally { await control.dispose(); }
    });
});

describe('mounted Action settlement', () => {
    it.each(['event', 'reply', 'withdrawal'] as const)('settles a delayed Action before retiring its preparation (%s)', async (delivery) => {
        const execution = { ok: true as const, result: { status: 'composed' } };
        const transitions: string[] = [];
        const started = deferred<void>();
        const reply = deferred<unknown>();
        const settled = deferred<PluginUiActionControlExecution>();
        let publish: (event: unknown) => void = () => { throw new Error('Control was not bound'); };
        const control = await createPluginUiActionControlBinding({
            lifetimeSignal: new AbortController().signal,
            controller: {
                prepare({ signal }) {
                    signal.addEventListener('abort', () => transitions.push('preparation retired'), { once: true });
                    return { input: { sessionId: 'sleeping-session' } };
                },
                onSettled(value) {
                    transitions.push('done');
                    settled.resolve(value);
                },
            },
            async subscribe(listener) {
                publish = event => listener(event, 'binding');
                return { subscriptionId: 'binding', dispose() {} };
            },
            async request() {
                started.resolve();
                return reply.promise;
            },
        });
        try {
            publish({ kind: 'prepare', requestId: 'gesture-1' });
            await started.promise;
            if (delivery === 'withdrawal') await control.dispose();
            expect(transitions).toEqual([]);
            if (delivery === 'event') publish({ kind: 'settled', requestId: 'gesture-1', execution });
            reply.resolve(execution);
            expect(await settled.promise).toEqual(execution);
            expect(transitions).toEqual(['done', 'preparation retired']);
        } finally { await control.dispose(); }
    });
});

describe('inline Action commit', () => {
    it('waits for the admitted inline Action after its row is withdrawn', async () => {
        const row = new AbortController();
        const started = deferred<void>();
        const reply = deferred<PluginUiActionControlExecution>();
        const execution = { ok: true as const, result: { status: 'composed' } };
        const transitions: string[] = [];
        const pending = invokePluginUiActionBinding({
            action: 'projects.compute.exec',
            prepare(_value, { signal }) {
                signal.addEventListener('abort', () => transitions.push('preparation retired'), { once: true });
                return { input: { sessionId: 'sleeping-session' } };
            },
            onSettled() { transitions.push('done'); },
        }, 'give', {
            signal: new AbortController().signal,
            preparationSignal: row.signal,
            available: true,
            isCurrent: () => true,
            captureCurrentBinding: () => () => true,
            execute: async () => { started.resolve(); return reply.promise; },
        });
        await started.promise;
        row.abort();
        const whileAdmitted = [...transitions];
        reply.resolve(execution);
        expect(await pending).toEqual(execution);
        expect(whileAdmitted).toEqual([]);
        expect(transitions).toEqual(['done']);
    });

    it.each(['ready', 'later'] as const)('decides an input that is %s when the pressed row leaves the page', async (preparation) => {
        const row = new AbortController();
        const execution = { ok: true as const, result: null };
        const execute = vi.fn(async (_action: unknown, _preparation: unknown, _signal: AbortSignal) => execution);
        const onSettled = vi.fn();
        const input = { input: { status: 'closed' } };
        await invokePluginUiActionBinding({
            action: 'projects.compute.exec',
            prepare: () => {
                // The redraw with the new value runs before anything awaited here.
                queueMicrotask(() => row.abort());
                return preparation === 'ready' ? input : new Promise(resolve => setTimeout(() => resolve(input), 0));
            },
            onSettled,
        }, 'closed', { signal: new AbortController().signal, preparationSignal: row.signal, available: true,
            isCurrent: () => true, captureCurrentBinding: () => () => true, execute });
        if (preparation === 'ready') {
            expect(execute).toHaveBeenCalledExactlyOnceWith('projects.compute.exec', input, expect.objectContaining({ aborted: false }));
            expect(onSettled).toHaveBeenCalledExactlyOnceWith(execution);
        } else {
            expect(execute).not.toHaveBeenCalled();
            expect(onSettled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: false, errorCode: 'aborted' }));
        }
    });
});
