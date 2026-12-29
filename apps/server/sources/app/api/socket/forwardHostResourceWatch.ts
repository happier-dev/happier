import type { Socket } from 'socket.io';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { DATABASE_DESCRIBE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { isExactDeploymentBuildLogCarrierAdmissionV1, isSelectedDeploymentDatabaseReadV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginUiMachineServiceReadReferenceV1Schema } from '@happier-dev/protocol/daemon/machineServiceLogsResource';
import { resolvePluginUiHostReadActionIdV1 } from '@happier-dev/protocol/plugins/ui/subscriptions';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { auth } from '@/app/auth/auth';
import { projectExternalActionBoundPrincipal, resolveExternalActionExecutionMachineAdmissionInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { readAdmittedExternalActionHandoffMachineInTx } from '@/app/auth/externalActionHandoffAdmission';
import { readCurrentDeploymentRootEnvironmentAdmissionInTx } from '@/app/deployments/deploymentRootEnvironmentAdmission';
import { readActiveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { inReadSnapshot } from '@/storage/inTx';
import { readCurrentSocketCredential } from './socketCredentialCurrentness';
import type { ExternalActionDaemonDispatcher } from './externalActionDispatcher';
import { isSharedMachineServiceWatchRoot, readSharedBuildLogWatchEnvironmentId, type createMachineServiceWatchAccess } from './machineServiceWatchAccess';

type Continuation = NonNullable<NonNullable<Parameters<ExternalActionDaemonDispatcher>[1]>['continuation']>;
const refused = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });

const nativeResourceActionIds = new Set<string>(PluginUiMachineServiceReadReferenceV1Schema.def.options
    .map(schema => schema.shape.hostRead.def.values[0]!)
    .map(resolvePluginUiHostReadActionIdV1));

/** The mint admitted the Action. Bind that proof to this Account's live socket and exact watch receiver. */
export async function forwardHostResourceWatch(input: Readonly<{
    actorAccountId: string;
    socket: Socket;
    machineId: string;
    request: unknown;
    forward: ExternalActionDaemonDispatcher;
    continuation: Continuation;
    handoffRecap?: true;
    onCollectionSelected?(retainApproval: boolean): void;
    sharedServiceWatchAccess?: ReturnType<typeof createMachineServiceWatchAccess>['open'];
    cancel?: () => void;
}>) {
    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(input.request);
    if (!parsed.success || input.socket.data.clientType !== 'user-scoped') return refused(RPC_ERROR_CODES.FORBIDDEN);
    const { executionAuthorization, envelope, machineId } = parsed.data;
    if (!executionAuthorization || machineId !== input.machineId) return refused(RPC_ERROR_CODES.FORBIDDEN);
    const credential = await readCurrentSocketCredential(input.actorAccountId, input.socket);
    if (credential?.authTokenKind !== 'account' || credential.authority === 'session_runtime') {
        return refused(RPC_ERROR_CODES.FORBIDDEN);
    }
    const { authority } = credential;
    if (input.handoffRecap) {
        const { isPluginCollectionActionContinuation, readPluginCollectionActionRelay } = await import('../routes/actions/registerExternalActionRoutes');
        const actionId = executionAuthorization.binding.actionId;
        if (isPluginCollectionActionContinuation(actionId)) {
            const admitted = await readPluginCollectionActionRelay(credential, actionId, parsed.data);
            if (admitted.kind === 'refused') return { ...refused(admitted.refusalCode),
                ...(admitted.failureCause ? { failureCause: admitted.failureCause } : {}),
                ...(admitted.details === undefined ? {} : { details: admitted.details }) };
            if (input.continuation.cancellation.signal.aborted) return refused(RPC_ERROR_CODES.FORBIDDEN);
            const { cancellation } = input.continuation;
            const result = await input.forward({
                actionId, envelope, executionAuthorization: admitted.authorization, principal: admitted.principal,
                admittedMachine: admitted.machineAdmission, admittedAuthenticationEvidence: admitted.authenticationEvidence,
            }, { signal: cancellation.signal, continuation: {
                ...input.continuation, action: true, cancellation: {
                    ...cancellation,
                    onTargetSelected(target) {
                        input.onCollectionSelected?.(actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1);
                        cancellation.onTargetSelected(target);
                    },
                },
            } });
            if (result.kind === 'response') return { ok: true as const, result: result.prepared.response };
            if (result.kind === 'placement_error') return { ...refused(result.code),
                ...(result.failureCause ? { failureCause: result.failureCause } : {}) };
            return refused(result.kind === 'invalid_request' ? result.errorCode : RPC_ERROR_CODES.OUTCOME_UNKNOWN);
        }
    }
    const root = await auth.verifyExternalActionExecutionAuthorization(executionAuthorization.token);
    if (!root || !('authentication' in root) || root.authentication.kind !== 'account'
        || root.authentication.tokenEpoch !== credential.tokenEpoch || root.accountId !== input.actorAccountId
        || root.serverIdentityId !== await getOrCreateServerIdentityId() || root.sessionActionOrigin || root.workflowActionOrigin
        || !sameStrictJsonValue(root, executionAuthorization.binding)
        || (input.handoffRecap
            ? root.actionId !== 'session.handoff' || root.handoffAdmission?.recap !== true
                || root.handoffPreflight || root.handoffContinuation
                || root.accountId !== root.custodianAccountId || envelope.v !== 2
            : !nativeResourceActionIds.has(root.actionId))
        || !isExternalActionAuthorizationBoundToEnvelope(root, { actionId: root.actionId, machineId, envelope })
        || (envelope.v === 1 && envelope.resourceContinuation?.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN)) {
        return refused(RPC_ERROR_CODES.FORBIDDEN);
    }
    const principal = projectExternalActionBoundPrincipal(root, {
        accountId: input.actorAccountId, authority, authentication: root.authentication,
    }, authority);
    if (!principal) return refused(RPC_ERROR_CODES.FORBIDDEN);
    const buildEnvironmentId = input.handoffRecap ? undefined : readSharedBuildLogWatchEnvironmentId(root);
    const shared = buildEnvironmentId !== undefined || !input.handoffRecap && isSharedMachineServiceWatchRoot(root);
    const release = shared && input.cancel ? input.sharedServiceWatchAccess?.(root, input.cancel, buildEnvironmentId) : undefined;
    if (shared && !release) return refused(RPC_ERROR_CODES.FORBIDDEN);
    try {
        const admittedMachine = await inReadSnapshot(async tx => {
            if (!await auth.isSignedCredentialCurrent(tx, { accountId: root.accountId, tokenEpoch: credential.tokenEpoch, signInId: credential.signIn?.id, legacySignIn: credential.legacySignIn })) return null;
            if (input.handoffRecap) return readAdmittedExternalActionHandoffMachineInTx(tx, root);
            const deploymentRead = root.deploymentReadAdmission;
            const isEnvironmentResource = isExactDeploymentBuildLogCarrierAdmissionV1(deploymentRead, machineId)
                || (isSelectedDeploymentDatabaseReadV1(deploymentRead)
                    && formatQualifiedPluginActionId(deploymentRead.action) === DATABASE_DESCRIBE_ACTION_ID_V1);
            if (!isEnvironmentResource) {
                return readActiveMachineAdmissionInTx(tx, { actorAccountId: root.accountId, machineId });
            }
            // These Resources borrow the same current Environment and installation admission as their finite Actions.
            const machine = await resolveExternalActionExecutionMachineAdmissionInTx(tx, {
                actorAccountId: root.accountId, machineId, actionId: root.actionId, executionBinding: root, envelope,
                authentication: { authenticationAuthority: authority, authenticationEvidence: credential.authenticationEvidence },
            });
            if (machine.kind !== 'admitted') return null;
            const deployment = await readCurrentDeploymentRootEnvironmentAdmissionInTx(
                tx, root, undefined, credential.authenticationEvidence, principal.authority);
            if (!deployment.ok) return null;
            const { kind: _kind, ...admission } = machine;
            return admission;
        });
        if (!admittedMachine || admittedMachine.installationId !== root.installationId
            || admittedMachine.custodianAccountId !== root.custodianAccountId) return refused(RPC_ERROR_CODES.FORBIDDEN);
        if (input.continuation.cancellation.signal.aborted) return refused(RPC_ERROR_CODES.FORBIDDEN);
        // Current Machine access can be broader than the signed Resource admission.
        const role = root.admittedMachineRole === 'use' ? 'use' : admittedMachine.role;
        const result = await input.forward({ actionId: root.actionId, envelope, executionAuthorization, principal,
            admittedMachine: { ...admittedMachine, role }, admittedAuthenticationEvidence: credential.authenticationEvidence }, {
            signal: input.continuation.cancellation.signal, continuation: input.continuation,
        });
        if (result.kind === 'response') return { ok: true as const, result: result.prepared.response };
        if (result.kind === 'placement_error') return { ...refused(result.code),
            ...(result.failureCause ? { failureCause: result.failureCause } : {}) };
        return refused(result.kind === 'invalid_request' ? result.errorCode : RPC_ERROR_CODES.OUTCOME_UNKNOWN);
    } finally {
        release?.();
    }
}
