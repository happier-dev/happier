import { HttpsOrLoopbackApplicationOriginV1Schema } from '../../auth/homeApplicationOriginV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { MachineElevationFailureV1Schema } from '../../machines/adminAccessV1.js';
import { MachineAgentIsolationPolicyV1Schema, MachineAgentIsolationUnavailableStatusV1Schema } from '../../machines/agentIsolationV1.js';
import { MachineProvisionerNativeCauseV1Schema, ManagedGuestHomeNetworkHintV1Schema } from '../../machines/managed/providerFactsV1.js';
import { SessionSpawnNewActionResultV1Schema } from '../../sessions/creation/sessionSpawnNewResultV1.js';
import { GuestServiceFailureFactsV1Schema, HomeEnrollmentCarrierFailureV1Schema } from '../../ssh/commandFailure.js';
import { z } from '../../zodRuntimePolicy.js';

const ACTION_OPERATION_ERROR_CODE_MAX_LENGTH_V1 = 200;

/** Public, redacted projection of the canonical terminal Action failure. */
export const ActionOperationErrorCodeV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(ACTION_OPERATION_ERROR_CODE_MAX_LENGTH_V1)));
/** Credential-free controller diagnostics on the current operation read epoch. */
export const ManagedControllerRequestFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('managedControllerRequest'),
  path: z.string().check(z.regex(/^\/v1\/machines\/(?:managed\/(?:controller|actions)\/[a-z.-]+|setup\/report)$/)),
  category: z.enum(['transport', 'status', 'schema', 'currentness']),
  status: z.optional(z.number().check(z.int(), z.minimum(100), z.maximum(599))),
  code: z.optional(z.string().check(z.regex(/^[a-z][a-z0-9_-]*$/i), z.maxLength(ACTION_OPERATION_ERROR_CODE_MAX_LENGTH_V1))),
  schemaIssuePath: z.optional(z.array(z.union([z.string(), z.int().check(z.gte(0))]))),
}));
export type ManagedControllerRequestFailureDetailsV1 = Readonly<z.infer<typeof ManagedControllerRequestFailureDetailsV1Schema>>;
export const ManagedNativeFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('managedNative'), nativeCause: MachineProvisionerNativeCauseV1Schema,
}));
export type ManagedNativeFailureDetailsV1 = Readonly<z.infer<typeof ManagedNativeFailureDetailsV1Schema>>;
/** Interpreter process facts only; native output and submitted plans never cross this seam. */
export const ManagedBootstrapFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('managedBootstrap'),
  phase: z.enum(['check', 'apply']),
  response: z.enum(['missing_result', 'invalid_response', 'result']),
  exitStatus: z.number().check(z.int()),
  stdoutPresent: z.boolean(),
  stderrPresent: z.boolean(),
  resultStatus: z.optional(z.enum(['checked', 'applied', 'plan_changed', 'unsupported', 'unavailable', 'failed', 'cancelled', 'outcome_unknown'])),
  reason: z.optional(z.string().check(z.regex(/^[a-z][a-z0-9_]*$/i), z.maxLength(ACTION_OPERATION_ERROR_CODE_MAX_LENGTH_V1))),
  /** The interpreter's own typed refusal, with the remedy a person reads. */
  failure: z.optional(MachineElevationFailureV1Schema),
}).check(z.refine(value => value.response === 'result'
  ? value.resultStatus !== undefined
  : value.resultStatus === undefined && value.reason === undefined && value.failure === undefined)));
export type ManagedBootstrapFailureDetailsV1 = Readonly<z.infer<typeof ManagedBootstrapFailureDetailsV1Schema>>;
/** Service CLI failures carry closed JSON facts; retain stored/native-process tails. */
export const ManagedServiceFailureDetailsV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  kind: z.literal('managedService'),
  step: z.enum(['install', 'restart']),
  exitStatus: z.number().check(z.int()),
  cause: z.nullable(GuestServiceFailureFactsV1Schema),
}), z.strictObject({
  kind: z.literal('managedService'),
  step: z.enum(['install', 'restart', 'start']),
  exitStatus: z.number().check(z.int()),
  stderrTail: z.string(),
})]));
export type ManagedServiceFailureDetailsV1 = Readonly<z.infer<typeof ManagedServiceFailureDetailsV1Schema>>;
/** Preserve the isolation owner's closed refusal without native output or recovery payloads. */
export const ManagedAgentIsolationFailureDetailsV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  kind: z.literal('managedAgentIsolation'),
  phase: z.literal('machines.agentIsolation.preview'),
  status: MachineAgentIsolationUnavailableStatusV1Schema,
}), z.strictObject({
  kind: z.literal('managedAgentIsolation'),
  phase: z.literal('machines.agentIsolation.set'),
  code: z.enum(['conflict', 'plan_changed']),
  expectedMetadataVersion: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  metadataVersion: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  expectedPolicy: MachineAgentIsolationPolicyV1Schema,
  policy: MachineAgentIsolationPolicyV1Schema,
})]));
export type ManagedAgentIsolationFailureDetailsV1 = Readonly<z.infer<typeof ManagedAgentIsolationFailureDetailsV1Schema>>;
/** Exact enrolled target needed by the existing Agent setup recovery. */
export const ManagedAgentStartFailureDetailsV1Schema: z.ZodMiniObject<{
    kind: z.ZodMiniLiteral<"managedAgentStart">;
    machineId: z.ZodMiniString<string>;
    agentId: z.ZodMiniString<string>;
    failure: z.ZodMiniOptional<typeof SessionSpawnNewActionResultV1Schema>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  kind: z.literal('managedAgentStart'),
  machineId: z.string().check(z.minLength(1)),
  agentId: z.string().check(z.minLength(1)),
  failure: z.optional(SessionSpawnNewActionResultV1Schema),
}));
/** Selected, credential-free application carrier for guest reachability failures. */
export const ManagedGuestHomeFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('managedGuestHome'), homeOrigin: HttpsOrLoopbackApplicationOriginV1Schema,
  reason: z.optional(ManagedGuestHomeNetworkHintV1Schema),
  carrierFailure: z.optional(HomeEnrollmentCarrierFailureV1Schema),
}));
export const ManagedMachineFailureDetailsV1Schema: z.ZodMiniUnion<readonly [
    typeof ManagedControllerRequestFailureDetailsV1Schema,
    typeof ManagedNativeFailureDetailsV1Schema,
    typeof ManagedBootstrapFailureDetailsV1Schema,
    typeof ManagedServiceFailureDetailsV1Schema,
    typeof ManagedAgentIsolationFailureDetailsV1Schema,
    typeof ManagedAgentStartFailureDetailsV1Schema,
    typeof ManagedGuestHomeFailureDetailsV1Schema,
]> = lazyZodSchema(() => z.union([
  ManagedControllerRequestFailureDetailsV1Schema, ManagedNativeFailureDetailsV1Schema,
  ManagedBootstrapFailureDetailsV1Schema, ManagedServiceFailureDetailsV1Schema, ManagedAgentIsolationFailureDetailsV1Schema,
  ManagedAgentStartFailureDetailsV1Schema, ManagedGuestHomeFailureDetailsV1Schema,
]));
export type ManagedMachineFailureDetailsV1 = Readonly<z.infer<typeof ManagedMachineFailureDetailsV1Schema>>;
export function managedMachineFailureDetailsMatchCodeV1(details: ManagedMachineFailureDetailsV1, errorCode: string): boolean {
  switch (details.kind) {
    case 'managedControllerRequest':
      return !details.code || details.code === errorCode;
    case 'managedNative':
      return true;
    case 'managedGuestHome':
      return errorCode === 'home_not_guest_reachable';
    case 'managedAgentStart':
      return !details.failure || details.failure.type === 'error'
        && details.failure.code === errorCode && 'agentId' in details.failure
        && details.failure.agentId === details.agentId;
    case 'managedBootstrap':
      return /^bootstrap_effect_[a-z_]+$/u.test(errorCode);
    case 'managedService':
      return errorCode === 'background_service_failed';
    case 'managedAgentIsolation':
      return (details.phase === 'machines.agentIsolation.preview' ? details.status.code : details.code) === errorCode;
  }
}
