import { pqcWriterActivationEnabled } from "@happier-dev/protocol/crypto/pqcWriterActivation";

import {
    deriveAccountEncryptionCurrentnessFromRow,
    readCurrentAccountResourceRecipientsInTx,
    type CurrentAccountResourceRecipient,
} from "@/app/encryption/accountContentKeyAdmission";
import { isAccountClassicalSealRetired } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import type { Tx } from "@/storage/inTx";

type StoredRecipientBinding = Readonly<{
    recipientMode: string;
    recipientContentPublicKeyFingerprint: string | null;
}>;

type RecipientAccount = Parameters<typeof deriveAccountEncryptionCurrentnessFromRow>[0]
    & Parameters<typeof isAccountClassicalSealRetired>[0]
    & Readonly<{ id: string }>;

type TeamDirectRecipientBinding =
    | Readonly<{ format: "plain"; mode: "plain"; fingerprint: null }>
    | Readonly<{ format: "encrypted"; mode: "e2ee"; fingerprint: string; publicKey: Uint8Array }>
    | Readonly<{ format: "encrypted-other"; mode: "e2ee"; fingerprint: string; current: CurrentAccountResourceRecipient }>;

export type TeamDirectRecipientBindings = Readonly<{
    write: TeamDirectRecipientBinding | null;
    read: readonly TeamDirectRecipientBinding[];
}>;

/** Project the direct-material store against bindings from the admitted Account owner. */
export async function readTeamCredentialRecipientBindingsInTx(
    tx: Tx,
    accounts: readonly RecipientAccount[],
): Promise<ReadonlyMap<string, TeamDirectRecipientBindings>> {
    const currentById = pqcWriterActivationEnabled
        ? await readCurrentAccountResourceRecipientsInTx(tx, accounts.filter(account => account.encryptionMode === "e2ee").map(account => account.id))
        : undefined;
    const result = new Map<string, TeamDirectRecipientBindings>();
    for (const account of accounts) {
        const encryption = deriveAccountEncryptionCurrentnessFromRow(account);
        if (encryption.status !== "ready") continue;
        const facts = encryption.currentness;
        const mode = facts.encryptionMode;
        if (mode === "plain") {
            const plain = { format: "plain", mode, fingerprint: null } as const;
            result.set(account.id, { write: plain, read: [plain] });
            continue;
        }
        const legacy: TeamDirectRecipientBinding | null =
            facts.contentPublicKey && facts.contentPublicKeyFingerprint && !isAccountClassicalSealRetired(account)
                ? { format: "encrypted", mode, fingerprint: facts.contentPublicKeyFingerprint, publicKey: facts.contentPublicKey }
                : null;
        const current = currentById?.get(account.id);
        const other: TeamDirectRecipientBinding | null = current
            ? { format: "encrypted-other", mode, fingerprint: current.recipient.bindingFingerprint, current }
            : null;
        result.set(account.id, {
            write: pqcWriterActivationEnabled ? other : legacy,
            read: [...(other ? [other] : []), ...(legacy ? [legacy] : [])],
        });
    }
    return result;
}

export function matchesTeamCredentialRecipientBinding(
    stored: StoredRecipientBinding,
    binding: TeamDirectRecipientBinding,
): boolean {
    return stored.recipientMode === binding.mode && stored.recipientContentPublicKeyFingerprint === binding.fingerprint;
}
