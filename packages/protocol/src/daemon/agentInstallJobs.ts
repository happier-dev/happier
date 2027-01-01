import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ActionFailureCauseV1Schema, type ActionFailureCauseV1 } from '../actions/actionExecutionResult.js';
import { GUEST_CLI_LIBATOMIC_INSTALL_COMMANDS } from '../ssh/commandFailure.js';
import { SessionAgentIsolationRefusalV1Schema } from '../sessions/creation/sessionSpawnLaunchErrorV1.js';

// Development install-job operation, independent of the package version. Every
// envelope is closed: caller-supplied commands and consent extensions are rejected.
// Acquire intents are the install-job intents minus 'uninstall'; one list feeds both enums.
const AGENT_ACQUIRE_JOB_INTENTS = ['install', 'update'] as const;
export const AgentInstallJobIntentSchema = lazyZodSchema(() => z.enum([...AGENT_ACQUIRE_JOB_INTENTS, 'uninstall']));
export const AgentAcquireJobIntentSchema = lazyZodSchema(() => z.enum(AGENT_ACQUIRE_JOB_INTENTS));
export const AgentInstallJobConsentSchema = lazyZodSchema(() => z.strictObject({ vendorRecipe: z.boolean() }));
export const AgentInstallJobStepSchema = lazyZodSchema(() => z.strictObject({
  stepId: z.string().check(z.minLength(1)),
  label: z.string().check(z.minLength(1)),
  state: z.enum(['running', 'done', 'failed']),
}));
/**
 * The job's own step ids: the Agent's CLI (one per Agent or configured definition) and the final check
 * that it runs. Every other step is a dependency. Presenters map their setup rows by these ids.
 */
export function buildAgentInstallJobCliStepId(target: Readonly<{ agentId: string; definitionId?: string }>): string {
  return target.definitionId === undefined ? `cli.${target.agentId}` : `cli.${target.agentId}.${target.definitionId}`;
}
export const AGENT_INSTALL_JOB_VERIFY_STEP_ID = 'verify';
export const AgentInstallJobProgressSchema = lazyZodSchema(() => z.strictObject({
  stepId: z.string().check(z.minLength(1)),
  bytesDone: z.number().check(z.int(), z.nonnegative()),
  bytesTotal: z.nullable(z.number().check(z.int(), z.nonnegative())),
}));
export const AgentInstallJobFailureCodeSchema = lazyZodSchema(() => z.enum([
  'consent_required', 'unsupported_platform', 'install_not_available',
  'archive_expanded_byte_limit', 'download_failed', 'rate_limited', 'verification_failed', 'timeout', 'cancelled',
  'install_failed', 'update_not_available', 'not_managed', 'in_use',
]));
/** A vendor process was killed. Memory pressure is a possible cause, not a diagnosis. */
export const VENDOR_INSTALL_KILLED_V1 = {
  failureCause: { phase: 'agent.install.vendor', errorClass: 'Error', errorCode: null, httpStatus: null,
    nativeErrorReason: 'killed' } as const satisfies ActionFailureCauseV1,
  errorMessage: 'Vendor install was killed; this often means the machine ran out of memory. Please increase available memory or swap and retry.',
} as const;

export function isVendorInstallKilledV1(cause: ActionFailureCauseV1 | null | undefined): boolean {
  return !!cause && !('kind' in cause) && cause.phase === VENDOR_INSTALL_KILLED_V1.failureCause.phase
    && cause.nativeErrorReason === VENDOR_INSTALL_KILLED_V1.failureCause.nativeErrorReason;
}

/** The cause phase when the managed JavaScript runtime needs a library the computer's system does not have. */
const MISSING_SYSTEM_LIBRARY_PHASE = 'agent.install.system_library';

/**
 * Carries only the library's name and the computer's package manager; the command stays in its closed list.
 * A cause's codes admit no `+` (libstdc++.so.6), so it travels as `:`, which no library name contains.
 */
export function buildMissingSystemLibraryCauseV1(library: string, isOnComputer: (packageManager: string) => boolean): ActionFailureCauseV1 {
  const packageManager = library === 'libatomic.so.1'
    ? Object.keys(GUEST_CLI_LIBATOMIC_INSTALL_COMMANDS).find(isOnComputer) : undefined;
  return { phase: MISSING_SYSTEM_LIBRARY_PHASE, errorClass: 'Error', errorCode: null, httpStatus: null,
    nativeErrorCode: library.replaceAll('+', ':'), ...(packageManager ? { nativeErrorReason: packageManager } : {}) };
}
export function readMissingSystemLibraryV1(cause: ActionFailureCauseV1 | null | undefined): Readonly<{ library: string; installCommand?: string }> | null {
  if (!cause || 'kind' in cause || cause.phase !== MISSING_SYSTEM_LIBRARY_PHASE || !cause.nativeErrorCode) return null;
  const library = cause.nativeErrorCode.replaceAll(':', '+');
  const installCommand = library === 'libatomic.so.1'
    ? Object.entries(GUEST_CLI_LIBATOMIC_INSTALL_COMMANDS).find(([manager]) => manager === cause.nativeErrorReason)?.[1] : undefined;
  return { library, ...(installCommand ? { installCommand } : {}) };
}
/** The public sentence of the command line, or null when the cause names no missing library. */
export function formatMissingSystemLibraryMessageV1(cause: ActionFailureCauseV1 | null | undefined): string | null {
  const missing = readMissingSystemLibraryV1(cause);
  if (!missing) return null;
  return `The computer is missing the system library ${missing.library}. ${missing.installCommand
    ? `Run "${missing.installCommand}" on it, then try again.` : 'Install it there, then try again.'}`;
}
export const AgentInstallJobOutcomeSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('succeeded'), version: z.nullable(z.string()),
    checksum: z.optional(z.enum(['verified', 'not_published'])) }),
  z.strictObject({
    kind: z.literal('failed'),
    code: AgentInstallJobFailureCodeSchema,
    stepId: z.string().check(z.minLength(1)),
    message: z.string().check(z.minLength(1)),
    guideUrl: z.optional(z.string().check(z.url())),
    failureCause: z.optional(ActionFailureCauseV1Schema),
    agentIsolationRefusal: z.optional(SessionAgentIsolationRefusalV1Schema),
  }),
]));
export const AgentInstallJobEventSchema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.extend(AgentInstallJobStepSchema, { t: z.literal('step') }),
  z.extend(AgentInstallJobProgressSchema, { t: z.literal('progress') }),
  z.strictObject({ t: z.literal('log'), line: z.string() }),
]));
export const AgentInstallJobUpdateSchema = lazyZodSchema(() => z.strictObject({
  events: z.array(AgentInstallJobEventSchema),
  nextCursor: z.number().check(z.int(), z.nonnegative()),
}));
export type AgentInstallJobUpdate = z.infer<typeof AgentInstallJobUpdateSchema>;
export const AgentInstallJobSchema = lazyZodSchema(() => z.strictObject({
  jobId: z.string().check(z.minLength(1)),
  agentId: z.string().check(z.minLength(1)),
  definitionId: z.optional(z.string().check(z.minLength(1))),
  intent: AgentInstallJobIntentSchema,
  executionScope: z.optional(z.enum(['machine', 'member'])),
  startedAt: z.number().check(z.int(), z.nonnegative()),
  steps: z.array(AgentInstallJobStepSchema),
  progress: z.array(AgentInstallJobProgressSchema),
  done: z.boolean(),
  outcome: z.nullable(AgentInstallJobOutcomeSchema),
}));
/** Why this computer started no install, in a word the App can explain. */
export const AgentInstallUnavailableReasonSchema = lazyZodSchema(() => z.enum(['daemon_stopping', 'account_unconfirmed',
  'agent_list_unavailable', 'agent_not_registered', 'definition_unavailable', 'previous_install_unfinished']));
export type AgentInstallUnavailableReason = z.infer<typeof AgentInstallUnavailableReasonSchema>;
export const DaemonAgentInstallErrorSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  errorCode: z.enum(['invalid_request', 'job_not_found', 'install_unavailable', 'member_install_unavailable', 'not_managed', 'in_use', 'definition_version_changed']),
  error: z.string().check(z.minLength(1)),
  /** Only with `install_unavailable`. */
  reason: z.optional(AgentInstallUnavailableReasonSchema),
}));
export const DaemonAgentInstallStartRequestSchema = lazyZodSchema(() => z.strictObject({
  agentId: z.string().check(z.minLength(1)),
  definitionId: z.optional(z.string().check(z.minLength(1))),
  /** Private registry-install precondition; the daemon still owns the executable declaration. */
  expectedDefinitionVersion: z.optional(z.string().check(z.minLength(1))),
  intent: AgentInstallJobIntentSchema,
  consent: AgentInstallJobConsentSchema,
  force: z.optional(z.boolean()),
  /** Finite callers keep the admitted call open until the catalog job settles. */
  waitForTerminal: z.optional(z.boolean()),
}));
/** One Action operand shared by direct installation and Machine Setup children. */
export const MachinesAgentsInstallInputSchema = lazyZodSchema(() => z.extend(
  z.omit(DaemonAgentInstallStartRequestSchema, { expectedDefinitionVersion: true }), {
    machineId: z.string().check(z.minLength(1)), intent: AgentAcquireJobIntentSchema,
    consent: z.optional(AgentInstallJobConsentSchema),
  }).check(z.overwrite(input => ({ ...input, consent: input.consent ?? { vendorRecipe: true } }))));
export const DaemonAgentInstallStartResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), jobId: z.string().check(z.minLength(1)),
    executionScope: AgentInstallJobSchema.shape.executionScope }),
  DaemonAgentInstallErrorSchema,
  z.strictObject({ ok: z.literal(false), errorCode: z.literal('member_install_unavailable'), error: z.string().check(z.minLength(1)),
    details: z.strictObject({ agentIsolationRefusal: SessionAgentIsolationRefusalV1Schema }) }),
  z.strictObject({ ok: z.literal(false), errorCode: z.enum(['native_effect_failed', 'cancelled']), error: z.string(),
    details: z.strictObject({ jobId: z.string().check(z.minLength(1)), outcome: AgentInstallJobOutcomeSchema }) }),
])));
export const DaemonAgentInstallReadRequestSchema = lazyZodSchema(() => z.strictObject({
  jobId: z.string().check(z.minLength(1)), cursor: z.number().check(z.int(), z.nonnegative()),
  waitForTerminal: z.optional(z.boolean()),
}));
export const DaemonAgentInstallReadResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    ok: z.literal(true), ...AgentInstallJobUpdateSchema.shape,
    steps: AgentInstallJobSchema.shape.steps,
    progress: AgentInstallJobSchema.shape.progress,
    done: z.boolean(),
    outcome: z.nullable(AgentInstallJobOutcomeSchema),
  }),
  DaemonAgentInstallErrorSchema,
])));
export const DaemonAgentInstallCancelRequestSchema = lazyZodSchema(() => z.strictObject({ jobId: z.string().check(z.minLength(1)) }));
export const DaemonAgentInstallCancelResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true) }), DaemonAgentInstallErrorSchema,
])));
export const DaemonAgentInstallListRequestSchema = lazyZodSchema(() => z.strictObject({}));
export const DaemonAgentInstallListResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), jobs: z.array(AgentInstallJobSchema) }), DaemonAgentInstallErrorSchema,
])));

export type AgentInstallJobIntent = z.infer<typeof AgentInstallJobIntentSchema>;
export type AgentInstallJobConsent = z.infer<typeof AgentInstallJobConsentSchema>;
export type AgentInstallJobStep = z.infer<typeof AgentInstallJobStepSchema>;
export type AgentInstallJobProgress = z.infer<typeof AgentInstallJobProgressSchema>;
export type AgentInstallJobFailureCode = z.infer<typeof AgentInstallJobFailureCodeSchema>;
export type AgentInstallJobOutcome = z.infer<typeof AgentInstallJobOutcomeSchema>;
export type AgentInstallJobEvent = z.infer<typeof AgentInstallJobEventSchema>;
export type AgentInstallJob = z.infer<typeof AgentInstallJobSchema>;
export type DaemonAgentInstallError = z.infer<typeof DaemonAgentInstallErrorSchema>;
export type DaemonAgentInstallStartRequest = z.infer<typeof DaemonAgentInstallStartRequestSchema>;
export type DaemonAgentInstallStartResponse = z.infer<typeof DaemonAgentInstallStartResponseSchema>;
export type DaemonAgentInstallReadRequest = z.infer<typeof DaemonAgentInstallReadRequestSchema>;
export type DaemonAgentInstallReadResponse = z.infer<typeof DaemonAgentInstallReadResponseSchema>;
export type DaemonAgentInstallCancelRequest = z.infer<typeof DaemonAgentInstallCancelRequestSchema>;
export type DaemonAgentInstallCancelResponse = z.infer<typeof DaemonAgentInstallCancelResponseSchema>;
export type DaemonAgentInstallListRequest = z.infer<typeof DaemonAgentInstallListRequestSchema>;
export type DaemonAgentInstallListResponse = z.infer<typeof DaemonAgentInstallListResponseSchema>;
