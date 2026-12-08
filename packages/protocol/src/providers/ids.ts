import { z } from '../zodRuntimePolicy.js';

import { canonicalBoundedRecordKeySchema } from '../common/canonicalRecordKey.js';

export const ProviderConnectionIdSchema = canonicalBoundedRecordKeySchema(256).brand<'ProviderConnectionId'>();
export type ProviderConnectionId = z.infer<typeof ProviderConnectionIdSchema>;

export const ProviderContributionKeySchema = canonicalBoundedRecordKeySchema(512);
export type ProviderContributionKey = z.infer<typeof ProviderContributionKeySchema>;

export const ProviderLocalIdSchema = canonicalBoundedRecordKeySchema(128).check(z.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u));

export const ProviderMachineIdSchema = canonicalBoundedRecordKeySchema(256);

export const ProviderAgentTargetKeySchema = canonicalBoundedRecordKeySchema(256);

export const ProviderModelIdSchema = z.string().check(
  z.minLength(1),
  z.refine(value => value === value.trim(), 'Model id must not have surrounding whitespace'),
  z.refine(value => !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value), 'Model id must contain valid Unicode without controls or line separators'),
);
