import * as React from 'react';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import type { DiscussionPublicReviewLinkV1 } from '@happier-dev/protocol/discussions/models';

import type { DiscussionComposerPresentation } from './DiscussionComposer';
import { buildDiscussionContent } from './discussionComposerDocument';
import { t } from '@/text';

/** Who reads an answer to a public link's guest; the link's own setting decides, and a closed link has no reader. */
export function describeDiscussionGuestReply(link: DiscussionPublicReviewLinkV1 | null | undefined, guestName: string): string {
    if (!link) return t('session.collaboration.discussion.guestReplyClosed');
    return link.everyoneSeesComments ? t('session.collaboration.discussion.guestReplyEveryone')
        : t('session.collaboration.discussion.guestReply', { name: guestName });
}

/** The composer's outside mode for a guest: plain text, and nobody inside is addressed. `null` keeps the ordinary composer. */
export function useDiscussionGuestComposer(input: Readonly<{
    guestName: string | null;
    disabled: boolean;
    send: (content: DiscussionMessageContentV1) => Promise<void>;
}>): DiscussionComposerPresentation['externalComment'] {
    const { guestName, disabled, send } = input;
    return React.useMemo(() => guestName === null ? undefined : { placeholder: t('agentStart.pane.replyTo', { agent: guestName }),
        sendLabel: t('common.send'), pending: false, disabled,
        // The post itself clears the draft once the Home has the answer.
        onSend: async (text: string) => { await send(buildDiscussionContent(text, [])); return false; } },
    [disabled, guestName, send]);
}
