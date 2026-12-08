import { z } from 'zod';
import { ScheduledArtifactKeyHandoffSchema } from '@/app/artifacts/scheduledArtifactBlobCustody';

export const StoredCloudMediaHandoffSchema = z.strictObject({
    handoff: ScheduledArtifactKeyHandoffSchema,
    ownerAccountId: z.string().min(1),
    storedSizeBytes: z.number().int().nonnegative(),
});

export const StoredCloudMediaHandoffsSchema = z.array(StoredCloudMediaHandoffSchema);
export type StoredCloudMediaHandoff = z.infer<typeof StoredCloudMediaHandoffSchema>;
