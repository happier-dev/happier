import { decodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';
import { getActivePrismaRuntime } from "@/storage/db";
import { afterTx, type Tx } from "@/storage/inTx";
import { readMachineAccessKeySessionBindingsInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { eventRouter } from "@/app/events/eventRouter";
import { machineInstallationPublicKeysEqual, matchesMachineInstallationIdentity, type VerifiedMachineInstallationIdentity } from "./installationProof";
import { isPlainMachineDataKeyMarker } from '@happier-dev/protocol/machines/machineStoredContent';
import { AccountStatus, TeamMembershipStatus } from "@/storage/enums.generated";
import { invalidateManagedMachinesInTx, readManagedAdmissionState } from "./managed/managedRows";
import { invalidatePresetsInTx } from "./managed/machinePresetService";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { readMachineAudienceAccountIdsForMachinesInTx } from "./machineRecipientWork";
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encodeCanonicalBase64Url } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import {
    MachineInstallationBindingV1Schema, verifyMachineInstallationBindingV1,
    type MachineInstallationBindingV1, type MachineInstallationStoredBinding,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachineContentRootUpgradeStateV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import type { MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';

/** Normalize persistence only; callers must verify the complete signed proof first. */
export function resolveMachineContentPublicKeyFingerprintForStorage(params: Readonly<{
    dataEncryptionKey: string | Uint8Array | null | undefined;
    contentPublicKeyFingerprint: string | null;
}>): string | null {
    return isPlainMachineDataKeyMarker(params.dataEncryptionKey) ? null : params.contentPublicKeyFingerprint;
}

type InstallationIdentityWrites = Extract<InstallationIdentityUpdateResolution, { ok: true }>["data"];

/** Whether another installation takes over the row. The first ML-DSA-65 key of the same installation changes nothing else. */
export function changesMachineInstallationKey(
    machine: Pick<ExistingMachineInstallationIdentity, 'installationPublicKey' | 'installationMlDsa65PublicKey'>, data: InstallationIdentityWrites,
): boolean {
    return data.installationId !== undefined || (data.installationPublicKey !== undefined && !!machine.installationPublicKey)
        || (data.installationMlDsa65PublicKey !== undefined && !!machine.installationMlDsa65PublicKey);
}

type ExistingMachineInstallationIdentity = Readonly<{
    dataEncryptionKey: Uint8Array | null;
    installationId?: string | null;
    installationPublicKey?: Uint8Array | null;
    installationMlDsa65PublicKey?: Uint8Array | null;
    installationXWingPublicKey?: Uint8Array | null;
    installationBinding?: unknown;
    installationKeySelfBindingV1?: Uint8Array | null;
    contentPublicKeyFingerprint?: string | null;
    accessClass?: MachineAccessClassV1;
}>;

export type InstallationIdentityUpdateResolution =
    | Readonly<{
        ok: true;
        data: {
            installationId?: string;
            installationPublicKey?: Uint8Array<ArrayBuffer> | null;
            installationMlDsa65PublicKey?: Uint8Array<ArrayBuffer>;
            installationXWingPublicKey?: Uint8Array<ArrayBuffer> | null;
            installationBinding?: MachineInstallationStoredBinding | null;
            installationKeySelfBindingV1?: Uint8Array<ArrayBuffer> | null;
            contentPublicKeyFingerprint?: string | null;
            accessClass?: 'full';
        };
    }>
    | Readonly<{ ok: false; reason: string }>;

/**
 * `keyReplacementRePairFingerprint` comes only from `readKeyReplacementRePairFingerprint`: the same installation,
 * approved again after the Account's key replacement, may store the Account's current content-key fingerprint.
 * `holdsAccountSignIn` says the computer registers with its person's own sign-in: made Restricted, it is Full from there.
 */
export function resolveInstallationIdentityUpdate(
    machine: ExistingMachineInstallationIdentity,
    identity: VerifiedMachineInstallationIdentity | null,
    keyReplacementRePairFingerprint: string | null = null,
    holdsAccountSignIn = false,
): InstallationIdentityUpdateResolution {
    if (!identity) {
        return { ok: true, data: {} };
    }

    const currentFingerprint = resolveMachineContentPublicKeyFingerprintForStorage({
        dataEncryptionKey: machine.dataEncryptionKey,
        contentPublicKeyFingerprint: machine.contentPublicKeyFingerprint ?? null,
    });
    const incomingFingerprint = resolveMachineContentPublicKeyFingerprintForStorage({
        dataEncryptionKey: machine.dataEncryptionKey,
        contentPublicKeyFingerprint: identity.contentPublicKeyFingerprint,
    });
    const changesInstallationId = machine.installationId !== identity.installationId;
    const replacingInstallation = !matchesMachineInstallationIdentity(machine, identity);
    const becomesFull = holdsAccountSignIn && machine.accessClass === 'restricted';
    // A Full computer that Home created still lacks the name its content-root upgrade goes by.
    const writesName = replacingInstallation
        ? !machineInstallationPublicKeysEqual(machine.installationPublicKey, identity.installationPublicKey)
        : !machine.installationPublicKey && identity.installationPublicKey !== null && (becomesFull || machine.accessClass !== 'restricted');
    const adoptsCurrentFingerprint = !replacingInstallation && keyReplacementRePairFingerprint !== null
        && incomingFingerprint === keyReplacementRePairFingerprint;
    if (
        currentFingerprint
        && incomingFingerprint
        && currentFingerprint !== incomingFingerprint
        && !adoptsCurrentFingerprint
    ) {
        return { ok: false, reason: "content_public_key_fingerprint_mismatch" };
    }
    const storedFingerprint = adoptsCurrentFingerprint ? incomingFingerprint : currentFingerprint ?? incomingFingerprint;
    if (!replacingInstallation && machine.installationXWingPublicKey && identity.installationXWingPublicKey
        && !machineInstallationPublicKeysEqual(machine.installationXWingPublicKey, identity.installationXWingPublicKey)) {
        return { ok: false, reason: "installation_xwing_recipient_conflict" };
    }
    if (!replacingInstallation && machine.installationMlDsa65PublicKey
        && !machineInstallationPublicKeysEqual(machine.installationMlDsa65PublicKey, identity.installationMlDsa65PublicKey)) {
        return { ok: false, reason: "installation_signing_key_conflict" };
    }
    const writesSigningKey = replacingInstallation || !machine.installationMlDsa65PublicKey;
    const writesRecipient = replacingInstallation || (!machine.installationXWingPublicKey && !!identity.installationXWingPublicKey);
    // The signed binding names exactly these keys: a new signature replaces it,
    // and a new signing key without one leaves no binding to accept.
    const storedBinding = machine.installationBinding ?? null;
    // Another computer or an arming signed for the Restricted computer; that doesn't speak for the Full one.
    const signedAsRestricted = becomesFull && !MachineInstallationBindingV1Schema.safeParse(storedBinding).success;
    const nextBinding = identity.installationBinding !== undefined
        ? identity.installationBinding : (writesSigningKey || signedAsRestricted ? null : storedBinding);
    const writesBinding = nextBinding === null
        ? storedBinding !== null
        : storedBinding === null || createCanonicalJsonSigningInput(storedBinding) !== createCanonicalJsonSigningInput(nextBinding);

    const storedSelfBinding = machine.installationKeySelfBindingV1 ?? null;
    const incomingSelfBinding = identity.installationKeySelfBindingV1;
    const writesSelfBinding = !replacingInstallation && !isPlainMachineDataKeyMarker(machine.dataEncryptionKey)
        && incomingSelfBinding !== undefined
        && (!storedSelfBinding || !Buffer.from(incomingSelfBinding).equals(storedSelfBinding));

    return {
        ok: true,
        data: {
            ...(becomesFull ? { accessClass: 'full' as const } : {}),
            ...(changesInstallationId ? { installationId: identity.installationId } : {}),
            ...(writesName ? { installationPublicKey: identity.installationPublicKey } : {}),
            ...(writesSigningKey ? { installationMlDsa65PublicKey: identity.installationMlDsa65PublicKey } : {}),
            ...(writesRecipient ? { installationXWingPublicKey: identity.installationXWingPublicKey ?? null } : {}),
            ...(writesBinding ? { installationBinding: nextBinding as MachineInstallationStoredBinding | null } : {}),
            ...(writesSelfBinding ? { installationKeySelfBindingV1: incomingSelfBinding } : {}),
            ...((machine.contentPublicKeyFingerprint ?? null) !== storedFingerprint
                ? { contentPublicKeyFingerprint: storedFingerprint }
                : {}),
        },
    };
}

/** Called only for an encrypted Account's own Full installation. */
export function readMissingMachineInstallationBindingCandidate(
    row: ExistingMachineInstallationIdentity,
): MachineContentRootUpgradeStateV1['installationBindingCandidate'] {
    if (row.installationBinding != null || !row.installationId || !row.installationMlDsa65PublicKey
        || !row.installationXWingPublicKey || !row.installationKeySelfBindingV1
        || isPlainMachineDataKeyMarker(row.dataEncryptionKey)) return undefined;
    return {
        installationId: row.installationId,
        installationMlDsa65Pk: encodeCanonicalBase64Url(row.installationMlDsa65PublicKey),
        installationXWingPk: encodeCanonicalBase64Url(row.installationXWingPublicKey),
        installationKeySelfBindingV1: encodeBase64(row.installationKeySelfBindingV1),
    };
}

/** The Account fence is held, and the holder and Machine have been admitted by content-root delivery. */
export async function recordMissingMachineInstallationBindingInTx(
    tx: Tx,
    row: ExistingMachineInstallationIdentity & Readonly<{ id: string; accountId: string }>,
    account: Readonly<{ homeId: string; mlDsa65Pk: string }>,
    binding: MachineInstallationBindingV1,
): Promise<'stored' | 'already-present' | 'refused'> {
    if (row.installationBinding != null) return 'already-present';
    const candidate = readMissingMachineInstallationBindingCandidate(row);
    if (!candidate) return 'refused';
    const { installationKeySelfBindingV1: _seal, ...facts } = candidate;
    const expected = { v: 1 as const, homeId: account.homeId, accountId: row.accountId, machineId: row.id, ...facts };
    if (!await verifyMachineInstallationBindingV1({ accountMlDsa65Pk: account.mlDsa65Pk, binding, expected })) return 'refused';
    await updateMachineInstallationIdentityInTx(tx, row, { installationBinding: binding });
    return 'stored';
}

function installationReplacementFilter(accountId: string, machineId: string, installationId: string) {
    return { custodianAccountId: accountId, controllerMachineId: machineId,
        controllerInstallationId: { not: installationId } };
}

function readReplacedPresetOwnersInTx(tx: Tx, where: ReturnType<typeof installationReplacementFilter>) {
    return tx.managedMachinePreset.findMany({ where,
        select: { teamId: true, custodianAccountId: true }, distinct: ['teamId', 'custodianAccountId'] });
}

/** All possible resource and guest recipients join the existing registration cohort before its first lock. */
export async function readInstallationReplacementPublicationAccountIdsInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; installationId: string;
}>): Promise<string[]> {
    const machine = await tx.machine.findUnique({ where: { accountId_id: { accountId: input.accountId, id: input.machineId } },
        select: { installationId: true } });
    if (!machine || machine.installationId === input.installationId) return [];
    const where = installationReplacementFilter(input.accountId, input.machineId, input.installationId);
    const rows = await tx.managedMachine.findMany({ where, select: { enrolledMachineId: true, admittedInput: true } });
    const accounts = new Set<string>();
    if (rows.length) {
        const audiences = await readMachineAudienceAccountIdsForMachinesInTx(tx, [input.machineId,
            ...rows.flatMap(row => row.enrolledMachineId ? [row.enrolledMachineId] : [])]);
        for (const ids of audiences.values()) for (const id of ids) accounts.add(id);
        for (const row of rows) {
            const creator = readManagedAdmissionState(row.admittedInput).enrollmentAccountId;
            if (creator) accounts.add(creator);
        }
    }
    const presetOwners = await readReplacedPresetOwnersInTx(tx, where);
    const presetTeamIds = new Set<string>();
    for (const owner of presetOwners) {
        if (owner.teamId) presetTeamIds.add(owner.teamId);
        else if (owner.custodianAccountId) accounts.add(owner.custodianAccountId);
    }
    if (presetTeamIds.size > 0) {
        for (const chunk of portableQueryChunks({ values: [...presetTeamIds], bindingsPerValue: 1, fixedBindings: 2 })) {
            const members = await tx.teamMembership.findMany({
                where: { teamId: { in: [...chunk] }, status: TeamMembershipStatus.active, account: { status: AccountStatus.active } },
                select: { accountId: true },
            });
            for (const member of members) accounts.add(member.accountId);
        }
    }
    return [...accounts];
}

/** Registration has admitted the Account and signature; keep managed controllers on that Machine. */
export async function updateMachineInstallationIdentityInTx(
    tx: Tx,
    machine: ExistingMachineInstallationIdentity & Readonly<{ id: string; accountId: string }>,
    data: InstallationIdentityWrites,
) {
    const changesKey = changesMachineInstallationKey(machine, data);
    const { installationBinding, ...keys } = data;
    // Data keys sealed to the previous installation recipient can no longer open
    // on this Machine; clearing them lets the trusted owner re-deliver.
    const changesRecipient = data.installationXWingPublicKey !== undefined;
    const updated = await tx.machine.update({
        where: { accountId_id: { accountId: machine.accountId, id: machine.id } },
        data: {
            ...keys,
            ...(installationBinding === undefined ? {} : { installationBinding: installationBinding ?? getActivePrismaRuntime().DbNull }),
            ...(changesKey ? {
                installationKeyIsPredecessor: false, contentRootUpgradeV1: getActivePrismaRuntime().DbNull,
                installationKeySelfBindingV1: null,
            } : {}),
            ...(changesRecipient ? { installationDataEncryptionKey: null } : {}),
        },
    }).then(decodeMachineStoredContent);
    if (changesRecipient) {
        await tx.accessKey.updateMany({ where: { machineId: machine.id, machineEnvelope: { not: null } }, data: { machineEnvelope: null } });
    }
    if (data.accessClass === 'full' && machine.accessClass === 'restricted') {
        const { releaseOwnKeptStartsInTx } = await import('@/app/automations/automationKeptStart');
        await releaseOwnKeptStartsInTx(tx, { accountId: machine.accountId, machineId: machine.id });
    }
    if (data.installationId && data.installationId !== machine.installationId) {
        const where = installationReplacementFilter(machine.accountId, machine.id, data.installationId);
        const managed = await tx.managedMachine.findMany({ where });
        for (const ids of portableQueryChunks({ values: managed.map(row => row.id), bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.managedMachine.updateMany({ where: { id: { in: [...ids] } }, data: { controllerInstallationId: data.installationId } });
        }
        await invalidateManagedMachinesInTx(tx, managed);
        const owners = await readReplacedPresetOwnersInTx(tx, where);
        if (owners.length) {
            await tx.managedMachinePreset.updateMany({ where, data: { controllerInstallationId: data.installationId } });
            await invalidatePresetsInTx(tx, owners);
        }
    }
    if (changesKey) {
        const withdrawn = await tx.machineRepairCredential.deleteMany({ where: { machineId: machine.id } });
        if (withdrawn.count > 0) {
            const { retireManagedRepairHomeMonitorsInTx } = await import('@/app/workers/homeMonitorPlacement');
            const { eraseManagedRepairReturnsInTx } = await import('./machineAutomaticRestart');
            await retireManagedRepairHomeMonitorsInTx(tx, machine.accountId, [machine.id]);
            await eraseManagedRepairReturnsInTx(tx, machine.accountId, [machine.id]);
        }
        const sessionBindings = machine.installationId
            ? await readMachineAccessKeySessionBindingsInTx(tx, { accountId: machine.accountId, machineId: machine.id })
            : [];
        afterTx(tx, () => eventRouter.disconnectMachineAndSessionSockets({
            accountId: machine.accountId, machineId: machine.id, sessionBindings,
        }));
    }
    return updated;
}
