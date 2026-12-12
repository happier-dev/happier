import * as React from 'react';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import { deploymentActionRefusalRemedy, deploymentReadIssue } from '../deploymentPresentation';
import { deploymentSheetStyles } from '../deploymentSheet';
import { telemetryCaptureFailureCode } from '../telemetryCaptureReads';
import { getProductFunnelStepPath } from './productAnalyticsModel';
import type { ProductFunnelEdit, ProductFunnelStepDraft } from './productAnalyticsModel';

const PAGEVIEW = '$pageview';
const NO_EVENT_NAMES: readonly string[] = Object.freeze([]);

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
  const { theme } = useUnistyles();
  const fieldTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const [name, setName] = React.useState(props.initialName);
  const [steps, setSteps] = React.useState<readonly ProductFunnelStepDraft[]>(initialSteps);
  const [activeStepIndex, setActiveStepIndex] = React.useState(() => {
    const empty = initialSteps.findIndex((step) => step.event.trim() === '');
    return empty >= 0 ? empty : 0;
  });
  const [eventNames, setEventNames] = React.useState<readonly string[]>(NO_EVENT_NAMES);
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<Readonly<{ code: string; operation: 'save' | 'delete' }> | null>(null);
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
  const { onDelete, onClose, onReload, setChrome, testID } = props;
  const contentUnavailable = failure?.code === 'deployment_content_unavailable';
  const reload = failure?.code === 'deployment_conflict' || contentUnavailable ? onReload : undefined;
  const canSave = complete.length >= 2 && !saving && !reload;
  const submit = (operation: 'save' | 'delete', write: () => Promise<void>) => {
    setFailure(null);
    setSaving(true);
    void write().then(onClose, (error: unknown) => {
      setFailure({ code: telemetryCaptureFailureCode(error), operation });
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
    submit('save', () => props.onSave({
      funnelId: props.funnelId,
      name: name.trim() || props.fallbackName,
      steps: complete.map((entry) => {
        if (initialSteps.includes(entry)) return entry;
        const event = entry.event.trim();
        const path = getProductFunnelStepPath(entry)?.trim();
        if (path !== undefined) return path ? { event, propertyFilter: { key: 'path', value: path } } : { event };
        return { ...entry, event };
      }),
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
    <View style={deploymentSheetStyles.body} testID={props.testID}>
      {failure ? (
        <SurfaceStateCard
          kind="error"
          size="line"
          title={deploymentReadIssue(failure.code) === 'homeUnreachable' ? t('projects.deployments.unavailableTitle')
            : failure.operation === 'save' ? t('common.saveError') : t('common.requestFailed')}
          reason={contentUnavailable ? t('projects.deployments.environmentErrorTitle') : deploymentActionRefusalRemedy(failure.code)}
          diagnosticCode={failure.code}
          testID={`${testID}.failure`}
          action={reload ? {
            label: t('common.reload'),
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
            setSteps((current) => [...current, { event: '' }]);
          }}
        />
        {complete.length < 2 ? (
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
  indexSlot: { height: FIELD_BOX_METRICS.heightPx, justifyContent: 'center' },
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
  tools: { flexDirection: 'row', alignItems: 'center', height: FIELD_BOX_METRICS.heightPx },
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
