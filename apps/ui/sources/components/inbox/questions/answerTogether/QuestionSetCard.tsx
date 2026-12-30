import * as React from 'react';

import { useSessionMachineAway } from '@/components/sessions/model/useSessionMachineAway';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { InlineQuestionSet, useInlineQuestionSendGroup } from '@/components/tools/renderers/workflow/QuestionSendGroup';
import type { QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/store/hooks';
import { isSessionProcessLost } from '@/sync/domains/session/control/sessionStopHold';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';

/** The head of the sheet names the asker: the question only says that the asker stands still. */
const NO_ASKER = { askerName: null } as const;
const noop = () => {};

/** One question of the set, drawn by its own card; the set sends, so the card keeps no Send of its own. */
export function QuestionSetCard({ member }: Readonly<{ member: QuestionSetMember }>) {
    const { sessionId, serverId } = member.address;
    const stored = useSessionSelector(sessionId, serverId, (session: Session | null | undefined) => session ?? null);
    const session = stored ?? member.session ?? null;
    return session ? <BoundCard member={member} session={session} /> : null;
}

function BoundCard({ member, session }: Readonly<{ member: QuestionSetMember; session: Session }>) {
    const { request, address } = member;
    const group = useInlineQuestionSendGroup(true);
    const processLost = isSessionProcessLost(session);
    const { machineAway } = useSessionMachineAway(address.sessionId, address.serverId);
    const interaction = React.useMemo(() => deriveTranscriptInteractionFromSession({ access: session.access, active: session.active, presence: session.presence, processLost },
        machineAway ? 'unreachable' : undefined), [machineAway, processLost, session.access, session.active, session.presence]);
    const pendingPrompt = React.useMemo(() => ({ session, requests: { permissionRequests: [], userActionRequests: [request] } }), [request, session]);
    if (!group) return null;
    return (
        <AppSessionTranscriptSourceProvider sessionId={address.sessionId} serverId={address.serverId} interaction={interaction}
            answerSurface="needs_you" pendingPrompt={pendingPrompt}>
            <InlineQuestionSet group={group} single={false} onResults={noop}>
                <UserActionPromptCard session={session} request={request} location={null} sessionId={address.sessionId} serverId={address.serverId}
                    metadata={readSessionOwnerMetadataView(session)} canApprovePermissions={interaction.canApprovePermissions}
                    disabledReason={interaction.permissionDisabledReason} chrome="inline" questionPresentation="set"
                    waits={request.questionV1?.mode === 'wait' && request.currentHandler?.kind !== 'session' ? NO_ASKER : undefined} />
            </InlineQuestionSet>
        </AppSessionTranscriptSourceProvider>
    );
}
