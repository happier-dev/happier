import { randomUUID } from 'node:crypto';

import { AlwaysOnAddOnV1Schema, type AlwaysOnAddOnV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { z } from 'zod/mini';

import type { Tx } from '@/storage/inTx';

export const ALWAYS_ON_CHANGE_PHASE = {
    preflight: 'preflight',
    admitted: 'admitted',
    patchDispatched: 'patch_dispatched',
} as const;

export const admittedAlwaysOnChangePhases = [ALWAYS_ON_CHANGE_PHASE.admitted, ALWAYS_ON_CHANGE_PHASE.patchDispatched];

const PolarEffectSchema = z.object({
    primaryId: z.nullable(z.string()),
    patchPrimary: z.boolean(),
    lowering: z.boolean(),
    revoke: z.array(z.string()),
});
export type PolarAddOnEffect = z.infer<typeof PolarEffectSchema>;

export type PendingAlwaysOnAddOnChange = Readonly<{
    id: string;
    accountId: string;
    addOn: AlwaysOnAddOnV1;
    productId: string;
    units: number;
    phase: string;
    effect: PolarAddOnEffect;
}>;

export function decodePendingAlwaysOnAddOnChange(row: Readonly<{
    id: string; accountId: string; addOn: string; productId: string; units: bigint; phase: string; effect: unknown;
}>): PendingAlwaysOnAddOnChange {
    return {
        ...row,
        addOn: AlwaysOnAddOnV1Schema.parse(row.addOn),
        units: Number(row.units),
        effect: PolarEffectSchema.parse(row.effect),
    };
}

export async function readPendingAlwaysOnAddOnChangesInTx(
    tx: Pick<Tx, 'alwaysOnAddOnChange'>, accountId: string,
): Promise<PendingAlwaysOnAddOnChange[]> {
    const rows = await tx.alwaysOnAddOnChange.findMany({
        where: { accountId, phase: { in: admittedAlwaysOnChangePhases } },
    });
    return rows.map(decodePendingAlwaysOnAddOnChange);
}

/** The capacity owner has already withdrawn entitlement. Freeze only the provider subscriptions it saw. */
export async function admitLapsedAlwaysOnAddOnRevocationInTx(
    tx: Pick<Tx, 'alwaysOnAddOnChange'>,
    input: Readonly<{ accountId: string; addOn: AlwaysOnAddOnV1; productId: string; subscriptionIds: string[] }>,
): Promise<string> {
    const { accountId, addOn, productId, subscriptionIds } = input;
    const change = {
        id: randomUUID(), addOn, units: 0n, phase: ALWAYS_ON_CHANGE_PHASE.admitted,
        effect: { primaryId: null, patchPrimary: false, lowering: false, revoke: subscriptionIds } satisfies PolarAddOnEffect,
    };
    const { id } = await tx.alwaysOnAddOnChange.upsert({
        where: { accountId_productId: { accountId, productId } },
        create: { ...change, accountId, productId },
        update: change,
        select: { id: true },
    });
    return id;
}
