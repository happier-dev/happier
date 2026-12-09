import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";
import { resolveEphemeralRunnerMachineRpcAuthority } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';

import type { SocketClientType } from "../socketRooms";
import type { VerifiedApiTokenPrincipal, VerifiedAuthToken } from "@/app/auth/auth";

import { resolveEnrolledRestrictedMachineScope } from "../utils/apiTokenRouteAdmission";

export type RestrictedSocketAdmission =
    | Readonly<{ kind: "session-runtime"; principal: VerifiedEphemeralSessionRunnerPrincipal }>
    | Readonly<{ kind: "machine-runtime"; principal: VerifiedEphemeralSessionRunnerPrincipal }>
    | Readonly<{ kind: "restricted-machine"; scope: NonNullable<VerifiedAuthToken["restrictedMachine"]> }>
    | Readonly<{ kind: "api-token-session-viewer"; principal: VerifiedApiTokenPrincipal; sessionId: string }>;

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
