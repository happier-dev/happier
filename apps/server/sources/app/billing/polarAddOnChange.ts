import { randomUUID } from 'node:crypto';

import { AlwaysOnAddOnV1Schema, type AlwaysOnAddOnV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { lockAlwaysOnCapacityInTx } from '@/app/plans/accountPlanAddOns';
import {
    alwaysOnLimitFailure, alwaysOnUnitsPerPack, countAccountManagedServersInTx, countAccountServerMonitorsInTx,
    readAccountAlwaysOnCapacityInTx,
} from '@/app/plans/accountPlanEntitlement';
import { resolveLimitTable, type LimitTable } from '@/app/plans/accountLimits';
import {
    admittedAlwaysOnChangePhases, ALWAYS_ON_CHANGE_PHASE, decodePendingAlwaysOnAddOnChange,
    readPendingAlwaysOnAddOnChangesInTx, type PendingAlwaysOnAddOnChange, type PolarAddOnEffect,
} from '@/app/plans/alwaysOnAddOnChange';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { log } from '@/utils/logging/log';

import { readPolarAddOnEffect, type ObservedAlwaysOnAddOnChanges } from './polarAddOnSnapshot';
import { PolarRequestError, type PolarClient, type PolarSubscription } from './polarClient';
import { applyConfirmedPolarAddOnResizeInTx, readPolarAddOnSubscription } from './reconcileBilling';

type PolarAddOnClient = Pick<PolarClient, 'listSubscriptionsForRef' | 'revokeSubscription'> & Readonly<{
    changeSubscriptionUnits?: (id: string, units: number) => Promise<{ units: number }>;
}>;
type AddOnConfig = NonNullable<NonNullable<Extract<LimitTable, { ok: true }>['config']>['alwaysOn']>;
type AddOnSubscription = Exclude<ReturnType<typeof readPolarAddOnSubscription>, null>;
type ChangeInput = Readonly<{ accountId: string; addOn: AlwaysOnAddOnV1; productId: string; units: number }>;

async function underCapacityLock<T>(accountId: string, run: (tx: Tx) => Promise<T>) {
    return await inTx(async tx => {
        await lockAlwaysOnCapacityInTx(tx, [accountId]);
        return await run(tx);
    }, { isolationLevel: "Serializable" });
}

/** A read-only preflight can be superseded. Only one provider effect can be admitted for this add-on. */
export async function beginPolarAddOnChange(input: ChangeInput & Readonly<{ table: LimitTable }>) {
    return await underCapacityLock(input.accountId, async tx => {
        const key = { accountId: input.accountId, productId: input.productId };
        const prior = await tx.alwaysOnAddOnChange.findUnique({ where: { accountId_productId: key } });
        if (prior && prior.phase !== ALWAYS_ON_CHANGE_PHASE.preflight) {
            const change = decodePendingAlwaysOnAddOnChange(prior);
            return change.units === input.units
                ? { kind: 'resume' as const, change } : { kind: 'pending' as const };
        }
        // Preserve the early paid-tier refusal before using Polar. Admission still
        // checks the current capacity after that provider read.
        if (input.units > 0) {
            const capacity = await readAccountAlwaysOnCapacityInTx(
                tx, input.accountId, input.table, await readTransactionDatabaseTime(tx),
            );
            if (capacity?.status !== 'active') return { kind: 'unavailable' as const };
        }
        const id = randomUUID();
        const data = { id, addOn: input.addOn, units: BigInt(input.units), phase: ALWAYS_ON_CHANGE_PHASE.preflight };
        await tx.alwaysOnAddOnChange.upsert({ where: { accountId_productId: key }, create: { ...key, ...data }, update: data });
        return { kind: 'preflight' as const, id };
    });
}

export async function finishPolarAddOnPreflight(id: string): Promise<void> {
    await db.alwaysOnAddOnChange.deleteMany({ where: { id, phase: ALWAYS_ON_CHANGE_PHASE.preflight } });
}

/** Freeze the exact effect and reserve its capacity in the same transaction as the occupancy decision. */
export async function admitPolarAddOnChange(input: Readonly<{
    id: string;
    accountId: string;
    table: LimitTable;
    subscription: AddOnSubscription;
    /** False once the operator turned Plans off: a person can still lower or end what they have. */
    increasesOffered: boolean;
    acceptIncreaseInTx: (tx: Tx) => Promise<void>;
}>) {
    return await underCapacityLock(input.accountId, async tx => {
        const preflight = await tx.alwaysOnAddOnChange.findUnique({ where: { id: input.id } });
        if (preflight?.phase !== ALWAYS_ON_CHANGE_PHASE.preflight) return { kind: 'pending' as const };
        const addOn = AlwaysOnAddOnV1Schema.parse(preflight.addOn);
        const productId = preflight.productId;
        const units = Number(preflight.units);
        const capacity = await readAccountAlwaysOnCapacityInTx(tx, input.accountId, input.table, await readTransactionDatabaseTime(tx));
        if (!capacity || (capacity.status !== 'active' && units > 0)) return { kind: 'unavailable' as const };
        const lowering = units < Math.max(input.subscription?.units ?? 0, capacity[addOn].addOnUnits);
        if (lowering) {
            const active = await (addOn === 'managedServers'
                ? countAccountManagedServersInTx(tx, input.accountId)
                : countAccountServerMonitorsInTx(tx, input.accountId));
            if ((capacity[addOn].included ?? 0) + units * alwaysOnUnitsPerPack(addOn) < active) {
                return { kind: 'refused' as const, failure: alwaysOnLimitFailure(capacity, addOn, active) };
            }
        }
        const subscription = input.subscription;
        if (units > (subscription?.units ?? 0)) {
            if (!input.increasesOffered) return { kind: 'unavailable' as const };
            await input.acceptIncreaseInTx(tx);
        }
        if (!subscription && units > 0) return { kind: 'checkout' as const, productId };
        const effect: PolarAddOnEffect = {
            primaryId: units > 0 ? subscription?.id ?? null : null,
            patchPrimary: units > 0 && subscription !== undefined && subscription.primaryUnits !== units,
            lowering,
            revoke: subscription ? [...(units === 0 ? [subscription.id] : []), ...subscription.duplicateIds] : [],
        };
        const row = await tx.alwaysOnAddOnChange.update({
            where: { id: input.id }, data: { phase: ALWAYS_ON_CHANGE_PHASE.admitted, effect },
        });
        return { kind: 'admitted' as const, change: decodePendingAlwaysOnAddOnChange(row) };
    });
}

/** Only provider-confirmed facts can replace the verified grant; pending capacity ends in that write. */
async function settleChange(
    change: PendingAlwaysOnAddOnChange,
    addOns: AddOnConfig | undefined,
    units: number | undefined,
    onlyDecrease = false,
) {
    await underCapacityLock(change.accountId, async tx => {
        const removed = await tx.alwaysOnAddOnChange.deleteMany({ where: { id: change.id } });
        if (removed.count === 0) return;
        if (units !== undefined && addOns?.[change.addOn].polarProductId === change.productId) {
            await applyConfirmedPolarAddOnResizeInTx(tx, {
                accountId: change.accountId, addOn: change.addOn, addOns, units, onlyDecrease,
            });
        }
    });
}

export async function completePolarAddOnChange(input: Readonly<{
    change: PendingAlwaysOnAddOnChange;
    polar: PolarAddOnClient;
    addOns?: AddOnConfig;
    subscriptions: readonly PolarSubscription[];
}>): Promise<'pending' | 'updated' | 'rejected' | 'payment_failed'> {
    const { addOns, change, polar, subscriptions } = input;
    const facts = readPolarAddOnEffect(change, subscriptions);
    const { primaryId, patchPrimary, lowering } = change.effect;
    if (facts.primaryGone) {
        const remaining = readPolarAddOnSubscription(subscriptions, change.productId);
        if (remaining === null) return 'pending';
        await settleChange(change, addOns, lowering ? remaining?.units ?? 0 : undefined, true);
        return 'rejected';
    }
    if (!facts.unitsConfirmed) {
        if (!primaryId || !patchPrimary || !polar.changeSubscriptionUnits) return 'pending';
        const claimed = await db.alwaysOnAddOnChange.updateMany({
            where: { id: change.id, phase: ALWAYS_ON_CHANGE_PHASE.admitted },
            data: { phase: ALWAYS_ON_CHANGE_PHASE.patchDispatched },
        });
        if (claimed.count === 0) return 'pending';
        try {
            const result = await polar.changeSubscriptionUnits(primaryId, change.units);
            if (result.units !== change.units) return 'pending';
        } catch (error) {
            // A declined payment (402) or invalid PATCH body (422) leaves the quantity
            // unchanged. An unconfirmed PATCH keeps its target reserved for reconciliation.
            if (error instanceof PolarRequestError && (error.status === 402 || error.status === 422)) {
                await db.alwaysOnAddOnChange.deleteMany({ where: { id: change.id } });
                return error.status === 402 ? 'payment_failed' : 'rejected';
            }
            throw error;
        }
    }
    let latest = subscriptions;
    for (const id of facts.openRevocations) {
        if (!polar.revokeSubscription) return 'pending';
        try {
            await polar.revokeSubscription(id);
        } catch (error) {
            if (!(error instanceof PolarRequestError) || (error.status !== 403 && error.status !== 404)) throw error;
            latest = await polar.listSubscriptionsForRef(change.accountId, 'units');
            if (readPolarAddOnEffect(change, latest).openRevocations.includes(id)) throw error;
        }
    }
    // A replacement may have appeared since admission. The frozen effect excludes it,
    // and its verified capacity survives settlement of the original subscriptions.
    const affectedIds = new Set([primaryId, ...change.effect.revoke]);
    const remaining = readPolarAddOnSubscription(latest.filter(subscription => !affectedIds.has(subscription.id)), change.productId);
    // Lapsed-plan cleanup revokes old subscriptions without issuing new grants.
    const confirmedUnits = lowering || change.units > 0 ? change.units + (remaining?.units ?? 0) : undefined;
    await settleChange(change, addOns, confirmedUnits);
    return 'updated';
}

export async function recoverPendingPolarAddOnChanges(
    snapshot: ObservedAlwaysOnAddOnChanges, deps: Readonly<{ polar: PolarAddOnClient; env: NodeJS.ProcessEnv }>,
): Promise<void> {
    const { accountId, subscriptions, observedChangeIds } = snapshot;
    const pending = await readPendingAlwaysOnAddOnChangesInTx(db, accountId);
    const table = resolveLimitTable(deps.env);
    const addOns = table.ok ? table.config?.alwaysOn ?? undefined : undefined;
    for (const change of pending) {
        if (!observedChangeIds.includes(change.id)) continue;
        const result = await completePolarAddOnChange({ polar: deps.polar, addOns, change, subscriptions });
        if (result === 'pending') {
            log({
                module: 'billing', level: 'warn', accountId, addOn: change.addOn,
                subscriptionId: change.effect.primaryId, targetUnits: change.units,
            }, 'Always-On add-on change awaits Polar confirmation');
        }
    }
}
