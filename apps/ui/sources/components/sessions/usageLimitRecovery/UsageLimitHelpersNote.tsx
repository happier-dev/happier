import * as React from 'react';

import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { WorkNote } from '@/components/sessions/work/WorkStandstillNote';
import type { WorkItem } from '@/components/sessions/work/workProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { t } from '@/text';

/**
 * On the lead's message field while helpers stand still at their provider's limit and the lead itself goes on: the
 * limit card's words for them. What helps stands in the helper's own chat.
 */
export function UsageLimitHelpersNote({ helpers, serverId }: Readonly<{ helpers: readonly WorkItem[]; serverId: string }>) {
    const navigateToSession = useNavigateToSession();
    // One that waits for its reset goes on by itself, so the others say why.
    const first = helpers.find(item => item.usageLimit?.state !== 'waiting') ?? helpers[0];
    if (!first) return null;
    const sessionId = first.open.kind === 'session' ? first.open.sessionId : null;
    return (
        <WorkNote testID="session-usageLimit-helpers-note" icon="warning-circle" attention title={first.status.word}
            body={t('stayInCharge.standsStill', { names: formatAgentNameListFolded(helpers.map(item => item.title), 4), count: helpers.length })}>
            {sessionId ? <RoundButton testID="session-usageLimit-helpers-note-open" size="small" display="secondary"
                title={t('stayInCharge.openHelper', { name: first.title })} onPress={() => navigateToSession(sessionId, { serverId })} /> : null}
        </WorkNote>
    );
}
