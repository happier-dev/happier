import { randomUUID } from 'node:crypto';
import {
    MachineInstallationBindingV1Schema,
    computeMachineInstallationPairingAccountDigestV1,
    tagMachineInstallationPairingCandidateV1,
    type MachineInstallationBindingV1,
    type MachineInstallationPairingCandidateV1,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';

import { readMachineRegistration, updateMachineRegistration, type MachineRegistration } from './machineRegistrationStore';

/**
 * The Machine id `ensureLocalMachineId` keeps for this Account, or null when it
 * would mint a new one. Pairing offers a fresh id for that case and adopts it
 * once the approver has signed it.
 */
function keptMachineIdForAccount(registration: MachineRegistration, accountId: string): string | null {
    const mapped = Object.hasOwn(registration.machineIdByAccountId ?? {}, accountId)
        ? registration.machineIdByAccountId?.[accountId]?.trim() : undefined;
    if (mapped) return mapped;
    const previousAccount = registration.accountId?.trim();
    const previousMachineId = registration.machineId?.trim();
    return previousMachineId && (!previousAccount || previousAccount === accountId) ? previousMachineId : null;
}

/** Installation facts for the pairing transcript, authenticated with the out-of-band pairing secret. */
export async function buildTerminalInstallationBindingCandidate(params: Readonly<{
    pairingSecret: Uint8Array;
    terminalPublicKey: Uint8Array;
    homeServerIdentityId: string;
}>): Promise<MachineInstallationPairingCandidateV1> {
    const installation = await readOrCreateInstallationIdentity();
    const registration = await readMachineRegistration();
    const previousAccount = registration.accountId?.trim();
    const previousMachineId = previousAccount ? keptMachineIdForAccount(registration, previousAccount) : null;
    const machineId = previousAccount ? randomUUID() : registration.machineId?.trim() || randomUUID();
    return tagMachineInstallationPairingCandidateV1({
        candidate: {
            v: 1,
            installationId: installation.installationId,
            installationEd25519Pk: installation.publicKey,
            installationXWingPk: await readInstallationXWingPublicKey(installation),
            machineId,
            ...(previousAccount && previousMachineId ? { previousAccount: {
                accountDigest: computeMachineInstallationPairingAccountDigestV1(params.homeServerIdentityId, previousAccount),
                machineId: previousMachineId,
            } } : {}),
        },
        pairingSecret: params.pairingSecret,
        terminalPublicKey: params.terminalPublicKey,
    });
}

function namesThisInstallation(binding: MachineInstallationBindingV1, installation: MachineInstallationIdentityV1, xWingPk: string): boolean {
    return binding.installationId === installation.installationId
        && binding.installationEd25519Pk === installation.publicKey
        && binding.installationXWingPk === xWingPk;
}

function withoutPairedInstallationBinding(registration: MachineRegistration, machineId: string): MachineRegistration {
    const remaining = { ...registration.installationBindingByMachineId };
    delete remaining[machineId];
    return { ...registration, installationBindingByMachineId: remaining };
}

/** Forget only the exact binding the Home rejected, in case pairing has since replaced it. */
export async function forgetStalePairedInstallationBinding(binding: MachineInstallationBindingV1): Promise<void> {
    await updateMachineRegistration(current => current.installationBindingByMachineId?.[binding.machineId]?.accountSignature === binding.accountSignature
        ? withoutPairedInstallationBinding(current, binding.machineId) : current);
}

/**
 * Keep the approver's signed binding for registration when it names this
 * installation and the claimed Account and Home. The signed pairing choice
 * replaces an older mapping when switching Accounts. Returns whether it was kept.
 */
export async function recordPairedInstallationBinding(params: Readonly<{
    binding: unknown;
    token: string;
    homeServerIdentityId: string;
}>): Promise<boolean> {
    const accountId = readAccountIdFromToken(params.token);
    if (!accountId) return false;
    if (params.binding === undefined || params.binding === null) {
        await updateMachineRegistration(current => {
            const machineId = keptMachineIdForAccount(current, accountId);
            const binding = machineId ? current.installationBindingByMachineId?.[machineId] : undefined;
            return machineId && binding?.accountId === accountId && binding.homeId === params.homeServerIdentityId
                ? withoutPairedInstallationBinding(current, machineId) : current;
        });
        return false;
    }
    const parsed = MachineInstallationBindingV1Schema.safeParse(params.binding);
    if (!parsed.success) return false;
    const binding = parsed.data;
    if (binding.accountId !== accountId || binding.homeId !== params.homeServerIdentityId) return false;
    const installation = await readOrCreateInstallationIdentity();
    if (!namesThisInstallation(binding, installation, await readInstallationXWingPublicKey(installation))) return false;
    let kept = false;
    await updateMachineRegistration(current => {
        const keptMachineId = keptMachineIdForAccount(current, accountId);
        const activeAccountId = current.accountId?.trim();
        if ((!activeAccountId || activeAccountId === accountId) && keptMachineId && keptMachineId !== binding.machineId) {
            return current;
        }
        kept = true;
        return {
            ...current,
            machineIdByAccountId: { ...current.machineIdByAccountId, [accountId]: binding.machineId },
            installationBindingByMachineId: { ...current.installationBindingByMachineId, [binding.machineId]: binding },
        };
    });
    return kept;
}

/** The kept binding, only while it still names this installation and Account. */
export async function readPairedInstallationBinding(params: Readonly<{
    machineId: string;
    accountId: string | null;
    installation: MachineInstallationIdentityV1;
    installationXWingPublicKey: string;
}>): Promise<MachineInstallationBindingV1 | undefined> {
    const stored = (await readMachineRegistration()).installationBindingByMachineId?.[params.machineId];
    const parsed = stored === undefined ? null : MachineInstallationBindingV1Schema.safeParse(stored);
    if (!parsed?.success || parsed.data.machineId !== params.machineId || parsed.data.accountId !== params.accountId) return undefined;
    return namesThisInstallation(parsed.data, params.installation, params.installationXWingPublicKey) ? parsed.data : undefined;
}
