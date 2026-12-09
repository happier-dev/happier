import * as React from 'react';
import type { SessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { PopoverAnchor } from '@/components/ui/popover';

import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { t } from '@/text';

import type { TranscriptSendToSessionModalProps } from './TranscriptSendToSessionModal';
import type { SendTranscriptSelectionDestination } from './sendTranscriptSelectionToSession';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';

const LazyTranscriptSendToSessionModalInner = retryableLazy<TranscriptSendToSessionModalProps>(
    () => import('./TranscriptSendToSessionModal').then((module) => ({ default: module.TranscriptSendToSessionModal })),
);

function LazyTranscriptSendToSessionModal(props: TranscriptSendToSessionModalProps): React.ReactElement {
    return React.createElement(
        React.Suspense,
        { fallback: null },
        React.createElement(LazyTranscriptSendToSessionModalInner, props),
    );
}

/**
 * No-invoke selection mode of the incumbent Home-scoped native Session picker: a reference by default,
 * or a destination for Session records (excluding its source, editable Sessions only).
 */
export function presentSessionAddressSelection(serverId: string, anchor?: PopoverAnchor,
    destination?: Extract<TranscriptSendToSessionModalProps, { selectionOnly: true }>['destination'],
    sessionCandidates?: readonly ActionSessionAddressV1[], readPage?: SessionSelectionPageReader) {
    const deferred = createDeferredOnce<SendTranscriptSelectionDestination | null>();
    let modalId = '';
    let closed = false;
    const settle = (selection: SendTranscriptSelectionDestination | null) => {
        if (closed) return;
        closed = true;
        deferred.resolve(selection);
        if (modalId) Modal.hide(modalId);
    };
    const close = () => settle(null);
    modalId = Modal.show({
        component: LazyTranscriptSendToSessionModal,
        props: { selectionOnly: true, sourceServerId: serverId, onResolve: settle, ...(destination ? { destination } : {}),
            ...(sessionCandidates === undefined ? {} : { sessionCandidates }), readPage },
        onRequestClose: close,
        onHostUnmount: close,
        closeOnBackdrop: true,
        chrome: createAnchoredPickerChrome({ title: destination?.title ?? t('sessionGettingStarted.title.selectSession'), anchor }),
    });
    if (!modalId) close();
    else if (closed) Modal.hide(modalId);
    return { result: deferred.promise, close };
}
