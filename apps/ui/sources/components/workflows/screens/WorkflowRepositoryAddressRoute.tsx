import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowProjectTargetFromCheckout } from '@/sync/domains/workflows/workflowProjectTarget';
import { storeRepositoryWorkflowTargetSeed } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { readProjectAccountWorkspaceRefs, useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { t } from '@/text';
import { WorkflowMissingDefinitionState } from './WorkflowMissingDefinitionState';

const NO_TESTS = { tests: [] };
type Seed = Parameters<typeof storeRepositoryWorkflowTargetSeed>[0];

/**
 * A Workflow file addressed by its checkout's id and its reference, or a new suite addressed by the checkout alone. The folder and the computer are not in the URL:
 * the Account's own row for the checkout answers them.
 */
export function WorkflowRepositoryAddressRoute(props: Readonly<{
    projectSourceId: string;
    /** Absent: a new suite of this checkout, which has no file yet. */
    workflow?: string;
    lifetime: ServerAccountScopeLifetime;
    onOpenCollection: () => void;
    children: (seedId: string) => React.ReactElement;
}>): React.ReactElement {
    const { projectSourceId, workflow, lifetime } = props;
    const rows = useProjectAccountRows();
    const refs = rows && areServerAccountScopesEqual(rows.scope, lifetime.scope)
        ? readProjectAccountWorkspaceRefs({ projectAccountRows: rows }) : undefined;
    if (refs === undefined && (!rows || rows.status === 'idle' || rows.status === 'loading' || rows.status === 'ready')) {
        return <SurfaceStateCard kind="loading" title={t('workflows.editor.loadingTitle')} />;
    }
    const checkout = resolveWorkspaceRefById(refs ?? [], projectSourceId, lifetime.scope.serverId);
    const placement = checkout.kind === 'resolved' ? workflowProjectTargetFromCheckout(checkout.ref) : null;
    if (placement?.kind !== 'machine') {
        return <WorkflowMissingDefinitionState testID="workflow-detail-unavailable" onOpenCollection={props.onOpenCollection} />;
    }
    return <SeededRepositoryEditor key={`${projectSourceId}\n${workflow ?? ''}`} project={placement.target}
        {...(workflow === undefined ? { workflow: '', newSuite: NO_TESTS } : { workflow })} lifetime={lifetime}>{props.children}</SeededRepositoryEditor>;
}

/** The editor keeps one draft for as long as its address stays open, so the seed is made once. */
function SeededRepositoryEditor(props: Seed & Readonly<{
    lifetime: ServerAccountScopeLifetime; children: (seedId: string) => React.ReactElement;
}>): React.ReactElement {
    const [seedId] = React.useState(() => storeRepositoryWorkflowTargetSeed(
        { project: props.project, workflow: props.workflow, ...(props.newSuite ? { newSuite: props.newSuite } : {}) }, props.lifetime));
    return props.children(seedId);
}
