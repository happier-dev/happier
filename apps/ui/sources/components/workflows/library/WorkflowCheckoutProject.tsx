import * as React from 'react';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { useNavigateToProjectOpen } from '@/components/projects/activation/projectOpenPresentation';
import { seedAndOpenProjectDraft } from '@/components/projects/activation/projectOpenDraftSeed';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveWorkflowProjectWorkspaceRefId } from '@/sync/domains/workflows/workflowProjectTarget';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * The Project a checkout's Workflow files are read through. Which files are trusted is recorded on the Project, so only
 * a Project's folder can be read. Its id is read from the Account's Projects as they stand now: adding the folder as one
 * is enough to open its files.
 */
export function useWorkflowCheckoutProject(checkout: WorkflowProjectTargetV1 | null, scope: ServerAccountScope | null | undefined, enabled = true) {
    const workspaceRefId = useProjectAccountRows(rows => {
        if (!checkout || checkout.workspaceRefId || !scope || !rows || !areServerAccountScopesEqual(rows.scope, scope)) return checkout?.workspaceRefId;
        return resolveWorkflowProjectWorkspaceRefId({ ...checkout, serverId: scope.serverId, workspaceRefs: rows.workspaceRefs }) ?? null;
    }, enabled && checkout !== null);
    const project = React.useMemo(() => checkout && workspaceRefId ? { ...checkout, workspaceRefId } : null, [checkout, workspaceRefId]);
    return { project, needsProject: checkout !== null && workspaceRefId === null };
}

/** The folder isn't a Project yet: says so and adds it, with the folder already chosen. */
export function WorkflowCheckoutNeedsProject({ checkout, lifetime, testID, onLeave, page }: Readonly<{
    checkout: WorkflowProjectTargetV1;
    lifetime: ServerAccountScopeLifetime | null;
    testID: string;
    /** Closes a sheet this stands in before the folder is added. */
    onLeave?: () => void;
    /** It stands alone on a page: names the folder and keeps the way back. Otherwise it is one line among the checkout's controls. */
    page?: Readonly<{ folder: string; onOpenCollection: () => void }>;
}>) {
    const navigate = useNavigateToProjectOpen();
    const addProject = () => {
        if (!lifetime?.isCurrent()) return;
        onLeave?.();
        fireAndForget(seedAndOpenProjectDraft({ lifetime, navigate, selection: {
            serverId: lifetime.scope.serverId, machineId: checkout.machineId,
            source: { kind: 'folder', path: checkout.directory }, materialization: { kind: 'attach' } } }), { tag: 'workflows.repository.addProject' });
    };
    return <SurfaceStateCard testID={testID} kind="empty" title={t('projects.scripts.editor.target.personalUnavailable')}
        action={{ label: t('projects.actions.addProject'), testID: `${testID}:action`, onPress: addProject }}
        {...(page ? { replacesContent: true, reason: page.folder,
            secondaryAction: { label: t('workflows.openCollection'), testID: `${testID}:open-collection`, onPress: page.onOpenCollection } }
            : { size: 'line' as const })} />;
}
