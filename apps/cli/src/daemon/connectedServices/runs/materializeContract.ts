import { POOL_WITHOUT_ACCOUNT } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionStartSelectionUnavailableV1Schema, type SessionStartSelectionUnavailableReasonV1Schema } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import { SessionRuntimeFailureCauseV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { z } from 'zod/mini';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { QualifiedConnectedAccountServiceRefSchema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { TeamCredentialProviderModelSelectionV1Schema } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import { ConnectedServiceUxDiagnosticV1Schema } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { ConnectedServiceBindingsV2IngressSchema, ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { RunOwnAgentV1Schema } from '@happier-dev/protocol/sessions/creation/restrictedStartAgentV1';
import { ExecutionRunConnectedServicesLaunchV1Schema } from '@happier-dev/protocol/daemon/executionRuns';
import type { ExecutionRunConnectedServicesLaunchV1 } from '@happier-dev/protocol';
import { WorkspacePathSpellingV1Schema } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';
import { sanitizeConnectedServiceRuntimeFailureClassification } from '../runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { ConnectedServiceCredentialRevisionV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { ConnectedServiceRuntimeAuthRefreshSelectionSchema, ConnectedServiceRuntimeAuthRefreshServiceIdSchema } from '../runtimeAuthRefreshAuthorization';
import type { ConnectedServiceDaemonAuthBridgeRefreshResult } from '../daemonAuthBridgeTypes';
import { CONNECTED_SERVICE_GROUP_MUTATION_CURRENTNESS_FAILURE_CODES,
    CONNECTED_SERVICE_CURRENTNESS_AUTHORITY_FAILURE_CODES } from '../accountGroups/generation/groupMutationCurrentnessFailure';

export const ExecutionRunConnectedServicesRegistrationV1Schema = ExecutionRunConnectedServicesLaunchV1Schema;
export type ExecutionRunConnectedServicesRegistrationV1 = ExecutionRunConnectedServicesLaunchV1;

/**
 * Runner → daemon bridge contract for execution-run connected-services materialization.
 *
 * Execution runs spawn their backend from INSIDE the runner process (no daemon spawn), so the
 * runner asks the daemon — the sole connected-services owner — to resolve + materialize the
 * selected auth for a RUN-scoped materialization key and register the run PID as a
 * runtime-registry target. The endpoints are guarded by the scoped run-materialize capability
 * token (see ./capabilityToken.ts), never the master control token.
 */
export const CONNECTED_SERVICE_RUN_MATERIALIZE_PATH = '/connected-service-run/materialize';
export const CONNECTED_SERVICE_RUN_RELEASE_PATH = '/connected-service-run/release';
export const CONNECTED_SERVICE_RUN_GENERATION_CURRENT_PATH = '/connected-service-run/generation-current';
export const CONNECTED_SERVICE_RUN_REJECTED_START_PATH = '/connected-service-run/rejected-start';
export const CONNECTED_SERVICE_RUN_REFRESH_RUNTIME_AUTH_PATH = '/connected-service-run/refresh-runtime-auth';
export const CONNECTED_SERVICE_RUN_RECOVER_RUNTIME_FAILURE_PATH = '/connected-service-run/recover-runtime-failure';
export const CONNECTED_SERVICE_RUN_RESTORE_WAIT_PATH = '/connected-service-run/restore-wait';
export const ConnectedServiceRunRestoreWaitRequestSchema = z.strictObject({
    operation: z.enum(['wait', 'cancel']),
    runId: z.string().check(z.trim(), z.minLength(1)),
    runnerPid: z.number().check(z.int(), z.positive()),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
});
export const ConnectedServiceRunRestoreWaitResultSchema = z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('resumed'), input: z.string() }),
    z.strictObject({ status: z.literal('cancelled'), reason: z.optional(z.literal('reconnect_required')) }),
    z.strictObject({ status: z.literal('unavailable') }),
]);
export type ConnectedServiceRunRestoreWaitRequest = z.infer<typeof ConnectedServiceRunRestoreWaitRequestSchema>;
export type ConnectedServiceRunRestoreWaitHandler = (
    request: ConnectedServiceRunRestoreWaitRequest, signal: AbortSignal,
) => Promise<z.infer<typeof ConnectedServiceRunRestoreWaitResultSchema>>;
export const CONNECTED_SERVICE_RUN_RUNTIME_TURN_COMPLETED_PATH = '/connected-service-run/runtime-turn-completed';
export const CONNECTED_SERVICE_APPLIED_PARENT_SELECTION_PATH = '/connected-service-run/applied-parent-selection';
/** The own Agents a guest's device sent for the Runs of their Session. Asked before a Run's accounts, because the Agent decides which it can use. */
export const CONNECTED_SERVICE_RUN_BROUGHT_AGENTS_PATH = '/connected-service-run/brought-agents';
export const ConnectedServiceRunBroughtAgentsRequestSchema = z.strictObject({
    runId: z.string().check(z.trim(), z.minLength(1)), runnerPid: z.number().check(z.int(), z.positive()),
    controllerOccurrenceId: z.optional(z.string().check(z.trim(), z.minLength(1))), definitionId: z.string().check(z.minLength(1)),
});
export const ConnectedServiceAppliedParentSelectionRequestSchema = z.strictObject({
    sessionId: z.string().check(z.trim(), z.minLength(1)), runnerPid: z.number().check(z.int(), z.positive()), agentId: z.string().check(z.trim(), z.minLength(1)),
    /** Startup-only proof from the accepted native open, never a read-time fallback. */
    initialEmpty: z.optional(z.literal(true)),
});
export type ConnectedServiceAppliedParentSelectionUnavailableReason =
    z.infer<typeof SessionStartSelectionUnavailableReasonV1Schema>;
export const ConnectedServiceAppliedParentSelectionResultSchema = z.union([
    SessionStartSelectionUnavailableV1Schema,
    z.strictObject({ status: z.literal('applied'), connectedServices: ConnectedServiceBindingsV2Schema }),
]);
export type ConnectedServiceAppliedParentSelectionReader = (
    input: z.infer<typeof ConnectedServiceAppliedParentSelectionRequestSchema>,
) => z.infer<typeof ConnectedServiceAppliedParentSelectionResultSchema> | Promise<z.infer<typeof ConnectedServiceAppliedParentSelectionResultSchema>>;
export type ConnectedServiceAppliedParentSelectionRequest = z.infer<typeof ConnectedServiceAppliedParentSelectionRequestSchema>;
export type ConnectedServiceAppliedParentSelectionResult = z.infer<typeof ConnectedServiceAppliedParentSelectionResultSchema>;

export const ConnectedServiceRunMaterializeRequestSchema = z.strictObject({
    activationId: z.string().check(z.uuid()),
    runId: z.string().check(z.trim(), z.minLength(1)),
    runnerPid: z.number().check(z.int(), z.positive()),
    agentId: z.string().check(z.trim(), z.minLength(1)),
    connectedServices: ConnectedServiceBindingsV2IngressSchema,
    /** Existing host controller occurrence; required to admit a terminal retained Run during resume. */
    controllerOccurrenceId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    cwd: WorkspacePathSpellingV1Schema,
    modelId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    /** A fresh Run's inherited model can yield to the shared account's default. */
    preferTeamPoolModel: z.optional(z.literal(true)),
    /** Prepare only the requester's own native home. It selects no account and grants no custody. */
    requesterHome: z.optional(z.literal(true)),
    /** Exact retained activation replacement; never a fresh launch or parent Session resume. */
    recovery: z.optional(z.strictObject({ activationId: z.string().check(z.uuid()), nativeResumeId: z.nullable(z.string().check(z.trim(), z.minLength(1))) })),
});
export type ConnectedServiceRunMaterializeRequest = z.infer<typeof ConnectedServiceRunMaterializeRequestSchema>;

const ConnectedServiceRunTeamPoolSelectionSchema = z.strictObject({
    teamCredentialModel: TeamCredentialProviderModelSelectionV1Schema,
    connectedServices: z.nullable(ConnectedServiceBindingsV2Schema),
});
export type ConnectedServiceRunTeamPoolSelection = z.infer<typeof ConnectedServiceRunTeamPoolSelectionSchema>;

export const ConnectedServiceRunMaterializeSuccessResponseSchema = z.strictObject({
    ok: z.literal(true),
    result: z.strictObject({
        activationId: z.string().check(z.uuid()),
        env: z.record(z.string(), z.string()),
        producedConnectedAccountPurposes: z.optional(z.array(z.string())),
        unsetEnvKeys: z.optional(z.array(z.string())),
        /** The materializations' own secret set (the credential collector's), for the Run's transcript scope. */
        secretValues: z.optional(z.array(z.string().check(z.minLength(1)))),
        connectedServicesBindings: z.unknown(),
        registration: ExecutionRunConnectedServicesRegistrationV1Schema,
        teamPoolSelection: z.optional(ConnectedServiceRunTeamPoolSelectionSchema),
    }),
});
export type ConnectedServiceRunMaterializeSuccessResponse = z.infer<typeof ConnectedServiceRunMaterializeSuccessResponseSchema>;

export const ConnectedServiceRunReleaseResultSchema = z.union([
    z.strictObject({ ok: z.literal(true), released: z.boolean() }),
    z.strictObject({ ok: z.literal(false), errorCode: z.enum([
        'connected_service_run_cleanup_failed', 'connected_service_run_cleanup_unavailable',
    ]) }),
]);

export const ConnectedServiceRunReleaseRequestSchema = z.object({
    runId: z.string().check(z.trim(), z.minLength(1)),
    runnerPid: z.number().check(z.int(), z.positive()),
    activationId: z.string().check(z.uuid()),
});
export type ConnectedServiceRunReleaseRequest = z.infer<typeof ConnectedServiceRunReleaseRequestSchema>;
export const ConnectedServiceRunRuntimeTurnCompletedRequestSchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(ConnectedServiceRunReleaseRequestSchema);
export const ConnectedServiceRunRuntimeTurnCompletedResultSchema = z.strictObject({ ok: z.literal(true), accepted: z.boolean() });
export type ConnectedServiceRunRuntimeTurnCompletedHandler = (input: ConnectedServiceRunReleaseRequest) => Promise<z.infer<typeof ConnectedServiceRunRuntimeTurnCompletedResultSchema>>;

export const ConnectedServiceRunRuntimeAuthRefreshRequestSchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ConnectedServiceRunReleaseRequestSchema, {
    serviceId: ConnectedServiceRuntimeAuthRefreshServiceIdSchema,
    refreshAttemptId: z.string().check(z.trim(), z.minLength(1)),
    selection: ConnectedServiceRuntimeAuthRefreshSelectionSchema,
    expectedCredentialRevision: ConnectedServiceCredentialRevisionV1Schema,
    planType: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
    failingAccessTokenFingerprint: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
    reason: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
}));
export type ConnectedServiceRunRuntimeAuthRefreshRequest = z.infer<typeof ConnectedServiceRunRuntimeAuthRefreshRequestSchema>;
export type ConnectedServiceRunRuntimeAuthRefreshHandler = (
    input: ConnectedServiceRunRuntimeAuthRefreshRequest,
) => Promise<ConnectedServiceDaemonAuthBridgeRefreshResult>;

export const ConnectedServiceRunRuntimeFailureRecoveryRequestSchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ConnectedServiceRunReleaseRequestSchema, {
    registration: z.optional(ExecutionRunConnectedServicesRegistrationV1Schema),
    nativeResumeId: z.nullable(z.string().check(z.trim(), z.minLength(1))),
    interruptedOriginId: z.string().check(z.trim(), z.minLength(1)),
    classification: z.optional(z.pipe(z.unknown(), z.transform((value, ctx) => {
        const classification = sanitizeConnectedServiceRuntimeFailureClassification(value);
        if (!classification) {
            ctx.issues.push({ code: "custom", message: 'Invalid connected service classification', input: ctx.value });
            return z.NEVER;
        }
        return classification;
    }))),
    diagnostic: z.optional(z.unknown()),
})).check(z.refine((input) => input.classification !== undefined || input.diagnostic !== undefined));
export type ConnectedServiceRunRuntimeFailureRecoveryRequest = z.infer<typeof ConnectedServiceRunRuntimeFailureRecoveryRequestSchema>;
export const ConnectedServiceRunRuntimeFailureRecoveryResultSchema = z.union([
    z.strictObject({ status: z.literal('continue'), input: z.string().check(z.minLength(1)), rematerialize: z.boolean() }),
    z.strictObject({ status: z.literal('failed'), reason: z.optional(z.union([z.string(), ProviderErrorV1Schema])) }),
]);
export type ConnectedServiceRunRuntimeFailureRecoveryResult = z.infer<typeof ConnectedServiceRunRuntimeFailureRecoveryResultSchema>;
/** Optional progress on the admitted recovery request; the final result is unchanged. */
export const ConnectedServiceRunRuntimeFailureRecoveryFrameSchema = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('waiting'), recovery: SessionUsageLimitRecoveryV1Schema }),
    z.strictObject({ type: z.literal('result'), result: ConnectedServiceRunRuntimeFailureRecoveryResultSchema }),
]);
export type ConnectedServiceRunRuntimeFailureRecoveryFrame = z.infer<typeof ConnectedServiceRunRuntimeFailureRecoveryFrameSchema>;
export type ConnectedServiceRunRuntimeFailureRecoveryHandler = (
    input: ConnectedServiceRunRuntimeFailureRecoveryRequest, signal: AbortSignal,
    onRecoveryWaiting?: (recovery: import('@happier-dev/protocol').SessionUsageLimitRecoveryV1) => void,
) => Promise<ConnectedServiceRunRuntimeFailureRecoveryResult>;
export const ConnectedServiceRunGenerationCurrentRequestSchema = z.object({
    runId: z.string().check(z.trim(), z.minLength(1)),
    runnerPid: z.number().check(z.int(), z.positive()),
    registration: z.optional(ExecutionRunConnectedServicesRegistrationV1Schema),
});
export type ConnectedServiceRunGenerationCurrentRequest = z.infer<
    typeof ConnectedServiceRunGenerationCurrentRequestSchema
>;

export const ConnectedServiceRunGenerationCurrentResultSchema = z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      current: z.boolean(),
      refusal: z.optional(z.literal(POOL_WITHOUT_ACCOUNT)),
      personalPoolChanged: z.optional(z.literal(true)),
    }),
    z.object({ ok: z.literal(false), failureCause: ActionFailureCauseV1Schema }),
]);
export type ConnectedServiceRunGenerationCurrentResult = z.infer<typeof ConnectedServiceRunGenerationCurrentResultSchema>;

export const CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES = {
    unavailable: 'connected_service_run_materialization_unavailable',
    blocked: 'connected_service_run_materialization_blocked',
    stale: 'connected_service_run_activation_stale',
    modelUnavailable: 'connected_service_run_model_unavailable',
    noEligibleMember: 'no_eligible_member',
    resumeUnavailable: 'provider_session_state_unavailable_for_resume',
    requesterHomeUnavailable: 'requester_agent_credential_isolation_unavailable',
} as const;

/** The accounts a Run was opened with aren't the ones it would get now. */
export const EXECUTION_RUN_ACCOUNTS_CHANGED = 'execution_run_connected_service_generation_refresh_required';

export const ConnectedServiceRunCurrentnessErrorCodeSchema = z.enum([
    EXECUTION_RUN_ACCOUNTS_CHANGED,
    ...CONNECTED_SERVICE_GROUP_MUTATION_CURRENTNESS_FAILURE_CODES,
    ...CONNECTED_SERVICE_CURRENTNESS_AUTHORITY_FAILURE_CODES,
]);

export const ConnectedServiceRunMaterializationFailureResponseSchema = z.strictObject({
    ok: z.literal(false),
    errorCode: z.union([
        z.enum([CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.unavailable,
            CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.blocked,
            CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.modelUnavailable,
            CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.noEligibleMember,
            CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.resumeUnavailable,
            CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.requesterHomeUnavailable]),
        ConnectedServiceRunCurrentnessErrorCodeSchema,
    ]),
    modelId: z.optional(z.string()),
    poolName: z.optional(z.string()),
    errorMessage: z.optional(z.string()),
    uxDiagnostic: z.optional(ConnectedServiceUxDiagnosticV1Schema),
    failureCause: z.optional(SessionRuntimeFailureCauseV1Schema),
});

// The daemon selected the payer and model without opening a native credential. The Run opens the Team provider route.
export const ConnectedServiceRunTeamPoolResponseSchema = z.extend(ConnectedServiceRunMaterializationFailureResponseSchema, {
    errorCode: z.literal(CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.blocked),
    activationId: z.string().check(z.uuid()),
    teamPoolSelection: ConnectedServiceRunTeamPoolSelectionSchema,
});
export type ConnectedServiceRunTeamPoolResponse = z.infer<typeof ConnectedServiceRunTeamPoolResponseSchema>;

/** `brought: null` says that none was sent. Anything that kept the daemon from looking is a failure with its own reason. */
export const ConnectedServiceRunBroughtAgentsAnswerSchema = z.strictObject({
    brought: z.nullable(z.strictObject({ accountId: z.string().check(z.minLength(1)), agents: z.array(RunOwnAgentV1Schema) })),
});
export type ConnectedServiceRunBroughtAgents = z.infer<typeof ConnectedServiceRunBroughtAgentsAnswerSchema>['brought'];
export const ConnectedServiceRunBroughtAgentsResultSchema = z.union([
    ConnectedServiceRunBroughtAgentsAnswerSchema, ConnectedServiceRunMaterializationFailureResponseSchema]);
export type ConnectedServiceRunBroughtAgentsReader = (input: z.infer<typeof ConnectedServiceRunBroughtAgentsRequestSchema>) =>
    Promise<z.infer<typeof ConnectedServiceRunBroughtAgentsResultSchema>>;

export const ConnectedServiceRunRejectedStartRequestSchema = z.strictObject({
    runId: z.string().check(z.trim(), z.minLength(1)),
    runnerPid: z.number().check(z.int(), z.positive()),
    activationId: z.string().check(z.uuid()),
    modelId: z.string().check(z.trim(), z.minLength(1)),
    classification: z.pipe(z.unknown(), z.transform((value, ctx) => {
        const classification = sanitizeConnectedServiceRuntimeFailureClassification(value);
        if (!classification) {
            ctx.issues.push({ code: "custom", message: 'Invalid connected service classification', input: ctx.value });
            return z.NEVER;
        }
        return classification;
    })),
});
export type ConnectedServiceRunRejectedStartRequest = z.infer<typeof ConnectedServiceRunRejectedStartRequestSchema>;
export const ConnectedServiceRunRejectedStartResultSchema = z.union([
    z.strictObject({ ok: z.literal(true), retry: z.literal(true) }),
    z.extend(ConnectedServiceRunMaterializationFailureResponseSchema, {
        errorCode: z.union([ConnectedServiceRunMaterializationFailureResponseSchema.shape.errorCode,
            z.literal(CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.stale)]),
    }),
]);
export type ConnectedServiceRunRejectedStartResult = z.infer<typeof ConnectedServiceRunRejectedStartResultSchema>;
export type ConnectedServiceRunRejectedStartHandler = (
    input: ConnectedServiceRunRejectedStartRequest,
) => Promise<ConnectedServiceRunRejectedStartResult>;

export type ConnectedServiceRunMaterializationHandlerResult =
    | Readonly<{
        ok: true;
        activationId: string;
        env: Readonly<Record<string, string>>;
        producedConnectedAccountPurposes?: readonly string[];
        unsetEnvKeys?: readonly string[];
        secretValues?: readonly string[];
        connectedServicesBindings: unknown;
        registration: ExecutionRunConnectedServicesRegistrationV1;
        teamPoolSelection?: ConnectedServiceRunTeamPoolSelection;
    }>
    | ConnectedServiceRunTeamPoolResponse
    | z.infer<typeof ConnectedServiceRunMaterializationFailureResponseSchema>;

export type ConnectedServiceRunMaterializationHandler = (
    input: ConnectedServiceRunMaterializeRequest,
    signal?: AbortSignal,
) => Promise<ConnectedServiceRunMaterializationHandlerResult>;

export type ConnectedServiceRunReleaseHandler = (
    input: ConnectedServiceRunReleaseRequest,
) => Promise<z.infer<typeof ConnectedServiceRunReleaseResultSchema>>;

export type ConnectedServiceRunGenerationCurrentHandler = (
    input: ConnectedServiceRunGenerationCurrentRequest,
) => Promise<ConnectedServiceRunGenerationCurrentResult>;
