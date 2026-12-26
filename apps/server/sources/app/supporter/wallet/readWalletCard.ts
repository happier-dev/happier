import { z } from "zod";

import { isActiveSupporterRecord } from "@/app/billing/supporterRecords";
import { CONTRIBUTOR_PASS_SELECT } from "@/app/supporter/contributorRecords";
import { db } from "@/storage/db";

export const walletCardRequestSchema = z.object({ card: z.enum(["supporter", "contributor"]).optional() });
type WalletCardKind = NonNullable<z.infer<typeof walletCardRequestSchema>["card"]>;

export interface WalletCard {
    kind: WalletCardKind;
    number: string;
    title: string;
    holderName: string;
    since: string | null;
    qrUrl: string;
}

const holderSelect = { firstName: true, lastName: true, username: true } as const;

function toWalletCard(
    kind: WalletCardKind,
    number: number,
    date: Date | null,
    holder: { firstName: string | null; lastName: string | null; username: string | null },
): WalletCard {
    const padded = String(number).padStart(4, "0");
    const fullName = [holder.firstName?.trim(), holder.lastName?.trim()].filter(Boolean).join(" ");
    return {
        kind,
        number: padded,
        title: `${kind.toUpperCase()} NO. ${padded}`,
        holderName: fullName || holder.username?.trim() || (kind === "supporter" ? "Supporter" : "Contributor"),
        since: date?.toISOString().slice(0, 10) ?? null,
        qrUrl: kind === "supporter" ? `https://happier.dev/s/${padded}` : "https://happier.dev/contributors",
    };
}

/** Read the authenticated account's explicit grant, or prefer Supporter when both grants exist. */
export async function readWalletCard(accountId: string, card: WalletCardKind | undefined): Promise<WalletCard | null> {
    if (card !== "contributor") {
        const supporter = await db.supporterRecord.findUnique({
            where: { accountId },
            select: { number: true, grantedAt: true, revokedAt: true, account: { select: holderSelect } },
        });
        if (isActiveSupporterRecord(supporter) && supporter.account) {
            return toWalletCard("supporter", supporter.number, supporter.grantedAt, supporter.account);
        }
        if (card === "supporter") return null;
    }

    const contributor = await db.contributorRecord.findUnique({
        where: { accountId },
        select: { ...CONTRIBUTOR_PASS_SELECT, account: { select: holderSelect } },
    });
    return contributor?.account ? toWalletCard("contributor", contributor.number, contributor.createdAt, contributor.account) : null;
}
