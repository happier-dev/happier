import { z } from "zod/mini";

import { ConnectedServiceIdSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { ConnectedServiceQuotaRecoveryCreditDetailsByIdV1Schema, SealedConnectedServiceQuotaSnapshotV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { ProviderAccountUsageRecordWriteV1Schema } from '@happier-dev/protocol/connect/accountUsage';
import { ProviderAccountSubscriptionV1Schema } from '@happier-dev/protocol/connect/accountSubscription';
import { ProviderAccountUsagePageProjectionMetadataV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { ProviderAccountUsageDaySummaryWriteV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';

export const ProviderAccountUsageRecordMetadataSchema = z.strictObject({
    daySummaryPendingDays: z.optional(z.array(ProviderAccountUsageDaySummaryWriteV1Schema.shape.dayStartAtMs)),
    pageProjection: ProviderAccountUsagePageProjectionMetadataV1Schema,
    materialFingerprint: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
    subscription: z.optional(ProviderAccountSubscriptionV1Schema),
    recoveryCreditDetails: z.optional(ConnectedServiceQuotaRecoveryCreditDetailsByIdV1Schema),
    legacyQuotaCompatibilityProjections: z.optional(z.array(z.strictObject({
        source: z.strictObject({
            serviceId: ConnectedServiceIdSchema,
            profileId: z.string().check(z.minLength(1), z.maxLength(128)),
            bindingKind: z.literal("profile"),
        }),
        providerAccountUsageFetchedAt:
            z.number().check(z.int(), z.nonnegative()),
        sealed: SealedConnectedServiceQuotaSnapshotV1Schema,
    }))),
});

export const UpsertProviderAccountUsageRecordSchema = z.safeExtend(ProviderAccountUsageRecordWriteV1Schema, {
    accountId: z.string().check(z.trim(), z.minLength(1)),
    metadata: z.optional(ProviderAccountUsageRecordMetadataSchema),
});
