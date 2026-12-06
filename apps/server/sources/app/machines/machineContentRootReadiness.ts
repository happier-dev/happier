import { MachineContentRootUpgradeSlotV1Schema } from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";
import { encodeCanonicalBase64Url } from "@happier-dev/protocol/machines/peer/mediation/strictBase64Url";

type MachineContentRootReadinessRow = Readonly<{
    id: string;
    installationId: string | null;
    installationPublicKey: Uint8Array | null;
    signInId: string | null;
    installationXWingPublicKey?: Uint8Array | null;
    contentRootUpgradeV1: unknown;
}>;

type MachineContentRootScope = Readonly<{
    homeId: string;
    accountId: string;
    xWingDraft11Pk: string;
}>;

/** Match a durable acknowledgement to the admitted Account binding and current Machine row. */
export function isMachineContentRootUpgradeReady(
    row: MachineContentRootReadinessRow,
    expected: MachineContentRootScope,
): boolean {
    if (!row.installationId || row.installationPublicKey?.byteLength !== 32) return false;
    const slot = MachineContentRootUpgradeSlotV1Schema.safeParse(row.contentRootUpgradeV1);
    if (!slot.success || slot.data.phase !== "ready") return false;

    const { request } = slot.data.request;
    return slot.data.acknowledgement.accountXWingPk === expected.xWingDraft11Pk
        && request.homeId === expected.homeId
        && request.accountId === expected.accountId
        && request.machineId === row.id
        && request.installationId === row.installationId
        && request.signInId === row.signInId
        && (!row.installationXWingPublicKey
            || request.xwingPk === encodeCanonicalBase64Url(row.installationXWingPublicKey))
        && request.installationEd25519Pk === encodeCanonicalBase64Url(row.installationPublicKey);
}
