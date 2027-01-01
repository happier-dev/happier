import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { AnyClientUpgradeRequiredV1Schema } from '../clientCompatibility/upgradeRequiredV1.js';
import { MachineEncodedWriteBasisV1Schema } from './machineContentKeyTransitionV1.js';
export { MachineIsolationV1Schema, readMachineIsolationV1, type MachineIsolationV1 } from './machineIsolationV1.js';

export const MachineUpdateMetadataRequestSchema = lazyZodSchema(() => z.strictObject({
    ...MachineEncodedWriteBasisV1Schema.shape,
    machineId: z.optional(z.string().check(z.minLength(1))),
    metadata: z.string(),
  }));

export type MachineUpdateMetadataRequest = z.infer<
  typeof MachineUpdateMetadataRequestSchema
>;

const MachineUpdateMetadataResultResponseSchema = z.discriminatedUnion('result', [
  z.strictObject({ result: z.literal('key-mismatch') }),
  z.strictObject({
    result: z.literal('error'),
    message: z.optional(z.string()),
  }),
  z.strictObject({
    result: z.literal('version-mismatch'),
    version: z.number().check(z.int(), z.nonnegative()),
    metadata: z.string(),
  }),
  z.strictObject({
    result: z.literal('success'),
    version: z.number().check(z.int(), z.nonnegative()),
    metadata: z.optional(z.string()),
  }),
]);

export const MachineUpdateMetadataResponseSchema = createAnswerReadSchema(z.union([
  MachineUpdateMetadataResultResponseSchema,
  AnyClientUpgradeRequiredV1Schema,
]));

export type MachineUpdateMetadataResponse = z.infer<
  typeof MachineUpdateMetadataResponseSchema
>;

export const MachineUpdateStateRequestSchema = lazyZodSchema(() => z.strictObject({
  ...MachineEncodedWriteBasisV1Schema.shape,
  machineId: z.optional(z.string().check(z.minLength(1))),
  daemonState: z.string(),
}));
export type MachineUpdateStateRequest = z.infer<typeof MachineUpdateStateRequestSchema>;

export const MachineUpdateStateResponseSchema = z.union([
  z.discriminatedUnion('result', [
    z.strictObject({ result: z.literal('key-mismatch') }),
    z.strictObject({ result: z.literal('error'), message: z.optional(z.string()) }),
    z.strictObject({ result: z.literal('version-mismatch'), version: z.number().check(z.int(), z.nonnegative()), daemonState: z.nullable(z.string()) }),
    z.strictObject({ result: z.literal('success'), version: z.number().check(z.int(), z.nonnegative()), daemonState: z.optional(z.nullable(z.string())) }),
  ]),
  AnyClientUpgradeRequiredV1Schema,
]);
export type MachineUpdateStateResponse = z.infer<typeof MachineUpdateStateResponseSchema>;
