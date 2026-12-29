import { AccountRecoveryRotationBindingV1Schema } from '../auth/accountRecoveryRotationBindingSchemaV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { AccountPqEnrollmentV1Schema } from './accountPqEnrollmentSchemasV1.js';

export const AccountPqCurrentBindingProofSchema = lazyZodSchema(() => z.union([
    AccountPqEnrollmentV1Schema, AccountRecoveryRotationBindingV1Schema,
]));
export type AccountPqCurrentBindingProof = z.infer<typeof AccountPqCurrentBindingProofSchema>;
export type AccountPqCurrentBinding = AccountPqCurrentBindingProof['binding'];
