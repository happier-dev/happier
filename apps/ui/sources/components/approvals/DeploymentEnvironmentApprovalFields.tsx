import * as React from 'react';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreationReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { useEnvironmentPlace } from '@/components/projects/deployments/useEnvironmentPlace';
import { useProjectSourceNameReading } from '@/components/projects/sources/useProjectSources';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import type { ApprovalFieldRow, ApprovalFieldsPresentation, ApprovalFieldsRequest } from './approvalFieldRows';

/** The Environment a deployment request changes, from its own arguments; null for any other request. */
export function readDeploymentRequestEnvironmentId(request: ApprovalFieldsRequest): string | null {
    if (!request.actionId.startsWith('deployments.')) return null;
    const id = readRecord(request.actionArgs).environmentId;
    return typeof id === 'string' && id ? id : null;
}

/** The Project and the name of the Environment a request would create; null for any other request. */
export function readDeploymentRequestNewEnvironment(request: ApprovalFieldsRequest): Readonly<{ projectSourceId: string; name: string | null }> | null {
    if (request.actionId !== DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1) return null;
    const { projectSourceId, name } = readRecord(request.actionArgs);
    if (typeof projectSourceId !== 'string' || !projectSourceId) return null;
    const review = DeploymentEnvironmentCreationReviewV1Schema.safeParse(readRecord(request.preview).deploymentReview);
    const authoredName = typeof name === 'string' && name ? name : null;
    return { projectSourceId, name: review.data?.environmentName ?? authoredName };
}

/** Ids, revisions and keys only match the request to its records; nobody decides by them. */
const CORRELATION_FIELD = /(?:Id|Revision|Version|Key)$/;

const leadRow = (path: string, title: string, value: string | null): readonly ApprovalFieldRow[] =>
    value ? [{ kind: 'value', path, title, value, lead: true }] : [];

const demoteCorrelationFields = (rows: readonly ApprovalFieldRow[]) => rows.map(row =>
    row.kind === 'value' && !row.reference && CORRELATION_FIELD.test(row.path) ? { ...row, technical: true as const } : row);

/** A request for a new Environment: there is no record to read yet, so its Project and its own name lead. */
export function DeploymentNewEnvironmentApprovalFields(props: Readonly<{
    presentation: ApprovalFieldsPresentation;
    projectSourceId: string;
    name: string | null;
    serverId: string;
    children: (presentation: ApprovalFieldsPresentation) => React.ReactNode;
}>) {
    const { presentation, name } = props;
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const project = useProjectSourceNameReading(binding, props.projectSourceId);
    const projectName = project.name ?? t(project.resolving ? 'common.loading' : 'common.unknown');
    const rows = React.useMemo(() => [
        ...leadRow('environment.project', t('capabilities.store.appPage.projectTitle'), projectName),
        ...leadRow('environment.name', t('projects.deployments.review.environment'), name),
        ...demoteCorrelationFields(presentation.rows.filter(row => row.kind !== 'value' || row.path !== 'name')),
    ], [name, presentation.rows, projectName]);
    return props.children({ ...presentation, rows });
}

/**
 * A deployment request that reads by its arguments (add a Domain, restore a backup, set variables): the Project and
 * Environment it changes, where that runs and its address lead by name, above the arguments themselves.
 */
export function DeploymentEnvironmentApprovalFields(props: Readonly<{
    presentation: ApprovalFieldsPresentation;
    environmentId: string;
    serverId: string;
    children: (presentation: ApprovalFieldsPresentation) => React.ReactNode;
}>) {
    const { presentation, environmentId } = props;
    const { projectName, environmentName, where, address } = useEnvironmentPlace(props.serverId, environmentId);
    const rows = React.useMemo((): readonly ApprovalFieldRow[] => {
        const namesMachine = presentation.rows.some(row => row.kind === 'value' && !row.technical && row.reference?.kind === 'machine');
        return [
            ...leadRow('environment.project', t('capabilities.store.appPage.projectTitle'), projectName),
            ...leadRow('environment.name', t('projects.deployments.review.environment'), environmentName ?? t('common.unknown')),
            ...leadRow('environment.where', t('projects.deployments.review.whereTitle'), namesMachine ? null : where),
            ...leadRow('environment.address', t('projects.sources.address'), address),
            ...demoteCorrelationFields(presentation.rows),
        ];
    }, [address, environmentName, presentation.rows, projectName, where]);
    return props.children({ ...presentation, rows });
}
