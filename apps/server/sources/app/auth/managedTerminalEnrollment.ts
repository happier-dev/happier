import { z } from "zod/mini";
import { MachineInstallationPairingCandidateV1Schema } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";
import type { Tx } from "@/storage/inTx";
import { jsonPathEquals } from "@/storage/jsonPathFilter";
import { readManagedPairingBinding } from "@/app/machines/managed/managedRead";
import { readManagedEnrollmentAccountId, readManagedSettledRebuildRequestId, type StoredManagedMachine } from "@/app/machines/managed/managedRows";
import { auth } from "./auth";
import { MANAGED_PAIRING_SIGN_IN_METHOD } from "./accountSignIns";
import { hasFullControllerInTx } from "@/app/automations/automationArmingGrant";
import { readActiveHostedForegroundPairingInTx, readHostedForegroundPairingManagedId } from "@/app/machines/managed/hostedForegroundPairing";

const EnrollmentId = z.string().check(z.minLength(1));
export const ManagedTerminalEnrollmentScopeSchema = z.strictObject({
    homeId: EnrollmentId,
    managedId: EnrollmentId,
    requestId: EnrollmentId,
    machineId: EnrollmentId,
    installationId: EnrollmentId,
});
export type ManagedTerminalEnrollmentScope = z.infer<typeof ManagedTerminalEnrollmentScopeSchema>;

/** Until ordinary registration, the retained managed resource owns enrollment currentness. */
function isPendingManagedEnrollment(row: StoredManagedMachine, accountId: string): boolean {
    return row.custodianAccountId === accountId && readManagedEnrollmentAccountId(row) === accountId
        && row.creationState === "active" && row.allocation === "bound" && row.desired !== "delete"
        && row.archivedAt === null && row.enrolledMachineId === null;
}

export function readCurrentPairingBinding(row: StoredManagedMachine) {
    const binding = readManagedPairingBinding(row.admittedInput);
    return binding && (binding.requestId === row.admittedActionRequestId || binding.requestId === readManagedSettledRebuildRequestId(row))
        ? binding : null;
}

/** Read only the active admission named by this server-issued terminal credential. */
export async function pendingManagedTerminalEnrollmentIsCurrentInTx(tx: Pick<Tx, "managedMachine">, input: Readonly<{
    accountId: string;
    signInId: string;
    scope: ManagedTerminalEnrollmentScope;
}>): Promise<boolean> {
    const { scope } = input;
    const row = await tx.managedMachine.findUnique({ where: { id: scope.managedId } });
    if (!row || row.homeId !== scope.homeId || !isPendingManagedEnrollment(row, input.accountId)) return false;
    const binding = readCurrentPairingBinding(row);
    return !!binding && binding.terminalAuthRequestId === input.signInId
        && binding.requestId === scope.requestId
        && binding.machineId === scope.machineId && binding.installationId === scope.installationId;
}

/** A managed claim consumes its approved tuple and the approving Full controller's current sign-in. */
export async function resolveManagedTerminalClaimInTx(tx: Tx, input: Readonly<{
    accountId: string;
    homeId: string;
    authRequest: Readonly<{ id: string; publicKey: string; installationBindingCandidate: unknown }>;
    signInMethod: string | null;
}>) {
    const { authRequest, accountId } = input;
    const hostedManagedId = readHostedForegroundPairingManagedId(authRequest.id);
    if (hostedManagedId !== null) {
        const row = await tx.managedMachine.findUnique({ where: { id: hostedManagedId }, select: { admittedActionRequestId: true } });
        if (!row || input.signInMethod !== MANAGED_PAIRING_SIGN_IN_METHOD) return { status: "consumed" } as const;
        const hosted = await readActiveHostedForegroundPairingInTx(tx, {
            accountId, homeId: input.homeId, managedId: hostedManagedId, requestId: row.admittedActionRequestId,
            terminalAuthRequestId: authRequest.id, publicKeyHex: authRequest.publicKey,
        });
        if (!hosted || hosted.binding.sealedPairing) return { status: "consumed" } as const;
        const { machineId, installationId, requestId } = hosted.binding;
        return { status: "current", scope: { homeId: input.homeId, managedId: hostedManagedId, requestId, machineId, installationId } } as const;
    }
    if (input.signInMethod !== MANAGED_PAIRING_SIGN_IN_METHOD) return { status: "ordinary" } as const;
    const row = await tx.managedMachine.findFirst({ where: { custodianAccountId: accountId,
        admittedInput: jsonPathEquals(["managedPairingBinding", "terminalAuthRequestId"], authRequest.id) } });
    if (!row || row.homeId !== input.homeId || !isPendingManagedEnrollment(row, accountId)) return { status: "consumed" } as const;
    const binding = readCurrentPairingBinding(row);
    const candidate = MachineInstallationPairingCandidateV1Schema.safeParse(authRequest.installationBindingCandidate);
    if (!binding || 'kind' in binding || binding.terminalAuthRequestId !== authRequest.id
        || binding.publicKeyHex !== authRequest.publicKey || !candidate.success
        || candidate.data.machineId !== binding.machineId || candidate.data.installationId !== binding.installationId
        || row.controllerMachineId !== binding.approvingControllerMachineId
        || row.controllerInstallationId !== binding.approvingControllerInstallationId) return { status: "consumed" } as const;
    if (!await hasFullControllerInTx(tx, accountId,
        binding.approvingControllerMachineId, binding.approvingControllerInstallationId)) {
        return { status: "evidence_unavailable" } as const;
    }
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { tokenEpoch: true } });
    const current = account && await auth.isSignedCredentialCurrent(tx, {
        accountId, tokenEpoch: account.tokenEpoch, signInId: binding.approvingSignInId,
    });
    if (!current || current.signIn?.machineId !== binding.approvingControllerMachineId) {
        return { status: "evidence_unavailable" } as const;
    }
    const scope: ManagedTerminalEnrollmentScope = {
        homeId: row.homeId, managedId: row.id, requestId: binding.requestId,
        machineId: binding.machineId, installationId: binding.installationId,
    };
    return { status: "current", scope } as const;
}
