import * as React from 'react';

import type { OpenSkillFromWork } from '@/components/settings/skills/add/openSkillFromFinishedWork';
import { SkillFromWorkPanel } from '@/components/settings/skills/add/SkillFromWorkPanel';
import type { PopoverAnchor } from '@/components/ui/popover';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { useSessionCaptureChoices } from './useSessionCaptureChoices';
import { useSessionWorkflowCapture } from './useSessionWorkflowCapture';

/** Save as skill (Use again in a Session's ⋯), from the same rows Save as workflow chooses from. */
export function SessionSkillCapture({ sessionId, serverId, accountLifetime, open, ...panel }: Readonly<{
    sessionId: string;
    serverId: string;
    title: string;
    accountLifetime: ServerAccountScopeLifetime;
    open: boolean;
    anchor?: PopoverAnchor;
    onClose: () => void;
    openSkill: OpenSkillFromWork;
}>) {
    const session = React.useMemo(() => ({ sessionId, serverId }), [serverId, sessionId]);
    const capture = useSessionWorkflowCapture({ session, accountLifetime });
    const { groups, items, state } = useSessionCaptureChoices({ capture, serverId, accountLifetime, open });
    return <SkillFromWorkPanel {...panel} open={open} groups={groups} state={state} choose={t('crews.skill.choose')} textOf={id => {
        const item = items.find(candidate => candidate.id === id);
        return item ? item.requestText || item.title : '';
    }} />;
}
