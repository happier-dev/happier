import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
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

/** Signed scoped codecs carry only installation-specific Action material. */
export function readRestrictedRequesterAccountRefusalV1(
  binding: Readonly<{
    restrictedTarget?: true;
    restrictedSessionSpawnCodec?: true;
    telemetryCollectorCodec?: true;
    managedAcquireDelegation?: true;
    actionId?: string;
    accountId?: string;
    custodianAccountId?: string;
  }>,
  carrier: 'account_credentials' | 'forwarded_context',
) {
  // Home derives delegation from the preset. An Account or terminal root sent
  // to its foreign controller carries the acquisition codec for that receiver.
  const delegatedAcquire = binding.actionId === MANAGED_ACQUIRE_ACTION_ID_V1 && binding.managedAcquireDelegation === true
    && 'authentication' in binding && binding.accountId !== binding.custodianAccountId;
  const scopedCodec = binding.restrictedSessionSpawnCodec || binding.telemetryCollectorCodec || delegatedAcquire;
  if (scopedCodec ? carrier === 'forwarded_context' : !binding.restrictedTarget) return null;
  return { ok: false, errorCode: 'requester_account_material_unavailable',
    error: 'requester_account_material_unavailable', effectAttempted: false } as const satisfies ActionExecuteFailure;
}
