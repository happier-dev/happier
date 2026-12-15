import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import axios from '@/api/client/credentialAxios';
import { ProjectDeploymentDefaultsOutputV1Schema, ProjectDeploymentDefaultsPayloadV1Schema } from '@happier-dev/protocol/projects/projectDeploymentDefaultsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { DeploymentEnvironmentGetResultV1, DeploymentEnvironmentUpdateInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentTemplateInstantiationReviewV1 } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import type { ProjectSourceOwnerV1, ProjectSourcesCreateInputV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { resolveDeploymentCreationDefaultsV1, type DeploymentCreationDefaultsInputV1 } from '@happier-dev/deployments';
import type { DeploymentArtifactDocumentV1 } from '@happier-dev/deployments';
import { getActiveAccountSettingsSnapshot, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createCliProjectSourceActionDeps } from '@/session/actions/projectSourceActionDeps';
import { createActionExecuteFailureError, projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import type { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readHomeStorageRefusal } from './deploymentFailure';

const refuse = (failure: string | ActionExecuteFailure): never => {
    const code = typeof failure === 'string' ? failure : failure.errorCode;
    throw Object.assign(createActionExecuteFailureError(typeof failure === 'string' ? { ok: false, errorCode: code, error: code } : failure),
        { message: code, code, ...(typeof failure === 'string' ? undefined : { cause: failure }) });
};
export type DeploymentCreationDefaultInputsForHost = Pick<DeploymentCreationDefaultsInputV1, 'projectDefaults' | 'account'> & Readonly<{
    reviewBasis?: DeploymentTemplateInstantiationReviewV1['creationDefaultsBasis'];
}>;
type CreationPreparationActionId = 'deployments.templates.instantiate' | 'deployments.publish.prepare' | 'deployments.environments.create' | 'deployments.environments.update'
    | typeof DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 | typeof DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1;
export type DeploymentCreationDefaultRequestForHost = Readonly<{
    projectSourceId?: string; sourceRevision?: number; projectOwner: ProjectSourceOwnerV1; context: ActionExecutorContext;
    actionId?: CreationPreparationActionId;
}>;

type CreationDefaultsHost = Readonly<{
    serverId: string; serverHttpBaseUrl: string; accountId: string; expectedScopeKey: string;
    assertCurrent(context: ActionExecutorContext): Promise<void>;
    headers(context: ActionExecutorContext, actionId: string,
        request: Readonly<{ method: string; path: string }>): Promise<Readonly<Record<string, string>>>;
    open(artifactId: string, context: ActionExecutorContext): Promise<DeploymentArtifactDocumentV1 | null>;
    readAccountSnapshot(): ActiveAccountSettingsSnapshot | null | Promise<ActiveAccountSettingsSnapshot | null>;
}>;

/** Defaults use the captured invocation settings or the active snapshot for this Account and Home. */
export async function readDeploymentDefaultsAccountSnapshot(params: Readonly<{
    credentials: StoredCredentials;
    expectedScopeKey: string;
    savedSecretOperationContext?: SavedSecretOperationContextV1;
    signal?: AbortSignal;
}>): Promise<ActiveAccountSettingsSnapshot | null> {
    params.signal?.throwIfAborted();
    if (params.savedSecretOperationContext) return params.savedSecretOperationContext.readSnapshot();
    const active = getActiveAccountSettingsSnapshot();
    if (active?.scopeKey === params.expectedScopeKey && active.source === 'network') return active;
    const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
    return bootstrapAccountSettingsContext({ credentials: params.credentials, mode: 'blocking',
        publication: 'invocation', refresh: 'force', honorAccountSettingsModeEnv: false, signal: params.signal });
}

/** Environment previews resolve private defaults at the same owner as creation. */
export async function prepareDeploymentEnvironmentDefaultsForHost(request: Readonly<{
    input: DeploymentEnvironmentUpdateInputV1;
    environment: Extract<DeploymentEnvironmentGetResultV1, { ok: true }>;
    context: ActionExecutorContext;
}>, host: CreationDefaultsHost) {
    const { environment, targetLinks } = request.environment;
    if (environment.revision !== request.input.expectedRevision) return refuse('deployment_conflict');
    const runtime = targetLinks.find(link => link.id === environment.runtimeTargetLinkId);
    const target = runtime?.source.kind === 'plugin'
        ? { kind: 'platform' as const, creatingMachineId: environment.controllerMachineId ?? undefined }
        : { kind: 'ownServer' as const, machines: runtime?.machines ?? [] };
    const defaults = await prepareDeploymentCreationDefaultsForHost({
        projectSourceId: environment.projectSourceId, actionId: 'deployments.environments.update',
        context: request.context, explicit: request.input.creationDefaults, target,
    }, host);
    return { ok: true as const, environmentId: environment.id, revision: environment.revision,
        creationDefaults: { values: defaults.values, sources: defaults.sources } };
}

/** One-shot creation preparation. Review retains values, never a pointer to future defaults. */
export async function prepareDeploymentCreationDefaultsForHost(request: Readonly<{
    projectSourceId?: string; newProject?: Pick<ProjectSourcesCreateInputV1, 'name' | 'requestKey'> & { owner: ProjectSourceOwnerV1 };
    actionId: CreationPreparationActionId; context: ActionExecutorContext;
    explicit?: DeploymentCreationDefaultsInputV1['explicit']; target: DeploymentCreationDefaultsInputV1['target'];
}>, host: CreationDefaultsHost): Promise<ReturnType<typeof resolveDeploymentCreationDefaultsV1> & Readonly<{
    projectOwner: ProjectSourceOwnerV1; projectName: string; reviewBasis?: DeploymentTemplateInstantiationReviewV1['creationDefaultsBasis'];
}>> {
    await host.assertCurrent(request.context);
    if (request.newProject) {
        const projectOwner = request.newProject.owner;
        const inputs = await readDeploymentCreationDefaultInputsForHost({ projectOwner, context: request.context,
            actionId: request.actionId }, host);
        return { ...resolveDeploymentCreationDefaultsV1({ projectOwner, ...inputs,
            explicit: request.explicit, target: request.target }), projectOwner, projectName: request.newProject.name };
    }
    if (!request.projectSourceId) return refuse('invalid_parameters');
    const sources = createCliProjectSourceActionDeps({ serverHttpBaseUrl: host.serverHttpBaseUrl,
        admitAccount: async (serverId, context) => {
            await host.assertCurrent(context);
            return serverId === host.serverId ? null : { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
        },
        resolveRequestHeaders: host.headers,
    });
    const source = await sources.projectSourcesRead!({ serverId: host.serverId, sourceId: request.projectSourceId }, request.context);
    if (!source.ok) return refuse('errorCode' in source ? source : source.error);
    if (source.source.id !== request.projectSourceId || !source.canManage) return refuse('source_access_denied');
    const projectOwner = source.source.owner;
    const inputs = await readDeploymentCreationDefaultInputsForHost({ ...request, projectOwner,
        sourceRevision: source.source.revision }, host);
    const resolved = resolveDeploymentCreationDefaultsV1({ ...request, projectOwner, ...inputs });
    await host.assertCurrent(request.context);
    return { ...resolved, projectOwner, projectName: source.source.name, ...(inputs.reviewBasis ? { reviewBasis: inputs.reviewBasis } : {}) };
}

/** Exact private Project demand; Account preferences stay with the captured requesting Account. */
export async function readDeploymentCreationDefaultInputsForHost(
    request: DeploymentCreationDefaultRequestForHost,
    host: CreationDefaultsHost,
): Promise<DeploymentCreationDefaultInputsForHost> {
    await host.assertCurrent(request.context);
    if (request.context.runtimeAccountId && request.context.runtimeAccountId !== host.accountId) return refuse('action_forbidden');
    const serverId = request.context.externalActionExecutionAuthorization?.binding.serverIdentityId ?? host.serverId;
    let projectDefaults: DeploymentCreationDefaultInputsForHost['projectDefaults'];
    let account: DeploymentCreationDefaultInputsForHost['account'];
    let reviewBasis: DeploymentCreationDefaultInputsForHost['reviewBasis'];
    if (request.projectSourceId !== undefined) {
        const path = `/v1/projects/${encodeURIComponent(request.projectSourceId)}/deployment-defaults?serverId=${encodeURIComponent(serverId)}`;
        const response = await axios.request<unknown>({ method: 'GET', url: `${host.serverHttpBaseUrl}${path}`,
            headers: await host.headers(request.context, request.actionId ?? 'deployments.templates.instantiate', { method: 'GET', path }),
            signal: request.context.signal, validateStatus: () => true });
        const storageRefusal = readHomeStorageRefusal(response);
        if (storageRefusal) return refuse(storageRefusal);
        const parsed = ProjectDeploymentDefaultsOutputV1Schema.safeParse(response.data);
        if (!parsed.success) return refuse('project_defaults_unavailable');
        if (!parsed.data.ok) return refuse({ ok: false, errorCode: parsed.data.error, error: parsed.data.error,
            failureCause: projectActionFailureCauseV1(
                createHttpStatusError(response.status, parsed.data.error, parsed.data.error), 'deployment.project_defaults.read'),
        });
        const metadata = parsed.data;
        if (metadata.projectSourceId !== request.projectSourceId || metadata.sourceRevision !== request.sourceRevision) return refuse('project_defaults_conflict');
        if (metadata.content) {
            const artifact = await host.open(metadata.content.contentArtifactId, request.context);
            if (!artifact || artifact.header.kind !== 'project-deployment-defaults.v1' || typeof artifact.body !== 'string') {
                return refuse('project_defaults_content_unavailable');
            }
            if (artifact.artifactId !== metadata.content.contentArtifactId
                || artifact.revision.headerVersion !== metadata.content.contentHeaderVersion
                || artifact.revision.bodyVersion !== metadata.content.contentBodyVersion) return refuse('project_defaults_conflict');
            let body: unknown;
            try { body = JSON.parse(artifact.body); }
            catch (error) {
                // Opened content may be private: only the closed parser class is recorded.
                recordFailureCause(error, 'deployment.creation_defaults.content');
                return refuse('project_defaults_content_unavailable');
            }
            const payload = ProjectDeploymentDefaultsPayloadV1Schema.safeParse(body);
            if (!payload.success || payload.data.projectSourceId !== request.projectSourceId) return refuse('project_defaults_content_unavailable');
            projectDefaults = payload.data;
        }
        reviewBasis = { projectSourceId: metadata.projectSourceId, sourceRevision: metadata.sourceRevision,
            projectDefaultsRevision: metadata.revision, content: metadata.content };
    }
    if (request.projectOwner.kind === 'account' && request.projectOwner.accountId === host.accountId) {
        const snapshot = await host.readAccountSnapshot();
        if (!snapshot || snapshot.source === 'none' || snapshot.scopeKey !== host.expectedScopeKey) return refuse('account_settings_unavailable');
        account = { accountId: host.accountId, defaults: snapshot.settings.deploymentDefaultsV1 };
    }
    await host.assertCurrent(request.context);
    return { ...(projectDefaults ? { projectDefaults } : {}), ...(account ? { account } : {}),
        ...(reviewBasis ? { reviewBasis } : {}) };
}
