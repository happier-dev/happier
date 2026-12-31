import type { ReactNode } from 'react';
import type { SelectionListSectionDescriptor } from './shareSelectionListTypes.js';
import type { ShareCandidateRowModel, ShareGrantRowModel, ShareLevelPresentation, SharePrincipalPresentation, ShareSheetSectionContext } from './shareGrantModels.js';

export type ShareSheetAdapterSections<TInvocation = unknown> = Readonly<{
    /**
     * Above "Who has access" (for example the viewer's own access). A sheet that leads with one keeps the level
     * meanings and rules behind Details even inline, so they never become a second callout.
     */
    leading?: readonly SelectionListSectionDescriptor<TInvocation>[];
    /** Between "Who has access" and the people still to add. */
    afterAccess?: readonly SelectionListSectionDescriptor<TInvocation>[];
    /** After the people still to add: the adapter's notices and hand-offs. */
    trailing?: readonly SelectionListSectionDescriptor<TInvocation>[];
}>;

/**
 * The meaning of one shareable thing. The sheet owns the layout, adding people or Teams, the
 * level order, "Who has access", Copy link and Send a copy instead; the adapter owns the words and
 * anything only its domain has.
 */
export type ShareSheetAdapter<TRow extends ShareGrantRowModel = ShareGrantRowModel, TInvocation = unknown> = Readonly<{
    /** testID and list-step namespace, for example `session-access` or `document-share`. */
    namespace: string;
    /** The list's accessible name. */
    title: string;
    /** The item's owner explains what sharing this item gives the recipient. */
    description?: string;
    /** The consequence of adding someone, beside Done (full presentation) or closing the popover (compact): words, or words with a link. Draws inside the note's own text. */
    footnote?: ReactNode;
    /** The add field's words when this domain adds more than people and Teams (for example agents). */
    searchPlaceholder?: string;
    /** Only levels the domain actually accepts. The sheet never invents missing levels. */
    levels: Readonly<Partial<Record<TRow['level']['value'], ShareLevelPresentation>>>;
    /** The domain's sharing rules, one sentence each. */
    notes?: readonly string[];
    /** What the rules row names ("How agents join"); the generic Details when the domain names none. */
    helpLabel?: string;
    /** The domain's own rare operations: in the presenting head's menu, or as rows where there is no head. */
    headerMenu?: readonly Readonly<{ id: string; title: string; testID: string; onSelect: () => void }>[];
    /** The in-app route Copy link copies; absent when the thing has no link yet. */
    linkPath?: string;
    /** A live link that lets its reader in: Copy link hands this over instead of the address only members can open. */
    linkUrl?: string;
    /** The common public-link row; each domain supplies its current state and its existing editor. */
    publicLink?: Readonly<{
        label?: string;
        stateLabel: string;
        onOpen?: () => void;
        renderContent?: (context: ShareSheetSectionContext) => ReactNode;
        /**
         * `tab`: the sheet opens on People and Link tabs, and `renderContent` is the Link tab's whole body (a
         * full or compact sheet; an inline sheet keeps the row). Absent, the link is one disclosure row in the roster.
         */
        placement?: 'row' | 'tab';
        /** With `tab`: a short state the Link tab carries at a glance (On), absent when there is nothing to say. */
        tabDetail?: string;
    }>;
    /**
     * `people`: the People composition (a full or compact sheet) — the add field with Invite, the roster without a
     * heading, the adapter's rows, then `summary` and Publish to Store. A `tab` public link implies it and adds the
     * Link tab; a domain with no guest link (a signed-in link only) asks for it here.
     */
    composition?: 'people';
    /**
     * What the people with access get, one short fact each, closing the People tab of a tabbed sheet in place of
     * the leading description. The adapter derives each fact from its own owner; the sheet only draws them.
     */
    summary?: readonly Readonly<{ icon: 'users' | 'info' | 'image' | 'link' | 'lock' | 'live' | 'eye'; text: string }>[];
    /** The domain's own field right above `summary` (a question sent along). */
    summaryLead?: ReactNode;
    /** Hands the person a copy instead of access. */
    sendCopy?: () => void;
    /** Opens the owner's public Store publication review. */
    publishToStore?: Readonly<{ label: string; onOpen: () => void; /** The row's consequence line in a tabbed sheet. */ description?: string }>;
    /** Extra subtitle words for a principal (for example "Responsible"). */
    principalTags?: (principal: SharePrincipalPresentation, row?: TRow) => readonly string[];
    /** Whether the row's level is locked by a policy the person can't change here. */
    showsLevelLock?: (row: TRow) => boolean;
    /** Domain controls inside an expanded grant row. */
    renderGrantDetails?: (row: TRow, context: ShareSheetSectionContext) => ReactNode;
    /** Domain details beneath a candidate whose Add failed. The candidate keeps its recovery control. */
    renderCandidateDetails?: (row: ShareCandidateRowModel, context: ShareSheetSectionContext) => ReactNode;
    /** Domain words for the same two-step row removal (for example leaving one's own share). */
    removalLabels?: (row: TRow) => Readonly<{ request: string; confirm: string }> | undefined;
    sections?: (context: ShareSheetSectionContext) => ShareSheetAdapterSections<TInvocation>;
    /** Safety disclosure needed before adding from a pushed directory, not only the root roster. */
    showLeadingOnDirectorySteps?: boolean;
    /**
     * An inline sheet whose roster is the content (a Discussion's participants, a Machine's Sharing section): its
     * search field is the way to add, so the Browse entries wait until someone starts adding instead of trailing it.
     */
    browseOnlyWhileAdding?: boolean;
    /**
     * A panel that says who is in, where another control invites: the roster under its own heading with each one's part
     * under their name, the domain's rules as one plain line after it, and no field to add with.
     */
    rosterOnly?: Readonly<{ title: string }>;
}>;

/**
 * `compact`: a popover; `full`: a page or sheet that fills its viewport and shows the level
 * meanings; `inline`: embedded in a host's own form, at its natural height, never taking focus.
 */
export type ShareSheetPresentation = 'compact' | 'full' | 'inline';
