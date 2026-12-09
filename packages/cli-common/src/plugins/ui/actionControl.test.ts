import { describe, expect, it, vi } from 'vitest';
import { PluginUiActionControlEventV1Schema, type PluginUiActionControlRequestV1 } from '@happier-dev/protocol/plugins/ui/actionControl';
import { PluginError } from '../errors.js';
import { createPluginUiActionControlBinding, type PluginUiActionControlExecution } from './actionControl.js';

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
