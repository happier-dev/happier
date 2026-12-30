import { PluginError, isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { deleteUnsharedSavedSecretForHost } from '@/settings/secrets/deleteUnsharedSavedSecretForHost';

import type { DeploymentTargetRoleAdmissionForHost, DeploymentTargetRoleAdmissionHost } from './admitDeploymentTargetRoleForHost';

type Removal = NonNullable<DeploymentTargetRoleAdmissionForHost['runDataRemoval']>;

type SecretCleanupFailure = Readonly<{ code: string; ref?: string }>;

async function releaseConnections(removal: Removal, host: DeploymentTargetRoleAdmissionHost, context: ActionExecutorContext, requesterId: string | undefined) {
    const saved = removal.connections;
    if (!saved) return [];
    const failures: SecretCleanupFailure[] = [];
    if (saved.status === 'partial') failures.push({ code: saved.code ?? 'saved_secret_cleanup_incomplete' });
    if (!saved.references.length) return failures;

    const operation = host.savedSecretOperationContext;
    if (host.credentialOwnerAccountId !== requesterId || !operation || operation.credentials.token !== host.credentials.token) {
        return [...failures, ...saved.references.map(({ ref }) => ({ ref, code: 'requester_custody_unavailable' }))];
    }

    for (const selection of saved.references) {
        let code: string | undefined;
        try {
            const failure = await deleteUnsharedSavedSecretForHost({ selection, credentials: operation.credentials,
                operation, serverId: host.serverId, serverHttpBaseUrl: host.serverHttpBaseUrl, signal: context.signal });
            code = failure?.errorCode;
        } catch (error) {
            code = parseActionExecuteFailure(error)?.errorCode ?? 'saved_secret_cleanup_unavailable';
        }
        if (code && code !== 'not_found') failures.push({ ref: selection.ref, code });
    }
    return failures;
}

/** Settles the admitted paired delete and its own returned Secret selections. */
export async function settleRunDataRemoval(removal: Removal, host: DeploymentTargetRoleAdmissionHost,
    context: ActionExecutorContext, remove: () => Promise<JsonValue | void>,
    stopServices: (accountId: string) => Promise<void>): Promise<JsonValue | void> {
    const requesterId = context.externalActionExecutionAuthorization?.binding.accountId
        ?? context.machineAdmission?.actorAccountId ?? context.runtimeAccountId;
    const appStopped = requesterId ? await stopServices(requesterId).then(() => true, () => false) : false;
    const appWarning = appStopped ? '' : 'Could not stop the Run’s app and clear its recovery record.';
    let output: JsonValue | void = undefined;
    let branchFailure: unknown;
    try {
        output = await remove();
    } catch (error) {
        branchFailure = error;
    }
    const secrets: SecretCleanupFailure[] = await releaseConnections(removal, host, context, requesterId).catch(() =>
        (removal.connections?.references ?? []).map(({ ref }) => ({ ref, code: 'saved_secret_cleanup_unavailable' })));
    const secretNames = secrets.flatMap(failure => failure.ref ? [failure.ref] : []).join(', ');
    const secretWarning = secretNames ? ` Could not confirm removal of Secrets ${secretNames}.` : '';
    const appWarningSuffix = appWarning ? ` ${appWarning}` : '';
    const details = { branchId: removal.branchId, ...(secrets.length ? { secretCleanupFailures: secrets } : {}) };
    const branchCode = isPluginError(branchFailure) ? branchFailure.code
        : isRecord(output) && output.status === 'outcome_unknown' && typeof output.code === 'string' ? output.code : undefined;
    if (branchFailure || branchCode) {
        throw new PluginError({ ...(isPluginError(branchFailure) ? branchFailure.data : {}),
            code: branchCode ?? 'outcome_unknown',
            message: `Could not confirm removal of database branch ${removal.branchId}.${secretWarning}${appWarningSuffix}`,
            details,
        }, { cause: branchFailure });
    }
    if (secrets.length) throw new PluginError({ code: 'saved_secret_cleanup_failed',
        message: secretNames ? `Database branch ${removal.branchId}.${secretWarning}${appWarningSuffix}`
            : `Could not confirm all Secret removals for database branch ${removal.branchId}.${appWarningSuffix}`,
        details,
    });
    if (appWarning) throw new PluginError({ code: 'test_app_cleanup_failed', message: appWarning, details });
    return output;
}
