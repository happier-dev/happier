import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { projectHappierVoiceMinutes } from '@/voice/minutes/happierVoiceMinutes';
import {
  HappierVoiceMinutesSheetBody,
  type HappierVoiceMinutesScreen,
} from '@/voice/minutes/HappierVoiceMinutesSheet';
import { VoiceStatusCardView } from '@/voice/settings/status/VoiceStatusCard';
import { resolveVoiceAttemptControl } from '@/components/voice/attempt/resolveVoiceAttemptControl';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { VoiceGlance } from '@/components/voice/presence/VoiceGlance';
import type { VoiceSurfaceViewModel } from '@/components/voice/surface/useVoiceSurfaceModel';

/**
 * Static specimen of the Happier Voice minutes surfaces (lab voice-hosted-plans-v12-1202): the real status card
 * and minutes sheet drawings at fixture balances. `?sheet=add|pending|added`. No sign-in.
 * It follows the app theme (Appearance setting or the browser's colour scheme) rather than a page-local
 * ScopedTheme: the sheet mounts in the modal host outside this page, so a scoped theme drew a dark page under a
 * light sheet.
 */
const PACK_OFFERS = [{ minutes: 60, amountMinor: 600, currency: 'USD' }, { minutes: 200, amountMinor: 1800, currency: 'USD' }];
const RESETS = '2027-01-01T00:00:00Z';
const BAL = {
  plus: projectHappierVoiceMinutes({
    remainingSeconds: 78 * 60,
    monthlyIncludedSeconds: 30 * 60,
    packRemainingSeconds: 60 * 60,
    resetsAt: RESETS,
    planId: 'plus',
    maxConcurrentSessions: 1,
    canPurchaseTopUp: true,
    packOffers: PACK_OFFERS,
    status: 'ready',
  }),
  low: projectHappierVoiceMinutes({
    remainingSeconds: 4 * 60,
    monthlyIncludedSeconds: 30 * 60,
    packRemainingSeconds: 0,
    resetsAt: RESETS,
    planId: 'plus',
    maxConcurrentSessions: 1,
    canPurchaseTopUp: true,
    packOffers: PACK_OFFERS,
    status: 'low',
  }),
  out: projectHappierVoiceMinutes({
    remainingSeconds: 0,
    monthlyIncludedSeconds: 30 * 60,
    packRemainingSeconds: 0,
    resetsAt: RESETS,
    planId: 'plus',
    maxConcurrentSessions: 1,
    canPurchaseTopUp: true,
    packOffers: PACK_OFFERS,
    status: 'depleted',
  }, { monthlySeconds: 3 * 60 + 12, packSeconds: 45 }),
  free: projectHappierVoiceMinutes({
    remainingSeconds: 0,
    monthlyIncludedSeconds: 0,
    packRemainingSeconds: 0,
    resetsAt: RESETS,
    planId: null,
    canPurchaseTopUp: true,
    packOffers: PACK_OFFERS,
    status: 'no_minutes_on_plan',
  }),
  added: projectHappierVoiceMinutes({
    remainingSeconds: 60 * 60,
    monthlyIncludedSeconds: 30 * 60,
    packRemainingSeconds: 60 * 60,
    resetsAt: RESETS,
    planId: 'plus',
    canPurchaseTopUp: true,
    packOffers: PACK_OFFERS,
    status: 'ready',
  }),
};
/** Amounts around one minute, and what the last call used: from the month, from a pack, or both. */
const AMOUNT_CASES = [
  {
    key: 'month-30s',
    minutes: projectHappierVoiceMinutes({
      remainingSeconds: 30, monthlyIncludedSeconds: 30, packRemainingSeconds: 0, resetsAt: RESETS, planId: 'plus',
      canPurchaseTopUp: true, packOffers: PACK_OFFERS, status: 'low',
    }),
  },
  {
    key: 'month-61s',
    minutes: projectHappierVoiceMinutes({
      remainingSeconds: 61, monthlyIncludedSeconds: 61, packRemainingSeconds: 0, resetsAt: RESETS, planId: 'plus',
      canPurchaseTopUp: true, packOffers: PACK_OFFERS, status: 'low',
    }),
  },
  {
    key: 'last-call-month',
    minutes: projectHappierVoiceMinutes({
      remainingSeconds: 29 * 60 + 52, monthlyIncludedSeconds: 30 * 60, packRemainingSeconds: 0, resetsAt: RESETS, planId: 'plus',
      canPurchaseTopUp: true, packOffers: PACK_OFFERS, status: 'ready',
    }, { monthlySeconds: 8, packSeconds: 0 }),
  },
  {
    key: 'last-seconds',
    minutes: projectHappierVoiceMinutes({
      remainingSeconds: 30, monthlyIncludedSeconds: 30 * 60, packRemainingSeconds: 0, resetsAt: RESETS, planId: 'plus',
      canPurchaseTopUp: true, packOffers: PACK_OFFERS, status: 'low',
    }, { monthlySeconds: 17 * 60 + 40, packSeconds: 0 }),
  },
  {
    key: 'short-pack-last-call-both',
    minutes: projectHappierVoiceMinutes({
      remainingSeconds: 45, monthlyIncludedSeconds: 30 * 60, packRemainingSeconds: 45, resetsAt: RESETS, planId: 'plus',
      canPurchaseTopUp: true, packOffers: PACK_OFFERS, status: 'low',
    }, { monthlySeconds: 3 * 60 + 12, packSeconds: 15 }),
  },
  {
    key: 'last-call-pack',
    minutes: projectHappierVoiceMinutes({
      remainingSeconds: 48 * 60 + 20, monthlyIncludedSeconds: 30 * 60, packRemainingSeconds: 48 * 60 + 20, resetsAt: RESETS, planId: 'plus',
      canPurchaseTopUp: true, packOffers: PACK_OFFERS, status: 'ready',
    }, { monthlySeconds: 0, packSeconds: 11 * 60 + 40 }),
  },
];
const FACTS = {
  local: ['Hybrid · local speech, cloud brain', 'MacBook Pro'],
  external: ['OpenAI Realtime', 'Work account'],
};
const noop = () => {};
const openAddMinutes = () => openSheet('add');
const LOW_QUOTA = { minutes: BAL.low, onAddMinutes: openAddMinutes, onSwitchOwnStack: noop };
const USED_UP_QUOTA = { minutes: BAL.out, onAddMinutes: openAddMinutes, onSwitchOwnStack: noop };

/** A Happier Voice attempt that stopped at 0 minutes, as the attempt owner projects a failed attempt. */
const failed = resolveVoiceAttemptControl({ surfaceState: 'error', tone: 'error', status: 'error', sessionId: 'voice-1',
  canStop: false, muted: false, capturing: false, startAdmitted: true, hasRecovery: false });
const USED_UP_ATTEMPT: VoiceAttemptControlProjection = {
  ...failed, quotaRecovery: 'stopped', statusWord: 'Stopped', statusLabel: 'Stopped', elapsedStartedAt: null, canHoldToTalk: false, beginHoldToTalk: () => null,
  primaryActionLabel: null, primaryActionHint: null, recoveryLabel: null, recoveryIcon: null, micStateLabel: 'Microphone off',
  captionLabel: '', canDismissFailedAttempt: true, onDismissFailedAttempt: noop, onPrimaryAction: noop, onToggle: noop,
  onToggleMute: noop, onRecover: noop, onOpenConversation: noop, canOpenConversation: false,
  openConversationSessionId: null, openConversationSessionAddress: null,
};
const USED_UP: VoiceSurfaceViewModel = {
  attemptControl: USED_UP_ATTEMPT, activityFeedEnabled: false, canBargeIn: false, canCancelTurn: false, canOpenConversation: false,
  controlsDisabled: false, controlsLoading: false, delegatedWork: null, expanded: false, isMicCaptureActive: false,
  micStateLabel: 'Microphone off', mode: 'idle', muteLabel: 'Mute microphone', providerLabel: 'Happier Voice',
  startStopLabel: 'Start Voice', status: 'error', subtitle: null, targetLabel: null, toggleActivityLabel: 'Toggle voice activity',
  transcriptEntries: [], variant: 'sidebar', visibleTranscriptEntries: [], onBargeIn: noop, onCancelTurn: noop,
  onOpenConversation: noop, onOpenDelegatedSession: noop, onToggleExpanded: noop,
};
/** A live Happier Voice conversation the server warned is about to reach 0 minutes (the dock's Low state). */
const speaking = resolveVoiceAttemptControl({ surfaceState: 'speaking', tone: 'active', status: 'connected', sessionId: 'voice-1',
  canStop: true, muted: false, capturing: true, startAdmitted: true, hasRecovery: false });
const LOW: VoiceSurfaceViewModel = {
  ...USED_UP, attemptControl: { ...USED_UP_ATTEMPT, ...speaking, quotaRecovery: undefined, statusWord: 'Speaking', statusLabel: 'Speaking',
    micStateLabel: 'Microphone on', canDismissFailedAttempt: false },
  status: 'connected', isMicCaptureActive: true, hostedLeaseWarningMinutes: 4,
};

export function VoiceMinutesSpecimen() {
  const { sheet } = useLocalSearchParams<{ sheet?: string }>();
  const enabled = isDevRouteEnabled();
  React.useEffect(() => {
    if (
      enabled &&
      (sheet === 'add' || sheet === 'pending' || sheet === 'added')
    )
      openSheet(sheet);
  }, [enabled, sheet]);
  if (!enabled) return null;
  return (
    <ItemList>
      <PageHeader
        title="Voice"
        description="When minutes show on the status card, and how the planet reads them."
      />
      <VoiceStatusCardView
        mode="hosted"
        minutes={BAL.plus}
        planName="Plus"
        onAddMinutes={openAddMinutes}
        testID="card-hosted"
      />
      <VoiceStatusCardView
        mode="hosted"
        minutes={BAL.low}
        planName="Plus"
        onAddMinutes={openAddMinutes}
        testID="card-low"
      />
      <VoiceStatusCardView
        mode="hosted"
        minutes={BAL.out}
        planName="Plus"
        onAddMinutes={openAddMinutes}
        testID="card-out"
      />
      <VoiceStatusCardView
        mode="hosted"
        minutes={BAL.free}
        planName="Free"
        onAddMinutes={openAddMinutes}
        testID="card-free"
      />
      <VoiceStatusCardView
        mode="local"
        facts={FACTS}
        minutes={BAL.plus}
        planName="Plus"
        onAddMinutes={openAddMinutes}
        testID="card-local"
      />
      <VoiceStatusCardView
        mode="external"
        facts={FACTS}
        minutes={BAL.free}
        planName="Free"
        onAddMinutes={openAddMinutes}
        testID="card-external"
      />
      {AMOUNT_CASES.map((item) => (
        <VoiceStatusCardView
          key={item.key}
          mode="hosted"
          minutes={item.minutes}
          planName="Plus"
          onAddMinutes={openAddMinutes}
          testID={`card-${item.key}`}
        />
      ))}
      <ItemGroup title="Live dock · low" surface="none">
        <View style={{ maxWidth: 420 }}>
          <VoiceGlance model={LOW} quota={LOW_QUOTA} presentation="popover" testID="glance-low" />
        </View>
      </ItemGroup>
      <ItemGroup title="Live dock · used up" surface="none">
        <View style={{ maxWidth: 420 }}>
          <VoiceGlance model={USED_UP} quota={USED_UP_QUOTA} presentation="popover" testID="glance-used-up" />
        </View>
      </ItemGroup>
      <ItemGroup surface="none">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <RoundButton
            size="small"
            display="secondary"
            title="Add minutes"
            onPress={openAddMinutes}
          />
          <RoundButton
            size="small"
            display="secondary"
            title="Finishing checkout"
            onPress={() => openSheet('pending')}
          />
          <RoundButton
            size="small"
            display="secondary"
            title="Minutes added"
            onPress={() => openSheet('added')}
          />
        </View>
      </ItemGroup>
    </ItemList>
  );
}

function openSheet(screen: HappierVoiceMinutesScreen) {
  Modal.show({ component: SheetSpecimen, props: { screen } });
}

function SheetSpecimen(
  props: CustomModalInjectedProps &
    Readonly<{ screen: HappierVoiceMinutesScreen }>,
) {
  const split = useWindowDimensions().width >= 760;
  const chrome = React.useMemo(
    () => ({
      kind: 'card' as const,
      header: 'none' as const,
      title: 'Happier Voice minutes',
      phonePresentation: 'sheet' as const,
      scrollHost: 'bounded' as const,
      bodyScroll: 'auto' as const,
      screenKey: props.screen,
      dimensions: { width: 780, maxHeightRatio: 0.9, size: 'lg' as const },
    }),
    [props.screen],
  );
  useModalCardChrome(props.setChrome, chrome);
  return (
    <HappierVoiceMinutesSheetBody
      screen={props.screen}
      added={props.screen === 'added' ? 60 : null}
      minutes={props.screen === 'added' ? BAL.added : BAL.out}
      planName="Plus"
      split={split}
      packMinutes={60}
      busy={false}
      error={null}
      checked={false}
      resume
      onPickPack={noop}
      onPay={noop}
      onCheckAgain={noop}
      onFinish={props.onClose}
      onClose={props.onClose}
    />
  );
}
