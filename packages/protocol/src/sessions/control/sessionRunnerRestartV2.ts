import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { readSessionRunnerRestartIdentityGuardV1, RestartSessionRunnerRequestV1Schema, SessionRunnerRestartModeV1Schema, type RestartSessionRunnerResultV1 } from './sessionRunnerRestartV1.js';

import { SessionProviderBindingSecurityChangeConfirmationV1Schema, type SessionProviderBindingSecurityChangeConfirmationV1 } from '../../providers/sessions/bindingMetadataV1.js';
import { SessionRunnerProcessIdentityV2Schema, type SessionRunnerProcessIdentityV2 } from './sessionRunnerRuntimeV2.js';
import { QualifiedConnectedAccountPurposeBindingV1Schema, qualifiedPurposeKey } from '../../connect/connectedAccountPurposeBindings.js';
import { ConnectedAccountSessionModelRefV2Schema } from '../../providers/selection/v2.js';
import type { SessionRunnerRuntimeStateV1 } from './sessionRunnerRuntimeV1.js';

const SessionRunnerSessionIdV2Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const SessionRunnerIdentityV2Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const SessionRunnerPidV2Schema = lazyZodSchema(() => z.number().check(z.int(), z.positive()));

const ConnectedAccountRestartModelV1Schema = lazyZodSchema(() => z.strictObject({
  modelRef: ConnectedAccountSessionModelRefV2Schema,
  binding: QualifiedConnectedAccountPurposeBindingV1Schema,
}).check(z.refine(value => qualifiedPurposeKey(value.modelRef.purpose) === qualifiedPurposeKey(value.binding.purpose))));

/** Process-attested restart on current peers. V1 retains its exact predecessor wire. */
export const RestartSessionRunnerRequestV2Schema = lazyZodSchema(() => {
  const identity = {
    v: z.literal(2),
    sessionId: SessionRunnerSessionIdV2Schema,
    expectedRunnerPid: SessionRunnerPidV2Schema,
    expectedProcessCommandHash: SessionRunnerIdentityV2Schema,
    expectedRunnerEntrypointIdentity: SessionRunnerIdentityV2Schema,
    expectedRunnerProcessIdentity: SessionRunnerProcessIdentityV2Schema,
  };
  return z.discriminatedUnion('mode', [
    z.strictObject({ ...identity, mode: z.literal('if_stale'), reason: z.literal('ui_stale_runner_banner') }),
    z.strictObject({ ...identity, mode: z.literal('force_current_cli'), reason: z.literal('provider_binding_change_recovery'),
      providerBindingSecurityChangeConfirmationV1: z.optional(SessionProviderBindingSecurityChangeConfirmationV1Schema) }),
  ]).check(z.superRefine((value, ctx) => {
    if (value.expectedRunnerPid !== value.expectedRunnerProcessIdentity.pid) {
      ctx.addIssue({
        code: "custom",
        path: ['expectedRunnerProcessIdentity', 'pid'],
        message: 'Expected runner process identity must match the guarded runner PID',
      });
    }
    if (value.mode !== 'force_current_cli') return;
    const confirmation = value.providerBindingSecurityChangeConfirmationV1;
    if (confirmation && confirmation.sessionId !== value.sessionId) {
      ctx.addIssue({
        code: "custom",
        path: ['providerBindingSecurityChangeConfirmationV1', 'sessionId'],
        message: 'Provider binding confirmation must target the restarted session',
      });
    }
  }));
});
export type RestartSessionRunnerRequestV2 = z.infer<typeof RestartSessionRunnerRequestV2Schema>;

/** The public Action keeps ordinary stale refresh as its default operation. */
export const SessionRunnerRuntimeRefreshActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionRunnerSessionIdV2Schema,
  machineId: SessionRunnerIdentityV2Schema,
  serverId: z.optional(SessionRunnerIdentityV2Schema),
  mode: z.optional(SessionRunnerRestartModeV1Schema),
  providerBindingSecurityChangeConfirmationV1: z.optional(SessionProviderBindingSecurityChangeConfirmationV1Schema),
  connectedAccountModel: z.optional(ConnectedAccountRestartModelV1Schema),
}).check(z.superRefine((value, ctx) => {
  if (value.connectedAccountModel && (value.mode !== 'force_current_cli' || value.providerBindingSecurityChangeConfirmationV1)) {
    ctx.addIssue({ code: 'custom', path: ['connectedAccountModel'], message: 'A Connected Account selection requires a separate forced restart' });
  }
  const confirmation = value.providerBindingSecurityChangeConfirmationV1;
  if (confirmation && (value.mode !== 'force_current_cli' || confirmation.sessionId !== value.sessionId)) {
    ctx.addIssue({ code: 'custom', path: ['providerBindingSecurityChangeConfirmationV1'],
      message: 'Binding confirmation requires a forced restart of the same Session' });
  }
})));
export type SessionRunnerRuntimeRefreshActionInputV1 = z.infer<typeof SessionRunnerRuntimeRefreshActionInputV1Schema>;

type SessionRunnerRestartObservationV2 = Readonly<{
  runtimeState: SessionRunnerRuntimeStateV1;
  runnerProcessIdentity: SessionRunnerProcessIdentityV2 | null;
}>;

function readSessionRunnerRestartIdentityGuardV2(input: SessionRunnerRestartObservationV2): Readonly<{
  expectedRunnerPid: number;
  expectedProcessCommandHash: string;
  expectedRunnerEntrypointIdentity: string;
  expectedRunnerProcessIdentity: SessionRunnerProcessIdentityV2;
}> | RestartSessionRunnerResultV1 {
  const guard = readSessionRunnerRestartIdentityGuardV1(input.runtimeState);
  if ('ok' in guard) return guard;
  if (!input.runnerProcessIdentity) return { ok: false, sessionId: input.runtimeState.sessionId,
    status: 'version_unknown', reasonCode: 'runner_generation_unattested' };
  if (guard.expectedRunnerPid !== input.runnerProcessIdentity.pid) {
    return { ok: false, sessionId: input.runtimeState.sessionId, status: 'runner_identity_changed' };
  }
  return { ...guard, expectedRunnerProcessIdentity: input.runnerProcessIdentity };
}

export function buildSessionRunnerRuntimeRefreshRequestV2(input: SessionRunnerRestartObservationV2): RestartSessionRunnerRequestV2 | RestartSessionRunnerResultV1 {
  const guard = readSessionRunnerRestartIdentityGuardV2(input);
  if ('ok' in guard) return guard;
  return RestartSessionRunnerRequestV2Schema.parse({ v: 2, sessionId: input.runtimeState.sessionId,
    mode: 'if_stale', reason: 'ui_stale_runner_banner', ...guard });
}

/** Both Action hosts use the same exact-process recovery request. Binding continuity stays at spawn admission. */
export function buildSessionRunnerProviderBindingRestartRequestV2(input: SessionRunnerRestartObservationV2 & Readonly<{
  providerBindingSecurityChangeConfirmationV1?: SessionProviderBindingSecurityChangeConfirmationV1;
}>): RestartSessionRunnerRequestV2 | RestartSessionRunnerResultV1 {
  const guard = readSessionRunnerRestartIdentityGuardV2(input);
  if ('ok' in guard) return guard;
  return RestartSessionRunnerRequestV2Schema.parse({ v: 2, sessionId: input.runtimeState.sessionId,
    mode: 'force_current_cli', reason: 'provider_binding_change_recovery', ...guard,
    ...(input.providerBindingSecurityChangeConfirmationV1
      ? { providerBindingSecurityChangeConfirmationV1: input.providerBindingSecurityChangeConfirmationV1 } : {}),
  });
}

/** Explicit consent changes the operation and uses the same restart request schemas. */
export const RestartSessionRunnerConfirmedBackgroundRequestSchema = lazyZodSchema(() => z.union([
  RestartSessionRunnerRequestV1Schema,
  RestartSessionRunnerRequestV2Schema,
]));
export type RestartSessionRunnerConfirmedBackgroundRequest = z.infer<typeof RestartSessionRunnerConfirmedBackgroundRequestSchema>;
