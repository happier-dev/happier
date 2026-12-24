import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { readProjectDefinitionFileBytes } from '@/workspaces/projectSetup/nativeDefinitionFiles';

/** Keep the file boundary's cause through native preparation and child transport. */
export async function readNativeComposeSourceBytes(root: string, path: string, sourceKind?: DeploymentSourceIntentV1['kind']): Promise<Buffer> {
    const read = await readProjectDefinitionFileBytes(root, path);
    if (read.kind === 'read') return read.bytes;
    const reason = read.kind === 'absent' ? 'absent' : read.code;
    // A folder has no revision to choose; the phase says so too, because a receipt keeps the phase and not these details.
    const folder = sourceKind === 'folder';
    // The cause states the fact only: the recovery owner gives the one remedy for this typed file failure.
    const error = `The selected Compose file "${path}" ${read.kind === 'absent' ? 'is missing from' : 'cannot be read within'} the ${folder ? 'deployed folder' : 'selected revision'}.`;
    const failure = {
        ok: false, errorCode: 'deployment_source_unavailable', error,
        details: { kind: 'deploymentSourceFileUnavailable', path, reason, ...(folder ? { source: 'folder' } : {}) },
        failureCause: { phase: `deployment.source.${folder ? 'folder_compose_file' : 'compose_file'}.${reason}`, errorClass: 'Error',
            errorCode: read.kind === 'absent' ? 'ENOENT' : read.code, httpStatus: null },
    } satisfies ActionExecuteFailure;
    throw new PluginError({ code: failure.errorCode, message: error, details: failure.details,
        failureCause: failure.failureCause }, { cause: failure });
}
