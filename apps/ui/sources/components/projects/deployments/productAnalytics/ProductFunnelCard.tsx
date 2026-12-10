import * as React from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Line, Polygon } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { t } from '@/text';

import { showDeploymentSheet } from '../deploymentSheet';
import {
  formatProductCount,
  formatProductMedian,
  formatProductPoints,
  formatProductShare,
  formatProductValue,
} from './productAnalyticsFormat';
import { getProductFunnelStepPath } from './productAnalyticsModel';
import type {
  ProductDeployImpact,
  ProductFilter,
  ProductFunnel,
  ProductFunnelEdit,
  ProductFunnelOption,
  ProductFunnelStep,
  ProductFunnelStepDraft,
} from './productAnalyticsModel';

const PAGEVIEW = '$pageview';
const NO_EVENT_NAMES: readonly string[] = Object.freeze([]);
/** The step name column and the figures column; the drop ribbon between two steps spans exactly their track. */
const STEP_NAME_WIDTH_PX = 220;
const FIGURES_WIDTH_PX = 184;
const DROP_HEIGHT_PX = 30;
/** A wedge at least this wide holds its words inside, ending at the earlier bar's end; a narrower one sets them after it. */
const WORDS_INSIDE_WEDGE_FROM = 0.5;

/** The drop words sit low in the lost wedge, where the dashed edge has already moved left (BRIEF §12 funnel). */
function dropWordsPlacement(from: number, to: number) {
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
    readEventNames?: (signal: AbortSignal) => Promise<readonly string[]>;
    testID: string;
  }>,
) {
  const { funnel, locale, impact, funnels } = props;
  const onSave = props.onSaveFunnel;
  const onDelete = props.onDeleteFunnel;
  const active = funnels.find((entry) => entry.id === props.activeFunnelId) ?? funnels[0] ?? null;
  const openEditor = onSave
    ? (target: ProductFunnelOption | null) =>
        showDeploymentSheet({
          component: ProductFunnelEditor,
          props: {
            funnelId: target?.id || null,
            initialName: target?.name ?? '',
            fallbackName: target?.name || t('deploymentTelemetry.product.funnel.defaultName', { count: funnels.length + 1 }),
            initial: target ? target.steps : [],
            onSave,
            // The owner keeps the Environment's last funnel; deleting is offered only while another remains.
            onDelete: target?.id && onDelete && funnels.length > 1 ? () => onDelete(target.id) : null,
            readEventNames: props.readEventNames,
            testID: `${props.testID}.editor`,
          },
          title: target
            ? t('deploymentTelemetry.product.funnel.editorTitle')
            : t('deploymentTelemetry.product.funnel.newFunnel'),
          testID: `${props.testID}.editor`,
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
            <TextLinkButton
              testID={`${props.testID}.new`}
              label={t('deploymentTelemetry.product.funnel.newFunnel')}
              tone="quiet"
              size="meta"
              onPress={() => openEditor(null)}
            />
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
  if (!props.actorsAvailable) {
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
  if (!funnel || funnel.steps.length < 2) {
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
    impact?.funnel?.[index]?.after ?? funnel.steps[index]!.conversionFromStart;
  return (
    <View style={styles.card} testID={props.testID}>
      {header}
      {switcher}
      <View style={styles.steps}>
        {funnel.steps.map((step, index) => {
          const lanes = impact?.funnel?.[index] ?? null;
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
                    t('deploymentTelemetry.product.funnel.drop', {
                      share: formatProductShare(
                        step.dropoffFromPrevious,
                        locale,
                        true,
                      ),
                    }),
                    step.medianSecondsFromPrevious === null
                      ? null
                      : t('deploymentTelemetry.product.funnel.median', {
                          time: formatProductMedian(
                            step.medianSecondsFromPrevious,
                            locale,
                          ),
                        }),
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
                accessibilityLabel={`${index + 1}. ${stepTitle(step)}: ${formatProductCount(step.actors, locale)}`}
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
                style={({ hovered }: Readonly<{ hovered?: boolean }>) => [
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
                            width: `${Math.max(0.01, step.conversionFromStart) * 100}%`,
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
              {impact?.medianSecondsToConvert
                ? `${formatProductMedian(impact.medianSecondsToConvert.before, locale)} → ${formatProductMedian(impact.medianSecondsToConvert.after, locale)}`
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

/**
 * Edit one named funnel (BRIEF §4): its name, then its steps (reorder, remove, add); Save stays off below two steps and
 * says why. No invented maximum. A blank name keeps the funnel's current one (a new funnel's numbered default).
 */
function ProductFunnelEditor(
  props: Readonly<{
    /** Null adds a funnel. */
    funnelId: string | null;
    initialName: string;
    fallbackName: string;
    initial: readonly ProductFunnelStepDraft[];
    onSave: (edit: ProductFunnelEdit) => Promise<void>;
    /** Absent for a new funnel and for the Environment's last one. */
    onDelete: (() => Promise<void>) | null;
    readEventNames?: (signal: AbortSignal) => Promise<readonly string[]>;
    testID: string;
    onClose: () => void;
  }>,
) {
  const initialSteps = React.useMemo<readonly ProductFunnelStepDraft[]>(
    () =>
      props.initial.length > 0
        ? props.initial
        : [
            { event: PAGEVIEW },
            { event: '' },
          ],
    [props.initial],
  );
  const [name, setName] = React.useState(props.initialName);
  const [steps, setSteps] = React.useState<readonly ProductFunnelStepDraft[]>(initialSteps);
  const [activeStepIndex, setActiveStepIndex] = React.useState(() => {
    const empty = initialSteps.findIndex((step) => step.event.trim() === '');
    return empty >= 0 ? empty : 0;
  });
  const [eventNames, setEventNames] = React.useState<readonly string[]>(NO_EVENT_NAMES);
  const [saving, setSaving] = React.useState(false);
  const { readEventNames } = props;
  React.useEffect(() => {
    if (!readEventNames) return;
    const controller = new AbortController();
    readEventNames(controller.signal).then(
      (names) => {
        if (!controller.signal.aborted) setEventNames(names);
      },
      () => {
        // Catalog suggestions are best-effort; free-typed event names remain available on error.
      },
    );
    return () => controller.abort();
  }, [readEventNames]);
  const complete = steps.filter((step) => step.event.trim() !== '');
  const canSave = complete.length >= 2 && !saving;
  const { onDelete, onClose } = props;
  const confirmDelete = onDelete
    ? () => {
        void Modal.confirm(
          t('deploymentTelemetry.product.funnel.deleteConfirm', { name: props.fallbackName }),
          undefined,
          { destructive: true, confirmText: t('common.delete') },
        ).then((confirmed) => {
          if (!confirmed) return;
          setSaving(true);
          onDelete().then(onClose, () => setSaving(false));
        });
      }
    : null;
  const update = (index: number, patch: Partial<ProductFunnelStepDraft>) =>
    setSteps((current) =>
      current.map((step, at) => {
        if (at !== index) return step;
        if (patch.event !== undefined && patch.event.trim() !== step.event.trim()) return { event: patch.event };
        return { ...step, ...patch };
      }),
    );
  const move = (index: number, by: -1 | 1) =>
    setSteps((current) => {
      const target = index + by;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  return (
    <View style={styles.editor} testID={props.testID}>
      <FieldTextInput
        value={name}
        accessibilityLabel={t('common.name')}
        placeholder={props.fallbackName}
        onChangeText={setName}
        testID={`${props.testID}.name`}
      />
      <Text variant="meta" style={styles.quiet}>
        {t('deploymentTelemetry.product.funnel.editorDescription')}
      </Text>
      {steps.map((step, index) => (
        <View
          key={index}
          style={styles.editorStep}
          testID={`${props.testID}.step.${index}`}
        >
          <Text variant="micro" style={[styles.quiet, styles.index]}>
            {index + 1}
          </Text>
          <View style={styles.editorFields}>
            <FieldTextInput
              value={step.event}
              testID={`${props.testID}.event.${index}`}
              monospace
              accessibilityLabel={t(
                'deploymentTelemetry.product.funnel.stepEvent',
              )}
              placeholder={t('deploymentTelemetry.product.funnel.stepEvent')}
              onFocus={() => setActiveStepIndex(index)}
              onChangeText={(event) => update(index, { event })}
            />
            {step.event === PAGEVIEW ? (
              <FieldTextInput
                value={getProductFunnelStepPath(step) ?? ''}
                monospace
                accessibilityLabel={t(
                  'deploymentTelemetry.product.funnel.stepPath',
                )}
                placeholder="/pricing"
                onChangeText={(path) => update(index, { propertyFilter: { key: 'path', value: path } })}
              />
            ) : null}
          </View>
          <IconButton
            iconName="arrow-up"
            variant="plain"
            accessibilityLabel={t('deploymentTelemetry.product.funnel.moveUp')}
            disabled={index === 0}
            onPress={() => move(index, -1)}
          />
          <IconButton
            iconName="arrow-down"
            variant="plain"
            accessibilityLabel={t(
              'deploymentTelemetry.product.funnel.moveDown',
            )}
            disabled={index === steps.length - 1}
            onPress={() => move(index, 1)}
          />
          <IconButton
            iconName="trash"
            variant="plain"
            tone="danger"
            testID={`${props.testID}.remove.${index}`}
            accessibilityLabel={t(
              'deploymentTelemetry.product.funnel.removeStep',
            )}
            onPress={() =>
              setSteps((current) => current.filter((_, at) => at !== index))
            }
          />
        </View>
      ))}
      {eventNames.length > 0 ? (
        <View style={styles.eventNameChips} testID={`${props.testID}.eventNames`}>
          {eventNames.map((eventName) => {
            const targetIndex = Math.min(activeStepIndex, Math.max(0, steps.length - 1));
            const selected = steps[targetIndex]?.event === eventName;
            return (
              <Pressable
                key={eventName}
                testID={`${props.testID}.eventName.${eventName}`}
                accessibilityRole="button"
                accessibilityLabel={eventName}
                onPress={() => {
                  if (steps.length > 0) update(targetIndex, { event: eventName });
                }}
                style={(state) => {
                  const hovered = 'hovered' in state && Boolean(state.hovered);
                  return [
                    styles.eventNameChip,
                    selected ? styles.eventNameChipSelected : null,
                    hovered ? styles.eventNameChipHover : null,
                  ];
                }}
              >
                <Text variant="micro" numberOfLines={1} style={styles.mono}>
                  {eventName}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <View style={styles.editorActions}>
        <RoundButton
          size="small"
          display="secondary"
          testID={`${props.testID}.add`}
          title={t('deploymentTelemetry.product.funnel.addStep')}
          onPress={() => {
            setActiveStepIndex(steps.length);
            setSteps((current) => [...current, { event: '' }]);
          }}
        />
        <View style={styles.saveLine}>
          {complete.length < 2 ? (
            <Text
              variant="meta"
              style={styles.quiet}
              testID={`${props.testID}.reason`}
            >
              {t('deploymentTelemetry.product.funnel.minimumSteps')}
            </Text>
          ) : null}
          <RoundButton
            size="small"
            testID={`${props.testID}.save`}
            title={t('deploymentTelemetry.product.funnel.save')}
            disabled={!canSave}
            loading={saving}
            onPress={() => {
              setSaving(true);
              void props
                .onSave({
                  funnelId: props.funnelId,
                  name: name.trim() || props.fallbackName,
                  steps: complete.map((entry) => {
                    if (initialSteps.includes(entry)) return entry;
                    const event = entry.event.trim();
                    const path = getProductFunnelStepPath(entry)?.trim();
                    if (path !== undefined) return path ? { event, propertyFilter: { key: 'path', value: path } } : { event };
                    return { ...entry, event };
                  }),
                })
                .then(
                  () => props.onClose(),
                  () => setSaving(false),
                );
            }}
          />
        </View>
      </View>
      {confirmDelete ? (
        <View style={styles.editorDanger}>
          <RoundButton
            size="small"
            display="destructive"
            testID={`${props.testID}.delete`}
            title={t('deploymentTelemetry.product.funnel.deleteFunnel')}
            disabled={saving}
            onPress={confirmDelete}
          />
        </View>
      ) : null}
    </View>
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
  footerFacts: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s24 },
  editor: { gap: theme.space.s12 },
  editorStep: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
  },
  editorFields: { flexGrow: 1, flexShrink: 1, gap: theme.space.s6 },
  eventNameChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s6,
  },
  eventNameChip: {
    paddingHorizontal: theme.space.s8,
    paddingVertical: theme.space.s4,
    borderRadius: theme.borderRadius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.divider,
    backgroundColor: theme.colors.surface.base,
  },
  eventNameChipSelected: {
    borderColor: theme.colors.text.link,
  },
  eventNameChipHover: {
    backgroundColor: theme.colors.surface.hover,
  },
  editorActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    flexWrap: 'wrap',
  },
  // Deleting sits last, apart from the steps and Save (destructive actions last).
  editorDanger: {
    flexDirection: 'row',
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.divider,
  },
  saveLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
}));
