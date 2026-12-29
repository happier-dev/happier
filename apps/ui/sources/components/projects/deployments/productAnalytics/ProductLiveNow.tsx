import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  StackedSeriesChart,
  type HappierSeries,
} from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatExactChartTime } from '@/utils/datetime/formatMoment';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

import { formatProductCount } from './productAnalyticsFormat';
import type { ProductLiveNow as LiveNow } from './productAnalyticsModel';

const PANEL_WIDTH_PX = 720;
const MINUTE_MS = 60_000;

/**
 * `● 142 live now` and its panel (BRIEF §13), or `Last visit 1h ago` while nobody is there: a button; open, a glass panel anchored under it holds
 * the last 30 one-minute buckets (the live one accent-filled), Active pages and the Incoming stream. Everything in it
 * is the same pushed value the page reads: one tick moves the count, the live bar and the stream together. Esc,
 * pressing again or pressing outside closes it.
 */
export function ProductLiveNowButton(
  props: Readonly<{
    live: LiveNow | null;
    onOpenChange?: (open: boolean) => void;
    failure?: string | null;
    onRetry?: () => void;
    lastEventAt: number | null;
    now: number;
    scopeName: string;
    locale: string;
    phone: boolean;
    testID: string;
  }>,
) {
  const anchor = React.useRef<View | null>(null);
  const [open, setOpen] = React.useState(false);
  const { onOpenChange } = props;
  const changeOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  // A responsive layout change can replace the anchored surface.
  React.useEffect(() => () => onOpenChange?.(false), [onOpenChange]);
  const activeVisitors = props.live?.minutes.at(-1)?.visitors;
  const someoneLive = activeVisitors != null && activeVisitors > 0;
  const label = someoneLive
    ? t('deploymentTelemetry.product.live.count', { count: formatProductCount(activeVisitors, props.locale) })
    : props.lastEventAt !== null
      ? t('deploymentTelemetry.product.live.lastEvent', { age: formatRelativeTimeShort(props.lastEventAt, props.now) })
      : t('deploymentTelemetry.product.live.title');
  return (
    <View style={styles.line}>
      <View ref={anchor} collapsable={false}>
        <Pressable
          testID={props.testID}
          accessibilityRole="button"
          aria-expanded={open}
          accessibilityLabel={label}
          onPress={() => changeOpen(!open)}
          style={({ hovered }: Readonly<{ pressed: boolean; hovered?: boolean }>) => [
            styles.pill,
            props.phone ? styles.pillOnEdge : null,
            open || hovered ? styles.pillOn : null,
          ]}
        >
          {someoneLive ? <View style={styles.dot} testID={`${props.testID}.dot`} /> : null}
          <Text variant="meta" emphasis={someoneLive ? 'semiBold' : undefined} style={someoneLive ? styles.count : styles.quiet} numberOfLines={1}>
            {label}
          </Text>
        </Pressable>
      </View>
      <Popover
        open={open}
        anchor={{ kind: 'view', ref: anchor }}
        placement="bottom"
        gap={6}
        edgePadding={8}
        portal={{
          web: true,
          native: true,
          matchAnchorWidth: false,
          anchorAlign: 'end',
        }}
        maxWidthCap={PANEL_WIDTH_PX}
        minWidth={props.phone ? 0 : PANEL_WIDTH_PX}
        phonePresentation="sheet"
        accessibilityLabel={t('deploymentTelemetry.product.live.title')}
        backdrop={{ enabled: true, blockOutsidePointerEvents: false }}
        onRequestClose={() => changeOpen(false)}
      >
        {({ maxHeight }) => (
          <FloatingOverlay
            surfaceChrome="theme"
            maxHeight={maxHeight}
            containerStyle={styles.panelFrame}
          >
            {props.live ? <LiveNowPanel
              live={props.live}
              now={props.now}
              scopeName={props.scopeName}
              locale={props.locale}
              phone={props.phone}
              onClose={() => changeOpen(false)}
              testID={`${props.testID}.panel`}
            /> : <SurfaceStateCard
              kind={props.failure ? 'unavailable' : 'loading'}
              title={t(props.failure ? 'deploymentTelemetry.product.unavailable' : 'common.loading')}
              diagnosticCode={props.failure}
              action={props.failure && props.onRetry ? { label: t('common.retry'), onPress: props.onRetry } : undefined}
            />}
          </FloatingOverlay>
        )}
      </Popover>
    </View>
  );
}

function LiveNowPanel(
  props: Readonly<{
    live: LiveNow;
    now: number;
    scopeName: string;
    locale: string;
    phone: boolean;
    onClose: () => void;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const chartTheme = usePluginUiTheme(theme);
  const { live, locale } = props;
  const [selected, setSelected] = React.useState<number | null>(null);
  const [pausedStream, setPausedStream] = React.useState<
    LiveNow['incoming'] | null
  >(null);
  const incoming = pausedStream ?? live.incoming;
  const columnStyle = [styles.column, props.phone ? null : styles.columnDesktop];
  const series = React.useMemo<readonly HappierSeries[]>(
    () => [
      {
        id: 'visitors',
        label: t('deploymentTelemetry.product.live.activeVisitors'),
        points: live.minutes.map(({ at, visitors }) => ({
          id: String(at),
          x: at,
          y: visitors,
          label: formatWithCachedDateTimeFormatter(at, locale, {
            hour: 'numeric',
            minute: '2-digit',
          }),
        })),
      },
    ],
    [live.minutes, locale],
  );
  const last = live.minutes.at(-1);
  const readout = (selected === null ? undefined : live.minutes.find(({ at }) => at === selected)) ?? last;
  const readoutAt = readout?.at ?? Math.floor(props.now / MINUTE_MS) * MINUTE_MS;
  const halfway = Math.floor(live.minutes.length / 2);
  const maxPageVisitors = Math.max(1, ...live.activePages.map((page) => page.value ?? 0));
  return (
    <View style={styles.panel} testID={props.testID}>
      <View style={styles.panelHead}>
        <View>
          <Text variant="heading" style={styles.ink}>
            {t('deploymentTelemetry.product.live.title')}
          </Text>
          <Text variant="meta" style={styles.quiet}>
            {t('deploymentTelemetry.product.live.scope', {
              name: props.scopeName,
            })}
          </Text>
        </View>
        <IconButton
          testID={`${props.testID}.close`}
          iconName="x"
          variant="plain"
          accessibilityLabel={t('deploymentTelemetry.product.live.close')}
          onPress={props.onClose}
        />
      </View>
      {/* Scrubbing rewrites this line, so nothing floats over the bars. */}
      <View style={styles.readout} testID={`${props.testID}.readout`}>
        <Text variant="title" style={styles.tabular}>
          {readout?.visitors == null ? '—' : formatProductCount(readout.visitors, locale)}
        </Text>
        <Text variant="meta" style={styles.quiet}>
          {t('deploymentTelemetry.product.live.activeVisitors')}
        </Text>
        <Text variant="heading" style={[styles.tabular, styles.quietFigure]}>
          {formatProductCount(readout?.events ?? 0, locale)}
        </Text>
        <Text variant="meta" style={styles.quiet}>
          {t('deploymentTelemetry.product.live.eventsPerMinute')}
        </Text>
        <View style={styles.grow} />
        <Text variant="meta" style={styles.quiet}>
          {formatWithCachedDateTimeFormatter(readoutAt, locale, {
            hour: 'numeric',
            minute: '2-digit',
          })}
          {readout === last ? (
            <Text
              variant="meta"
              style={styles.live}
            >{` · ${t('deploymentTelemetry.product.live.now')}`}</Text>
          ) : null}
        </Text>
      </View>
      <StackedSeriesChart
        theme={chartTheme}
        label={t('deploymentTelemetry.product.live.title')}
        series={series}
        variant="bar"
        size="full"
        viewportHeight={props.phone ? 88 : 120}
        coordinateFormatter={(at) => formatExactChartTime(at, locale)}
        showLegend={false}
        showReadout={false}
        showGrid
        barEmphasis="last"
        valuesLabel=""
        onSelect={(id) => setSelected(Number(id))}
        axisTicks={[
          {
            label: t('deploymentTelemetry.product.live.minutesAgo', {
              count: live.minutes.length,
            }),
            bucket: 0,
          },
          {
            label: t('deploymentTelemetry.product.live.minutesAgo', {
              count: live.minutes.length - halfway,
            }),
            bucket: halfway,
          },
          {
            label: t('deploymentTelemetry.product.live.now'),
            bucket: live.minutes.length - 1,
          },
        ]}
        testID={`${props.testID}.bars`}
      />
      <View style={[styles.columns, props.phone ? styles.columnsPhone : null]}>
        <View style={columnStyle}>
          <View style={styles.columnHead}>
            <Text variant="micro" style={styles.quiet}>
              {t('deploymentTelemetry.product.live.activePages')}
            </Text>
            <Text variant="micro" style={styles.quiet}>
              {t('deploymentTelemetry.product.live.visitors')}
            </Text>
          </View>
          {live.activePages.slice(0, 5).map((page) => (
            <View key={page.key} style={styles.pageRow}>
              <View style={styles.pageLabel}>
                {page.value !== null && (
                  <View
                    pointerEvents="none"
                    style={[
                      styles.whisper,
                      { width: `${Math.max(0.04, page.value / maxPageVisitors) * 100}%` },
                    ]}
                  />
                )}
                <Text variant="body" numberOfLines={1} style={styles.ink}>
                  {page.key}
                </Text>
              </View>
              <Text variant="body" emphasis="semiBold" style={styles.tabular}>
                {page.value === null ? '—' : formatProductCount(page.value, locale)}
              </Text>
            </View>
          ))}
        </View>
        {/* The stream holds still while the pointer rests on it, so a row can be read. */}
        <Pressable
          style={columnStyle}
          onHoverIn={() => setPausedStream(live.incoming)}
          onHoverOut={() => setPausedStream(null)}
          testID={`${props.testID}.incoming`}
        >
          <Text variant="micro" style={styles.quiet}>
            {t('deploymentTelemetry.product.live.incoming')}
          </Text>
          {incoming.slice(0, 6).map((event) => (
            <View key={event.id} style={styles.eventRow}>
              <View
                style={[
                  styles.eventDot,
                  event.event === '$pageview' ? styles.eventDotQuiet : null,
                ]}
              />
              <Text
                variant="body"
                numberOfLines={1}
                style={[
                  styles.eventName,
                  event.event === '$pageview' ? styles.ink : styles.mono,
                ]}
              >
                {event.event === '$pageview'
                  ? (event.path ?? event.event)
                  : event.event}
              </Text>
              <Text
                variant="meta"
                numberOfLines={1}
                style={[styles.quiet, styles.eventDetail]}
              >
                {event.detail}
              </Text>
              <Text variant="meta" style={[styles.quiet, styles.age]}>
                {formatRelativeTimeShort(event.at, props.now)}
              </Text>
            </View>
          ))}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minHeight: 28,
    paddingHorizontal: theme.space.s8,
    borderRadius: theme.borderRadius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  // On a phone the count leads its line, so its dot stands on the page's edge and the pill reaches into the margin.
  pillOnEdge: { marginLeft: -(theme.space.s8 + StyleSheet.hairlineWidth) },
  pillOn: {
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.hover,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.colors.state.success.foreground,
  },
  count: {
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
    minWidth: 24,
  },
  quiet: { color: theme.colors.text.secondary },
  quietFigure: { color: theme.colors.text.secondary },
  ink: { color: theme.colors.text.primary },
  live: { color: theme.colors.state.success.textForeground },
  mono: { ...Typography.mono(), color: theme.colors.text.primary },
  tabular: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  grow: { flexGrow: 1 },
  panelFrame: { padding: theme.space.s16 },
  panel: { gap: theme.space.s12 },
  panelHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  readout: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s6,
    flexWrap: 'wrap',
  },
  columns: {
    flexDirection: 'row',
    gap: theme.space.s24,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.divider,
  },
  columnsPhone: { flexDirection: 'column' },
  column: { minWidth: 0, gap: theme.space.s6 },
  columnDesktop: { flexGrow: 1, flexBasis: 0 },
  columnHead: { flexDirection: 'row', justifyContent: 'space-between' },
  pageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    minHeight: 28,
  },
  pageLabel: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    minHeight: 24,
    justifyContent: 'center',
    paddingHorizontal: theme.space.s8,
  },
  whisper: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.text.link,
    opacity: 0.18,
  },
  eventRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minHeight: 26,
  },
  eventDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: theme.colors.text.link,
  },
  eventDotQuiet: { backgroundColor: theme.colors.text.tertiary },
  eventName: { flexShrink: 1 },
  eventDetail: { flexGrow: 1, flexShrink: 1, textAlign: 'right' },
  age: { minWidth: 48, textAlign: 'right', fontVariant: ['tabular-nums'] },
}));
