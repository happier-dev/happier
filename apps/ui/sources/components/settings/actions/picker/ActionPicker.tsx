import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SelectionList } from '@/components/ui/selectionList/SelectionList';
import { rankOptionsByQuery } from '@/components/ui/selectionList/SelectionListRenderPlan';
import type { SelectionListFilter, SelectionListOption, SelectionListSectionDescriptor, SelectionListStep } from '@/components/ui/selectionList/_types';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t, type TranslationKeyNoParams } from '@/text';

import { ACTION_SETTINGS_FAMILY_TITLE_KEYS, actionIdFamilyTitleKey, resolveActionIdFamilySettingsFamily, type ActionSettingsFamily } from '../actionSettingsFamily';
import type { ActionPickerCatalog, ActionPickerEffect, ActionPickerItem } from './actionPickerCatalog';
import {
    isCoveredByFamily,
    removeActionFamily,
    resolveSelectedActionIds,
    setActionIdsSelected,
    toggleActionId,
    type ActionPickerSelection,
} from './actionPickerSelection';

const ALL_CATEGORIES = 'all';
const FAMILY_ROW_PREFIX = 'family:';
const noop = () => {};

export type ActionPickerProps = Readonly<{
    /** The host's eligible Actions. Keep it stable: the rows are built once from it. */
    catalog: ActionPickerCatalog;
    value: ActionPickerSelection;
    onChange: (next: ActionPickerSelection) => void;
    disabled?: boolean;
    /** The row's answer after the host's other limits ("Ask first"), drawn only by a mounted row. */
    renderResult?: (id: string) => React.ReactNode;
    testID?: string;
}>;

/**
 * The one Action picker (lab mcp-connect-1212 r5 `x-cats`, `x-bulk`): Settings' categories with search, filters and
 * select-all, over a draft the host owns. It writes nothing; the host's Done, Save or Connect does. The host supplies
 * which Actions are eligible and what surrounds the list, and gives it a bounded height to fill.
 */
export const ActionPicker = React.memo(function ActionPicker(props: ActionPickerProps) {
    const { catalog, value, disabled = false, renderResult } = props;
    const testID = props.testID ?? 'action-picker';
    const [query, setQuery] = React.useState('');
    const [category, setCategory] = React.useState<ActionSettingsFamily | null>(null);
    const [effect, setEffect] = React.useState<ActionPickerEffect | null>(null);
    const [onlySelected, setOnlySelected] = React.useState(false);
    const [onlyRisky, setOnlyRisky] = React.useState(false);
    // What the last bulk gesture replaced, until another edit: the one step the person can take back here.
    const [undo, setUndo] = React.useState<ActionPickerSelection | null>(null);

    const change = useEventCallback((next: ActionPickerSelection, before: ActionPickerSelection | null = null) => {
        if (next === value) return;
        setUndo(before);
        props.onChange(next);
    });

    const selectedIds = React.useMemo(() => resolveSelectedActionIds(value, catalog), [catalog, value]);
    const optionsByCategory = useActionOptions({ catalog, families: value.families, disabled, renderResult });

    // Matching never reads the selection, so a toggle keeps every list below it and its rows.
    const matched = React.useMemo(() => catalog.categories.flatMap((group) => {
        if (category !== null && group.category !== category) return [];
        const eligible = (option: SelectionListOption) => {
            const item = catalog.byId.get(option.id)!;
            return (effect === null || item.effect === effect) && (!onlyRisky || item.risky);
        };
        const all = optionsByCategory.get(group.category)!;
        const options = rankOptionsByQuery(effect === null && !onlyRisky ? all : all.filter(eligible), query);
        return options.length > 0 ? [{ category: group.category, options }] : [];
    }), [catalog, category, effect, onlyRisky, optionsByCategory, query]);
    const groups = React.useMemo(() => (onlySelected
        ? matched.flatMap((group) => {
            const options = group.options.filter((option) => selectedIds.has(option.id));
            return options.length > 0 ? [{ ...group, options }] : [];
        })
        : matched), [matched, onlySelected, selectedIds]);

    const narrowed = query.trim().length > 0 || effect !== null || onlyRisky || onlySelected;
    const itemsOf = (options: readonly SelectionListOption[]) => options.map((option) => catalog.byId.get(option.id)!);
    const selectItems = useEventCallback((items: readonly ActionPickerItem[], selected: boolean) => {
        change(setActionIdsSelected(value, items, selected), value);
    });

    const sections = React.useMemo(() => {
        const result: SelectionListSectionDescriptor[] = groups.flatMap((group) => {
            const count = group.options.reduce((total, option) => total + (selectedIds.has(option.id) ? 1 : 0), 0);
            const all = count === group.options.length;
            // A search ranks its matches across the whole category; browsing, smaller headings part a long one.
            const parts = query.trim().length > 0 ? [{ subgroup: null, options: group.options }] : splitBySubgroup(group.options, catalog);
            return parts.map((part, index): SelectionListSectionDescriptor => index > 0 ? {
                kind: 'static',
                id: `${group.category}:${part.subgroup}`,
                title: t(subgroupTitleKey(group.category, part.subgroup!)),
                options: part.options,
            } : {
                kind: 'static',
                id: group.category,
                title: t(ACTION_SETTINGS_FAMILY_TITLE_KEYS[group.category]),
                description: t('actionPicker.countOf', { count, total: group.options.length }),
                options: part.options,
                // Already matched above, by the list's own ranking, so "Select 26 shown" means exactly these rows.
                filterOptions: () => group.options,
                ...(disabled ? {} : { action: {
                    label: narrowed ? t('actionPicker.selectShown', { count: group.options.length }) : t('actionPicker.selectAll'),
                    clearSelectionLabel: t('actionPicker.clear'),
                    testID: `${testID}.select:${group.category}`,
                    selectionState: all ? 'all' as const : count === 0 ? 'none' as const : 'some' as const,
                    onPress: () => selectItems(itemsOf(group.options), !all),
                } }),
            });
        });
        // A stored whole-family grant stands at the top: it is wider than any row below, and can only be removed here.
        const families = value.families.filter((family) => category === null || resolveActionIdFamilySettingsFamily(family) === category);
        if (families.length > 0 && query.trim().length === 0 && effect === null && !onlyRisky) {
            result.unshift({
                kind: 'static',
                id: 'families',
                title: t('actionPicker.wholeGroups'),
                options: families.map((family) => ({
                    id: `${FAMILY_ROW_PREFIX}${family}`,
                    testID: `${testID}.family:${family}`,
                    label: t(actionIdFamilyTitleKey(family)),
                    subtitle: t('actionPicker.wholeGroup'),
                    disabled,
                })),
            });
        }
        // Ids this client doesn't list (a plugin's Action, one from a newer build) stay visible, so they can be removed.
        const unlisted = value.ids.filter((id) => !catalog.byId.has(id));
        if (unlisted.length > 0 && !narrowed && category === null) {
            result.push({
                kind: 'static',
                id: 'unlisted',
                title: t('actionPicker.unlisted'),
                options: unlisted.map((id) => ({ id, testID: `${testID}.unlisted:${id}`, label: id, disabled })),
            });
        }
        return result;
    // `itemsOf` reads only the stable catalog.
    }, [catalog, category, disabled, effect, groups, narrowed, onlyRisky, query, selectItems, selectedIds, testID, value.families, value.ids]);

    const rootStep = React.useMemo<SelectionListStep>(() => ({
        id: 'actions',
        inputPlaceholder: t('actionPicker.search'),
        emptyStateLabel: onlySelected && selectedIds.size === 0 ? t('actionPicker.noneSelected') : t('actionPicker.noMatches'),
        virtualization: 'force',
        sections,
    }), [onlySelected, sections, selectedIds.size]);

    const listSelection = React.useMemo(() => ({
        kind: 'multiple' as const,
        selectedIds: value.families.length === 0 ? selectedIds
            : new Set([...selectedIds, ...value.families.map((family) => `${FAMILY_ROW_PREFIX}${family}`)]),
    }), [selectedIds, value.families]);

    const onSelect = useEventCallback((id: string) => {
        if (disabled) return;
        if (id.startsWith(FAMILY_ROW_PREFIX)) {
            change(removeActionFamily(value, id.slice(FAMILY_ROW_PREFIX.length) as ActionIdFamilyV1), value);
        } else {
            // Removing an id this client doesn't list takes its row away, so that one can be taken back.
            change(toggleActionId(value, id), catalog.byId.has(id) ? null : value);
        }
    });

    const filters = React.useMemo<readonly SelectionListFilter[]>(() => {
        const toggle = (id: string, label: string, selected: boolean, onToggle: () => void, count?: number): SelectionListFilter => ({
            id, label, valueLabel: label, testID: `${testID}.filter:${id}`, selected, active: selected, onToggle,
            ...(count === undefined ? {} : { count: String(count) }),
        });
        return [
            {
                id: 'category',
                label: t('actionPicker.category'),
                testID: `${testID}.filter:category`,
                active: category !== null,
                selectedId: category ?? ALL_CATEGORIES,
                options: [
                    { id: ALL_CATEGORIES, label: t('actionPicker.allCategories') },
                    ...catalog.categories.map((group) => ({ id: group.category, label: t(ACTION_SETTINGS_FAMILY_TITLE_KEYS[group.category]) })),
                ],
                onChange: (id) => setCategory(id === ALL_CATEGORIES ? null : id as ActionSettingsFamily),
            },
            toggle('reads', t('actionPicker.reads'), effect === 'reads', () => setEffect((current) => current === 'reads' ? null : 'reads')),
            toggle('changes', t('actionPicker.changes'), effect === 'changes', () => setEffect((current) => current === 'changes' ? null : 'changes')),
            toggle('risky', t('actionPicker.risky'), onlyRisky, () => setOnlyRisky((current) => !current)),
            toggle('selected', t('actionPicker.selected'), onlySelected, () => setOnlySelected((current) => !current), selectedIds.size),
        ];
    }, [catalog, category, effect, onlyRisky, onlySelected, selectedIds.size, testID]);

    return (
        <View testID={testID} style={styles.fill}>
            {/* With no rows, the state line starts at the same edge as the picker controls. */}
            <HappierBodyEdgeContext.Provider value={sections.length === 0}>
                <SelectionList
                    testID={`${testID}.list`}
                    inputTestID={`${testID}.search`}
                    rootStep={rootStep}
                    selection={listSelection}
                    selectionMark="checkbox"
                    optionsHostInlineControls
                    filters={filters}
                    inputValue={query}
                    onChangeInputValue={setQuery}
                    onSelect={onSelect}
                    onRequestClose={noop}
                    fillAvailableSpace
                    keyboardHintsEnabled={false}
                    listAccessibilityLabel={t('actionPicker.title')}
                />
            </HappierBodyEdgeContext.Provider>
            <ActionPickerSummary
                testID={`${testID}.summary`}
                catalog={catalog}
                selectedIds={selectedIds}
                onUndo={undo === null ? null : () => change(undo)}
            />
        </View>
    );
});

/**
 * A category's rows under its smaller headings. Its first subgroup stands directly under the category's own heading,
 * which carries the count and Select all, so only the later ones draw a heading of their own.
 */
function splitBySubgroup(options: readonly SelectionListOption[], catalog: ActionPickerCatalog) {
    const parts: { subgroup: string | null; options: SelectionListOption[] }[] = [];
    for (const option of options) {
        const { subgroup } = catalog.byId.get(option.id)!;
        const last = parts[parts.length - 1];
        if (last?.subgroup === subgroup) last.options.push(option); else parts.push({ subgroup, options: [option] });
    }
    return parts;
}

type SubgroupTitleKey = Extract<TranslationKeyNoParams, `actionPicker.subgroups.${string}`>;
function subgroupTitleKey(category: ActionSettingsFamily, subgroup: string): SubgroupTitleKey {
    return `actionPicker.subgroups.${category}.${subgroup}` as SubgroupTitleKey;
}

/** Each Action's row. The option is rebuilt only when a whole-family grant starts or stops covering it. */
function useActionOptions(params: Readonly<{
    catalog: ActionPickerCatalog;
    families: readonly ActionIdFamilyV1[];
    disabled: boolean;
    renderResult: ActionPickerProps['renderResult'];
}>): ReadonlyMap<ActionSettingsFamily, readonly SelectionListOption[]> {
    const { catalog, disabled, renderResult } = params;
    // A host may hand over a fresh copy of the same groups on every tick: the rows follow what the list holds, not its identity.
    const familiesKey = params.families.join('\n');
    const families = React.useMemo(() => (familiesKey ? familiesKey.split('\n') : []) as readonly ActionIdFamilyV1[], [familiesKey]);
    return React.useMemo(() => {
        const selection: ActionPickerSelection = { families, ids: [] };
        return new Map(catalog.categories.map((group) => [group.category, group.items.map((item): SelectionListOption => {
            const covered = isCoveredByFamily(selection, item);
            return {
                id: item.id,
                testID: `action-picker.action:${item.id}`,
                label: item.title,
                // Matched and spoken as plain text; the drawn line leads with what running it does.
                subtitle: item.description,
                subtitleContent: () => <ActionPickerRowLine item={item} covered={covered} />,
                searchText: item.id,
                disabled: disabled || covered,
                ...(renderResult ? { rightAccessory: () => renderResult(item.id) } : {}),
            };
        })]));
    }, [catalog, disabled, families, renderResult]);
}

function ActionPickerRowLine(props: Readonly<{ item: ActionPickerItem; covered: boolean }>) {
    const { item } = props;
    return (
        <Text style={styles.line} numberOfLines={1}>
            <Text style={styles.effect}>{t(item.effect === 'reads' ? 'actionPicker.reads' : 'actionPicker.changes')}</Text>
            {item.risky ? <Text style={styles.effect}>{` · ${t('actionPicker.risky')}`}</Text> : null}
            {` · ${props.covered && item.family
                ? t('settingsApiTokens.grant.actions.includedByFamily', { family: t(actionIdFamilyTitleKey(item.family)) })
                : item.description}`}
        </Text>
    );
}

/** What is selected, whatever the search or filters show; after a bulk gesture, what it did, with Undo. */
const ActionPickerSummary = React.memo(function ActionPickerSummary(props: Readonly<{
    testID: string;
    catalog: ActionPickerCatalog;
    selectedIds: ReadonlySet<string>;
    onUndo: (() => void) | null;
}>) {
    const { risky } = React.useMemo(() => {
        let count = 0;
        for (const id of props.selectedIds) if (props.catalog.byId.get(id)?.risky) count += 1;
        return { risky: count };
    }, [props.catalog, props.selectedIds]);
    return (
        <View style={styles.summary} testID={props.testID} accessibilityLiveRegion="polite">
            <Text style={styles.summaryText}>
                {[
                    t('actionPicker.selectedCount', { count: props.selectedIds.size }),
                    risky > 0 ? t('actionPicker.riskyCount', { count: risky }) : null,
                    props.onUndo ? t('actionPicker.laterStayOff') : null,
                ].filter(Boolean).join(' · ')}
            </Text>
            {props.onUndo ? (
                <TextLinkButton testID={`${props.testID}.undo`} presentation="inline" label={t('actionPicker.undo')} onPress={props.onUndo} />
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    fill: { flex: 1, minHeight: 0 },
    line: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    effect: { ...Typography.default('medium'), color: theme.colors.text.primary },
    summary: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s8,
        paddingTop: theme.space.s8,
    },
    summaryText: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
