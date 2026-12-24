import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { SessionForkFilesNotCopiedV1Schema } from '../creation/sessionSpawnNewResultV1.js';
import { SessionForkVisualCopyV1Schema } from '../board/forkVisualCopies.js';

const IdentifierSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const OptionalRequestIdSchema = lazyZodSchema(() => z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000))));

/** Creation lineage is retained, but this fork starts a new transcript with an unsent prompt. */
export const FIRST_PROMPT_FORK_STRATEGY = 'first_prompt';

/** The native destination already owns the imported transcript. */
export const EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY = 'external_native_import';

/** The display's existing maximum number of inherited transcript segments. */
export const SESSION_INHERITED_TRANSCRIPT_MAX_ANCESTORS = 20;

/** The native transcript and first-prompt forks own their rows from the beginning. */
export function readSessionInheritedTranscriptEdge(fork: unknown): Readonly<{
  parentSessionId: string;
  parentCutoffSeqInclusive: number;
}> | null {
  if (!fork || typeof fork !== 'object' || Array.isArray(fork)) return null;
  const { v, strategy, parentSessionId, parentCutoffSeqInclusive } = fork as Record<string, unknown>;
  if (v !== 1 || strategy === FIRST_PROMPT_FORK_STRATEGY || strategy === EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY
    || typeof parentSessionId !== 'string' || parentSessionId.trim() === ''
    || typeof parentCutoffSeqInclusive !== 'number' || !Number.isFinite(parentCutoffSeqInclusive)) return null;
  return { parentSessionId: parentSessionId.trim(), parentCutoffSeqInclusive: Math.max(0, Math.trunc(parentCutoffSeqInclusive)) };
}

/**
 * A native fork starts with the Agent's own copy of the parent conversation. The Session shows those rows from its
 * parent, so what was said before this time is not this Session's own. Null for every other lineage.
 */
export function readNativeForkCopiedHistoryBeforeMs(fork: unknown): number | null {
  if (!readSessionInheritedTranscriptEdge(fork)) return null;
  const { strategy, createdAtMs } = fork as Record<string, unknown>;
  return (strategy === 'provider_native' || strategy === 'acp_fork_latest')
    && typeof createdAtMs === 'number' && Number.isFinite(createdAtMs) ? createdAtMs : null;
}

/** One lineage shape for owner storage, stored reads and display projections. */
export const SessionForkV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  parentSessionId: IdentifierSchema,
  continuation: z.optional(z.literal(true)),
  parentCutoffSeqInclusive: z.number().check(z.int(), z.nonnegative()),
  createdAtMs: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  strategy: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  requestId: z.optional(OptionalRequestIdSchema),
  filesNotCopied: z.optional(SessionForkFilesNotCopiedV1Schema),
  visualCopies: z.optional(z.array(SessionForkVisualCopyV1Schema)),
  agentHint: z.optional(z.strictObject({
    agentId: z.optional(IdentifierSchema),
    backendMode: z.optional(IdentifierSchema),
    agentSessionId: z.optional(z.nullable(NonBlankOpaqueIdentifierSchema.check(z.maxLength(2_000)))),
  })),
}));

/** Compact owner display excludes native identities and copy outcomes. */
export const SessionForkDisplayV1Schema = lazyZodSchema(() => z.pick(SessionForkV1Schema, {
  v: true, parentSessionId: true, continuation: true,
  parentCutoffSeqInclusive: true, createdAtMs: true, strategy: true,
}));
