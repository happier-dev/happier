import type { TranscriptAccountActor } from '@happier-dev/session-core/messages';

import { resolveAccountActorAvatar } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { MessageReactorPresentation } from './MessageReactionPopovers';

export const MESSAGE_REACTORS_ACTION = {
  id: 'reactions',
  titleKey: 'committedMessageActions.reactions',
  icon: 'users',
} as const;

/**
 * How the reactor list names one person, in a Discussion and a Session alike: the viewer as You, others by the label
 * the thread already resolved for them, and a neutral collaborator while that label is unknown.
 */
export function resolveMessageReactorPresentation(
  input: Readonly<{
    accountId: string;
    viewerScope: ServerAccountScope;
    actorLabel: string | null;
    actor: TranscriptAccountActor | null | undefined;
  }>,
): MessageReactorPresentation {
  const { accountId, viewerScope } = input;
  return {
    label:
      accountId === viewerScope.accountId
        ? t('session.collaboration.pane.you')
        : (input.actorLabel ??
          t('session.collaboration.discussion.collaborator')),
    avatar: resolveAccountActorAvatar(
      { serverId: viewerScope.serverId, accountId },
      input.actor,
      viewerScope,
    ),
  };
}
