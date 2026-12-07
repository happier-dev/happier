import type { Server } from 'socket.io';
import type { SocketRpcSessionWriteClassificationV1 } from '@happier-dev/protocol/socketRpc';
import { isSignedSideQuestionSessionRpc } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import type { VerifiedExternalActionExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import type { VerifiedApiTokenPrincipal } from '@/app/auth/auth';
import { admitApiTokenSessionOperation } from '@/app/api/utils/apiTokenRouteAdmission';
import { isPresentUserAuthTokenKind, PRESENT_USER_REQUIRED_ERROR } from '@/app/api/utils/requirePresentUser';
import { resolveSessionAccessForOperation, type SessionAccessOperationDecision } from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { db } from '@/storage/db';
import { resolveCurrentSessionMachineFromServer } from '../externalActionDispatcher';

/** A Session-access decision, or a typed refusal naming the missing person credential. */
export type SessionRpcAdmissionDecision = SessionAccessOperationDecision
    | Readonly<{ status: 'unavailable'; refusal: typeof PRESENT_USER_REQUIRED_ERROR }>;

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
    io: Server;
    presence?: Parameters<typeof resolveCurrentSessionMachineFromServer>[0]['presence'];
}>): Promise<SessionRpcAdmissionDecision> {
    const { rule, sessionId, viewerPrincipal } = input;
    if (isSignedSideQuestionSessionRpc(rule.method)) {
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
        if (binding.actionId !== rule.actionId || proof.effectActionId !== rule.actionId
            || binding.accountId !== input.actorAccountId || proof.sessionRpcTarget?.sessionId !== sessionId
            || proof.sessionRpcTarget?.machineId !== binding.machineId) {
            return { status: 'unavailable' };
        }
    }
    const apiTokenAction = viewerPrincipal && rule.actionId ? {
        actionId: rule.actionId,
        targetMachineId: await resolveCurrentSessionMachineFromServer({
            io: input.io, presence: input.presence, accountId: input.credentialAccountId, sessionId,
        }),
    } : undefined;
    const tokenAdmission = viewerPrincipal && apiTokenAction
        ? await admitApiTokenSessionOperation({
            principal: viewerPrincipal, sessionId,
            ...apiTokenAction,
            ...(rule.authority === 'sessionOwner' ? {} : { capability: rule.authority }),
            authentication: input.tokenAuthentication,
        }) : null;
    if (viewerPrincipal && !tokenAdmission?.ok) return { status: 'unavailable' };
    const decision: SessionAccessOperationDecision = tokenAdmission?.ok
        ? { status: 'allowed', access: tokenAdmission.access }
        : await resolveSessionAccessForOperation(db, {
            accountId: input.actorAccountId,
            sessionId,
            authentication: input.authentication,
            ...(rule.authority === 'sessionOwner' ? {} : { capability: rule.authority }),
        });
    return decision.status === 'allowed' && rule.authority === 'sessionOwner' && decision.access.level !== 'owner'
        ? { status: 'unavailable' }
        : decision;
}
