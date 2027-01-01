import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { listCurrentAccountMachines } from '@/api/machine/resolveCurrentAccountMachineTarget';
import type { StoredCredentials } from '@/persistence';
import { createCliProjectSourceActionDeps } from '@/session/actions/projectSourceActionDeps';
import { logger } from '@/ui/logger';

/** What a deployment notice is about: the Project and its Environment, as the App names them ("Notes Production").
 * Two Projects can both have a "Production". A notice still goes out with the name that can be read, never with an id. */
export async function readDeploymentNoticeSubject(
    host: Readonly<{ credentials: Pick<StoredCredentials, 'token'>; serverHttpBaseUrl: string }>,
    detail: Pick<DeploymentEnvironmentDetailV1, 'environment'> & Readonly<{ content?: Pick<NonNullable<DeploymentEnvironmentDetailV1['content']>, 'name'> | null }>,
    signal: AbortSignal,
): Promise<string> {
    const { environment } = detail;
    const name = detail.content?.name;
    try {
        const read = await createCliProjectSourceActionDeps({ serverHttpBaseUrl: host.serverHttpBaseUrl, admitAccount: () => null,
            resolveRequestHeaders: () => ({ Authorization: `Bearer ${host.credentials.token}` }) })
            .projectSourcesRead!({ serverId: environment.serverId, sourceId: environment.projectSourceId }, { signal });
        if (!read.ok) throw createActionExecuteFailureError('errorCode' in read ? read : { ok: false, errorCode: read.error, error: read.error });
        const project = read.source.name;
        if (name === undefined) return project;
        return project.localeCompare(name, undefined, { sensitivity: 'accent' }) === 0 ? name : `${project} ${name}`;
    } catch (error) {
        if (!signal.aborted) logger.warnLocalFile('[deploymentHealth] Project name unavailable', {
            failureCause: projectActionFailureCauseV1(error, 'deployment.notice.project_name', { allowUnknownErrorCode: false }),
        });
        return name ?? 'Your app';
    }
}

/** Machine metadata decoding and display-name precedence stay with the Machine owner. */
export async function readDeploymentNoticeMachineLabels(
    input: Omit<Parameters<typeof listCurrentAccountMachines>[0], 'machineIds'> & Readonly<{ machineIds: readonly string[] }>,
): Promise<Map<string, string>> {
    const machineIds = [...new Set(input.machineIds)];
    if (machineIds.length === 0) return new Map();
    try {
        const machines = await listCurrentAccountMachines({ ...input, machineIds });
        return new Map(machines.filter(machine => machine.label !== machine.id).map(machine => [machine.id, machine.label]));
    } catch (error) {
        if (!input.signal?.aborted) logger.warnLocalFile('[deploymentHealth] Machine names unavailable', {
            failureCause: projectActionFailureCauseV1(error, 'deployment.notice.machine_labels', { allowUnknownErrorCode: false }),
        });
        return new Map();
    }
}
