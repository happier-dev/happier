import * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import { TranscriptRowShell } from '@/components/sessions/transcript/ChatListRows';
import type { ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';
import type { TranscriptItemHeightValiditySignature } from '@/components/sessions/transcript/measurement/transcriptItemHeightCache';
import type { TranscriptMeasurementReconciler } from '@/components/sessions/transcript/measurement/transcriptMeasurementReconciler';
import type { TranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import type { Message } from "@happier-dev/session-core/messages";
import type { MessageStoreRef } from '@/sync/domains/state/storage';
import { useTranscriptMessagesByRefs } from '@/components/sessions/transcript/source/appSessionTranscriptSource';

export const TranscriptLiveMessagesRowShell = React.memo(function TranscriptLiveMessagesRowShell(
    props: Readonly<{
        item: ChatTranscriptListItem;
        messageRefs: readonly MessageStoreRef[];
        initialMessages: readonly Message[];
        buildRowShellSignature: (item: ChatTranscriptListItem) => TranscriptItemHeightValiditySignature;
        contentStyle?: StyleProp<ViewStyle>;
        foldBody?: boolean;
        selectionLeadMessageId?: string;
        measurementReconciler: TranscriptMeasurementReconciler;
        onRowLayoutMutation: (params: Readonly<{
            itemId: string;
            mutation: TranscriptRowLayoutMutation;
            rowKind: string;
        }>) => void;
        onRowMeasured: (params: Readonly<{ itemId: string; rowKind: string; heightPx: number }>) => void;
        children: (messages: readonly Message[]) => React.ReactNode;
    }>,
) {
    const subscribedMessages = useTranscriptMessagesByRefs(props.messageRefs);
    const messages = React.useMemo(() => {
        const initialById = new Map(props.initialMessages.map((message) => [message.id, message]));
        return subscribedMessages.flatMap((message, index) => {
            const resolved = message ?? initialById.get(props.messageRefs[index]?.messageId ?? '');
            return resolved ? [resolved] : [];
        });
    }, [props.initialMessages, props.messageRefs, subscribedMessages]);

    return (
        <TranscriptRowShell
            reconciler={props.measurementReconciler}
            itemId={props.item.id}
            onRowLayoutMutation={props.onRowLayoutMutation}
            onRowMeasured={props.onRowMeasured}
            signature={props.buildRowShellSignature(props.item)}
            contentStyle={props.contentStyle}
            foldBody={props.foldBody}
            selectionLeadMessageId={props.selectionLeadMessageId}
        >
            {props.children(messages)}
        </TranscriptRowShell>
    );
});
