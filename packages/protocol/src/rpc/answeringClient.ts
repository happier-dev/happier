import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeviceLabelSchema } from '../auth/deviceLabel.js';

/** Closed answering-client routing input; socket ids expire on reconnect. */
export const SocketRpcAnsweringClientV1Schema = lazyZodSchema(() => z.strictObject({
  clientId: z.optional(z.string().check(z.minLength(1))),
  sessionId: z.optional(z.string().check(z.minLength(1))),
  requireSingle: z.optional(z.literal(true)),
  includeCandidates: z.optional(z.literal(true)),
}));
export type SocketRpcAnsweringClientV1 = Readonly<z.infer<typeof SocketRpcAnsweringClientV1Schema>>;
/** Ephemeral, non-content receiver facts; labels remain unknown when not advertised. */
export const SocketRpcAnsweringClientCandidateV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)),
  deviceLabel: DeviceLabelSchema,
  state: z.optional(z.strictObject({ computer: z.boolean(), focused: z.boolean(),
    lastFocusedAt: z.optional(z.number().check(z.nonnegative())) })),
}));
export const SocketRpcAnsweringClientCandidatesV1Schema = lazyZodSchema(() => z.array(SocketRpcAnsweringClientCandidateV1Schema));
export type SocketRpcAnsweringClientCandidateV1 = Readonly<z.infer<typeof SocketRpcAnsweringClientCandidateV1Schema>>;

/** Optional receiver metadata attached to selected client Action results. */
export const socketRpcAnsweringClientResultFieldsV1 = {
  answeringClientId: z.optional(z.string().check(z.minLength(1))),
  answeringClientIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  answeringClients: z.optional(SocketRpcAnsweringClientCandidatesV1Schema),
};

/** Live app-socket routing hints; they confer no Session authority. */
export const UiFocusStateV1Schema = lazyZodSchema(() => z.strictObject({
  computer: z.boolean(), focused: z.boolean(),
  sessionIds: z.optional(z.array(z.string().check(z.minLength(1)))),
}));
export type UiFocusStateV1 = z.infer<typeof UiFocusStateV1Schema>;
