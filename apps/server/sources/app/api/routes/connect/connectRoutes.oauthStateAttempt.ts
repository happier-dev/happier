import { db } from "@/storage/db";

export function oauthStateAttemptKey(sid: string): string {
    const normalized = sid.toString().trim();
    return `oauth_state_${normalized}`;
}

export async function deleteOAuthStateAttemptBestEffort(sid: string): Promise<void> {
    const key = oauthStateAttemptKey(sid);
    if (!key || key === "oauth_state_") return;
    await db.repeatKey.delete({ where: { key } }).catch(() => {});
}

export async function readValidOAuthStateAttempt(sid: string) {
    const key = oauthStateAttemptKey(sid);
    if (key === "oauth_state_") return null;
    const row = await db.repeatKey.findUnique({ where: { key } });
    return row && row.expiresAt.getTime() > Date.now() ? row : null;
}

export async function replaceValidOAuthStateAttemptValue(
    row: Readonly<{ key: string; value: string }>,
    value: string,
): Promise<boolean> {
    const updated = await db.repeatKey.updateMany({
        where: { key: row.key, value: row.value, expiresAt: { gt: new Date() } },
        data: { value },
    });
    return updated.count === 1;
}

export async function consumeValidOAuthStateAttempt(
    sid: string,
    preserve?: (value: string) => boolean,
): Promise<{ key: string; value: string; expiresAt: Date } | null> {
    const key = oauthStateAttemptKey(sid);
    if (!key || key === "oauth_state_") return null;

    const row = await db.repeatKey.findUnique({ where: { key } });
    if (!row || preserve?.(row.value)) return null;
    if (row.expiresAt.getTime() <= Date.now()) {
        await deleteOAuthStateAttemptBestEffort(sid);
        return null;
    }

    const consumed = await db.repeatKey.deleteMany({
        where: { key: row.key, value: row.value, expiresAt: { gt: new Date() } },
    });
    return consumed.count === 1 ? { key: row.key, value: row.value, expiresAt: row.expiresAt } : null;
}
