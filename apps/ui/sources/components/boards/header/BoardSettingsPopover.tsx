import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { BoardItemRefV1, WorkBoardSectionV1, WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import type { HeaderFoldedChooser } from '@/components/ui/layout/NavigationHeaderActions';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ITEM_ROW_PADDING_HORIZONTAL } from '@/components/ui/lists/itemDensityMetrics';
import { useResolvedItemDensity } from '@/components/ui/lists/useResolvedItemDensity';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import type { ShareSheetAnchor } from '@/components/sharing/presentShareSheet';
import { Modal } from '@/modal';
import { t } from '@/text';
import { describePublicLinkRemoval } from '@/components/artifacts/confirmSelectedRemoval';

import type { BoardCard } from '../model/boardCards';
import type { BoardHomes } from '../model/useBoardContent';
import { BoardSessionFilterControl } from './BoardSessionFilterControl';
import type { WorkBoardUiSaveQueue } from '../model/useWorkBoards';

/**
 * Board settings (lab `boards-B4`), from the header's ⋯: the name; what's on the board — smart sections
 * and the Sessions filter, plus what was added by hand (each removable); the layout; snapping; the pin
 * in the Sessions list (per board, off by default); and Delete board, last.
 */

const POPOVER_WIDTH_PX = 400;
/**
 * Tall enough that every setting down to Delete board shows at once on a desktop window (about 740 px,
 * 800 with the Sessions filter's row), so nothing hides behind an unmarked inner scroll; the popover
 * still shrinks to a shorter window and scrolls there.
 */
const POPOVER_MAX_HEIGHT_PX = 800;
const SECTIONS: readonly WorkBoardSectionV1[] = ['needs_you', 'running', 'my_machines'];

export const BoardSettingsButton = Object.assign(React.memo(function BoardSettingsButton(props: Readonly<{
    board: WorkBoardV1;
    readOnly?: boolean;
    homes: BoardHomes;
    pickedCards: readonly BoardCard[];
    canvasAvailable: boolean;
    dispatch: WorkBoardUiSaveQueue['dispatch'];
    /** Removes a pick with the board's live membership, so an item a section still holds keeps its place. */
    onRemoveItem: (ref: BoardItemRefV1) => void;
    hasOpenPublicLink?: boolean;
    /** Present only for who may delete the Board: its owner. */
    onDeleted?: () => void;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onAddByHand: () => void;
    /** Present only on a Board with a context to digest; the header keeps its lab actions (boards B1–B5, data-views v4). */
    onScheduleDigest?: () => void;
    /** Present only on a Board with widgets. Settles when the file is saved or the person was told why not. */
    onDownloadPdf?: () => Promise<void>;
    /** What making the PDF means for an encrypted Account. */
    pdfNote?: string;
    /** The widgets a pressed Download PDF still waits for; pressing again goes on without them. */
    pdfWaitingFor?: readonly string[];
    /** Present only for who may share the Board; the sheet hangs from the ⋯ it came from. */
    onShare?: (anchor: ShareSheetAnchor) => void;
}>) {
    const anchorRef = React.useRef<View>(null);
    const { onOpenChange } = props;
    const close = React.useCallback(() => onOpenChange(false), [onOpenChange]);
    return (
        <View ref={anchorRef} collapsable={false}>
            <IconButton
                testID="board-header.settings"
                iconName="dots-three"
                variant="plain"
                accessibilityLabel={t('boards.header.settings')}
                tooltip={t('boards.header.settings')}
                // Quieted, never removed: removing the tooltip changes the button's tree and remounts it (focus lost).
                tooltipHidden={props.open}
                onPress={() => onOpenChange(!props.open)}
            />
            {props.open ? (
                <Popover
                    open
                    phonePresentation="sheet"
                    accessibilityLabel={t('boards.settings.title')}
                    anchorRef={anchorRef}
                    autoFocusOnOpen
                    placement="bottom"
                    gap={8}
                    edgePadding={{ horizontal: 8, vertical: 8 }}
                    portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'end' }}
                    maxWidthCap={POPOVER_WIDTH_PX}
                    maxHeightCap={POPOVER_MAX_HEIGHT_PX}
                    onRequestClose={close}
                >
                    {({ maxHeight, maxWidth, presentation }) => (
                        <View testID="board-settings.popover">
                            <FloatingOverlay
                                maxHeight={Math.min(maxHeight, POPOVER_MAX_HEIGHT_PX)}
                                scrollEnabled={false}
                                edgeFades={{ top: true, bottom: true, size: 18 }}
                                surfaceChrome="theme"
                                keyboardShouldPersistTaps="always"
                                containerStyle={{ width: Math.min(maxWidth, POPOVER_WIDTH_PX) }}
                            >
                                <BoardSettingsContent
                                    maxHeight={Math.min(maxHeight, POPOVER_MAX_HEIGHT_PX)}
                                    showTitle={presentation !== 'sheet'}
                                    onRequestClose={close}
                                    board={props.board}
                                    readOnly={props.readOnly === true}
                                    homes={props.homes}
                                    pickedCards={props.pickedCards}
                                    canvasAvailable={props.canvasAvailable}
                                    dispatch={props.dispatch}
                                    onRemoveItem={props.onRemoveItem}
                                    onAddByHand={() => { close(); props.onAddByHand(); }}
                                    onScheduleDigest={props.onScheduleDigest ? () => { close(); props.onScheduleDigest?.(); } : undefined}
                                    onDownloadPdf={props.onDownloadPdf}
                                    pdfNote={props.pdfNote}
                                    pdfWaitingFor={props.pdfWaitingFor}
                                    onShare={props.onShare ? () => { close(); props.onShare?.({ kind: 'view', ref: anchorRef }); } : undefined}
                                    onDelete={props.onDeleted ? async () => {
                                        const confirmed = await Modal.confirm(
                                            t('boards.settings.deleteConfirmTitle'),
                                            describePublicLinkRemoval(t('boards.settings.deleteConfirmBody'), props.hasOpenPublicLink === true),
                                            { confirmText: t('boards.settings.delete'), destructive: true },
                                        );
                                        if (!confirmed) return;
                                        close();
                                        // This exact Action was just confirmed here. Carry that fact to
                                        // canonical policy; explicit Ask-first still owns its approval.
                                        const outcome = await props.dispatch({ kind: 'delete', boardId: props.board.id }, { confirmed: true });
                                        if (outcome.status === 'applied') props.onDeleted?.();
                                    } : undefined}
                                />
                            </FloatingOverlay>
                        </View>
                    )}
                </Popover>
            ) : null}
        </View>
    );
}), {
    // In a phone's "⋯" the settings are one row; this button stays mounted by the bar and opens its own sheet.
    happierHeaderFold: (props: Readonly<{ readOnly?: boolean; onOpenChange: (open: boolean) => void }>): HeaderFoldedChooser<object> => ({
        id: 'board-header.settings',
        testID: 'board-header.settings',
        title: t('boards.header.settings'),
        icon: 'gear',
        disabled: props.readOnly,
        onOpen: () => props.onOpenChange(true),
        controlledOpen: () => ({}),
    }),
});

const BoardSettingsContent = React.memo(function BoardSettingsContent(props: Readonly<{
    maxHeight: number;
    showTitle: boolean;
    onRequestClose: () => void;
    board: WorkBoardV1;
    readOnly: boolean;
    homes: BoardHomes;
    pickedCards: readonly BoardCard[];
    canvasAvailable: boolean;
    dispatch: WorkBoardUiSaveQueue['dispatch'];
    onRemoveItem: (ref: BoardItemRefV1) => void;
    onAddByHand: () => void;
    onScheduleDigest: (() => void) | undefined;
    onDownloadPdf: (() => Promise<void>) | undefined;
    pdfNote: string | undefined;
    pdfWaitingFor: readonly string[] | undefined;
    onShare: (() => void) | undefined;
    onDelete: (() => void) | undefined;
}>) {
    const { board, dispatch, readOnly } = props;
    const [nameDraft, setNameDraft] = React.useState<{ text: string; submitted: boolean } | null>(null);
    const [picksOpen, setManagingPicks] = React.useState(false);
    const managingPicks = !readOnly && picksOpen;
    const [makingPdf, setMakingPdf] = React.useState(false);
    const pdfWaits = makingPdf && (props.pdfWaitingFor?.length ?? 0) > 0;
    const pdfBusy = makingPdf && !pdfWaits;
    // The name field stands in for a row, so it starts where the rows' text does.
    const rowInset = ITEM_ROW_PADDING_HORIZONTAL[useResolvedItemDensity()];
    const commitName = () => {
        if (readOnly || !nameDraft || nameDraft.submitted) return;
        const text = nameDraft.text.trim();
        if (!text || text === board.name) {
            setNameDraft(null);
            return;
        }
        const submitted = { text, submitted: true };
        setNameDraft(submitted);
        void dispatch({ kind: 'update', boardId: board.id, patch: { name: text } }).then(outcome => {
            if (outcome.status === 'applied') setNameDraft(current => current === submitted ? null : current);
        });
    };
    const sections = new Set(board.source.sections ?? []);
    const toggleSection = (section: WorkBoardSectionV1) => dispatch({
        kind: 'update',
        boardId: board.id,
        patch: {
            source: {
                sections: SECTIONS.filter((candidate) => (candidate === section ? !sections.has(candidate) : sections.has(candidate))),
            },
        },
    });
    const toggleFilter = () => dispatch({
        kind: 'update',
        boardId: board.id,
        patch: {
            // "All active sessions" is the default inline filter; null explicitly disables it.
            source: { filter: board.source.filter === undefined ? normalizeSessionListFilterV1() : null },
        },
    });

    const pickedStep: SelectionListStep = {
        id: 'picked',
        title: t('boards.settings.addedByHand'),
        backLabel: t('boards.settings.title'),
        inputPlaceholder: t('common.search'),
        sections: [{ kind: 'static', id: 'picked', options: props.pickedCards.map(card => ({
            id: card.key,
            label: card.title,
            subtitle: t(`boards.kinds.${card.ref.kind}`),
            rightAccessoryOutsidePressable: true,
            rightAccessory: <IconButton testID={`board-settings.remove.${card.key}`} iconName="x"
                variant="plain" accessibilityLabel={t('boards.card.remove')}
                onPress={() => props.onRemoveItem(card.ref)} />,
        })) }],
    };
    const rootStep: SelectionListStep = {
        id: 'settings',
        ...(props.showTitle ? { title: t('boards.settings.title') } : {}),
        ...(managingPicks ? { inputPlaceholder: t('common.search') } : {}),
        autoFocusFirstOption: false,
        // Settings open only with Edit, so read-only here means it was just taken away.
        ...(readOnly ? { emptyStateLabel: t('sessionBoard.mutation.denied') } : {}),
        sections: readOnly ? [] : [{ kind: 'static', id: 'picks', title: t('boards.settings.addedByHand'), options: [{
            id: 'picks',
            label: props.pickedCards.length ? t('boards.meta.items', { count: props.pickedCards.length }) : t('boards.settings.addedByHandNone'),
            subtitle: props.pickedCards.slice(0, 2).map(card => card.title).join(', '),
            disabled: props.pickedCards.length === 0,
            keepChevronWithAccessory: true,
            rightAccessoryOutsidePressable: true,
            rightAccessory: <IconButton testID="board-settings.add" iconName="plus" variant="plain"
                accessibilityLabel={t('boards.settings.add')} onPress={props.onAddByHand} />,
            openStep: pickedStep,
        }] }],
    };
    return (
        <SelectionList
            testID="board-settings.picks"
            rootStep={rootStep}
            optionPresentation={managingPicks ? undefined : 'section'}
            syncActiveStep={readOnly ? rootStep : managingPicks ? pickedStep : undefined}
            onActiveStepChange={step => setManagingPicks(step.id === 'picked')}
            selection={managingPicks ? { kind: 'multiple', selectedIds: new Set(props.pickedCards.map(card => card.key)) } : undefined}
            selectionMark={managingPicks ? 'check' : 'none'}
            onSelect={id => {
                const card = props.pickedCards.find(card => card.key === id);
                if (managingPicks && card) props.onRemoveItem(card.ref);
            }}
            onRequestClose={props.onRequestClose}
            maxHeight={props.maxHeight}
            heightBehavior="content"
            bodyHeader={!managingPicks ? <View style={styles.content}>
            <ItemGroup surface="none">
                <View style={[styles.field, { paddingHorizontal: rowInset }]}>
                    <FieldItem label={t('boards.settings.name')}>
                        <FieldTextInput
                            testID="board-settings.name"
                            value={nameDraft?.text ?? board.name}
                            editable={!readOnly}
                            onChangeText={text => setNameDraft({ text, submitted: false })}
                            accessibilityLabel={t('boards.settings.name')}
                            returnKeyType="done"
                            onSubmitEditing={commitName}
                            onBlur={commitName}
                        />
                    </FieldItem>
                </View>
            </ItemGroup>
            {!readOnly ? <ItemGroup surface="none" title={t('boards.settings.whatsOn')}>
                {SECTIONS.map((section) => (
                    <Item
                        key={section}
                        testID={`board-settings.section.${section}`}
                        title={t(`boards.sections.${section}.title`)}
                        subtitle={t(`boards.sections.${section}.description`)}
                        leftElement={<SelectionCheckGlyph state={sections.has(section) ? 'checked' : 'unchecked'} />}
                        accessibilityRole="checkbox"
                        accessibilityChecked={sections.has(section)}
                        showChevron={false}
                        onPress={() => toggleSection(section)}
                    />
                ))}
                <Item
                    testID="board-settings.section.filter"
                    title={t('boards.sections.filter.title')}
                    subtitle={t('boards.sections.filter.description')}
                    leftElement={<SelectionCheckGlyph state={board.source.filter ? 'checked' : 'unchecked'} />}
                    accessibilityRole="checkbox"
                    accessibilityChecked={board.source.filter !== undefined}
                    showChevron={false}
                    onPress={toggleFilter}
                />
                {board.source.filter ? (
                    <Item
                        testID="board-settings.filter"
                        title={t('boards.settings.whichSessions')}
                        showChevron={false}
                        mode="info"
                        accessoryLayout="adaptive"
                        rightElement={(
                            <BoardSessionFilterControl
                                board={board}
                                filter={board.source.filter}
                                homes={props.homes}
                                dispatch={dispatch}
                            />
                        )}
                    />
                ) : null}
            </ItemGroup> : null}
            </View> : undefined}
            bodyFooter={!readOnly && !managingPicks ? <View style={styles.content}>
            <ItemGroup surface="none">
                {props.canvasAvailable ? (
                    <Item
                        title={t('boards.settings.layout')}
                        subtitle={t('boards.settings.layoutDescription')}
                        showChevron={false}
                        mode="info"
                        accessoryLayout="adaptive"
                        rightElement={(
                            <SegmentedTabBar
                                testIDPrefix="board-settings.layout"
                                accessibilityLabel={t('boards.header.layoutA11y')}
                                segmentSizing="content"
                                tabs={[
                                    { id: 'canvas' as const, label: t('boards.header.canvas') },
                                    { id: 'by_status' as const, label: t('boards.header.byStatus') },
                                ]}
                                activeTabId={board.mode}
                                onSelectTab={(mode) => dispatch({ kind: 'update', boardId: board.id, patch: { mode } })}
                            />
                        )}
                    />
                ) : null}
                <Item
                    testID="board-settings.snap-row"
                    title={t('boards.settings.snap')}
                    showChevron={false}
                    rightElement={(
                        <Switch
                            testID="board-settings.snap"
                            value={board.snap}
                            onValueChange={(snap) => { void dispatch({ kind: 'update', boardId: board.id, patch: { snap } }); }}
                        />
                    )}
                />
                <Item
                    testID="board-settings.pin-row"
                    title={t('boards.settings.pin')}
                    subtitle={t('boards.settings.pinDescription')}
                    showChevron={false}
                    rightElement={(
                        <Switch
                            testID="board-settings.pin"
                            value={board.pinnedInSessions}
                            onValueChange={(pinnedInSessions) => { void dispatch({ kind: 'update', boardId: board.id, patch: { pinnedInSessions } }); }}
                        />
                    )}
                />
            </ItemGroup>
            {props.onShare || props.onScheduleDigest || props.onDownloadPdf ? (
                <ItemGroup surface="none">
                    {props.onShare ? <Item testID="board-settings.share" title={t('common.share')} onPress={props.onShare} /> : null}
                    {props.onScheduleDigest ? <Item
                        testID="board-settings.schedule-digest"
                        title={t('boards.digest.menu')}
                        onPress={props.onScheduleDigest}
                    /> : null}
                    {props.onDownloadPdf ? <Item
                        testID="board-settings.download-pdf"
                        title={t('boards.digest.downloadPdf')}
                        subtitle={pdfWaits ? t('boards.digest.pdfWaiting', { widgets: props.pdfWaitingFor!.join(', ') }) : props.pdfNote}
                        subtitleLines={0}
                        showChevron={false}
                        loading={pdfBusy}
                        disabled={pdfBusy}
                        onPress={() => {
                            // Pressed again while it waits, the first press goes on and closes the menu.
                            const download = props.onDownloadPdf?.();
                            if (makingPdf) return;
                            setMakingPdf(true);
                            void download?.finally(props.onRequestClose);
                        }}
                    /> : null}
                </ItemGroup>
            ) : null}
            {props.onDelete ? <ItemGroup surface="none">
                <Item
                    testID="board-settings.delete"
                    title={t('boards.settings.delete')}
                    destructive
                    showChevron={false}
                    onPress={props.onDelete}
                />
            </ItemGroup> : null}
            </View> : undefined}
        />
    );
});

const styles = StyleSheet.create(() => ({
    content: {
        paddingVertical: 8,
    },
    field: {
        paddingVertical: 8,
    },
}));
