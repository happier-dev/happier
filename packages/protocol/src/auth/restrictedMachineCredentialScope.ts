import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

const scopeIdentifier = z.string().check(z.trim(), z.minLength(1), z.maxLength(512));

export const RestrictedMachineCredentialScopeV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  homeId: scopeIdentifier,
  machineId: scopeIdentifier,
  installationId: scopeIdentifier,
  managedEnrollment: z.optional(z.strictObject({ managedId: scopeIdentifier, requestId: scopeIdentifier })),
}));
export type RestrictedMachineCredentialScopeV1 = z.infer<typeof RestrictedMachineCredentialScopeV1Schema>;

/** The account credential codec cannot target a Restricted installation. The existing Session birth codec carries scoped material. */
export function readRestrictedRequesterAccountRefusalV1(
  binding: Readonly<{ restrictedTarget?: true; restrictedSessionSpawnCodec?: true }>,
  carrier: 'account_credentials' | 'forwarded_context',
) {
  if (!binding.restrictedTarget || (carrier === 'forwarded_context' && binding.restrictedSessionSpawnCodec)) return null;
  return { ok: false, errorCode: 'requester_account_material_unavailable',
    error: 'requester_account_material_unavailable', effectAttempted: false } as const satisfies ActionExecuteFailure;
}
