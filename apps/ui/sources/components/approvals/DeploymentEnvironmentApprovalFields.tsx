import * as React from 'react';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { useEnvironmentPlace } from '@/components/projects/deployments/useEnvironmentPlace';
import { t } from '@/text';

import type { ApprovalFieldRow, ApprovalFieldsPresentation, ApprovalFieldsRequest } from './approvalFieldRows';

/** The Environment a deployment request changes, from its own arguments; null for any other request. */
export function readDeploymentRequestEnvironmentId(request: ApprovalFieldsRequest): string | null {
    if (!request.actionId.startsWith('deployments.')) return null;
    const id = readRecord(request.actionArgs).environmentId;
    return typeof id === 'string' && id ? id : null;
}

/** Ids, revisions and keys only match the request to its records; nobody decides by them. */
const CORRELATION_FIELD = /(?:Id|Revision|Version|Key)$/;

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
        const lead = (path: string, title: string, value: string | null) =>
            value ? [{ kind: 'value' as const, path, title, value, lead: true }] : [];
        const namesMachine = presentation.rows.some(row => row.kind === 'value' && !row.technical && row.reference?.kind === 'machine');
        return [
            ...lead('environment.project', t('capabilities.store.appPage.projectTitle'), projectName),
            ...lead('environment.name', t('projects.deployments.review.environment'), environmentName ?? t('common.unknown')),
            ...lead('environment.where', t('projects.deployments.review.whereTitle'), namesMachine ? null : where),
            ...lead('environment.address', t('projects.sources.address'), address),
            ...presentation.rows.map(row => row.kind === 'value' && !row.reference && CORRELATION_FIELD.test(row.path)
                ? { ...row, technical: true as const } : row),
        ];
    }, [address, environmentName, presentation.rows, projectName, where]);
    return props.children({ ...presentation, rows });
}
