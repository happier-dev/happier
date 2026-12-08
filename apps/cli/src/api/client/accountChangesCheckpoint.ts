import { z } from 'zod/mini';

const scope = {
    accountId: z.string().check(z.minLength(1)),
    serverHttpBaseUrl: z.string().check(z.minLength(1)),
    after: z.int().check(z.gte(0)),
};

/** An applied Account feed position captured before the Session birth transaction. */
export const SessionAccountChangesCheckpointSchema = z.strictObject({ ...scope, sessionId: z.string().check(z.minLength(1)) });
export type SessionAccountChangesCheckpoint = z.infer<typeof SessionAccountChangesCheckpointSchema>;
export type AccountChangesCheckpoint = Omit<SessionAccountChangesCheckpoint, 'sessionId'>;
