import { admitBase64ImageAttachmentDraft } from '@/components/sessions/attachments/attachmentDraftAdmission';
import { readAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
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
    let operationRef: number | undefined;
    let lastPublishedOperation: number | undefined;
    let latest: NativeCaptureSnapshot | undefined;
    let finish!: (snapshot: NativeCaptureSnapshot) => void;
    const finished = new Promise<NativeCaptureSnapshot>(resolve => { finish = resolve; });
    const consume = (snapshot: NativeCaptureSnapshot) => {
        latest = snapshot;
        if ('operationRef' in snapshot) lastPublishedOperation = snapshot.operationRef;
        if (operationRef !== undefined && lastPublishedOperation === operationRef && isCaptureTerminal(snapshot)) {
            finish(snapshot);
        }
    };
    const cancel = async (id: number) => {
        try {
            const snapshot = await cancelNativeCapture(id);
            // Capture may have finished while the abort was crossing IPC.
            if (snapshot.status === 'completed' && snapshot.operationRef === id) {
                await settleNativeCapture(snapshot.result.captureRef);
            }
        } catch {
            log.log('Could not release capture after the Session handoff was cancelled');
        }
    };
    const cancelled = { status: 'cancelled' } as const;
    const abort = () => {
        if (operationRef !== undefined) void cancel(operationRef);
        finish(cancelled);
    };
    const unsubscribe = await subscribeNativeCapture(consume);
    try {
        if (signal?.aborted) return cancelled;
        signal?.addEventListener('abort', abort, { once: true });
        const starting = startNativeCapture({
            mode: 'still',
            presentCaptureWindow: false,
            onHandoffAdmitted: id => {
                operationRef = id;
                if (signal?.aborted) void cancel(id);
                else if (latest) consume(latest);
            },
        });
        const started = await Promise.race([starting, finished]);
        if (signal?.aborted) return cancelled;
        if (isCaptureTerminal(started) || !('operationRef' in started)) return started;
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
        if (typeof source === 'object') {
            const draft = admitBase64ImageAttachmentDraft({ base64: source.pngBase64, name: source.name,
                maxFileBytes: readAttachmentsUploadConfig().maxFileBytes });
            if (!draft) return failure('attachment_too_large');
            content = { items: [{ kind: 'image', source: draft.source, draft }] };
        } else if (source === 'image') {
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
