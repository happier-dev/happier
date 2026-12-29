import * as React from 'react';
import {
  BrandMark,
  Button,
  EmptyState,
  Item,
  ItemGroup,
  Row,
  Stack,
  Text,
  useSessionReadTitle,
  useSessionStates,
} from '@happier-dev/plugin-ui';

import {
  buildChannelsConversationIndex,
  connectionLabel,
  type BindingsSectionState,
  type ChannelsBinding,
  type ChannelsConnection,
  type Translate,
} from './conversationRows.js';
import { selectChannelsSessionTitle } from './conversationSessionState.js';
import { useConversationProviderDisplayNameResolver } from './providerDisplayName.js';

/** How many linked chats Settings lists before sending the rest to Channels. */
const SETTINGS_CONVERSATION_ROWS = 5;

/**
 * Settings → Conversations: the chats linked to sessions, each with the connection it comes through and the
 * session it talks to. Managing and linking them belongs to the Channels page, which the header opens.
 */
export function SettingsConversationsSection(props: Readonly<{
  /** The page's memoized presentations; the section reads only each one's binding. */
  presentations: readonly Readonly<{ binding: ChannelsBinding }>[];
  connections: readonly ChannelsConnection[];
  /** A link step is open below: the line that nothing is linked waits until it closes. */
  linking?: boolean;
  sectionState: BindingsSectionState;
  collectionRefusal?: boolean;
  onOpen: (subPath: string) => void;
  /** The link journey, after the rows. */
  children?: React.ReactNode;
  t: Translate;
}>): React.ReactElement {
  const { t } = props;
  const resolveProviderName = useConversationProviderDisplayNameResolver();
  // A router's threads are part of its one linked conversation, not more of them.
  const rows = React.useMemo(() => buildChannelsConversationIndex({
    bindings: props.presentations.map((presentation) => presentation.binding)
      .filter((binding) => binding.parentBindingId === undefined),
    connections: props.connections,
    providerName: (pluginId) => resolveProviderName(pluginId)
      ?? t('plugins.channels.surface.providerFallback', 'Integration provider'),
    t,
  }).flatMap((group) => group.rows), [props.connections, props.presentations, resolveProviderName, t]);
  const shown = rows.slice(0, SETTINGS_CONVERSATION_ROWS);
  const sessionIds = React.useMemo(() => shown.flatMap((row) => (
    row.binding.target.kind === 'session' && row.binding.target.sessionId !== undefined ? [row.binding.target.sessionId] : []
  )), [shown]);
  const sessions = useSessionStates(sessionIds, { select: selectChannelsSessionTitle, includeActivity: false }).sessions;
  const nameSession = useSessionReadTitle();
  const ready = props.sectionState.kind === 'ready';
  return (
    <Stack gap="medium">
      <ItemGroup
        testID="channels-settings-conversations"
        // A section that indexes conversations is flat (DESIGN "Materials"; lab r4 ch-list).
        surface="none"
        title={t('plugins.channels.settings.conversations', 'Conversations')}
        description={t('plugins.channels.settings.conversationsDescription', 'Chats linked to your sessions')}
        action={ready && rows.length > 0 ? (
          <Button
            testID="channels-settings-open-channels"
            variant="secondary"
            title={t('plugins.channels.settings.openChannels', 'Open Channels')}
            onPress={() => props.onOpen('')}
          />
        ) : undefined}
      >
        {props.sectionState.kind === 'loading' ? (
          // Never claim "none" before the linked conversations are read.
          <EmptyState layout="line" title={t('plugins.channels.settings.conversationsLoading', 'Reading your linked conversations…')} />
        ) : props.sectionState.kind === 'error' ? (
          props.collectionRefusal ? null : <EmptyState layout="line" title={props.sectionState.description} />
        ) : rows.length === 0 && props.linking ? null : rows.length === 0 ? (
          <EmptyState
            layout="line"
            title={props.connections.length === 0
              ? t('plugins.channels.settings.conversationsNoneYet', 'Once something is connected, link its chats and issues to a session in Channels.')
              : t('plugins.channels.settings.conversationsNone', 'No chat is linked yet.')}
          />
        ) : (
          <>
            {shown.map((row) => {
              const target = row.binding.target;
              // A Session is named as the Session card names it (untitled, gone or unreadable included). Its target
              // summary is the bounded Session id (accountLocalBindingPolicy), so it never names the row.
              // While its read is in flight the row names no Session rather than flashing a loading word.
              const sessionRead = target.kind === 'session' && target.sessionId !== undefined ? sessions.get(target.sessionId) : undefined;
              const sessionTitle = target.kind === 'session'
                ? sessionRead === undefined || sessionRead.status === 'loading'
                  ? undefined
                  : nameSession(sessionRead, sessionRead.state)
                : target.summary;
              const account = row.connection === undefined ? undefined : connectionLabel(row.connection);
              return (
                <Item
                  key={row.binding.bindingId}
                  testID={`channels-settings-conversation-${row.binding.bindingId}`}
                  title={row.title}
                  titleNumberOfLines={1}
                  {...(sessionTitle === undefined || sessionTitle === '' ? {} : { detail: sessionTitle, detailNumberOfLines: 1 })}
                  accessibilityLabel={[row.title, account, sessionTitle].filter(Boolean).join(', ')}
                  onPress={() => props.onOpen(row.binding.bindingId)}
                >
                  {row.connection === undefined || account === undefined ? null : (
                    <Row gap="small" align="center">
                      <BrandMark pluginId={row.connection.providerPluginId} size="small" externallyLabelled />
                      <Text tone="secondary" value={account} numberOfLines={1} />
                    </Row>
                  )}
                </Item>
              );
            })}
            {rows.length > shown.length ? (
              <EmptyState
                testID="channels-settings-conversations-more"
                layout="line"
                title={t('plugins.channels.settings.conversationsMore', '{count} more in Channels', { count: rows.length - shown.length })}
              />
            ) : null}
          </>
        )}
      </ItemGroup>
      {props.children}
    </Stack>
  );
}
