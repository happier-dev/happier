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
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import { t } from '@/text';

/** The status glyph on a line of the queue (the Queued clock, the wake spinner, the ready check). */
const LINE_GLYPH_PX = 12;
/** The surface's identity mark column; the title, the cause and the caption's words start after it. */
const MARK_PX = 16;
const CAUSE_GLYPH_PX = 12;

/**
 * What a machine is doing for a message, read from the owners the composer reads (`presentManagedCreationRun`, the
 * managed-wake projection): never a second progress source. It stands above the queued row in a Session's transcript
 * (machine-pick-1204 G), or directly above the composer while a one-off the draft holds is created (owner ruling
 * 2026-12-05): one progress surface per flow.
 * `run`: several stages (a machine being created) on one content-sized surface. `line`: one-stage work (waking an
 * asleep machine) as a compact status line. `ready`: the run collapsed to its result.
 */
export type ManagedRunPresentation =
  | Readonly<{
      kind: 'run';
      title: string;
      mark: React.ReactNode;
      steps: readonly DeploymentStepV1[];
      activeStepStartedAtMs: number | null;
      /**
       * The owner's typed failure as a sentence, empty when the failed step above is all that is known; its code or
       * diagnostic, said once, behind Technical details.
       */
      failure: Readonly<{ cause: string; details?: string; recovery?: React.ReactNode }> | null;
      /** A fact the person must know with it ("Keep Happier open until … joins", which text is sent), with its glyph. */
      note?: Readonly<{ text: string; icon: 'device-mobile' | 'laptop' | 'globe' | 'pencil-simple' | 'clock' }>;
      busy: boolean;
      /** Running: stop the work. Failed: leave it (a draft keeps its text and drops the machine). */
      onCancel?: () => void;
      /** What `onCancel` does, where "Cancel" says too little. */
      cancelLabel?: string;
      onRetry?: () => void;
      /** What `onRetry` does, where "Retry" would claim that something failed. */
      retryLabel?: string;
      /** Retry is the composer's own Send, so it carries the draft as it is now; the composer binds it. */
      retrySends?: true;
      /** What it waits for is answered on this machine's page; the composer binds the way there. */
      opensMachine?: Readonly<{ serverId: string; managedId: string }>;
      onOpenMachine?: () => void;
      /** Opens the machine picker. */
      onChooseAnother?: () => void;
      /** Reopens the machine's settings with its values kept (a one-off's step two). */
      onEditSettings?: () => void;
      /** Only an optional setup stage failed: go on with the joined machine as it is. */
      onContinueWithoutSetup?: () => void;
    }>
  | Readonly<{
      kind: 'line';
      label: string;
      startedAtMs: number | null;
      busy: boolean;
      onCancel?: () => void;
    }>
  | Readonly<{ kind: 'ready'; text: string }>;

/** A Session's run, tied to the queued row it is for: the surface stands directly above that row. */
export type SessionManagedRunPresentation = ManagedRunPresentation & Readonly<{ rowId: string }>;

/** The presented Session's run, provided beside its composer; the pending block that holds the row draws it. */
export const SessionManagedRunContext =
  React.createContext<SessionManagedRunPresentation | null>(null);

export function ManagedRunTranscriptSurface(
  props: Readonly<{
    presentation: ManagedRunPresentation;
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
    presentation: Extract<ManagedRunPresentation, { kind: 'run' }>;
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
      {run.failure && (run.failure.cause || run.failure.details) ? (
        <View style={[styles.cause, styles.fitted]} testID="pendingMessages.managedRun.cause">
          {run.failure.cause ? (
            <View style={styles.mark}>
              <Icon
                name="warning"
                size={CAUSE_GLYPH_PX}
                color={theme.colors.state.danger.foreground}
              />
            </View>
          ) : null}
          <View style={styles.causeBody}>
            {run.failure.cause ? (
              <Text variant="meta" style={styles.causeText}>
                {run.failure.cause}
              </Text>
            ) : null}
            {run.failure.recovery}
            {run.failure.details ? (
              // The cause's own small toggle (the lab's Show log), not a counted row of a section the card sits in.
              <ItemGroupRowPositionBoundary>
                <TechnicalDetailsDisclosure
                  title={t('approvals.technicalDetails')}
                  lines={[{ key: 'code', label: t('approvals.failureTechnicalLabels.causeCode'), value: run.failure.details }]}
                  testID="pendingMessages.managedRun.details"
                />
              </ItemGroupRowPositionBoundary>
            ) : null}
          </View>
        </View>
      ) : null}
      {run.note ? (
        <View style={[styles.cause, styles.fitted]} testID="pendingMessages.managedRun.note">
          <View style={styles.mark}>
            <Icon name={run.note.icon} size={CAUSE_GLYPH_PX} color={theme.colors.text.secondary} />
          </View>
          <Text variant="meta" style={[styles.causeBody, styles.causeText]}>
            {run.note.text}
          </Text>
        </View>
      ) : null}
      {failed ? <ManagedRunFailureActions run={run} /> : run.onCancel ? (
        <View style={[styles.caption, styles.fitted]}>
          <View style={styles.textAction}>
            <TextLinkButton
              size="meta"
              tone="quiet"
              label={run.cancelLabel ?? t('common.cancel')}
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

/**
 * A failure's ways on, in one row at a phone's width (lab t-failed): the quiet ways out and back (Cancel, Edit settings,
 * Change machine) are text at the leading edge, the ways forward are buttons closing the trailing edge, Retry last.
 * Continue without setup, when the producer offers it, takes the secondary button. Change machine sits in the leading row
 * in every failure (composer-progress ruling 2026-12-05, UI SYSTEM ORCH 12-06), so a failed creation and a failed setup
 * read the same.
 */
function ManagedRunFailureActions(props: Readonly<{ run: Extract<ManagedRunPresentation, { kind: 'run' }> }>) {
  const { run } = props;
  const skip = run.onContinueWithoutSetup;
  const text = [
    run.onCancel ? { label: run.cancelLabel ?? t('common.cancel'), onPress: run.onCancel, testID: 'pendingMessages.managedRun.cancel' } : null,
    run.onEditSettings ? { label: t('managedMachines.creation.editSettings'), onPress: run.onEditSettings,
      testID: 'pendingMessages.managedRun.editSettings' } : null,
    run.onChooseAnother ? { label: t('managedMachines.creation.changeMachine'), onPress: run.onChooseAnother,
      testID: 'pendingMessages.managedRun.chooseAnother' } : null,
  ].filter((action) => action !== null);
  const secondary = skip
    ? { title: t('managedMachines.creation.skipSetup'), onPress: skip, testID: 'pendingMessages.managedRun.continueWithoutSetup' }
    : null;
  if (!text.length && !secondary && !run.onRetry && !run.onOpenMachine) return null;
  return (
    <View style={[styles.caption, styles.failureCaption, styles.fitted]}>
      {text.length ? (
        <View style={[styles.textActions, styles.leading]}>
          {text.map((action) => (
            <View key={action.testID} style={styles.textAction}>
              <TextLinkButton size="meta" tone="quiet" label={action.label} disabled={run.busy}
                onPress={action.onPress} testID={action.testID} />
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.forward}>
        {secondary ? (
          <RoundButton size="small" display="ghost" disabled={run.busy} title={secondary.title}
            onPress={secondary.onPress} testID={secondary.testID} />
        ) : null}
        {run.onOpenMachine ? (
          <RoundButton size="small" title={t('machineSignIn.openMachine')} onPress={run.onOpenMachine}
            testID="pendingMessages.managedRun.openMachine" />
        ) : null}
        {run.onRetry ? (
          <RoundButton size="small" disabled={run.busy} title={run.retryLabel ?? t('common.retry')} onPress={run.onRetry}
            testID="pendingMessages.managedRun.retry" />
        ) : null}
      </View>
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
    presentation: Extract<ManagedRunPresentation, { kind: 'line' }>;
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
  causeBody: {
    flex: 1,
    minWidth: 0,
  },
  causeText: {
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
  // A failure's ways forward wrap under each other before they squeeze the surface (a phone's width).
  failureCaption: {
    flexWrap: 'wrap',
    rowGap: theme.space.s6,
  },
  leading: {
    marginRight: 'auto',
  },
  textActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  forward: {
    maxWidth: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: theme.space.s6,
    marginLeft: 'auto',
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
