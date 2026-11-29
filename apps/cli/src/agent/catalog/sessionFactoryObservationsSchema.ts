import { z } from 'zod/mini';

/** Executable factory facts carried only by the parent's private effect pipe. */
export const AgentSessionFactoryObservationsSchema = z.record(z.string(), z.nullable(z.strictObject({
  nativeAuthenticationRequired: z.boolean(),
})));
export type AgentSessionFactoryObservations = z.infer<typeof AgentSessionFactoryObservationsSchema>;
