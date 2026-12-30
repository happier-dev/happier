import type * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';
import type { ShareGrantRowPresentation } from './ShareGrantRow.js';
import type { HappierShareHost } from '../presentation/sharing/ShareGrantRow.js';
import type { HappierShareSheetButtonProps } from '../presentation/sharing/ShareSheet.js';
import type { SharePrincipalPresentation } from './shareGrantModels.js';
import type { SelectionListStep, SelectionListPagination, SelectionListHeightBehavior } from './shareSelectionListTypes.js';

export type ShareSheetTextKey = 'common.add' | 'common.cancel' | 'common.details' | 'common.done' | 'common.error' | 'common.loading' | 'common.noMatches' | 'common.retry' | 'friends.findFriends' | 'homeGovernance.person.you' | 'session.sharing.publicLink' | 'shareSheet.addPlaceholder' | 'shareSheet.allLoaded' | 'shareSheet.browseAll' | 'shareSheet.browseGroups' | 'shareSheet.browsePeople' | 'shareSheet.browseTeams' | 'shareSheet.cantAdd' | 'shareSheet.copyLink' | 'shareSheet.copyLinkFailed' | 'shareSheet.folders.moveOut.gains' | 'shareSheet.footnote' | 'shareSheet.group' | 'shareSheet.invite' | 'shareSheet.linkCopied' | 'shareSheet.membersOnlyLink' | 'shareSheet.noConnectedPeople' | 'shareSheet.owner' | 'shareSheet.remove' | 'shareSheet.searchIncomplete' | 'shareSheet.sendCopy' | 'shareSheet.tabs.link' | 'shareSheet.tabs.people' | 'shareSheet.team' | 'shareSheet.whoHasAccess' | 'shareSheet.whoHasAccessStale' | 'shareSheet.you';
export type ShareSheetListRequest = Readonly<{
    rootStep: SelectionListStep; syncActiveStep?: SelectionListStep;
    onActiveStepChange(step: SelectionListStep): void;
    inputValue: string; onChangeInputValue(query: string): void; onInputFocus(): void;
    selectedOptionId: string | null; onSelect(): void; onRequestClose(): void;
    optionsHostInlineControls: true; selectionMark: 'none'; listAccessibilityLabel: string;
    testID: string; inputTestID: string; autoFocusInputOnWeb: boolean; autoFocusInputOnNative: false;
    surface?: 'none'; bodyFooter?: React.ReactNode; /** Stays in view below the scrolling rows. */ pinnedRow?: React.ReactNode; fillAvailableSpace: boolean;
    maxHeight?: number; heightBehavior: SelectionListHeightBehavior; pagination?: SelectionListPagination;
    /** A tabbed sheet's add field: bordered above the rows, with its Invite beside it. */
    inputPlacement?: 'field'; inputAside?: React.ReactNode;
}>;
export type ShareSheetIconName = 'link' | 'copy' | 'info' | 'image' | 'users' | 'plus' | 'lock' | 'live' | 'eye';
/** App SDK/native bindings; directory acquisition, grants and sharing policy stay with callers. */
export type ShareSheetHost = Readonly<{
    /** `onFooterLayout`: the host hears where the sheet's action bar stands, so what floats at the window's foot stays off it. */
    usePresentation(): Readonly<{ host: HappierShareHost; phone: boolean; writeClipboard(value: string): Promise<boolean>;
        onFooterLayout?: (event: LayoutChangeEvent) => void }>;
    useSharePresentation(): HappierShareHost;
    useGrantRowPresentation(): ShareGrantRowPresentation;
    text(key: ShareSheetTextKey): string;
    suggestions(kind: string): string;
    noMatchingPeople(query: string): string;
    PrincipalVisual: React.ComponentType<Readonly<{ principal: SharePrincipalPresentation; testID: string; size?: number }>>;
    /** `line`: the glyph sits on a line of text (a summary fact), at that line's size rather than a row's leading mark. */
    Icon: React.ComponentType<Readonly<{ name: ShareSheetIconName; size?: 'line' }>>;
    /**
     * The controls in the head of the card that presents the sheet: Copy link as its glyph, and the sheet's rare
     * operations (the level meanings) behind a ⋯ menu.
     */
    HeaderActions: React.ComponentType<Readonly<{
        copyLink?: Readonly<{ label: string; testID: string; onPress(): void }>;
        menu: readonly Readonly<{ id: string; title: string; testID: string; onSelect(): void }>[];
        menuTestID: string;
    }>>;
    SecondaryText: React.ComponentType<Readonly<{ children: React.ReactNode }>>;
    Description: React.ComponentType<Readonly<{ children: React.ReactNode }>>;
    /** The public link's state beside its row; `opens`: the row leads to its own page, so it ends in a chevron. */
    PublicLinkState: React.ComponentType<Readonly<{ stateLabel: string; opens?: boolean }>>;
    /** The sheet's People and Link switch (a tabbed sheet): the host's segmented tab bar. */
    Tabs: React.ComponentType<Readonly<{
        tabs: readonly Readonly<{ key: string; label: string; testID: string; /** A short state after the name, announced with it. */ detail?: string }>[];
        value: string; onChange(key: string): void; accessibilityLabel: string;
    }>>;
    /** A row that opens another surface (Publish to Store), with its glyph, consequence line and chevron. */
    NavigationRow: React.ComponentType<Readonly<{ title: string; subtitle?: string; icon: 'store'; testID: string; onPress(): void }>>;
    Button: React.ComponentType<HappierShareSheetButtonProps & Readonly<{ loading?: boolean }>>;
    List: React.ComponentType<ShareSheetListRequest>;
    ConnectedPeoplePrompt: React.ComponentType<Readonly<{ testID: string; title: string; actionLabel: string }>>;
    copyLinkFailed(): void;
    applicationBaseUrl(): string;
    announce(message: string): void;
    announceRemoval(principal: SharePrincipalPresentation): void;
}>;
