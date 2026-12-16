import * as React from 'react';
import { View } from 'react-native';
import { DEFAULT_ACTIONS_SETTINGS_V1 } from '@happier-dev/protocol/account/settings/accountSettings';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { Text } from '@/components/ui/text/Text';
import { ActionSettingsTargetModeControl } from '@/components/settings/actions/ActionSettingsTargetModeControl';
import { buildActionSettingsEntries, type ActionSettingsEntry } from '@/components/settings/actions/buildActionSettingsEntries';
import { groupActionSettingsEntriesByFamily } from '@/components/settings/actions/groupActionSettingsEntriesByFamily';
import { applyActionSettingsTargetControlState, resolveActionSettingsTargetControlState } from '@/components/settings/actions/resolveActionSettingsControlState';
import { t } from '@/text';

import { SelectionList } from '../SelectionList';
import type { SelectionListFilter, SelectionListOption, SelectionListSection, SelectionListStep } from '../_types';

const AVAILABILITY = {
    executionRunsEnabled: true, memorySearchEnabled: true, voiceEnabled: true,
    sessionHandoffEnabled: true, voiceShareDeviceInventory: true,
} as const;

/** The real Settings → Actions projection: the host catalog, its families, and the MCP target of each Action. */
export const ACTION_ENTRIES = buildActionSettingsEntries({ query: '', settings: DEFAULT_ACTIONS_SETTINGS_V1, availability: AVAILABILITY });
export const ACTION_FAMILIES = groupActionSettingsEntriesByFamily(ACTION_ENTRIES);

export const familyTitle = (family: (typeof ACTION_FAMILIES)[number]): string => family.title ?? t(family.titleKey);

const mcpTarget = (entry: ActionSettingsEntry) => entry.targets.find((target) => target.id === 'mcp');
/** An Action the MCP target can hold and whose approval a person may change: the rows with the inline choice. */
export const isGrantable = (entry: ActionSettingsEntry): boolean => {
    const target = mcpTarget(entry);
    if (!target || target.state === 'unavailable') return false;
    const state = resolveActionSettingsTargetControlState({
        settings: DEFAULT_ACTIONS_SETTINGS_V1, actionId: entry.actionId, targetId: 'mcp', target: target.definition,
    });
    return state.kind === 'approval' && state.approvalWaivable;
};

export type ActionPickerDraft = Readonly<{
    selectedIds: ReadonlySet<string>;
    settings: typeof DEFAULT_ACTIONS_SETTINGS_V1;
    query: string;
    onlySelected: boolean;
}>;
export const EMPTY_DRAFT: ActionPickerDraft = {
    selectedIds: new Set(), settings: DEFAULT_ACTIONS_SETTINGS_V1, query: '', onlySelected: false,
};

const DraftContext = React.createContext<Readonly<{
    draft: ActionPickerDraft;
    update: (change: (draft: ActionPickerDraft) => ActionPickerDraft) => void;
}>>({ draft: EMPTY_DRAFT, update: () => {} });

/** The row's own setting, read from the draft by the control itself, so the option never has to be rebuilt. */
function RowControl(props: Readonly<{ entry: ActionSettingsEntry; stacked: boolean }>) {
    const { draft, update } = React.useContext(DraftContext);
    const { entry } = props;
    const target = mcpTarget(entry)!;
    return (
        <ActionSettingsTargetModeControl
            controlState={resolveActionSettingsTargetControlState({
                settings: draft.settings, actionId: entry.actionId, targetId: 'mcp', target: target.definition,
            })}
            accessibilityLabel={entry.title}
            layout={props.stacked ? 'stacked' : 'inline'}
            testIDPrefix={`control:${entry.actionId}`}
            onChange={(value) => update((current) => ({
                ...current,
                settings: applyActionSettingsTargetControlState({
                    settings: current.settings, actionId: entry.actionId, targetId: 'mcp', target: target.definition, value,
                }),
            }))}
        />
    );
}

function buildOption(entry: ActionSettingsEntry, narrow: boolean, onOpenDetails: (id: string) => void): SelectionListOption {
    const details = (
        <IconButton testID={`details:${entry.actionId}`} variant="plain" iconName="caret-right"
            accessibilityLabel={`Details, ${entry.title}`} onPress={() => onOpenDetails(entry.actionId)} />
    );
    return {
        id: entry.actionId,
        label: entry.title,
        subtitle: entry.description ?? undefined,
        searchText: entry.actionId,
        disabled: !isGrantable(entry),
        rightAccessoryOutsidePressable: true,
        rightAccessory: (state) => (narrow || state?.selected !== true ? details : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <RowControl entry={entry} stacked={false} />
                {details}
            </View>
        )),
        ...(narrow ? {
            expandedContentInset: 'text' as const,
            expandedContent: () => (
                <>
                    <RowControl entry={entry} stacked />
                    <Text testID={`result:${entry.actionId}`}>Result: Ask first set by your Account</Text>
                </>
            ),
        } : {}),
    };
}

export type ActionPickerConsumerProps = Readonly<{
    draft: ActionPickerDraft;
    onDraft: (change: (draft: ActionPickerDraft) => ActionPickerDraft) => void;
    narrow?: boolean;
    entriesPerFamily?: number;
    /** Splits each family after this many rows: the rest stand under a subgroup heading, which has no box. */
    subgroupAfter?: number;
    searchable?: boolean;
    maxHeight?: number;
    onOpenDetails?: (id: string) => void;
    onRequestClose?: () => void;
}>;

const noop = () => {};

/** A host of the shared picker, written the way the Connect and Settings → Actions lanes are told to write it. */
export function ActionPickerConsumer(props: ActionPickerConsumerProps) {
    const { draft, onDraft, narrow = false, entriesPerFamily, subgroupAfter = Number.POSITIVE_INFINITY, searchable = true } = props;
    const openDetailsRef = React.useRef(props.onOpenDetails);
    openDetailsRef.current = props.onOpenDetails;
    const families = React.useMemo(() => ACTION_FAMILIES.map((family) => {
        const entries = family.entries.slice(0, entriesPerFamily);
        const eligibleIds = entries.filter(isGrantable).map((entry) => entry.actionId as string);
        return {
            key: family.key,
            title: familyTitle(family),
            eligibleIds,
            options: entries.map((entry) => buildOption(entry, narrow, (id) => openDetailsRef.current?.(id))),
            action: {
                label: 'Select all',
                clearSelectionLabel: `Remove all ${eligibleIds.length}`,
                testID: `select-all:${family.key}`,
                onPress: () => onDraft((current) => {
                    const next = new Set(current.selectedIds);
                    const all = eligibleIds.every((id) => next.has(id));
                    for (const id of eligibleIds) { if (all) next.delete(id); else next.add(id); }
                    return { ...current, selectedIds: next };
                }),
            },
        };
    }), [entriesPerFamily, narrow, onDraft]);
    const rootStep = React.useMemo<SelectionListStep>(() => ({
        id: 'root',
        ...(searchable ? { inputPlaceholder: 'Search by name, description or Action id' } : {}),
        virtualization: 'force',
        sections: families.flatMap((family): Array<SelectionListSection & { kind: 'static' }> => {
            const count = family.eligibleIds.filter((id) => draft.selectedIds.has(id)).length;
            const options = draft.onlySelected ? family.options.filter((option) => draft.selectedIds.has(option.id)) : family.options;
            const rest = options.slice(subgroupAfter);
            return [{
                kind: 'static',
                id: family.key,
                title: family.title,
                description: `${count} of ${family.eligibleIds.length}`,
                action: {
                    ...family.action,
                    selectionState: count === 0 ? 'none' : count === family.eligibleIds.length ? 'all' : 'some',
                },
                options: options.slice(0, subgroupAfter),
            }, ...(rest.length === 0 ? [] : [{
                kind: 'static' as const, id: `${family.key}:rest`, title: `More in ${family.title}`, options: rest,
            }])];
        }),
    }), [draft.onlySelected, draft.selectedIds, families, searchable, subgroupAfter]);
    const filters = React.useMemo<SelectionListFilter[]>(() => [{
        id: 'selected', label: 'Selected', valueLabel: 'Selected', testID: 'filter:selected', selected: draft.onlySelected,
        onToggle: () => onDraft((current) => ({ ...current, onlySelected: !current.onlySelected })),
    }], [draft.onlySelected, onDraft]);
    const context = React.useMemo(() => ({ draft, update: onDraft }), [draft, onDraft]);
    return (
        <DraftContext.Provider value={context}>
            <SelectionList
                testID="picker"
                rootStep={rootStep}
                selection={{ kind: 'multiple', selectedIds: draft.selectedIds }}
                selectionMark="checkbox"
                optionsHostInlineControls
                filters={searchable ? filters : undefined}
                inputValue={draft.query}
                onChangeInputValue={(query) => onDraft((current) => ({ ...current, query }))}
                onSelect={(id) => onDraft((current) => {
                    const next = new Set(current.selectedIds);
                    if (!next.delete(id)) next.add(id);
                    return { ...current, selectedIds: next };
                })}
                onRequestClose={props.onRequestClose ?? noop}
                keyboardHintsEnabled={false}
                disableTransitions
                maxHeight={props.maxHeight}
            />
        </DraftContext.Provider>
    );
}
