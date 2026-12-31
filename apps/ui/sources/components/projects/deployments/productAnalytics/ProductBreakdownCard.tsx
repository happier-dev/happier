import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';

import { isProductViewBreakdown, type ProductViewBreakdown } from './productAnalyticsReads';
import { deploymentSheetStyles, showDeploymentSheet } from '../deploymentSheet';
import { telemetryCaptureFailure } from '../telemetryCaptureReads';
import {
  formatProductChange,
  formatProductCount,
  formatProductShare,
  productBreakdownKeyLabel,
} from './productAnalyticsFormat';
import {
  productRowDeltaTone,
  type ProductBreakdownList,
  type ProductBreakdownRow,
  type ProductBreakdowns,
  type ProductDeviceKind,
  type ProductFilter,
  type ProductFilterDimension,
  type ProductImpactDimension,
  type ProductImpactRow,
} from './productAnalyticsModel';

/** The rows a card reserves, so switching a segment or filtering never changes its height (BRIEF §4). */
export const PRODUCT_BREAKDOWN_ROWS = 6;
const ROW_HEIGHT_PX = 36;

export type ProductBreakdownSegment =
  | 'top'
  | 'entry'
  | 'exit'
  | 'referrers'
  | 'utmSource'
  | 'campaign'
  | 'events'
  | 'properties'
  | 'browser'
  | 'os';
export type ReadProductBreakdown = (
  segment: ProductBreakdownSegment,
  signal: AbortSignal,
  retry?: boolean,
  offset?: number,
) => Promise<ProductBreakdownList> | null;

export type LoadedProductBreakdown = Readonly<{
  read: ReadProductBreakdown;
  segment: ProductBreakdownSegment;
  list: ProductBreakdownList;
}>;

type CardDefinition = Readonly<{
  id: ProductImpactDimension;
  segments: readonly ProductBreakdownSegment[];
  /** The filter dimension a row press writes (BRIEF §4: one filter per dimension). */
  dimension: (
    segment: ProductBreakdownSegment,
  ) => ProductFilterDimension | null;
  column: (segment: ProductBreakdownSegment) => string;
  unit: () => string;
  /** Event names and property values are identifiers: mono (BRIEF §5). */
  mono: (segment: ProductBreakdownSegment) => boolean;
  list: (
    breakdowns: ProductBreakdowns,
    segment: ProductBreakdownSegment,
  ) => ProductBreakdownList;
}>;

const columns = () => t('deploymentTelemetry.product.cards.columns.visitors');

export const PRODUCT_BREAKDOWN_CARDS: readonly CardDefinition[] = [
  {
    id: 'pages',
    segments: ['top', 'entry', 'exit'],
    dimension: () => 'page',
    unit: columns,
    mono: () => false,
    column: () => t('deploymentTelemetry.product.cards.columns.page'),
    list: (b, s) => b.pages[s as 'top' | 'entry' | 'exit'],
  },
  {
    id: 'sources',
    segments: ['referrers', 'utmSource', 'campaign'],
    dimension: s => s === 'referrers' ? 'source' : s === 'utmSource' ? 'utmSource' : 'campaign',
    unit: columns,
    mono: (s) => s !== 'referrers',
    column: () => t('deploymentTelemetry.product.cards.columns.source'),
    list: (b, s) => b.sources[s as 'referrers' | 'utmSource' | 'campaign'],
  },
  {
    id: 'events',
    segments: ['events', 'properties'],
    dimension: (s) => (s === 'events' ? 'event' : null),
    mono: () => true,
    unit: () => t('deploymentTelemetry.product.cards.columns.actors'),
    column: (s) =>
      s === 'events'
        ? t('deploymentTelemetry.product.cards.columns.event')
        : t('deploymentTelemetry.product.cards.columns.property'),
    list: (b, s) => b.events[s as 'events' | 'properties'],
  },
  {
    id: 'devices',
    segments: ['browser', 'os'],
    dimension: (s) => (s === 'browser' ? 'browser' : 'os'),
    unit: columns,
    mono: () => false,
    column: (s) =>
      s === 'browser'
        ? t('deploymentTelemetry.product.cards.columns.browser')
        : t('deploymentTelemetry.product.cards.columns.os'),
    list: (b, s) => b.devices[s as 'browser' | 'os'],
  },
];

/**
 * One breakdown card (BRIEF §12): header and segments, an optional one-row summary (Devices' mix), the column line,
 * six reserved rows and the `All N →` footer. In deploy-impact mode the rows are the compare result's before → after
 * shifts, regressions first; the card computes no delta of its own.
 */
export function ProductBreakdownCard(
  props: Readonly<{
    card: CardDefinition;
    breakdowns: ProductBreakdowns;
    segment: ProductBreakdownSegment;
    onSelectSegment: (segment: ProductBreakdownSegment) => void;
    readBreakdown?: ReadProductBreakdown;
    loaded?: LoadedProductBreakdown;
    onLoad: (id: ProductImpactDimension, result: LoadedProductBreakdown) => void;
    onCreateView?: (segment: ProductViewBreakdown) => void;
    createViewBusy?: boolean;
    filters: readonly ProductFilter[];
    onFilter: (filter: ProductFilter) => void;
    impact: Readonly<{
      rows: readonly ProductImpactRow[] | null;
      eachSide: string;
      devices: readonly Readonly<{
        id: ProductDeviceKind;
        before: number;
        after: number;
      }>[];
    }> | null;
    locale: string;
    testID: string;
  }>,
) {
  const { card, locale, segment } = props;
  const { readBreakdown, loaded, onLoad } = props;
  const compare = props.impact !== null;
  const [failure, setFailure] = React.useState<{ segment: ProductBreakdownSegment; code: string } | null>(null);
  const [retry, setRetry] = React.useState<{ read: ReadProductBreakdown | undefined; segment: ProductBreakdownSegment } | null>(null);
  React.useEffect(() => {
    if (!readBreakdown || compare) return;
    const controller = new AbortController();
    readBreakdown(segment, controller.signal, retry?.read === readBreakdown && retry.segment === segment)?.then((list) => {
      if (controller.signal.aborted) return;
      onLoad(card.id, { read: readBreakdown, segment, list });
      setFailure(null);
    }, (error: unknown) => {
      if (!controller.signal.aborted) setFailure({ segment, code: telemetryCaptureFailure(error).code });
    });
    return () => controller.abort();
  }, [readBreakdown, compare, segment, retry, card.id, onLoad]);
  const pending = readBreakdown && !loaded && failure?.segment !== segment;
  const list = loaded?.list ?? card.list(props.breakdowns, segment);
  const onCreateView = props.onCreateView;
  const createView = onCreateView && !compare && isProductViewBreakdown(segment)
    && loaded?.read === readBreakdown && failure?.segment !== segment
    ? () => onCreateView(segment) : undefined;
  const dimension = card.dimension(segment);
  const active = dimension
    ? (props.filters.find((filter) => filter.dimension === dimension) ?? null)
    : null;
  const max = Math.max(1, ...list.rows.map((row) => row.value ?? 0));
  const segmentTabs = React.useMemo(
    () =>
      card.segments.map((id) => ({
        id,
        label: t(`deploymentTelemetry.product.cards.segments.${id}`),
      })),
    [card.segments],
  );
  // Nothing measured is one sentence, not a tall card of empty rows.
  const empty = !compare && !pending && failure?.segment !== segment && list.rows.length === 0;
  const showConversion = card.id === 'events' && segment === 'events';
  // Devices' mix takes one row slot, so every card holds the same height with no void (BRIEF §12).
  const rowSlots = card.id === 'devices' ? PRODUCT_BREAKDOWN_ROWS - 1 : PRODUCT_BREAKDOWN_ROWS;
  // An exact count when the store has one; otherwise what it returned and that more exist ("All 8+ pages").
  const allLabel = t(`deploymentTelemetry.product.cards.all.${segment}`, {
    count: list.total === null ? `${formatProductCount(list.rows.length, locale)}+` : formatProductCount(list.total, locale),
  });
  const openAll = () =>
    showDeploymentSheet({
      component: ProductBreakdownDrawer,
      props: {
        list,
        readPage: loaded ? (offset, signal) => loaded.read(loaded.segment, signal, false, offset) : undefined,
        mono: card.mono(segment),
        dimension,
        locale,
        onFilter: props.onFilter,
        showConversion,
        testID: `${props.testID}.drawer`,
      },
      title: allLabel,
      testID: `${props.testID}.drawer`,
      bodyScroll: 'none',
    });
  const impactRows = props.impact?.rows ?? null;
  const impactMax = impactRows
    ? Math.max(1, ...impactRows.map((row) => Math.max(row.before ?? 0, row.after ?? 0)))
    : 1;
  return (
    <View style={styles.card} testID={props.testID}>
      <View style={styles.header}>
        {/* In compare mode the window sits under the title, so every card keeps one header line beside its segments. */}
        <View style={props.impact ? styles.titleStacked : styles.title}>
          <Text variant="heading" numberOfLines={1} style={styles.ink}>
            {t(`deploymentTelemetry.product.cards.${card.id}`)}
          </Text>
          {props.impact ? (
            <Text variant="micro" numberOfLines={1} style={styles.quiet}>
              {props.impact.eachSide}
            </Text>
          ) : null}
        </View>
        {compare ? null : (
          <SegmentedTabBar<ProductBreakdownSegment>
            compact
            segmentSizing="content"
            testIDPrefix={`${props.testID}.segment`}
            accessibilityLabel={t(`deploymentTelemetry.product.cards.${card.id}`)}
            activeTabId={segment}
            tabs={segmentTabs}
            onSelectTab={props.onSelectSegment}
          />
        )}
      </View>
      {card.id === 'devices' && (props.impact === null || props.impact.devices.length > 0) ? (
        <DeviceMix
          kinds={props.breakdowns.devices.kinds}
          impact={props.impact?.devices ?? null}
          locale={locale}
          testID={`${props.testID}.mix`}
        />
      ) : null}
      {empty ? (
        <Text variant="body" style={[styles.quiet, styles.emptyLine]} testID={`${props.testID}.empty`}>
          {t(`deploymentTelemetry.product.cards.empty.${card.id}`)}
        </Text>
      ) : <>
      <View style={styles.columns}>
        <Text variant="micro" style={[styles.quiet, styles.grow]}>
          {card.column(segment)}
        </Text>
        {showConversion && !props.impact ? (
          <Text variant="micro" style={[styles.quiet, styles.delta]}>
            {t('deploymentTelemetry.product.cards.events')}
          </Text>
        ) : null}
        <Text variant="micro" style={styles.quiet}>
          {props.impact
            ? t('deploymentTelemetry.product.cards.columns.beforeAfter', {
                unit: card.unit(),
              })
            : card.unit()}
        </Text>
        <Text variant="micro" style={[styles.quiet, styles.shareColumn]}>
          {props.impact
            ? t('deploymentTelemetry.product.cards.columns.change')
            : showConversion
              ? t('deploymentTelemetry.product.cards.columns.conversion')
              : ''}
        </Text>
      </View>
      <View style={card.id === 'devices' ? styles.rowsBesideMix : styles.rows}>
        {impactRows
          ? impactRows
              .slice(0, rowSlots)
              .map((row) => (
                <ImpactRow
                  key={row.key}
                  row={row}
                  max={impactMax}
                  mono={card.mono(segment)}
                  locale={locale}
                  testID={`${props.testID}.row.${row.key}`}
                />
              ))
          : compare ? (
            <SurfaceStateCard kind="empty" size="line" title={t('deploymentTelemetry.measurement.unknown')}
              testID={`${props.testID}.comparison-unavailable`} />
          ) : failure?.segment === segment ? (
            <SurfaceStateCard kind="unavailable" size="line" title={t('deploymentTelemetry.product.unavailable')}
              diagnosticCode={failure.code} action={{ label: t('common.retry'), onPress: () => setRetry({ read: readBreakdown, segment }) }} />
          ) : pending ? (
            <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />
          ) : list.rows
              .slice(0, rowSlots)
              .map((row) => (
                <BreakdownRow
                  key={row.key}
                  row={row}
                  max={max}
                  mono={card.mono(segment)}
                  locale={locale}
                  showConversion={showConversion}
                  state={
                    active === null
                      ? 'none'
                      : active.value !== row.key
                        ? active.operator === 'is'
                          ? 'sibling'
                          : 'none'
                        : active.operator === 'is'
                          ? 'chosen'
                          : 'excluded'
                  }
                  onPress={
                    dimension && row.key !== ANALYTICS_DIRECT_SOURCE_KEY
                      ? () =>
                          props.onFilter({
                            dimension,
                            operator: 'is',
                            value: row.key,
                          })
                      : null
                  }
                  testID={`${props.testID}.row.${row.key}`}
                />
              ))}
      </View>
      <View style={styles.footer}>
        {createView ? (
          <TextLinkButton
            testID={`${props.testID}.createView`}
            tone="quiet"
            size="meta"
            disabled={props.createViewBusy}
            onPress={createView}
            label={t('deploymentTelemetry.product.actions.createView')}
          />
        ) : null}
        {!props.impact && (list.total === null || list.total > rowSlots) ? (
          <TextLinkButton
            testID={`${props.testID}.all`}
            tone="quiet"
            size="meta"
            onPress={openAll}
            label={`${allLabel} →`}
          />
        ) : null}
      </View>
      </>}
    </View>
  );
}

type RowState = 'none' | 'chosen' | 'sibling' | 'excluded';

const BreakdownRow = React.memo(function BreakdownRow(
  props: Readonly<{
    row: ProductBreakdownRow;
    max: number;
    mono: boolean;
    locale: string;
    showConversion: boolean;
    state: RowState;
    onPress: (() => void) | null;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const { row, locale } = props;
  const tone = productRowDeltaTone(row.change);
  const fraction = row.value === null ? null : Math.max(0.02, row.value / props.max);
  const count = row.value === null ? '—' : formatProductCount(row.value, locale);
  const occurrences = row.occurrences === undefined ? null : formatProductCount(row.occurrences, locale);
  const rowLabel = productBreakdownKeyLabel(row.key);
  const labelParts = [rowLabel];
  if (props.showConversion && occurrences !== null) {
    labelParts.push(`${t('deploymentTelemetry.product.cards.events')}: ${occurrences}`,
      `${t('deploymentTelemetry.product.cards.columns.actors')}: ${count}`,
      `${t('deploymentTelemetry.product.cards.columns.conversion')}: ${formatProductShare(row.conversion ?? null, locale)}`);
  } else if (occurrences !== null) {
    labelParts.push(`${t('deploymentTelemetry.product.cards.events')}: ${occurrences}`);
  } else if (row.value !== null) {
    labelParts.push(count);
  }
  const label = (
    <View style={styles.rowLine}>
      <View style={styles.labelCell}>
        {fraction !== null ? (
          <View
            pointerEvents="none"
            style={[
              styles.whisper,
              props.state === 'chosen' ? styles.whisperChosen : null,
              props.state === 'excluded' ? styles.whisperExcluded : null,
              { width: `${fraction * 100}%` },
            ]}
          />
        ) : null}
        {props.state === 'chosen' ? (
          <Icon
            name="check"
            size={ICON_SIZE.xs}
            color={theme.colors.text.primary}
          />
        ) : null}
        <Text
          variant="body"
          numberOfLines={1}
          style={[
            styles.rowKey,
            props.mono ? styles.mono : styles.ink,
            props.state === 'sibling' ? styles.quiet : null,
            props.state === 'excluded' ? styles.struck : null,
          ]}
        >
          {productBreakdownKeyLabel(row.key)}
        </Text>
        {!props.showConversion && occurrences !== null ? (
          <Text variant="micro" style={styles.quiet}>
            {`${occurrences} ${t('deploymentTelemetry.product.cards.events')}`}
          </Text>
        ) : null}
      </View>
      <Text
        variant="micro"
        style={[
          styles.delta,
          tone === 'danger'
            ? styles.danger
            : tone === 'warning'
              ? styles.warning
              : styles.quiet,
        ]}
      >
        {props.showConversion ? occurrences : formatProductChange(row.change, locale)}
      </Text>
      <Text
        variant="body"
        style={[
          styles.count,
          props.state === 'sibling' ? styles.quiet : styles.ink,
        ]}
      >
        {count}
      </Text>
      <Text testID={`${props.testID}.share`} variant="meta" style={[styles.quiet, styles.shareColumn]}>
        {formatProductShare(
          props.showConversion ? (row.conversion ?? null) : row.share,
          locale,
        )}
      </Text>
    </View>
  );
  if (!props.onPress) return <View testID={props.testID}>{label}</View>;
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      aria-pressed={props.state === 'chosen'}
      accessibilityLabel={labelParts.join(', ')}
      onPress={props.onPress}
      style={({ hovered }: Readonly<{ pressed: boolean; hovered?: boolean }>) => [
        styles.rowPress,
        hovered ? styles.rowHover : null,
      ]}
    >
      {label}
    </Pressable>
  );
});

function ImpactRow(
  props: Readonly<{
    row: ProductImpactRow;
    max: number;
    mono: boolean;
    locale: string;
    testID: string;
  }>,
) {
  const { row, locale } = props;
  const { before, after } = row;
  const tone = productRowDeltaTone(row.change);
  const regressed = tone !== 'quiet';
  return (
    <View style={styles.rowLine} testID={props.testID}>
      <View style={styles.labelCell}>
        {after !== null ? (
          <View pointerEvents="none" style={[styles.whisper, { width: `${Math.max(0.02, after / props.max) * 100}%` }]} />
        ) : null}
        {/* The part lost after the deploy reads as its own quieter stretch, amber when it regressed. */}
        {before !== null && after !== null && before > after ? (
          <View
            pointerEvents="none"
            style={[
              styles.lost,
              regressed ? styles.lostRegressed : null,
              {
                left: `${(after / props.max) * 100}%`,
                width: `${((before - after) / props.max) * 100}%`,
              },
            ]}
          />
        ) : null}
        <Text
          variant="body"
          numberOfLines={1}
          style={[styles.rowKey, props.mono ? styles.mono : styles.ink]}
        >
          {productBreakdownKeyLabel(row.key)}
        </Text>
      </View>
      <Text variant="body" style={styles.count}>
        <Text
          variant="body"
          style={styles.quiet}
        >{`${before === null ? '—' : formatProductCount(before, locale)} → `}</Text>
        {after === null ? '—' : formatProductCount(after, locale)}
      </Text>
      <View style={[styles.shareColumn, styles.pillCell]}>
        <Text
          variant="micro"
          style={[
            styles.pill,
            regressed ? styles.pillRegressed : null,
            tone === 'danger'
              ? styles.danger
              : tone === 'warning'
                ? styles.warning
                : styles.quiet,
          ]}
        >
          {formatProductChange(row.change, locale)}
        </Text>
      </View>
    </View>
  );
}

const DEVICE_KINDS: readonly ProductDeviceKind[] = [
  'desktop',
  'mobile',
  'tablet',
];

/** One share split three ways reads as steps of the chart's own accent, strongest first (lab `native-analytics-1202`). */
const DEVICE_TONES = [0.85, 0.5, 0.24] as const;

/** Devices' summary row: one segmented distribution bar, then its legend (`66% Desktop · 31% Mobile · 3% Tablet`). */
function DeviceMix(
  props: Readonly<{
    kinds: ProductBreakdowns['devices']['kinds'];
    impact:
      | readonly Readonly<{
          id: ProductDeviceKind;
          before: number;
          after: number;
        }>[]
      | null;
    locale: string;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const shares = DEVICE_KINDS.map((id) => {
    const kind = props.kinds.find((entry) => entry.id === id);
    const impact = props.impact?.find((entry) => entry.id === id);
    return { id, share: impact ? impact.after : kind ? kind.share : 0, impact, occurrences: kind?.occurrences };
  });
  return (
    <View style={styles.mix} testID={props.testID}>
      <View style={styles.mixBar}>
        {shares.map(({ id, share }, index) => share === null || share === 0 ? null : (
          <View
            key={id}
            style={[
              styles.mixSegment,
              {
                flexGrow: share,
                backgroundColor: theme.colors.text.link,
                opacity: DEVICE_TONES[index],
              },
            ]}
          />
        ))}
      </View>
      <View style={styles.mixLegend}>
        {shares.map(({ id, share, impact, occurrences }, index) => (
            <View key={id} style={styles.mixKey}>
              <View
                style={[styles.mixSwatch, { backgroundColor: theme.colors.text.link, opacity: DEVICE_TONES[index] }]}
              />
              <Text variant="micro" emphasis="semiBold" style={styles.ink}>
                {impact
                  ? `${Math.round(impact.before * 100)} → ${formatProductShare(impact.after, props.locale)}`
                  : formatProductShare(share, props.locale)}
              </Text>
              <Text variant="micro" style={styles.quiet}>
                {t(`deploymentTelemetry.product.cards.deviceKinds.${id}`)}
                {!props.impact && occurrences !== undefined
                  ? ` · ${formatProductCount(occurrences, props.locale)} ${t('deploymentTelemetry.product.cards.events')}`
                  : null}
              </Text>
            </View>
          ))}
      </View>
    </View>
  );
}

/** `All N →`: every row of one dimension with instant search; pressing a row filters the page (BRIEF §12). */
function ProductBreakdownDrawer(
  props: Readonly<{
    list: ProductBreakdownList;
    readPage?: (offset: number, signal: AbortSignal) => Promise<ProductBreakdownList> | null;
    mono: boolean;
    dimension: ProductFilterDimension | null;
    locale: string;
    onFilter: (filter: ProductFilter) => void;
    showConversion: boolean;
    testID: string;
    onClose: () => void;
  }>,
) {
  const [query, setQuery] = React.useState('');
  const [list, setList] = React.useState(props.list);
  const [loading, setLoading] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const inFlight = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => inFlight.current?.abort(), []);
  const { nextOffset } = list;
  const { readPage } = props;
  const canLoad = readPage !== undefined && nextOffset !== undefined;
  const loadMore = React.useCallback(() => {
    if (!readPage || nextOffset === undefined || inFlight.current) return;
    const controller = new AbortController();
    const pending = readPage(nextOffset, controller.signal);
    if (!pending) return;
    inFlight.current = controller;
    setLoading(true);
    setFailure(null);
    void pending.then((page) => {
      if (controller.signal.aborted) return;
      setList((current) => {
        const existing = new Set(current.rows.map((row) => row.key));
        return { ...page, rows: [...current.rows, ...page.rows.filter((row) => !existing.has(row.key))] };
      });
    }, (error: unknown) => {
      if (!controller.signal.aborted) setFailure(telemetryCaptureFailure(error).code);
    }).finally(() => {
      if (controller.signal.aborted) return;
      inFlight.current = null;
      setLoading(false);
    });
  }, [nextOffset, readPage]);
  const needle = query.trim().toLocaleLowerCase();
  const rows = React.useMemo(
    () => needle === '' ? list.rows : list.rows.filter((row) => productBreakdownKeyLabel(row.key).toLocaleLowerCase().includes(needle)),
    [needle, list.rows],
  );
  const max = React.useMemo(() => Math.max(1, ...list.rows.map((row) => row.value ?? 0)), [list.rows]);
  const { dimension, onFilter, onClose, mono, locale, showConversion, testID } = props;
  const listEmptyComponent = canLoad ? undefined : (
    <Text variant="meta" style={styles.quiet}>
      {t('deploymentTelemetry.product.cards.noMatch')}
    </Text>
  );
  const continuation = failure ? (
    <SurfaceStateCard kind="unavailable" size="line" title={t('deploymentTelemetry.product.unavailable')}
      diagnosticCode={failure} action={{ label: t('common.retry'), onPress: loadMore }} />
  ) : loading ? (
    <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />
  ) : canLoad ? (
    <TextLinkButton testID={`${testID}.more`} tone="quiet" size="meta" label={t('common.loadMore')} onPress={loadMore} />
  ) : null;
  const renderBreakdownItem = React.useCallback(
    ({ item }: Readonly<{ item: typeof rows[number] }>) => (
      <BreakdownRow
        row={item}
        max={max}
        mono={mono}
        locale={locale}
        showConversion={showConversion}
        state="none"
        testID={`${testID}.row.${item.key}`}
        onPress={
          dimension && item.key !== ANALYTICS_DIRECT_SOURCE_KEY
            ? () => {
                onFilter({ dimension, operator: 'is', value: item.key });
                onClose();
              }
            : null
        }
      />
    ),
    [dimension, locale, max, mono, onClose, onFilter, showConversion, testID],
  );
  return (
    <View style={[deploymentSheetStyles.body, styles.drawer]} testID={testID}>
      <CompactSearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t('deploymentTelemetry.product.cards.search')}
        testID={`${testID}.search`}
        autoFocus
      />
      <VirtualizedList
        data={rows}
        keyExtractor={breakdownRowKeyExtractor}
        testID={`${testID}.list`}
        ListEmptyComponent={listEmptyComponent}
        renderItem={renderBreakdownItem}
      />
      {continuation}
    </View>
  );
}

const breakdownRowKeyExtractor = (row: Readonly<{ key: string }>) => row.key;

const styles = StyleSheet.create((theme) => ({
  // An untitled card opens a step below its edge, as the Metrics tab's charts do.
  card: { gap: theme.space.s8, flexGrow: 1, paddingTop: theme.space.s8 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    flexWrap: 'wrap',
  },
  title: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s8,
    flexShrink: 1,
  },
  titleStacked: { flexShrink: 1, minWidth: 0 },
  columns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    paddingTop: theme.space.s4,
  },
  grow: { flexGrow: 1 },
  emptyLine: { paddingBottom: theme.space.s8 },
  // The reserved rows hold their height whatever the segment or filter returns.
  rows: { minHeight: PRODUCT_BREAKDOWN_ROWS * ROW_HEIGHT_PX },
  rowsBesideMix: { minHeight: (PRODUCT_BREAKDOWN_ROWS - 1) * ROW_HEIGHT_PX },
  rowPress: { borderRadius: theme.borderRadius.sm },
  rowHover: { backgroundColor: theme.colors.surface.hover },
  rowLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    minHeight: ROW_HEIGHT_PX,
  },
  labelCell: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    paddingHorizontal: theme.space.s8,
    minHeight: 28,
    position: 'relative',
  },
  // A long page or source gives way, so the figures keep their columns on a phone.
  rowKey: { flexShrink: 1, minWidth: 0 },
  whisper: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.text.primary,
    opacity: 0.06,
  },
  whisperChosen: { opacity: 0.14 },
  whisperExcluded: { opacity: 0.04 },
  lost: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    backgroundColor: theme.colors.text.primary,
    opacity: 0.03,
  },
  lostRegressed: {
    backgroundColor: theme.colors.state.warning.foreground,
    opacity: 0.16,
  },
  ink: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  struck: {
    textDecorationLine: 'line-through',
    color: theme.colors.text.secondary,
  },
  mono: { ...Typography.mono(), color: theme.colors.text.primary },
  warning: { color: theme.colors.state.warning.textForeground },
  danger: { color: theme.colors.state.danger.textForeground },
  delta: { minWidth: 40, textAlign: 'right', fontVariant: ['tabular-nums'] },
  count: {
    minWidth: 64,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
    color: theme.colors.text.primary,
  },
  shareColumn: {
    minWidth: 48,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  pillCell: { alignItems: 'flex-end' },
  pill: {
    paddingHorizontal: theme.space.s6,
    paddingVertical: theme.space.s2,
    borderRadius: theme.borderRadius.sm,
    overflow: 'hidden',
    fontVariant: ['tabular-nums'],
  },
  pillRegressed: { backgroundColor: theme.colors.state.warning.background },
  footer: { minHeight: 24, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: theme.space.s8 },
  // One row slot less the card's gap above it, so the mix and a row are interchangeable; a legend that wraps (a phone's
  // before and after shares) takes the second line it needs.
  mix: { gap: theme.space.s6, minHeight: ROW_HEIGHT_PX - theme.space.s8, justifyContent: 'center' },
  mixBar: {
    flexDirection: 'row',
    height: 6,
    gap: 2,
    borderRadius: 3,
    overflow: 'hidden',
  },
  mixSegment: { height: 6 },
  mixLegend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12, rowGap: theme.space.s4 },
  mixKey: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  mixSwatch: { width: 8, height: 8, borderRadius: 2 },
  drawer: { gap: theme.space.s12, minHeight: 420, flexGrow: 1 },
}));
