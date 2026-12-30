import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents';

import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { areSessionBotFaceFactsEqual, isSessionBot, readSessionBotFaceFacts, type SessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { readBotActivity } from '@/components/sessions/bots/botActivity';
import { Text } from '@/components/ui/text/Text';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useArtifact, useSessionSelector } from '@/sync/store/hooks';
import { getSessionName } from '@/utils/sessions/sessionUtils';

const FACE_PX = 88;

type Address = Readonly<{ sessionId: string; serverId?: string | null }>;

/**
 * Where a Bot's conversation begins: the Bot itself, with its name and its job, above the first message (lab
 * agents-at-work story 5, `born`). A chat that was made a Bot later keeps the beginning it had.
 */
export const BotConversationOpening = React.memo(function BotConversationOpening(props: Address) {
  const born = useSessionSelector(props.sessionId, props.serverId, session => session !== null && isSessionBot(session)
    && readSessionOwnerMetadataView(session)?.createdAsBot === true);
  return born ? <BotOpening {...props} /> : null;
});

function BotOpening({ sessionId, serverId }: Address) {
  const seen = React.useRef<SessionBotFaceFacts | null>(null);
  const face = useSessionSelector(sessionId, serverId, session => {
    const next = session ? readSessionBotFaceFacts(session, serverId ?? null) : null;
    if (!areSessionBotFaceFactsEqual(seen.current, next)) seen.current = next;
    return seen.current;
  });
  const activity = useSessionSelector(sessionId, serverId, session => session ? readBotActivity(session, Date.now()) : 'quiet');
  const name = useSessionSelector(sessionId, serverId, session => session ? getSessionName(session, serverId) : '');
  // The template it was made from says its job; the copy the Session keeps is the person's own.
  const templateId = useSessionSelector(sessionId, serverId, session => {
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    return metadata ? readSessionStateFieldFromMetadata(metadata, 'intent.templateInstance')?.acceptedBase.artifactId ?? null : null;
  });
  const job = useArtifact(templateId)?.header?.description;
  if (!face) return null;
  return (
    <View testID="transcript-bot-opening" style={styles.root}>
      <SessionBotFace facts={face} size={FACE_PX} mood={activity} />
      <Text variant="title" accessibilityRole="header" style={styles.name}>{name}</Text>
      {typeof job === 'string' && job ? <Text variant="reading" style={styles.job}>{job}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    alignItems: 'center',
    alignSelf: 'center',
    width: '100%',
    maxWidth: 560,
    paddingTop: theme.space.s12,
    paddingHorizontal: theme.space.s16,
    paddingBottom: 30,
  },
  name: { marginTop: theme.space.s10, color: theme.colors.text.primary, textAlign: 'center' },
  job: { color: theme.colors.text.secondary, textAlign: 'center' },
}));
