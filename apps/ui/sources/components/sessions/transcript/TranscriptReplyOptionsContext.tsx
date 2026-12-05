import * as React from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

import { splitMarkdownRenderSegments } from '@/components/markdown/rendering/splitMarkdownRenderSegments';
import { storage } from '@/sync/domains/state/storage';
import { useTranscriptRowLayoutMutation } from './measurement/TranscriptRowLayoutMutationContext';

type Dismissal = 'hidden' | 'recorded';

function createReplyOptionsStore(sessionId: string) {
    return createStore<{
        dismissals: ReadonlyMap<string, Dismissal>;
        dismiss: (messageId: string) => void;
    }>((set) => ({
        dismissals: new Map(),
        dismiss: (messageId) => {
            const transcript = storage.getState().sessionMessages[sessionId];
            set((state) => {
                const dismissals = new Map(state.dismissals);
                for (const id of transcript?.messageIdsOldestFirst ?? []) {
                    const message = transcript?.messagesById[id];
                    if (dismissals.has(id) || message?.kind !== 'agent-text' || !message.text.includes('<option>')) continue;
                    const segments = splitMarkdownRenderSegments({ markdown: message.text, streamingMode: 'static' });
                    if (segments.some((segment) => segment.type === 'special-block'
                        && segment.blocks.some((block) => block.type === 'options'))) {
                        dismissals.set(id, 'hidden');
                    }
                }
                dismissals.set(messageId, 'recorded');
                return { dismissals };
            });
        },
    }));
}

const ReplyOptionsContext = React.createContext<ReturnType<typeof createReplyOptionsStore> | null>(null);
const emptyStore = createReplyOptionsStore('');

export function TranscriptReplyOptionsProvider({ sessionId, children }: React.PropsWithChildren<{ sessionId: string }>) {
    const store = React.useMemo(() => createReplyOptionsStore(sessionId), [sessionId]);
    return <ReplyOptionsContext.Provider value={store}>{children}</ReplyOptionsContext.Provider>;
}

export function useTranscriptReplyOptions(sessionId: string, messageId: string) {
    const store = React.useContext(ReplyOptionsContext);
    const dismissal = useStore(store ?? emptyStore, (state) => state.dismissals.get(messageId));
    const [standaloneDismissal, setStandaloneDismissal] = React.useState<{ sessionId: string; messageId: string }>();
    const notifyLayoutMutation = useTranscriptRowLayoutMutation();
    const dismiss = React.useCallback(() => {
        notifyLayoutMutation({ reason: 'collapse', sourceId: messageId });
        if (store) {
            store.getState().dismiss(messageId);
        } else {
            setStandaloneDismissal({ sessionId, messageId });
        }
    }, [messageId, notifyLayoutMutation, sessionId, store]);
    const standaloneRecorded = standaloneDismissal?.sessionId === sessionId && standaloneDismissal.messageId === messageId;
    return {
        dismissal: standaloneRecorded ? 'recorded' : dismissal,
        dismiss,
    };
}
