import * as React from 'react';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { TeamCredentialProviderSourceOffersProjection } from '@/hooks/teams/useTeamCredentialProviderSourceOffers';
import { Item } from '@/components/ui/lists/Item';
import type { TeamCredentialSourceCandidatePresentationV1 } from '@/hooks/teams/composeTeamCredentialProviderSourceOffer';
import type { useTeamCredentialSourceNames } from '@/hooks/teams/useTeamCredentialSourceNames';
import {
    SELECTION_LIST_MODAL_CARD_SCROLL,
    SelectionList,
    resolveSelectionListModalHeightBehavior,
    type SelectionListSectionDescriptor,
    type SelectionListStep,
    SELECTION_LIST_MODAL_MAX_HEIGHT,
} from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import { getPreferredLanguage, t } from '@/text';

import { sourceKindLabel } from './teamCredentialPresentation';

/**
 * Choosing which of your own sources to offer a Team.
 *
 * It is one `SelectionList` over the Home's candidate answer, not a second
 * source model: search, virtualization, keyboard movement and the mobile sheet
 * all belong to that owner. Home supplies the pin, Pool size and existing
 * offers in one answer. Bundled declarations supply the Provider purpose.
 *
 * Rows carry no credential value and no "a secret is present" claim: what a
 * source *is* is the whole of what this decision needs.
 */

function PickerContent(props: Readonly<{
    rootStep: SelectionListStep;
    selectedOptionId: string | null;
    accessibilityLabel: string;
    onSelect: (optionId: string) => void;
    onClose: () => void;
}>) {
    return (
        <SelectionList
            testID="team-credential-source-picker"
            rootStep={props.rootStep}
            selectedOptionId={props.selectedOptionId}
            listAccessibilityLabel={props.accessibilityLabel}
            maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
            heightBehavior={resolveSelectionListModalHeightBehavior()}
            keyboardHintsEnabled
            onRequestClose={props.onClose}
            onSelect={(optionId) => {
                props.onClose();
                props.onSelect(optionId);
            }}
        />
    );
}

/**
 * How one candidate reads, and whether it can still be offered.
 *
 * A source this Team already holds stays visible and unselectable rather than
 * disappearing: "you already shared this" is the answer the person is looking
 * for, and removing the row would leave them hunting for a source that is right
 * in front of them.
 */
function candidateSubtitle(row: TeamCredentialSourceCandidatePresentationV1, accountDetail: string | null): string {
    const candidate = row.candidate;
    return [
        sourceKindLabel(candidate.source),
        accountDetail,
        row.providerPurposeLabel ?? null,
        row.providerSourceOffer?.machineDisplayName ?? null,
        candidate.memberCount === null
            ? null
            : t('teams.credentials.create.poolAccounts', { count: candidate.memberCount }),
        candidate.offeredByResourceId === null ? null : t('teams.credentials.create.alreadyShared'),
    ].filter((part): part is string => part !== null).join(' · ');
}

/**
 * A source another credential already offers is taken. The credential being
 * edited is the exception: its own offer is the source its draft started from,
 * so it must stay pickable or choosing a replacement would be irreversible.
 */
function candidateSelectable(
    row: TeamCredentialSourceCandidatePresentationV1,
    reselectableResourceId: string | null,
): boolean {
    return row.candidate.offeredByResourceId === null
        || row.candidate.offeredByResourceId === reselectableResourceId;
}

export function TeamCredentialSourceMachinePicker({ offers, disabled }: Readonly<{
    offers: TeamCredentialProviderSourceOffersProjection;
    disabled: boolean;
}>) {
    const [open, setOpen] = React.useState(false);
    if (offers.machines.length < 2) return null;
    return (
        <DropdownMenu
            testID="team-credential-source-machine"
            open={open}
            onOpenChange={setOpen}
            variant="selectable"
            items={offers.machines.map(row => ({
                id: row.target.machineId,
                title: row.displayName,
                disabled: !row.online,
            }))}
            selectedId={offers.selectedMachine?.target.machineId ?? null}
            onSelect={offers.selectMachine}
            itemTrigger={{
                title: t('settingsProvidersCollection.gateway.computerTitle'),
                itemProps: { disabled },
            }}
        />
    );
}

export const TeamCredentialSourcePicker = React.memo(function TeamCredentialSourcePicker(props: Readonly<{
    candidates: readonly TeamCredentialSourceCandidatePresentationV1[];
    nameOf: ReturnType<typeof useTeamCredentialSourceNames>;
    /** The credential being edited, whose own offer stays selectable. */
    reselectableResourceId?: string | null;
    selected: TeamCredentialSourceCandidatePresentationV1 | null;
    disabled: boolean;
    /** Truthful state for a chooser that cannot offer anything right now. */
    unavailableReason: string | null;
    onSelect: (candidate: TeamCredentialSourceCandidatePresentationV1) => void;
}>) {
    const { candidates, nameOf, selected, disabled, unavailableReason, onSelect } = props;
    const reselectableResourceId = props.reselectableResourceId ?? null;
    const modalIdRef = React.useRef<string | null>(null);
    const locale = getPreferredLanguage();

    const rootStep = React.useMemo<SelectionListStep>(() => {
        const sections: SelectionListSectionDescriptor[] = [{
            kind: 'static',
            id: 'sources',
            // SelectionList owns search and virtualizes past its own threshold;
            // this chooser keeps no second limit of its own.
            options: candidates.map((row) => {
                const { label, detail } = nameOf(row);
                const subtitle = candidateSubtitle(row, detail);
                return {
                    id: row.selectionId,
                    testID: `team-credential-source:${row.selectionId}`,
                    label,
                    subtitle,
                    accessibilityLabel: [label, subtitle].join(', '),
                    disabled: !candidateSelectable(row, reselectableResourceId),
                };
            }),
        }];
        return {
            id: 'team-credential-sources',
            inputPlaceholder: t('common.search'),
            emptyStateLabel: t('teams.credentials.create.sourceEmpty'),
            sections,
        };
    }, [candidates, locale, nameOf, reselectableResourceId]);

    const close = React.useCallback(() => {
        if (!modalIdRef.current) return;
        Modal.hide(modalIdRef.current);
        modalIdRef.current = null;
    }, []);

    const open = React.useCallback(() => {
        if (disabled) return;
        close();
        modalIdRef.current = Modal.show({
            component: PickerContent,
            props: {
                rootStep,
                selectedOptionId: selected?.selectionId ?? null,
                accessibilityLabel: t('teams.credentials.detail.sourceLabel'),
                onSelect: (optionId: string) => {
                    const candidate = candidates.find((entry) => entry.selectionId === optionId);
                    if (candidate && candidateSelectable(candidate, reselectableResourceId)) onSelect(candidate);
                },
            },
            chrome: {
                kind: 'card',
                title: t('teams.credentials.detail.sourceLabel'),
                testID: 'team-credential-source-picker:modal',
                ...SELECTION_LIST_MODAL_CARD_SCROLL,
            },
            closeOnBackdrop: true,
        });
    }, [candidates, close, disabled, locale, onSelect, reselectableResourceId, rootStep, selected]);

    // The create route can stay mounted behind another Settings destination
    // while this picker remains portaled; unmount closes it with the screen.
    React.useEffect(() => close, [close]);

    const selectedName = selected ? nameOf(selected) : null;
    const selectedLabel = selectedName?.label ?? unavailableReason ?? t('teams.credentials.create.sourceChoose');
    return (
        <Item
            testID="team-credential-create-source"
            title={t('teams.credentials.detail.sourceLabel')}
            detail={selectedLabel}
            subtitle={selected && selectedName ? candidateSubtitle(selected, selectedName.detail) : undefined}
            accessibilityLabel={[
                t('teams.credentials.detail.sourceLabel'),
                selectedLabel,
            ].join(', ')}
            disabled={disabled || unavailableReason !== null}
            onPress={open}
        />
    );
});
