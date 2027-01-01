import type { VerifiedAuthToken } from "@/app/auth/auth";
import { readMachinePredecessorInstallationInTx } from "@/app/machines/machinePredecessorInstallations";
import { db } from "@/storage/db";
import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";

import { resolveMachineSocketInstallationIdentity } from "./machineSocketInstallationProof";

/** Resolve the Machine and its proof before the socket can claim ownership or publish state. */
export async function admitMachineSocket({ accountId, credential, machineId, runner, socketAuth }: Readonly<{
    accountId: string;
    credential: Pick<VerifiedAuthToken, "signIn" | "terminalCredential" | "legacySignIn" | "predecessorMachine">;
    machineId: string;
    runner: VerifiedEphemeralSessionRunnerPrincipal | null;
    socketAuth: unknown;
}>) {
    const signInId = credential.signIn?.id ?? credential.terminalCredential?.signInId;
    const boundMachineId = runner?.machineId ?? credential.terminalCredential?.machineId ?? credential.signIn?.machineId;
    // A pre-sid terminal bearer can have a pairing selector without a bound Machine.
    const predecessor = credential.legacySignIn === true && !boundMachineId;
    const invalidMachine = (reason: string) => ({ ok: false, statusCode: 403, error: "invalid-machine", reason } as const);

    if ((credential.predecessorMachine && credential.predecessorMachine.machineId !== machineId)
        || (!predecessor && (boundMachineId !== machineId || (!runner && !signInId)))) {
        return invalidMachine("credential_binding");
    }

    // The verified legacy bearer identifies its Account. Only the retained
    // predecessor row plus proof of its exact installation identifies the Machine.
    const machine = predecessor
        ? await readMachinePredecessorInstallationInTx(db, accountId, machineId)
        : await db.machine.findFirst({
            where: { accountId, id: machineId, ...(runner ? {} : { signInId }) },
            select: {
                revokedAt: true,
                replacedByMachineId: true,
                kind: true,
                installationId: true,
                installationPublicKey: true,
                installationMlDsa65PublicKey: true,
            },
        });
    if (!machine) return invalidMachine(predecessor ? "predecessor_lookup" : "machine_lookup");
    if ("revokedAt" in machine && (machine.revokedAt || machine.replacedByMachineId)) {
        return invalidMachine("machine_retired");
    }
    if ("kind" in machine && machine.kind === "ephemeral_session_runner" && !runner) {
        return invalidMachine("runner_credential_required");
    }

    const identity = resolveMachineSocketInstallationIdentity({ accountId, machineId, machine, socketAuth });
    if (identity.kind === "displaced") {
        return { ok: false, statusCode: 410, error: "machine_revoked", reason: "installation_displaced" } as const;
    }
    if (identity.kind !== "verified") return invalidMachine("installation_proof");
    if (runner && identity.installationId !== runner.installationId) {
        return invalidMachine("runner_installation_binding");
    }
    return { ok: true, installationId: identity.installationId } as const;
}
