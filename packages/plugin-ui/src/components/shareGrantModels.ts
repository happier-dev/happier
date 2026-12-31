import type { ReactNode } from 'react';
import type { PluginCollectionSharing } from '@happier-dev/plugin-sdk/collections';

type PrincipalRefV1 = Parameters<PluginCollectionSharing<never>['setGrant']>[1]['principal'];

/**
 * The one share sheet's vocabulary. Every shareable thing (a session, a workflow, a role, a
 * launch profile) uses the same level vocabulary and principals. The adapter declares its supported
 * subset and what each level means; the sheet carries values and asks its adapter for words.
 */
export type ShareAccessLevel = 'view' | 'comment' | 'edit' | 'admin';
/** The one level order every sheet shows, whatever order an owner or a server returns. */
export const SHARE_ACCESS_LEVEL_ORDER: readonly ShareAccessLevel[] = ['view', 'comment', 'edit', 'admin'];

/** `action`: the one step that resolves the reason (a sign-in it needs), shown beside it instead of Retry or Add. */
export type ShareUiReason = Readonly<{ code: string; message: string; action?: Readonly<{ label: string; onPress: () => void }> }>;
export type ShareUiError = ShareUiReason & Readonly<{ retryable: boolean }>;
/**
 * Inputs for the canonical `Avatar` owner, not a second avatar model. A Team carries its logo here
 * and is drawn with its own mark; Groups carry no profile and are drawn with their kind glyph.
 */
export type ShareAvatarPresentation = Readonly<{ id: string; imageUrl?: string }>;
export type SharePrincipalPresentation = Readonly<{
    ref: PrincipalRefV1;
    key: string;
    /** The directory identity when several independent grants name this principal. */
    directoryKey?: string;
    displayName: string;
    secondaryLabel?: string;
    /** The person looking at the sheet; a tabbed sheet marks them "you" beside the name. */
    viewer?: boolean;
    /** Their handle (`@name`), for the line under the name where the viewer's row would otherwise say "You". */
    handle?: string;
    avatar?: ShareAvatarPresentation;
    accessibilityLabel: string;
}>;
export type ShareLevelControlModel<TLevel extends ShareAccessLevel = ShareAccessLevel> =
    /**
     * `unchosen`: nothing is given until the person picks a level, so `value` is not shown as chosen.
     * `blocked`: offered levels that can't be picked here; each level's `help` says why.
     */
    | Readonly<{ kind: 'editable'; value: TLevel; options: readonly TLevel[]; unchosen?: true; blocked?: readonly TLevel[] }>
    | Readonly<{ kind: 'locked'; value: TLevel; reason: ShareUiReason; unchosen?: true }>;
export type ShareRemovalModel =
    | Readonly<{ kind: 'allowed' }>
    /** `consequences` are the owner's own preview of what this removal breaks; empty when none. */
    | Readonly<{ kind: 'confirming'; consequences: readonly string[] }>
    | Readonly<{ kind: 'blocked'; reason: ShareUiReason }>;
export type ShareOperationModel =
    | Readonly<{ kind: 'idle' | 'saving' | 'removing' }>
    | Readonly<{ kind: 'error'; error: ShareUiError }>;
export type ShareOwnerRowModel = Readonly<{ principal: SharePrincipalPresentation }>;
export type ShareGrantRowModel<TLevel extends ShareAccessLevel = ShareAccessLevel> = Readonly<{
    grant: PrincipalRefV1;
    principal: SharePrincipalPresentation;
    level: ShareLevelControlModel<TLevel>;
    removal: ShareRemovalModel;
    operation: ShareOperationModel;
    /** Chosen, but given only by the host's write: this row never stands under who has access now. */
    upcoming?: true;
}>;
export type ShareCandidateRowModel = Readonly<{
    principal: SharePrincipalPresentation;
    addition: Readonly<{ kind: 'allowed' }> | Readonly<{ kind: 'blocked'; reason: ShareUiReason }>;
    operation: ShareOperationModel;
}>;
export type ShareDirectoryKind = PrincipalRefV1['kind'];
export type ShareDirectorySectionModel = Readonly<{
    kind: ShareDirectoryKind;
    title: string;
    candidates: readonly ShareCandidateRowModel[];
    status: 'idle' | 'loading' | 'refreshing' | 'error';
    /** Whether the directory owner has answered its initial lookup. Fixed lists are already resolved. */
    resolved?: boolean;
    error?: ShareUiError;
    cursor: string | null;
    hasMore: boolean;
    loadingMore: boolean;
    resolverKey?: string;
    /** Same-query result revision for a directory whose resolver reads accumulated pages. */
    refreshKey?: string;
    /** Return the available matches. Report an incomplete answer when an action needs a unique match. */
    resolveCandidates?: (query: string, signal: AbortSignal, reportIncomplete?: () => void) => Promise<readonly ShareCandidateRowModel[]>;
}>;
export type ShareDirectoryModel = Readonly<{ query: string; sections: readonly ShareDirectorySectionModel[] }>;

/** What the sheet renders: who has access now, and who can still be added. */
export type ShareSheetModel<TRow extends ShareGrantRowModel = ShareGrantRowModel> = Readonly<{
    revision: string | number;
    /** Local selections await the host's write; removing one does not yet revoke access. */
    draft?: true;
    /** Whether this viewer may change the roster right now; the adapter decides why not. */
    editable: boolean;
    /** Last-good rows kept while the owner is unreachable; they must not read as current. */
    stale: boolean;
    owner: ShareOwnerRowModel | null;
    grants: readonly TRow[];
    directory: ShareDirectoryModel;
}>;

/** The roster intents every sheet offers; each adapter's controller owns how they are written. */
export type ShareSheetActions<TLevel extends ShareAccessLevel = ShareAccessLevel> = Readonly<{
    setQuery(query: string): void;
    retryDirectory(kind: ShareDirectoryKind): void;
    loadMore(kind: ShareDirectoryKind): void;
    addPrincipal(principal: PrincipalRefV1): void;
    /** Retries the exact mutation this row represents. */
    retryMutation(grant: PrincipalRefV1, rowKey?: string): void;
    setAccessLevel(grant: PrincipalRefV1, level: TLevel, rowKey?: string): void;
    requestRemove(grant: PrincipalRefV1, rowKey?: string): void;
    confirmRemove(grant: PrincipalRefV1, rowKey?: string): void;
    cancelRemove(grant: PrincipalRefV1, rowKey?: string): void;
    explain(reason: ShareUiReason): void;
}>;

export type ShareLevelPresentation = Readonly<{ label: string; help?: string }>;

/** The step a tab is on, drawn as the sheet's primary with Cancel beside it. */
export type ShareSheetCommit = Readonly<{
    label: string;
    testID: string;
    /** What is true until it is pressed ("Nothing is shared yet."). */
    note?: string;
    disabled?: boolean;
    loading?: boolean;
    onPress(): void;
}>;

/** A tab with nothing left to commit says only how things stand ("3 of 50 uses"), beside Done. */
export type ShareSheetFooterStatus = Readonly<{ status: string }>;

/** Rendering context the sheet hands to an adapter's own sections. */
export type ShareSheetSectionContext = Readonly<{
    /** Prefix for every testID this sheet renders (empty for the default host). */
    idPrefix: string;
    editable: boolean;
    directoryKind?: ShareDirectoryKind;
    /**
     * Whether people still to add are listed: always in a compact popover, and once someone starts
     * adding (field focused or a query typed) in an inline sheet. Adapters reveal their own candidates
     * with them so one search adds everyone.
     */
    revealSuggestions?: boolean;
    /**
     * A full sheet's Link tab hands its one commit (Create public link) to the sheet's footer, or withdraws it with
     * null. A link that is already on hands over how it stands instead. Absent, the pane draws its own button.
     */
    publishCommit?: (footer: ShareSheetCommit | ShareSheetFooterStatus | null) => void;
    onExpand(key: string): void;
}>;

export type ShareGrantRowAdapter<TRow extends ShareGrantRowModel = ShareGrantRowModel> = Readonly<{
  namespace: string;
  levels: Readonly<Partial<Record<TRow['level']['value'], ShareLevelPresentation>>>;
  showsLevelLock?: (row: TRow) => boolean;
  renderGrantDetails?: (row: TRow, context: ShareSheetSectionContext) => ReactNode;
  removalLabels?: (row: TRow) => Readonly<{ request: string; confirm: string }> | undefined;
}>;
