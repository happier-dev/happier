import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import {
  areSessionBotFaceFactsEqual,
  readSessionBotFaceFacts,
  type SessionBotFaceFacts,
} from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useFocusedSessionAddress } from '@/sync/domains/session/sessionSurfaceVisibility';
import { useSessionSelector } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { t } from '@/text';
import {
  getSessionAvatarId,
  getSessionName,
} from '@/utils/sessions/sessionUtils';

/**
 * The bound target's display name, read from that one Session row (never the visible Session).
 * Null in global mode, or while the target's row is not on this device.
 */
export function useVoiceTargetName(
  address: SessionAddress | null | undefined,
): string | null {
  const sessionId = address?.sessionId ?? '';
  const serverId = address?.serverId ?? undefined;
  const selectSessionName = React.useCallback(
    (session: Session | null): string | null =>
      session ? getSessionName(session, serverId) : null,
    [serverId],
  );
  const sessionName = useSessionSelector(sessionId, serverId, selectSessionName);
  const isSessionVisible = useSessionRecordingVisibility();
  if (!address || sessionName === null) return null;
  if (!isSessionVisible(address)) return t('message.provenanceSession');
  return sessionName;
}

/**
 * Whether the bound target is the Session on screen: there the page already says which Session it is,
 * so presence drops "Talking to …" and shows the call's own state instead.
 */
export function useVoiceTargetOnScreen(address: SessionAddress | null | undefined): boolean {
  const focused = useFocusedSessionAddress();
  return Boolean(address) && areSessionAddressesEqual(address, focused);
}

type VoiceTargetIdentityFacts = Readonly<{
  name: string;
  avatarId: string;
  botFaceFacts: SessionBotFaceFacts | null;
}>;

function areVoiceTargetIdentityFactsEqual(
  left: VoiceTargetIdentityFacts | null,
  right: VoiceTargetIdentityFacts | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.name === right.name
    && left.avatarId === right.avatarId
    && areSessionBotFaceFactsEqual(left.botFaceFacts, right.botFaceFacts)
  );
}

/**
 * "Who you are talking to" in Voice presence (lab `b-voice A/O`): the target Session's own seeded
 * avatar and its name. It rides the status line of the existing containers; there is no Bot pill.
 */
export const VoiceTargetIdentity = React.memo(function VoiceTargetIdentity(
  props: Readonly<{
    address: SessionAddress;
    size: 'pill' | 'hero';
    /** Only the avatar: a frame's leading mark beside a title that already names the target. */
    avatarOnly?: boolean;
    testID?: string;
  }>,
): React.ReactElement | null {
  const serverId = props.address.serverId;
  const lastFactsRef = React.useRef<VoiceTargetIdentityFacts | null>(null);
  const selectIdentityFacts = React.useCallback(
    (session: Session | null): VoiceTargetIdentityFacts | null => {
      if (!session) {
        lastFactsRef.current = null;
        return null;
      }
      const botFaceFacts = readSessionBotFaceFacts(session, serverId ?? null);
      const next: VoiceTargetIdentityFacts = {
        name: getSessionName(session, serverId),
        avatarId: botFaceFacts ? '' : getSessionAvatarId(session, serverId),
        botFaceFacts,
      };
      if (areVoiceTargetIdentityFactsEqual(lastFactsRef.current, next)) {
        return lastFactsRef.current;
      }
      lastFactsRef.current = next;
      return next;
    },
    [serverId],
  );
  const identity = useSessionSelector(props.address.sessionId, serverId, selectIdentityFacts);
  const isSessionVisible = useSessionRecordingVisibility();
  if (!identity) return null;
  const identityVisible = isSessionVisible(props.address);
  const pill = props.size === 'pill';
  const avatarSize = pill ? 16 : 18;
  const name = identityVisible ? identity.name : t('message.provenanceSession');
  const avatar = identityVisible
    ? (identity.botFaceFacts
      ? <SessionBotFace facts={identity.botFaceFacts} size={avatarSize} />
      : <Avatar id={identity.avatarId} size={avatarSize} hasUnreadMessages={false} />)
    : null;
  if (props.avatarOnly) {
    return avatar;
  }
  return (
    <View
      testID={props.testID ?? 'voice-target-identity'}
      style={styles.row}
      accessibilityLabel={name}
    >
      {avatar}
      <Text numberOfLines={1} style={pill ? styles.namePill : styles.nameHero}>
        {name}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    minWidth: 0,
    flexShrink: 1,
  },
  namePill: {
    ...Typography.variant('meta', 'semiBold'),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  },
  nameHero: {
    ...Typography.variant('body', 'semiBold'),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
}));
