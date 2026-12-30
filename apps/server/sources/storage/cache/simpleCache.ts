import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { isPrismaErrorCode } from "@/storage/prisma";

async function upsertSimpleCache(key: string, value: string, writer: Pick<Tx, "simpleCache"> = db) {
    await writer.simpleCache.upsert({
        where: { key },
        update: { value },
        create: { key, value },
        select: { key: true },
    });
}

export async function writeToSimpleCache(key: string, value: string, tx?: Tx) {
    const existing = await (tx ?? db).simpleCache.findUnique({
        where: { key },
        select: { value: true },
    });
    if (existing?.value === value) return;
    await upsertSimpleCache(key, value, tx);
}

export async function readFromSimpleCache(key: string, reader: Pick<Tx, "simpleCache"> = db): Promise<string | null> {
    const cache = await reader.simpleCache.findUnique({
        where: { key },
        select: { value: true },
    });
    return cache?.value ?? null;
}

/** Atomically replace one cache value only while its serialized value matches. */
export async function compareAndSetSimpleCache(
    key: string,
    expectedValue: string | null,
    nextValue: string,
    expectedUpdatedAt?: Date,
): Promise<boolean> {
    try {
        return await inTx((tx) => compareAndSetSimpleCacheInTx(tx, key, expectedValue, nextValue, expectedUpdatedAt));
    } catch (error) {
        if (expectedValue === null && isPrismaErrorCode(error, "P2002")) return false;
        throw error;
    }
}

/** The same compare-and-set using the caller's existing transaction. */
export async function compareAndSetSimpleCacheInTx(
    tx: Tx,
    key: string,
    expectedValue: string | null,
    nextValue: string,
    expectedUpdatedAt?: Date,
): Promise<boolean> {
    if (expectedValue === null) {
        const existing = await tx.simpleCache.findUnique({ where: { key }, select: { key: true } });
        if (existing) return false;
        await tx.simpleCache.create({ data: { key, value: nextValue }, select: { key: true } });
        return true;
    }
    // Version readers need each committed update to advance even within a clock tick.
    const updatedAt = expectedUpdatedAt && new Date(Math.max(Date.now(), expectedUpdatedAt.getTime() + 1));
    const updated = await tx.simpleCache.updateMany({
        where: { key, value: expectedValue, ...(expectedUpdatedAt && { updatedAt: expectedUpdatedAt }) },
        data: { value: nextValue, ...(updatedAt && { updatedAt }) },
    });
    return updated.count === 1;
}

export async function runCachedBoolean(key: string, execute: () => Promise<boolean>): Promise<boolean> {
    let value = await readFromSimpleCache(key);
    if (value === null) {
        value = (await execute()) ? 'true' : 'false';
        await upsertSimpleCache(key, value);
    }
    return value === 'true';
}

export async function runCachedString(key: string, execute: () => Promise<string>): Promise<string> {
    let value = await readFromSimpleCache(key);
    if (value === null) {
        value = await execute();
        await upsertSimpleCache(key, value);
    }
    return value;
}
