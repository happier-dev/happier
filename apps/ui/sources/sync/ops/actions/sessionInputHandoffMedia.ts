import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { SessionInputHandoffStagedMediaV1 } from '@happier-dev/protocol/sessions/messages/runSessionInputHandoffV1';

import { admitComposerDraftItems, type AdmittedComposerDraftItems, type ComposerDraftAppendContent } from '@/components/sessions/composer/admitComposerDraftItems';
import {
    cancelNativeCapture, NativeCaptureError, settleNativeCapture, startNativeCapture, subscribeNativeCapture,
    type NativeCaptureSnapshot,
} from '@/desktop/capture/nativeCapture';
import { log } from '@/log';
import { nativePickFiles } from '@/utils/files/nativePickFiles';
import { prepareCaptureDelivery, readNativeCaptureDelivery, resolveCaptureDelivery } from './screenCaptureActions';

class HandoffMediaReceipt {
    constructor(readonly admission: AdmittedComposerDraftItems) {}
}

export function readSessionInputHandoffMedia(media: SessionInputHandoffStagedMediaV1): AdmittedComposerDraftItems | null {
    return media.receipt instanceof HandoffMediaReceipt ? media.receipt.admission : null;
}

function failure(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

function isCaptureTerminal(snapshot: NativeCaptureSnapshot) {
    return snapshot.status === 'completed' || snapshot.status === 'cancelled'
        || snapshot.status === 'unavailable' || snapshot.status === 'failed';
}

/** The native chooser settles this request. Capture result presentation stays with the Session draft. */
async function chooseWindowCapture(signal?: AbortSignal): Promise<NativeCaptureSnapshot> {
    let activeOperation: number | undefined;
    let latest: NativeCaptureSnapshot | undefined;
    let finish!: (snapshot: NativeCaptureSnapshot) => void;
    const finished = new Promise<NativeCaptureSnapshot>(resolve => { finish = resolve; });
    const consume = (snapshot: NativeCaptureSnapshot) => {
        latest = snapshot;
        if (activeOperation !== undefined && isCaptureTerminal(snapshot)
            && (!('operationRef' in snapshot) || snapshot.operationRef === activeOperation)) finish(snapshot);
    };
    const abort = () => {
        if (activeOperation !== undefined) void cancelNativeCapture(activeOperation).catch(() => undefined);
        finish({ status: 'cancelled' });
    };
    const unsubscribe = await subscribeNativeCapture(consume);
    try {
        if (signal?.aborted) return { status: 'cancelled' };
        signal?.addEventListener('abort', abort, { once: true });
        const started = await startNativeCapture({ mode: 'still', presentCaptureWindow: false });
        if (isCaptureTerminal(started) || !('operationRef' in started)) return started;
        activeOperation = started.operationRef;
        if (signal?.aborted) abort();
        else if (latest) consume(latest);
        return await finished;
    } finally {
        signal?.removeEventListener('abort', abort);
        unsubscribe();
    }
}

export const prepareSessionInputHandoffMedia: NonNullable<ActionExecutorDeps['sessionInputHandoffPrepareMedia']> = async ({ source, context }) => {
    const uiIntent = (context.surface === 'ui' && context.authority === 'present_user')
        || (context.surface === 'plugin' && context.actionCaller?.kind === 'plugin' && context.actionCaller.originSurface === 'ui');
    if (!uiIntent) return failure('operation_unavailable');
    const { signal } = context;
    let captureRef: string | undefined;
    try {
        let content: ComposerDraftAppendContent;
        if (source === 'image') {
            const [selected] = await nativePickFiles({ multiple: false, type: 'image/*' });
            if (!selected) return { kind: 'cancelled' };
            const mimeType = selected.kind === 'web' ? selected.file.type : selected.mimeType;
            if (mimeType && !mimeType.startsWith('image/')) return failure('invalid_media');
            content = { items: [{ kind: 'file', source: selected }] };
        } else {
            const captured = await chooseWindowCapture(signal);
            if (captured.status === 'failed' || captured.status === 'unavailable') return failure(captured.reason);
            if (captured.status !== 'completed') return { kind: 'cancelled' };
            captureRef = captured.result.captureRef;
            const record = await readNativeCaptureDelivery(captureRef, { freshCapture: captured.result });
            if ('ok' in record) return record;
            const delivery = resolveCaptureDelivery(record, context);
            if ('ok' in delivery) return delivery;
            const prepared = await prepareCaptureDelivery(delivery, { signal });
            if ('ok' in prepared) return prepared;
            content = { items: prepared.items, ...(prepared.windowText ? { windowText: prepared.windowText } : {}) };
        }
        if (signal?.aborted) return { kind: 'cancelled' };
        const admitted = admitComposerDraftItems(content);
        if (admitted.status !== 'admitted') return failure(admitted.reason);
        return { receipt: new HandoffMediaReceipt(admitted) };
    } catch (error) {
        if (signal?.aborted) return { kind: 'cancelled' };
        return failure(error instanceof NativeCaptureError ? error.code : 'operation_unavailable');
    } finally {
        if (captureRef) {
            try { await settleNativeCapture(captureRef); }
            catch { log.log('Could not settle capture after preparing the Session draft'); }
        }
    }
};
