import * as React from 'react';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';

import { DiscussionRowMark } from '@/components/discussions/discussionRowContent';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { readComposerSessionSuggestionDisplay } from '@/sync/domains/input/suggestionSession';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readHeldDiscussionSummary } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { t } from '@/text';

const MARK_SIZE = 16;
const mark = (name: IconName) => <Icon name={name} size={MARK_SIZE} />;

/** Where a mounted composer writes, as a chooser names it: the Session, Discussion or field it belongs to, with that thing's mark. */
export function describeComposerPlace(ref: ComposerRefV1, scope: ServerAccountScope, fieldLabel?: string): Readonly<{ label: string; icon: React.ReactNode }> {
    switch (ref.kind) {
        case 'newSession':
            return { label: t('transcript.selection.sendTo.newSession'), icon: mark('plus-circle') };
        case 'discussion': {
            const discussion = readHeldDiscussionSummary(scope, ref.discussionId);
            return {
                label: discussion?.title?.trim() || t('session.collaboration.discussion.encryptedTitle'),
                icon: discussion ? <DiscussionRowMark discussion={discussion} viewerScope={scope} showKindMark slotSize={20} markSize={MARK_SIZE} />
                    : mark('chat-circle'),
            };
        }
        case 'workflowAuthoring':
            return { label: fieldLabel || t('entityDragDrop.composer.target'), icon: mark('tree-structure') };
        default: {
            const address = { serverId: scope.serverId, sessionId: ref.sessionId };
            const session = readSessionRecordingVisibility()(address) ? readComposerSessionSuggestionDisplay(address) : null;
            const title = session?.title ?? t('entityDragDrop.composer.target');
            return {
                // A second field in the same Session (one agent's reply, a review's follow-up) adds its own name.
                label: ref.kind === 'session' || !fieldLabel ? title : `${title} · ${fieldLabel}`,
                icon: session?.agentId
                    ? <SessionAgentCatalogIdentityIcon agentId={session.agentId} machineId={session.machineId} serverId={scope.serverId} size={MARK_SIZE} />
                    : mark('chat-circle'),
            };
        }
    }
}
