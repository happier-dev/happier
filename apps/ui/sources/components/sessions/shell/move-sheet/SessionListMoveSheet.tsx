import * as React from 'react';
import { resolveHappierDropChooserSections } from '@happier-dev/plugin-ui/presentation';
import type { EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { useEntityDragChooser, type EntityDragDropRuntime } from '@/components/ui/treeDragDrop';
import { t } from '@/text';
import { buildSessionFolderSelectionListOption } from '@/components/sessions/organization/sessionFolderSelectionOptions';
import { isComposerEntityDropDestination } from '@/components/ui/treeDragDrop/useEntityDragChooser';

export type SessionListMoveSheetProps = Readonly<{
    sourceLabel: string;
    runtime: EntityDragDropRuntime;
    sourceId: string;
    onComplete?: (outcome: EntityDropOutcomeV1 | null) => void;
    onCancel: () => void;
    composerOnly?: boolean;
    includeDestination?: (destination: Readonly<{ targetId: string; destination?: unknown }>) => boolean;
}>;

/** The mounted Session source offers every current applicable destination, with its owner's reason. */
export function SessionListMoveSheet(props: SessionListMoveSheetProps): React.ReactElement {
    const chooser = useEntityDragChooser(props.runtime, props.sourceId);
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
    const destinations = React.useMemo(
        () => props.composerOnly
            ? chooser.destinations.filter(isComposerEntityDropDestination)
            : props.includeDestination
                ? chooser.destinations.filter(props.includeDestination)
                : chooser.destinations,
        [chooser.destinations, props.composerOnly, props.includeDestination],
    );
    const destinationsRef = React.useRef(destinations);
    destinationsRef.current = destinations;
    const rootStep = React.useMemo<SelectionListStep>(() => {
        const sections = resolveHappierDropChooserSections({
            options: destinations.map((destination, index) => ({
                id: String(index), label: destination.label ?? (destination.admission.status === 'allowed'
                    ? destination.admission.effect.preview.verb : destination.admission.preview?.verb ?? t('sessionsList.moveSheetDestinations')),
                group: destination.group,
                refusedReason: destination.admission.status === 'refused' ? destination.admission.reason.message : null,
            })),
            unavailableTitle: t('entityDragDrop.chooser.unavailable'),
        });
        return {
            id: 'root', title: props.composerOnly ? t('entityDragDrop.composer.mentionInComposer') : t('sessionsList.moveSheetTitle', { item: props.sourceLabel }),
            inputPlaceholder: t('sessionsList.moveSheetSearchPlaceholder'), emptyStateLabel: t('sessionsList.moveSheetEmpty'),
            sections: sections.map((section, index) => ({ kind: 'static', id: String(index), title: section.title,
                options: section.options.map(option => {
                    const destination = destinations[Number(option.id)]?.destination;
                    return buildSessionFolderSelectionListOption({
                        id: option.id, label: option.label, subtitle: option.detail, disabled: option.disabled,
                    }, destination && typeof destination === 'object' && 'depth' in destination
                        && typeof destination.depth === 'number' ? destination.depth : undefined);
                }) })),
        };
    }, [destinations, props.composerOnly, props.sourceLabel]);
    const handleSelect = React.useCallback((id: string) => {
        const destination = destinationsRef.current[Number(id)];
        if (destination?.admission.status !== 'allowed') return;
        selecting.current = true;
        void selectDestination(destination).then(outcome => {
            selecting.current = false;
            onComplete.current?.(outcome);
        });
    }, [selectDestination]);
    const handleRequestClose = React.useCallback(() => {
        onOpenChange(false);
        onCancel.current();
    }, [onOpenChange]);
    return <SelectionList rootStep={rootStep}
        onSelect={handleSelect}
        onRequestClose={handleRequestClose}
        keyboardHintsEnabled={false} disableTransitions testID="session-list-move-sheet" />;
}
