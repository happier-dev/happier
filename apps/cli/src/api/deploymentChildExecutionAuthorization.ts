import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { projectDeploymentChildRoutingV1 } from '@happier-dev/protocol/deployments/deploymentChildRoutingV1';
import type { ActionExecutorContext, DeploymentChildRpcV1 } from '@happier-dev/protocol';
import type { WorkspaceSyncSourceExecutionV1 } from '@happier-dev/protocol/socketRpc';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { DeploymentDeployActionInputV1Schema, type DeploymentDeployActionInputV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRequesterDeploymentArtifactStore } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readReviewedDeploymentChildRoot, readReviewedDeploymentDeployInput } from './externalActionExecutionAuthorization';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { assertReviewedDeploymentSource } from '@/deployments/reviewedSource';

type NativeDeploymentChild = Extract<DeploymentChildRpcV1, { kind: 'build' | 'member' }>;
const localDeploymentChild = Symbol('localDeploymentChild');
type LocalDeploymentChildContext = ActionExecutorContext & {
    [localDeploymentChild]?: Readonly<{ authorization: ExternalActionExecutionAuthorizationV1;
        job: DeploymentChildRpcV1; execution: WorkspaceSyncSourceExecutionV1 }>;
};

/** Carries the already admitted child to the native executor and its archive driver. */
export function retainLocalDeploymentChildContext(context: ActionExecutorContext & {
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1;
}, job: DeploymentChildRpcV1, execution: WorkspaceSyncSourceExecutionV1): ActionExecutorContext {
    const child: LocalDeploymentChildContext = { ...context, [localDeploymentChild]: Object.freeze({
        authorization: context.externalActionExecutionAuthorization, job, execution,
    }) };
    return child;
}

/** The signed current receipt pins this Artifact id; its current head retains
 * the primary source even when archive restoration selects a different release. */
async function assertReviewedLocalArchiveSource(input: Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1; envelope: unknown;
    contentArtifactId: string; signal?: AbortSignal;
}>): Promise<void> {
    if (input.authorization.binding.actionId !== 'deployments.deploy') return;
    const root = await readReviewedDeploymentDeployInput(input);
    await assertReviewedArchiveSource(input, root);
}

async function assertReviewedArchiveSource(input: Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1; contentArtifactId: string; signal?: AbortSignal;
}>, root: DeploymentDeployActionInputV1 | null) {
    const refuse = (code = 'action_forbidden'): never => { throw Object.assign(new Error(code), { code }); };
    if (!root) return refuse();
    // Explicit roots already pin the exact prepared Artifact. Legacy semantic
    // roots do not promise an event SHA and retain their existing admission.
    if ('contentArtifactId' in root || 'hostedCredential' in root || root.sha === undefined && root.sourceIntent === undefined) return;
    const store = readRequesterDeploymentArtifactStore(input.authorization);
    const projection = input.authorization.requesterHttpProjection;
    if (!store || !projection) return refuse();
    input.signal?.throwIfAborted();
    // Only this finite byte-admission path needs content. Ordinary operation
    // identity/observation stays structural and never opens a private Artifact.
    const [{ runWithServerHttpBaseUrl }, { readDeploymentReceiptArtifactV1 },
        { buildCurrentAccountStoredContentCompatibilityHttpHeaders }] = await Promise.all([
        import('@/api/client/serverHttpBaseUrl'), import('@happier-dev/deployment-protocol'),
        import('@/api/clientCompatibility/cliClientCompatibility'),
    ]);
    const artifact = await runWithServerHttpBaseUrl(projection.serverHttpBaseUrl, () => store.read(input.contentArtifactId, {
        signal: input.signal, prepareRecipients: false, includeSharedAudience: false,
        authorizationHeaders: async request => {
            input.signal?.throwIfAborted();
            const headers = await projection.createRequestHeaders({ ...request, effectActionId: 'deployments.deploy',
                ...(input.signal ? { signal: input.signal } : {}) });
            if (!headers) return refuse();
            return { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...headers };
        },
    }));
    input.signal?.throwIfAborted();
    if (!artifact) return refuse('deployment_content_unavailable');
    const opened = readDeploymentReceiptArtifactV1({ contentArtifactId: input.contentArtifactId,
        contentHeaderVersion: artifact.revision.headerVersion, contentBodyVersion: artifact.revision.bodyVersion }, artifact);
    if (!opened.ok) return refuseDeploymentArtifactRead(opened);
    assertReviewedDeploymentSource({ intent: root, content: opened.content });
}

type ArchiveChildRequest = Readonly<{
    context: ActionExecutorContext; machineId: string; installationId: string;
}>;

export type AdmittedDeploymentArchiveChildForHost = Readonly<{
    job: NativeDeploymentChild; execution: WorkspaceSyncSourceExecutionV1; placement: 'local' | 'rpc';
}>;

/** Prove reviewed receiver custody and exact source once before the byte continuation. */
export async function admitDeploymentArchiveChildForHost(input: ArchiveChildRequest): Promise<AdmittedDeploymentArchiveChildForHost> {
    const refuse = (): never => { throw Object.assign(new Error('action_forbidden'), { code: 'action_forbidden' }); };
    input.context.signal?.throwIfAborted();
    const authorization = input.context.externalActionExecutionAuthorization;
    const local = (input.context as LocalDeploymentChildContext)[localDeploymentChild];
    if (local && local.authorization !== authorization) return refuse();
    const requester = local ? undefined : readRequesterAccountActionContext(authorization);
    const execution = local?.execution ?? requester?.deploymentChildExecution;
    const job = local?.job ?? requester?.deploymentChild;
    if (!authorization || !execution || !job || (job.kind !== 'build' && job.kind !== 'member')
        || job.kind === 'member' && job.phase === 'cleanup'
        || job.machineId !== input.machineId || job.installationId !== input.installationId) return refuse();
    const source = { authorization, envelope: execution.originalActionEnvelope, contentArtifactId: job.input.contentArtifactId, signal: input.context.signal };
    if (local) {
        await assertReviewedLocalArchiveSource(source);
    } else {
        if (execution.externalActionExecution.authorization.token !== authorization.token
            || !sameStrictJsonValue(execution.externalActionExecution.authorization.binding, authorization.binding)
            || !sameStrictJsonValue(execution.externalActionExecution.deploymentChildRouting, projectDeploymentChildRoutingV1(job))) return refuse();
        const reviewed = await readReviewedDeploymentChildRoot({ authorization, envelope: execution.originalActionEnvelope,
            actionId: job.actionId, machineId: job.machineId, params: job, signal: input.context.signal,
            reviewedChild: execution.externalActionExecution.reviewedChild });
        if (!reviewed) return refuse();
        if (reviewed.actionId === 'deployments.deploy') {
            const root = DeploymentDeployActionInputV1Schema.safeParse(reviewed.input);
            await assertReviewedArchiveSource(source, root.success ? root.data : null);
        }
    }
    input.context.signal?.throwIfAborted();
    return { job, execution, placement: local ? 'local' : 'rpc' };
}
