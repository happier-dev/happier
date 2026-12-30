import { z } from 'zod/mini';

export { MANAGED_ACQUIRE_ACTION_ID_V1 as BROKER_RENTAL_START_ACTION } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { BrokerJobV1Schema, type BrokerEntryHeaderV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerRentalManagedIdsV1Schema as managedIds } from '@happier-dev/protocol/broker/brokerRentalCloseV1';
import { DeploymentBrokerAccountCloseV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { BrokerHomeComputeTermsV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';
export { BrokerHomeComputeTermsV1Schema as BrokerRentalTermsV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';

export const BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1 = '/internal/v1/broker/rentals/providers/withdraw';

/** A Home-managed provider uses the entry ID as the provider ID at every version. */
export function isHomeManagedBrokerRentalEntry(entry: BrokerEntryHeaderV1): boolean {
    const rental = BrokerHomeComputeTermsV1Schema.safeParse(entry.settings.rental);
    return rental.success && rental.data.provider.id === entry.entryId;
}

import { BrokerRentalLeaseV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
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
    z.strictObject({ kind: z.literal('rental-control'), command: z.literal('wake'), managedIds, lease: BrokerRentalLeaseV1Schema }),
    z.strictObject({ kind: z.literal('rental-control'), command: z.literal('extend'), managedIds, storageMs: positiveDate }),
    z.strictObject({ kind: z.literal('rental-control'), command: z.literal('repair'), managedIds })
        .check(z.refine(input => input.managedIds.length === 1)),
]);

export { BrokerRentalCloseInputV1Schema } from '@happier-dev/protocol/broker/brokerRentalCloseV1';
export const BrokerRentalAccountCloseV1Schema = z.extend(DeploymentBrokerAccountCloseV1Schema, { rentalPress: BrokerJobV1Schema });

export const BrokerRentalHomeControlV1Schema = z.strictObject({
    homeId: z.string(), command: z.enum(['pause', 'run-finished', 'due']), managedIds,
    lease: z.optional(BrokerRentalLeaseV1Schema),
    expiredStart: z.optional(z.strictObject({
        accountId: z.string(), operationId: z.uuid(), entryIndex: z.int().check(z.nonnegative()), expiresAt: positiveDate,
    })),
}).check(z.refine(input => (!input.lease && !input.expiredStart) || (input.command === 'due' && input.managedIds.length === 1)));
export const BROKER_RENTAL_HOME_PATH_V1 = '/internal/v1/broker/rentals/lifecycle';

export const BrokerRentalAbandonmentV1Schema = z.strictObject({
    kind: z.literal('rental-entry-abandon'), command: z.enum(['preview', 'remove']),
    managedIds: z.optional(z.array(z.uuid()).check(z.refine(ids => ids.every((id, i) => i === 0 || ids[i - 1]! < id)))),
});
