import * as React from 'react';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { formatUsageCalendarPeriod } from '@/sync/domains/usage/usageCalendarPresentation';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import { SelectionList } from '@/components/ui/selectionList/SelectionList';
import type { SelectionListFilter, SelectionListStep } from '@/components/ui/selectionList/_types';
import {
  USAGE_PERIODS,
  getUsagePeriodDefinition,
  type UsagePeriod,
} from '@/sync/api/account/usagePeriods';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';
import { isHappierRuntimeUsageSource } from '@/sync/domains/usage/usageLabels';
import type { UsageWidgetPageScope } from './usageWidgetPageContext';
import { isUsageScopeFilterNarrowed, USAGE_SCOPE_FILTER_ALL, USAGE_SOURCES_SHOW_AGENTS, USAGE_SOURCES_SHOW_APPS, type UsageWidgetPageFilter } from './useUsageWidgetPageFilters';
import { useUsageAgentColor } from './usageAccent';
import { UsageAgentMark } from './widgets/usageBodyKit';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { CurrentUiContextCommandInvocation, CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

const COST_BASIS_TITLE = { auto: 'usage.board.page.costBasisAuto', reported: 'usage.board.page.costBasisReported',
    estimated: 'usage.board.page.costBasisEstimated', api_equivalent: 'usage.board.page.factApiEquivalent' } as const;
/** The chip's own word for the basis in force (lab uframe-Rp "API-eq."): the bar keeps one line; the chooser and the
 *  chip's accessible name keep the whole title. */
const COST_BASIS_SHORT = { auto: 'usage.board.page.costBasisShortAuto', reported: 'usage.board.page.costBasisShortReported',
    estimated: 'usage.board.page.costBasisShortEstimated', api_equivalent: 'usage.board.page.basisApiEquivalent' } as const;

/** The metric choice the account Usage page offers: what its widgets draw. */
export function usageTokensCostMetricOptions(): readonly Readonly<{ id: 'tokens' | 'cost'; label: string }>[] {
  return [{ id: 'tokens', label: t('usage.tokens') }, { id: 'cost', label: t('usage.cost') }];
}

/**
 * A usage page's one filter bar (lab `d2filter`): period, then each scope slot the widgets follow, then
 * the shown metric and the cost basis slot. Every control writes its caller's owner (the account page
 * context, or a shared credential's usage read); it reads no usage of its own.
 */
export function UsageFilterBar<M extends string = 'tokens' | 'cost'>(
  props: Readonly<{
    period: UsageQuery['period'];
    timeZoneOffsetMinutes?: number;
    costBasis: UsageWidgetPageScope['costBasis'];
    resolvedCostBasisLabel?: string;
    coverageIncomplete: boolean;
    scopeFilters: readonly UsageWidgetPageFilter[];
    openScopeFilter?: React.Ref<(field: UsageWidgetPageFilter['field']) => void>;
    onSourcesOpenChange?: (open: boolean) => void;
    retryAppEnvironments?: () => void;
    retryingAppEnvironments?: boolean;
    /** Puts every scope back to the page's default; offered beside the chips while one narrows the page. */
    onClearScope?: (callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) => void;
    /** Present while a Session link narrows the account page: its chip's × shows every Session again. */
    onClearSession?: (callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) => void;
    costBasisOptions: readonly UsageWidgetPageScope['costBasis'][];
    /** The usage read that tells which cost bases exist has not answered yet. */
    costBasisPending: boolean;
    onPeriodChange(period: UsagePeriod, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation): ReturnType<CurrentUiContextLocalCommand['invoke']>;
    onCostBasisChange(costBasis: UsageWidgetPageScope['costBasis'], callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation): ReturnType<CurrentUiContextLocalCommand['invoke']>;
    /** The metrics offered, in order; the account page's are `usageTokensCostMetricOptions()`. */
    metricOptions: readonly Readonly<{ id: M; label: string }>[];
    /** The shown metric; `null` when the displayed widgets differ or none is shown. */
    metric: M | null;
    onMetricChange: ((metric: M) => void) | null;
    metricPending?: boolean;
    /** The periods offered, when the page's answer does not cover every one. */
    periods?: readonly UsagePeriod[];
    /** `false` when the page's scope fixes its own period (a Session's usage covers its whole life). */
    showPeriod?: boolean;
    testID: string;
  }>,
) {
  const phone = useDeviceType() === 'phone';
  // Scopes fold into the one Filters chooser only on a phone; a desktop keeps one chip per scope. Tokens/Cost and the
  // cost basis hold the bar's end edge on every view (lab d2views; phone lab p5 "Filters and Tokens/Cost on one line").
  const condensed = phone;
  const periodTabs = React.useMemo(
    () =>
      (props.periods ?? USAGE_PERIODS).map((period) => ({
        id: period,
        label: t(getUsagePeriodDefinition(period).shortTranslationKey),
      })),
    [props.periods],
  );
  const agentColor = useUsageAgentColor();
  const { theme } = useUnistyles();
  // Coverage is said once, as a dot in Sources, while a source the page reads is incomplete.
  const { coverageIncomplete } = props;
  const linkScopeRecovery = props.openScopeFilter !== undefined;
  const [openScopeFilter, setOpenScopeFilter] = React.useState<UsageWidgetPageFilter['field'] | null>(null);
  React.useImperativeHandle(props.openScopeFilter, () => setOpenScopeFilter, []);
  const onScopeFilterOpenChange = React.useCallback((field: UsageWidgetPageFilter['field'], open: boolean) => {
    setOpenScopeFilter(current => open ? field : current === field ? null : current);
  }, []);
  const { onSourcesOpenChange, retryAppEnvironments, retryingAppEnvironments } = props;
  const desktopSourcesOpen = !condensed && openScopeFilter === 'sources';
  React.useEffect(() => {
    if (!desktopSourcesOpen || !onSourcesOpenChange) return;
    onSourcesOpenChange(true);
    return () => onSourcesOpenChange(false);
  }, [desktopSourcesOpen, onSourcesOpenChange]);
  const filters = React.useMemo(
    (): SelectionListFilter[] =>
      props.scopeFilters.map((filter) => {
        const { field, selected, title } = filter;
        const options = filter.options.filter(option => option.section !== 'show');
        const label = (key: string) => options.find(option => option.id === key)?.label ?? key;
        const value = filter.valueLabel ?? (
          selected.length === 0
            // An unnarrowed scope reads "All" (lab d2views, d2filter); a bare count reads as a selection, so the
            // count stays with the menu's "All N" row. Width-neutral, so the row keeps its one line (R135 call 1).
            ? t('usage.board.page.filterAll')
            : selected.length <= 2
              ? selected.map(label).join(', ')
              : t('usage.board.page.filterCount', { count: selected.length }));
        const selectedIds = new Set(selected.length === 0 ? [USAGE_SCOPE_FILTER_ALL] : selected);
        const retryApps = field === 'sources' ? retryAppEnvironments : undefined;
        const resultHint = filter.optionsPending ? t('common.loading') : undefined;
        const choices = options.map(({ agentId, partial, section: _section, ...option }) => ({
              ...option,
              // A source reads by its Agent's mark; one amber dot flags a gap (lab d2filter-SRC).
              ...(field === 'sources' && agentId ? { icon: <UsageAgentMark agentId={agentId} serverId={null} size={16} /> } : {}),
              // Happier's own captures read by the glyph the Sources view gives "Happier sessions" (review 77B V19).
              ...(field === 'sources' && !agentId && isHappierRuntimeUsageSource(option.id)
                ? { icon: <Icon name="chats-circle" size={16} color={theme.colors.text.secondary} /> } : {}),
              ...(field === 'sources' && partial ? { accessory: <View style={collectionListStyles.troubleDot} /> } : {}),
              ...(field === 'agents' && option.id !== USAGE_SCOPE_FILTER_ALL
                ? {
                    icon: (
                      <UsageAgentMark agentId={option.id} serverId={null} size={16} />
                    ),
                    // The same identity hue the Agent's series take on every chart.
                    accessory: (
                      <View style={[styles.swatch, { backgroundColor: agentColor(option.id) }]} />
                    ),
                  }
                : {}),
            }));
        return {
          id: field,
          label: title,
          resultHint,
          showLabel: true,
          valueLabel: value,
          // Your apps narrows the page away from its default Agents, so its chip reads as chosen.
          active: isUsageScopeFilterNarrowed(filter),
          // The gap dot comes and goes with coverage; its slot stays so the chips beside Sources never move.
          ...(field === 'sources' ? { reservePresence: true } : {}),
          ...(field === 'sources' && coverageIncomplete ? { presence: 'attention' as const, presenceLabel: t('usage.board.page.factIncomplete') } : {}),
          ...(field === 'agents' && selected.length === 1
            ? {
                icon: (
                  <UsageAgentMark
                    agentId={selected[0]!}
                    serverId={null}
                    size={14}
                  />
                ),
              }
            : {}),
          options: choices,
          selectedIds,
          onChange: filter.select,
          // Sources with apps opens one chooser: Show (Agents or Your apps, exclusive), then that side's choices (D33).
          ...(filter.shown || retryApps ? { renderPopoverContent: ({ close, maxHeight }: Readonly<{ close: () => void; maxHeight: number }>) => (
            <UsageScopeSections sections={usageFilterSections(filter, choices, selectedIds, filter.select, resultHint)} onRequestClose={close} maxHeight={maxHeight}
              retryAppEnvironments={retryApps} retryingAppEnvironments={retryingAppEnvironments} testID={`${props.testID}.${field}`} />
          ) } : {}),
          ...(linkScopeRecovery ? {
            open: openScopeFilter === field,
            onOpenChange: (open: boolean) => onScopeFilterOpenChange(field, open),
          } : {}),
          testID: `${props.testID}.${field}`,
        };
      }),
    [props.scopeFilters, props.testID, coverageIncomplete, agentColor, theme, linkScopeRecovery, openScopeFilter, onScopeFilterOpenChange, retryAppEnvironments, retryingAppEnvironments],
  );
  // The chip holds its place from the first paint of any view that reads accounting, and opens once there is a choice.
  // Arriving with the answer it added a toolbar line and moved Tokens/Cost under the pointer; leaving on a one-basis
  // answer it moved them again (USAGE-DESIGN-326 D7). A basis the person chose was one of several, so it stays its own
  // choice while the read is outstanding.
  const chosenWhilePending = props.costBasisPending && props.costBasis !== 'auto';
  const costBasisChoices = props.costBasisPending ? (chosenWhilePending ? [props.costBasis] : []) : props.costBasisOptions;
  const costBasisShown = props.costBasisPending || props.costBasisOptions.length > 0;
  const costFilter = React.useMemo(
    (): SelectionListFilter | null =>
      !costBasisShown
        ? null
        : {
            id: 'costBasis',
            label: t('usage.costMode'),
            valueLabel: props.resolvedCostBasisLabel ?? t(COST_BASIS_SHORT[props.costBasis]),
            options: costBasisChoices.map((option) => ({
              id: option,
              label: t(COST_BASIS_TITLE[option]),
            })),
            selectedId: props.costBasis,
            disabled: costBasisChoices.length < 2 && !chosenWhilePending,
            muted: costBasisChoices.length < 2 && !chosenWhilePending,
            onChange: (id: string, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) => {
              return props.onCostBasisChange(id as UsageWidgetPageScope['costBasis'], callerContext, invocation);
            },
            testID: `${props.testID}.costBasis`,
          },
    [props.costBasis, props.resolvedCostBasisLabel, costBasisChoices, costBasisShown, chosenWhilePending, props.onCostBasisChange, props.testID],
  );
  const metricTabs = React.useMemo(
    () => props.metricOptions.map((option) => ({ ...option, disabled: props.metricPending })),
    [props.metricOptions, props.metricPending],
  );
  // A phone keeps the period visible and folds every scope into one Filters chooser with the
  // narrowed count and the coverage dot (lab d2filter P); each scope is a section of the same choices.
  const scopeChooser = React.useMemo(
    (): SelectionListFilter | null =>
      condensed && filters.length > 0
        ? {
            id: 'scope',
            label: t('usage.board.page.filtersLabel'),
            valueLabel: t('usage.board.page.filtersLabel'),
            active: filters.some(filter => filter.active),
            ...(filters.some(filter => filter.active)
              ? { count: String(filters.filter(filter => filter.active).length) }
              : {}),
            reservePresence: true,
            ...(coverageIncomplete ? { presence: 'attention' as const, presenceLabel: t('usage.board.page.factIncomplete') } : {}),
            // One row per scope with its current value, each pushing its own list (phones recompose: destinations are a
            // value and a chevron). Projects never sits below every machine, and the sheet keeps its four rows' height
            // when the lists settle (USAGE-ACCEPT 1121 #19).
            renderPopoverContent: ({ close, maxHeight }) => (
              <UsageScopeSections scopes={props.scopeFilters.map((filter, index) => ({
                id: filter.field, title: filter.title, value: filters[index]?.valueLabel ?? '',
                sections: usageFilterSections(filter, filters[index]?.options ?? [], filters[index]?.selectedIds ?? new Set(),
                  (id, context, invocation) => filters[index]?.onChange?.(id, context, invocation), filters[index]?.resultHint),
              }))}
                onRequestClose={close} maxHeight={maxHeight}
                onSourcesOpenChange={onSourcesOpenChange} retryAppEnvironments={retryAppEnvironments}
                retryingAppEnvironments={retryingAppEnvironments} testID={`${props.testID}.scope`} />
            ),
            ...(linkScopeRecovery ? {
              open: openScopeFilter !== null,
              onOpenChange: (open: boolean) => onScopeFilterOpenChange(openScopeFilter ?? props.scopeFilters[0]!.field, open),
            } : {}),
            testID: `${props.testID}.scope`,
          }
        : null,
    [condensed, filters, props.scopeFilters, onSourcesOpenChange, coverageIncomplete, props.testID, linkScopeRecovery, openScopeFilter, onScopeFilterOpenChange, retryAppEnvironments, retryingAppEnvironments],
  );
  // A phone draws the six periods as one chooser (more than four short options are a select, not a segmented row), so the
  // period, Filters and the basis share one row (USAGE-ACCEPT 1121 #14, lab uframe-Rp). A wide screen keeps the segments.
  const periodChooser = React.useMemo(
    (): SelectionListFilter | null =>
      (phone || props.period.relative === undefined) && props.showPeriod !== false
        ? {
            id: 'period',
            label: t('usage.board.page.periodLabel'),
            valueLabel: periodTabs.find((tab) => tab.id === props.period.relative)?.label
              ?? formatUsageCalendarPeriod({ ...props.period, timeZoneOffsetMinutes: props.timeZoneOffsetMinutes }),
            options: periodTabs,
            selectedId: props.period.relative,
            // The chooser's caller and foreground invocation travel with the choice, as the basis and scopes do.
            onChange: (id: string, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) => {
              return props.onPeriodChange(id as UsagePeriod, callerContext, invocation);
            },
            testID: `${props.testID}.period`,
          }
        : null,
    [phone, props.showPeriod, periodTabs, props.period, props.timeZoneOffsetMinutes, props.onPeriodChange, props.testID],
  );
  // One press puts every scope back (lab d2filter-ON): it stands after the chips it clears, only while one narrows the
  // page. A phone's Filters sheet keeps each scope's All row instead.
  const narrowed = filters.some(filter => filter.active);
  const { onClearScope } = props;
  const clearFilter = React.useMemo(
    (): SelectionListFilter | null => condensed || !narrowed || !onClearScope ? null : {
      id: 'clear',
      label: t('usage.board.page.clearFiltersLabel'),
      valueLabel: t('usage.board.page.clearFilters'),
      muted: true,
      onClear: onClearScope,
      testID: `${props.testID}.clear`,
    },
    [condensed, narrowed, onClearScope, props.testID],
  );
  // A Session link narrows the page like any scope, so it reads as one (the accent edge) and clears in one press, on a
  // phone too: the Filters sheet holds the choosable scopes, and a Session is only ever left, never chosen there.
  const { onClearSession } = props;
  const sessionFilter = React.useMemo((): SelectionListFilter | null => !onClearSession ? null : {
    id: 'session',
    label: t('usage.board.page.dimensionSession'),
    valueLabel: t('usage.board.page.slotSession'),
    active: true,
    onClear: onClearSession,
    clearAccessibilityLabel: t('usage.board.page.filterAllOf', { what: t('usage.board.page.dimensionSession').toLocaleLowerCase() }),
    testID: `${props.testID}.session`,
  }, [onClearSession, props.testID]);
  const sessionChip = sessionFilter
    ? <SelectionListFilterChip filter={sessionFilter} currentUiContextCommandScope={sessionFilter.testID} /> : null;
  const chips = (
    <>
      {phone && periodChooser ? <SelectionListFilterChip filter={periodChooser} currentUiContextCommandScope={periodChooser.testID} /> : null}
      {/* The widest scope leads the scopes it contains; a phone keeps it after Filters, beside the chooser it is not in. */}
      {condensed ? null : sessionChip}
      {scopeChooser ? <SelectionListFilterChip filter={scopeChooser} currentUiContextCommandScope={scopeChooser.testID} /> : filters.map((filter) => (
        <SelectionListFilterChip key={filter.id} filter={filter} currentUiContextCommandScope={filter.testID} />
      ))}
      {condensed ? sessionChip : null}
      {clearFilter ? <SelectionListFilterChip filter={clearFilter} currentUiContextCommandScope={clearFilter.testID} /> : null}
    </>
  );
  const metricToggle = props.onMetricChange && props.metricOptions.length > 0 ? (
        <View style={styles.segment}>
          <SegmentedTabBar
            role="radiogroup"
            testIDPrefix={`${props.testID}.metric`}
            tabs={metricTabs}
            activeTabId={props.metric}
            onSelectTab={props.onMetricChange}
            segmentSizing="content"
            accessibilityLabel={t('usage.board.page.metricLabel')}
          />
        </View>
      ) : null;
  // Shown in Tokens and Cost alike (labs d2views, d2top, d2work): a Tokens page still shows basis-dependent
  // money, and a chip that came and went with the toggle reshaped the bar under the pointer (R135 call 2).
  const costChip = costFilter ? <SelectionListFilterChip filter={costFilter} currentUiContextCommandScope={costFilter.testID} /> : null;
  // A phone puts Tokens/Cost right after Filters and the basis after it. On a wide screen the basis leads and
  // Tokens/Cost holds the trailing edge. Keyed, so crossing the breakpoint moves the two instead of remounting them:
  // an open basis chooser stays open (HUNT-UI-STATE C2).
  const metricSlot = metricToggle ? <React.Fragment key="metric">{metricToggle}</React.Fragment> : null;
  const costSlot = costChip ? <React.Fragment key="cost">{costChip}</React.Fragment> : null;
  const trailing = phone ? [metricSlot, costSlot] : [costSlot, metricSlot];
  const period = props.showPeriod === false || phone ? null : (
    <View style={styles.period}>
      {periodChooser ? <SelectionListFilterChip filter={periodChooser} currentUiContextCommandScope={periodChooser.testID} /> : <SegmentedTabBar
        role="radiogroup"
        testIDPrefix={`${props.testID}.period`}
        tabs={periodTabs}
        activeTabId={props.period.relative ?? null}
        onSelectTab={(period: UsagePeriod) => {
          void props.onPeriodChange(period);
        }}
        // The standard segmented size (lab wgsaved R); each segment hugs its label, so a longer
        // translation ("Aujourd’hui") is never cut, and the bar wraps whole controls instead.
        segmentSizing="content"
        accessibilityLabel={t('usage.board.page.periodLabel')}
      />}
    </View>
  );
  // One tree on every width: the bar recomposes by style and slot, and Tokens/Cost and the basis keep their place in it,
  // so a chooser opened on one side of the phone breakpoint is still open on the other (HUNT-UI-STATE C2).
  // A phone puts the period chooser, Filters, Tokens/Cost and the basis on one line, wrapping whole controls only in a
  // long locale (lab uframe-Rp, USAGE-ACCEPT 1121 #14). A wide screen reads as two deliberate lines (acceptance r224 #49):
  // the period and the page's lens (basis, Tokens/Cost) share the first, at its two edges; the scopes the widgets follow
  // sit on the second, under the period. The bordered scope chips do not fit beside both at the settings pane's width,
  // and a line decided by the layout never wraps one control at a time. The basis chip holds its width while its read
  // is outstanding (it shows the basis in force), so nothing moves when the read answers.
  const chipsRow = <View style={styles.chips}>{chips}</View>;
  return (
    <View testID={props.testID} style={phone ? styles.phone : styles.bar}>
      <View style={phone ? styles.phoneControls : styles.lens}>
        {period}
        {phone ? chipsRow : null}
        {props.onMetricChange || costFilter ? <View testID={`${props.testID}.trailing`} style={phone ? [styles.phoneTrailing, costFilter ? styles.phoneTrailingLine : null] : styles.trailing}>
          {trailing}
        </View> : null}
      </View>
      {!phone && filters.length > 0 ? chipsRow : null}
    </View>
  );
}

const SECTION_KEY = '\u0001';
const ROOT_SCOPE_STEP_ID = 'usage-scope';

type UsageScopeSection = Readonly<{
  id: string;
  title: string;
  options: readonly Readonly<{ id: string; label: string; subtitle?: string; icon?: React.ReactNode; accessory?: React.ReactNode }>[];
  selectedIds: ReadonlySet<string>;
  onChange: (id: string, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) => unknown;
  resultHint?: string;
}>;

/**
 * One scope's sections in a chooser. Sources with apps leads with the exclusive Show choice, then that side's
 * choices under their own title; Your apps ends with the one line saying the two are never added together.
 */
function usageFilterSections(filter: UsageWidgetPageFilter, choices: UsageScopeSection['options'], selectedIds: ReadonlySet<string>,
  onChange: UsageScopeSection['onChange'], resultHint?: string): UsageScopeSection[] {
  if (!filter.shown) return [{ id: filter.field, title: filter.title, options: choices, selectedIds, onChange, resultHint }];
  const shownId = filter.shown === 'apps' ? USAGE_SOURCES_SHOW_APPS : USAGE_SOURCES_SHOW_AGENTS;
  return [
    { id: `${filter.field}.show`, title: t('usage.board.page.sourcesShow'),
      options: filter.options.filter(option => option.section === 'show'), selectedIds: new Set([shownId]), onChange },
    { id: filter.field, title: filter.shown === 'apps' ? t('usage.board.page.sourcesAppsTitle') : filter.title, options: choices, selectedIds, onChange,
      resultHint: filter.shown === 'apps' ? t('usage.board.page.sourcesExclusive') : resultHint },
  ];
}

/**
 * A chooser's scope sections; a row toggles exactly what its own chip would. Given `scopes` (the phone's one Filters
 * sheet), the chooser opens on one row per scope with its current value and pushes that scope's sections.
 */
function UsageScopeSections(props: Readonly<{
  sections?: readonly UsageScopeSection[];
  scopes?: readonly Readonly<{ id: string; title: string; value: string; sections: readonly UsageScopeSection[] }>[];
  onRequestClose: (callerContext?: ActionExecutorContext) => void;
  onSourcesOpenChange?: (open: boolean) => void;
  retryAppEnvironments?: () => void;
  retryingAppEnvironments?: boolean;
  maxHeight: number;
  testID: string;
}>) {
  const step = React.useMemo((): SelectionListStep => {
    const listed = (sections: readonly UsageScopeSection[]) => sections.map(section => ({
      kind: 'static' as const,
      id: section.id,
      title: section.title,
      ...(section.resultHint ? { resultHint: section.resultHint } : {}),
      options: section.options.map(option => ({
        id: `${section.id}${SECTION_KEY}${option.id}`,
        label: option.label,
        ...(option.subtitle ? { subtitle: option.subtitle } : {}),
        ...(option.icon ? { icon: option.icon } : {}),
        ...(option.accessory ? { rightAccessory: option.accessory } : {}),
        testID: `${props.testID}:${section.id}:${option.id}`,
      })),
    }));
    if (!props.scopes) return { id: ROOT_SCOPE_STEP_ID, sections: listed(props.sections ?? []) };
    // The search row carries the back chip of a pushed list (the shared header shows only with an input) and finds a
    // machine or project among many.
    const search = t('common.search');
    return { id: ROOT_SCOPE_STEP_ID, inputPlaceholder: search, sections: [{ kind: 'static' as const, id: 'scopes', options: props.scopes.map(scope => ({
      id: `scopes${SECTION_KEY}${scope.id}`,
      label: scope.title,
      subtitle: scope.value,
      testID: `${props.testID}:open:${scope.id}`,
      // The sheet is titled Filters already: the pushed list's back chip says Back, not the title again (78 N5).
      openStep: { id: `${ROOT_SCOPE_STEP_ID}:${scope.id}`, title: scope.title, inputPlaceholder: search,
        sections: listed(scope.sections) },
    })) }] };
  }, [props.sections, props.scopes, props.testID]);
  const allSections = React.useMemo(() => [...(props.sections ?? []), ...(props.scopes ?? []).flatMap(scope => scope.sections)],
    [props.sections, props.scopes]);
  const selectedIds = React.useMemo(() => new Set(allSections
    .flatMap(section => [...section.selectedIds].map(id => `${section.id}${SECTION_KEY}${id}`))), [allSections]);
  // Follow the list's navigation. A Back remounts the root options after clearing
  // the child's search, so restore the opener after that commit.
  const [activeStepId, setActiveStepId] = React.useState(ROOT_SCOPE_STEP_ID);
  const { onSourcesOpenChange } = props;
  const sourcesOpen = activeStepId === `${ROOT_SCOPE_STEP_ID}:sources`;
  React.useEffect(() => {
    if (!sourcesOpen || !onSourcesOpenChange) return;
    onSourcesOpenChange(true);
    return () => onSourcesOpenChange(false);
  }, [sourcesOpen, onSourcesOpenChange]);
  const previousStepId = React.useRef(ROOT_SCOPE_STEP_ID);
  const handleActiveStepChange = React.useCallback((activeStep: SelectionListStep) => {
    setActiveStepId(activeStep.id);
  }, []);
  React.useEffect(() => {
    const previous = previousStepId.current;
    previousStepId.current = activeStepId;
    if (Platform.OS !== 'web' || activeStepId !== ROOT_SCOPE_STEP_ID || previous === ROOT_SCOPE_STEP_ID) return;
    const opener = props.scopes?.find(scope => previous === `${ROOT_SCOPE_STEP_ID}:${scope.id}`);
    if (opener) document.getElementById(`${props.testID}:open:${opener.id}`)?.focus({ preventScroll: true });
  }, [activeStepId, props.scopes, props.testID]);
  const scopeDestinations = step.sections[0];
  const activeScopeStep = scopeDestinations?.kind === 'static'
    ? scopeDestinations.options.find(option => option.openStep?.id === activeStepId)?.openStep ?? null
    : null;
  return (
    <SelectionList
      testID={`${props.testID}.list`}
      currentUiContextCommandScope={`${props.testID}.filters`}
      currentUiContextForegroundOverlay
      rootStep={step}
      onActiveStepChange={props.scopes ? handleActiveStepChange : undefined}
      syncActiveStep={props.scopes ? activeScopeStep : undefined}
      bodyHeader={props.retryAppEnvironments && (!props.scopes || sourcesOpen) ? <SurfaceStateCard
        kind="error"
        size="line"
        lineDensity="menu"
        title={t('pluginSurfaces.state.namedFailed', { name: t('usage.board.page.sourcesApps') })}
        action={{
          label: t('common.retry'),
          onPress: props.retryAppEnvironments,
          busy: props.retryingAppEnvironments,
          testID: `${props.testID}.retry-apps`,
        }}
      /> : null}
      selection={{ kind: 'multiple', selectedIds }}
      onSelect={(id, _option, callerContext, invocation) => {
        const [section, option] = id.split(SECTION_KEY);
        void allSections.find(candidate => candidate.id === section)?.onChange(option ?? '', callerContext, invocation);
      }}
      onRequestClose={props.onRequestClose}
      listAccessibilityLabel={t('usage.board.page.filtersLabel')}
      maxHeight={props.maxHeight}
      disableTransitions
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: { gap: theme.space.s8, paddingVertical: theme.space.s4 },
  // The period at the start, the lens at the end; the period never shrinks under the lens.
  lens: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s10, rowGap: theme.space.s8 },
  period: { flexShrink: 0, maxWidth: '100%' },
  chips: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s6,
  },
  segment: { flexShrink: 0 },
  // Narrower than the pair (200 % zoom beside a sidebar), Tokens/Cost takes the next line whole.
  trailing: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s10, rowGap: theme.space.s8, maxWidth: '100%', marginLeft: 'auto' },
  swatch: { width: 8, height: 8, borderRadius: 2 },
  phone: { gap: theme.space.s10 },
  phoneControls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6 },
  // With the basis chip the pair never fits beside the choosers: it takes its own line, Tokens/Cost leading, so a
  // longer basis name grows into free room instead of moving the toggle.
  phoneTrailingLine: { width: '100%', justifyContent: 'flex-start', gap: theme.space.s4 },
  phoneTrailing: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s6, marginLeft: 'auto' },
}));
