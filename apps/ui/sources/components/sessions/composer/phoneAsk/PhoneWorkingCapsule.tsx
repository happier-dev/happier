import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';

import { HappierStatusCapsule } from '@happier-dev/plugin-ui/presentation';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import {
  CORE_CAPSULE_HOST,
  useCoreCapsuleColors,
} from '@/components/ui/status/capsuleHost';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useFloatingChromeClearance, usePageBottomSeat, usePageTellsTurn } from '@/components/ui/layout/useFloatingChromeClearance';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionRuntimeObservation } from '@/sync/domains/session/sessionRuntimeObservation';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import {
  getSessionStatus,
  useSessionStatus,
} from '@/utils/sessions/sessionUtils';
import type { SessionAwarenessPresentationStateV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';

import { usePhoneAskSheet } from './phoneAskSheetState';

export type PhoneWorkingCapsuleKind = 'working' | 'queued' | 'needsYou';

type PhoneWorkingCapsuleSessionKey = Readonly<{
  id: string;
  serverId: string | undefined;
  agentId: string | null;
  state: SessionAwarenessPresentationStateV1;
  active: boolean;
  archivedAt: number | null | undefined;
  presenceOnline: boolean;
  activeAtWhenOffline: number | null;
  thinking: boolean;
  thinkingAt: number;
  optimisticThinkingAt: number | null | undefined;
  resumingAt: number | null | undefined;
  latestTurnStatus: Session['latestTurnStatus'];
  latestTurnStatusObservedAt: number | null | undefined;
  runtimeActivityState: Session['runtimeActivityState'];
  runtimeActivityActiveCount: number | null | undefined;
  runtimeActivityScheduledWake: Session['runtimeActivityScheduledWake'];
  runtimeActivityObservedAt: number | null | undefined;
  runtimeActivityRevision: number | null | undefined;
  agentState: Session['agentState'];
  pendingPermissionRequestCount: number | undefined;
  pendingUserActionRequestCount: number | undefined;
  pendingRequestObservedAt: number | null | undefined;
  pendingCountPositive: boolean;
}>;

type PhoneWorkingCapsuleSessionProjection = Readonly<{
  session: Session;
  agentId: string | null;
}>;

function readPhoneWorkingCapsuleSessionKey(session: Session): PhoneWorkingCapsuleSessionKey {
  const resolved = readSessionRuntimeObservation(session);
  const status = getSessionStatus(resolved);
  const presenceOnline = resolved.presence === 'online';
  return {
    id: resolved.id,
    serverId: resolved.serverId,
    agentId: readSessionPresentationAgentId(resolved),
    state: status.state,
    active: resolved.active,
    archivedAt: resolved.archivedAt,
    presenceOnline,
    activeAtWhenOffline: presenceOnline ? null : resolved.activeAt,
    thinking: resolved.thinking,
    thinkingAt: resolved.thinkingAt,
    optimisticThinkingAt: resolved.optimisticThinkingAt,
    resumingAt: resolved.resumingAt,
    latestTurnStatus: resolved.latestTurnStatus,
    latestTurnStatusObservedAt: resolved.latestTurnStatusObservedAt,
    runtimeActivityState: resolved.runtimeActivityState,
    runtimeActivityActiveCount: resolved.runtimeActivityActiveCount,
    runtimeActivityScheduledWake: resolved.runtimeActivityScheduledWake,
    runtimeActivityObservedAt: resolved.runtimeActivityObservedAt,
    runtimeActivityRevision: resolved.runtimeActivityRevision,
    agentState: resolved.agentState,
    pendingPermissionRequestCount: resolved.pendingPermissionRequestCount,
    pendingUserActionRequestCount: resolved.pendingUserActionRequestCount,
    pendingRequestObservedAt: resolved.pendingRequestObservedAt,
    pendingCountPositive: (resolved.pendingCount ?? 0) > 0,
  };
}

function arePhoneWorkingCapsuleSessionKeysEqual(
  left: PhoneWorkingCapsuleSessionKey,
  right: PhoneWorkingCapsuleSessionKey,
): boolean {
  return left.id === right.id
    && left.serverId === right.serverId
    && left.agentId === right.agentId
    && left.state === right.state
    && left.active === right.active
    && left.archivedAt === right.archivedAt
    && left.presenceOnline === right.presenceOnline
    && left.activeAtWhenOffline === right.activeAtWhenOffline
    && left.thinking === right.thinking
    && left.thinkingAt === right.thinkingAt
    && left.optimisticThinkingAt === right.optimisticThinkingAt
    && left.resumingAt === right.resumingAt
    && left.latestTurnStatus === right.latestTurnStatus
    && left.latestTurnStatusObservedAt === right.latestTurnStatusObservedAt
    && left.runtimeActivityState === right.runtimeActivityState
    && left.runtimeActivityActiveCount === right.runtimeActivityActiveCount
    && left.runtimeActivityScheduledWake === right.runtimeActivityScheduledWake
    && left.runtimeActivityObservedAt === right.runtimeActivityObservedAt
    && left.runtimeActivityRevision === right.runtimeActivityRevision
    && left.agentState === right.agentState
    && left.pendingPermissionRequestCount === right.pendingPermissionRequestCount
    && left.pendingUserActionRequestCount === right.pendingUserActionRequestCount
    && left.pendingRequestObservedAt === right.pendingRequestObservedAt
    && left.pendingCountPositive === right.pendingCountPositive;
}

/**
 * Projects only the status-source and agent-identity facts the phone working capsule renders.
 * Streaming `seq`, `draft`, `updatedAt`, `meaningfulActivityAt`, online `activeAt`, and unrelated
 * metadata summary ticks retain the prior projection so active turns cause 0 redundant commits.
 */
function usePhoneWorkingCapsuleSession(
  sessionId: string,
  serverId: string | null,
): PhoneWorkingCapsuleSessionProjection | null {
  const select = React.useMemo(() => {
    let retainedSession: Session | null = null;
    let retainedKey: PhoneWorkingCapsuleSessionKey | null = null;
    let retainedProjection: PhoneWorkingCapsuleSessionProjection | null = null;
    return (session: Session | null): PhoneWorkingCapsuleSessionProjection | null => {
      if (!session) {
        retainedSession = null;
        retainedKey = null;
        retainedProjection = null;
        return null;
      }
      if (session === retainedSession && retainedProjection) {
        return retainedProjection;
      }
      const nextKey = readPhoneWorkingCapsuleSessionKey(session);
      if (
        retainedKey
        && arePhoneWorkingCapsuleSessionKeysEqual(retainedKey, nextKey)
        && retainedProjection
      ) {
        retainedSession = session;
        return retainedProjection;
      }
      retainedSession = session;
      retainedKey = nextKey;
      retainedProjection = { session, agentId: nextKey.agentId };
      return retainedProjection;
    };
  }, []);
  return useSessionSelector(sessionId, serverId, useShallow(select));
}

/** How the canonical Session status reads in the capsule; anything else means the turn has settled. */
export function resolvePhoneWorkingCapsuleKind(
  state: SessionAwarenessPresentationStateV1,
): PhoneWorkingCapsuleKind | null {
  if (state === 'thinking' || state === 'resuming') return 'working';
  // The message waits with no turn running (an inactive Session): it is queued, not being worked on.
  if (state === 'pending_input' || state === 'waiting_for_startup_lock') return 'queued';
  if (state === 'permission_required' || state === 'action_required')
    return 'needsYou';
  return null;
}

/**
 * After Send from the phone Ask sheet (lab ask Ap2): one capsule over the File page says the agent is on it,
 * "{agent} is working · View", "Queued input · View" while the message waits for the Session to run, or
 * amber "Needs you" when the Session waits on the person. View opens the
 * Session. It reads the Session's canonical status and leaves once that status settles. A page that says all
 * this itself keeps the capsule away.
 */
export function PhoneWorkingCapsule(
  props: Readonly<{
    sessionId: string;
    serverId: string | null;
    onView: () => void;
  }>,
): React.ReactElement | null {
  const sheet = usePhoneAskSheet();
  const working = sheet?.phase === 'working';
  const capsuleSession = usePhoneWorkingCapsuleSession(working ? props.sessionId : '', props.serverId);
  const status = useSessionStatus(capsuleSession?.session ?? null, { subscribeToSession: false });
  const kind = status ? resolvePhoneWorkingCapsuleKind(status.state) : null;
  const pageTellsTurn = usePageTellsTurn();

  // The capsule follows one turn: once the Session has been seen working, a settled status ends it.
  const seenRef = React.useRef(false);
  React.useEffect(() => {
    if (!working) {
      seenRef.current = false;
      return;
    }
    if (kind) seenRef.current = true;
    else if (seenRef.current) sheet?.finish();
  }, [kind, sheet, working]);

  if (!working || !kind || !capsuleSession || pageTellsTurn) return null;
  const agentId = capsuleSession.agentId;
  return (
    <PhoneWorkingCapsuleView
      kind={kind}
      agent={
        agentId
          ? resolveAgentCatalogTitle(agentId)
          : t('newSession.wizardSection.agent')
      }
      onView={() => {
        sheet?.finish();
        props.onView();
      }}
    />
  );
}

/** The capsule itself, floating above the page's bottom edge, its floating tab bar and any bottom bar the page keeps. */
export function PhoneWorkingCapsuleView(
  props: Readonly<{
    kind: PhoneWorkingCapsuleKind;
    agent: string;
    onView: () => void;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const colors = useCoreCapsuleColors();
  const insets = useChromeSafeAreaInsets();
  // Like the page's other bottom bars: above the floating tab bar when one covers the page.
  const chromeClearance = useFloatingChromeClearance();
  // A bar the page keeps at its bottom (the Edit key row, the review bar, a selection's bar) holds that edge: the capsule rides above it.
  const bottom = usePageBottomSeat(chromeClearance > 0 ? chromeClearance : insets.bottom + theme.space.s16);
  const needsYou = props.kind === 'needsYou';
  return (
    <View
      pointerEvents="box-none"
      style={[styles.dock, { bottom }]}
    >
      <HappierStatusCapsule
        placement="inline"
        busy={props.kind === 'working'}
        text={
          needsYou
            ? t('files.track.needsYou')
            : props.kind === 'queued'
              ? t('status.queuedInput')
              : t('files.track.agentWorking', { agent: props.agent })
        }
        action={{ label: t('files.track.view'), onPress: props.onView }}
        colors={
          needsYou
            ? { ...colors, text: theme.colors.state.attention.textForeground }
            : colors
        }
        host={CORE_CAPSULE_HOST}
        testID="phone-ask-working-capsule"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 3,
  },
});
