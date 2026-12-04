import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DeploymentStepV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';

import {
  DeploymentStepStrip,
  formatActiveStepElapsed,
} from '@/components/projects/deployments/DeploymentStepStrip';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import {
  ActivitySpinner,
  iconMatchedSpinnerSize,
} from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import { t } from '@/text';

/** The status glyph on a line of the queue (the Queued clock, the wake spinner, the ready check). */
const LINE_GLYPH_PX = 12;
/** The surface's identity mark column; the title, the cause and the caption's words start after it. */
const MARK_PX = 16;
const CAUSE_GLYPH_PX = 12;

/**
 * What the Session's machine is doing for the queued message, read from the owners the composer line reads
 * (`describeManagedCreationProgress`, the managed-wake projection): never a second progress source.
 * `run`: several stages (a machine being created) on one content-sized surface. `line`: one-stage work (waking an
 * asleep machine) as a compact status line. `ready`: the run collapsed to its result.
 */
export type SessionManagedRunPresentation =
  | Readonly<{
      kind: 'run';
      /** The queued row the work is for; the surface stands directly above it. */
      rowId: string;
      title: string;
      mark: React.ReactNode;
      steps: readonly DeploymentStepV1[];
      activeStepStartedAtMs: number | null;
      /** The owner's typed failure, its code kept (`errors.errorWithCode`). */
      failure: Readonly<{ cause: string }> | null;
      busy: boolean;
      onCancel?: () => void;
      onRetry?: () => void;
      onChooseAnother?: () => void;
    }>
  | Readonly<{
      kind: 'line';
      rowId: string;
      label: string;
      startedAtMs: number | null;
      busy: boolean;
      onCancel?: () => void;
    }>
  | Readonly<{ kind: 'ready'; rowId: string; text: string }>;

/** The presented Session's run, provided beside its composer; the pending block that holds the row draws it. */
export const SessionManagedRunContext =
  React.createContext<SessionManagedRunPresentation | null>(null);

export function ManagedRunTranscriptSurface(
  props: Readonly<{
    presentation: SessionManagedRunPresentation;
    /** A phone gives the surface the queue's whole width and folds the stage strip to dots. */
    phone: boolean;
  }>,
) {
  const { presentation } = props;
  if (presentation.kind === 'line')
    return <ManagedRunLine presentation={presentation} />;
  if (presentation.kind === 'ready')
    return <ManagedRunReadyLine text={presentation.text} />;
  return <ManagedRunSurface presentation={presentation} phone={props.phone} />;
}

function ManagedRunSurface(
  props: Readonly<{
    presentation: Extract<SessionManagedRunPresentation, { kind: 'run' }>;
    phone: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const run = props.presentation;
  const failed = run.failure !== null;
  return (
    <View
      testID="pendingMessages.managedRun"
      accessibilityLiveRegion="polite"
      style={[styles.surface, props.phone ? styles.surfacePhone : null]}
    >
      <View style={styles.title}>
        <View style={styles.mark}>{run.mark}</View>
        <Text
          variant="label"
          numberOfLines={1}
          style={styles.titleText}
          testID="pendingMessages.managedRun.title"
        >
          {run.title}
        </Text>
      </View>
      <View style={styles.strip}>
        <DeploymentStepStrip
          variant={props.phone ? 'dots' : 'full'}
          fit="content"
          steps={run.steps}
          activeStepStartedAtMs={run.activeStepStartedAtMs}
          testID="pendingMessages.managedRun.steps"
        />
      </View>
      {run.failure ? (
        <View style={[styles.cause, styles.fitted]} testID="pendingMessages.managedRun.cause">
          <View style={styles.mark}>
            <Icon
              name="warning"
              size={CAUSE_GLYPH_PX}
              color={theme.colors.state.danger.foreground}
            />
          </View>
          <Text variant="meta" style={styles.causeText}>
            {run.failure.cause}
          </Text>
        </View>
      ) : null}
      {failed ? (
        run.onChooseAnother || run.onRetry ? (
          <View style={[styles.caption, styles.fitted]}>
            {run.onChooseAnother ? (
              <RoundButton
                size="small"
                display="ghost"
                disabled={run.busy}
                title={t('managedMachines.creation.useAnotherMachine')}
                onPress={run.onChooseAnother}
                testID="pendingMessages.managedRun.chooseAnother"
              />
            ) : null}
            {run.onRetry ? (
              <RoundButton
                size="small"
                disabled={run.busy}
                title={t('common.retry')}
                onPress={run.onRetry}
                testID="pendingMessages.managedRun.retry"
              />
            ) : null}
          </View>
        ) : null
      ) : run.onCancel ? (
        <View style={[styles.caption, styles.fitted]}>
          <View style={styles.textAction}>
            <TextLinkButton
              size="meta"
              tone="quiet"
              label={t('common.cancel')}
              disabled={run.busy}
              onPress={run.onCancel}
              testID="pendingMessages.managedRun.cancel"
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Live words for one-stage work ("Starting gpu-box · 0:04"), in a leaf so the tick never re-renders the queue. */
function ElapsedWords(props: Readonly<{ label: string; startedAtMs: number }>) {
  const seconds = useElapsedTime(props.startedAtMs);
  return <>{`${props.label} · ${formatActiveStepElapsed(seconds * 1000)}`}</>;
}

function ManagedRunLine(
  props: Readonly<{
    presentation: Extract<SessionManagedRunPresentation, { kind: 'line' }>;
  }>,
) {
  const { theme } = useUnistyles();
  const line = props.presentation;
  return (
    <View
      testID="pendingMessages.managedRun.line"
      accessibilityLiveRegion="polite"
      style={styles.line}
    >
      <ActivitySpinner
        size={iconMatchedSpinnerSize(LINE_GLYPH_PX)}
        color={theme.colors.text.secondary}
        accessibilityElementsHidden
        importantForAccessibility="no"
      />
      <Text variant="meta" numberOfLines={1} style={styles.lineText}>
        {line.startedAtMs !== null ? (
          <ElapsedWords label={line.label} startedAtMs={line.startedAtMs} />
        ) : (
          line.label
        )}
      </Text>
      {line.onCancel ? (
        <View style={[styles.textAction, styles.lineAction]}>
          <TextLinkButton
            size="meta"
            tone="quiet"
            label={t('common.cancel')}
            disabled={line.busy}
            onPress={line.onCancel}
            testID="pendingMessages.managedRun.cancel"
          />
        </View>
      ) : null}
    </View>
  );
}

export function ManagedRunReadyLine(props: Readonly<{ text: string }>) {
  const { theme } = useUnistyles();
  return (
    <View testID="pendingMessages.managedRun.ready" style={[styles.line, styles.readyLine]}>
      <Icon
        name="check"
        size={LINE_GLYPH_PX}
        color={theme.colors.text.secondary}
      />
      <Text variant="meta" numberOfLines={1} style={styles.lineText}>
        {props.text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // One content-sized surface hanging from the queue's edge (machine-pick-1204 t-running): the strip sets its width.
  surface: {
    alignSelf: 'flex-end',
    maxWidth: '100%',
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface.base,
    overflow: 'hidden',
  },
  // A phone gives it the queue's whole width in every state, so a failure never changes its width.
  surfacePhone: {
    alignSelf: 'stretch',
  },
  title: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingTop: theme.space.s10,
    paddingHorizontal: theme.space.s16,
  },
  mark: {
    width: MARK_PX,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleText: {
    flexShrink: 1,
    color: theme.colors.text.primary,
  },
  strip: {
    paddingVertical: theme.space.s12,
    paddingHorizontal: theme.space.s16,
  },
  // The cause and the caption take the surface's width and never set it, so a failure keeps the running width.
  fitted: {
    width: 0,
    minWidth: '100%',
  },
  cause: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
    paddingVertical: theme.space.s10,
    paddingHorizontal: theme.space.s16,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.default,
  },
  causeText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.text.secondary,
  },
  caption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: theme.space.s6,
    paddingTop: theme.space.s6,
    paddingBottom: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.divider,
  },
  // A text action keeps a 24 px band, the hit height of its row (lab `.ta8`).
  textAction: {
    minHeight: theme.space.s24,
    justifyContent: 'center',
  },
  line: {
    alignSelf: 'flex-end',
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    minHeight: theme.space.s24,
    maxWidth: '100%',
  },
  lineText: {
    flexShrink: 1,
    color: theme.colors.text.secondary,
  },
  readyLine: {
    minHeight: 0,
  },
  lineAction: {
    marginLeft: theme.space.s8,
  },
}));
