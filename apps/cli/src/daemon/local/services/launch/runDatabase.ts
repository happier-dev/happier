import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { DaemonLocalServiceLauncherStartRequestV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { DeploymentDataCreationReferenceV1Schema, type DeploymentDataCreationReferenceV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readActionWorkflowOriginRunIdV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { SecretReferenceOverlayV1Schema, readSecretReferenceOverlayV1Reference, type SecretReferenceOverlayV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { resolvePluginInvocationSecretCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createSharedSavedSecretForOperation } from '@/settings/secrets/createSharedSavedSecretForOperation';
import { deleteUnsharedSavedSecretForHost } from '@/settings/secrets/deleteUnsharedSavedSecretForHost';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { logger } from '@/ui/logger';
import { removeNativeComposeRunDatabase, startNativeComposeRunDatabase } from './nativeComposeLifecycle';

export function workflowServiceInvocation(context: ActionExecutorContext): DeploymentDataCreationReferenceV1 | undefined {
    const runId = readActionWorkflowOriginRunIdV1(context);
    const origin = context.externalActionExecutionAuthorization?.binding.workflowActionOrigin;
    const invocation = context.workflowSessionInput;
    if (runId && (!origin || origin.requestId === context.actionRequestId)
        && invocation?.purpose === 'invocation' && invocation.runId === runId) {
        return { runId, invocationId: invocation.invocationRecordId };
    }
    return undefined;
}

export function requireWorkflowServiceInvocation(context: ActionExecutorContext): DeploymentDataCreationReferenceV1 {
    const invocation = workflowServiceInvocation(context);
    if (!invocation) throw new PluginError({ code: 'action_forbidden', message: 'A disposable database can only be started or stopped by its Workflow Run.' });
    return invocation;
}

function readRequesterSecretOperation(ingress: RpcHandlerContext, context: ActionExecutorContext) {
    const operation = resolvePluginInvocationSecretCustody(ingress, context.externalActionExecutionAuthorization).requesterAccount;
    if (!operation || readAccountIdFromToken(operation.credentials.token) !== ingress.machineAdmission?.actorAccountId) {
        throw new PluginError({ code: 'plugin_secret_custody_unavailable', message: 'The Run cannot save or remove its database Secret.' });
    }
    return operation;
}

export async function provisionRunDatabase(input: Readonly<{
    compose: Parameters<typeof startNativeComposeRunDatabase>[0];
    variable: string;
    correlation: DeploymentDataCreationReferenceV1;
    ingress: RpcHandlerContext;
    context: ActionExecutorContext;
    signal: AbortSignal;
    assertCurrent(): void | Promise<void>;
}>): Promise<RunDatabaseStartOutput> {
    const operation = readRequesterSecretOperation(input.ingress, input.context);
    await operation.prepareSettings?.(input.signal);
    const snapshot = operation.readSnapshot();
    if (!snapshot?.scopeKey) {
        throw new PluginError({ code: 'plugin_secret_custody_unavailable', message: 'The Run cannot save its database Secret.' });
    }
    const database = await startNativeComposeRunDatabase(input.compose);
    try {
        const { ref, resourceRevision } = await createSharedSavedSecretForOperation({
            name: `Workflow database (${database.project})`,
            value: database.connection, audience: {}, expectedScopeKey: snapshot.scopeKey,
            assertCurrent: input.assertCurrent, readCredentials: async () => operation.credentials,
            operationContext: operation, signal: input.signal,
        });
        return { correlation: input.correlation, environmentBindings: { v: 1 as const,
            bindings: { [input.variable]: { ref, revision: resourceRevision } } } };
    } catch (error) {
        try { await removeNativeComposeRunDatabase(input.compose); }
        catch { logger.warnLocalFile(`Could not remove database project ${database.project}.`); }
        const code = error instanceof PluginError ? error.code : 'test_database_secret_save_failed';
        throw new PluginError({ code, message: 'The Run could not save its database Secret.' });
    }
}

export async function readRunDatabaseCreation(reference: DeploymentDataCreationReferenceV1, context: ActionExecutorContext) {
    const caller = requireWorkflowServiceInvocation(context);
    if (reference.runId !== caller.runId || !context.readWorkflowInvocation) throw new PluginError({
        code: 'action_forbidden', message: 'This database belongs to another Workflow Run.',
    });
    const parsed = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].safeParse(
        await context.readWorkflowInvocation(reference));
    const record = parsed.success ? parsed.data.invocation : undefined;
    const execution = record?.progress.execution;
    const request = DaemonLocalServiceLauncherStartRequestV1Schema.safeParse(execution?.kind === 'action' ? execution.input : undefined);
    const response = execution?.kind === 'action' && execution.output && typeof execution.output === 'object'
        ? readRunDatabaseStartOutput(execution.output) : undefined;
    if (record?.index.runId !== reference.runId || record.index.id !== reference.invocationId
        || execution?.kind !== 'action' || execution.actionId !== LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1
        || !request.success || !request.data.runDatabase) {
        throw new PluginError({ code: 'target_mismatch', message: 'The creating step did not belong to this database Run.' });
    }
    if (!response || response.correlation.runId !== reference.runId || response.correlation.invocationId !== reference.invocationId) {
        throw new PluginError({ code: 'target_mismatch', message: 'The database creating step has no admitted result.' });
    }
    const secret = readSecretReferenceOverlayV1Reference(response.environmentBindings, request.data.runDatabase.variable);
    if (!secret?.revision) {
        throw new PluginError({ code: 'target_mismatch', message: 'The database creating step has no admitted Secret.' });
    }
    return { request: request.data, secret: { ref: secret.ref, resourceRevision: secret.revision } };
}

export async function removeRunDatabaseSecret(secret: Awaited<ReturnType<typeof readRunDatabaseCreation>>['secret'],
    ingress: RpcHandlerContext, context: ActionExecutorContext) {
    const operation = readRequesterSecretOperation(ingress, context);
    const error = await deleteUnsharedSavedSecretForHost({
        selection: secret, credentials: operation.credentials, operation,
        serverHttpBaseUrl: operation.serverHttpBaseUrl, signal: context.signal,
    });
    if (error && error.errorCode !== 'not_found') throw new PluginError({ code: error.errorCode, message: 'Could not remove the Run database Secret.' });
}

export type RunDatabaseStartOutput = Readonly<{
    correlation: DeploymentDataCreationReferenceV1;
    environmentBindings: SecretReferenceOverlayV1;
}>;

export function readRunDatabaseStartOutput(value: object): RunDatabaseStartOutput | undefined {
    const correlation = DeploymentDataCreationReferenceV1Schema.safeParse('correlation' in value ? value.correlation : undefined);
    const bindings = SecretReferenceOverlayV1Schema.safeParse('environmentBindings' in value ? value.environmentBindings : undefined);
    return correlation.success && bindings.success ? { correlation: correlation.data, environmentBindings: bindings.data } : undefined;
}
