import type { HomeEconomicsFixedCostsApplyInputV1 } from '@happier-dev/protocol/home/economics';

import { recordHomeAdministrationEventInTx } from '@/app/home/audit/homeAdministrationEvents';
import { authorizeHomeGovernanceMutationInTx } from '@/app/home/governance/homeCapabilities';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';

const editableFields = { id: true, monthKey: true, category: true, amountCents: true, currency: true } as const;

export async function readOperatorFixedCostsInTx(tx: Tx, monthKey: string) {
    const entries = await tx.operatorFixedCostEntry.findMany({
        where: { monthKey }, orderBy: [{ category: 'asc' }, { id: 'asc' }], select: editableFields,
    });
    return { entries };
}

export async function readOperatorFixedCosts(monthKey: string) {
    const entries = await db.operatorFixedCostEntry.findMany({
        where: { monthKey }, orderBy: [{ category: 'asc' }, { id: 'asc' }], select: editableFields,
    });
    return { entries };
}

/** Repeated saves with the same entry ID and values leave the costs and audit unchanged. */
export async function applyOperatorFixedCost(actorAccountId: string, input: HomeEconomicsFixedCostsApplyInputV1) {
    return inTx(async tx => {
        const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
            actorAccountId, request: { operation: 'manage_home_settings' },
        });
        if (authorization.status === 'rejected') return { status: 'forbidden' } as const;
        const id = input.operation === 'set' ? input.entry.id : input.id;
        if (input.operation === 'set') {
            const { id: _id, ...data } = input.entry;
            const current = await tx.operatorFixedCostEntry.findUnique({ where: { id }, select: editableFields });
            if (current && current.monthKey === data.monthKey && current.category === data.category
                && current.amountCents === data.amountCents && current.currency === data.currency) {
                return { status: 'applied', changed: false } as const;
            }
            await tx.operatorFixedCostEntry.upsert({ where: { id }, create: { id, ...data }, update: data });
        } else {
            const removed = await tx.operatorFixedCostEntry.deleteMany({ where: { id } });
            if (removed.count === 0) return { status: 'applied', changed: false } as const;
        }
        await recordHomeAdministrationEventInTx(tx, {
            actor: { kind: 'account', accountId: actorAccountId }, target: null,
            detail: { action: 'economics.fixedCosts.apply', summary: { id, operation: input.operation } },
        });
        return { status: 'applied', changed: true } as const;
    }, { isolationLevel: 'Serializable' });
}
