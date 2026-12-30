import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { readPressFocusReturnTarget, useInlineLevelFocusReturn } from '@/keyboard/focusReturn';
import { ModalPaneBoundaryView, resolvePaneUnderlayAccessibilityProps } from '@/components/ui/panels/ModalPaneBoundary';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionList } from '@/components/ui/selectionList/SelectionList';
import { rankOptionsByQuery } from '@/components/ui/selectionList/SelectionListRenderPlan';
import type { SelectionListFilter, SelectionListOption, SelectionListSectionDescriptor, SelectionListStep } from '@/components/ui/selectionList/_types';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { useSettingsSelector } from '@/sync/domains/state/storage';
import { t, type TranslationKeyNoParams } from '@/text';

import { ACTION_SETTINGS_FAMILY_TITLE_KEYS, actionIdFamilyTitleKey, resolveActionIdFamilySettingsFamily, type ActionSettingsFamily } from '../actionSettingsFamily';
import type { ActionPickerCatalog, ActionPickerCategory, ActionPickerCategoryId, ActionPickerEffect, ActionPickerItem } from './actionPickerCatalog';
import { ActionPickerDetails } from './ActionPickerDetails';
import { matchesActionSettingsSearchText } from '../buildActionSettingsEntries';
import {
    isCoveredByFamily,
    removeActionFamily,
    resolveSelectedActionIds,
    setActionIdsSelected,
    toggleActionId,
    type ActionPickerMode,
    type ActionPickerSelection,
} from './actionPickerSelection';

const ALL_CATEGORIES = 'all';
/** One Show only choice at a time: what makes an Action worth a second look, or who can run it. */
type ShowOnly = 'risky' | 'ask' | 'off' | 'person' | 'plugins';
const FAMILY_ROW_PREFIX = 'family:';
const RELATED_ROW_PREFIX = 'related:';
const noop = () => {};
const ACTIONS_SETTINGS_KEYS = ['actionsSettingsV1'] as const;
const NO_SETTINGS_KEYS = [] as const;

export type ActionPickerManage = Readonly<{
    onOpen: (id: string) => void;
    /** The row's own control (an enable switch), beside it. Keep it stable: rows read their own state. */
    renderControl: (item: ActionPickerItem) => React.ReactNode;
    /** The page's head, above the search; it scrolls with the rows. */
    head?: React.ReactNode;
}>;

/** A plugin category's mark before its heading (`PluginMark`), from the host that knows the installed package. */
export type ActionPickerCategoryMark = (pluginId: string, title: string) => React.ReactNode;

export type ActionPickerProps = Readonly<{
    /** The host's eligible Actions. Keep it stable: the rows are built once from it. */
    catalog: ActionPickerCatalog;
    value: ActionPickerSelection;
    onChange: (next: ActionPickerSelection) => void;
    disabled?: boolean;
    /**
     * What the host answers for an Action beyond this list ("Account asks you first"): an `ActionPickerFact` on the line
     * under the title, drawn only by a mounted row. Keep it stable.
     */
    renderStatus?: (id: string) => React.ReactNode;
    /**
     * Gives each selected row its Ask first / Allowed choice: what the Action does until the person chooses (`null` when
     * that differs by caller), or `undefined` for one that has no such choice. Keep it stable.
     */
    resolveMode?: (id: string) => ActionPickerMode | null | undefined;
    /** The Account's answer for an Action where this host uses it. Offers the Ask first and Off filters; read only for them. Keep it stable. */
    resultOf?: (id: string, settings: ActionsSettingsV1) => 'off' | 'ask_first' | 'allowed' | null;
    /** An Action's details opened over the list, with the way back to it, or closed (`null`): a host's own Back closes them first. Keep it stable. */
    onDetailsOpen?: (close: (() => void) | null) => void;
    /** The Account's own answers for one Action, drawn in its details. */
    renderAccountAnswers?: (id: string) => React.ReactNode;
    /**
     * Settings → Actions on the Account: the same list with nothing to choose. Each row shows the host's control and opens
     * the Action's own page; the page's head scrolls with the rows, above the search.
     */
    manage?: ActionPickerManage;
    /** Draws each plugin category's mark before its heading. Keep it stable. */
    renderCategoryMark?: ActionPickerCategoryMark;
    /** What happens to Actions added to Happier later: they stay off (a grant, a selected-only profile) or follow the Account. */
    later?: 'stayOff' | 'followAccount';
    testID?: string;
}>;

/**
 * The one Action picker (lab mcp-connect-1212 r5 `x-cats`, `x-bulk`): Settings' categories with search, filters and
 * select-all, over a draft the host owns. It writes nothing; the host's Done, Save or Connect does. The host supplies
 * which Actions are eligible and what surrounds the list, and gives it a bounded height to fill.
 */
export const ActionPicker = React.memo(function ActionPicker(props: ActionPickerProps) {
    const { catalog, value, disabled = false, manage, renderStatus, resolveMode, resultOf } = props;
    const testID = props.testID ?? 'action-picker';
    const [query, setQuery] = React.useState('');
    const [category, setCategory] = React.useState<ActionPickerCategoryId | null>(null);
    const [effect, setEffect] = React.useState<ActionPickerEffect | null>(null);
    const [onlySelected, setOnlySelected] = React.useState(false);
    const [showOnly, setShowOnly] = React.useState<ShowOnly | null>(null);
    const [detailsOf, setDetailsOf] = React.useState<string | null>(null);
    const detailed = detailsOf === null ? null : catalog.byId.get(detailsOf) ?? null;
    const { originRef, attachEntry } = useInlineLevelFocusReturn(detailed !== null);
    const openDetails = useEventCallback((id: string, event: unknown) => {
        originRef.current = readPressFocusReturnTarget(event);
        setDetailsOf(id);
    });
    const { onDetailsOpen } = props;
    const showsDetails = detailed !== null;
    React.useEffect(() => {
        if (!showsDetails || !onDetailsOpen) return undefined;
        onDetailsOpen(() => setDetailsOf(null));
        return () => onDetailsOpen(null);
    }, [onDetailsOpen, showsDetails]);
    // What the last bulk gesture replaced, until another edit: the one step the person can take back here.
    const [undo, setUndo] = React.useState<ActionPickerSelection | null>(null);

    const change = useEventCallback((next: ActionPickerSelection, before: ActionPickerSelection | null = null) => {
        if (next === value) return;
        setUndo(before);
        props.onChange(next);
    });

    const selectedIds = React.useMemo(() => resolveSelectedActionIds(value, catalog), [catalog, value]);
    const choices = useRowChoices(value, (id, mode) => change({ ...value, modes: { ...value.modes, [id]: mode } }));
    const renderAccessory = React.useMemo(() => (manage ? manage.renderControl : resolveMode ? (item: ActionPickerItem) => (
        <ActionPickerRowChoice item={item} choices={choices} resolveMode={resolveMode} disabled={disabled} />
    ) : () => null), [choices, disabled, manage, resolveMode]);
    const optionsByCategory = useActionOptions({ catalog, families: value.families, disabled, renderAccessory, openDetails,
        managed: manage !== undefined, renderStatus });
    if (category !== null && !optionsByCategory.has(category)) setCategory(null);

    // Matching never reads the selection, so a toggle keeps every list below it and its rows. The cheap filters run first,
    // then the search ranks what is left, and only the Account's-answer filters (Ask first, Off) ask the host, on the
    // ranked rows alone.
    const searching = query.trim().length > 0;
    const hasPersonOnly = React.useMemo(() => [...catalog.byId.values()].some((item) => item.personOnly), [catalog]);
    const filtered = React.useMemo(() => catalog.categories.flatMap((group) => {
        if (category !== null && group.category !== category) return [];
        const eligible = (option: SelectionListOption) => {
            const item = catalog.byId.get(option.id)!;
            if (effect !== null && item.effect !== effect) return false;
            // Browsing shows what can be chosen; a search or its own filter also says which Actions only the person can run.
            if (item.personOnly) return showOnly === 'person' || showOnly === null && searching;
            switch (showOnly) {
                case 'risky': return item.risky;
                case 'plugins': return item.category.startsWith('plugin:');
                case 'person': return false;
                default: return true;
            }
        };
        const all = optionsByCategory.get(group.category)!;
        const options = effect === null && showOnly === null && !searching && !hasPersonOnly ? all : all.filter(eligible);
        return options.length > 0 ? [{ group, options }] : [];
    }), [catalog, category, effect, hasPersonOnly, optionsByCategory, searching, showOnly]);
    const ranked = React.useMemo(() => filtered.flatMap(({ group, options }) => {
        const matches = searching ? rankWithEveryWord(options, query, catalog) : options;
        return matches.length > 0 ? [{ category: group.category, title: categoryTitle(group), options: matches }] : [];
    }), [catalog, filtered, query, searching]);
    const answerFilter = showOnly === 'ask' || showOnly === 'off' ? resultOf : undefined;
    const answerSettings = useSettingsSelector(
        settings => answerFilter ? settings.actionsSettingsV1 : null,
        answerFilter ? ACTIONS_SETTINGS_KEYS : NO_SETTINGS_KEYS,
    );
    const matched = React.useMemo(() => {
        if (!answerFilter || answerSettings === null) return ranked;
        const wanted = showOnly === 'ask' ? 'ask_first' : 'off';
        return ranked.flatMap((group) => {
            const options = group.options.filter((option) => answerFilter(option.id, answerSettings) === wanted);
            return options.length > 0 ? [{ ...group, options }] : [];
        });
    }, [answerFilter, answerSettings, ranked, showOnly]);
    const groups = React.useMemo(() => (onlySelected
        ? matched.flatMap((group) => {
            const options = group.options.filter((option) => selectedIds.has(option.id));
            return options.length > 0 ? [{ ...group, options }] : [];
        })
        : matched), [matched, onlySelected, selectedIds]);

    const showRisky = React.useCallback(() => setShowOnly('risky'), []);
    const narrowed = query.trim().length > 0 || effect !== null || showOnly !== null || onlySelected;
    const itemsOf = (options: readonly SelectionListOption[]) => options.map((option) => catalog.byId.get(option.id)!);
    const selectItems = useEventCallback((items: readonly ActionPickerItem[], selected: boolean) => {
        change(setActionIdsSelected(value, items, selected), value);
    });

    // What each category holds and how it parts under its smaller headings, apart from what is selected: a toggle only
    // recounts below.
    const { layout, visibleById } = React.useMemo(() => {
        const visibleById = new Map<string, { category: ActionPickerCategoryId; mutable: boolean }>();
        const layout = groups.map((group) => {
            let eligibleCount = 0;
            const mutable: SelectionListOption[] = [];
            if (!manage) {
                for (const option of group.options) {
                    if (catalog.byId.get(option.id)!.personOnly) continue;
                    eligibleCount += 1;
                    const canChange = !option.disabled;
                    if (canChange) mutable.push(option);
                    visibleById.set(option.id, { category: group.category, mutable: canChange });
                }
            }
            // A search ranks its matches across the whole category; browsing, smaller headings part a long one.
            const parts = searching ? [{ subgroup: null, options: [...group.options] }] : splitBySubgroup(group.options, catalog);
            // A section the Settings owner split out ends with its links to Actions of other categories (Account page only).
            const source = catalog.categories.find((candidate) => candidate.category === group.category);
            if (manage && !narrowed) {
                for (const part of parts) {
                    const meta = part.subgroup === null ? undefined : source?.parts?.[part.subgroup];
                    for (const id of meta?.relatedIds ?? []) {
                        part.options.push({ id: `${RELATED_ROW_PREFIX}${id}`, testID: `${testID}.related:${id}`, label: catalog.byId.get(id)?.title ?? id,
                            ...(meta?.relatedSubtitleKey ? { subtitle: t(meta.relatedSubtitleKey as TranslationKeyNoParams) } : {}) });
                    }
                }
            }
            return { group, eligibleCount, mutable, parts, source };
        });
        return { layout, visibleById };
    }, [catalog, groups, manage, narrowed, searching, testID]);

    const { selectedByCategory, selectedByVisibleCategory, mutableSelectedCount } = React.useMemo(() => {
        const selectedByCategory = new Map<ActionPickerCategoryId, number>();
        const selectedByVisibleCategory = new Map<ActionPickerCategoryId, { total: number; mutable: number }>();
        let mutableSelectedCount = 0;
        if (!manage) {
            for (const id of selectedIds) {
                const item = catalog.byId.get(id);
                if (!item || item.personOnly) continue;
                selectedByCategory.set(item.category, (selectedByCategory.get(item.category) ?? 0) + 1);
                const visible = visibleById.get(id);
                if (visible) {
                    const counts = selectedByVisibleCategory.get(visible.category) ?? { total: 0, mutable: 0 };
                    counts.total += 1;
                    if (visible.mutable) {
                        counts.mutable += 1;
                        mutableSelectedCount += 1;
                    }
                    selectedByVisibleCategory.set(visible.category, counts);
                }
            }
        }
        return { selectedByCategory, selectedByVisibleCategory, mutableSelectedCount };
    }, [catalog, manage, selectedIds, visibleById]);
    const mutableResults = React.useMemo(
        () => layout.length < 2 ? [] : layout.flatMap(({ mutable }) => mutable),
        [layout],
    );
    const allResultsSelected = mutableSelectedCount === mutableResults.length;
    const selectResults = useEventCallback(() => selectItems(itemsOf(mutableResults), !allResultsSelected));

    const sections = React.useMemo(() => {
        const result: SelectionListSectionDescriptor[] = layout.flatMap(({ group, eligibleCount, mutable, parts, source }) => {
            const counts = selectedByVisibleCategory.get(group.category);
            const count = counts?.total ?? 0;
            const mutableCount = counts?.mutable ?? 0;
            const all = mutableCount === mutable.length;
            const partMeta = (subgroup: string | null) => subgroup === null ? undefined : source?.parts?.[subgroup];
            return parts.map((part, index): SelectionListSectionDescriptor => index > 0 ? {
                kind: 'static',
                id: `${group.category}:${part.subgroup}`,
                title: partMeta(part.subgroup) ? t(partMeta(part.subgroup)!.titleKey as TranslationKeyNoParams) : t(subgroupTitleKey(group.category as ActionSettingsFamily, part.subgroup!)),
                ...(partMeta(part.subgroup)?.descriptionKey ? { description: t(partMeta(part.subgroup)!.descriptionKey as TranslationKeyNoParams) } : {}),
                options: part.options,
            } : {
                kind: 'static',
                id: group.category,
                title: partMeta(part.subgroup) ? t(partMeta(part.subgroup)!.titleKey as TranslationKeyNoParams) : group.title,
                ...(source?.pluginId && props.renderCategoryMark ? { titleLeading: () => props.renderCategoryMark!(source.pluginId!, group.title) } : {}),
                description: manage ? partMeta(part.subgroup)?.descriptionKey ? t(partMeta(part.subgroup)!.descriptionKey as TranslationKeyNoParams) : undefined : eligibleCount > 0 ? t('actionPicker.countOf', { count, total: eligibleCount }) : undefined,
                options: part.options,
                // Already matched above, by the list's own ranking, so "Select 26 shown" means exactly these rows.
                filterOptions: () => group.options,
                ...(mutable.length === 0 ? {} : { action: {
                    label: narrowed ? t('actionPicker.selectShown', { count: mutable.length }) : t('actionPicker.selectAll'),
                    clearSelectionLabel: t('actionPicker.clear'),
                    testID: `${testID}.select:${group.category}`,
                    selectionState: all ? 'all' as const : mutableCount === 0 ? 'none' as const : 'some' as const,
                    onPress: () => selectItems(itemsOf(mutable), !all),
                } }),
            });
        });
        // A stored whole-family grant stands at the top: it is wider than any row below, and can only be removed here.
        if (manage) return result;
        const families = value.families.filter((family) => category === null || resolveActionIdFamilySettingsFamily(family) === category);
        if (families.length > 0 && query.trim().length === 0 && effect === null && showOnly === null) {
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
    }, [catalog, props.renderCategoryMark, category, disabled, effect, layout, manage, narrowed, query, selectItems, showOnly, selectedByVisibleCategory, testID, value.families, value.ids]);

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
        if (manage) {
            manage.onOpen(id.startsWith(RELATED_ROW_PREFIX) ? id.slice(RELATED_ROW_PREFIX.length) : id);
            return;
        }
        if (disabled) return;
        if (id.startsWith(FAMILY_ROW_PREFIX)) {
            change(removeActionFamily(value, id.slice(FAMILY_ROW_PREFIX.length) as ActionIdFamilyV1), value);
        } else {
            // Removing an id this client doesn't list takes its row away, so that one can be taken back.
            change(toggleActionId(value, id), catalog.byId.has(id) ? null : value);
        }
    });

    const hasPlugins = React.useMemo(() => catalog.categories.some((group) => group.category.startsWith('plugin:')), [catalog]);
    const eligibleByCategory = React.useMemo(() => new Map(manage ? [] : catalog.categories.map(
        (group) => [group.category, group.items.filter((item) => !item.personOnly).length] as const,
    )), [catalog, manage]);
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
                searchPlaceholder: t('common.search'),
                phonePresentation: 'sheet',
                active: category !== null,
                selectedId: category ?? ALL_CATEGORIES,
                options: [
                    { id: ALL_CATEGORIES, label: t('actionPicker.allCategories') },
                    ...catalog.categories.map((group) => ({
                        id: group.category,
                        label: categoryTitle(group),
                        ...(manage ? {} : { subtitle: t('actionPicker.countOf', {
                            count: selectedByCategory.get(group.category) ?? 0,
                            total: eligibleByCategory.get(group.category) ?? 0,
                        }) }),
                    })),
                ],
                onChange: (id) => setCategory(id === ALL_CATEGORIES ? null : id as ActionPickerCategoryId),
            },
            toggle('reads', t('actionPicker.reads'), effect === 'reads', () => setEffect((current) => current === 'reads' ? null : 'reads')),
            toggle('changes', t('actionPicker.changes'), effect === 'changes', () => setEffect((current) => current === 'changes' ? null : 'changes')),
            {
                id: 'show-only',
                label: t('actionPicker.showOnly'),
                testID: `${testID}.filter:show-only`,
                phonePresentation: 'sheet',
                active: showOnly !== null,
                selectedId: showOnly ?? ALL_CATEGORIES,
                options: [
                    { id: ALL_CATEGORIES, label: t('actionPicker.showAll') },
                    { id: 'risky', label: t('actionPicker.risky') },
                    ...(resultOf ? [{ id: 'ask', label: t('settingsActions.modes.askFirst') }, { id: 'off', label: t('actionPicker.accountOff') }] : []),
                    ...(hasPersonOnly ? [{ id: 'person', label: t('actionPicker.onlyInHappier') }] : []),
                    ...(hasPlugins ? [{ id: 'plugins', label: t('actionPicker.fromPlugins') }] : []),
                ],
                onChange: (id) => setShowOnly(id === ALL_CATEGORIES ? null : id as ShowOnly),
            },
            ...(manage ? [] : [toggle('selected', t('actionPicker.selected'), onlySelected, () => setOnlySelected((current) => !current), selectedIds.size)]),
        ];
    }, [catalog, category, effect, eligibleByCategory, hasPersonOnly, hasPlugins, manage, onlySelected, resultOf, selectedByCategory, selectedIds.size, showOnly, testID]);

    return (
        <View testID={testID} style={styles.fill}>
            {/* The list stays mounted under an Action's details, so its search, filters and place are there on return. */}
            <ModalPaneBoundaryView style={[styles.fill, detailed ? styles.covered : null]}
                {...resolvePaneUnderlayAccessibilityProps(detailed !== null, Platform.OS === 'web')}>
            <HappierBodyEdgeContext.Provider value={sections.length === 0}>
                <SelectionList
                    testID={`${testID}.list`}
                    inputTestID={`${testID}.search`}
                    rootStep={rootStep}
                    selection={manage ? undefined : listSelection}
                    selectionMark={manage ? 'none' : 'checkbox'}
                    {...(manage ? { inputPlacement: 'body' as const, bodyHeader: manage.head } : {})}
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
            {manage ? null : <ActionPickerSummary
                testID={`${testID}.summary`}
                catalog={catalog}
                selectedIds={selectedIds}
                asks={Object.entries(value.modes ?? {}).filter(([id, mode]) => mode === 'ask_first' && selectedIds.has(id)).length}
                later={props.later ?? 'stayOff'}
                onUndo={undo === null ? null : () => change(undo)}
                onShowRisky={showOnly === 'risky' ? null : showRisky}
                selectResults={mutableResults.length > 0 ? {
                    label: allResultsSelected ? t('actionPicker.clear')
                        : narrowed ? t('actionPicker.selectShown', { count: mutableResults.length }) : t('actionPicker.selectAll'),
                    onPress: selectResults,
                } : null}
            />}
            </ModalPaneBoundaryView>
            {detailed ? (
                <ActionPickerDetails testID={`${testID}.details`} item={detailed} category={categoryTitle(catalog.categories.find((group) => group.category === detailed.category)!)}
                    accountAnswers={props.renderAccountAnswers?.(detailed.id)} backRef={attachEntry} onBack={() => setDetailsOf(null)} />
            ) : null}
        </View>
    );
});

/**
 * The list's own ranking for the whole query, then, as Settings → Actions always matched, rows that hold each of its
 * words somewhere ("session title"), after them.
 */
function rankWithEveryWord(options: readonly SelectionListOption[], query: string, catalog: ActionPickerCatalog): readonly SelectionListOption[] {
    const ranked = rankOptionsByQuery(options, query);
    if (!/\s/.test(query.trim())) return ranked;
    const found = new Set(ranked);
    const byWord = options.filter((option) => {
        if (found.has(option)) return false;
        const item = catalog.byId.get(option.id);
        const text = item?.keywords ?? `${option.id} ${item?.title ?? ''} ${item?.description ?? ''}`.toLowerCase();
        return matchesActionSettingsSearchText(text, query);
    });
    return byWord.length === 0 ? ranked : [...ranked, ...byWord];
}

function categoryTitle(group: ActionPickerCategory): string {
    return group.title ?? t(ACTION_SETTINGS_FAMILY_TITLE_KEYS[group.category as ActionSettingsFamily]);
}

type RowChoices = Readonly<{
    /** The row's chosen mode, `unchosen` when selected without one, `null` when not selected. */
    read: (id: string) => ActionPickerMode | 'unchosen' | null;
    subscribe: (listener: () => void) => () => void;
    choose: (id: string, mode: ActionPickerMode) => void;
}>;

/** One row's choice, read by that row alone, so choosing or selecting redraws it and no other row. */
function useRowChoices(value: ActionPickerSelection, choose: RowChoices['choose']): RowChoices {
    // A whole-group grant has one answer for its Actions, so only an Action chosen by itself has its own.
    const ids = React.useMemo(() => new Set(value.ids), [value.ids]);
    const current = React.useRef({ value, ids });
    const [listeners] = React.useState(() => new Set<() => void>());
    React.useLayoutEffect(() => {
        current.current = { value, ids };
        for (const listener of [...listeners]) listener();
    }, [ids, listeners, value]);
    const onChoose = useEventCallback(choose);
    return React.useMemo(() => ({
        read: (id) => current.current.ids.has(id) ? current.current.value.modes?.[id] ?? 'unchosen' : null,
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        choose: onChoose,
    }), [listeners, onChoose]);
}

const ActionPickerRowChoice = React.memo(function ActionPickerRowChoice(props: Readonly<{
    item: ActionPickerItem;
    choices: RowChoices;
    resolveMode: NonNullable<ActionPickerProps['resolveMode']>;
    disabled: boolean;
}>) {
    const { choices, item, resolveMode } = props;
    const read = () => choices.read(item.id);
    const chosen = React.useSyncExternalStore(choices.subscribe, read, read);
    const held = React.useMemo(() => chosen === null ? undefined : resolveMode(item.id), [chosen === null, item.id, resolveMode]);
    if (chosen === null || held === undefined) return null;
    return (
        <SegmentedTabBar
            role="radiogroup"
            compact
            segmentSizing="content"
            accessibilityLabel={item.title}
            testIDPrefix={`action-picker.mode:${item.id}`}
            tabs={[
                { id: 'ask_first' as const, label: t('settingsActions.modes.askFirst') },
                { id: 'allowed' as const, label: t('settingsActions.modes.allowed') },
            ]}
            activeTabId={chosen === 'unchosen' ? held : chosen}
            valueSource={chosen === 'unchosen' ? 'inherited' : 'set'}
            disabled={props.disabled}
            onSelectTab={(mode) => choices.choose(item.id, mode)}
        />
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
    renderAccessory: (item: ActionPickerItem) => React.ReactNode;
    openDetails: (id: string, event: unknown) => void;
    /** Settings → Actions: the row opens the Action's page, so it has no details caret of its own. */
    managed: boolean;
    renderStatus?: (id: string) => React.ReactNode;
}>): ReadonlyMap<ActionPickerCategoryId, readonly SelectionListOption[]> {
    const { catalog, disabled, managed, openDetails, renderAccessory, renderStatus } = params;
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
                // The name says what is being allowed, so it wraps rather than cuts.
                labelLines: 0,
                // Matched and spoken as plain text; the drawn line leads with what running it does.
                subtitle: item.description ?? undefined,
                subtitleContent: () => <ActionPickerRowLine item={item} covered={covered} status={renderStatus?.(item.id)} />,
                searchText: item.keywords ?? item.id,
                disabled: !managed && (disabled || covered || item.personOnly === true),
                rightAccessory: managed ? () => renderAccessory(item) : () => (
                    <View style={styles.row}>
                        {item.personOnly ? null : renderAccessory(item)}
                        <IconButton testID={`action-picker.details:${item.id}`} iconName="caret-right" variant="plain"
                            accessibilityLabel={t('actionPicker.details', { name: item.title })} onPress={(event) => openDetails(item.id, event)} />
                    </View>
                ),
                rightAccessoryOutsidePressable: true,
            };
        })]));
    }, [catalog, disabled, families, managed, openDetails, renderAccessory, renderStatus]);
}

/** One more fact on a row's line, after what running the Action does. */
export function ActionPickerFact(props: Readonly<{ testID?: string; children: string }>) {
    return <Text style={styles.facts}>{' · '}<Text testID={props.testID} style={styles.facts}>{props.children}</Text></Text>;
}

/** What the row says about its Action: its facts, whole at any width and text size, then its description, which may be cut. */
function ActionPickerRowLine(props: Readonly<{ item: ActionPickerItem; covered: boolean; status?: React.ReactNode }>) {
    const { item } = props;
    const description = props.covered && item.family
        ? t('settingsApiTokens.grant.actions.includedByFamily', { family: t(actionIdFamilyTitleKey(item.family)) })
        : item.description;
    return (
        <>
            <Text style={styles.facts}>
                {t(item.effect === 'reads' ? 'actionPicker.reads' : 'actionPicker.changes')}
                {item.risky ? <ActionPickerFact>{t('actionPicker.risky')}</ActionPickerFact> : null}
                {item.someUsesInHappier ? <ActionPickerFact>{t('actionPicker.someUsesInHappier')}</ActionPickerFact> : null}
                {item.personOnly ? <ActionPickerFact>{t('actionPicker.doInHappier')}</ActionPickerFact> : props.status}
            </Text>
            {description ? <Text style={styles.line} numberOfLines={2}>{description}</Text> : null}
        </>
    );
}

/** What is selected, whatever the search or filters show; after a bulk gesture, what it did, with Undo. */
const ActionPickerSummary = React.memo(function ActionPickerSummary(props: Readonly<{
    testID: string;
    catalog: ActionPickerCatalog;
    selectedIds: ReadonlySet<string>;
    /** Selected Actions the person set to Ask first here. */
    asks: number;
    later: 'stayOff' | 'followAccount';
    onUndo: (() => void) | null;
    /** Narrows the list to the risky ones; null once it shows them. */
    onShowRisky: (() => void) | null;
    selectResults: { label: string; onPress: () => void } | null;
}>) {
    const { risky, categories } = React.useMemo(() => {
        let count = 0;
        const seen = new Set<string>();
        for (const id of props.selectedIds) {
            const item = props.catalog.byId.get(id);
            if (item?.risky) count += 1;
            if (item) seen.add(item.category);
        }
        return { risky: count, categories: seen.size };
    }, [props.catalog, props.selectedIds]);
    return (
        <View style={styles.summary} testID={props.testID} accessibilityLiveRegion="polite">
            <Text style={styles.summaryText}>
                {[
                    categories > 1 ? t('actionPicker.selectedInCategories', { count: props.selectedIds.size, categories })
                        : t('actionPicker.selectedCount', { count: props.selectedIds.size }),
                    props.asks > 0 ? t('actionPicker.askCount', { count: props.asks }) : null,
                    risky > 0 ? t('actionPicker.riskyCount', { count: risky }) : null,
                    props.onUndo ? t(props.later === 'stayOff' ? 'actionPicker.laterStayOff' : 'actionPicker.laterFollowAccount') : null,
                ].filter(Boolean).join(' · ')}
            </Text>
            {props.selectResults ? (
                <TextLinkButton testID={`${props.testID}.select-results`} presentation="inline"
                    label={props.selectResults.label} onPress={props.selectResults.onPress} />
            ) : null}
            {risky > 0 && props.onShowRisky ? (
                <TextLinkButton testID={`${props.testID}.show-risky`} presentation="inline" label={t('actionPicker.showRisky')} onPress={props.onShowRisky} />
            ) : null}
            {props.onUndo ? (
                <TextLinkButton testID={`${props.testID}.undo`} presentation="inline" label={t('actionPicker.undo')} onPress={props.onUndo} />
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    fill: { flex: 1, minHeight: 0 },
    covered: { opacity: 0 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    line: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    facts: { ...Typography.variant('meta'), ...Typography.default('medium'), color: theme.colors.text.primary },
    summary: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: theme.space.s8,
        // The list ends a clear step above its count, so its last row never reads as cut against it (lab p150).
        paddingTop: theme.space.s24,
    },
    summaryText: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
