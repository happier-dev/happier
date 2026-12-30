import { installationRecipientAnswerFixture, installationXWingFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { projectExternalActionMachineRuntimeDemandV1, readExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { selectDeploymentReviewedChildPlanV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import sodium from '@/encryption/libsodium.lib';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1, type MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import {
    bindExternalActionExecutionAuthorizationHttpPathV1,
    bindExternalActionExecutionAuthorizationVerifyHttpPathV1,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    projectExternalActionDeploymentMetadataEnvelopeEnvironmentIdV1,
    projectExternalActionDeploymentMetadataEnvelopeReceiptIdV1,
    projectExternalActionDeploymentNativeEnvelopeAdmissionV1,
    projectExternalActionDeploymentPreparationEnvelopeAdmissionV1,
    projectExternalActionPresetPreparationEnvelopeAdmissionV1,
    projectExternalActionDeploymentReadEnvelopeAdmissionV1,
    projectExternalActionContributedActionEnvelopeV1,
    projectExternalActionProjectSourceCheckoutEnvelopeIdV1,
    projectExternalActionApprovalDecisionEnvelopeAdmissionV1,
    projectExternalActionProjectSessionDefaultsEnvelopeAdmissionV1,
    projectExternalActionGitHubAppCloneEnvelopeSelectionV1,
    projectExternalActionTeamQuotaEnvelopeResourceIdV1,
    projectWorkspaceSyncAdmissionInputV1,
    deriveWorkspaceSyncRelationshipId,
    isDeploymentEnvironmentUpdateNativeAdmissionV1,
    createDeploymentCandidatePublicationV1,
    ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionExecutionAuthorizationVerifyRequestV1Schema,
    ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionResponseEnvelopeV1Schema,
    ExternalActionRequestEnvelopeSchema,
    type ExternalActionRequestEnvelope,
    type ExternalActionRequestEnvelopeV1,
    type ExternalActionTargetV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { isDeploymentChildRootActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { computeExternalActionRequestEnvelopeDigestV1, decodeExternalActionResolvedTargetV1, signExternalActionApprovalInputV1, verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { isDeploymentDatabaseStatementWriteAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { isDeploymentReadOnlyCarrierAdmissionV1, usesManagedControllerExternalActionCodecV1, openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1,
    type ExternalActionRequesterInvocationV1, type RequestedSecretAnswerV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ACTION_OPERATION_GET_ACTION_ID_V1, ACTION_OPERATION_LIST_ACTION_ID_V1, isRequesterOperationActionIdV1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { isSessionReviewEngineDiscoveryTargetV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { WorkspaceSyncRequestRowsV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { joinExternalActionInvocationContentV1, openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { Encryption } from '@/sync/encryption/encryption';
import { createMachineFixture, createMachineMetadataFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '../fixtures/machineFixtures';
import { answerOtherComputerSignInForTests } from '../fixtures/otherComputerSignIn';
import type { HomeGovernanceHarness } from './homeGovernanceHarness';
import { ActionExecuteFailureSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';

type MachineTarget = Extract<ExternalActionTargetV1, { kind: 'machine' }>;

type HomeActionBoundaryInput<T = Parameters<typeof createExternalActionAccountHttpBoundary>[0]> = T extends unknown
    ? Omit<T, 'serverUrl' | 'serverIdentityId' | 'accountId' | 'encryption'> : never;

/** Publish one installed controller and its real private requester carrier on the captured Home. */
export async function answerExternalActionAccountForHome(homes: Pick<HomeGovernanceHarness, 'answer'>,
    serverId: string, params: HomeActionBoundaryInput & Readonly<{
        /** Preparation may resolve a different controller for the admitted invocation. */
        additionalMachines?: readonly Readonly<{ machineId: string; installationId?: string }>[];
    }>) {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const { encryption } = await account.resolveAccountEncryption();
        const serverIdentityId = account.serverIdentityId;
        if (!serverIdentityId) throw new Error('Expected external Action Home identity');
        const { additionalMachines = [], ...primary } = params;
        const machines = new Map<string, ExternalActionAccountHttpBoundary['machine']>();
        const boundaries = await Promise.all([primary, ...additionalMachines.map(machine => ({ ...primary, ...machine }))]
            .map(machine => createExternalActionAccountHttpBoundary({ ...machine, readWorkspaceSyncSource: id => machines.get(id),
                serverUrl: account.endpointUrl,
                serverIdentityId, accountId: account.accountId, ...(encryption ? { encryption } : {}) })));
        for (const boundary of boundaries) {
            machines.set(boundary.machine.id, boundary.machine);
            const machinePath = `/v1/machines/${encodeURIComponent(boundary.machine.id)}`;
            for (const path of [machinePath, `${machinePath}/access`]) homes.answer(serverId, `GET ${path}`, { select: async (_body, request) => {
                const response = await boundary.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected external Action Machine HTTP boundary');
                return { status: response.status, body: await response.json() };
            } });
        }
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async (body, request) => ({
            body: await createMachineReadBatchResponseFixture(body,
                id => boundaries.find(boundary => boundary.machine.id === id)?.projectMachineRow(request.init) ?? null).json(),
        }) });
        for (const path of [`POST ${bindExternalActionExecutionAuthorizationHttpPathV1(params.actionId)}`,
            `POST ${bindExternalActionExecutionAuthorizationVerifyHttpPathV1(params.actionId)}`, `POST /v1/actions/${params.actionId}`]) {
            homes.answer(serverId, path, { select: async (body, request) => {
                const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
                const signedTarget = new Headers(request.init?.headers).get(EXTERNAL_ACTION_RESOLVED_TARGET_HEADER);
                const target = path === `POST ${bindExternalActionExecutionAuthorizationVerifyHttpPathV1(params.actionId)}`
                    ? signedTarget ? decodeExternalActionResolvedTargetV1(signedTarget) : null
                    : ExternalActionRequestEnvelopeSchema.parse(authorized.success ? authorized.data.envelope : body).target;
                const machineId = target?.kind === 'machine' ? target.machineId
                    : target?.kind === 'session' && target.sessionId === params.sessionId && authorized.success ? authorized.data.machineId : null;
                const boundary = machineId ? boundaries.find(entry => entry.machine.id === machineId) : null;
                if (!boundary) throw new Error('Unexpected external Action Home fixture target');
                const response = await boundary.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected external Action HTTP boundary');
                return { status: response.status, body: await response.json() };
            } });
        }
        return boundaries[0]!;
    } finally { account.dispose(); }
}

/** One current Account's external issuer and Machine HTTP responses.
 * Account capture, custody admission, authorization binding and requester-box crypto stay real.
 */
export type ExternalActionAccountHttpBoundary = Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>;

export async function createExternalActionAccountHttpBoundary(params: Readonly<{
    serverUrl: string;
    serverIdentityId: string;
    accountId: string;
    custodian?: Readonly<{ accountId: string; displayName: string }>;
    sharedMachineRole?: MachineAccessRoleV1;
    accessClass?: 'full' | 'restricted';
    /** Home's answer for a requester whose Sessions this Machine runs without their sign-in. */
    sessionStart?: 'scoped';
    machineId: string;
    machine?: Parameters<typeof createMachineFixture>[0];
    sessionId?: string;
    installationId?: string;
    readWorkspaceSyncSource?: (machineId: string) => ReturnType<typeof createPlainMachineRowFixture> | undefined;
    actionId: ActionId;
    tokenEpoch: number;
    /** Home admitted this acquisition under the Team Preset's delegation. */
    managedAcquireDelegation?: true;
    /** The exact Managed Computer whose creator may read its operations. */
    managedOperationResourceId?: string;
    /** Home's admitted Source fact for native candidate publication. */
    deploymentSource?: Readonly<{ id: string; revision: number }>;
    /** Real encrypted Account codec; plaintext Accounts never acquire key material. */
    encryption?: Pick<Encryption, 'openEncryption' | 'getContentPrivateKey'>;
    /** A dispatched Action refusal is an HTTP execution envelope, not a transport rejection. */
    failure?: (result: unknown) => Readonly<{ errorCode: string; error: string; details?: unknown;
        effectAttempted?: boolean; failureCause?: unknown }> | null;
} & (
    | {
        requesterInvocation?: 'required';
        execute(input: unknown, context: Readonly<{
            target: MachineTarget;
            invocation: ExternalActionRequesterInvocationV1;
            /** The actual Home-issued root, consumed by the receiving Protocol executor. */
            authorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>;
            envelope: ExternalActionRequestEnvelope;
            requesterAccountContext: NonNullable<ReturnType<typeof openExternalActionRequesterAccountContextV1>>;
            runSignIns?: import('@happier-dev/protocol/workflows/workflowRunSignInsV1').WorkflowRunSignInsV1;
            pluginInvocation?: ExternalActionRequestEnvelopeV1['pluginInvocation'];
            requestId?: string;
            /** Actual network headers, for policy assertions at the HTTP boundary. */
            requestHeaders: Headers;
            signal?: AbortSignal | null;
        }>): Promise<unknown> | unknown;
    }
    | {
        /** Ordinary shared-Machine Actions transfer credentials without a plugin invocation. */
        requesterInvocation: 'credentials';
        execute(input: unknown, context: Readonly<{
            target: MachineTarget;
            envelope: ExternalActionRequestEnvelope;
            requesterAccountContext: NonNullable<ReturnType<typeof openExternalActionRequesterAccountContextV1>>;
            secretAnswer?: RequestedSecretAnswerV1;
            requestId?: string;
            /** Actual network headers, for policy assertions at the HTTP boundary. */
            requestHeaders: Headers;
            signal?: AbortSignal | null;
        }>): Promise<unknown> | unknown;
    }
    | {
        /**
         * Native setup carries the person's private invocation only with a present-user confirmation to send;
         * an unconfirmed press reaches the receiver without one.
         */
        requesterInvocation: 'optional';
        execute(input: unknown, context: Readonly<{
            target: MachineTarget;
            invocation?: ExternalActionRequesterInvocationV1;
            /** The same verified Home binding exposed by the required-invocation boundary. */
            authorization?: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>;
            /** The rows of the one Sync link the request names, brought by an encrypted person's own device. */
            workspaceSyncRows?: WorkspaceSyncRequestRowsV1;
            resourceContinuation?: ExternalActionRequestEnvelopeV1['resourceContinuation'];
            envelope: ExternalActionRequestEnvelope;
            requestId?: string;
            /** Actual network headers, for policy assertions at the HTTP boundary. */
            requestHeaders: Headers;
            signal?: AbortSignal | null;
        }>): Promise<unknown> | unknown;
    }
    | {
        /** Own Account Actions do not transfer private requester credentials. */
        requesterInvocation: 'none';
        execute(input: unknown, context: Readonly<{
            target: MachineTarget;
            requestId?: string;
            /** Actual network headers, for policy assertions at the HTTP boundary. */
            requestHeaders: Headers;
            signal?: AbortSignal | null;
        }>): Promise<unknown> | unknown;
    }
)>) {
    await sodium.ready;
    const installation = readFixtureInstallationKeyPair();
    const projection = createMachineFixture({ ...params.machine, id: params.machineId, activeAt: Date.now(),
        metadata: createMachineMetadataFixture({ ...params.machine?.metadata,
            installationPublicKey: encodeBase64(installation.publicKey, 'base64url') }),
        ...(params.accessClass ? { accessClass: params.accessClass } : {}),
        installationId: params.installationId, installationPublicKey: encodeBase64(installation.publicKey, 'base64') });
    const codec = params.encryption ? await params.encryption.openEncryption(null) : null;
    const machine = {
        ...createPlainMachineRowFixture({ id: params.machineId, accountId: params.accountId, machine: projection }),
        ...(codec ? {
            metadata: encodeBase64((await codec.encrypt([projection.metadata]))[0]!, 'base64'),
            dataEncryptionKey: null,
            access: { custodian: { accountId: params.accountId, displayName: 'Test Account' },
                role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const },
        } : {}),
        ...(params.custodian ? { access: { custodian: params.custodian, role: params.sharedMachineRole ?? 'use',
            resourceMode: codec ? 'e2ee' as const : 'plain' as const, accessState: 'ready' as const,
            ...(params.sessionStart ? { sessionStart: params.sessionStart } : {}) } } : {}),
    };
    const encryptedFullGuest = params.encryption !== undefined && params.custodian !== undefined
        && params.custodian.accountId !== params.accountId && params.accessClass === 'full';
    const encryptedForeignWorkflow = encryptedFullGuest && params.actionId === 'workflow.run.start';
    const encryptedForeignRun = encryptedFullGuest && params.actionId === 'execution.run.start' && params.sessionId !== undefined;
    const roots = new Map<string, ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>>();
    const projectMachineRow = (init?: RequestInit) =>
        !params.custodian && params.accessClass === undefined
        && new Headers(init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) === '1'
            ? { ...machine, accessClass: 'full' as const }
            : machine;
    return {
        machine,
        projectMachineRow,
        machineProjection: projection,
        installationPrivateKey: installation.privateKey,
        signApprovalInput: (input: Omit<Parameters<typeof signExternalActionApprovalInputV1>[0], 'privateKey'>) =>
            signExternalActionApprovalInputV1({ ...input, privateKey: installation.privateKey }),
        async handle(url: URL, init?: RequestInit): Promise<Response | null> {
            if (url.origin !== new URL(params.serverUrl).origin) return null;
            const otherComputerSignIn = answerOtherComputerSignInForTests(url, init, params.accountId);
            if (otherComputerSignIn) return otherComputerSignIn;
            if (url.pathname === '/v1/machines') return Response.json([projectMachineRow(init)]);
            if (url.pathname === `/v1/machines/${encodeURIComponent(machine.id)}` && (init?.method ?? 'GET') === 'GET') {
                return Response.json({ machine: projectMachineRow(init) });
            }
            // The App reads whose Machine this is before it reviews a start there.
            if (url.pathname === `/v1/machines/${encodeURIComponent(machine.id)}/access` && (init?.method ?? 'GET') === 'GET') {
                const { access } = projectMachineRow(init);
                return access ? Response.json({ machineId: machine.id, custodian: access.custodian, access, canManage: access.role === 'manage',
                    grants: [], ownDirectGrant: false, ownAccessSources: [] }) : Response.json({ error: 'not_found' }, { status: 404 });
            }
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                id => id === machine.id ? projectMachineRow(init) : null);
            const verifyPath = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(params.actionId);
            if (url.pathname === verifyPath && init?.method === 'POST') {
                const body: unknown = JSON.parse(String(init.body));
                ExternalActionExecutionAuthorizationVerifyRequestV1Schema.parse(body);
                const headers = new Headers(init.headers);
                const token = headers.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER);
                const root = token ? roots.get(token) : undefined;
                const signature = headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER);
                const effectActionId = headers.get(EXTERNAL_ACTION_EFFECT_ACTION_HEADER);
                const encodedTarget = headers.get(EXTERNAL_ACTION_RESOLVED_TARGET_HEADER);
                const target = encodedTarget ? decodeExternalActionResolvedTargetV1(encodedTarget) : null;
                if (!root || !signature || !effectActionId || !target || !machine.installationId
                    || !verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId, target,
                        installationId: machine.installationId, requestId: root.binding.requestId,
                        method: 'POST', path: verifyPath, body, publicKey: installation.publicKey, signature })) {
                    return Response.json({ error: 'action_forbidden' }, { status: 403 });
                }
                return Response.json({ ok: true });
            }
            const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(params.actionId);
            if (url.pathname !== mintPath && url.pathname !== `/v1/actions/${params.actionId}`) return null;
            const body: unknown = JSON.parse(String(init?.body));
            const wrapped = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            const request = wrapped.success ? wrapped.data : null;
            const envelope = request?.envelope ?? ExternalActionRequestEnvelopeSchema.parse(body);
            const requesterOperationRead = envelope.v === 2 && envelope.requesterOperationRead
                && isRequesterOperationActionIdV1(params.actionId);
            const managedAdmission = envelope.v === 2 ? envelope.managedAdmission : undefined;
            const managedOperation = params.managedOperationResourceId !== undefined
                && (managedAdmission?.actionId === ACTION_OPERATION_LIST_ACTION_ID_V1
                    || managedAdmission?.actionId === ACTION_OPERATION_GET_ACTION_ID_V1)
                && managedAdmission.actionId === params.actionId
                && managedAdmission.input.homeId === params.serverIdentityId
                && managedAdmission.input.managedId === params.managedOperationResourceId ? managedAdmission : undefined;
            if (params.managedOperationResourceId !== undefined && !managedOperation) {
                return Response.json({ error: 'action_forbidden' }, { status: 403 });
            }
            const deploymentAdmission = projectExternalActionDeploymentReadEnvelopeAdmissionV1({ actionId: params.actionId, envelope });
            const plainDeploymentTransport = envelope.v === 2 && !params.encryption
                && (isDeploymentReadOnlyCarrierAdmissionV1(deploymentAdmission)
                    || isDeploymentDatabaseStatementWriteAdmissionV1(deploymentAdmission));
            const plainSessionReviewTransport = envelope.v === 2 && !params.encryption && params.custodian !== undefined
                && envelope.target !== undefined && isSessionReviewEngineDiscoveryTargetV1(params.actionId, envelope.target);
            // These requests can seal to the installation on either Account mode.
            if ((envelope.v === 2) !== Boolean(params.encryption || requesterOperationRead || managedOperation || plainDeploymentTransport
                || plainSessionReviewTransport || params.managedAcquireDelegation)) throw new Error('Unexpected external Action fixture Account mode');
            const target = envelope.target;
            if (!target || (request && request.machineId !== machine.id) || (target.kind === 'session'
                ? !request || target.sessionId !== params.sessionId
                : target.kind !== 'machine' || target.machineId !== machine.id)) throw new Error('Unexpected external Action fixture target');
            const machineTarget: MachineTarget = target.kind === 'machine' ? target : { kind: 'machine', machineId: machine.id };
            if (url.pathname === mintPath) {
                if (!request) throw new Error('Expected an external Action authorization request');
                const admittedEnvelope = { actionId: params.actionId, machineId: machine.id, envelope };
                const native = projectExternalActionDeploymentNativeEnvelopeAdmissionV1(admittedEnvelope);
                const deploymentPreparationAdmission = projectExternalActionDeploymentPreparationEnvelopeAdmissionV1(admittedEnvelope);
                const presetPreparationAdmission = projectExternalActionPresetPreparationEnvelopeAdmissionV1(admittedEnvelope);
                const deploymentReadAdmission = projectExternalActionDeploymentReadEnvelopeAdmissionV1(admittedEnvelope);
                const contributedAction = projectExternalActionContributedActionEnvelopeV1(admittedEnvelope);
                // The receiving Home binds each operand the envelope's input names, by the same projections the Account's check reads.
                const projectSourceCheckoutId = projectExternalActionProjectSourceCheckoutEnvelopeIdV1(admittedEnvelope);
                const approvalDecisionAdmission = projectExternalActionApprovalDecisionEnvelopeAdmissionV1({ actionId: params.actionId, envelope });
                const projectSessionDefaultsAdmission = projectExternalActionProjectSessionDefaultsEnvelopeAdmissionV1(admittedEnvelope);
                const gitHubAppCloneSelection = projectExternalActionGitHubAppCloneEnvelopeSelectionV1(admittedEnvelope);
                const teamCredentialResourceId = projectExternalActionTeamQuotaEnvelopeResourceIdV1(admittedEnvelope);
                const deploymentChildRoot = isDeploymentChildRootActionIdV1(params.actionId, deploymentPreparationAdmission);
                const deploymentReviewedChildPlan = selectDeploymentReviewedChildPlanV1({ actionId: params.actionId,
                    deploymentPreparationAdmission, deploymentReadAdmission });
                const deploymentNativeAdmission = native && ('kind' in native || isDeploymentEnvironmentUpdateNativeAdmissionV1(native))
                    ? native : undefined;
                const environmentId = projectExternalActionDeploymentMetadataEnvelopeEnvironmentIdV1(admittedEnvelope)
                    ?? native?.environmentId;
                const deploymentObservationReceiptId = projectExternalActionDeploymentMetadataEnvelopeReceiptIdV1(admittedEnvelope);
                const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(envelope);
                const machineRuntimeDemand = readExternalActionMachineRuntimeDemandV1(params.actionId, envelope);
                const sync = envelope.v === 1 ? projectWorkspaceSyncAdmissionInputV1(params.actionId, envelope.input)
                    : envelope.workspaceSyncAdmission;
                const source = !sync ? undefined : sync.sourceMachineId === machine.id
                    ? machine : params.readWorkspaceSyncSource?.(sync.sourceMachineId);
                const workspaceSyncAdmission = sync && source?.installationId ? {
                    relationshipId: sync.relationshipId ?? deriveWorkspaceSyncRelationshipId(envelope.requestId!),
                    sourceWorkspaceRefId: sync.sourceWorkspaceRefId,
                    source: { actorAccountId: params.accountId, custodianAccountId: source.access.custodian.accountId,
                        machineId: source.id, installationId: source.installationId, role: source.access.role,
                        encryptionMode: source.access.resourceMode },
                } : undefined;
                const originalPublication = request.deploymentReview
                    ? roots.get(request.deploymentReview.originalAuthorizationToken)?.binding.deploymentCandidatePublication : undefined;
                if (request.deploymentReview && originalPublication?.contentArtifactId !== request.deploymentReview.candidate.contentArtifactId) {
                    return Response.json({ error: 'credential_scope_denied' }, { status: 403 });
                }
                const deploymentCandidatePublication = request.deploymentReview && originalPublication
                    ? { ...originalPublication, reviewed: request.deploymentReview.candidate }
                    : params.deploymentSource && native && (!deploymentNativeAdmission || ('kind' in deploymentNativeAdmission && deploymentNativeAdmission.kind === 'promote'))
                    ? createDeploymentCandidatePublicationV1({ ...params, requestId: envelope.requestId!, requestEnvelopeDigest,
                        environmentId: native.environmentId, source: params.deploymentSource }) : undefined;
                // As Home does, every root for another person's Restricted Machine carries the restricted custody class.
                const restrictedForeignCustody = params.accessClass === 'restricted'
                    && params.custodian !== undefined && params.custodian.accountId !== params.accountId;
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1, token: `test-external-action-authorization:${envelope.requestId}`,
                    binding: {
                        accountId: params.accountId, authentication: { kind: 'account', tokenEpoch: params.tokenEpoch },
                        serverIdentityId: params.serverIdentityId, machineId: machine.id,
                        custodianAccountId: params.custodian?.accountId ?? params.accountId, installationId: machine.installationId,
                        accountEncryptionMode: params.encryption ? 'e2ee' : 'plain', actionId: params.actionId,
                        ...(contributedAction ? { contributedActionId: formatQualifiedPluginActionId(contributedAction) } : {}),
                        requestId: envelope.requestId, target,
                        ...(params.managedAcquireDelegation ? { managedAcquireDelegation: true as const } : {}),
                        ...(requesterOperationRead ? { requesterOperationRead: true } : {}),
                        ...(managedOperation ? { managedAdmission: managedOperation } : {}),
                        ...(machineRuntimeDemand ? { machineRuntimeDemand } : {}),
                        ...(workspaceSyncAdmission ? { workspaceSyncAdmission } : {}),
                        ...(projectSourceCheckoutId !== undefined ? { projectSourceCheckoutId } : {}),
                        ...(approvalDecisionAdmission !== undefined ? { approvalDecisionAdmission } : {}),
                        ...(projectSessionDefaultsAdmission !== undefined ? { projectSessionDefaultsAdmission } : {}),
                        ...(gitHubAppCloneSelection !== undefined ? { gitHubAppCloneSelection } : {}),
                        ...(teamCredentialResourceId !== undefined ? { teamCredentialResourceId } : {}),
                        ...(environmentId !== undefined ? { environmentId } : {}),
                        ...(deploymentObservationReceiptId !== undefined ? { deploymentObservationReceiptId } : {}),
                        ...(deploymentChildRoot ? { deploymentChildRoot: true } : {}),
                        ...(deploymentReviewedChildPlan ? { deploymentReviewedChildPlan } : {}),
                        ...(deploymentNativeAdmission ? { deploymentNativeAdmission } : {}),
                        ...(deploymentPreparationAdmission ? { deploymentPreparationAdmission } : {}),
                        ...(presetPreparationAdmission ? { presetPreparationAdmission } : {}),
                        ...(deploymentReadAdmission ? { deploymentReadAdmission } : {}),
                        ...(deploymentCandidatePublication ? { deploymentCandidatePublication } : {}),
                        ...(params.custodian && plainSessionReviewTransport ? { admittedMachineRole: machine.access.role } : {}),
                        ...(restrictedForeignCustody ? { restrictedTarget: true as const } : {}),
                        ...(encryptedForeignWorkflow || encryptedForeignRun ? { fullRequesterStart: true as const } : {}),
                        ...(encryptedForeignWorkflow ? { workflowRequesterConfirmation: request.workflowRequesterConfirmation } : {}),
                        requestEnvelopeDigest,
                    },
                    installationRecipient: { ...installationRecipientAnswerFixture({ publicKey: installation.publicKey, secretKey: installation.privateKey },
                        machine.installationId!), ...(encryptedForeignWorkflow || encryptedForeignRun ? { accessClass: 'full' as const } : {}) },
                });
                roots.set(authorization.token, authorization);
                return Response.json(authorization);
            }
            if (request && request.executionAuthorization?.binding.requestEnvelopeDigest
                !== computeExternalActionRequestEnvelopeDigestV1(envelope)) throw new Error('Invalid external Action request binding');
            const binding = { serverIdentityId: params.serverIdentityId, accountId: params.accountId,
                authentication: { kind: 'account' as const, tokenEpoch: params.tokenEpoch },
                actionId: params.actionId, target };
            // Another person's computer opens these requests with its own key only, e.g. a change to a Sync link.
            const usesControllerCodec = requesterOperationRead || ((params.encryption !== undefined || managedOperation || plainDeploymentTransport || plainSessionReviewTransport || params.managedAcquireDelegation)
                && request?.executionAuthorization !== undefined
                && !request.executionAuthorization.invocationTransportKey && usesManagedControllerExternalActionCodecV1(request.executionAuthorization.binding));
            const controllerCodec = usesControllerCodec
                ? openManagedControllerActionCodecV1({ authorization: request?.executionAuthorization,
                    machineId: machine.id, installationId: machine.installationId!, serverIdentityId: params.serverIdentityId,
                    installationXWing: installationXWingFixture(installation.privateKey), includeInvocation: true })
                : null;
            const material = usesControllerCodec ? controllerCodec?.material
                // An encrypted guest seals its request under a one-request key only this installation can open.
                : request?.executionAuthorization?.invocationTransportKey ? openExternalActionInvocationTransportKeyV1({
                    authorization: request.executionAuthorization, machineId: machine.id, installationId: machine.installationId!,
                    serverIdentityId: params.serverIdentityId, installationXWing: installationXWingFixture(installation.privateKey) })
                : params.encryption ? { type: 'dataKey' as const, machineKey: params.encryption.getContentPrivateKey() } : null;
            const openedRequest = envelope.v === 2 && material
                ? openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: { ...binding, requestId: envelope.requestId }, material }) : null;
            const input = envelope.v === 1 ? envelope.input : openedRequest?.input;
            if (input === undefined) throw new Error('Invalid encrypted external Action fixture request');
            const resourceContinuation = envelope.v === 1 ? envelope.resourceContinuation : openedRequest?.resourceContinuation;
            const requestHeaders = new Headers(init?.headers);
            let result: unknown;
            if (params.requesterInvocation === 'optional' && usesControllerCodec) {
                if (!controllerCodec || !request?.executionAuthorization) throw new Error('Invalid requester operation carrier');
                result = await params.execute(input, { target: machineTarget, invocation: controllerCodec.invocation,
                    ...(controllerCodec.workspaceSyncRows ? { workspaceSyncRows: controllerCodec.workspaceSyncRows } : {}),
                    authorization: request.executionAuthorization, envelope, resourceContinuation, requestId: envelope.requestId,
                    signal: init?.signal, requestHeaders });
            } else if (params.requesterInvocation === 'optional' && !request?.executionAuthorization?.requesterAccountContext) {
                result = await params.execute(input, { target: machineTarget, envelope, resourceContinuation, requestId: envelope.requestId,
                    authorization: request?.executionAuthorization, signal: init?.signal, requestHeaders });
            } else if (params.requesterInvocation === 'none') {
                if (!requesterOperationRead && request?.executionAuthorization?.requesterAccountContext) {
                    throw new Error('Unexpected private requester Account carrier');
                }
                result = await params.execute(input, { target: machineTarget, requestId: envelope.requestId, signal: init?.signal, requestHeaders });
            } else {
                if (!request?.executionAuthorization) throw new Error('Expected an authorized private requester Account carrier');
                const opened = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: machine.id, installationId: machine.installationId!,
                    serverIdentityId: params.serverIdentityId, installationXWing: installationXWingFixture(installation.privateKey), includeInvocation: true });
                if (!opened) throw new Error('Invalid private requester Account carrier');
                const invocation = opened.invocation && openedRequest?.invocationContent
                    ? joinExternalActionInvocationContentV1(opened.invocation, openedRequest.invocationContent) : opened.invocation;
                if (params.requesterInvocation === 'optional') {
                    if (!invocation) throw new Error('Missing private requester invocation');
                    result = await params.execute(input, { target: machineTarget, invocation,
                        authorization: request.executionAuthorization, envelope, resourceContinuation,
                        requestId: envelope.requestId, signal: init?.signal, requestHeaders });
                } else if (params.requesterInvocation === 'credentials') result = await params.execute(input, {
                    target: machineTarget, envelope, requesterAccountContext: opened.credentials, requestId: envelope.requestId, signal: init?.signal, requestHeaders,
                    ...(opened.secretAnswer ? { secretAnswer: opened.secretAnswer } : {}),
                });
                else {
                    if (!invocation) throw new Error('Missing private requester invocation');
                    result = await params.execute(input, { target: machineTarget, invocation,
                    authorization: request.executionAuthorization, envelope, requesterAccountContext: opened.credentials,
                    runSignIns: opened.runSignIns,
                    ...(envelope.pluginInvocation ? { pluginInvocation: envelope.pluginInvocation } : {}),
                    requestId: envelope.requestId, signal: init?.signal, requestHeaders });
                }
            }
            const failure = params.failure?.(result);
            const execution = failure ? { ok: false as const, ...failure } : { ok: true as const, result };
            if (envelope.v === 2 && material) return Response.json(prepareExternalActionResponseV2({
                binding: { ...binding, requestId: envelope.requestId }, request: envelope, material, executedMachineId: machine.id, execution,
                randomBytes: getRandomBytes,
            }).response);
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, requestId: envelope.requestId, actionId: params.actionId,
                execution,
            }));
        },
    };
}

/**
 * Served Homes' relay for own-Machine Actions that carry a requester invocation (terminal open/restart/
 * close/list since 297471a2e97): the real mint + execute HTTP boundary per Home × Machine × Action, whose
 * receiver forwards the opened input to the test's own daemon boundary. Machine rows must carry
 * `installationPublicKey` from `servedMachineActionRelayInstallationPublicKey()`.
 */
export async function createServedMachineActionRelay(params: Readonly<{
    homes: readonly Readonly<{ serverId: string; serverUrl: string; serverIdentityId: string; accountId: string;
        /** The epoch in the Account's sign-in, when it isn't the first one. */
        tokenEpoch?: number;
        /** The Account's real codec; an encrypted Account's requests can't be read without it. */
        encryption?: Pick<Encryption, 'openEncryption' | 'getContentPrivateKey'>;
    }>[];
    machineIds: readonly string[];
    actionIds: readonly ActionId[];
    /** Own-Machine Actions the incumbent transport relays without a private requester carrier (for example `browser.view.open`). */
    requesterInvocation?: 'none';
    execute: (actionId: ActionId, input: unknown, target: Readonly<{ serverId: string; machineId: string; accountId: string;
        /** Who asked, as the receiving computer opens it. */
        invocation?: ExternalActionRequesterInvocationV1 }>) => unknown;
}>) {
    const boundaries = new Map<string, ExternalActionAccountHttpBoundary>();
    await Promise.all(params.homes.flatMap(home => params.machineIds.flatMap(machineId => params.actionIds.map(async actionId => {
        const relayed = {
            serverUrl: home.serverUrl, serverIdentityId: home.serverIdentityId, accountId: home.accountId, machineId, actionId,
            tokenEpoch: home.tokenEpoch ?? 0, ...(home.encryption ? { encryption: home.encryption } : {}),
            // The receiving daemon reports its RPC failure as the Action's execution failure.
            execute: async (input: unknown, opened: Readonly<{ target: MachineTarget; invocation?: ExternalActionRequesterInvocationV1 }>) => {
                try { return await params.execute(actionId, input, { serverId: home.serverId, machineId, accountId: home.accountId,
                    ...(opened.invocation ? { invocation: opened.invocation } : {}) }); }
                catch (error) { return { [relayedFailure]: { errorCode: readRpcErrorCode(error) ?? 'action_failed',
                    error: error instanceof Error ? error.message : 'action_failed',
                    ...(error instanceof Error && 'failureCause' in error ? { failureCause: error.failureCause } : {}),
                    ...(error instanceof Error && 'details' in error ? { details: error.details } : {}) } }; }
            },
            failure: (result: unknown) => result && typeof result === 'object' && relayedFailure in result
                ? (result as { [relayedFailure]: { errorCode: string; error: string; failureCause?: unknown; details?: unknown } })[relayedFailure] : null };
        boundaries.set(`${new URL(home.serverUrl).origin}|${actionId}|${machineId}`, await createExternalActionAccountHttpBoundary(
            params.requesterInvocation === 'none' ? { ...relayed, requesterInvocation: 'none' } : relayed));
    }))));
    return {
        async handle(request: Readonly<{ url: URL; method: string; headers: Headers; body: unknown }>): Promise<Response | null> {
            const actionId = /^\/v1\/actions\/([^/]+)(?:\/execution-authorization)?$/.exec(request.url.pathname)?.[1];
            const body = request.body && typeof request.body === 'object' ? request.body as Record<string, unknown> : null;
            const target = body?.envelope && typeof body.envelope === 'object' ? (body.envelope as Record<string, unknown>).target : body?.target;
            const machineId = typeof body?.machineId === 'string' ? body.machineId
                : target && typeof target === 'object' ? (target as Record<string, unknown>).machineId : undefined;
            const boundary = actionId && typeof machineId === 'string'
                ? boundaries.get(`${request.url.origin}|${actionId}|${machineId}`) : undefined;
            return boundary ? boundary.handle(request.url, { method: request.method, headers: request.headers, body: JSON.stringify(request.body) }) : null;
        },
    };
}

const relayedFailure = Symbol('relayedFailure');

const TERMINAL_RELAY_RPC_METHODS = {
    'machines.terminal.open': RPC_METHODS.DAEMON_TERMINAL_ENSURE,
    'machines.terminal.restart': RPC_METHODS.DAEMON_TERMINAL_RESTART,
    'machines.terminal.close': RPC_METHODS.DAEMON_TERMINAL_CLOSE,
    'machines.terminal.list': RPC_METHODS.DAEMON_TERMINAL_LIST,
} as const;

/** Own-Machine terminal lifecycle Actions relayed to the test's daemon Machine RPC boundary, as the installed daemon executes them. */
export function createServedTerminalActionRelay(params: Readonly<{
    homes: Parameters<typeof createServedMachineActionRelay>[0]['homes'];
    machineIds: readonly string[];
    machineRpc: (request: Readonly<{ machineId: string; serverId: string; accountId: string; method: string; payload: unknown }>) => unknown;
}>) {
    return createServedMachineActionRelay({ homes: params.homes, machineIds: params.machineIds,
        actionIds: Object.keys(TERMINAL_RELAY_RPC_METHODS) as ActionId[],
        execute: (actionId, input, target) => {
            const { serverId: _serverId, machineId: _machineId, ...payload } = input as Record<string, unknown>;
            return params.machineRpc({ ...target, method: TERMINAL_RELAY_RPC_METHODS[actionId as keyof typeof TERMINAL_RELAY_RPC_METHODS], payload });
        } });
}

/**
 * One own-Machine Action whose receiver is the real Protocol executor, as the installed daemon hosts it. The daemon has
 * no presenter: a person's unconfirmed press comes back as the executor's own `action_interactive_review_required` with
 * its carried review, and only the confirmed replay reaches the executor's deps. Only the network transport and those
 * deps (the daemon's native operations) are the test's.
 */
export async function createReceivingExecutorMachineActionBoundary(params: Readonly<{
    serverId: string;
    serverUrl: string;
    serverIdentityId: string;
    accountId: string;
    machineId: string;
    installationId?: string;
    actionId: ActionId;
    receiver: Readonly<{ execute(actionId: ActionId, input: unknown, context: ActionExecutorContext): Promise<ActionExecuteResult> }>;
}>) {
    const boundary: ExternalActionAccountHttpBoundary = await createExternalActionAccountHttpBoundary({
        serverUrl: params.serverUrl, serverIdentityId: params.serverIdentityId, accountId: params.accountId,
        machineId: params.machineId, actionId: params.actionId, tokenEpoch: 0, requesterInvocation: 'optional',
        ...(params.installationId ? { installationId: params.installationId } : {}),
        failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
        async execute(input, transport) {
            const { authorization } = transport;
            if (!authorization || !('authentication' in authorization.binding)) throw new Error('Expected Home Account admission');
            // This file stays free of App imports that load the Store: a suite's own dialog and text mocks are read when
            // those modules first load, and a static import here would load them before the suite has set its mocks.
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const { resolveActionsSettingsV1FromState } = await import('@/sync/domains/settings/actionsSettings');
            const account = await captureLazyActionAccountContext(params.serverId);
            try {
                const result = await params.receiver.execute(params.actionId, input, {
                    surface: 'ui', authority: resolveInvocationAuthority({ credential: authorization.binding.authentication.kind,
                        surface: 'ui', actionId: params.actionId }),
                    ...(transport.invocation ? { actionCaller: transport.invocation.caller,
                        presentUserConfirmation: transport.invocation.presentUserConfirmation } : {}),
                    actionsSettings: resolveActionsSettingsV1FromState({ settings: await account.readSettings() }),
                    interactivePresentation: 'unavailable',
                    serverId: params.serverId, serverIdentityId: params.serverIdentityId, runtimeAccountId: params.accountId,
                    ...(transport.requestId ? { actionRequestId: transport.requestId } : {}),
                    externalActionTarget: transport.target, externalActionExecutionAuthorization: authorization,
                    originalActionEnvelope: transport.envelope,
                    signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1 }) =>
                        boundary.signApprovalInput({ authorizationToken: authorization.token, actionId, input, target,
                            ...(requesterConfirmation ? { requesterConfirmation } : {}), ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}) }),
                });
                return result.ok ? result.result : result;
            } finally { account.dispose(); }
        },
    });
    return boundary;
}

/** The deterministic installation key every `createExternalActionAccountHttpBoundary` Machine publishes. */
export async function servedMachineActionRelayInstallationPublicKey(): Promise<string> {
    await sodium.ready;
    return encodeBase64(readFixtureInstallationKeyPair().publicKey, 'base64');
}

/** The same installation's keys, as a Home names them beside an authorization. */
export function servedMachineActionRelayInstallationRecipient(installationId: string) {
    const { publicKey, privateKey } = readFixtureInstallationKeyPair();
    return installationRecipientAnswerFixture({ publicKey, secretKey: privateKey }, installationId);
}

function readFixtureInstallationKeyPair() {
    return sodium.crypto_sign_seed_keypair(new Uint8Array(32).fill(27));
}
