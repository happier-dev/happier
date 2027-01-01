import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { LlmTaskRunnerChoiceV1Schema } from '../llm/tasks/llmTaskRunnerConfigV1.js';
import { isFirstPromptForkTarget, SessionForkPointSchema, type SessionForkPoint } from './forkPoint.js';
import { HappierReplayWireMaxSeedCharsSchema } from './replaySeedBudget.js';
import { ActionFailureCauseV1Schema } from '../actions/actionExecutionResult.js';
import { SpawnSessionErrorDetailSchema } from './spawnSession.js';
import { ApprovalProfileIdV1Schema } from '../actions/approvalProfileIdV1.js';
import { readSessionCreationCorrespondence } from './creation/sessionCreationCorrespondenceV1.js';
import { readSessionDirectoryKind } from './metadata/sessionDirectoryV1.js';
import { FIRST_PROMPT_FORK_STRATEGY } from './metadata/sessionForkV1.js';
import type { PluginAgentSessionCapabilitiesV2 } from '../plugins/contributions/agentSessionCapabilities.js';

/** Replay requires the Account's enabled preference, including in local chooser projections. */
export function isSessionReplayEnabled(value: boolean | null | undefined): boolean {
  return value === true;
}

/** A managed child gets a new allocation unless its creation recipe pins it to an in-place workspace. */
export function requiresReplayForSessionForkWorkspace(
  capabilities: Pick<PluginAgentSessionCapabilitiesV2, 'forkWorkspace'> | null | undefined,
  metadata: unknown,
): boolean {
  return capabilities?.forkWorkspace === 'source'
    && readSessionDirectoryKind(metadata) === 'managed'
    && !readSessionCreationCorrespondence(metadata)?.recipe.inPlaceWorkspace;
}

/**
 * The cutoff is owned by the zero-dependency `./forkPoint.js` module, but this
 * stays its canonical import site so existing importers and the protocol index
 * entry are unchanged. One import, one re-export — no duplicate module
 * specifier for tooling to trip on.
 */
export { isFirstPromptForkTarget, SessionForkPointSchema, type SessionForkPoint };

/**
 * `native` is the generic user intent: "fork natively, and do NOT silently fall
 * back to Replay". The lifecycle owner maps it onto its existing
 * provider-native / ACP-native attempts and returns the existing unsupported
 * result when no native path is usable; the UI does not reproduce that policy.
 *
 * `auto`, `provider_native`, and `acp_fork_latest` remain as compatibility and
 * diagnostic strategies for existing non-UI callers.
 * `first_prompt` requires an exact first user prompt. Older runtimes reject
 * this intent at validation rather than branching or replaying history.
 *
 * Mixed-version note: this enum sits inside a `.strict()` params object, so a
 * daemon that predates `native` REJECTS the whole request rather than
 * downgrading it to `auto` and risking an unrequested Replay fork. Clients gate
 * the Native card locally, on `resolveSessionForkStrategyAvailability`, which is
 * strictly tighter than Agent capability alone: it also requires a usable fork
 * point and excludes Provider-bound Sessions, whose fork lifecycle refuses every
 * non-replay strategy.
 */
export const SessionForkStrategySchema = lazyZodSchema(() => z.enum([
  'auto',
  'native',
  'provider_native',
  'acp_fork_latest',
  'replay',
  FIRST_PROMPT_FORK_STRATEGY,
]));
export type SessionForkStrategy = z.infer<typeof SessionForkStrategySchema>;

export const SessionForkRpcParamsSchema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    parentSessionId: z.string().check(z.minLength(1)),
    forkPoint: SessionForkPointSchema,
    strategy: z.optional(SessionForkStrategySchema),
    replaySummaryRunner: z.optional(LlmTaskRunnerChoiceV1Schema),
    replayMaxSeedChars: z.optional(HappierReplayWireMaxSeedCharsSchema),
    approvalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
    /**
     * Stable idempotency key for the fork request. Retries of the SAME user
     * action (e.g. transport-timeout retries inside the machine RPC layer)
     * MUST reuse it so the daemon can coalesce them onto the in-flight fork
     * instead of committing a second provider-side fork.
     *
     * Ported from the predecessor tree, which already ships it. Until this
     * lands, a predecessor client sending `requestId` is rejected outright by
     * this `.strict()` schema; accepting it is a compatibility repair, and no
     * caller is required to send it.
     */
    requestId: z.optional(z.string().check(z.minLength(1), z.maxLength(128), z.refine((value) => value.trim().length > 0))),
  }));
export type SessionForkRpcParams = z.infer<typeof SessionForkRpcParamsSchema>;

export const SessionForkRpcSuccessSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  childSessionId: z.string().check(z.minLength(1)),
}));

export const SessionForkRpcResultSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  SessionForkRpcSuccessSchema,
  z.strictObject({ ok: z.literal(false), errorCode: z.string().check(z.minLength(1)), errorMessage: z.string().check(z.minLength(1)),
    /** A settled pre-effect refusal can safely skip child reconciliation. */
    effectAttempted: z.optional(z.literal(false)),
    failureCause: z.optional(ActionFailureCauseV1Schema),
    /** The creator's typed refusal (for example Home's Team credential reason), as a spawn carries it. */
    errorDetail: z.optional(SpawnSessionErrorDetailSchema) }),
])));
export type SessionForkRpcResult = z.infer<typeof SessionForkRpcResultSchema>;
