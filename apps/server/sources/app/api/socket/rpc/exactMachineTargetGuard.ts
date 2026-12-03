import { readVerifiedMachineSocketInstallationIdFromSocketData } from "../machineSocketInstallationProof";
import type { RpcAckResponseEmitter, RpcForwardTargetGuard } from "./_types";

export type ExactMachineInstallationTarget = Readonly<{
    machineId: string;
    installationId: string;
}>;

function isRestrictedMachineRuntimeSocket(data: Record<string, unknown> | undefined): boolean {
    const restricted = data?.ephemeralRunnerAdmission;
    return Boolean(
        restricted
        && typeof restricted === "object"
        && "kind" in restricted
        && restricted.kind === "machine-runtime",
    );
}

/**
 * Matches only a machine daemon socket (excluding restricted machine-runtime
 * sockets) whose Machine id and server-attested installation proof equal the
 * admitted target.
 */
export function isExactMachineInstallationSocketTarget(
    target: Pick<RpcAckResponseEmitter, "data">,
    expected: ExactMachineInstallationTarget,
): boolean {
    const data = target.data;
    return data?.clientType === "machine-scoped"
        && !isRestrictedMachineRuntimeSocket(data)
        && typeof data.machineId === "string"
        && data.machineId.trim() === expected.machineId
        && readVerifiedMachineSocketInstallationIdFromSocketData(data) === expected.installationId;
}

/**
 * Canonical exact-machine target guard for server-to-daemon Socket RPC calls.
 * Revalidates the live socket identity immediately before submission and runs
 * an optional single pre-submit currentness predicate when supplied.
 */
export function createExactMachineInstallationTargetGuard(params: Readonly<{
    machineId: string;
    installationId: string;
    beforeSubmit?: () => Promise<boolean>;
}>): RpcForwardTargetGuard {
    const isExact = (target: Pick<RpcAckResponseEmitter, "data">): boolean =>
        isExactMachineInstallationSocketTarget(target, params);

    return {
        filterTargets: async (targets) => targets.filter(isExact),
        runOperation: async ({ target, operation, readLatestTarget }) => {
            if (!isExact(target)) return { status: "unavailable" };
            const latestTarget = await readLatestTarget();
            if (!latestTarget || !isExact(latestTarget)) return { status: "unavailable" };
            if (params.beforeSubmit && !await params.beforeSubmit()) {
                return { status: "unavailable" };
            }
            return { status: "current", value: await operation() };
        },
    };
}
