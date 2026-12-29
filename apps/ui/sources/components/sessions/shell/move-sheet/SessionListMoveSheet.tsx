import * as React from 'react';
import { resolveHappierDropChooserSections } from '@happier-dev/plugin-ui/presentation';
import type { EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { useEntityDragChooser, type EntityDragDropRuntime, type EntityDropDestination } from '@/components/ui/treeDragDrop';
import { t } from '@/text';
import { Platform } from 'react-native';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { buildSessionFolderSelectionListOption } from '@/components/sessions/organization/sessionFolderSelectionOptions';
import { buildSessionFolderMoveSelectionStep } from '@/components/sessions/organization/SessionFolderSelection';
import { buildSessionSectionMoveMenuItems, readSessionSectionMoveMenuChoice,
    type SessionSectionMoveMenuInput } from '@/components/sessions/organization/sessionSectionMoveMenu';
import { isComposerEntityDropDestination } from '@/components/ui/treeDragDrop/useEntityDragChooser';

export type SessionListFolderMoveChoices = SessionSectionMoveMenuInput & Readonly<{
    targetId?: string;
    readDestination: (entry: EntityDropDestination) => Readonly<{ folderId: string | null }> | null;
    onCreate?: () => void;
}>;

export type SessionListMoveSheetProps = Readonly<{
    sourceLabel: string;
    runtime: EntityDragDropRuntime;
    sourceId: string;
    onComplete?: (outcome: EntityDropOutcomeV1 | null) => void;
    onCancel: () => void;
    composerOnly?: boolean;
    includeDestination?: (destination: Readonly<{ targetId: string; destination?: unknown }>) => boolean;
    folderChoices?: SessionListFolderMoveChoices;
    searchPlaceholder?: string;
}>;

/** The mounted Session source offers every current applicable destination, with its owner's reason. */
export function SessionListMoveSheet(props: SessionListMoveSheetProps): React.ReactElement {
    const targetId = props.folderChoices?.targetId;
    const destinationQuery = React.useMemo(() => targetId ? { targetId, purpose: 'folder-placement' as const } : undefined, [targetId]);
    const chooser = useEntityDragChooser(props.runtime, props.sourceId, undefined, destinationQuery);
    // A phone opens on the places; its keyboard waits for a tap on the search.
    const touchPrimary = useHappierTouchPrimaryPointer(Platform.OS);
    const onOpenChange = chooser.onOpenChange;
    const selectDestination = chooser.select;
    const selecting = React.useRef(false);
    const cancelled = React.useRef(false);
    const onCancel = React.useRef(props.onCancel);
    onCancel.current = props.onCancel;
    const onComplete = React.useRef(props.onComplete);
    onComplete.current = props.onComplete;
    React.useEffect(() => {
        onOpenChange(true);
        const retire = () => {
            const current = props.runtime.getSnapshot();
            if (selecting.current || cancelled.current || current.sourceId === props.sourceId) return;
            cancelled.current = true;
            onCancel.current();
        };
        retire();
        const subscribe = props.runtime.subscribeSource
            ? (listener: () => void) => props.runtime.subscribeSource!(props.sourceId, listener)
            : (props.runtime.subscribePhase ?? props.runtime.subscribe);
        return subscribe(retire);
    }, [onOpenChange, props.runtime, props.sourceId]);
    const availableDestinations = React.useMemo(
        () => props.composerOnly
            ? chooser.destinations.filter(isComposerEntityDropDestination)
            : props.includeDestination
                ? chooser.destinations.filter(props.includeDestination)
                : chooser.destinations,
        [chooser.destinations, props.composerOnly, props.includeDestination],
    );
    const destinationsRef = React.useRef(availableDestinations);
    if (!chooser.pending) destinationsRef.current = availableDestinations;
    const destinations = destinationsRef.current;
    const busy = chooser.pending;
    const folderChoices = props.folderChoices;
    const readFolderDestination = React.useMemo(() => {
        if (!folderChoices) return null;
        const byFolder = new Map<string | null, EntityDropDestination>();
        for (const entry of destinations) {
            const destination = folderChoices.readDestination(entry);
            if (destination) byFolder.set(destination.folderId, entry);
        }
        return (id: string) => {
            const choice = readSessionSectionMoveMenuChoice(id);
            return choice?.kind === 'project' ? byFolder.get(null)
                : choice?.kind === 'section' ? byFolder.get(choice.sectionId) : undefined;
        };
    }, [destinations, folderChoices]);
    const rootStep = React.useMemo<SelectionListStep>(() => {
        if (folderChoices && readFolderDestination) {
            return buildSessionFolderMoveSelectionStep({
                title: t('sessionsList.moveSheetTitle', { item: props.sourceLabel }),
                items: buildSessionSectionMoveMenuItems(folderChoices),
                busy,
                readRefusal: (id) => {
                    if (readSessionSectionMoveMenuChoice(id)?.kind === 'new') return null;
                    const destination = readFolderDestination(id);
                    if (destination?.admission.status === 'allowed') return null;
                    return destination?.admission.reason.message ?? t('common.unavailable');
                },
            });
        }
        const sections = resolveHappierDropChooserSections({
            options: destinations.map((destination, index) => ({
                id: String(index), label: (props.composerOnly ? destination.place : undefined) ?? destination.label ?? (destination.admission.status === 'allowed'
                    ? destination.admission.effect.preview.verb : destination.admission.preview?.verb ?? t('sessionsList.moveSheetDestinations')),
                group: destination.group,
                detail: props.composerOnly ? undefined : destination.place,
                refusedReason: destination.admission.status === 'refused' ? destination.admission.reason.message : null,
            })),
            unavailableTitle: t('entityDragDrop.chooser.unavailable'),
        });
        return {
            id: 'root', title: props.composerOnly ? t('entityDragDrop.composer.mentionInComposer') : t('sessionsList.moveSheetTitle', { item: props.sourceLabel }),
            inputPlaceholder: props.searchPlaceholder ?? t(props.composerOnly ? 'tools.names.search' : 'sessionsList.moveSheetSearchPlaceholder'), emptyStateLabel: t('sessionsList.moveSheetEmpty'),
            sections: sections.map((section, index) => ({ kind: 'static', id: String(index), title: section.title,
                options: section.options.map(option => {
                    const entry = destinations[Number(option.id)];
                    const destination = entry?.destination;
                    return buildSessionFolderSelectionListOption({
                        id: option.id, label: option.label, subtitle: option.detail, disabled: busy || option.disabled,
                        ...(entry?.icon ? { icon: entry.icon } : {}),
                    }, destination && typeof destination === 'object' && 'depth' in destination
                        && typeof destination.depth === 'number' ? destination.depth : undefined);
                }) })),
        };
    }, [busy, destinations, folderChoices, props.composerOnly, props.searchPlaceholder, props.sourceLabel, readFolderDestination]);
    const handleSelect = React.useCallback((id: string) => {
        if (selecting.current) return;
        if (folderChoices?.onCreate && readSessionSectionMoveMenuChoice(id)?.kind === 'new') {
            onOpenChange(false);
            onCancel.current();
            folderChoices.onCreate();
            return;
        }
        const destination = readFolderDestination ? readFolderDestination(id) : destinationsRef.current[Number(id)];
        if (destination?.admission.status !== 'allowed') return;
        selecting.current = true;
        void selectDestination(destination).then(outcome => {
            selecting.current = false;
            onComplete.current?.(outcome);
        });
    }, [folderChoices, onOpenChange, readFolderDestination, selectDestination]);
    const handleRequestClose = React.useCallback(() => {
        onOpenChange(false);
        onCancel.current();
    }, [onOpenChange]);
    return <SelectionList rootStep={rootStep} optionPresentation={folderChoices ? 'menu' : undefined}
        heightBehavior="heldContentHeight"
        autoFocusInputOnWeb={!touchPrimary}
        onSelect={handleSelect}
        onRequestClose={handleRequestClose}
        keyboardHintsEnabled={false} disableTransitions testID="session-list-move-sheet" />;
}
