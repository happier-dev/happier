import type { TranscriptFollowChangeV1, TranscriptOpenedAgentStateV1, TranscriptOpenedSharedMetadataV1 } from '@happier-dev/protocol';

export type FileBackedTranscriptSessionStoreLifecycleState =
    | 'hot_attached'
    | 'warm_detached'
    | 'cold_idle'
    | 'disposed';

export type FileBackedTranscriptPageResult<TItem = unknown> = Readonly<{
    items: readonly TItem[];
    nextCursor: string | null;
    hasMore: boolean;
    tailCursor: string | null;
    truncated: boolean;
}>;

export type FileBackedTranscriptReadAfterResult<TItem = unknown> = Readonly<{
    items: readonly TItem[];
    nextCursor: string | null;
    truncated: boolean;
    projection?: 'openedMessagesV1';
    agentState?: TranscriptOpenedAgentStateV1 | null;
    sharedMetadata?: TranscriptOpenedSharedMetadataV1 | null;
}>;

export type FileBackedTranscriptSubscriptionListener<TItem = unknown> = (event: Readonly<{
    items: readonly TItem[];
    fromCursor?: string | null;
    nextCursor: string | null;
    truncated: boolean;
}>) => void | Promise<void>;

/** The receiving request's existing deadline, kept outside transcript input. */
export type TranscriptReadLifetime = Readonly<{ deadlineAtMs?: number }>;

export interface FileBackedTranscriptSessionStore<TItem = unknown, TActivity = unknown, TPreview = string | null> {
    warm(): Promise<void>;
    dispose(): Promise<void>;
    setLifecycleState(state: FileBackedTranscriptSessionStoreLifecycleState): Promise<void>;
    pageOlder(params?: unknown, lifetime?: TranscriptReadLifetime): Promise<FileBackedTranscriptPageResult<TItem>>;
    readAfter(params?: unknown, lifetime?: TranscriptReadLifetime): Promise<FileBackedTranscriptReadAfterResult<TItem>>;
    getTailCursor(): string | null;
    subscribe(listener?: FileBackedTranscriptSubscriptionListener<TItem>): () => void;
    observeChanges?(listener: (change: TranscriptFollowChangeV1) => void, onError: (error: unknown) => void): Readonly<{
        ready: Promise<void>;
        dispose: () => Promise<void>;
    }>;
    getTitle(): Promise<string | null>;
    getWorkingDirectory(): Promise<string | null>;
    getActivity(): Promise<TActivity | null>;
    getPreview(): Promise<TPreview>;
}
