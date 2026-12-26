import * as React from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Line, Polygon } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { showDeploymentSheet } from '../deploymentSheet';
import { ProductFunnelEditor } from './ProductFunnelEditor';
import {
  formatProductCount,
  formatProductMedian,
  formatProductPoints,
  formatProductShare,
  formatProductValue,
} from './productAnalyticsFormat';
import type {
  ProductDeployImpact,
  ProductFilter,
  ProductFunnel,
  ProductFunnelEdit,
  ProductFunnelOption,
  ProductFunnelStep,
} from './productAnalyticsModel';

export type ProductFunnelStatus =
  | Readonly<{ kind: 'reading' }>
  | Readonly<{ kind: 'failed'; code: string; detail?: string }>;

const PAGEVIEW = '$pageview';
/** The step name column and the figures column; the drop ribbon between two steps spans exactly their track. */
const STEP_NAME_WIDTH_PX = 220;
const FIGURES_WIDTH_PX = 184;
const DROP_HEIGHT_PX = 30;
/** A wedge at least this wide holds its words inside, ending at the earlier bar's end; a narrower one sets them after it. */
const WORDS_INSIDE_WEDGE_FROM = 0.5;

/** The drop words sit low in the lost wedge, where the dashed edge has already moved left (BRIEF §12 funnel). */
function dropWordsPlacement(from: number, to: number): StyleProp<ViewStyle> {
  return from - to >= WORDS_INSIDE_WEDGE_FROM
    ? [styles.dropWords, styles.dropWordsInside, { left: `${to * 100}%`, right: `${(1 - from) * 100}%` }]
    : [styles.dropWords, { left: `${from * 100}%`, right: 0 }];
}

function stepTitle(step: Pick<ProductFunnelStep, 'event' | 'path'>): string {
  return step.event === PAGEVIEW && step.path
    ? t('deploymentTelemetry.product.funnel.visited', { path: step.path })
    : step.event;
}

/**
 * The Environment's funnels (BRIEF §5): the measured funnel as horizontal stepped bars on one shared track, each fill
 * the step's share of step 1 with the previous period as a ghost outline, a quiet drop line between steps, and the
 * conversion footer. With more than one named funnel, a pill strip under the title switches which one is measured.
 * In deploy-impact mode each step shows the earlier release's lane over the later one's.
 */
export function ProductFunnelCard(
  props: Readonly<{
    funnel: ProductFunnel | null;
    actorsAvailable: boolean;
    windowLabel: string;
    impact: Extract<ProductDeployImpact, { kind: 'compared' }> | null;
    eachSide: string | null;
    locale: string;
    phone: boolean;
    onFilter: (filter: ProductFilter) => void;
    /** The Environment's named funnels and the one `funnel` measures. */
    funnels: readonly ProductFunnelOption[];
    activeFunnelId: string | null;
    onSelectFunnel?: (funnelId: string) => void;
    onSaveFunnel: ((edit: ProductFunnelEdit) => Promise<void>) | null;
    onDeleteFunnel: ((funnelId: string) => Promise<void>) | null;
    onReloadFunnel?: () => void;
    status?: ProductFunnelStatus;
    onRetry?: () => void;
    readEventNames?: (signal: AbortSignal) => Promise<readonly string[]>;
    testID: string;
  }>,
) {
  const { funnel, locale, impact, funnels } = props;
  const onSave = props.onSaveFunnel;
  const onDelete = props.onDeleteFunnel;
  const active = funnels.find((entry) => entry.id === props.activeFunnelId) ?? funnels[0] ?? null;
  const openEditor = onSave && !impact
    ? (target: ProductFunnelOption | null) =>
        showDeploymentSheet({
          component: ProductFunnelEditor,
          props: {
            funnelId: target?.id || null,
            initialName: target?.name ?? '',
            fallbackName: target?.name || t('deploymentTelemetry.product.funnel.defaultName', { count: funnels.length + 1 }),
            initial: target ? target.steps : [],
            onSave,
            onReload: props.onReloadFunnel,
            // The owner keeps the Environment's last funnel; deleting is offered only while another remains.
            onDelete: target?.id && onDelete && funnels.length > 1 ? () => onDelete(target.id) : null,
            readEventNames: props.readEventNames,
            testID: `${props.testID}.editor`,
          },
          title: target
            ? t('deploymentTelemetry.product.funnel.editorTitle')
            : t('deploymentTelemetry.product.funnel.newFunnel'),
          subtitle: t('deploymentTelemetry.product.funnel.editorDescription'),
          testID: `${props.testID}.editor.sheet`,
        })
    : undefined;
  const funnelTabs = React.useMemo(
    () => funnels.map((entry) => ({ id: entry.id, label: entry.name })),
    [funnels],
  );
  const switcher = funnels.length > 1 && active ? (
    <SegmentedTabBar
      presentation="pills"
      compact
      segmentSizing="content"
      testIDPrefix={`${props.testID}.funnels`}
      accessibilityLabel={t('deploymentTelemetry.product.funnel.title')}
      activeTabId={active.id}
      tabs={funnelTabs}
      onSelectTab={(id) => props.onSelectFunnel?.(id)}
    />
  ) : null;
  const header = (
    <View style={styles.header}>
      <View style={styles.title}>
        <Text variant="heading" style={styles.ink}>
          {t('deploymentTelemetry.product.funnel.title')}
        </Text>
        <Text variant="meta" style={styles.quiet}>
          {impact && props.eachSide
            ? props.eachSide
            : funnel
              ? t('deploymentTelemetry.product.funnel.steps', {
                  count: funnel.steps.length,
                })
              : ''}
        </Text>
      </View>
      <View style={styles.headerEnd}>
        {funnel && !props.phone ? (
          <View style={styles.legend}>
            <View
              style={[styles.key, impact ? styles.keyBefore : styles.keyFill]}
            />
            <Text variant="micro" style={styles.quiet}>
              {impact
                ? impact.before.version
                : t('deploymentTelemetry.product.funnel.thisPeriod')}
            </Text>
            <View
              style={[styles.key, impact ? styles.keyFill : styles.keyGhost]}
            />
            <Text variant="micro" style={styles.quiet}>
              {impact
                ? impact.after.version
                : t('deploymentTelemetry.product.funnel.previous', {
                    window: props.windowLabel,
                  })}
            </Text>
          </View>
        ) : null}
        {openEditor && funnel ? (
          <>
            {/* A link starts its own line (`alignSelf`), so a box lets the row centre it beside the button. */}
            <View>
              <TextLinkButton
                testID={`${props.testID}.new`}
                label={t('deploymentTelemetry.product.funnel.newFunnel')}
                tone="quiet"
                size="meta"
                onPress={() => openEditor(null)}
              />
            </View>
            <RoundButton
              size="small"
              display="secondary"
              testID={`${props.testID}.edit`}
              title={t('deploymentTelemetry.product.funnel.edit')}
              // A page without the named list (fixtures) edits the measured funnel's own steps as a new one.
              onPress={() => openEditor(active ?? {
                id: '',
                name: '',
                steps: funnel.steps.map((step) => ({ event: step.event, path: step.path ?? '' })),
              })}
            />
          </>
        ) : null}
      </View>
    </View>
  );
  const { status, onRetry } = props;
  if (status && !impact) {
    return (
      <View style={styles.card} testID={props.testID}>
        {header}
        {switcher}
        {status.kind === 'failed' ? (
          <SurfaceStateCard
            kind="unavailable"
            size="line"
            title={t('common.unavailable')}
            diagnosticCode={status.code}
            diagnosticDetail={status.detail}
            action={onRetry ? { label: t('common.retry'), onPress: onRetry } : undefined}
            testID={`${props.testID}.unavailable`}
          />
        ) : (
          <SurfaceStateCard
            kind="loading"
            size="line"
            title={t('common.loading')}
            testID={`${props.testID}.reading`}
          />
        )}
      </View>
    );
  }
  if (impact && !impact.funnel) {
    return (
      <View style={styles.card} testID={props.testID}>
        {header}
        {switcher}
        <SurfaceStateCard kind="empty" size="line" title={t('deploymentTelemetry.measurement.unknown')}
          testID={`${props.testID}.comparison-unavailable`} />
      </View>
    );
  }
  if (!props.actorsAvailable && !impact) {
    return (
      <View style={styles.card} testID={props.testID}>
        {header}
        {switcher}
        <SurfaceStateCard
          kind="empty"
          size="line"
          title={t('deploymentTelemetry.product.funnel.noActors')}
          testID={`${props.testID}.no-actors`}
        />
      </View>
    );
  }
  if (!funnel) {
    return (
      <View style={styles.card} testID={props.testID}>
        {header}
        <SurfaceStateCard
          kind="empty"
          size="line"
          testID={`${props.testID}.none`}
          title={t('deploymentTelemetry.product.funnel.noneTitle')}
          reason={t('deploymentTelemetry.product.funnel.noneBody')}
          {...(openEditor
            ? {
                action: {
                  label: t('deploymentTelemetry.product.funnel.define'),
                  onPress: () => openEditor(null),
                },
              }
            : {})}
        />
      </View>
    );
  }
  const last = funnel.steps[funnel.steps.length - 1]!;
  // The share each bar draws: the later release's lane while comparing, otherwise this period's fill.
  const shareAt = (index: number) =>
    (impact ? impact.funnel?.[index]?.after : funnel.steps[index]!.conversionFromStart) ?? 0;
  const pair = (values: Readonly<{ before: number | null; after: number | null }> | undefined | null,
    format: (value: number | null) => string) => values ? `${format(values.before)} → ${format(values.after)}` : '—';
  return (
    <View style={styles.card} testID={props.testID}>
      {header}
      {switcher}
      <View style={styles.steps}>
        {funnel.steps.map((step, index) => {
          const lanes = impact?.funnel?.[index] ?? null;
          if (impact && !lanes) return null;
          const count = impact ? pair(lanes?.actors, (value) => value === null ? '—' : formatProductCount(value, locale))
            : formatProductCount(step.actors, locale);
          const drop = impact ? pair(lanes?.dropoffFromPrevious, (value) => formatProductShare(value, locale, true))
            : step.dropoffFromPrevious === null ? null : formatProductShare(step.dropoffFromPrevious, locale, true);
          const seconds = impact ? pair(lanes?.medianSecondsFromPrevious, (value) => formatProductMedian(value, locale))
            : step.medianSecondsFromPrevious === null ? null : formatProductMedian(step.medianSecondsFromPrevious, locale);
          const figures = (
                  <View style={[styles.figures, props.phone ? styles.figuresPhone : null]}>
                    {lanes ? (
                      <>
                        <Text variant="body" style={styles.tabular}>
                          <Text
                            variant="body"
                            style={styles.quiet}
                          >{`${formatProductValue('conversionRate', lanes.before, locale)} → `}</Text>
                          {formatProductValue(
                            'conversionRate',
                            lanes.after,
                            locale,
                          )}
                        </Text>
                        <Text
                          variant="micro"
                          style={[
                            styles.delta,
                            props.phone ? styles.figureFitPhone : null,
                            lanes.after < lanes.before - 0.0005
                              ? styles.warning
                              : styles.quiet,
                          ]}
                        >
                          {index === 0
                            ? ''
                            : formatProductPoints(
                                lanes.after - lanes.before,
                                locale,
                              )}
                        </Text>
                      </>
                    ) : (
                      <>
                        <Text
                          variant="body"
                          emphasis="semiBold"
                          style={styles.tabular}
                        >
                          {formatProductCount(step.actors, locale)}
                        </Text>
                        <Text variant="meta" style={[styles.quiet, styles.share, props.phone ? styles.figureFitPhone : null]}>
                          {formatProductShare(step.conversionFromStart, locale, true)}
                        </Text>
                        <Text
                          variant="micro"
                          style={[styles.quiet, styles.delta, props.phone ? styles.figureFitPhone : null]}
                        >
                          {index === 0 ||
                          step.conversionFromStart === null ||
                          step.previousConversionFromStart === null
                            ? ''
                            : formatProductPoints(
                                step.conversionFromStart -
                                  step.previousConversionFromStart,
                                locale,
                              )}
                        </Text>
                      </>
                    )}
                  </View>
          );
          return (
            <React.Fragment key={`${index}:${step.event}:${step.path ?? ''}`}>
              {index > 0 ? (
                <View style={[styles.dropRow, props.phone ? null : styles.dropRowWide]}>
                  <View style={styles.dropTrack}>
                    <DropRibbon from={shareAt(index - 1)} to={shareAt(index)} />
                    {/* The words sit in the lost wedge, just past where the later bar ends. */}
                    <View style={dropWordsPlacement(shareAt(index - 1), shareAt(index))}>
                <Text
                  variant="micro"
                  numberOfLines={1}
                  style={styles.quiet}
                  testID={`${props.testID}.drop.${index}`}
                >
                  {[
                    drop === null ? null : t('deploymentTelemetry.product.funnel.drop', { share: drop }),
                    seconds === null ? null : t('deploymentTelemetry.product.funnel.median', { time: seconds }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                    </View>
                  </View>
                </View>
              ) : null}
              <Pressable
                testID={`${props.testID}.step.${index}`}
                accessibilityRole="button"
                accessibilityLabel={`${index + 1}. ${stepTitle(step)}: ${count}`}
                onPress={() =>
                  props.onFilter(
                    step.event === PAGEVIEW && step.path
                      ? { dimension: 'page', operator: 'is', value: step.path }
                      : {
                          dimension: 'event',
                          operator: 'is',
                          value: step.event,
                        },
                  )
                }
                style={({ hovered }: Readonly<{ pressed: boolean; hovered?: boolean }>) => [
                  styles.step,
                  props.phone ? styles.stepPhone : null,
                  hovered ? styles.stepHover : null,
                ]}
              >
                <View style={[styles.stepName, props.phone ? styles.stepNamePhone : null]}>
                  <Text variant="micro" style={[styles.quiet, styles.index]}>
                    {index + 1}
                  </Text>
                  <View style={styles.stepWords}>
                    <Text
                      testID={`${props.testID}.step.${index}.title`}
                      variant="body"
                      numberOfLines={1}
                      style={
                        step.event === PAGEVIEW && step.path
                          ? styles.ink
                          : styles.mono
                      }
                    >
                      {stepTitle(step)}
                    </Text>
                    {step.event === PAGEVIEW && step.path ? (
                      <Text
                        testID={`${props.testID}.step.${index}.detail`}
                        variant="micro"
                        numberOfLines={1}
                        style={styles.monoQuiet}
                      >{`${PAGEVIEW} · path = ${step.path}`}</Text>
                    ) : step.condition ? (
                      <Text
                        testID={`${props.testID}.step.${index}.detail`}
                        variant="micro"
                        numberOfLines={1}
                        style={styles.monoQuiet}
                      >{`${step.condition.key} = ${step.condition.value}`}</Text>
                    ) : null}
                  </View>
                  {props.phone ? figures : null}
                </View>
                <View style={styles.track}>
                  {lanes ? (
                    <>
                      <View
                        style={[
                          styles.lane,
                          styles.laneBefore,
                          { width: `${Math.max(0.01, lanes.before) * 100}%` },
                        ]}
                      />
                      <View
                        style={[
                          styles.lane,
                          lanes.after < lanes.before
                            ? styles.laneRegressed
                            : styles.laneAfter,
                          { width: `${Math.max(0.01, lanes.after) * 100}%` },
                        ]}
                      />
                    </>
                  ) : (
                    <View style={styles.bar}>
                      <View
                        style={[
                          styles.fill,
                          {
                            width: step.conversionFromStart === null ? '0%' : `${Math.max(0.01, step.conversionFromStart) * 100}%`,
                          },
                        ]}
                      />
                      {/* The previous period draws over the fill as an outline with a tick at its end, so it reads
                          whether the step grew or shrank (BRIEF §12 funnel). */}
                      {step.previousConversionFromStart !== null ? (
                        <View
                          pointerEvents="none"
                          style={[
                            styles.ghost,
                            {
                              width: `${Math.max(0.01, step.previousConversionFromStart) * 100}%`,
                            },
                          ]}
                        />
                      ) : null}
                    </View>
                  )}
                </View>
                {props.phone ? null : figures}
              </Pressable>
            </React.Fragment>
          );
        })}
      </View>
      <View style={styles.footer}>
        <View style={styles.footerFacts}>
          <Text variant="meta" style={styles.quiet}>
            {`${t('deploymentTelemetry.product.funnel.converted')}  `}
            <Text variant="label" emphasis="semiBold" style={styles.tabular}>
              {impact?.funnel
                ? `${formatProductValue('conversionRate', impact.funnel[impact.funnel.length - 1]!.before, locale)} → ${formatProductValue(
                    'conversionRate',
                    impact.funnel[impact.funnel.length - 1]!.after,
                    locale,
                  )}`
                : formatProductShare(last.conversionFromStart, locale)}
            </Text>
          </Text>
          <Text variant="meta" style={styles.quiet}>
            {`${t('deploymentTelemetry.product.funnel.medianToConvert')}  `}
            <Text variant="label" emphasis="semiBold" style={styles.tabular}>
              {impact
                ? pair(impact.medianSecondsToConvert, (value) => formatProductMedian(value, locale))
                : formatProductMedian(funnel.medianSecondsToConvert, locale)}
            </Text>
          </Text>
        </View>
        <Text variant="micro" style={styles.quiet}>
          {impact
            ? `${impact.before.version} vs ${impact.after.version}`
            : t('deploymentTelemetry.product.funnel.scope', {
                window: props.windowLabel,
              })}
        </Text>
      </View>
    </View>
  );
}

/**
 * The ribbon between two steps (BRIEF §12 funnel): the share kept runs from the earlier bar's end down to the later
 * one's as a translucent wedge with a dashed edge, so the gap beside it is the drop-off.
 */
function DropRibbon(props: Readonly<{ from: number; to: number }>) {
  const { theme } = useUnistyles();
  const from = Math.max(0, Math.min(1, props.from)) * 100;
  const to = Math.max(0, Math.min(1, props.to)) * 100;
  return (
    <Svg
      pointerEvents="none"
      aria-hidden
      width="100%"
      height={DROP_HEIGHT_PX}
      viewBox={`0 0 100 ${DROP_HEIGHT_PX}`}
      preserveAspectRatio="none"
      style={StyleSheet.absoluteFill}
    >
      <Polygon
        points={`0,0 ${from},0 ${to},${DROP_HEIGHT_PX} 0,${DROP_HEIGHT_PX}`}
        fill={theme.colors.text.link}
        fillOpacity={0.08}
      />
      <Line
        x1={from}
        y1={0}
        x2={to}
        y2={DROP_HEIGHT_PX}
        stroke={theme.colors.text.tertiary}
        strokeWidth={1}
        strokeDasharray="2 3"
        vectorEffect="non-scaling-stroke"
      />
    </Svg>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { gap: theme.space.s12, paddingTop: theme.space.s8 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    flexWrap: 'wrap',
  },
  title: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8 },
  headerEnd: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  legend: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  key: { width: 14, height: 8, borderRadius: 2 },
  keyFill: { backgroundColor: theme.colors.text.link },
  keyBefore: { backgroundColor: theme.colors.text.tertiary },
  keyGhost: { borderWidth: 1, borderColor: theme.colors.text.tertiary },
  quiet: { color: theme.colors.text.secondary },
  ink: { color: theme.colors.text.primary },
  warning: { color: theme.colors.state.warning.textForeground },
  mono: { ...Typography.mono(), color: theme.colors.text.primary },
  monoQuiet: { ...Typography.mono(), color: theme.colors.text.secondary },
  tabular: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  steps: { gap: theme.space.s4 },
  step: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s16,
    minHeight: 44,
    borderRadius: theme.borderRadius.sm,
  },
  stepPhone: { flexWrap: 'wrap', rowGap: theme.space.s6 },
  stepHover: { backgroundColor: theme.colors.surface.hover },
  stepName: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    width: STEP_NAME_WIDTH_PX,
    flexShrink: 0,
  },
  stepWords: { flexShrink: 1, minWidth: 0 },
  index: { width: 18, textAlign: 'center', fontVariant: ['tabular-nums'] },
  track: { flexGrow: 1, flexBasis: 200, minWidth: 120, gap: 3 },
  bar: {
    height: 22,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.border.faint,
    justifyContent: 'center',
  },
  ghost: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.text.tertiary,
    borderRightWidth: 2,
    borderRightColor: theme.colors.text.primary,
  },
  fill: {
    height: 22,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.text.link,
    opacity: 0.85,
  },
  lane: { height: 9, borderRadius: theme.borderRadius.sm },
  laneBefore: { backgroundColor: theme.colors.text.tertiary, opacity: 0.6 },
  laneAfter: { backgroundColor: theme.colors.text.link },
  laneRegressed: { backgroundColor: theme.colors.state.warning.foreground },
  figures: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'flex-end',
    gap: theme.space.s8,
    width: FIGURES_WIDTH_PX,
  },
  // On a phone the figures sit beside the step name and the track runs beneath (BRIEF §10).
  figuresPhone: { width: 'auto', flexShrink: 0, marginLeft: 'auto' },
  share: { minWidth: 44, textAlign: 'right', fontVariant: ['tabular-nums'] },
  delta: { minWidth: 56, textAlign: 'right', fontVariant: ['tabular-nums'] },
  // A phone has no figures column to line up, so each figure takes only its own width and the step name keeps the rest (lab `native-analytics-1202` phone).
  figureFitPhone: { minWidth: 0 },
  // The drop ribbon spans the track only: past the name column on a wide card, the full width on a phone.
  dropRow: { flexDirection: 'row', height: DROP_HEIGHT_PX },
  dropRowWide: {
    paddingLeft: STEP_NAME_WIDTH_PX + theme.space.s16,
    paddingRight: FIGURES_WIDTH_PX + theme.space.s16,
  },
  dropTrack: { flexGrow: 1, flexBasis: 0, minWidth: 0, position: 'relative', justifyContent: 'center' },
  dropWords: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    justifyContent: 'flex-end',
    paddingLeft: theme.space.s8,
  },
  dropWordsInside: { alignItems: 'flex-end', paddingLeft: 0, paddingRight: theme.space.s8 },
  stepNamePhone: { width: '100%' },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.divider,
  },
  footerFacts: { flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, columnGap: theme.space.s24, rowGap: theme.space.s4 },
}));
