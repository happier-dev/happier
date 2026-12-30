export const DISCUSSION_SELECT = {
    id: true,
    ownerAccountId: true,
    encryptionMode: true,
    dataEncryptionKey: true,
    anchorV1: true,
    settingsV1: true,
    roundOutcomeV1: true,
    openCommentCount: true,
    anchorSessionId: true,
    anchorArtifactId: true,
    publicReviewArtifactId: true,
    creationLocalId: true,
    createdByAccountId: true,
    titleContent: true,
    messageSeq: true,
    lastMessageAt: true,
    archivedAt: true,
} as const;

export type DiscussionRow = Readonly<{
    id: string;
    ownerAccountId: string;
    encryptionMode: string;
    dataEncryptionKey: Uint8Array;
    anchorV1: unknown;
    settingsV1: unknown;
    roundOutcomeV1: unknown;
    openCommentCount: number;
    anchorSessionId: string | null;
    anchorArtifactId: string | null;
    publicReviewArtifactId: string | null;
    creationLocalId: string;
    createdByAccountId: string | null;
    titleContent: unknown;
    messageSeq: number;
    lastMessageAt: Date;
    archivedAt: Date | null;
}>;
