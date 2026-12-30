import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";
import { isMachineCliSignIn } from "@/app/auth/accountSignIns";
import { resolveEphemeralRunnerMachineRpcAuthority } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';

import {
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { verifyCurrentExternalActionPrincipalInTx, verifyExternalActionDomainExecutionRequest,
    type VerifiedExternalActionExecutionRequest } from "@/app/auth/externalActionExecutionAuthorization";
import { inReadSnapshot } from "@/storage/inTx";

import type { SocketClientType } from "../socketRooms";
import type { VerifiedApiTokenPrincipal, VerifiedAuthToken } from "@/app/auth/auth";

import { admitRestrictedMachineActionRoute, readRunningRestrictedMachineSessionInTx,
    resolveEnrolledRestrictedMachineScope, type RestrictedMachineSessionPlacement } from "../utils/apiTokenRouteAdmission";

type RestrictedSessionSocketAdmission = Readonly<{
    kind: "restricted-session";
    sessionId: string;
    scope: RestrictedMachineSessionPlacement;
    binding: VerifiedExternalActionExecutionRequest["binding"];
    requesterSignInId?: string;
}>;

export type RestrictedSocketAdmission =
    | RestrictedSessionSocketAdmission
    | Readonly<{ kind: "session-runtime"; principal: VerifiedEphemeralSessionRunnerPrincipal }>
    | Readonly<{ kind: "machine-runtime"; principal: VerifiedEphemeralSessionRunnerPrincipal }>
    | Readonly<{ kind: "restricted-machine"; scope: NonNullable<VerifiedAuthToken["restrictedMachine"]> }>
    | Readonly<{ kind: "api-token-session-viewer"; principal: VerifiedApiTokenPrincipal; sessionId: string }>;

export async function resolveRestrictedSessionSocketAdmission(input: Readonly<{
    credential: VerifiedAuthToken;
    proof: unknown;
    clientType: SocketClientType;
    sessionId?: string;
    machineId?: string;
}>): Promise<RestrictedSessionSocketAdmission | null> {
    const { credential, clientType, sessionId, machineId, proof } = input;
    if (clientType !== "session-scoped" || typeof sessionId !== "string" || !sessionId
        || typeof machineId !== "string" || !machineId || !proof || typeof proof !== "object"
        || Array.isArray(proof) || credential.legacy
        || credential.authTokenKind !== "restricted_machine" && !isMachineCliSignIn({ authTokenKind: credential.authTokenKind,
            authMachineId: credential.signIn?.machineId })) return null;

    const headers = proof as Readonly<Record<string, unknown>>;
    const authorizationToken = headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
    const machineSignature = headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
    const effectActionId = headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
    const encodedTarget = headers[EXTERNAL_ACTION_RESOLVED_TARGET_HEADER];
    if (typeof authorizationToken !== "string" || typeof machineSignature !== "string"
        || typeof effectActionId !== "string" || typeof encodedTarget !== "string") return null;
    const method = "GET";
    const path = bindRestrictedSessionSocketSigningPathV1(sessionId);
    const action = await verifyExternalActionDomainExecutionRequest({
        authorizationToken, machineSignature, effectActionId, encodedTarget, method, path,
        body: undefined, restrictedMachineSessionRoute: "runtime-socket",
    });
    if (!action) return null;
    const scope = await admitRestrictedMachineActionRoute({
        kind: credential.authTokenKind, accountId: credential.userId, signIn: credential.signIn,
        restrictedMachine: credential.restrictedMachine,
    }, action, { method, url: path, params: { sessionId } }, "runtime-socket");
    if (typeof scope !== "object" || scope.kind !== "runtime-socket" || machineId !== scope.machineId) return null;

    const admission: RestrictedSessionSocketAdmission = { kind: "restricted-session", sessionId, scope, binding: action.binding,
        ...(action.requesterSignInId ? { requesterSignInId: action.requesterSignInId } : {}) };
    return await isRestrictedSessionSocketAdmissionCurrent(admission) ? admission : null;
}

export async function isRestrictedSessionSocketAdmissionCurrent(admission: RestrictedSessionSocketAdmission): Promise<boolean> {
    return await inReadSnapshot(async tx => {
        const session = await readRunningRestrictedMachineSessionInTx(tx, admission.scope, admission.sessionId);
        return Boolean(session && await verifyCurrentExternalActionPrincipalInTx(tx, admission.binding, admission.requesterSignInId,
            { retainedRestrictedSession: 'session' }));
    });
}

export function canEphemeralRunnerMachineRegisterRpcMethod(params: Readonly<{
    admission: RestrictedSocketAdmission;
    method: string;
}>): boolean {
    if (params.admission.kind !== "machine-runtime") return false;
    const prefix = `${params.admission.principal.machineId}:`;
    if (!params.method.startsWith(prefix)) return false;
    const method = params.method.slice(prefix.length);
    return resolveEphemeralRunnerMachineRpcAuthority(method) !== null;
}

/** Project each verified restricted credential into its allowed socket scope. */
export function resolveRestrictedSocketAdmission(params: Readonly<{
    principal: VerifiedEphemeralSessionRunnerPrincipal | null | undefined;
    apiTokenPrincipal?: VerifiedApiTokenPrincipal | null;
    restrictedMachine?: VerifiedAuthToken["restrictedMachine"];
    registeredMachineId?: string | null;
    clientType: SocketClientType;
    sessionId?: string;
    machineId?: string;
}>): RestrictedSocketAdmission | null {
    const principal = params.principal;
    if (params.restrictedMachine) {
        const scope = resolveEnrolledRestrictedMachineScope(params.restrictedMachine, params.registeredMachineId);
        return scope && !principal && !params.apiTokenPrincipal && params.clientType === "machine-scoped"
            && params.machineId === scope.machineId && params.sessionId === undefined
            ? { kind: "restricted-machine", scope }
            : null;
    }
    if (params.apiTokenPrincipal) {
        if (params.apiTokenPrincipal.grant.oauth !== undefined) {
            return null;
        }
        return !principal && params.clientType === "session-scoped" && params.sessionId
            && params.machineId === undefined
            ? { kind: "api-token-session-viewer", principal: params.apiTokenPrincipal, sessionId: params.sessionId }
            : null;
    }
    if (!principal) return null;

    if (
        params.clientType === "session-scoped"
        && params.sessionId === principal.sessionId
        && params.machineId === principal.machineId
    ) {
        return { kind: "session-runtime", principal };
    }

    if (
        params.clientType === "machine-scoped"
        && params.machineId === principal.machineId
        && params.sessionId === undefined
    ) {
        return { kind: "machine-runtime", principal };
    }

    return null;
}
