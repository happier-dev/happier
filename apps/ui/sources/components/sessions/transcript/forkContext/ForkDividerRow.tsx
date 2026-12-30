import { Typography } from '@/constants/Typography';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { TranscriptSeparatorRow } from '@/components/sessions/transcript/separators/TranscriptSeparatorRow';
import { buildScopedSessionRouteHref, formatSessionCutoffJumpSeq } from '@/hooks/session/sessionRouteServerScope';
import { useSessionSelector } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';

const selectParentForkFacts = (session: Session | null) =>
  session ? { serverId: session.serverId ?? null, name: getSessionName(session) } : null;

const selectChildForkContinuation = (session: Session | null): boolean =>
  Boolean(session && readSessionOwnerMetadataView(session)?.forkV1?.continuation);

export function ForkDividerRow(props: Readonly<{
  parentSessionId: string;
  childSessionId: string;
  parentCutoffSeqInclusive: number;
  /** Home this transcript is mounted for; the parent lives on the same one. */
  serverId?: string | null;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const transcriptSource = useSessionTranscriptSource();
  const parentFacts = useSessionSelector(props.parentSessionId, props.serverId, useShallow(selectParentForkFacts));
  const continuation = useSessionSelector(props.childSessionId, props.serverId, selectChildForkContinuation);
  const isSessionVisible = useSessionRecordingVisibility();
  const dividerId = `${props.parentSessionId}:${props.childSessionId}`;
  const parentName = parentFacts && isSessionVisible({ sessionId: props.parentSessionId, serverId: props.serverId ?? parentFacts.serverId })
    ? parentFacts.name : null;
  const title =
    parentName
      ? t(continuation ? 'session.forking.continuedTitleWithParent' : 'session.forking.dividerTitleWithParent', { parent: parentName })
      : t(continuation ? 'session.forking.continuedTitle' : 'session.forking.dividerTitle');

  const parentServerId = props.serverId ?? parentFacts?.serverId ?? null;
  const handleOpenParent = React.useCallback(() => {
    const seq = Math.max(0, Math.trunc(props.parentCutoffSeqInclusive));
    transcriptSource.navigate?.(buildScopedSessionRouteHref({
      sessionId: props.parentSessionId,
      serverId: parentServerId,
      query: { jumpSeq: formatSessionCutoffJumpSeq(seq) },
    }));
  }, [parentServerId, props.parentCutoffSeqInclusive, props.parentSessionId, transcriptSource]);

  return (
    <TranscriptSeparatorRow
      testID={`transcript-fork-divider:${dividerId}`}
      iconName="git-branch"
      title={title}
      subtitle={t('session.forking.dividerSubtitle')}
      rightAccessory={transcriptSource.navigate !== null ? (
        <HappierPressable
          testID={`transcript-fork-divider-open-parent:${dividerId}`}
          onPress={handleOpenParent}
          accessibilityRole="button"
          accessibilityLabel={t('session.forking.openParentA11y')}
          style={({ pressed }) => [styles.openButton, pressed ? { opacity: motionTokens.press.opacity } : null]}
        >
          <Text style={[styles.openButtonText, { color: theme.colors.text.link }]}>{t('session.forking.openParent')}</Text>
        </HappierPressable>
      ) : null}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  openButton: {
    paddingHorizontal: theme.space.s10,
    paddingVertical: theme.space.s6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border.default,
  },
  openButtonText: {
    ...Typography.variant('meta', 'semiBold'),
  },
}));
