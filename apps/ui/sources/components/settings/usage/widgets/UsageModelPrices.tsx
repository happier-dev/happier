import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { UsageModelPriceCatalog, UsageModelPriceOverridesV1 } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { UsageModelPriceCatalogAnswerSchema } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Item } from '@/components/ui/lists/Item';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { ITEM_ROW_PADDING_HORIZONTAL } from '@/components/ui/lists/itemDensityMetrics';
import { usePageRowMetrics, useResolvedItemDensity } from '@/components/ui/lists/useResolvedItemDensity';
import { SelectionList } from '@/components/ui/selectionList/SelectionList';
import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import { Text } from '@/components/ui/text/Text';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { USAGE_PRICE_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { formatUsageObservedAt } from '@/sync/domains/usage/usageCalendarPresentation';
import {
  buildUsagePriceEditorModel,
  buildUsagePriceSummary,
  createUsageModelPriceSettingsIntent,
  type UsagePriceEditorRow,
} from '@/sync/domains/usage/usagePriceEditorModel';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';
import { USAGE_SETTINGS } from '../usageSettings';
import { usageDimensionLabel, useUsagePluginTheme } from './usageBodyKit';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ChartDatum, HappierProvenanceChip } from '@happier-dev/plugin-ui/presentation';
import { usageCostBasisChipLabel, usageCostKindPhrase } from '@/sync/domains/usage/resolveUsageCostModeLabel';
import { usePlanText } from './plans/UsagePlanParts';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { useCurrentUiContextCommandBridge, useCurrentUiContextLocalCommands, type CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

import { projectActionResultForCurrentUiCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { usageCostBasisChipStyles } from './usageBodyReadingRoom';
import { UsageWidgetPageAuthorityContext, useUsageAccountSetting, useUsageAccountSettingRead } from './usageWidgetPageContext';

type RateField = 'input' | 'output' | 'cacheRead' | 'cacheWrite';
const RATE_FIELDS: readonly RateField[] = [
  'input',
  'output',
  'cacheRead',
  'cacheWrite',
];
const RATE_KEY = {
  input: 'inputUsdPerMillion',
  output: 'outputUsdPerMillion',
  cacheRead: 'cacheReadUsdPerMillion',
  cacheWrite: 'cacheWriteUsdPerMillion',
} as const;
const RATE_TITLE = {
  input: 'usage.board.page.priceInput',
  output: 'usage.board.page.priceOutput',
  cacheRead: 'usage.board.page.priceCacheRead',
  cacheWrite: 'usage.board.page.priceCacheWrite',
} as const;

/** The price sheet's scroll height; the rows it can show at once draw with the sheet. */
const USAGE_MODEL_PRICES_SHEET_MAX_HEIGHT_PX = 640;

/**
 * The model prices behind every API-equivalent figure (U10): where they come from and how old they
 * are, which models have none, and a per-model "Set price", "Price as…" and "Reset". Every edit is
 * the Account's own `usage.modelPrices` setting through the ordinary settings Action, so history
 * re-prices at query time; reported and invoiced money never change.
 */
export function UsageModelPricesEditor(props: Readonly<{ slice: UsageQueryResultSlice; serverId: string; testID: string }>) {
  // Every edit saves the whole price map, so rows wait for the first read and Save waits for a current one.
  const { shown: overrides, value: readOverrides, status, retry } = useUsageAccountSettingRead('usageModelPriceOverridesV1');
  // A second model saved meanwhile would bring back the first one's old price.
  const [saving, setSaving] = React.useState(false);
  const [refreshedCatalog, setRefreshedCatalog] = React.useState<UsageModelPriceCatalog>();
  // The opening commit draws only the rows the sheet can show; the rest follow in React's deferred, interruptible render,
  // so the sheet's entrance never waits on rows below its fold, and no row the reader can see is ever a placeholder (R138).
  const firstScreen = Math.ceil(USAGE_MODEL_PRICES_SHEET_MAX_HEIGHT_PX / usePageRowMetrics().minHeightPx);
  const model = React.useMemo(() => buildUsagePriceEditorModel(props.slice, overrides, refreshedCatalog), [props.slice, overrides, refreshedCatalog]);
  const rows = React.useMemo(() => [...model.rows].filter(row => row.modelId !== null)
    // What needs a decision first: unpriced, then the viewer's own prices, then the catalog.
    .sort((left, right) => rank(left) - rank(right)), [model.rows]);
  const mounted = React.useDeferredValue(rows.length, Math.min(rows.length, firstScreen));
  const rowInset = useModelPriceRowInset();
  return (
    <View style={styles.body} testID={props.testID}>
      <UsagePriceProvenance provenance={model.provenance} onCatalog={setRefreshedCatalog}
        serverId={props.serverId} testID={`${props.testID}.provenance`} />
      {/* A read that recorded no model yet: say where models come from, so Refresh is not read as the way to get them. */}
      {rows.length === 0 && readOverrides !== null && props.slice.accounting ? <View style={rowInset}>
        <SurfaceStateCard testID={`${props.testID}.empty`} kind="empty" layout="inline"
          title={t('usage.board.page.pricesEmptyTitle')} reason={t('usage.board.page.pricesEmptyReason')} />
      </View> : null}
      {status === 'failed' || readOverrides === null ? <ItemLoadStateRows testID={`${props.testID}.settings`}
        rows={Math.max(1, Math.min(rows.length, firstScreen))} lines={2} showDivider={false} accessibilityLabel={t('usage.board.page.pricesTitle')}
        state={status === 'failed' ? { kind: 'failed', reason: t('common.requestFailed'), onRetry: retry } : { kind: 'loading' }} /> : null}
      {readOverrides === null ? null : <View style={styles.rows}>
        {rows.slice(0, mounted).map((row, index) => <UsageModelPriceRow key={row.modelId!} row={row} overrides={overrides} writable={status === 'ready' && !saving} onSaving={setSaving}
          mappingTargets={model.mappingTargets} serverId={props.serverId} last={index === rows.length - 1}
          testID={`${props.testID}.model.${row.modelId}`} />)}
        {/* Below the fold until the deferred render lands: the rows' room is held so the sheet never resizes. */}
        {mounted < rows.length ? <ItemLoadStateRows testID={`${props.testID}.rowsBelowFold`} state={{ kind: 'loading' }}
          rows={rows.length - mounted} lines={2} showDivider={false} accessibilityLabel={t('usage.board.page.pricesTitle')} /> : null}
      </View>}
    </View>
  );
}

/**
 * One quiet line under the money facts: whose prices, how old, how many models have none, and the
 * editor behind it. The editor opens as a sheet so any widget size keeps its facts whole.
 */
export function UsageModelPricesLine(props: Readonly<{
  slice: UsageQueryResultSlice;
  serverId: string;
  testID: string;
  /**
   * The lead figure's `UsageCostBasisChip`, which says the price date and the unpriced models when pressed: it stands
   * in place of the line's own words, beside the editor.
   */
  basis?: React.ReactNode;
}>) {
  const open = useUsageModelPricesOpener(props.slice, props.serverId, props.testID);
  return (
    <View style={styles.provenance} testID={props.testID}>
      {/* On a phone "8 models without a price" wraps under the source line instead of being cut off. It stays ink: the
          editor beside it is the next step, and the Unpriced card already says those tokens are never $0 (clarity #21).
          No line cap: beside the button at 390 a dated source line took both lines and cut the count again (C93-13). */}
      {props.basis ? <View style={styles.grow}>{props.basis}</View> : <UsageModelPriceProvenance slice={props.slice} />}
      <RoundButton size="small" display="secondary" title={t('usage.board.page.pricesTitle')}
        testID={`${props.testID}.open`} onPress={open} />
    </View>
  );
}

function UsageModelPriceProvenance({ slice }: Readonly<{ slice: UsageQueryResultSlice }>) {
  const text = usePlanText();
  const overrides = useUsageAccountSetting('usageModelPriceOverridesV1');
  const { unpriced, provenance } = React.useMemo(() => buildUsagePriceSummary(slice, overrides), [slice, overrides]);
  return <Text style={[styles.quiet, text.detail, styles.grow]}>
    {t('usage.board.page.pricesAsOf', { date: formatUsageObservedAt(provenance.asOfMs) })}
    {unpriced ? ` · ${t('usage.board.page.pricesUnpriced', { count: unpriced })}` : null}
  </Text>;
}

/**
 * The money basis of a view's lead figure, said once as a chip beside it (design clarity 1203 §3.3, lab kitstates
 * "Basis chips"). Pressed or hovered, it says what the basis means, which prices made it and what they could not price,
 * so no other card in the view repeats "not your bill".
 */
export function UsageCostBasisChip(props: Readonly<{
  slice: UsageQueryResultSlice;
  kind: string;
  appCalls: boolean;
  /** The figure the chip qualifies, as shown ("at least $41.76"). */
  figure: string;
  /** The tokens this money was counted on, already worded ("12.5M tokens with a current price"). */
  pricedTokens?: string | null;
  /** A fact beside the lead is money at API prices, so the chip says whose prices and how old even when the lead is not. */
  pricesBehind?: boolean;
  /** The view's caveats about the figures beside the lead, each its own line under the basis (81 R10). */
  notes?: readonly string[];
  testID: string;
}>) {
  const overrides = useUsageAccountSetting('usageModelPriceOverridesV1');
  const { unpriced, provenance } = React.useMemo(() => buildUsagePriceSummary(props.slice, overrides), [props.slice, overrides]);
  // Usage hands plugin-ui its theme explicitly (`useUsagePluginTheme`), so the chip reads the same roles from it.
  const theme = useUsagePluginTheme();
  const colors = React.useMemo(() => ({ foreground: theme.colors.secondaryText, background: theme.colors.canvas,
    border: theme.colors.divider, focus: theme.colors.focus }), [theme]);
  const meaning = usageCostKindPhrase(props.kind, props.appCalls);
  const apiPriced = props.kind === 'api_equivalent';
  // The chip's short word beside the money; the whole basis, in sentence case, titles its Details (82 #5, #15).
  const label = usageCostBasisChipLabel(props.kind, props.appCalls);
  const title = meaning.charAt(0).toUpperCase() + meaning.slice(1);
  const priced = apiPriced || props.pricesBehind === true;
  const subtitle = [[props.pricedTokens,
    priced ? t('usage.board.page.pricesAsOf', { date: formatUsageObservedAt(provenance.asOfMs) }) : null,
    priced && unpriced ? t('usage.board.page.pricesUnpriced', { count: unpriced }) : null].filter(Boolean).join(' · '),
    ...(props.notes ?? [])].filter(Boolean).join('\n');
  const accessibilityLabel = [title, subtitle].filter(Boolean).join(', ');
  // The tooltip's trigger fills its parent: a box of the chip's own width keeps the chip, and the tooltip it anchors, on
  // the chip rather than across the row.
  return <View style={usageCostBasisChipStyles.chip}>
    <ChartDatum testID={`${props.testID}.detail`} datum={{ label: title, value: props.figure, subtitle, accessibilityLabel }}
      renderTrigger={(interaction) => <HappierProvenanceChip label={label} accessibilityLabel={accessibilityLabel} colors={colors}
        // Core passes its own scaled caption, as the badge allows, so the chip needs no plugin-ui text environment.
        labelContent={<Text style={[usageCostBasisChipStyles.text, { color: colors.foreground }]}>{label}</Text>}
        testID={props.testID} onPress={interaction.onPress} />}>{null}</ChartDatum>
  </View>;
}

/** The one way into the price editor, from the facts line and from the Cost facts ⋯ menu. */
function openUsageModelPrices(slice: UsageQueryResultSlice, serverId: string, testID: string,
  commandBridge: ReturnType<typeof useCurrentUiContextCommandBridge>, accountLifetime: ServerAccountScopeLifetime | null | undefined): void {
  Modal.show({
    commandBridge,
    component: UsageModelPricesSheet,
    props: { slice, serverId, accountLifetime, testID: `${testID}.editor` },
    chrome: { kind: 'card', material: 'solid', title: t('usage.board.page.pricesTitle'), phonePresentation: 'sheet',
      dimensions: { size: 'md' }, testID: `${testID}.sheet` },
  });
}

function useUsageModelPricesOpener(slice: UsageQueryResultSlice | null, serverId: string, testID: string) {
  const bridge = useCurrentUiContextCommandBridge();
  const accountLifetime = React.useContext(UsageWidgetPageAuthorityContext);
  const commands = useCurrentUiContextLocalCommands(slice ? [{ key: 'open', title: t('usage.board.page.pricesTitle'),
    invoke: () => { openUsageModelPrices(slice, serverId, testID, bridge, accountLifetime); return true; } }] : []);
  return React.useCallback(() => { void commands.invoke('open'); }, [commands.invoke]);
}

/** The Cost facts ⋯ entry; any widget size reaches the editor even when the line has no room. */
export function useUsageModelPricesAction(slice: UsageQueryResultSlice | null, serverId: string, testID: string): ItemAction | null {
  const open = useUsageModelPricesOpener(slice, serverId, `${testID}.prices`);
  const available = slice !== null;
  return React.useMemo(() => available ? {
    id: 'usageModelPrices',
    title: t('usage.board.page.pricesTitle'),
    icon: 'currency-dollar',
    onPress: open,
  } : null, [available, open]);
}

function UsageModelPricesSheet(props: Readonly<{
  slice: UsageQueryResultSlice;
  serverId: string;
  accountLifetime?: ServerAccountScopeLifetime | null;
  testID: string;
}> & CustomModalInjectedProps) {
  return (
    <UsageWidgetPageAuthorityContext.Provider value={props.accountLifetime}>
      <ScrollView style={styles.sheet} contentContainerStyle={styles.sheetContent}>
        <UsageModelPricesEditor slice={props.slice} serverId={props.serverId} testID={props.testID} />
      </ScrollView>
    </UsageWidgetPageAuthorityContext.Provider>
  );
}

/** The sheet's own lines (provenance, the open row's fields) start on the model rows' edge. */
function useModelPriceRowInset() {
  const density = useResolvedItemDensity();
  return React.useMemo(() => ({ paddingHorizontal: ITEM_ROW_PADDING_HORIZONTAL[density] }), [density]);
}

function rank(row: UsagePriceEditorRow): number {
  return row.effectivePrice === null ? 0 : row.override ? 1 : 2;
}

/** Fetched, bundled or switched-off prices say so, with Refresh only where the Home fetches. */
function UsagePriceProvenance(
  props: Readonly<{
    provenance: ReturnType<typeof buildUsagePriceEditorModel>['provenance'];
    onCatalog: (catalog: UsageModelPriceCatalog) => void;
    serverId: string;
    testID: string;
  }>,
) {
  const text = usePlanText();
  const rowInset = useModelPriceRowInset();
  const [state, setState] = React.useState<'idle' | 'refreshing' | { failureMessage: string }>('idle');
  const refreshInFlight = React.useRef(false);
  const fallback = t('usage.board.page.pricesFetchFailed');
  const note =
    props.provenance.fetchStatus === 'disabled'
      ? t('usage.board.page.pricesFetchDisabled')
      : typeof state === 'object'
        ? state.failureMessage
        : props.provenance.fetchStatus === 'error' ? fallback : null;
  const accountLifetime = React.useContext(UsageWidgetPageAuthorityContext);
  const execution = useMountedActionExecution(props.serverId, { accountLifetime });
  const refreshTitle = t('usage.board.page.pricesRefresh');
  const refresh = useCurrentUiContextLocalCommands(props.provenance.fetchStatus === 'disabled' ? [] : [{
    key: 'refresh',
    title: refreshTitle,
    invoke: async (_input, _context, invocation) => {
      if (!execution.isCurrent()) return false;
      if (refreshInFlight.current) return projectActionResultForCurrentUiCommand({
        ok: false, errorCode: 'action_in_progress', error: 'action_in_progress',
      });
      refreshInFlight.current = true;
      setState('refreshing');
      try {
        const result = await invocation.execute(execution, USAGE_PRICE_ACTION_IDS.refresh, { includeCatalog: true });
        if (execution.isCurrent()) {
          if (result.ok) props.onCatalog(UsageModelPriceCatalogAnswerSchema.parse(result.result));
          setState(result.ok || isActionApprovalDeclinedErrorCode(result.errorCode)
            ? 'idle'
            : { failureMessage: resolveActionExecutionFailureMessage(result, fallback) ?? fallback });
        }
        return projectActionResultForCurrentUiCommand(result);
      } catch (error) {
        if (execution.isCurrent()) setState({ failureMessage: resolveActionExecutionErrorMessage(error, fallback) });
        return false;
      } finally {
        refreshInFlight.current = false;
      }
    },
  }], { foregroundOverlay: true, unbound: 'local' });
  return (
    <View style={[styles.provenance, rowInset]}>
      <Text style={[styles.quiet, text.detail, styles.grow]}>
        {[t('usage.board.page.pricesAsOf', { date: formatUsageObservedAt(props.provenance.asOfMs) }), note].filter(Boolean).join(' · ')}
      </Text>
      {props.provenance.fetchStatus === 'disabled' ? null : (
        <RoundButton
          size="small"
          display="inverted"
          title={refreshTitle}
          loading={state === 'refreshing'}
          disabled={state === 'refreshing'}
          testID={`${props.testID}.refresh`}
          onPress={() => { void refresh.invoke('refresh'); }}
        />
      )}
    </View>
  );
}

/**
 * One model, one row: its name, where its price comes from (with a trouble dot when it has none) and
 * the rates in the tabular column. The row opens in place to change them — rates, Price as… and Reset
 * live there, not as buttons repeated on every row.
 */
const UsageModelPriceRow = React.memo(function UsageModelPriceRow(
  props: Readonly<{
    row: UsagePriceEditorRow;
    overrides: UsageModelPriceOverridesV1;
    /** False while the saved prices could not be read again or another model is being saved: what was typed stays, and nothing is saved. */
    writable: boolean;
    onSaving: (saving: boolean) => void;
    mappingTargets: readonly string[];
    serverId: string;
    last: boolean;
    testID: string;
  }>,
) {
  const modelId = props.row.modelId!;
  const accountLifetime = React.useContext(UsageWidgetPageAuthorityContext);
  const { setSetting } = useSettingActionFeedback({ serverId: props.serverId, accountLifetime });
  const [expanded, setExpanded] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const disclosure = useCurrentUiContextLocalCommands([{ key: 'toggle',
    title: `${usageDimensionLabel('model', modelId)}: ${t(expanded ? 'usage.showLess' : 'common.details')}`,
    invoke: () => { setExpanded(value => !value); return true; } }], { foregroundOverlay: true });
  const write = async (override: UsageModelPriceOverridesV1[string] | null, invocation?: CurrentUiContextCommandInvocation) => {
    if (!props.writable) return;
    setBusy(true);
    props.onSaving(true);
    try {
      const intent = createUsageModelPriceSettingsIntent(props.overrides, {
        modelId,
        override,
      });
      const accepted = await setSetting(
        USAGE_SETTINGS.settings.modelPrices,
        intent.input.value,
        { invocation },
      );
      if (accepted) setExpanded(false);
    } finally {
      setBusy(false);
      props.onSaving(false);
    }
  };
  const price = props.row.effectivePrice;
  const unpricedTokens = props.row.unpricedTokens;
  const source =
    price === null
      ? t('usage.board.page.priceNone')
      : price.source === 'mapping'
        ? t('usage.board.page.priceMapped', {
            model: usageDimensionLabel('model', price.modelId),
          })
        : price.source === 'override'
          ? t('usage.board.page.priceYours')
          : t('usage.board.page.priceCatalog');
  const coverage = unpricedTokens === null || unpricedTokens > 0
    ? [price && t('usage.board.page.costRowPartUnpriced'), formatTokenCount(unpricedTokens)].filter(Boolean).join(' · ')
    : null;
  return (
    <ExpandableItem
      testID={props.testID}
      expanded={expanded}
      onExpandedChange={() => { void disclosure.invoke('toggle'); }}
      showDivider={!props.last}
      header={(state) => (
        <Item
          {...state.headerProps}
          testID={`${props.testID}.set`}
          title={usageDimensionLabel('model', modelId)}
          subtitle={coverage ? `${source} · ${coverage}` : source}
          {...(price === null ? { subtitleLeading: <View style={collectionListStyles.troubleDot} /> } : {})}
          {...(price ? { detail: t('usage.board.page.priceRates', {
            input: formatUsageCost(price.rates.inputUsdPerMillion, 'USD'),
            output: formatUsageCost(price.rates.outputUsdPerMillion, 'USD'),
          }), detailStyle: styles.rates } : {})}
        />
      )}
    >
      <UsageModelPriceFields
        active={expanded}
        row={props.row}
        modelId={modelId}
        mappingTargets={props.mappingTargets}
        busy={busy}
        writable={props.writable}
        testID={props.testID}
        onCancel={() => setExpanded(false)}
        onMap={async (target, invocation) => {
          await write({ kind: 'map', modelId: target }, invocation);
        }}
        {...(props.row.override ? { onReset: () => { void write(null); } } : {})}
        onSave={(rates) => {
          void write({ kind: 'rates', ...rates });
        }}
      />
    </ExpandableItem>
  );
});

/**
 * The open row: four rates in $ per million tokens (input and output needed, cache rates optional),
 * then the other ways to price it — as another model, or back to the catalog — and one Save.
 */
function UsageModelPriceFields(
  props: Readonly<{
    active: boolean;
    row: UsagePriceEditorRow;
    modelId: string;
    mappingTargets: readonly string[];
    busy: boolean;
    writable: boolean;
    testID: string;
    onCancel: () => void;
    onMap: (target: string, invocation?: CurrentUiContextCommandInvocation) => void | Promise<void>;
    onReset?: () => void;
    onSave: (rates: {
      inputUsdPerMillion: number;
      outputUsdPerMillion: number;
      cacheReadUsdPerMillion?: number;
      cacheWriteUsdPerMillion?: number;
    }) => void;
  }>,
) {
  const text = usePlanText();
  const rowInset = useModelPriceRowInset();
  const start =
    props.row.override?.kind === 'rates'
      ? props.row.override
      : props.row.catalogPrice;
  const [values, setValues] = React.useState<Record<RateField, string>>(
    () =>
      Object.fromEntries(
        RATE_FIELDS.map((field) => {
          const value = start?.[RATE_KEY[field]];
          // Catalog rates are binary floats ("0.09999999999"); show the decimal a person typed.
          return [field, value === undefined ? '' : String(Number(value.toPrecision(12)))];
        }),
      ) as Record<RateField, string>,
  );
  const parsed = Object.fromEntries(
    RATE_FIELDS.map((field) => {
      const raw = values[field].trim();
      const value = raw === '' ? undefined : Number(raw.replace(',', '.'));
      return [field, value];
    }),
  ) as Record<RateField, number | undefined>;
  const valid =
    RATE_FIELDS.every(
      (field) =>
        parsed[field] === undefined ||
        (Number.isFinite(parsed[field]) && parsed[field]! >= 0),
    ) &&
    parsed.input !== undefined &&
    parsed.output !== undefined;
  const commands = useCurrentUiContextLocalCommands(props.active ? [
    ...RATE_FIELDS.map(field => ({ key: field, title: `${usageDimensionLabel('model', props.modelId)}: ${t(RATE_TITLE[field])}`,
      invoke: (next: unknown) => {
        if (typeof next !== 'string') return false;
        setValues(current => ({ ...current, [field]: next }));
        return true;
      } })),
    ...(!props.busy ? [{ key: 'cancel', title: `${usageDimensionLabel('model', props.modelId)}: ${t('usage.board.page.priceCancel')}`,
      invoke: () => { props.onCancel(); return true; } }] : []),
  ] : [], { foregroundOverlay: true });
  return (
    <View style={[styles.fields, rowInset]}>
      <View style={styles.fieldRow}>
        {RATE_FIELDS.map((field) => (
          <FieldItem key={field} label={t(RATE_TITLE[field])} style={styles.field}>
            <FieldTextInput
              testID={`${props.testID}.${field}`}
              value={values[field]}
              inputMode="decimal"
              keyboardType="decimal-pad"
              accessibilityLabel={`${t(RATE_TITLE[field])}, ${t('usage.board.page.priceUnit')}`}
              onChangeText={next => { void commands.invoke(field, next); }}
            />
          </FieldItem>
        ))}
      </View>
      <Text style={[styles.quiet, text.detail]}>
        {/* The price belongs to this exact id; two providers can serve a model of the same name. */}
        {[t('usage.board.page.priceUnit'), usageDimensionLabel('model', props.modelId) === props.modelId ? null : props.modelId].filter(Boolean).join(' · ')}
      </Text>
      <View style={styles.footer}>
        <UsageModelPriceMapChip
          modelId={props.modelId}
          targets={props.mappingTargets}
          disabled={props.busy || !props.writable}
          onChoose={props.onMap}
          testID={`${props.testID}.map`}
        />
        {props.onReset ? (
          <RoundButton
            size="small"
            display="inverted"
            title={t('usage.board.page.priceReset')}
            disabled={props.busy || !props.writable}
            testID={`${props.testID}.reset`}
            onPress={props.onReset}
          />
        ) : null}
        <View style={styles.grow} />
        <RoundButton
          size="small"
          display="secondary"
          title={t('usage.board.page.priceCancel')}
          disabled={props.busy}
          testID={`${props.testID}.cancel`}
          onPress={() => { void commands.invoke('cancel'); }}
        />
        <RoundButton
          size="small"
          title={t('usage.board.page.priceSave')}
          disabled={!valid || props.busy || !props.writable}
          loading={props.busy}
          testID={`${props.testID}.save`}
          onPress={() => {
            if (!valid) return;
            props.onSave({
              inputUsdPerMillion: parsed.input!,
              outputUsdPerMillion: parsed.output!,
              ...(parsed.cacheRead === undefined
                ? {}
                : { cacheReadUsdPerMillion: parsed.cacheRead }),
              ...(parsed.cacheWrite === undefined
                ? {}
                : { cacheWriteUsdPerMillion: parsed.cacheWrite }),
            });
          }}
        />
      </View>
    </View>
  );
}

/** "Price as…": the shared chip with a searchable list of the catalog's models. */
function UsageModelPriceMapChip(
  props: Readonly<{
    modelId: string;
    targets: readonly string[];
    disabled: boolean;
    testID: string;
    onChoose: (target: string, invocation?: CurrentUiContextCommandInvocation) => void | Promise<void>;
  }>,
) {
  const options = React.useMemo(
    () =>
      props.targets
        .filter((target) => target !== props.modelId)
        .map((target) => ({ id: target, label: target })),
    [props.targets, props.modelId],
  );
  return (
    <SelectionListFilterChip
      currentUiContextCommandScope={props.testID}
      filter={{
        id: 'map',
        label: t('usage.board.page.priceMap'),
        valueLabel: t('usage.board.page.priceMap'),
        disabled: props.disabled || options.length === 0,
        renderPopoverContent: ({ close, maxHeight }) => (
          <SelectionList
            testID={`${props.testID}.list`}
            currentUiContextCommandScope={`${props.testID}.filters`}
            currentUiContextForegroundOverlay
            maxHeight={maxHeight}
            disableTransitions
            listAccessibilityLabel={t('usage.board.page.priceMap')}
            rootStep={{
              id: 'price-map',
              inputPlaceholder: t('usage.board.page.priceSearchModels'),
              sections: [{ kind: 'static', id: 'targets', options }],
            }}
            onSelect={async (id, _option, callerContext, invocation) => {
              await props.onChoose(id, invocation);
              close();
            }}
            onRequestClose={close}
          />
        ),
        testID: props.testID,
      }}
    />
  );
}


const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s4 },
  sheet: { maxHeight: USAGE_MODEL_PRICES_SHEET_MAX_HEIGHT_PX },
  // The provenance line starts on the title's edge; the model rows carry their own row inset.
  sheetContent: { paddingBottom: theme.space.s16 },
  provenance: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
  grow: { flex: 1, minWidth: 0 },
  rows: { gap: 0 },
  quiet: { ...Typography.default(), color: theme.colors.text.secondary },
  rates: { fontVariant: ['tabular-nums'] },
  fields: { gap: theme.space.s10, paddingBottom: 14 },
  fieldRow: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s12 },
  field: { flexGrow: 1, flexBasis: 120, minWidth: 0 },
  footer: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s8, paddingTop: theme.space.s2 },
}));
