import * as React from 'react';
import type { WorkflowRunAcceptedContextV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { canSaveSkillFor, openSkillFromFinishedWork, type OpenSkillFromWork, type SkillFromWorkRefusal } from '@/components/settings/skills/add/openSkillFromFinishedWork';
import type { PopoverAnchor } from '@/components/ui/popover';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const LazyWorkflowRunSkillCapture = retryableLazy(async () => ({
    default: (await import('./WorkflowRunSkillCapture')).WorkflowRunSkillCapture,
}));

/** Save as skill of a finished Run: whether it can be, and the steps to choose from once it is pressed. */
export function useSaveRunAsSkill(params: Readonly<{
    /** The Run on screen; what was chosen from one is never shown for another. */
    runId: string | null;
    finished: boolean;
    ownerAccountId: string | null | undefined;
    title: string;
    definition: WorkflowDefinitionV1 | null;
    acceptedContext: WorkflowRunAcceptedContextV1 | null;
    accountLifetime: ServerAccountScopeLifetime | null;
}>) {
    const { runId, title, accountLifetime, acceptedContext, definition } = params;
    const router = useDestinationRouter();
    const [panel, setPanel] = React.useState<Readonly<{ runId: string | null; open: boolean; anchor?: PopoverAnchor; /** The name somebody gave it before its steps were chosen. */ name?: string }> | null>(null);
    const refusal: SkillFromWorkRefusal | null = params.ownerAccountId !== accountLifetime?.scope.accountId ? 'work_read_only'
        : acceptedContext === null || definition === null ? 'work_unavailable'
            : canSaveSkillFor(accountLifetime) ? null : 'account_unavailable';
    const openSkill: OpenSkillFromWork = selectedMessages => openSkillFromFinishedWork({
        title: panel?.name ?? title, goal: acceptedContext?.metadata?.description, selectedMessages, lifetime: accountLifetime,
        push: href => router.push(href as never),
    });
    const open = useEventCallback((anchor?: PopoverAnchor, name?: string) => setPanel({ runId, open: true, anchor, name }));
    const canOpenResultSetup = (result: Pick<ReturnedResultRow, 'serverId' | 'returned'>): boolean => {
        const { by } = result.returned;
        return params.finished && refusal === null && accountLifetime?.isCurrent() === true
            && by.kind === 'workflow_run' && by.id === runId
            && areServerProfileIdentifiersEquivalent(result.serverId, accountLifetime.scope.serverId);
    };
    const openResultSetup = useEventCallback((result: Parameters<typeof canOpenResultSetup>[0], anchor?: PopoverAnchor, name?: string): boolean => {
        if (!canOpenResultSetup(result)) return false;
        open(anchor, name);
        return true;
    });
    const readResultSetup = (result: Parameters<typeof canOpenResultSetup>[0]) => canOpenResultSetup(result) ? {
        kind: 'skill' as const,
        open: (anchor?: PopoverAnchor, name?: string): boolean => openResultSetup(result, anchor, name),
    } : null;
    return {
        action: params.finished ? { refusal, onPress: open } : undefined,
        readResultSetup,
        panel: panel?.runId === runId && refusal === null ? (
            <React.Suspense fallback={null}>
                <LazyWorkflowRunSkillCapture key={runId} definition={definition} title={title} open={panel.open} anchor={panel.anchor}
                    onClose={() => setPanel(current => current && { ...current, open: false })} openSkill={openSkill} />
            </React.Suspense>
        ) : null,
    };
}
