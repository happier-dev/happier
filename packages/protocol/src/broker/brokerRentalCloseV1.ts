import { BrokerEntrySuccessV1Schema } from './brokerJobV1.js';
import { DeploymentIdentifierV1Schema, DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const BrokerRentalManagedIdsV1Schema = z.array(z.uuid()).check(z.minLength(1), z.refine(ids => ids.every((id, i) => i === 0 || ids[i - 1]! < id)));
export const BrokerRentalCloseInputV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('rental-control'), command: z.literal('close'), managedIds: BrokerRentalManagedIdsV1Schema,
}));

export const BROKER_RENTAL_CLOSE_PREVIEW_PATH_V1 = '/internal/v1/broker/rentals/account-close-preview';

export const BrokerRentalClosePreviewRequestV1Schema = lazyZodSchema(() => z.strictObject({
    homeId: DeploymentIdentifierV1Schema, accountId: DeploymentIdentifierV1Schema,
}));

export const BrokerRentalCloseSigningProjectionV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('sign'),
    brokerId: DeploymentIdentifierV1Schema,
    expiresAt: DeploymentTimestampV1Schema,
    rentals: z.array(z.strictObject({ managedId: z.uuid(), entryDigest: BrokerEntrySuccessV1Schema.shape.entryDigest }))
        .check(z.minLength(1), z.refine(rows => rows.every((row, i) => i === 0 || rows[i - 1]!.managedId < row.managedId))),
}));
export type BrokerRentalCloseSigningProjectionV1 = z.output<typeof BrokerRentalCloseSigningProjectionV1Schema>;

export const BrokerRentalClosePreviewResponseV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true), rentalClose: z.nullable(BrokerRentalCloseSigningProjectionV1Schema),
}));

export const BrokerRentalClosePreviewV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    BrokerRentalCloseSigningProjectionV1Schema,
    z.strictObject({ kind: z.literal('unavailable'), errorCode: z.string().check(z.minLength(1)) }),
]));
export type BrokerRentalClosePreviewV1 = z.output<typeof BrokerRentalClosePreviewV1Schema>;
