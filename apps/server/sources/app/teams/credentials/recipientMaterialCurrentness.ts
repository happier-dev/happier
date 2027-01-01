
import {
    deriveAccountEncryptionCurrentnessFromRow,
    readCurrentAccountResourceRecipientsInTx,
    type CurrentAccountResourceRecipient,
} from "@/app/encryption/accountContentKeyAdmission";
import type { Tx } from "@/storage/inTx";

type StoredRecipientBinding = Readonly<{
    recipientMode: string;
    recipientContentPublicKeyFingerprint: string | null;
}>;

type RecipientAccount = Parameters<typeof deriveAccountEncryptionCurrentnessFromRow>[0]
    & Readonly<{ id: string }>;

/** The one binding an Account's direct material is prepared for and read with. */
export type TeamDirectRecipientBinding =
    | Readonly<{ format: "plain"; mode: "plain"; fingerprint: null }>
    | Readonly<{ format: "encrypted-other"; mode: "e2ee"; fingerprint: string; current: CurrentAccountResourceRecipient }>;

/** Project the direct-material store against bindings from the admitted Account owner. */
export async function readTeamCredentialRecipientBindingsInTx(
    tx: Tx,
    accounts: readonly RecipientAccount[],
): Promise<ReadonlyMap<string, TeamDirectRecipientBinding>> {
    const currentById = await readCurrentAccountResourceRecipientsInTx(tx, accounts.filter(account => account.encryptionMode === "e2ee").map(account => account.id));
    const result = new Map<string, TeamDirectRecipientBinding>();
    for (const account of accounts) {
        const encryption = deriveAccountEncryptionCurrentnessFromRow(account);
        if (encryption.status !== "ready") continue;
        const mode = encryption.currentness.encryptionMode;
        if (mode === "plain") {
            result.set(account.id, { format: "plain", mode, fingerprint: null });
            continue;
        }
        const current = currentById.get(account.id);
        if (current) result.set(account.id, { format: "encrypted-other", mode, fingerprint: current.recipient.bindingFingerprint, current });
    }
    return result;
}

export function matchesTeamCredentialRecipientBinding(
    stored: StoredRecipientBinding,
    binding: TeamDirectRecipientBinding,
): boolean {
    return stored.recipientMode === binding.mode && stored.recipientContentPublicKeyFingerprint === binding.fingerprint;
}
