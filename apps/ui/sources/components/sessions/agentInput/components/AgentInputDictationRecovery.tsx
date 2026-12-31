import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import type { TextInputDictation, TextInputDictationNotice } from '@/voice/dictation/useTextInputDictation';
import { presentVoiceDictationFailure, voiceDictationFailureNeedsSetup } from '@/voice/dictation/voiceDictationErrorCopy';
import { DictationModelPackRecovery } from '@/voice/dictation/DictationModelPackRecovery';
import { AGENT_INPUT_QUIET_ICON_SIZE_PX } from './agentInputChromeStyles';

type RetainedDictationFailure = NonNullable<TextInputDictation['failure']>;

type DictationRecoveryActions = Pick<TextInputDictation, 'status' | 'onRetry' | 'onDiscard' | 'onOpenSetup'> & Readonly<{
  failure: RetainedDictationFailure;
  testID: string;
}>;

/** Both field layouts consume the same recovery actions and their availability. */
function projectDictationRecovery(props: DictationRecoveryActions) {
  const transcribing = props.status === 'transcribing';
  return {
    // A running Retry is what happens now: the failure it answers, and what would fix it, leave until it settles.
    transcribing,
    reason: transcribing ? t('voiceAssistant.transcribing') : presentVoiceDictationFailure(props.failure),
    modelRecovery: !transcribing && props.failure.reason === 'transcription_model_not_installed' ? <DictationModelPackRecovery /> : null,
    setup: !transcribing && voiceDictationFailureNeedsSetup(props.failure.reason)
      ? { label: t('voicePresence.recovery.setUp'), onPress: props.onOpenSetup, testID: `${props.testID}-setup` }
      : null,
    retry: props.failure.reason === 'recorded_audio_limit_exceeded' ? undefined : { label: t('common.retry'), testID: `${props.testID}-retry`,
      disabled: props.failure.canRetry !== true || transcribing, busy: transcribing, onPress: props.onRetry },
    discard: { label: t('common.discard'), testID: `${props.testID}-discard`, onPress: props.onDiscard },
  };
}

/** The same kept-recording recovery in a plugin field's accessory slot. */
export function DictationRecoveryAccessory(props: DictationRecoveryActions): React.ReactElement {
  const recovery = projectDictationRecovery(props);
  const { retry } = recovery;
  return <View style={accessoryStyles.recovery}>
    {recovery.setup ? <IconButton testID={recovery.setup.testID} iconName="gear" variant="plain"
      size={AGENT_INPUT_QUIET_ICON_SIZE_PX} iconSize={16} accessibilityLabel={recovery.setup.label}
      tooltip={recovery.setup.label} tooltipPlacement="bottom" onPress={recovery.setup.onPress} /> : null}
    {retry ? <IconButton testID={retry.testID} iconName="arrow-clockwise" variant="plain" tone="danger" size={AGENT_INPUT_QUIET_ICON_SIZE_PX} iconSize={16}
      accessibilityLabel={`${retry.label}. ${recovery.reason}`} tooltip={recovery.reason} tooltipPlacement="bottom"
      disabled={retry.disabled} onPress={() => { void retry.onPress(); }} /> : null}
    <IconButton testID={recovery.discard.testID} iconName="x" variant="plain" size={AGENT_INPUT_QUIET_ICON_SIZE_PX} iconSize={14}
      accessibilityLabel={recovery.discard.label} tooltip={recovery.discard.label} tooltipPlacement="bottom"
      onPress={() => { void recovery.discard.onPress(); }} />
  </View>;
}

const accessoryStyles = StyleSheet.create((theme) => ({
  recovery: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2 },
}));

/**
 * The failure the recovery line shows. The controller drops its failure while a Retry transcribes the
 * kept recording; the line stays in place through the retry (its Retry busy, "Transcribing" instead of the
 * cause), so the field does not jump and a repeated failure names its cause there again. Success, Discard or a new start
 * clear it. A failure without a kept recording (`canRetry` absent) is not this line's.
 */
export function useDictationRecoveryFailure(
  failure: TextInputDictation['failure'],
  status: TextInputDictation['status'],
): RetainedDictationFailure | null {
  const shown = React.useRef<RetainedDictationFailure | null>(null);
  const retained = failure && failure.canRetry !== undefined ? failure : null;
  if (retained) shown.current = retained;
  else if (status !== 'transcribing') shown.current = null;
  return shown.current;
}

/**
 * Dictation's one recovery look, a quiet line beside the field for every failure.
 * A missing daemon model adds the existing pack installer beside the kept recording's Retry.
 *
 * A failure whose recording was kept names the cause and offers Discard and, when possible, Retry; a cause
 * fixed in Dictation's setup also offers Set up in its sentence. It stays while the recording is
 * retained, says that it transcribes while a Retry runs, and leaves the field's text alone. Retry waits
 * while capture is still settling or a retry is already transcribing; both operations dispatch through
 * the field's Dictation Actions (`useTextInputDictation`). A dictation that kept nothing (a refused
 * microphone, a setup problem, no speech) is a `notice`: its cause, its one action and a close.
 */
export function AgentInputDictationRecovery(
  props: Readonly<{
    failure: TextInputDictation['failure'];
    notice: TextInputDictationNotice | null;
    status: TextInputDictation['status'];
    onRetry: TextInputDictation['onRetry'];
    onDiscard: TextInputDictation['onDiscard'];
    onDismissNotice: TextInputDictation['onDismissNotice'];
    onOpenSetup: TextInputDictation['onOpenSetup'];
    testID?: string;
  }>,
): React.ReactElement | null {
  const testID = props.testID ?? 'agent-input-dictation-recovery';
  if (!props.failure) {
    const { notice } = props;
    if (!notice) return null;
    return (
      <SurfaceStateCard
        testID={testID}
        size="line"
        kind={notice.kind === 'message' ? 'warning' : 'error'}
        accessibilitySemantics="alert"
        title={notice.title}
        action={notice.action ? { label: notice.action.label, testID: `${testID}-action`, onPress: notice.action.onPress } : undefined}
        secondaryAction={{ label: t('common.close'), testID: `${testID}-close`, onPress: props.onDismissNotice }}
      />
    );
  }
  const recovery = projectDictationRecovery({ ...props, failure: props.failure, testID });
  return (
    <>
      <SurfaceStateCard
        testID={testID}
        size="line"
        // Its Retry already spins, so the line itself is calm.
        {...(recovery.transcribing ? { kind: 'empty', iconName: 'waveform' } as const : { kind: 'error', accessibilitySemantics: 'alert' } as const)}
        title={recovery.reason}
        reasonContent={recovery.setup ? (
          <TextLinkButton testID={recovery.setup.testID} size="meta" label={recovery.setup.label} onPress={recovery.setup.onPress} />
        ) : undefined}
        reason={recovery.setup?.label}
        action={recovery.retry}
        secondaryAction={recovery.discard}
      />
      {recovery.modelRecovery}
    </>
  );
}
