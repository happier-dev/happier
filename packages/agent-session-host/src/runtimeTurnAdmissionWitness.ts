import { z } from 'zod/mini';
import type { DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/references';

const OpaqueIdSchema = z.string().check(z.trim(), z.minLength(1), z.maxLength(512));
/** Private host input fact. It never identifies a Queue record or a provider turn. */
export const NativeRealtimeInputAdmissionV1Schema = z.strictObject({
  admissionId: OpaqueIdSchema,
  occurrenceId: OpaqueIdSchema,
  attemptId: OpaqueIdSchema,
});
export type NativeRealtimeInputAdmissionV1 = z.infer<typeof NativeRealtimeInputAdmissionV1Schema>;

export function nativeRealtimeInputAdmissionV1Equal(
  left: NativeRealtimeInputAdmissionV1 | null | undefined,
  right: NativeRealtimeInputAdmissionV1 | null | undefined,
): boolean {
  return Boolean(left && right && left.admissionId === right.admissionId
    && left.occurrenceId === right.occurrenceId && left.attemptId === right.attemptId);
}
export type RuntimeTurnAdmissionInput =
  Readonly<{
    turnId: string;
    inputId: string;
    /** Accepted steer input supplying causal facts, separate from the admission identity. Null: no message started this turn. */
    sourceInputId?: string | null;
    requestLocalId?: string;
    nativeRealtimeAdmission?: NativeRealtimeInputAdmissionV1;
    /** Latest Session mode choice when the host accepted this input. */
    workStartPlanModeUpdatedAt?: number;
    workStartPreferencesV1?: import('@happier-dev/protocol/sessions/workStartPreferencesV1').WorkStartPreferencesV1;
    discussionAddressing?: DiscussionAddressingV1;
    userMessageSeq: number | null;
    userMessageSeqs: readonly number[];
    actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionSchemaV1').ActionRequestAttributionV1;
    /** The sender's Git name, sealed for the daemon that admits this turn. */
    sealedGitIdentityV1?: string;
    causalPermissionAuthority?: import('@happier-dev/protocol')
      .SessionInputCausalPermissionAuthorityV1;
    followsSessionPolicy?: true;
    callerPermissionMode?: import('@happier-dev/protocol')
      .SessionPermissionMode | null;
    agentStartCaller?: import('@happier-dev/protocol').AgentStartSessionCallerV1;
  }>;

/** Names the message that caused the turn; nothing when the Agent went on by itself or somebody typed in its terminal. */
export function readTurnSourceInput(turn: Pick<RuntimeTurnAdmissionInput, 'inputId' | 'sourceInputId' | 'requestLocalId'>): Readonly<{
  sourceInputId?: string;
  requestLocalId?: string;
}> {
  return {
    ...(turn.sourceInputId === null ? {} : { sourceInputId: turn.sourceInputId ?? turn.inputId }),
    ...(turn.requestLocalId ? { requestLocalId: turn.requestLocalId } : {}),
  };
}

export type AgentInvocationTurnAdmissionWitness =
    RuntimeTurnAdmissionInput
    & Readonly<{
        /** Exact host admission lifetime, distinct from the containing runtime. */
        signal?: AbortSignal;
    }>;
