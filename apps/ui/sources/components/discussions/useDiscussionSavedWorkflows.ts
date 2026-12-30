import * as React from 'react';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { WorkflowTriggerListRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { groupAccountWorkflowTriggerSets, readDefinitionToggle } from '@/components/workflows/library/workflowDefinitionToggle';
import { useWorkflowDefinitionLibrary } from '@/components/workflows/library/workflowLibraryReads';
import { useAccountWorkflowEditor } from '@/components/workflows/triggers/useAccountWorkflowEditor';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { unlinkWorkflowDefinitionDiscussion } from '@/sync/domains/workflows/workflowDefinitionActions';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';

const ACCOUNT_TRIGGERS: WorkflowTriggerListRequestV1 = { scope: 'account_all' };

export function useDiscussionSavedWorkflows({ discussion, accountLifetime, open }: Readonly<{
    discussion: Readonly<{ serverId: string; discussionId: string }>;
    accountLifetime: ServerAccountScopeLifetime | null;
    open: boolean;
}>) {
    const enabled = open && accountLifetime?.isCurrent() === true
        && areServerProfileIdentifiersEquivalent(discussion.serverId, accountLifetime.scope.serverId);
    const library = useWorkflowDefinitionLibrary({ enabled, accountLifetime });
    const { hasMoreSavedDefinitions, loadMore, loadingMore, loadMoreFailed } = library;
    React.useEffect(() => {
        if (hasMoreSavedDefinitions && !loadingMore && !loadMoreFailed) loadMore();
    }, [hasMoreSavedDefinitions, loadMore, loadingMore, loadMoreFailed]);
    const definitions = React.useMemo(() => library.definitions.flatMap(definition => {
        const metadata = definition.metadata;
        const source = metadata?.captureProvenance?.discussion;
        return metadata && source?.discussionId === discussion.discussionId
            && areServerProfileIdentifiersEquivalent(source.serverId, discussion.serverId) ? [{ definition, title: metadata.title }] : [];
    }), [library.definitions, discussion.discussionId, discussion.serverId]);
    const read = useWorkflowTriggerSets(definitions.length > 0 ? ACCOUNT_TRIGGERS : null, accountLifetime);
    const editor = useAccountWorkflowEditor({ read, accountLifetime, titlesEnabled: false });
    const sets = React.useMemo(() => groupAccountWorkflowTriggerSets(read.sets), [read.sets]);
    const rows = definitions.map(({ definition, title }) => {
        const { definitionId } = definition;
        const toggle = readDefinitionToggle(sets.get(definitionId) ?? []);
        return {
            definitionId,
            title,
            href: createWorkflowDefinitionRoute(definitionId, accountLifetime?.scope.serverId),
            toggle: toggle && {
                off: toggle.off,
                labelKey: toggle.labelKey,
                busy: toggle.targets.some(target => editor.pending.has(target.automationId)),
                run: async () => { await Promise.all(toggle.targets.map(target => editor.toggle(target, toggle.off))); },
            },
            unlink: accountLifetime && hasResourceAccessLevelV1(definition.access ?? null, 'edit')
                ? () => unlinkWorkflowDefinitionDiscussion({ definitionId, accountLifetime })
                : null,
        };
    });
    return {
        rows,
        status: library.status,
        failure: library.failure,
        loadingMore: hasMoreSavedDefinitions && !loadMoreFailed,
        loadMoreFailed: hasMoreSavedDefinitions && loadMoreFailed,
        retry: hasMoreSavedDefinitions && loadMoreFailed ? library.loadMore : library.retry,
    };
}
