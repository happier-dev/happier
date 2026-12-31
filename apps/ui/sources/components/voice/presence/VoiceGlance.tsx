import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { VoiceComposerPlanet } from '@/components/voice/composer/VoiceComposerPlanet';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { WidgetGlanceRow } from '@/components/widgets/glance/WidgetGlanceRow';
import { Typography } from '@/constants/Typography';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import type { VoiceSurfaceViewModel } from '@/components/voice/surface/useVoiceSurfaceModel';
import type { VoiceSurfaceTranscriptEntry } from '@/components/voice/surface/mergeVoiceSurfaceTranscriptEntries';
import { useLocalSetting, useSessionSelector } from '@/sync/domains/state/storage';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';
import type { Session } from '@/sync/domains/state/storageTypes';
import {
  deriveLatestPendingRequestObservedAtFromSession,
  derivePendingRequestFlagsFromSession,
} from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readSessionRuntimeObservation } from '@/sync/domains/session/sessionRuntimeObservation';
import { selectVoiceCanApproveRequests } from '@/voice/context/voiceContextPrefs';
import { useHostActivelyFocused } from '@/utils/runtime/useHostActivelyViewed';
import {
  getSessionName,
  getSessionStatus,
  useSessionStatus,
  type SessionStatus,
} from '@/utils/sessions/sessionUtils';
import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { t } from '@/text';

import { VoiceMark } from './VoiceMark';
import { resolveVoiceMarkPose } from './resolveVoiceMarkPose';
import { resolveVoicePresenceCaption } from './resolveVoicePresenceCaption';
import { VoiceNeedsYouPrompts } from './VoiceNeedsYouPrompts';
import { VoiceEndedPendingApproval } from './VoiceEndedPendingApproval';
import { presentVoiceContinuation } from '@/voice/transcript/voiceTranscriptNotePresentation';
import { VoiceGlanceComposer } from './VoiceGlanceComposer';
import { VoiceStatusCell } from './VoiceStatusCell';
import { VoiceTransport } from './VoiceTransport';
import { VoiceReadAloudStatus, VoiceReadAloudStopPill, type VoiceReadAloud } from './VoiceReadAloud';
import { resolveVoicePresenceReadAloud, type VoicePresenceReading } from './resolveVoicePresenceReadAloud';
import { useVoiceTargetName, useVoiceTargetOnScreen, VoiceTargetIdentity } from './VoiceTargetIdentity';
import {
  formatVoiceElapsed,
  readVoiceElapsedStartedAt,
  VoiceElapsed,
  VoiceStatusLine,
} from './VoiceStatusLine';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import {
  formatHappierVoiceDuration,
  formatHappierVoiceResetDate,
  type HappierVoiceMinutes,
  useHappierVoiceMinutes,
} from '@/voice/minutes/happierVoiceMinutes';
import { VoiceQuotaActions, VoiceQuotaActionsView } from './VoiceQuotaActions';
import { VoiceSharingTrigger, VoiceVisualControls } from './VoiceBrowserControls';
import { VoiceBrowserWorkCard } from './VoiceBrowserWorkCard';
import { VoiceWaitingApprovals } from './VoiceWaitingApproval';

/** How many of the latest turns the glance reads back; the full history is the conversation itself. */
const GLANCE_TURNS = 3;

export type VoiceGlancePresentation = 'companion' | 'popover' | 'sheet';

type VoiceGlanceQuota = Readonly<{
  minutes: HappierVoiceMinutes | null;
  onAddMinutes: () => void;
  onSwitchOwnStack?: () => void;
}>;

/**
 * The Voice section: one component, three hosts (§4.3) — leading the Companion (WidgetFrame Plain),
 * anchored under the top-bar pill / island / orb as a popover, and as the phone sheet.
 *
 * It renders the canonical surface model: the attempt projection for state and controls, the
 * canonical transcript for the turns, the delegated-work channel for the handoff row. It decides
 * nothing; every press is the model's own handler.
 */
export const VoiceGlance = React.memo(function VoiceGlance(
  props: Readonly<{
    model: VoiceSurfaceViewModel;
    presentation: VoiceGlancePresentation;
    /** The host's header controls (the Companion item menu, a sheet's collapse). */
    menu?: React.ReactNode;
    /** Replays the frame's one-shot ring when it changes (a container revealed this section). */
    fresh?: number;
    /** Read-aloud (`useVoiceReadAloud`, from the host): its word leads the status and its own Stop joins the transport. */
    readAloud?: VoiceReadAloud;
    quota?: VoiceGlanceQuota;
    /** The host keeps `VoiceGlanceActions` in reach itself, so what stands above them can scroll. */
    actionsPinned?: boolean;
    testID?: string;
  }>,
): React.ReactElement {
  const { model } = props;
  const voice = model.attemptControl;
  const startedAt = readVoiceElapsedStartedAt(voice);
  const testID = props.testID ?? 'voice-glance';
  // Talking to a Session (lab `b-voice A`): the title names it beside its avatar, and the source is
  // the provider with the voice the attempt actually applied — never the saved preference.
  const boundTarget = voice.targetSessionAddress ?? null;
  // On the target Session's own page the page names it: the section is just "Voice 2:14".
  const onScreen = useVoiceTargetOnScreen(boundTarget);
  const boundName = useVoiceTargetName(onScreen ? null : boundTarget);
  const target = model.targetLabel ?? t('voicePresence.globalVoice');
  const source = boundName || onScreen
    ? voice.inUseVoice && model.providerLabel
      ? t('sessionVoice.currentVoice', {
          provider: model.providerLabel,
          voice: voice.inUseVoice.displayName,
        })
      : (model.providerLabel ?? undefined)
    : model.providerLabel
      ? `${target} · ${model.providerLabel}`
      : target;
  return (
    <WidgetFrame
      testID={testID}
      frameStyle="plain"
      placement="companion"
      // The Voice section heads itself with a title ("Voice 2:14", "Talking to Review #2481"), lab A/NY,
      // in every host: it is the section, not a quiet glance among grouped rows.
      pageSection
      mark={
        boundTarget && boundName ? (
          <VoiceTargetIdentity
            address={boundTarget}
            size="hero"
            avatarOnly
            testID={`${testID}-target`}
          />
        ) : undefined
      }
      title={
        boundName
          ? voice.live
            ? t('sessionVoice.talkingTo', { name: boundName })
            : boundName
          : t('voicePresence.title')
      }
      source={source}
      // A Session's own name can run long in any state (live with a clock, or ended without one):
      // the service line always reads beneath it instead of being pushed out of the header.
      sourcePlacement={boundName ? 'below' : undefined}
      menu={props.menu}
      controlsStayShown={props.presentation !== 'companion'}
      // Alone on its own floating surface (popover, sheet) the surface is the boundary; the
      // "next item" hairline belongs only between Companion items.
      grouped={props.presentation !== 'companion'}
      // The call's clock reads with its title ("Voice 2:14"), not across the header. The popover opens from
      // the pill, which stays in view with the same clock.
      titleMeta={
        startedAt !== null && props.presentation !== 'popover' ? <VoiceElapsed startedAt={startedAt} /> : undefined
      }
      fresh={props.fresh}
      body={{
        kind: 'content',
        children: (
          <View style={props.presentation === 'sheet' ? stylesheet.contentSheet : stylesheet.content}>
            <VoiceGlanceBody
              model={model}
              presentation={props.presentation}
              readAloud={props.readAloud}
              quota={props.quota}
              testID={testID}
            />
            {props.actionsPinned ? null : (
              <VoiceGlanceActions model={model} presentation={props.presentation} readAloud={props.readAloud} testID={testID} />
            )}
          </View>
        ),
      }}
    />
  );
});

/** The call's controls and its one field: always in reach under what the glance shows. */
export const VoiceGlanceActions = React.memo(function VoiceGlanceActions(
  props: Readonly<{
    model: VoiceSurfaceViewModel;
    presentation: VoiceGlancePresentation;
    readAloud?: VoiceReadAloud;
    testID: string;
  }>,
): React.ReactElement | null {
  const { model } = props;
  const voice = model.attemptControl;
  const sheet = props.presentation === 'sheet';
  const turn = React.useMemo(() => ({
    canBargeIn: model.canBargeIn,
    onBargeIn: model.onBargeIn,
    canCancelTurn: model.canCancelTurn,
    onCancelTurn: model.onCancelTurn,
  }), [model.onBargeIn, model.canBargeIn, model.canCancelTurn, model.onCancelTurn]);
  // Its remedies stand in the body.
  if (voice.quotaRecovery) return null;
  return (
    <View style={sheet ? stylesheet.actionsSheet : stylesheet.actions}>
      {/* An ended call has its own ways on in the body. */}
      {!voice.live && voice.ended ? null : (
        <VoiceTransport
          voice={voice}
          size={sheet ? 'sheet' : 'glance'}
          readAloud={resolveVoicePresenceReadAloud(voice, props.readAloud)?.readAloud}
          turn={turn}
          dismissInHostMenu={props.presentation === 'companion'}
          narrow={props.presentation === 'companion'}
          testID={`${props.testID}-transport`}
        />
      )}
      {/* One field through rest, call and end: it keeps its place and its words while the state above changes. */}
      <VoiceGlanceComposer
        voice={voice}
        canSendToCall={model.status === 'connected' || voice.surfaceState === 'reconnecting'}
        testID={`${props.testID}-composer`}
      />
    </View>
  );
});

/** One helpful line per state (lab ST captions); a failure names what failed instead. */
function resolveVoiceGlanceCaption(
  model: VoiceSurfaceViewModel,
  targetName: string | null,
): string {
  const voice = model.attemptControl;
  if (voice.recoveryAvailable && model.subtitle) return model.subtitle;
  return (
    resolveVoicePresenceCaption(voice, targetName) ??
    voice.startRefusal?.reason ??
    model.subtitle ??
    voice.micStateLabel
  );
}

const VoiceGlanceBody = React.memo(function VoiceGlanceBody(
  props: Readonly<{
    model: VoiceSurfaceViewModel;
    presentation: VoiceGlancePresentation;
    readAloud?: VoiceReadAloud;
    quota?: VoiceGlanceQuota;
    testID: string;
  }>,
) {
  const styles = stylesheet;
  const { model } = props;
  const voice = model.attemptControl;
  const sheet = props.presentation === 'sheet';
  const holdEnabled = useLocalSetting('voiceHoldToTalkEnabled');
  const isActivelyFocused = useHostActivelyFocused();
  // The transport then shows the one Stop, which ends the reply and the work under way.
  const transportStops = model.canCancelTurn && !model.canBargeIn;
  const reading = resolveVoicePresenceReadAloud(voice, props.readAloud);
  const turns = React.useMemo(
    () =>
      model.visibleTranscriptEntries
        .filter((entry) => entry.kind !== 'note')
        .slice(-GLANCE_TURNS),
    [model.visibleTranscriptEntries],
  );
  const targetName = useVoiceTargetName(voice.targetSessionAddress);
  if (!voice.live && voice.ended) {
    return (
      <VoiceGlanceEnded model={model} sheet={sheet} reading={reading} testID={props.testID} />
    );
  }
  if (voice.quotaRecovery) {
    return <VoiceGlanceQuotaRecovery model={model} presentation={props.presentation} testID={props.testID} quota={props.quota} />;
  }
  const showTurns =
    model.activityFeedEnabled &&
    model.expanded &&
    turns.length > 0 &&
    voice.canStop;
  // The caption is the call's own fact (what failed, or the state's one helpful line); delegated
  // work keeps its own line below so an agent's status never reads as the call's state.
  const line = resolveVoiceGlanceCaption(model, targetName);
  // A state whose one line is its own word ("Ending…") says it once.
  const caption = line === voice.statusWord ? null : line;
  return (
    <View style={sheet ? styles.bodySheet : styles.body}>
      <View style={sheet ? styles.heroSheet : styles.hero}>
        {holdEnabled && voice.canHoldToTalk ? (
          <VoiceComposerPlanet
            testID={`${props.testID}-hold`}
            markSize={sheet ? 64 : 44}
            pose={resolveVoiceMarkPose(voice)}
            markEvent={voice.markEvent}
            muted={voice.live && voice.muted}
            accessibilityLabel={voice.primaryActionLabel ?? t('voiceAssistant.endVoice')}
            accessibilityHint={voice.surfaceState === 'connecting' ? undefined : t('voicePresence.holdToTalkHint')}
            onPress={voice.onToggle}
            beginHoldToTalk={voice.beginHoldToTalk}
            isActivelyFocused={isActivelyFocused}
          />
        ) : <VoiceMark voice={voice} size={sheet ? 64 : 44} />}
        <View style={styles.heroText}>
          <VoiceGlanceStatusWord voice={voice} readAloud={reading?.readAloud ?? null} testID={props.testID} />
          {caption ? (
            <Text
              style={sheet ? styles.captionSheet : styles.caption}
              selectable
            >
              {caption}
            </Text>
          ) : null}
          {/* On its own line: beside the status word it would squeeze it (lab bar, narrow). */}
          {voice.live ? <VoiceSharingTrigger
            canUseBrowserTools={voice.canUseBrowserTools === true}
            processor={voice.serviceTitle ?? t('voicePresence.title')}
          /> : null}
        </View>
      </View>
      {model.hostedLeaseWarningMinutes === undefined ? null : (
        <VoiceGlanceQuotaLow minutes={model.hostedLeaseWarningMinutes} sheet={sheet} testID={props.testID} quota={props.quota} />
      )}
      {showTurns ? <VoiceGlanceTurns turns={turns} sheet={sheet} /> : null}
      {model.activityFeedEnabled && !model.expanded && voice.canStop ? (
        <HappierPressable
          testID={`${props.testID}-show-transcript`}
          accessibilityRole="button"
          accessibilityLabel={model.toggleActivityLabel}
          onPress={model.onToggleExpanded}
          style={styles.quietLink}
        >
          <Text style={styles.quietLinkLabel}>
            {t('voicePresence.showConversation')}
          </Text>
        </HappierPressable>
      ) : null}
      {voice.preparedInstructionsFor ? (
        <VoiceSpeaksFrom
          address={voice.preparedInstructionsFor}
          sheet={sheet}
          testID={`${props.testID}-speaks-from`}
        />
      ) : null}
      {voice.statusCell === 'needs_you' &&
      voice.pendingRequestSessionAddress ? (
        <VoiceNeedsYouPrompts
          address={voice.pendingRequestSessionAddress}
          testID={`${props.testID}-needs-you`}
          hint={<VoiceNeedsYouHint testID={`${props.testID}-needs-you-hint`} />}
        />
      ) : null}
      {model.delegatedWork ? (
        <VoiceGlanceHandoff model={model} testID={`${props.testID}-handoff`} />
      ) : null}
      {voice.live ? <>
        <VoiceWaitingApprovals />
        <VoiceBrowserWorkCard onStop={model.onCancelTurn} stopBeside={transportStops} />
        <VoiceVisualControls
          working={model.mode === 'thinking' || model.mode === 'speaking'}
          canUseBrowserTools={voice.canUseBrowserTools === true}
          // The transport's own Stop does the same; without it, work under way still needs one.
          onStop={(model.mode === 'thinking' || model.mode === 'speaking') && !transportStops ? model.onCancelTurn : undefined}
          processor={voice.serviceTitle ?? t('voicePresence.title')}
        />
      </> : null}
    </View>
  );
});

/**
 * How the waiting request can be answered (lab NY "Read aloud · say yes or no, or tap"): Voice read it
 * out; with spoken approval on the person may answer aloud, otherwise only a tap decides. The
 * preference is read through the same reader that tells the Voice agent whether it may approve.
 */
function VoiceNeedsYouHint(props: Readonly<{ testID: string }>): React.ReactElement {
  const spoken = useSettingsSelector(selectVoiceCanApproveRequests, ['voice']);
  return (
    <Text testID={props.testID} style={stylesheet.needsYouHint}>
      {spoken ? t('voicePresence.needsYouHint.spoken') : t('voicePresence.needsYouHint.tap')}
    </Text>
  );
}

/** The hero's status word: an active reading leads it (its own word), otherwise the call's state. */
function VoiceGlanceStatusWord(
  props: Readonly<{
    voice: VoiceSurfaceViewModel['attemptControl'];
    readAloud: VoiceReadAloud | null;
    testID: string;
  }>,
): React.ReactElement {
  return props.readAloud ? (
    <VoiceReadAloudStatus
      phase={props.readAloud.phase}
      size="hero"
      testID={`${props.testID}-read-aloud-status`}
    />
  ) : (
    <VoiceStatusLine voice={props.voice} size="hero" />
  );
}

/**
 * Whose instructions this call speaks from (lab `b-voice A`): the receipt of an attempt whose
 * Instructions were actually prepared, named through the same Session-name owner as the target. A
 * receipt whose Session this device cannot name leaves no footer rather than a guess.
 */
const VoiceSpeaksFrom = React.memo(function VoiceSpeaksFrom(
  props: Readonly<{
    address: NonNullable<
      VoiceSurfaceViewModel['attemptControl']['preparedInstructionsFor']
    >;
    sheet: boolean;
    testID: string;
  }>,
) {
  const styles = stylesheet;
  const { theme } = useUnistyles();
  const name = useVoiceTargetName(props.address);
  if (!name) return null;
  return (
    <View
      testID={props.testID}
      style={[styles.speaksFrom, props.sheet ? styles.speaksFromSheet : null]}
    >
      <Icon
        name="file-text"
        size={ICON_SIZE.xs}
        color={theme.colors.text.secondary}
      />
      <Text style={styles.speaksFromLabel} numberOfLines={2}>
        {t('sessionVoice.speaksFrom', { name })}
      </Text>
    </View>
  );
});

/**
 * After a clean End (lab ST "ended"): the dots have regathered into the microphone, the call's
 * length, the reassurance that it is saved, and the two next steps — back to the conversation, or
 * talk again. A reading that outlives the call takes the status word and its Stop leads the row,
 * beside the way back; talking again waits for it (the hero mark still starts), so the narrow
 * Companion row keeps two controls instead of four.
 */
const VoiceGlanceEnded = React.memo(function VoiceGlanceEnded(
  props: Readonly<{
    model: VoiceSurfaceViewModel;
    sheet: boolean;
    reading: VoicePresenceReading | null;
    testID: string;
  }>,
) {
  const styles = stylesheet;
  const { theme } = useUnistyles();
  const voice = props.model.attemptControl;
  const ended = voice.ended!;
  const readAloud = props.reading?.readAloud ?? null;
  // On the conversation's own page the way back is already where the person is: only talking again remains.
  const conversationOnScreen = useVoiceTargetOnScreen(voice.openConversationSessionAddress);
  // Continued on another device (lab C1): the conversation moved; this device only let its own
  // microphone go. Viewer-relative words from the same formatter the transcript note uses.
  const continued =
    ended.reason.kind === 'continued_elsewhere'
      ? presentVoiceContinuation(ended.reason.continuation)
      : null;
  const elapsed =
    ended.startedAt === null
      ? null
      : formatVoiceElapsed(
          Math.max(0, Math.round((ended.endedAt - ended.startedAt) / 1000)),
        );
  const size = props.sheet ? 'normal' : 'small';
  const iconSize = props.sheet ? 18 : 14;
  return (
    <View
      testID={`${props.testID}-ended`}
      style={props.sheet ? styles.bodySheet : styles.body}
    >
      <View style={props.sheet ? styles.heroSheet : styles.hero}>
        <VoiceMark voice={voice} size={props.sheet ? 64 : 44} />
        <View style={styles.heroText}>
          <VoiceGlanceStatusWord voice={voice} readAloud={readAloud} testID={props.testID} />
          {continued ? (
            <Text
              testID={`${props.testID}-continued`}
              style={props.sheet ? styles.captionSheet : styles.caption}
            >
              {continued}
            </Text>
          ) : elapsed ? (
            <Text style={props.sheet ? styles.captionSheet : styles.caption}>
              {t('voicePresence.endedCaption', { elapsed })}
            </Text>
          ) : null}
        </View>
      </View>
      <VoiceEndedPendingApproval
        ended={ended}
        testID={`${props.testID}-ended-pending`}
      />
      {/* The two next steps carry equal weight (lab ST ended): back to the conversation, or talk
          again. Starting fresh is the least-used, so it is the quiet one, still named. A narrow
          column wraps the row rather than squeezing a label. */}
      <View style={styles.endedControls}>
        {readAloud ? (
          <VoiceReadAloudStopPill
            readAloud={readAloud}
            size={size}
            iconSize={iconSize}
            style={styles.endedQuiet}
            testID={`${props.testID}-read-aloud-stop`}
          />
        ) : null}
        {voice.canOpenConversation && !conversationOnScreen ? (
          <RoundButton
            testID={`${props.testID}-open-conversation`}
            display="secondary"
            size={size}
            style={styles.endedOpen}
            title={t('voicePresence.openConversation')}
            onPress={voice.onOpenConversation}
            leading={
              <Icon
                name="arrow-right"
                size={iconSize}
                color={theme.colors.text.secondary}
              />
            }
          />
        ) : null}
        {/* While New is offered, Start resumes this conversation, so it says Continue. Starting fresh
            is the least-used of the three, so it is the one that needs no word. */}
        {voice.canStart && !readAloud ? (
          <RoundButton
            testID={`${props.testID}-start-again`}
            display="secondary"
            size={size}
            style={styles.endedQuiet}
            title={voice.onNewConversation ? t('voicePresence.continueConversation') : t('voicePresence.startAgain')}
            onPress={voice.onPrimaryAction}
          />
        ) : null}
        {voice.canStart && voice.onNewConversation && !readAloud ? (
          <RoundButton
            testID={`${props.testID}-new-conversation`}
            display="inverted"
            size={size}
            style={styles.endedQuiet}
            title={t('voicePresence.newConversationShort')}
            accessibilityLabel={t('voicePresence.newConversation')}
            textStyle={styles.startAgain}
            onPress={voice.onNewConversation}
            leading={<Icon name="plus" size={iconSize} color={theme.colors.text.secondary} />}
          />
        ) : null}
      </View>
    </View>
  );
});


const VoiceGlanceQuotaLow = React.memo(function VoiceGlanceQuotaLow(
  props: Readonly<{ minutes: number; sheet: boolean; testID: string; quota?: VoiceGlanceQuota }>,
) {
  const balance = useHappierVoiceMinutes(props.quota === undefined);
  return (
    <View testID={`${props.testID}-quota-low`} style={props.sheet ? stylesheet.quotaLowSheet : stylesheet.quotaLow}>
      <Text style={[props.sheet ? stylesheet.captionSheet : stylesheet.caption, stylesheet.quotaLowText]}>
        {t('settingsVoice.pages.minutes.lowLeaseWarning', { minutes: props.minutes })}
      </Text>
      {props.quota
        ? <VoiceQuotaActionsView {...props.quota} sheet={props.sheet} testID={props.testID} />
        : <VoiceQuotaActions minutes={balance} sheet={props.sheet} testID={props.testID} />}
    </View>
  );
});

const VoiceGlanceQuotaRecovery = React.memo(function VoiceGlanceQuotaRecovery(
  props: Readonly<{ model: VoiceSurfaceViewModel; presentation: VoiceGlancePresentation; testID: string; quota?: VoiceGlanceQuota }>,
) {
  const styles = stylesheet;
  const sheet = props.presentation === 'sheet';
  const voice = props.model.attemptControl;
  const liveMinutes = useHappierVoiceMinutes(props.quota === undefined);
  const minutes = props.quota ? props.quota.minutes : liveMinutes;
  const actionsLayout = { stopped: true, sheet, style: sheet ? stylesheet.stoppedControlsSheet : undefined, testID: props.testID };
  const stopped = voice.quotaRecovery === 'stopped';
  const body = minutes?.month && Number.isFinite(minutes.resetsAtMs)
    ? t('settingsVoice.pages.minutes.usedUpBody', {
        duration: formatHappierVoiceDuration(minutes.month.includedSeconds),
        date: formatHappierVoiceResetDate(minutes.resetsAtMs),
      })
    : t('settingsVoice.pages.minutes.usedUpBodyShort');
  return (
    <View testID={`${props.testID}-quota-stop`} style={sheet ? styles.bodySheet : styles.body}>
      <View style={sheet ? styles.heroSheet : styles.hero}>
        <VoiceMark voice={voice} size={sheet ? 64 : 44} />
        <View style={styles.heroText}>
          <Text style={styles.quotaTitle}>
            {stopped ? t('settingsVoice.pages.minutes.usedUpTitle') : voice.captionLabel}
          </Text>
          {stopped ? <Text style={sheet ? styles.captionSheet : styles.caption}>{body}</Text> : null}
        </View>
        {/* Nothing to retry at 0, so the transport is only its Dismiss: the corner's quiet ×. */}
        <View style={styles.cornerDismiss}>
          <VoiceTransport voice={voice} size="pill" testID={`${props.testID}-transport`} />
        </View>
      </View>
      {props.quota
        ? <VoiceQuotaActionsView {...props.quota} {...actionsLayout} />
        : <VoiceQuotaActions
            {...actionsLayout}
            minutes={minutes}
            onSwitched={voice.onDismissFailedAttempt}
            onResume={voice.onResumeAfterTopUp}
          />}
    </View>
  );
});

const VoiceGlanceTurns = React.memo(function VoiceGlanceTurns(
  props: Readonly<{
    turns: readonly VoiceSurfaceTranscriptEntry[];
    sheet: boolean;
  }>,
) {
  const styles = stylesheet;
  return (
    <View style={[styles.turns, props.sheet ? styles.turnsSheet : null]}>
      {props.turns.map((entry) =>
        entry.kind === 'user' ? (
          <Text
            key={entry.id}
            style={[styles.userTurn, props.sheet ? styles.turnSheet : null]}
          >
            <Text style={styles.who}>{`${t('voicePresence.you')} · `}</Text>
            {entry.text}
          </Text>
        ) : (
          <Text
            key={entry.id}
            style={[
              styles.assistantTurn,
              props.sheet ? styles.turnSheet : null,
              entry.transcriptState === 'partial' ? styles.partial : null,
            ]}
          >
            {entry.text}
          </Text>
        ),
      )}
    </View>
  );
});

type VoiceGlanceHandoffSessionKey = Readonly<{
  id: string;
  serverId: string | undefined;
  agentId: string | null;
  name: string;
  state: SessionStatus['state'];
  statusText: string;
  thinkingAt: number;
  optimisticThinkingAt: number | null | undefined;
  resumingAt: number | null | undefined;
  activeAtWhenOffline: number | null;
  active: boolean;
  archivedAt: number | null | undefined;
  agentState: Session['agentState'];
  pendingPermissionRequestCount: number | undefined;
  pendingUserActionRequestCount: number | undefined;
  pendingRequestObservedAt: number | null | undefined;
  pendingCountPositive: boolean;
}>;

function readVoiceGlanceHandoffSessionKey(session: Session): VoiceGlanceHandoffSessionKey {
  const resolved = readSessionRuntimeObservation(session);
  const pendingFlags = derivePendingRequestFlagsFromSession(resolved, []);
  const pendingRequests = {
    hasPendingPermissionRequests: pendingFlags.hasPendingPermissionRequests,
    hasPendingUserActionRequests: pendingFlags.hasPendingUserActionRequests,
    pendingRequestObservedAt: pendingFlags.hasPendingPermissionRequests || pendingFlags.hasPendingUserActionRequests
      ? deriveLatestPendingRequestObservedAtFromSession(resolved, [])
      : null,
  };
  const status = getSessionStatus(resolved, Date.now(), { pendingRequests });
  return {
    id: resolved.id,
    serverId: resolved.serverId,
    agentId: readSessionPresentationAgentId(resolved),
    name: getSessionName(resolved, undefined, { snapshotOnly: true }),
    state: status.state,
    statusText: status.statusText,
    thinkingAt: resolved.thinkingAt,
    optimisticThinkingAt: resolved.optimisticThinkingAt,
    resumingAt: resolved.resumingAt,
    activeAtWhenOffline: resolved.presence === 'online' ? null : resolved.activeAt,
    active: resolved.active,
    archivedAt: resolved.archivedAt,
    agentState: resolved.agentState,
    pendingPermissionRequestCount: resolved.pendingPermissionRequestCount,
    pendingUserActionRequestCount: resolved.pendingUserActionRequestCount,
    pendingRequestObservedAt: resolved.pendingRequestObservedAt,
    pendingCountPositive: (resolved.pendingCount ?? 0) > 0,
  };
}

function areVoiceGlanceHandoffSessionKeysEqual(
  left: VoiceGlanceHandoffSessionKey,
  right: VoiceGlanceHandoffSessionKey,
): boolean {
  return left.id === right.id
    && left.serverId === right.serverId
    && left.agentId === right.agentId
    && left.name === right.name
    && left.state === right.state
    && left.statusText === right.statusText
    && left.thinkingAt === right.thinkingAt
    && left.optimisticThinkingAt === right.optimisticThinkingAt
    && left.resumingAt === right.resumingAt
    && left.activeAtWhenOffline === right.activeAtWhenOffline
    && left.active === right.active
    && left.archivedAt === right.archivedAt
    && left.agentState === right.agentState
    && left.pendingPermissionRequestCount === right.pendingPermissionRequestCount
    && left.pendingUserActionRequestCount === right.pendingUserActionRequestCount
    && left.pendingRequestObservedAt === right.pendingRequestObservedAt
    && left.pendingCountPositive === right.pendingCountPositive;
}

function useVoiceGlanceHandoffSession(
  sessionId: string,
  serverId: string | null | undefined,
): Session | null {
  const retainedRef = React.useRef<Readonly<{
    key: VoiceGlanceHandoffSessionKey;
    session: Session;
  }> | null>(null);
  const selectSession = React.useCallback((session: Session | null): Session | null => {
    if (!session) {
      retainedRef.current = null;
      return null;
    }
    const key = readVoiceGlanceHandoffSessionKey(session);
    if (retainedRef.current && areVoiceGlanceHandoffSessionKeysEqual(retainedRef.current.key, key)) {
      return retainedRef.current.session;
    }
    retainedRef.current = { key, session };
    return session;
  }, []);
  return useSessionSelector(sessionId, serverId?.trim() || undefined, selectSession);
}

/** The work Voice handed to a session: where it runs and what it is doing now, with its live cell. */
const VoiceGlanceHandoff = React.memo(function VoiceGlanceHandoff(
  props: Readonly<{ model: VoiceSurfaceViewModel; testID: string }>,
) {
  const styles = stylesheet;
  const { theme } = useUnistyles();
  const work = props.model.delegatedWork!;
  // Where the work runs, named and marked the way the session list does it, and what it is doing
  // now in the shared session word (lab A: mark · title · cell · "Working"). Without a known session
  // the agent's own status line names the work instead.
  const session = useVoiceGlanceHandoffSession(work.sessionId, work.serverId);
  const isSessionVisible = useSessionRecordingVisibility();
  const identityVisible = isSessionVisible({ sessionId: work.sessionId, serverId: session?.serverId });
  const sessionStatus = useSessionStatus(session ?? null, {
    subscribeToSession: false,
  });
  const agentId = session && identityVisible ? readSessionPresentationAgentId(session) : null;
  const title = !identityVisible ? t('message.provenanceSession') : session ? getSessionName(session) : work.statusText;
  const status =
    sessionStatus?.statusText ??
    (work.thinking || !work.statusText
      ? t('voiceSurface.delegatedWorking')
      : null);
  const label = [title, status].filter(Boolean).join(', ');
  // The row leads to the working session through ordinary Session navigation (`session.open`).
  const onOpenDelegatedSession = props.model.onOpenDelegatedSession;
  const onPress = React.useCallback(() => onOpenDelegatedSession(work), [onOpenDelegatedSession, work]);
  const cell = work.thinking ? <VoiceStatusCell kind="working" size={12} /> : null;
  return (
    <WidgetGlanceRow
      testID={props.testID}
      accessibilityLabel={label}
      onPress={onPress}
      mark={agentId && hasAgentIconMark(agentId, theme) ? <AgentIcon agentId={agentId} size={15} /> : title ? undefined : cell}
      title={title || status || ''}
      trailing={
        <View style={styles.handoffTrailing}>
          {title && status ? (
            <>
              {cell}
              <Text style={styles.handoffLabel} numberOfLines={1}>
                {status}
              </Text>
            </>
          ) : null}
          <Icon name="caret-right" size={12} color={theme.colors.text.tertiary} />
        </View>
      }
    />
  );
});

const stylesheet = StyleSheet.create((theme) => ({
  content: { gap: theme.space.s8, paddingBottom: theme.space.s4 },
  contentSheet: { gap: theme.space.s8, paddingBottom: theme.space.s8 },
  // The body's own end and the content's gap leave the same room above them as between them.
  actions: { gap: theme.space.s12 },
  actionsSheet: { gap: theme.space.s16 },
  body: { gap: theme.space.s12, paddingBottom: theme.space.s4 },
  bodySheet: { gap: theme.space.s16, paddingBottom: theme.space.s8 },
  hero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
    paddingLeft: theme.space.s10,
    marginTop: theme.space.s2,
  },
  heroSheet: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s24,
    paddingLeft: theme.space.s16,
    marginTop: theme.space.s6,
  },
  heroText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  caption: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  captionSheet: {
    ...Typography.default(),
    fontSize: 14,
    lineHeight: 19,
    color: theme.colors.text.secondary,
  },
  // The low-minutes warning keeps the body edge its remedies and the transport share, with room before the remedies.
  quotaLow: { gap: theme.space.s8 },
  quotaLowSheet: { gap: theme.space.s10 },
  quotaLowText: { color: theme.colors.state.attention.foreground },
  quotaTitle: {
    ...Typography.variant('heading'),
    color: theme.colors.text.primary,
  },
  turns: { gap: theme.space.s8 },
  turnsSheet: { gap: theme.space.s10 },
  userTurn: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  assistantTurn: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
  },
  turnSheet: { fontSize: 15, lineHeight: 21 },
  partial: { color: theme.colors.text.secondary },
  who: { color: theme.colors.text.tertiary },
  speaksFrom: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    paddingLeft: theme.space.s10,
  },
  speaksFromSheet: { paddingLeft: theme.space.s16 },
  speaksFromLabel: {
    flexShrink: 1,
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  // Tucked under the request card it explains, at the card's own edge.
  needsYouHint: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    marginTop: -theme.space.s6,
    paddingLeft: theme.space.s2,
  },
  quietLink: { alignSelf: 'flex-start' },
  quietLinkLabel: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  handoffTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    maxWidth: '60%',
    gap: theme.space.s4,
  },
  handoffLabel: {
    flexShrink: 1,
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  // The ended state's actions: one row where they fit, wrapping in the narrow Companion column.
  endedControls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  // The phone sheet stacks the stopped remedies at full width, where the thumb reaches.
  stoppedControlsSheet: { alignItems: 'stretch', gap: theme.space.s8 },
  cornerDismiss: { alignSelf: 'flex-start' },
  // The way back stands apart from talking again (lab ST ended).
  endedOpen: { flexShrink: 1, minWidth: 0, marginRight: 'auto' },
  endedQuiet: { flexShrink: 0 },
  startAgain: { color: theme.colors.text.secondary },
}));
