import { z } from 'zod';
import { lazySchema } from '../lazySchema.js';

export const FiniteSessionRetentionPolicySchema = lazySchema(() => z.strictObject({
  mode: z.literal(['delete_inactive', 'remove_cloud_copy']),
  inactivityDays: z.number().int().min(1),
}));

export const ServerRetentionDomainPolicyV2Schema = lazySchema(() => z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('keep_forever') }),
  z.strictObject({ mode: z.literal('delete_older_than'), days: z.number().int().min(1) }),
  FiniteSessionRetentionPolicySchema,
]));

export const ServerRetentionDomainV2Schema = lazySchema(() => z.strictObject({
  id: z.string().trim().min(1),
  policy: ServerRetentionDomainPolicyV2Schema,
}));

export const ServerRetentionPolicyV2Schema = lazySchema(() => z.strictObject({
  version: z.literal(2),
  enabled: z.boolean(),
  complete: z.literal(true),
  domains: z.array(ServerRetentionDomainV2Schema),
}));

export type ServerRetentionDomainPolicyV2 = z.infer<typeof ServerRetentionDomainPolicyV2Schema>;
export type ServerRetentionDomainV2 = z.infer<typeof ServerRetentionDomainV2Schema>;
export type ServerRetentionPolicyV2 = z.infer<typeof ServerRetentionPolicyV2Schema>;
