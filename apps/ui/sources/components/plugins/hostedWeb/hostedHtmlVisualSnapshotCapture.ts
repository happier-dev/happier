import * as React from 'react';
import type { PluginUiHostApiWireIdentityV1 } from '@happier-dev/protocol/plugins/ui';
import type { KeptPageArrangementV1 } from '@happier-dev/protocol/widgets';
import type { CallerHostedHtmlWaitingReason } from '@/components/ui/surfaces/hostedHtml/useSessionCallerHostedHtmlRuntime';
import type { BrowserFrameHostMessageSend } from '@/components/browser/frame/types';

export type HostedHtmlVisualSnapshotFailure =
    | CallerHostedHtmlWaitingReason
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
export const HOSTED_HTML_PAGE_PARTS_METHOD = 'ui/page-parts/arrange';
export const HOSTED_HTML_PAGE_PARTS_CHANGED = 'ui/page-parts/changed';

export type HostedHtmlPagePart = Readonly<{ id: string; label: string; takenOut: boolean }>;
export type HostedHtmlPagePartsBinding = Readonly<{
    arrangement: KeptPageArrangementV1 | null;
    onParts(parts: readonly HostedHtmlPagePart[] | null): void;
}>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Correlates the host's on-demand request with one exact admitted document. */
export function createHostedHtmlVisualSnapshotExchange(
    identity: PluginUiHostApiWireIdentityV1,
    mountSignal: AbortSignal,
) {
    let nextRequest = 0;
    let watch: { id: string; onParts: HostedHtmlPagePartsBinding['onParts'] } | undefined;
    const pending = new Map<string, (result: HostedHtmlVisualSnapshotResult) => void>();

    const receive: HostedHtmlVisualSnapshotResponseHandler = (message) => {
        if (!isRecord(message) || message.jsonrpc !== '2.0') return false;
        const change = message.method === HOSTED_HTML_PAGE_PARTS_CHANGED;
        if (change || (watch && message.id === watch.id)) {
            const params = isRecord(message.params) ? message.params : null;
            if (watch && (!change || params?.watchId === watch.id)) {
                const parts: unknown = change ? params?.parts : message.result;
                if (parts === null || (Array.isArray(parts) && parts.every((part): part is HostedHtmlPagePart =>
                    isRecord(part) && typeof part.id === 'string' && typeof part.label === 'string' && typeof part.takenOut === 'boolean'))) {
                    watch.onParts(parts);
                }
            }
            return true;
        }
        if (typeof message.id !== 'string') return false;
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
            watch = undefined;
        },
        watchParts(send: BrowserFrameHostMessageSend, binding: HostedHtmlPagePartsBinding): () => void {
            const id = `${identity.mountNonce}:parts:${++nextRequest}`;
            watch = { id, onParts: binding.onParts };
            const post = (watching: boolean) => {
                try {
                    const delivery = send({ jsonrpc: '2.0', id, method: HOSTED_HTML_PAGE_PARTS_METHOD,
                        params: { identity, watch: watching, arrangement: binding.arrangement } });
                    if (delivery) void Promise.resolve(delivery).catch(() => undefined);
                } catch {
                    // Frame lifecycle owns availability and retires the subscription.
                }
            };
            post(true);
            return () => {
                if (watch?.id !== id) return;
                watch = undefined;
                if (!mountSignal.aborted) post(false);
            };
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
