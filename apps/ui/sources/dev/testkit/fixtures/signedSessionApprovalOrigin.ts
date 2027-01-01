import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { settleApprovalExecutionOriginReplayInputsV1, type ApprovalExecutionOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';

/**
 * The origin a finished signed Session request keeps. A computer asks its Home to sign each Action its Session calls
 * (the CLI's externalActionExecutionAuthorization); the real origin builder binds that signature here. Only the Home's
 * token text and the installation key are fixed test values.
 */
export function buildSettledSignedSessionApprovalOrigin(input: Readonly<{
    /** The app's own name for the Home; its identity is what the signature binds. */
    serverId: string;
    serverIdentityId: string;
    accountId: string;
    requesterAccountId?: string;
    admittedAttribution?: ActionRequestAttributionV1;
    sessionId: string;
    machineId: string;
    installationId: string;
    installationPrivateKey?: Uint8Array;
    reason: string;
    /** A plugin Action the Session called instead of setting its status. */
    invoke?: Readonly<{ action: Readonly<{ pluginId: string; localId: string }>; input: Readonly<Record<string, string>> }>;
    /** Another built-in Action the Session called instead of setting its status. */
    ask?: Readonly<{ actionId: ActionId; input: JsonObject }>;
    /** Whose computer runs the Session, when it isn't the asking person's own. */
    custodianAccountId?: string;
}>): ApprovalExecutionOriginV1 {
    const { serverId, serverIdentityId, accountId, sessionId, machineId, installationId } = input;
    const actionId = input.ask?.actionId ?? (input.invoke ? 'action.invoke' as const : 'session.status.set_reason' as const);
    const requestId = 'signed-session-request';
    const target = { kind: 'machine' as const, machineId };
    const actionInput = input.ask?.input ?? input.invoke ?? { reason: input.reason };
    const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const actionRequestAttributionV1 = input.admittedAttribution ?? { requestRef: 'original-input',
        requester: { serverId: serverIdentityId, accountId: input.requesterAccountId ?? accountId },
        persona: { serverId: serverIdentityId, sessionId }, origin: null };
    const privateKey = input.installationPrivateKey ?? installationKeyPairFixture(new Uint8Array(32).fill(41)).secretKey;
    const origin = buildApprovalExecutionOriginV1({ actionId, input: actionInput, targetSessionId: null, context: {
        surface: 'agent', authority: 'account_automation', serverId, serverIdentityId, runtimeAccountId: accountId,
        actionCaller: caller, actionRequestId: requestId, actionRequestAttributionV1, callerPermissionMode: null,
        defaultSessionId: sessionId, defaultSessionMachineId: machineId,
        sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn-1', via: 'action' },
        externalActionTarget: target,
        externalActionExecutionAuthorization: { v: 1, token: 'home-signed-session-call', binding: {
            serverIdentityId, accountId, custodianAccountId: input.custodianAccountId ?? accountId, authentication: { kind: 'account', tokenEpoch: 0 },
            machineId, installationId, actionId, requestId, target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: actionInput }),
            sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn-1', callerPermissionMode: null, requestId, actionRequestAttributionV1 },
            sessionActionSource: { machineId, installationId },
        } },
        signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
            actionId: args.actionId, input: args.input, target: args.target, privateKey }),
    } });
    if (!origin?.externalActionExecutionAuthorization) throw new Error('Expected the signed Session origin');
    return settleApprovalExecutionOriginReplayInputsV1(origin);
}
