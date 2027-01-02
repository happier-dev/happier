import { z } from 'zod/mini';

export { MANAGED_ACQUIRE_ACTION_ID_V1 as BROKER_RENTAL_START_ACTION } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { BrokerEntrySuccessV1Schema, BrokerJobV1Schema, type BrokerEntryHeaderV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerRentalManagedIdsV1Schema as managedIds } from '@happier-dev/protocol/broker/brokerRentalCloseV1';
import { DeploymentBrokerAccountCloseV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { ManagedBrokerRentalAnswerV1Schema, ManagedInventoryDeleteInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineProvisionerInventoryDeletionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { HomeComputeInventoryItemV1Schema } from '@happier-dev/protocol/home/governance';
import { BrokerHomeComputeTermsV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';
export { BrokerHomeComputeTermsV1Schema as BrokerRentalTermsV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';

export const BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1 = '/internal/v1/broker/rentals/providers/withdraw';

/** A Home-managed provider uses the entry ID as the provider ID at every version. */
export function isHomeManagedBrokerRentalEntry(entry: BrokerEntryHeaderV1): boolean {
    const rental = BrokerHomeComputeTermsV1Schema.safeParse(entry.settings.rental);
    return rental.success && rental.data.provider.id === entry.entryId;
}

import { BrokerRentalLeaseV1Schema, BrokerRentalWakeLeaseV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
export { BrokerRentalLeaseV1Schema };

const positiveDate = z.int().check(z.positive(), z.lte(8_640_000_000_000_000));
export {
    BrokerRentalRetentionV1Schema, BrokerRentalStartV1Schema, brokerRentalOperandContext,
    type BrokerRentalStartV1,
} from '@happier-dev/protocol/broker/brokerRentalStartV1';

export const BrokerRentalControlV1Schema = z.discriminatedUnion('command', [
    z.strictObject({ kind: z.literal('rental-control'), command: z.enum(['inspect', 'lookup']), managedIds }),
    z.strictObject({ kind: z.literal('rental-control'), command: z.literal('delete'), managedIds,
        authority: z.optional(z.literal('rental-withdrawal')) }).check(z.refine(input => !input.authority || input.managedIds.length === 1)),
    z.strictObject({ kind: z.literal('rental-control'), command: z.literal('wake'), managedIds, lease: BrokerRentalWakeLeaseV1Schema }),
    z.strictObject({ kind: z.literal('rental-control'), command: z.literal('extend'), managedIds, storageMs: positiveDate }),
    z.strictObject({ kind: z.literal('rental-control'), command: z.literal('repair'), managedIds })
        .check(z.refine(input => input.managedIds.length === 1)),
]);

export { BrokerRentalCloseInputV1Schema } from '@happier-dev/protocol/broker/brokerRentalCloseV1';
export const BrokerRentalAccountCloseV1Schema = z.extend(DeploymentBrokerAccountCloseV1Schema, { rentalPress: BrokerJobV1Schema });

export const BrokerRentalHomeControlV1Schema = z.strictObject({
    homeId: z.string(), command: z.enum(['pause', 'run-finished', 'due']), managedIds: z.union([managedIds, z.tuple([])]),
    lease: z.optional(BrokerRentalLeaseV1Schema),
    start: z.optional(z.strictObject({
        accountId: z.string(), operationId: z.uuid(), entryIndex: z.int().check(z.nonnegative()), expiresAt: positiveDate,
    })),
    wake: z.optional(z.strictObject({ lease: BrokerRentalWakeLeaseV1Schema })),
}).check(z.refine(input => {
    const controls = [input.lease, input.start, input.wake].filter(Boolean).length;
    if (input.managedIds.length === 0) return input.command === 'due' && controls === 0;
    return controls === 0 || (controls === 1 && input.command === 'due' && input.managedIds.length === 1);
}));
const lifecycleDates = { nextAt: z.optional(z.nullable(positiveDate)), deleteAt: z.optional(z.nullable(positiveDate)) };

const lifecycleResult = z.strictObject({ rentals: z.array(z.union([
    z.strictObject({ managedId: z.uuid(), availability: z.literal('present'), power: z.enum(['stopped', 'suspended']),
        pausedAt: positiveDate, deleteAt: positiveDate, nextAt: positiveDate, startedAt: z.optional(positiveDate) }),
    z.strictObject({ managedId: z.uuid(), availability: z.literal('present'), power: z.literal('running'),
        ...lifecycleDates, renewAt: z.optional(positiveDate), startedAt: z.optional(positiveDate) }),
    z.strictObject({ managedId: z.uuid(), availability: z.literal('absent'), ...lifecycleDates,
        pausedAt: z.optional(positiveDate), startedAt: z.optional(positiveDate) }),
    z.strictObject({ managedId: z.uuid(), availability: z.optional(z.literal('pending')), ...lifecycleDates }),
])) });

export const BrokerRentalHomeControlSuccessV1Schema = z.strictObject({
    ok: z.literal(true),
    result: z.union([lifecycleResult, z.extend(lifecycleResult, { startAnswer: ManagedBrokerRentalAnswerV1Schema })]),
});

export const BrokerRentalWakeAbsenceV1Schema = z.strictObject({
    definiteAbsence: z.literal(true), endedAt: z.optional(positiveDate), startedAt: z.optional(positiveDate),
});

export const BrokerRentalStandingSuccessV1Schema = z.strictObject({
    ok: z.literal(true),
    result: z.strictObject({ standingManagedIds: z.array(z.uuid()) }),
});

const inventoryItem = z.pick(HomeComputeInventoryItemV1Schema, { managedId: true, nativeId: true });
const inventoryDeletionGone = z.strictObject({ kind: z.literal('gone') });
const inventoryDeleteSettled = z.union([
    inventoryDeletionGone, MachineProvisionerInventoryDeletionV1Schema.def.options[1],
]);
export const BrokerRentalInventoryDeleteOutcomeV1Schema = z.strictObject({
    ok: z.literal(true), target: ManagedInventoryDeleteInputV1Schema,
    deletion: z.union([inventoryDeletionGone, MachineProvisionerInventoryDeletionV1Schema]),
});
export const BrokerRentalInventoryDeleteSuccessV1Schema = z.strictObject({
    ok: z.literal(true),
    deletion: z.union([inventoryDeleteSettled, z.strictObject({ kind: z.literal('pending'), operation: z.uuid() })]),
});
export const BrokerRentalInventoryDeleteV1Schema = z.strictObject({
    command: z.literal('inventory-delete'), job: BrokerJobV1Schema,
});

export const BrokerRentalInventoryReadV1Schema = z.strictObject({
    command: z.literal('inventory'), homeId: z.string(), providerId: z.uuid(), teamId: z.optional(z.string()),
    entryDigest: BrokerEntrySuccessV1Schema.shape.entryDigest, pending: z.optional(z.array(z.uuid())),
});

export const BrokerRentalInventoryReadSuccessV1Schema = z.strictObject({
    ok: z.literal(true),
    pages: z.array(z.array(inventoryItem)),
    settled: z.array(z.strictObject({ operation: z.uuid(), deletion: inventoryDeleteSettled })),
});

export const BROKER_RENTAL_HOME_PATH_V1 = '/internal/v1/broker/rentals/lifecycle';

export const BrokerRentalAbandonmentV1Schema = z.strictObject({
    kind: z.literal('rental-entry-abandon'), command: z.enum(['preview', 'remove']),
    managedIds: z.optional(z.array(z.uuid()).check(z.refine(ids => ids.every((id, i) => i === 0 || ids[i - 1]! < id)))),
});
