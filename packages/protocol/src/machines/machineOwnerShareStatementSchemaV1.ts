import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '../crypto/accountScopedCipherEnvelope.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ShareStatementV1Schema } from '../teams/shareStatementV1.js';
import { z } from '../zodRuntimePolicy.js';

const IdentityPart = z.string().check(z.minLength(1));

export const MachineOwnerShareStatementV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  homeId: IdentityPart,
  accountId: IdentityPart,
  machineId: IdentityPart,
  installationId: IdentityPart,
  use: z.nullable(ShareStatementV1Schema),
  manage: z.nullable(ShareStatementV1Schema),
}).check(z.refine(record => record.use !== null || record.manage !== null)));

export type MachineOwnerShareStatementV1 = z.infer<typeof MachineOwnerShareStatementV1Schema>;
export type MachineOwnerShareIdentityV1 = Pick<MachineOwnerShareStatementV1, 'homeId' | 'accountId' | 'machineId' | 'installationId'>;

export const MachineOwnerShareStatementEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  t: z.literal('encrypted'),
  c: z.string().check(z.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)),
}));

export type MachineOwnerShareStatementEnvelopeV1 = z.infer<typeof MachineOwnerShareStatementEnvelopeV1Schema>;
