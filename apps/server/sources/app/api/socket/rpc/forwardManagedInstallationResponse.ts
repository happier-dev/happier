import type { Server, Socket } from 'socket.io';
import { TEAM_CONTROLLER_ARMING_INSTALLATION_READ_METHOD_V1, TEAM_CONTROLLER_ARMING_KEY_METHOD_V1,
    TeamControllerArmingInstallationReadRequestV1Schema, TeamControllerArmingKeyAttestationV1Schema,
    TeamControllerArmingKeyCapabilityRequestV1Schema } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { parseCapabilitiesInvokeResponse } from '@happier-dev/protocol/capabilities/invokeResponse';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { ManagedInstallationCapabilityRequestV1Schema, readManagedInstallationPurposeV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { isMachineCliSignIn } from '@/app/auth/accountSignIns';
import { admitManagedInstallationPurpose } from '@/app/machines/managed/managedInstallation';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { inReadSnapshot } from '@/storage/inTx';
import { readVerifiedMachineSocketInstallationIdFromSocketData } from '../machineSocketInstallationProof';
import { forwardRpcCall, type RpcForwardResult } from './forwardRpcCall';
import { readSocketRegisteredRpcMethods } from './rpcRegisteredMethods';

type InstallationCapabilityForward = Readonly<{
    io: Server; socket: Socket; actorAccountId: string; method: string; params: unknown; inboundAuthorization: unknown;
    timeoutMs: number | null | undefined; cancellation?: Parameters<typeof forwardRpcCall>[0]['cancellation'];
}>;
const refused = { ok: false as const, error: RPC_ERROR_MESSAGES.FORBIDDEN, errorCode: RPC_ERROR_CODES.FORBIDDEN };

function isAccountArmingRequest(input: InstallationCapabilityForward, scope: { accountId: string; machineId: string }): boolean {
    const credential = input.socket.data;
    return scope.accountId === input.actorAccountId && credential?.userId === input.actorAccountId
        && credential.authAuthority === 'present_user' && credential.authTokenKind === 'account' && !isMachineCliSignIn(credential)
        && credential.clientType === 'user-scoped'
        && input.inboundAuthorization === undefined && input.method === `${scope.machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}`;
}

async function readTeamControllerArmingInstallation(input: InstallationCapabilityForward): Promise<RpcForwardResult> {
    const request = TeamControllerArmingInstallationReadRequestV1Schema.safeParse(input.params);
    if (!request.success || !isAccountArmingRequest(input, request.data.params)) return refused;
    const scope = request.data.params;
    const { machineId, installationId } = scope;
    const { readTeamControllerArmingRecipientInTx } = await import('@/app/automations/automationArmingGrant');
    const recipient = await inReadSnapshot(tx => readTeamControllerArmingRecipientInTx(tx, scope, { machineId, installationId }));
    if (!recipient?.installation) return refused;
    const { installation, signedXWingRecipient, recipientEd25519Pk } = recipient;
    return { ok: true, result: { ok: true, result: { installation, signedXWingRecipient, recipientEd25519Pk } } };
}

async function forwardTeamControllerArmingKey(input: InstallationCapabilityForward): Promise<RpcForwardResult> {
    const parsed = TeamControllerArmingKeyCapabilityRequestV1Schema.safeParse(input.params);
    if (!parsed.success) return refused;
    const scope = parsed.data.params;
    const { accountId: custodianAccountId, machineId, installationId } = scope.delegate;
    if (!isAccountArmingRequest(input, { accountId: scope.accountId, machineId })) return refused;

    const { readTeamControllerArmingInstallationInTx } = await import('@/app/automations/automationArmingGrant');
    const installation = await inReadSnapshot(tx => readTeamControllerArmingInstallationInTx(tx, scope));
    if (!installation) return refused;
    const matches = (target: Readonly<{ data?: Record<string, unknown> }>) => target.data?.clientType === 'machine-scoped'
        && target.data.machineId === machineId && target.data.userId === custodianAccountId
        && readVerifiedMachineSocketInstallationIdFromSocketData(target.data) === installationId
        && readSocketRegisteredRpcMethods(target)?.includes(input.method) === true;
    const forwarded = await forwardRpcCall({
        scope: 'machine',
        io: input.io, targetUserId: custodianAccountId, method: input.method, callParams: parsed.data,
        authorization: { kind: 'automation.controllerArmingKey.serverOrigin', scope }, callerAuthority: 'present_user',
        admittedMachineTarget: { machineId, custodianAccountId, installationId, discoverByInstallationRoom: true },
        timeoutMs: input.timeoutMs, callerSocketId: input.socket.id,
        ...(input.cancellation ? { cancellation: input.cancellation } : {}),
        targetGuard: {
            filterTargets: async targets => targets.filter(matches),
            runOperation: async ({ target, operation }) => matches(target)
                ? { status: 'current', value: await operation() } : { status: 'refused', response: refused },
        },
    });
    if (!forwarded.ok) return forwarded;
    const answer = parseCapabilitiesInvokeResponse(forwarded.result);
    // The person's own computer lacks the Account's current key; the App tells them to pair it again.
    if (answer?.ok === false && answer.error.code === PAIRING_CONTENT_RELINK_REQUIRED) return { ...forwarded, result: answer };
    if (!answer?.ok) return refused;
    const attestation = TeamControllerArmingKeyAttestationV1Schema.safeParse(answer.result);
    if (!attestation.success || attestation.data.scope.delegate.kind !== 'teamController') return refused;
    const { mlDsa65Pk: _publicKey, ...selector } = attestation.data.scope.delegate;
    if (createCanonicalJsonSigningInput({ ...attestation.data.scope, delegate: selector }) !== createCanonicalJsonSigningInput(scope)) return refused;
    return { ...forwarded, result: { ok: true, result: { ...attestation.data, installation } } };
}

/** Closed installation purposes on the incumbent capability transport. */
export async function forwardManagedInstallationResponse(input: InstallationCapabilityForward): Promise<RpcForwardResult | null> {
    const params = input.params;
    if (params !== null && typeof params === 'object' && 'method' in params) {
        if (params.method === TEAM_CONTROLLER_ARMING_KEY_METHOD_V1) return forwardTeamControllerArmingKey(input);
        if (params.method === TEAM_CONTROLLER_ARMING_INSTALLATION_READ_METHOD_V1) return readTeamControllerArmingInstallation(input);
    }
    const candidate = params !== null && typeof params === 'object' && 'params' in params
        && params.params !== null && typeof params.params === 'object' && 'managedId' in params.params;
    if (!candidate) return null;
    const parsed = ManagedInstallationCapabilityRequestV1Schema.safeParse(params);
    // The controller addresses the capability call; a controller-less response has no Machine to reach.
    if (!parsed.success || !parsed.data.params.controller || input.inboundAuthorization !== undefined
        || input.method !== `${parsed.data.params.controller.machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}`) return refused;
    const purpose = readManagedInstallationPurposeV1(parsed.data.params);
    const credential = input.socket.data;
    if (credential?.userId !== input.actorAccountId || credential.authAuthority !== 'present_user') return refused;
    // This computer's own CLI sign-in approves remote provisioning only; the app answers any managed prompt.
    const machineSignIn = isMachineCliSignIn(credential);
    const approvesRemoteProvisioning = credential.clientType === 'user-scoped'
        && purpose.expectedPromptKind === 'auth.approveRemoteProvisioning';
    if (machineSignIn ? !approvesRemoteProvisioning : credential.authTokenKind !== 'account') return refused;
    try {
        const authorization = await admitManagedInstallationPurpose({ actorAccountId: input.actorAccountId, purpose });
        const controller = authorization.purpose.controller;
        if (!controller) return refused;
        const matches = (target: Readonly<{ data?: Record<string, unknown> }>) => target.data?.clientType === 'machine-scoped'
            && target.data.machineId === controller.machineId
            && target.data.userId === authorization.custodianAccountId
            && readVerifiedMachineSocketInstallationIdFromSocketData(target.data) === controller.installationId;
        return await forwardRpcCall({ scope: 'machine', io: input.io, targetUserId: authorization.custodianAccountId, method: input.method,
            callParams: { ...parsed.data, params: { ...parsed.data.params, requestId: authorization.purpose.requestId } },
            authorization, timeoutMs: input.timeoutMs, callerSocketId: input.socket.id,
            ...(input.cancellation ? { cancellation: input.cancellation } : {}),
            targetGuard: { filterTargets: async targets => targets.filter(matches),
                runOperation: async ({ target, operation }) => matches(target)
                    ? { status: 'current', value: await operation() } : { status: 'refused', response: refused } },
        });
    } catch (error) { if (error instanceof ManagedMachineError) return refused; throw error; }
}
