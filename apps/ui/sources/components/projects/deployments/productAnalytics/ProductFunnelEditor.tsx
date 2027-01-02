import * as React from 'react';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentTelemetryFunnelStepsV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { deploymentActionRefusalRemedy, deploymentReadIssue } from '../deploymentPresentation';
import { deploymentSheetStyles } from '../deploymentSheet';
import { telemetryCaptureFailure } from '../telemetryCaptureReads';
import type { ProductFunnelEdit, ProductFunnelStepDraft } from './productAnalyticsModel';

const PAGEVIEW = '$pageview';
const NO_EVENT_NAMES: readonly string[] = Object.freeze([]);
type PropertyType = 'string' | 'number' | 'boolean';
type EditableStep = Readonly<{
  event: string;
  path: boolean;
  property: Readonly<{ key: string; type: PropertyType; text: string }>;
  initial?: ProductFunnelStepDraft;
}>;

function editableStep(step: ProductFunnelStepDraft): EditableStep {
  const filter = step.propertyFilter;
  const type = typeof filter?.value === 'number' ? 'number' : typeof filter?.value === 'boolean' ? 'boolean' : 'string';
  return {
    event: step.event,
    path: step.event.trim() === PAGEVIEW && (!filter || filter.key === 'path'),
    property: { key: filter?.key ?? '', type, text: filter ? String(filter.value) : '' },
    initial: step,
  };
}

function propertyNumber(text: string): number {
  return text.trim() === '' ? Number.NaN : Number(text);
}

function funnelStep(step: EditableStep): ProductFunnelStepDraft {
  if (step.initial) return step.initial;
  const event = step.event.trim();
  if (step.path) {
    const path = step.property.text.trim();
    return path ? { event, propertyFilter: { key: 'path', value: path } } : { event };
  }
  const key = step.property.key.trim();
  if (!key) return { event };
  const { type, text } = step.property;
  const value = type === 'number' ? propertyNumber(text) : type === 'boolean' ? text === 'true' : text;
  return { event, propertyFilter: { key, value } };
}

/**
 * Edit one named funnel (BRIEF §4): its name, then its steps (reorder, remove, add); Save stays off below two steps and
 * says why. No invented maximum. A blank name keeps the funnel's current one (a new funnel's numbered default).
 */
export function ProductFunnelEditor(
  props: CustomModalInjectedProps & Readonly<{
    /** Null adds a funnel. */
    funnelId: string | null;
    initialName: string;
    fallbackName: string;
    initial: readonly ProductFunnelStepDraft[];
    onSave: (edit: ProductFunnelEdit) => Promise<void>;
    onReload?: () => void;
    /** Absent for a new funnel and for the Environment's last one. */
    onDelete: (() => Promise<void>) | null;
    readEventNames?: (signal: AbortSignal) => Promise<readonly string[]>;
    testID: string;
  }>,
) {
  const initialSteps = React.useMemo(
    () => (props.initial.length > 0 ? props.initial : [{ event: PAGEVIEW }, { event: '' }]).map(editableStep),
    [props.initial],
  );
  const { theme } = useUnistyles();
  const fieldTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const [name, setName] = React.useState(props.initialName);
  const [steps, setSteps] = React.useState<readonly EditableStep[]>(initialSteps);
  const [activeStepIndex, setActiveStepIndex] = React.useState(() => {
    const empty = initialSteps.findIndex((step) => step.event.trim() === '');
    return empty >= 0 ? empty : 0;
  });
  const [eventNames, setEventNames] = React.useState<readonly string[]>(NO_EVENT_NAMES);
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<Readonly<{ code: string; details?: unknown; operation: 'save' | 'delete' }> | null>(null);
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
  const parsedSteps = React.useMemo(
    () => DeploymentTelemetryFunnelStepsV1Schema.safeParse(steps.filter((step) => step.event.trim() !== '').map(funnelStep)),
    [steps],
  );
  const propertyLabel = t('deploymentTelemetry.product.cards.columns.property');
  const propertyTypes = [
    { id: 'string', label: t('ui.pluginUi.boardDatabaseValues.text') },
    { id: 'number', label: t('ui.pluginUi.boardDatabaseValues.decimal') },
    { id: 'boolean', label: t('ui.pluginUi.boardDatabaseValues.boolean') },
  ] as const;
  const booleanValues = [
    { id: 'true', label: t('common.yes') },
    { id: 'false', label: t('common.no') },
  ] as const;
  const { onDelete, onClose, onReload, setChrome, testID } = props;
  const contentUnavailable = failure?.code === 'deployment_content_unavailable';
  const unknownOutcomeMessage = failure && isActionOutcomeUnknownErrorCodeV1(failure.code)
    ? resolveActionExecutionFailureMessage({ ok: false, errorCode: failure.code }, t('errors.scmOutcomeUnknown')) : null;
  const targetUnavailableMessage = failure?.code === 'target_unavailable'
    ? resolveActionExecutionFailureMessage({ ok: false, errorCode: failure.code, details: failure.details },
        deploymentActionRefusalRemedy(failure.code))
    : null;
  const reload = failure?.code === 'deployment_conflict' || contentUnavailable ? onReload : undefined;
  const canSave = parsedSteps.success && !saving && !reload;
  const submit = (operation: 'save' | 'delete', write: () => Promise<void>) => {
    setFailure(null);
    setSaving(true);
    void write().then(onClose, (error: unknown) => {
      const { code, details } = telemetryCaptureFailure(error);
      setFailure({ code, details, operation });
      setSaving(false);
    });
  };
  const confirmDelete = useEventCallback(() => {
    if (!onDelete) return;
    void Modal.confirm(
      t('deploymentTelemetry.product.funnel.deleteConfirm', { name: props.fallbackName }),
      undefined,
      { destructive: true, confirmText: t('common.delete') },
    ).then((confirmed) => {
      if (!confirmed) return;
      submit('delete', onDelete);
    });
  });
  const save = useEventCallback(() => {
    if (!parsedSteps.success || !canSave) return;
    submit('save', () => props.onSave({
      funnelId: props.funnelId,
      name: name.trim() || props.fallbackName,
      steps: parsedSteps.data,
    }));
  });
  const deletable = onDelete !== null;
  const footer = React.useMemo(() => (
    <ModalCardFooterActions
      cancel={{ onPress: onClose, disabled: saving }}
      lead={deletable ? (
        <RoundButton
          size="small"
          display="destructive"
          testID={`${testID}.delete`}
          title={t('deploymentTelemetry.product.funnel.deleteFunnel')}
          disabled={saving || Boolean(reload)}
          onPress={confirmDelete}
        />
      ) : undefined}
    >
      <RoundButton
        testID={`${testID}.save`}
        title={t('deploymentTelemetry.product.funnel.save')}
        disabled={!canSave}
        loading={saving}
        onPress={save}
      />
    </ModalCardFooterActions>
  ), [onClose, saving, deletable, testID, confirmDelete, canSave, save, reload]);
  const chrome = React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]);
  useModalCardChrome(setChrome, chrome);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);
  const update = (index: number, patch: Partial<EditableStep>) =>
    setSteps((current) => current.map((step, at) => {
      if (at !== index) return step;
      if (patch.event !== undefined) {
        return patch.event.trim() === step.event.trim() ? { ...step, event: patch.event } : editableStep({ event: patch.event });
      }
      return { ...step, ...patch, initial: undefined };
    }));
  const move = (index: number, by: -1 | 1) =>
    setSteps((current) => {
      const target = index + by;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  return (
    <View style={deploymentSheetStyles.body} testID={props.testID}>
      {failure ? (
        <SurfaceStateCard
          kind="error"
          size="line"
          title={unknownOutcomeMessage ?? (deploymentReadIssue(failure.code) === 'homeUnreachable' ? t('projects.deployments.unavailableTitle')
            : failure.operation === 'save' ? t('common.saveError') : t('common.requestFailed'))}
          reason={unknownOutcomeMessage ? null : contentUnavailable ? t('projects.deployments.environmentErrorTitle') : targetUnavailableMessage ?? deploymentActionRefusalRemedy(failure.code)}
          diagnosticCode={failure.code}
          testID={`${testID}.failure`}
          action={reload ? {
            label: t('common.retry'),
            testID: `${testID}.failure.action`,
            onPress: () => {
              reload();
              onClose();
            },
          } : undefined}
        />
      ) : null}
      <HappierField theme={fieldTheme} label={t('common.name')}>
        <FieldTextInput
          value={name}
          accessibilityLabel={t('common.name')}
          placeholder={props.fallbackName}
          onChangeText={setName}
          testID={`${props.testID}.name`}
        />
      </HappierField>
      {steps.map((step, index) => (
        <View
          key={index}
          style={styles.editorStep}
          testID={`${props.testID}.step.${index}`}
        >
          <View style={styles.indexSlot}>
            <Text variant="micro" style={styles.index}>{index + 1}</Text>
          </View>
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
            {step.path ? (
              <FieldTextInput
                value={step.property.text}
                monospace
                accessibilityLabel={t('deploymentTelemetry.product.funnel.stepPath')}
                placeholder="/pricing"
                onChangeText={(text) => update(index, { property: { key: 'path', type: 'string', text } })}
              />
            ) : step.event.trim() ? (
              <>
                <FieldTextInput
                  value={step.property.key}
                  monospace
                  testID={`${testID}.property.${index}.key`}
                  accessibilityLabel={propertyLabel}
                  placeholder={propertyLabel}
                  onChangeText={(key) => update(index, { property: { ...step.property, key } })}
                />
                {step.property.key.trim() ? (
                  <>
                    <SegmentedTabBar<PropertyType>
                      compact
                      segmentSizing="content"
                      testIDPrefix={`${testID}.property.${index}.type`}
                      accessibilityLabel={propertyLabel}
                      activeTabId={step.property.type}
                      tabs={propertyTypes}
                      onSelectTab={(type) => update(index, { property: {
                        ...step.property, type, text: type === 'boolean' ? 'true' : step.property.text,
                      } })}
                    />
                    {step.property.type === 'boolean' ? (
                      <SegmentedTabBar<'true' | 'false'>
                        compact
                        segmentSizing="content"
                        accessibilityLabel={t('ui.pluginUi.boardDatabaseValues.boolean')}
                        activeTabId={step.property.text === 'true' ? 'true' : 'false'}
                        tabs={booleanValues}
                        onSelectTab={(text) => update(index, { property: { ...step.property, text } })}
                      />
                    ) : (
                      <FieldTextInput
                        value={step.property.text}
                        monospace
                        testID={`${testID}.property.${index}.value`}
                        accessibilityLabel={step.property.type === 'number' ? t('ui.pluginUi.boardDatabaseValues.decimal') : t('ui.pluginUi.boardDatabaseValues.text')}
                        inputMode={step.property.type === 'number' ? 'decimal' : 'text'}
                        error={step.property.type === 'number' && !Number.isFinite(propertyNumber(step.property.text))
                          ? t('settingsAgents.invalidNumber') : undefined}
                        onChangeText={(text) => update(index, { property: { ...step.property, text } })}
                      />
                    )}
                  </>
                ) : null}
              </>
            ) : null}
          </View>
          <View style={styles.tools}>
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
              testID={`${props.testID}.remove.${index}`}
              accessibilityLabel={t(
                'deploymentTelemetry.product.funnel.removeStep',
              )}
              onPress={() =>
                setSteps((current) => current.filter((_, at) => at !== index))
              }
            />
          </View>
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
      <View style={styles.addLine}>
        <RoundButton
          size="small"
          display="secondary"
          testID={`${props.testID}.add`}
          title={t('deploymentTelemetry.product.funnel.addStep')}
          onPress={() => {
            setActiveStepIndex(steps.length);
            setSteps((current) => [...current, editableStep({ event: '' })]);
          }}
        />
        {!parsedSteps.success && parsedSteps.error.issues.some((issue) => issue.path.length === 0) ? (
          <Text variant="meta" style={styles.reason} testID={`${props.testID}.reason`}>
            {t('deploymentTelemetry.product.funnel.minimumSteps')}
          </Text>
        ) : null}
      </View>
      {/* Without card chrome (an embedding host), the footer ends the body. */}
      {setChrome ? null : footer}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  editorStep: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
  },
  // The number and the tools stand on the step's first field, whose second line is its path.
  indexSlot: { height: FIELD_BOX_METRICS.minHeightPx, justifyContent: 'center' },
  index: {
    width: 20,
    height: 20,
    lineHeight: 20,
    textAlign: 'center',
    borderRadius: theme.borderRadius.sm,
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.inset,
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  tools: { flexDirection: 'row', alignItems: 'center', height: FIELD_BOX_METRICS.minHeightPx },
  editorFields: { flexGrow: 1, flexShrink: 1, minWidth: 0, gap: theme.space.s6 },
  addLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    flexWrap: 'wrap',
  },
  reason: { color: theme.colors.text.secondary },
  mono: { ...Typography.mono(), color: theme.colors.text.primary },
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
}));
