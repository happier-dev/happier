import * as React from 'react';
import { WorkflowProjectTargetV1Schema, type WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowProjectTargetFromCheckout } from '@/sync/domains/workflows/workflowProjectTarget';
import { readProjectAccountWorkspaceRefs, useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { t } from '@/text';
import { WorkflowMissingDefinitionState } from './WorkflowMissingDefinitionState';

type Props = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    onOpenCollection: () => void;
    children: (project: WorkflowProjectTargetV1) => React.ReactElement;
}>;

/** Project rows resolve registered checkouts. Captured file navigation can also name an unregistered folder. */
export function WorkflowRepositoryAddressRoute(props: Props & Readonly<{
    projectSourceId?: string;
    machineId?: string;
    rootPath?: string;
}>): React.ReactElement {
    if (props.projectSourceId !== undefined) {
        return <RegisteredRepositoryCheckout {...props} projectSourceId={props.projectSourceId} />;
    }
    const project = WorkflowProjectTargetV1Schema.safeParse({ machineId: props.machineId, directory: props.rootPath });
    return project.success ? props.children(project.data)
        : <WorkflowMissingDefinitionState testID="workflow-detail-unavailable" onOpenCollection={props.onOpenCollection} />;
}

function RegisteredRepositoryCheckout(props: Props & Readonly<{ projectSourceId: string }>): React.ReactElement {
    const { projectSourceId, lifetime } = props;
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
    return props.children(placement.target);
}
