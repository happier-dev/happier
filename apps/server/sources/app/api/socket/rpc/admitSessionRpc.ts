import type { Server } from 'socket.io';
import type { SocketRpcSessionWriteClassificationV1 } from '@happier-dev/protocol/socketRpc';
import { evaluateApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { isSignedSideQuestionSessionRpc, readSignedSideQuestionSessionRpcActionId } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { hasAgentMachineDriveActionV1, isAgentMachineDriveRpcMethodV1, isAgentStartActionV1 } from '@happier-dev/protocol/actions/agentStartActions';
import type { MachineReachDenialDetailsV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import type { VerifiedExternalActionExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import type { VerifiedApiTokenPrincipal } from '@/app/auth/auth';
import { admitApiTokenSessionOperation } from '@/app/api/utils/apiTokenRouteAdmission';
import { isPresentUserAuthTokenKind, PRESENT_USER_REQUIRED_ERROR } from '@/app/api/utils/requirePresentUser';
import { readSessionAccessProjectionRowInTx, readSessionMachineDriveRefusalInTx, resolveSessionAccessForOperation,
    type SessionAccessOperationDecision } from '@/app/session/access/sessionAccess';
import { readStoredCommittedSessionInputMachineTarget, type HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { MachineDriveCaller } from '@/app/machines/machineDriveReach';
import { db } from '@/storage/db';
import { resolveCurrentSessionMachineFromServer } from '../externalActionDispatcher';

/** A Session-access decision, or a typed refusal naming the missing person credential. */
export type SessionRpcAdmissionDecision = Exclude<SessionAccessOperationDecision, { status: 'allowed' }>
    | (Extract<SessionAccessOperationDecision, { status: 'allowed' }>
        & Readonly<{ homeCloudPlacement?: HomeSessionRuntimePlacement }>)
    | Readonly<{ status: 'unavailable'; refusal: typeof PRESENT_USER_REQUIRED_ERROR }>
    | Readonly<{ status: 'unavailable'; machineReachDenied: MachineReachDenialDetailsV1 }>;

/** One credential and Session-access decision for singleton and batched RPC admission. */
export async function admitSessionRpc(input: Readonly<{
    actorAccountId: string;
    credentialAccountId: string;
    sessionId: string;
    rule: SocketRpcSessionWriteClassificationV1;
    authentication: SessionAccessAuthentication;
    tokenAuthentication: SessionAccessAuthentication;
    viewerPrincipal?: VerifiedApiTokenPrincipal;
    verifiedExternalAction?: Pick<VerifiedExternalActionExecutionRequest, 'binding' | 'effectActionId' | 'effectiveAuthority' | 'sessionRpcTarget'> | null;
    driveCallerMachineId?: MachineDriveCaller;
    io: Server;
    presence?: Parameters<typeof resolveCurrentSessionMachineFromServer>[0]['presence'];
}>): Promise<SessionRpcAdmissionDecision> {
    const { rule, sessionId, viewerPrincipal } = input;
    const isTurnCancel = rule.actionId === SESSION_TURN_CANCEL_ACTION_ID_V1;
    const routing = rule.routeToSessionOwnerDaemon
        ? (rule.startsAgentWork || isTurnCancel ? 'placement' : 'owner') : undefined;
    function routeAllowed(decision: Extract<SessionAccessOperationDecision, { status: 'allowed' }>): SessionRpcAdmissionDecision {
        if (rule.authority === 'sessionOwner' && decision.access.level !== 'owner') return { status: 'unavailable' };
        const target = decision.routingSession;
        if (!isTurnCancel || !target?.placement) return decision;
        const placement = readStoredCommittedSessionInputMachineTarget({ ...target, ...target.placement });
        if (placement === null) return { status: 'unavailable' };
        return placement && 'kind' in placement ? { ...decision, homeCloudPlacement: placement } : decision;
    }
    const sideQuestionActionId = readSignedSideQuestionSessionRpcActionId(rule);
    if (sideQuestionActionId && (input.verifiedExternalAction || isSignedSideQuestionSessionRpc(rule.method))) {
        const proof = input.verifiedExternalAction;
        const binding = proof?.binding;
        if (!proof || !binding) return { status: 'unavailable' };
        // The person's own request: a person-class credential (app or CLI sign-in) at
        // its own authority floor. An agent, Workflow, API token or an Account
        // credential narrowed to automation is not the person.
        if (viewerPrincipal || !('authentication' in binding) || binding.sessionActionOrigin || binding.workflowActionOrigin
            || !isPresentUserAuthTokenKind(binding.authentication.kind)
            || proof.effectiveAuthority !== (binding.authentication.kind === 'terminal' ? 'account_automation' : 'present_user')) {
            return { status: 'unavailable', refusal: PRESENT_USER_REQUIRED_ERROR };
        }
        if (binding.actionId !== sideQuestionActionId || proof.effectActionId !== sideQuestionActionId
            || binding.accountId !== input.actorAccountId || proof.sessionRpcTarget?.sessionId !== sessionId
            || proof.sessionRpcTarget?.machineId !== binding.machineId) {
            return { status: 'unavailable' };
        }
    }
    let resolvedTokenTargetMachineId: string | null | undefined;
    let tokenAdmission: Awaited<ReturnType<typeof admitApiTokenSessionOperation>> | null = null;
    if (viewerPrincipal) {
        if (!rule.actionId) return { status: 'unavailable' };
        // Evaluate the canonical grant owner before touching Socket.IO/presence:
        // unrestricted, session-scoped, and grant-denied tokens never depend on
        // the Session's current publisher Machine id.
        const grantPrecheck = evaluateApiTokenGrantV1({
            grant: viewerPrincipal.grant,
            actionId: rule.actionId,
            target: { kind: 'session', sessionId },
        });
        if (!grantPrecheck.ok) {
            if (grantPrecheck.reason !== 'target_not_granted' || !viewerPrincipal.grant.targets?.machines.length) {
                return { status: 'unavailable' };
            }
            resolvedTokenTargetMachineId = await resolveCurrentSessionMachineFromServer({
                io: input.io, presence: input.presence, accountId: input.credentialAccountId, sessionId,
            });
        }
        tokenAdmission = await admitApiTokenSessionOperation({
            principal: viewerPrincipal, sessionId,
            actionId: rule.actionId,
            ...(resolvedTokenTargetMachineId !== undefined ? { targetMachineId: resolvedTokenTargetMachineId } : {}),
            ...(rule.authority === 'sessionOwner' ? {} : { capability: rule.authority }),
            authentication: input.tokenAuthentication, routing,
        });
        if (!tokenAdmission.ok) return { status: 'unavailable' };
    }
    const { driveCallerMachineId } = input;
    // The row's Action decides; a method without one carries its own fact.
    const needsMachineDriveCheck = !input.verifiedExternalAction && driveCallerMachineId !== undefined
        && (rule.actionId === undefined ? isAgentMachineDriveRpcMethodV1(rule.method)
            : isAgentStartActionV1(rule.actionId) || hasAgentMachineDriveActionV1(rule.actionId));
    const readMachineDriveRefusal = () => readSessionMachineDriveRefusalInTx(db, {
        accountId: input.actorAccountId, sessionId, callerMachineId: driveCallerMachineId!,
        resolveCurrentSessionMachine: target => (
            resolvedTokenTargetMachineId !== undefined
            && target.accountId === input.credentialAccountId
            && target.sessionId === sessionId
                ? Promise.resolve(resolvedTokenTargetMachineId)
                : resolveCurrentSessionMachineFromServer({
                    ...target, io: input.io, presence: input.presence,
                })
        ),
    });
    if (tokenAdmission?.ok) {
        if (needsMachineDriveCheck) {
            const denied = await readMachineDriveRefusal();
            if (denied) return { status: 'unavailable', machineReachDenied: denied.details };
        }
        const { ok: _ok, ...admission } = tokenAdmission;
        const decision: SessionAccessOperationDecision = { status: 'allowed', ...admission };
        return routeAllowed(decision);
    }
    const row = rule.method === SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1
        ? await readSessionAccessProjectionRowInTx(db, sessionId, input.actorAccountId, true)
        : undefined;
    const placement = row && row.archivedAt !== undefined ? readStoredCommittedSessionInputMachineTarget({
        id: row.id, accountId: row.accountId, archivedAt: row.archivedAt, runtimeMachineTarget: row.runtimeMachineTarget,
    }) : undefined;
    if (placement === null) return { status: 'unavailable' };
    const homeCloudRefreshPlacement = placement && 'kind' in placement ? placement : undefined;
    const capability = homeCloudRefreshPlacement ? 'submitAgentInput'
        : rule.authority === 'sessionOwner' ? undefined : rule.authority;
    const resolveAccess = () => resolveSessionAccessForOperation(db, {
        accountId: input.actorAccountId, sessionId, row, capability,
        authentication: input.authentication, routing,
    });
    if (homeCloudRefreshPlacement) {
        if (!input.verifiedExternalAction && driveCallerMachineId !== undefined) {
            const denied = await readMachineDriveRefusal();
            if (denied) return { status: 'unavailable', machineReachDenied: denied.details };
        }
        const decision = await resolveAccess();
        return decision.status === 'allowed' ? { ...decision, homeCloudPlacement: homeCloudRefreshPlacement } : decision;
    }
    const [denied, decision] = needsMachineDriveCheck
        ? await Promise.all([readMachineDriveRefusal(), resolveAccess()])
        : [null, await resolveAccess()];
    if (denied) return { status: 'unavailable', machineReachDenied: denied.details };
    if (decision.status !== 'allowed') return decision;
    return routeAllowed(decision);
}
