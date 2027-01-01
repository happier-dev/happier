import * as React from 'react';
import { WorkflowProjectTargetV1Schema, type WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowProjectTargetFromCheckout } from '@/sync/domains/workflows/workflowProjectTarget';
import { readProjectAccountCensusLookup, readProjectAccountWorkspaceRefs, useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useWorkflowCheckoutProject, WorkflowCheckoutNeedsProject } from '../library/WorkflowCheckoutProject';
import { WorkflowMissingDefinitionState } from './WorkflowMissingDefinitionState';

type Props = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    onOpenCollection: () => void;
    children: (project: WorkflowProjectTargetV1) => React.ReactElement;
}>;

/**
 * Project rows resolve registered checkouts. A named folder opens through the Project that has it; beside a Project,
 * it takes over once that Project is gone.
 */
export function WorkflowRepositoryAddressRoute(props: Props & Readonly<{
    projectSourceId?: string;
    machineId?: string;
    rootPath?: string;
}>): React.ReactElement {
    const project = WorkflowProjectTargetV1Schema.safeParse({ machineId: props.machineId, directory: props.rootPath });
    const withoutProject = project.success
        ? <FolderRepositoryCheckout {...props} machineId={project.data.machineId} directory={project.data.directory} />
        : <WorkflowMissingDefinitionState testID="workflow-detail-unavailable" onOpenCollection={props.onOpenCollection} />;
    return props.projectSourceId === undefined ? withoutProject
        : <RegisteredRepositoryCheckout {...props} projectSourceId={props.projectSourceId} withoutProject={withoutProject} />;
}

const selectMachineName = (machine: Machine | null): string | null => machine ? getMachineDisplayName(machine) : null;
const selectMachineHomeDir = (machine: Machine | null): string | undefined => machine?.metadata?.homeDir ?? undefined;

function FolderRepositoryCheckout(props: Props & Readonly<{ machineId: string; directory: string }>): React.ReactElement {
    const { machineId, directory, lifetime } = props;
    const { serverId } = lifetime.scope;
    const checkout = React.useMemo((): WorkflowProjectTargetV1 => ({ machineId, directory }), [machineId, directory]);
    const census = useProjectAccountRows(rows => readProjectAccountCensusLookup({ projectAccountRows: rows }));
    const { project, needsProject } = useWorkflowCheckoutProject(checkout, lifetime.scope);
    const machineName = useServerScopedMachine(serverId, machineId, selectMachineName);
    const machineHomeDir = useServerScopedMachine(serverId, machineId, selectMachineHomeDir);
    if (project) return props.children(project);
    if (census === 'reading') return <SurfaceStateCard kind="loading" title={t('workflows.editor.loadingTitle')} />;
    if (census === 'read' && needsProject) return <WorkflowCheckoutNeedsProject testID="workflow-repository-editor:needs-project"
        checkout={checkout} lifetime={lifetime} page={{ onOpenCollection: props.onOpenCollection,
            folder: [machineName, formatPathRelativeToHome(directory, machineHomeDir)].filter(Boolean).join(' · ') }} />;
    // Projects that couldn't be read say nothing about this folder; its computer answers for it.
    return props.children(checkout);
}

function RegisteredRepositoryCheckout(props: Props & Readonly<{ projectSourceId: string; withoutProject: React.ReactElement }>): React.ReactElement {
    const { projectSourceId, lifetime } = props;
    const rows = useProjectAccountRows();
    const refs = rows && areServerAccountScopesEqual(rows.scope, lifetime.scope)
        ? readProjectAccountWorkspaceRefs({ projectAccountRows: rows }) : undefined;
    if (refs === undefined && (!rows || rows.status === 'idle' || rows.status === 'loading' || rows.status === 'ready')) {
        return <SurfaceStateCard kind="loading" title={t('workflows.editor.loadingTitle')} />;
    }
    const checkout = resolveWorkspaceRefById(refs ?? [], projectSourceId, lifetime.scope.serverId);
    const placement = checkout.kind === 'resolved' ? workflowProjectTargetFromCheckout(checkout.ref) : null;
    if (placement?.kind !== 'machine') return props.withoutProject;
    return props.children(placement.target);
}
