import * as React from 'react';
import type { PluginUiHostApiWireIdentityV1 } from '@happier-dev/protocol/plugins/ui';
import type { BrowserFrameHostMessageSend } from '@/components/browser/frame/types';

export type HostedHtmlVisualSnapshotFailure =
    | 'frame_missing'
    | 'frame_unavailable'
    | 'frame_replaced'
    | 'capture_cancelled'
    | 'capture_failed';

export type HostedHtmlVisualSnapshotResult =
    | Readonly<{ ok: true; html: string; unavailablePlaces: number }>
    | Readonly<{ ok: false; code: HostedHtmlVisualSnapshotFailure }>;

export type HostedHtmlVisualSnapshotReader = (
    sourceRevision: string,
    signal?: AbortSignal,
) => Promise<HostedHtmlVisualSnapshotResult>;

export type HostedHtmlVisualSnapshotRegistration = (capture: HostedHtmlVisualSnapshotReader) => () => void;

export const HostedHtmlVisualSnapshotCaptureContext = React.createContext<HostedHtmlVisualSnapshotRegistration | null>(null);

export type HostedHtmlVisualSnapshotResponseHandler = (message: unknown) => boolean;

export const HOSTED_HTML_VISUAL_SNAPSHOT_METHOD = 'ui/snapshot/capture';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Correlates the host's on-demand request with one exact admitted document. */
export function createHostedHtmlVisualSnapshotExchange(
    identity: PluginUiHostApiWireIdentityV1,
    mountSignal: AbortSignal,
) {
    let nextRequest = 0;
    const pending = new Map<string, (result: HostedHtmlVisualSnapshotResult) => void>();

    const receive: HostedHtmlVisualSnapshotResponseHandler = (message) => {
        if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.id !== 'string') return false;
        const finish = pending.get(message.id);
        if (!finish) return false;

        const result = message.result;
        if (message.error !== undefined || !isRecord(result) || typeof result.html !== 'string'
            || typeof result.unavailablePlaces !== 'number' || !Number.isSafeInteger(result.unavailablePlaces)
            || result.unavailablePlaces < 0) {
            finish({ ok: false, code: 'capture_failed' });
        } else {
            finish({ ok: true, html: result.html, unavailablePlaces: result.unavailablePlaces });
        }
        return true;
    };

    return {
        receive,
        cancel(code: 'frame_unavailable' | 'frame_replaced'): void {
            for (const finish of pending.values()) finish({ ok: false, code });
        },
        request(send: BrowserFrameHostMessageSend, signal?: AbortSignal): Promise<HostedHtmlVisualSnapshotResult> {
            if (mountSignal.aborted) return Promise.resolve({ ok: false, code: 'frame_replaced' });
            if (signal?.aborted) return Promise.resolve({ ok: false, code: 'capture_cancelled' });

            const id = `${identity.mountNonce}:snapshot:${++nextRequest}`;
            return new Promise((resolve) => {
                const finish = (result: HostedHtmlVisualSnapshotResult) => {
                    if (!pending.delete(id)) return;
                    mountSignal.removeEventListener('abort', onRetire);
                    signal?.removeEventListener('abort', onCancel);
                    resolve(result);
                };
                const onRetire = () => finish({ ok: false, code: 'frame_replaced' });
                const onCancel = () => finish({ ok: false, code: 'capture_cancelled' });
                pending.set(id, finish);
                mountSignal.addEventListener('abort', onRetire, { once: true });
                signal?.addEventListener('abort', onCancel, { once: true });
                const onUnavailable = () => finish({ ok: false, code: 'frame_unavailable' });
                try {
                    const delivery = send({ jsonrpc: '2.0', id, method: HOSTED_HTML_VISUAL_SNAPSHOT_METHOD, params: { identity } });
                    if (delivery === false) onUnavailable();
                    else if (delivery) void Promise.resolve(delivery).then((accepted) => {
                        if (!accepted) onUnavailable();
                    }, onUnavailable);
                } catch {
                    onUnavailable();
                }
            });
        },
    };
}
