import { z } from 'zod';
import { ScheduledArtifactMediaHandoffSchema } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';

export const StoredCloudMediaHandoffSchema = z.strictObject({
    handoff: ScheduledArtifactMediaHandoffSchema,
    ownerAccountId: z.string().min(1),
    storedSizeBytes: z.number().int().nonnegative(),
});

export const StoredCloudMediaHandoffsSchema = z.array(StoredCloudMediaHandoffSchema);
export type StoredCloudMediaHandoff = z.infer<typeof StoredCloudMediaHandoffSchema>;
