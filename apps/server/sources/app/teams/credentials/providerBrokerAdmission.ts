import type { TeamCredentialPoolSourceEligibility } from './poolSourceEligibility';
import { brokerFailureForBindingRejection } from './brokerBindingFailure';
export { openTeamCredentialActionBroker, admitTeamCredentialActionBrokerRequest } from './actionBrokerAdmission';
import { z } from 'zod/mini';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { PROVIDER_BROKER_TEAM_POLICY_REFUSAL_PHASE, ProviderBrokerTeamPolicyRefusalV1Schema, PROVIDER_BROKER_ROUTE_AUDIENCE_V1, ProviderBrokerOpenRequestV1Schema, ProviderBrokerRequestAdmissionV1Schema, SignedProviderBrokerModelRouteGrantV1Schema, type ProviderBrokerAdmissionFailureCodeV1, type ProviderBrokerOpenRequestV1, type ProviderBrokerOpenResponseV1, type ProviderBrokerRequestAdmissionV1, type ProviderBrokerRequestPolicyProjectionV1, type ProviderBrokerSourceOpenFailureReasonV1, type SignedProviderBrokerModelRouteGrantV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { ProviderErrorCodeV1 } from '@happier-dev/protocol/providers/errors';
import { isSharedConnectionRefusalCodeV1 } from '@happier-dev/protocol/providers/sharedConnectionRefusalV1';
import { isTeamCredentialShareProjectionRefusalV1 } from '@happier-dev/protocol/rpc/providers';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { IrohEndpointDescriptorV1Schema } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import type { MachineIrohEndpointAuthorityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { TeamCredentialRequestPolicyV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { type TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { canDiscloseBrokerInferenceQuota } from './brokerInferenceQuotaVisibility';
import { type SessionTeamCredentialBindingRejectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { type TeamCredentialUsageLimitDenialV1 } from '@happier-dev/protocol/teams';
import type { VerifiedEphemeralSessionRunnerPrincipal } from '@happier-dev/protocol/ephemeralRunner/principal';

import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { hasCurrentSessionScopedMachineAccessInTx } from '@/app/api/socket/sessionScopedBinding';
import { readQualifiedConnectedAccountGroupSourceSnapshotInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/groupRepository';
import { readActiveBrokerJobRowsInTx } from './activeBrokerJobRead';
import { reportBrokerAdmissionFailure } from '@/app/providers/brokerRefusalDiagnostic';
import { classifyMachineDaemonPresence, getMachineDaemonPresenceInventory, getRunnerMachineRuntimePresence, type MachineDaemonPresenceInventory, type MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { projectAvailableMachineIrohEndpointAuthority } from '@/app/machines/machineStateGuards';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { readSessionAccountCursorAudienceInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { readTeamCredentialBrokerPresenceDemand, resolveTeamCredentialBrokerPlacementInTx, resolveTeamCredentialBrokerPlacementFingerprint, resolveTeamCredentialBrokerJobFingerprint, type TeamCredentialBrokerPlacementResolution } from './brokerPlacementResolver';
import { resolveTeamCredentialEntitlementInTx } from './resourceAccess';
import { admitTeamCredentialOperationBindingInTx, type ExecutionRunCredentialContext, type TeamCredentialOperationConsumer } from './sessionBinding';
import { admitTeamCredentialUsageInTx } from './teamCredentialUsageAdmission';
import { TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE } from '@/app/usage/usageSourceClassifier';
import { signProviderBrokerRouteGrantV1 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { isTeamCredentialModelAllowed, projectTeamCredentialProviderModels, type TeamCredentialProviderSource } from './providerModelProjection';
import type { MachinePoolCandidateSnapshot } from '@/app/machines/pools/machinePoolService';
import { verifyRunnerBrokerOpenSelectionInTx } from '@/app/ephemeralRunner/runnerBrokerOpenSelection';
import { acquireProviderBrokerConsumerAdmissionInTx, admitProviderBrokerConsumerInTx, admitProviderBrokerTopology, classifyProviderBrokerSessionPresence, readProviderBrokerInitiatorEndpointInTx } from '@/app/providers/brokerConsumerAdmission';

type ProviderProjectionReader = (input: Readonly<{
    teamId: string | null;
    resourceId: string;
    custodianAccountId: string;
    brokerMachineId: string;
    source: TeamCredentialProviderSource;
    agentTargetKey: string;
    application: ProviderBrokerOpenRequestV1['application'];
    modelId: string;
    sourceRevision?: string;
}>) => Promise<unknown>;

type PoolSourceEligibilityReader = (input: Readonly<{
    custodianAccountId: string;
    machineIds: readonly string[];
    teamId: string | null;
    resourceId: string;
    resourceRevision: number;
    source: TeamCredentialSourceBindingV1;
    application: ProviderBrokerOpenRequestV1['application'];
    modelId: string;
    sourceRevision?: string;
    signal: AbortSignal;
}>) => Promise<Readonly<{
    eligibleMachineIds: ReadonlySet<string>;
    reasons: ReadonlyMap<string, string>;
}>>;

type BrokerOpenPresenceReader = (input: Readonly<{
    initiatorAccountId: string;
    initiatorMachineId: string;
    brokerAccountId: string;
    brokerMachineIds: readonly string[];
}>) => Promise<Readonly<{
    initiatorPresence: MachineDaemonPresenceInventory;
    brokerPresence: MachineDaemonPresenceInventory;
}>>;

export function createTeamCredentialBrokerPresenceReader(
    io: MachineDaemonPresenceSocketServer,
    runnerPrincipal?: VerifiedEphemeralSessionRunnerPrincipal,
): BrokerOpenPresenceReader {
    return async presence => {
        const [initiatorPresence, brokerPresence] = await Promise.all([
            runnerPrincipal
                ? getRunnerMachineRuntimePresence({ io, principal: runnerPrincipal })
                : getMachineDaemonPresenceInventory({ io, accountId: presence.initiatorAccountId, machineIds: [presence.initiatorMachineId] }),
            getMachineDaemonPresenceInventory({ io, accountId: presence.brokerAccountId, machineIds: presence.brokerMachineIds }),
        ]);
        return { initiatorPresence, brokerPresence };
    };
}

/**
 * Provider broker streams use the existing native machine/1 HTTP tunnel, so
 * their signed open authority uses that carrier's admission/capture window.
 * This expiry bounds opening a new tunnel only; Session/Run and per-request
 * currentness remain owned by broker admission and are never extended by it.
 */
export const PROVIDER_BROKER_ROUTE_GRANT_TTL_MS =
    DIRECT_ROUTE_GRANT_TTL_MS.directTcpTunnel;

type BrokerRefusalReason = Extract<TeamCredentialBrokerPlacementResolution, { error: 'broker_unavailable' }>['refusalReason']
    | ProviderBrokerSourceOpenFailureReasonV1 | ProviderErrorCodeV1
    | 'binding_broker_unavailable' | 'broker_endpoint_changed' | 'preparation_endpoint_changed'
    | 'initiator_endpoint_missing' | 'initiator_offline' | 'initiator_presence_unknown'
    | 'placement_endpoint_missing' | 'presence_read_failed' | 'eligibility_read_failed' | 'eligibility_aborted'
    | 'broker_custodian_mismatch' | 'binding_resource_mismatch' | 'binding_delivery_mismatch'
    | 'binding_broker_entitlement_missing' | 'runner_selection_missing' | 'resource_lookup_missing'
    | 'execution_run_resource_entitlement_unavailable' | 'execution_run_broker_entitlement_missing'
    | 'consumer_machine_access_missing' | 'session_missing_or_inactive' | 'session_presence_unavailable' | 'session_turn_not_in_progress'
    | 'session_turn_binding_mismatch' | 'execution_run_occurrence_mismatch' | 'execution_run_turn_not_active'
    | 'broker_job_resource_moved'
    | 'binding_resource_revision_mismatch' | 'resource_revision_mismatch' | 'execution_run_entitlement_revision_mismatch'
    | 'request_catalog_resource_revision_mismatch'
    | 'prepared_resource_revision_changed' | 'prepared_resource_pool_eligibility_changed'
    | 'runner_selection_resource_mismatch' | 'runner_selection_revision_mismatch'
    | 'runner_selection_application_mismatch' | 'runner_selection_source_revision_mismatch';

type Failure = Readonly<{
    ok: false;
    reasonCode: ProviderBrokerAdmissionFailureCodeV1 | 'token_limit_unavailable';
    usageLimit?: TeamCredentialUsageLimitDenialV1;
    failureCause?: Extract<ProviderBrokerOpenResponseV1, { ok: false }>['failureCause'];
    refusalReason?: BrokerRefusalReason
        | Exclude<SessionTeamCredentialBindingRejectionV1, 'broker_unavailable'>
        | 'binding_missing';
    revisionComparison?: Readonly<{ expectedRevision: number; observedRevision: number }>;
}>;

type PublicFailure = Omit<Failure, 'refusalReason' | 'revisionComparison'>;

export type TeamCredentialProviderBrokerOpenResult =
    | Readonly<{
        ok: true;
        authority: SignedProviderBrokerModelRouteGrantV1;
        target: Extract<ProviderBrokerOpenResponseV1, { ok: true }>['target'];
    }>
    | PublicFailure;

export type TeamCredentialProviderBrokerOpenInput = Readonly<{
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    request: ProviderBrokerOpenRequestV1;
    restrictedAttachedSessionId?: string;
    readCurrentPresence: BrokerOpenPresenceReader;
    nowMs: number;
    grantId: string;
    signingKey: Readonly<{ keyId: string; secretKey: Uint8Array }>;
    readProviderProjection: ProviderProjectionReader;
    readPoolSourceEligibility?: PoolSourceEligibilityReader;
    resolveExecutionRunCurrentness?: TeamCredentialExecutionRunCurrentnessResolver;
    verifyRefreshAuthority?: (authority: SignedProviderBrokerModelRouteGrantV1) => boolean;
    signal?: AbortSignal;
}>;

type TeamCredentialProviderBrokerPreparedInput = TeamCredentialProviderBrokerOpenInput & Readonly<{
    initiatorPresence: MachineDaemonPresenceInventory;
    brokerPresence: MachineDaemonPresenceInventory;
}>;

type TeamCredentialProviderBrokerOperation =
    | Readonly<{ kind: 'session'; sessionId: string }>
    | Readonly<{ kind: 'execution_run'; executionRunId: string }>;

const PROVIDER_MODEL_SESSION_SLOT = { kind: 'provider_model' } as const;

function brokerOperationIdentity(consumer: ProviderBrokerOpenRequestV1['consumer']): string {
    return consumer.kind === 'session' ? consumer.sessionId : consumer.executionRunId;
}

type TeamCredentialProviderBrokerRequestAdmissionSuccess<
    TOperation extends TeamCredentialProviderBrokerOperation = TeamCredentialProviderBrokerOperation,
> = Readonly<{
    ok: true;
    resourceId: string;
    brokerMachineId: string;
    source: TeamCredentialSourceBindingV1;
    operation: TOperation;
    usageEventId: string | null;
    quotaVisible: boolean;
}>;

export type TeamCredentialProviderBrokerRequestAdmissionResult =
    | TeamCredentialProviderBrokerRequestAdmissionSuccess
    | PublicFailure;

export type TeamCredentialExecutionRunCurrentnessResolver = (input: Readonly<{
    executionRunId: string;
    requestingAccountId: string;
    workerMachineId: string;
    expectedIntent?: import('@happier-dev/protocol').ExecutionRunIntent;
    expectedOccurrenceId: string | null;
    resolveCredentialContext?: true;
    expectedDirectMaterialUse?: import('@happier-dev/protocol/teams').TeamCredentialDirectMaterialUseV1;
}>) => Promise<
    | Readonly<{
        ok: true;
        parentSessionId: string | null;
        credentialContext?: ExecutionRunCredentialContext;
        occurrenceId: string;
        intent: import('@happier-dev/protocol').ExecutionRunIntent;
        runtimeState: 'active_turn' | 'idle';
        activeTurnId?: string | null;
        /**
         * The Run owner's own accepted provider-model selection, or null when
         * the Run selected nothing and inherits its parent Session's. Only
         * broker admission consumes it; absent means unproven.
         */
        teamCredentialProviderModel?: Readonly<{
            resourceId: string;
            deliveryMode: import('@happier-dev/protocol/teams').TeamCredentialRouteV1;
        }> | null;
    }>
    | Failure
>;

function failure(reasonCode: Failure['reasonCode'], usageLimit?: TeamCredentialUsageLimitDenialV1): Failure {
    if (reasonCode === 'broker_unavailable') return brokerUnavailable('binding_broker_unavailable');
    return { ok: false, reasonCode, ...(usageLimit ? { usageLimit } : {}) };
}

/** Reasons about the caller's own computer or Session, or about a presence check Home couldn't finish. */
const CALLER_VISIBLE_BROKER_REASONS: ReadonlySet<BrokerRefusalReason> = new Set<BrokerRefusalReason>([
    'initiator_endpoint_missing', 'initiator_offline', 'initiator_presence_unknown',
    'session_presence_unavailable', 'presence_read_failed', 'broker_presence_unknown',
]);

/**
 * The caller learns its own reasons exactly. Everything about the sharer's computers or Machine Pool
 * reaches it as one code; the exact reason stays in Home's log.
 */
function brokerUnavailable(refusalReason: BrokerRefusalReason): Failure {
    return { ok: false, reasonCode: 'broker_unavailable', refusalReason, failureCause: {
        phase: 'providers.team_credential.broker_admission', errorClass: 'Error',
        errorCode: CALLER_VISIBLE_BROKER_REASONS.has(refusalReason) ? refusalReason : 'broker_computer_unavailable',
        httpStatus: null,
    } };
}

function closedFailure(reasonCode: Failure['reasonCode'], refusalReason: BrokerRefusalReason): Failure {
    return { ok: false, reasonCode, refusalReason };
}

/** Preserve the deciding prerequisite for an already entitled broker-open caller. */
function unavailableBrokerOpen(
    refusalReason: 'resource_corrupt' | ProviderBrokerSourceOpenFailureReasonV1 | ProviderErrorCodeV1,
): Failure {
    return { ok: false, reasonCode: 'resource_unavailable', refusalReason, failureCause: {
        phase: 'providers.team_credential.broker_admission',
        errorClass: 'Error', errorCode: refusalReason, httpStatus: null,
    } };
}

function resourceChanged(refusalReason: BrokerRefusalReason,
    revisionComparison?: Failure['revisionComparison']): Failure {
    return { ok: false, reasonCode: 'resource_changed', refusalReason,
        ...(revisionComparison ? { revisionComparison } : {}) };
}

function consumerAdmissionFailure(reasonCode: ProviderBrokerAdmissionFailureCodeV1): Failure {
    if (reasonCode === 'broker_unavailable') return brokerUnavailable('session_presence_unavailable');
    return reasonCode === 'resource_forbidden'
        ? closedFailure(reasonCode, 'consumer_machine_access_missing')
        : failure(reasonCode);
}

function bindingFailure(
    reasonCode: Failure['reasonCode'],
    refusalReason: SessionTeamCredentialBindingRejectionV1 | 'binding_missing',
): Failure {
    return {
        ok: false,
        reasonCode,
        refusalReason: refusalReason === 'broker_unavailable' ? 'binding_broker_unavailable' : refusalReason,
    };
}

/**
 * Whose accepted selection authorizes this broker operation. A Session is its
 * own witness. An Execution Run is authorized on the selection its own Run
 * owner attests (`PLAN.md` §2.3 — an independently owned Run binding), never
 * on whatever resource the open names; a Run that selected nothing inherits,
 * so it is authorized on its parent Session's accepted selection and only on
 * that. The admission owner then requires the admitted resource and route to
 * be this operation's.
 */
function brokerOperationConsumer(
    consumer: ProviderBrokerOpenRequestV1['consumer'],
    executionRun: Pick<CurrentExecutionRun, 'parentSessionId' | 'teamCredentialProviderModel' | 'credentialContext'> | null,
    resourceId: string,
): TeamCredentialOperationConsumer | Failure {
    if (consumer.kind === 'session') return { kind: 'session', sessionId: consumer.sessionId, resourceId };
    if (executionRun === null || executionRun.teamCredentialProviderModel === undefined) {
        return failure('execution_run_authority_unavailable');
    }
    const own = executionRun.teamCredentialProviderModel;
    if (own === null) {
        return executionRun.parentSessionId === null
            ? failure('operation_not_current')
            : { kind: 'session', sessionId: executionRun.parentSessionId };
    }
    if (own.resourceId !== resourceId || own.deliveryMode !== 'brokered') return failure('operation_not_current');
    return { kind: 'execution_run', parentSessionId: executionRun.parentSessionId, resourceId: own.resourceId,
        ...executionRun.credentialContext };
}


type ModelCatalogAuthorization = Readonly<{
    ok: true;
    requestPolicySnapshot?: ProviderBrokerRequestPolicyProjectionV1;
}>;

/**
 * Metadata-only authorization for the current source-owned model projection.
 * For private endpoint resolution the authenticated custodian can request the
 * source and policy at the signed job revision in this same read.
 */
export async function authorizeTeamCredentialProviderModelCatalog(
    input: Parameters<typeof authorizeTeamCredentialProviderModelCatalogUnreported>[0],
): Promise<ModelCatalogAuthorization | PublicFailure> {
    const result = await authorizeTeamCredentialProviderModelCatalogUnreported(input);
    return result.ok ? result : reportBrokerAdmissionFailure('catalog', result);
}

async function authorizeTeamCredentialProviderModelCatalogUnreported(
    input: Readonly<{
        authenticatedBrokerAccountId: string;
        authority: SignedProviderBrokerModelRouteGrantV1;
        verifyAuthority: (authority: SignedProviderBrokerModelRouteGrantV1) => boolean;
    }> & (Readonly<{ expectedResourceRevision: number }> | Readonly<{ includeRequestPolicy: true }>),
): Promise<ModelCatalogAuthorization | Failure> {
    const authority = SignedProviderBrokerModelRouteGrantV1Schema.safeParse(input.authority);
    if (!authority.success || !input.verifyAuthority(authority.data)) return failure('invalid_request');
    // A catalog read is metadata for an admitted job. The signed open already
    // bound the Run occurrence; the Run owner is not asked again here.
    return await inReadSnapshot(async tx => {
        const grant = authority.data.payload;
        if (grant.target.custodianAccountId !== input.authenticatedBrokerAccountId) {
            return closedFailure('resource_forbidden', 'broker_custodian_mismatch');
        }
        const job = await readActiveBrokerJobInTx(tx, {
            grant,
            ...('expectedResourceRevision' in input
                ? { expectedResourceRevision: input.expectedResourceRevision }
                : { includeRequestPolicy: input.includeRequestPolicy }),
            generation: false,
            executionRun: null,
        });
        return job.ok ? { ok: true, ...(job.requestPolicySnapshot
            ? { requestPolicySnapshot: job.requestPolicySnapshot } : {}) } : job;
    });
}

type CurrentExecutionRun = Extract<
    Awaited<ReturnType<TeamCredentialExecutionRunCurrentnessResolver>>,
    { ok: true }
>;

type BrokerOpenPreparation = Readonly<{
    request: ProviderBrokerOpenRequestV1;
    poolRequest?: PoolRequest;
    sessionId: string | null;
    executionRunOccurrenceId: string | null;
    resource: Readonly<{
        teamId: string | null;
        custodianAccountId: string;
        brokerMachineId: string | null;
        brokerPoolId: string | null;
        revision: number;
    }>;
    source: TeamCredentialProviderSource;
    allowedModelIds: readonly string[] | null;
    initiatorEndpoint: Readonly<{ endpointId: string; revision: number; machineKind: string; custodianAccountId: string }>;
    poolSnapshot: MachinePoolCandidateSnapshot | null;
    poolCandidateMachineIds: readonly string[];
    broker: Readonly<{
        machineId: string;
        endpointAuthority: MachineIrohEndpointAuthorityV1;
    }> | null;
}>;

type PoolRequest = NonNullable<SignedProviderBrokerModelRouteGrantV1['payload']['poolRequest']>;

type BrokerOpenDurableAuthorization = Readonly<{
    request: ProviderBrokerOpenRequestV1;
    poolRequest?: PoolRequest;
    sessionId: string | null;
    executionRunOccurrenceId: string | null;
    resource: BrokerOpenPreparation['resource'];
    source: TeamCredentialProviderSource;
    allowedModelIds: readonly string[] | null;
    initiatorEndpoint: BrokerOpenPreparation['initiatorEndpoint'];
    pinnedMachineId: string | null;
}>;

type BrokerOpenPreparationResult = BrokerOpenPreparation | Failure;

function isFailure(value: object): value is Failure {
    return 'ok' in value && value.ok === false;
}

function poolSnapshotsEqual(
    left: MachinePoolCandidateSnapshot | null,
    right: MachinePoolCandidateSnapshot | null,
): boolean {
    if (left === null || right === null) return left === right;
    const leftMembers = [...left.members].sort((a, b) => a.machineId.localeCompare(b.machineId));
    const rightMembers = [...right.members].sort((a, b) => a.machineId.localeCompare(b.machineId));
    // Only the Pool definition is compared. Another member's live socket
    // coming or going between the two reads is not a change to this open:
    // the selected Machine's own presence, eligibility and endpoint are
    // rechecked independently by the final placement resolution.
    return left.poolId === right.poolId
        && left.revision === right.revision
        && leftMembers.length === rightMembers.length
        && leftMembers.every((member, index) => {
            const candidate = rightMembers[index];
            return candidate !== undefined
                && member.machineId === candidate.machineId
                && member.priorityTier === candidate.priorityTier
                && member.enabled === candidate.enabled;
        });
}

function preparationChangeFailure(
    left: BrokerOpenPreparation,
    right: BrokerOpenPreparation,
): Failure | null {
    if (!poolSnapshotsEqual(left.poolSnapshot, right.poolSnapshot)) return resourceChanged('prepared_resource_pool_eligibility_changed');
    const exactBrokerChanged = left.broker !== null && (
        right.broker === null
        || left.broker.machineId !== right.broker.machineId
        || left.broker.endpointAuthority.endpointId !== right.broker.endpointAuthority.endpointId
        || left.broker.endpointAuthority.revision !== right.broker.endpointAuthority.revision
    );
    if (left.initiatorEndpoint.custodianAccountId !== right.initiatorEndpoint.custodianAccountId
        || left.initiatorEndpoint.endpointId !== right.initiatorEndpoint.endpointId
        || left.initiatorEndpoint.revision !== right.initiatorEndpoint.revision
        || exactBrokerChanged) {
        return brokerUnavailable('preparation_endpoint_changed');
    }
    return null;
}

async function resolveOpenExecutionRunCurrentness(
    input: TeamCredentialProviderBrokerOpenInput,
    request: ProviderBrokerOpenRequestV1,
    options?: Readonly<{ resolveCredentialContext?: true; expectedOccurrenceId?: string }>,
): Promise<CurrentExecutionRun | Failure | null> {
    if (request.consumer.kind !== 'execution_run') return null;
    if (!input.resolveExecutionRunCurrentness) return failure('execution_run_authority_unavailable');
    const previousGrant = (request.refreshAuthority ?? request.poolMember?.authority)?.payload;
    const expectedOccurrenceId = options?.expectedOccurrenceId ?? previousGrant?.executionRunOccurrenceId ?? null;
    const current = await input.resolveExecutionRunCurrentness({
        executionRunId: request.consumer.executionRunId,
        requestingAccountId: input.actorAccountId,
        workerMachineId: request.initiatorMachineId,
        expectedOccurrenceId,
        ...(options?.resolveCredentialContext ? { resolveCredentialContext: true } : {}),
    });
    if (!current.ok) return current;
    if (input.restrictedAttachedSessionId !== undefined && current.parentSessionId !== input.restrictedAttachedSessionId) {
        return failure('operation_not_current');
    }
    if (expectedOccurrenceId !== null && current.occurrenceId !== expectedOccurrenceId) {
        return closedFailure('operation_not_current', 'execution_run_occurrence_mismatch');
    }
    return current;
}

/**
 * Authorizes the durable Session/Run binding and resource before callers read
 * Machine presence or contact any daemon. Availability and endpoint facts are
 * deliberately left to the later preparation stage and its final recheck.
 */
async function authorizeTeamCredentialProviderBrokerOpenDurableInTx(
    tx: Tx,
    input: TeamCredentialProviderBrokerOpenInput & Readonly<{
        runnerPrincipal?: VerifiedEphemeralSessionRunnerPrincipal;
    }>,
    outerRequest: ProviderBrokerOpenRequestV1,
    executionRun: CurrentExecutionRun | null,
    revalidateSession: boolean,
): Promise<BrokerOpenDurableAuthorization | Failure> {
    // A restricted Runner consumes the exact placement its reviewed activation
    // froze. Ordinary fresh opens let the placement owner select a Pool member.
    const runnerSelection = input.runnerPrincipal
        ? await verifyRunnerBrokerOpenSelectionInTx(tx, {
            principal: input.runnerPrincipal,
            request: outerRequest,
        })
        : null;
    if (input.runnerPrincipal && !runnerSelection) {
        return closedFailure('resource_forbidden', 'runner_selection_missing');
    }
    const borrowed = outerRequest.poolMember
        ? await resolveBorrowedPoolRequestInTx(tx, outerRequest, executionRun)
        : null;
    if (borrowed && isFailure(borrowed)) return borrowed;
    const request = borrowed?.request ?? outerRequest;
    const resourceIdentity = await tx.teamCredentialResource.findUnique({
        where: { id: request.resourceId }, select: { custodianAccountId: true },
    });
    const admissionSessionId = request.consumer.kind === 'session' ? request.consumer.sessionId : executionRun?.parentSessionId;
    const admissionAudience = await readSessionAccountCursorAudienceInTx(tx, admissionSessionId ? [admissionSessionId] : [],
        [input.actorAccountId, ...(resourceIdentity ? [resourceIdentity.custodianAccountId] : [])]);
    await acquireAccountChangePublicationLocksInTx(tx, admissionAudience.accountIds, { includeSingleAccount: true });
    if (!await auth.isSignedCredentialCurrent(tx, { accountId: input.actorAccountId, tokenEpoch: input.authentication.tokenEpoch })) {
        return failure('operation_not_current');
    }
    let sessionId: string | null;
    let executionRunOccurrenceId: string | null = null;
    if (request.consumer.kind === 'execution_run') {
        if (executionRun === null) return failure('execution_run_authority_unavailable');
        sessionId = executionRun.parentSessionId;
        executionRunOccurrenceId = executionRun.occurrenceId;
    } else {
        sessionId = request.consumer.sessionId;
    }
    const consumerAdmission = await admitProviderBrokerConsumerInTx(tx, {
        accountId: input.actorAccountId, initiatorMachineId: request.initiatorMachineId,
        consumer: request.consumer, executionRun,
    });
    if (!consumerAdmission.ok) return consumerAdmissionFailure(consumerAdmission.reasonCode);
    const establishedBrokerMachineId = borrowed ? null : runnerSelection?.brokerMachineId ?? null;
    const establishedPlacement = establishedBrokerMachineId === null
        ? {}
        : {
            expectedBrokerMachineId: establishedBrokerMachineId,
            brokerSelection: 'established' as const,
        };
    const consumer = brokerOperationConsumer(request.consumer, executionRun, outerRequest.resourceId);
    if ('ok' in consumer) return consumer;
    const admitted = await admitTeamCredentialOperationBindingInTx(tx, {
        consumer,
        ...(borrowed ? { poolMemberResourceId: request.resourceId } : {}),
        accountId: input.actorAccountId,
        slot: PROVIDER_MODEL_SESSION_SLOT,
        ...(revalidateSession ? {} : { expectedResourceRevision: request.expectedResourceRevision }),
        ...establishedPlacement,
        deliveryMode: 'brokered',
        authentication: input.authentication,
    }, admissionSessionId && consumerAdmission.session
        ? { id: admissionSessionId, ...consumerAdmission.session } : undefined);
    if (!admitted.ok) {
        if (admitted.reason === 'resource_changed') {
            return resourceChanged('binding_resource_revision_mismatch',
                'revisionComparison' in admitted ? admitted.revisionComparison : undefined);
        }
        // The Session binding owner verifies the exact saved selection, and
        // resource admission checks the audience before it reports a pause.
        // Report withdrawal to the Session without retaining the lender's state.
        if (request.consumer.kind === 'session' && !request.refreshAuthority && !borrowed && admitted.reason === 'disabled') {
            return bindingFailure('access_removed', admitted.reason);
        }
        // Outside that case, precise withdrawal needs an admitted grant or Pool proof.
        if ((request.refreshAuthority || borrowed) && (admitted.reason === 'access_removed' || admitted.reason === 'disabled')) {
            return bindingFailure(admitted.reason, admitted.reason);
        }
        if (consumer.kind === 'execution_run' && consumer.parentSessionId === null) {
            const policy = ProviderBrokerTeamPolicyRefusalV1Schema.safeParse(admitted.reason);
            if (policy.success) {
                return {
                    ...bindingFailure('resource_forbidden', policy.data),
                    failureCause: {
                        phase: PROVIDER_BROKER_TEAM_POLICY_REFUSAL_PHASE, errorClass: 'Error',
                        errorCode: policy.data, httpStatus: null,
                    },
                };
            }
        }
        // An open answers resource-authority refusals with one code
        // so that a resource which exists but is not this caller's cannot be
        // told apart from one that does not exist — the enumeration contract
        // `providerBrokerRoutes.spec.ts` pins. Authentication failure
        // is also precise: the binding owner observes it only after entitlement
        // and Team qualification have admitted this caller's exact source.
        return bindingFailure(
            admitted.reason === 'connected_service_credential_reconnect_required'
                ? brokerFailureForBindingRejection(admitted.reason)
                : admitted.reason === 'team_seat_required' ? admitted.reason
                : 'resource_forbidden',
            admitted.reason,
        );
    }
    if (admitted.binding.resourceId !== request.resourceId) {
        return closedFailure('resource_forbidden', 'binding_resource_mismatch');
    }
    if (admitted.binding.deliveryMode !== 'brokered') {
        return closedFailure('resource_forbidden', 'binding_delivery_mismatch');
    }
    if (!admitted.entitlement.mayBroker) {
        return closedFailure('resource_forbidden', 'binding_broker_entitlement_missing');
    }

    const resource = admitted.resource;
    if (resource.custodianAccountId !== resourceIdentity?.custodianAccountId) {
        throw new TransactionReplayRequiredError('transaction-account-audience-changed');
    }
    if (resource.revision !== admitted.binding.resourceRevision) {
        return resourceChanged('resource_revision_mismatch',
            { expectedRevision: admitted.binding.resourceRevision, observedRevision: resource.revision });
    }
    // Team brokerage serves a different Account. Refuse self-custody before
    // presence/projection work or strict route signing; co-hosted daemons with
    // distinct Account/Machine/endpoint identities still use the normal path.
    if (resource.custodianAccountId === input.actorAccountId) return failure('resource_unavailable');
    const policy = readBrokerRequestPolicy(resource.requestPolicyJson);
    if (!policy) return unavailableBrokerOpen('resource_corrupt');
    const sourceData = admitted.sourceBinding;
    if (borrowed && (sourceData.kind !== 'connected_account'
        || !pluginJsonValuesEqual(sourceData.target.account.service, borrowed.poolService))) {
        return failure('resource_unavailable');
    }
    // A fresh Runner open remains bound to its reviewed selection and revision.
    if (runnerSelection !== null) {
        if (runnerSelection.resourceId !== outerRequest.resourceId) return resourceChanged('runner_selection_resource_mismatch');
        if (runnerSelection.revision !== outerRequest.expectedResourceRevision) {
            return resourceChanged('runner_selection_revision_mismatch',
                { expectedRevision: outerRequest.expectedResourceRevision, observedRevision: runnerSelection.revision });
        }
        if (!pluginJsonValuesEqual(runnerSelection.application, outerRequest.application)) return resourceChanged('runner_selection_application_mismatch');
        if (runnerSelection.sourceRevision !== outerRequest.sourceRevision) return resourceChanged('runner_selection_source_revision_mismatch');
    }
    const initiatorEndpoint = await readProviderBrokerInitiatorEndpointInTx(tx, {
        accountId: input.actorAccountId,
        machineId: request.initiatorMachineId,
        sessionId,
    });
    if (!initiatorEndpoint) return brokerUnavailable('initiator_endpoint_missing');
    return {
        request,
        ...(borrowed ? { poolRequest: borrowed.poolRequest } : {}),
        sessionId,
        executionRunOccurrenceId,
        resource,
        source: sourceData,
        allowedModelIds: policy.data?.allowedModelIds ?? null,
        initiatorEndpoint,
        pinnedMachineId: establishedBrokerMachineId,
    };
}

/** Resolves transport placement for an already-authorized broker open. */
async function prepareBrokerOpenPlacement(
    tx: Tx,
    input: Pick<TeamCredentialProviderBrokerPreparedInput, 'initiatorPresence' | 'brokerPresence'>,
    authorized: BrokerOpenDurableAuthorization,
    poolSourceEligibility: TeamCredentialPoolSourceEligibility | null,
): Promise<BrokerOpenPreparationResult> {
    const { request: parsedRequest, resource, pinnedMachineId } = authorized;
    const initiatorEndpoint = authorized.initiatorEndpoint;
    const initiatorPresence = classifyMachineDaemonPresence(input.initiatorPresence, parsedRequest.initiatorMachineId);
    if (initiatorPresence !== 'connected') {
        return brokerUnavailable(initiatorPresence === 'unknown' ? 'initiator_presence_unknown' : 'initiator_offline');
    }
    const placement = await resolveTeamCredentialBrokerPlacementInTx(tx, {
        resource: {
            id: parsedRequest.resourceId,
            custodianAccountId: resource.custodianAccountId,
            brokerMachineId: resource.brokerMachineId,
            brokerPoolId: resource.brokerPoolId,
        },
        presence: input.brokerPresence,
        requestKey: [
            parsedRequest.resourceId,
            parsedRequest.consumer.kind,
            brokerOperationIdentity(parsedRequest.consumer),
        ].join('\u0000'),
        pinnedMachineId,
        poolInitiator: { machineId: parsedRequest.initiatorMachineId, endpointId: initiatorEndpoint.endpointId },
        requiredProtocolVersion: 1,
        ...(poolSourceEligibility === null ? {} : { poolSourceEligibility }),
    });
    if (!placement.ok) {
        return placement.error === 'broker_unavailable'
            ? brokerUnavailable(placement.refusalReason)
            : failure(placement.error);
    }
    // The private broker open is an Iroh peer tunnel, so this consumer — unlike
    // the relay-reached resource test and external API key — cannot proceed
    // without the Machine's own endpoint authority.
    const endpointAuthority = placement.broker?.endpointAuthority ?? null;
    if (placement.broker !== null && endpointAuthority === null) return brokerUnavailable('placement_endpoint_missing');
    const broker = placement.broker === null || endpointAuthority === null
        ? null
        : { machineId: placement.broker.machineId, endpointAuthority };
    // Check the resolved target (including Pool selection), not the saved
    // location. The peer carrier requires separate Machine/endpoint identities.
    if (broker !== null) {
        const topology = admitProviderBrokerTopology(
            { machineId: parsedRequest.initiatorMachineId, endpointId: initiatorEndpoint.endpointId },
            { machineId: broker.machineId, endpointId: broker.endpointAuthority.endpointId },
        );
        if (!topology.ok) return unavailableBrokerOpen('broker_machine_mismatch');
    }
    return {
        request: authorized.request,
        ...(authorized.poolRequest ? { poolRequest: authorized.poolRequest } : {}),
        sessionId: authorized.sessionId,
        executionRunOccurrenceId: authorized.executionRunOccurrenceId,
        resource: authorized.resource,
        source: authorized.source,
        allowedModelIds: authorized.allowedModelIds,
        initiatorEndpoint,
        poolSnapshot: placement.poolSnapshot,
        poolCandidateMachineIds: placement.candidateMachineIds,
        broker,
    };
}

function finalizePreparedBrokerOpen(
    input: TeamCredentialProviderBrokerOpenInput,
    prepared: BrokerOpenPreparation,
    projectionResponse: unknown,
): TeamCredentialProviderBrokerOpenResult {
    if (prepared.broker === null) return brokerUnavailable('broker_selection_missing');
    const projection = projectTeamCredentialProviderModels({
        response: projectionResponse,
        resourceId: prepared.request.resourceId,
        teamId: prepared.resource.teamId,
        resourceRevision: prepared.resource.revision,
        agentTargetKey: prepared.request.application.agentTargetKey,
        application: prepared.request.application,
        allowedModelIds: prepared.allowedModelIds,
        source: prepared.source,
        deliveryMode: 'brokered',
    });
    const selection = projection.models.find(candidate => (
        candidate.selection.modelId === prepared.request.modelId
        && (prepared.poolRequest !== undefined || candidate.sourceRevision === prepared.request.sourceRevision)
        && pluginJsonValuesEqual(candidate.application, prepared.request.application)
    ));
    if (!selection) {
        if (prepared.request.refreshAuthority
            && prepared.request.consumer.kind === 'session'
            && !isTeamCredentialModelAllowed(prepared.allowedModelIds, prepared.request.modelId)) {
            return failure('model_not_allowed');
        }
        if (projection.status === 'unavailable') {
            if (isSharedConnectionRefusalCodeV1(projection.reason) || isTeamCredentialShareProjectionRefusalV1(projection.reason)) {
                return failure(projection.reason);
            }
            return unavailableBrokerOpen(projection.error?.code
                ?? (projection.reason === 'incompatible' ? 'application_unavailable' : 'provider_catalog_unavailable'));
        }
        return unavailableBrokerOpen('projection_not_current');
    }
    const brokerPlacementFingerprint = resolveTeamCredentialBrokerJobFingerprint(
        resolveTeamCredentialBrokerPlacementFingerprint({ ...prepared.resource, id: prepared.request.resourceId }),
        prepared.resource.revision,
    );
    if (brokerPlacementFingerprint === null) return failure('resource_unavailable');
    const authority = signProviderBrokerRouteGrantV1({
        payload: {
            v: 1,
            grantId: input.grantId,
            aud: PROVIDER_BROKER_ROUTE_AUDIENCE_V1,
            issuedAt: input.nowMs,
            // This bounds capture of a new Machine HTTP-tunnel admission. It
            // is not a broker/session lifetime and deliberately reuses the
            // existing carrier owner's direct-tunnel anti-capture bound.
            expiresAt: input.nowMs + PROVIDER_BROKER_ROUTE_GRANT_TTL_MS,
            teamId: prepared.resource.teamId,
            resourceId: prepared.request.resourceId,
            ...(prepared.source.kind === 'connected_pool' ? { connectedPool: true as const } : {}),
            ...(prepared.poolRequest ? { poolRequest: prepared.poolRequest } : {}),
            sourceRevision: selection.sourceRevision,
            brokerPlacementFingerprint,
            initiatorTokenEpoch: input.authentication.tokenEpoch!,
            initiator: {
                accountId: input.actorAccountId,
                machineId: prepared.request.initiatorMachineId,
                endpointId: prepared.initiatorEndpoint.endpointId,
            },
            target: {
                custodianAccountId: prepared.resource.custodianAccountId,
                machineId: prepared.broker.machineId,
                endpointId: prepared.broker.endpointAuthority.endpointId,
            },
            consumer: prepared.request.consumer,
            ...(prepared.request.consumer.kind === 'execution_run'
                ? { executionRunOccurrenceId: prepared.executionRunOccurrenceId! }
                : {}),
            application: prepared.request.application,
            // Provenance of the exact credential that opened this operation.
            // It is qualified here, at admission; the retained check and model
            // requests do not re-qualify it (sign-in policy changes apply to
            // new opens and turns).
            ...(input.authentication.authenticationEvidence
                && input.authentication.authenticationEvidence.length > 0
                ? {
                    verifiedCredentialEvidence: {
                        v: 1 as const,
                        evidence: [...input.authentication.authenticationEvidence],
                    },
                }
                : {}),
        },
        signingKey: input.signingKey,
    });
    return {
        ok: true,
        authority,
        target: {
            custodianAccountId: prepared.resource.custodianAccountId,
            brokerMachineId: prepared.broker.machineId,
            endpointId: prepared.broker.endpointAuthority.endpointId,
            endpointRevision: prepared.broker.endpointAuthority.revision,
            endpoint: IrohEndpointDescriptorV1Schema.parse({
                endpointId: prepared.broker.endpointAuthority.endpointId,
                relayUrls: prepared.broker.endpointAuthority.relayUrls,
                directAddresses: prepared.broker.endpointAuthority.directAddresses,
            }),
        },
    };
}

async function preauthorizeTeamCredentialProviderBrokerOpen(
    input: TeamCredentialProviderBrokerOpenInput & Readonly<{
        runnerPrincipal?: VerifiedEphemeralSessionRunnerPrincipal;
    }>,
    request: ProviderBrokerOpenRequestV1,
    revalidateSession: boolean,
): Promise<Readonly<{
    authorization: BrokerOpenDurableAuthorization;
    executionRun: CurrentExecutionRun | null;
}> | Failure> {
    // Execution Run currentness is process-owned and can require daemon RPC.
    // Gate that call behind current resource entitlement so a missing or
    // foreign resource cannot be used to trigger or observe external work.
    if (request.consumer.kind === 'execution_run' && !request.poolMember) {
        if (input.runnerPrincipal) return closedFailure('resource_forbidden', 'runner_selection_missing');
        const entitlement = await inReadSnapshot(tx => resolveTeamCredentialEntitlementInTx(tx, {
            resourceId: request.resourceId,
            accountId: input.actorAccountId,
        }));
        if (!entitlement.ok) {
            // The refresh reached this preflight with a verified grant for this exact Run and resource.
            const reason = entitlement.reason === 'team_seat_required'
                || (request.refreshAuthority !== undefined && entitlement.reason === 'access_removed')
                ? entitlement.reason : 'resource_forbidden';
            return closedFailure(reason, 'execution_run_resource_entitlement_unavailable');
        }
        if (!entitlement.mayBroker) {
            return closedFailure('resource_forbidden', 'execution_run_broker_entitlement_missing');
        }
        if (entitlement.resourceRevision !== request.expectedResourceRevision) {
            return resourceChanged('execution_run_entitlement_revision_mismatch',
                { expectedRevision: request.expectedResourceRevision, observedRevision: entitlement.resourceRevision });
        }
    }
    const executionRun = await resolveOpenExecutionRunCurrentness(input, request, { resolveCredentialContext: true });
    if (executionRun !== null && !executionRun.ok) return executionRun;
    const authorization = await inTx(tx => authorizeTeamCredentialProviderBrokerOpenDurableInTx(
        tx,
        input,
        request,
        executionRun,
        revalidateSession,
    ));
    if (isFailure(authorization)) return authorization;
    return { authorization, executionRun };
}

async function openTeamCredentialProviderBrokerWithPrincipal(
    input: TeamCredentialProviderBrokerOpenInput & Readonly<{
        runnerPrincipal?: VerifiedEphemeralSessionRunnerPrincipal;
    }>,
): Promise<TeamCredentialProviderBrokerOpenResult> {
    const parsed = ProviderBrokerOpenRequestV1Schema.safeParse(input.request);
    if (!parsed.success) return failure('invalid_request');
    const revalidateSession = parsed.data.refreshAuthority !== undefined
        && parsed.data.consumer.kind === 'session' && input.runnerPrincipal === undefined;
    if (parsed.data.poolMember) {
        const { authority } = parsed.data.poolMember;
        const grant = authority.payload;
        if (!input.verifyRefreshAuthority?.(authority)
            || grant.connectedPool !== true || grant.poolRequest !== undefined
            || grant.resourceId !== parsed.data.resourceId
            || grant.sourceRevision !== parsed.data.sourceRevision
            || grant.initiatorTokenEpoch !== input.authentication.tokenEpoch
            || grant.initiator.accountId !== input.actorAccountId
            || grant.initiator.machineId !== parsed.data.initiatorMachineId
            || !pluginJsonValuesEqual(grant.consumer, parsed.data.consumer)
            || !pluginJsonValuesEqual(grant.application, parsed.data.application)) return failure('invalid_request');
    }
    if (parsed.data.refreshAuthority !== undefined
        && !input.verifyRefreshAuthority?.(parsed.data.refreshAuthority)) {
        return failure('invalid_request');
    }
    if (parsed.data.refreshAuthority !== undefined) {
        const grant = parsed.data.refreshAuthority.payload;
        if (grant.resourceId !== parsed.data.resourceId
            || grant.sourceRevision !== parsed.data.sourceRevision
            || grant.poolRequest !== undefined
            || grant.initiator.accountId !== input.actorAccountId
            || grant.initiator.machineId !== parsed.data.initiatorMachineId
            || !pluginJsonValuesEqual(grant.consumer, parsed.data.consumer)
            || !pluginJsonValuesEqual(grant.application, parsed.data.application)
            || (input.runnerPrincipal !== undefined && (
                input.runnerPrincipal.accountId !== grant.initiator.accountId
                || input.runnerPrincipal.machineId !== grant.initiator.machineId
                || grant.consumer.kind !== 'session'
                || input.runnerPrincipal.sessionId !== grant.consumer.sessionId
            ))) return failure('invalid_request');
        const executionRun = await resolveOpenExecutionRunCurrentness(input, parsed.data);
        if (executionRun !== null && !executionRun.ok) return executionRun;
        // Renewal replaces only the carrier proof's lifetime. The signed job
        // already owns source, application and placement admission.
        const job = await inReadSnapshot(async tx => {
            const active = await readActiveBrokerJobInTx(tx, {
                grant,
                ...(revalidateSession ? {} : { expectedResourceRevision: parsed.data.expectedResourceRevision }),
                generation: false,
                executionRun,
                includeBrokerEndpoint: true,
            });
            if ((active.ok || active.refusalReason === 'broker_job_resource_moved')
                && input.runnerPrincipal && !await verifyRunnerBrokerOpenSelectionInTx(tx, {
                    principal: input.runnerPrincipal, request: parsed.data,
                })) return closedFailure('resource_forbidden', 'runner_selection_missing');
            return active;
        }, { ...(input.runnerPrincipal === undefined ? { singleStatementRead: true } : {}) });
        // A job the resource revision moved past (withdrawal, restoration,
        // policy or placement edit) is over and is never renewed. After using
        // the open grant for the first stream, each Session refresh is its
        // next admission boundary: ordinary Sessions recheck their selected
        // model and their requester's entitlement against the current grant.
        if (!job.ok && job.refusalReason !== 'broker_job_resource_moved') return job;
        if (job.ok) {
            // The payload carries endpoint identity, not its dial hints. Consume
            // the transport owner's projection for that exact signed target.
            const endpoint = job.brokerEndpoint ?? null;
            if (endpoint === null) return brokerUnavailable('placement_endpoint_missing');
            if (endpoint.endpointId !== grant.target.endpointId) return brokerUnavailable('broker_endpoint_changed');
            return {
                ok: true,
                authority: signProviderBrokerRouteGrantV1({
                    payload: {
                        ...grant,
                        grantId: input.grantId,
                        issuedAt: input.nowMs,
                        expiresAt: input.nowMs + PROVIDER_BROKER_ROUTE_GRANT_TTL_MS,
                    },
                    signingKey: input.signingKey,
                }),
                target: {
                    custodianAccountId: grant.target.custodianAccountId,
                    brokerMachineId: grant.target.machineId,
                    endpointId: grant.target.endpointId,
                    endpointRevision: endpoint.revision,
                    endpoint: IrohEndpointDescriptorV1Schema.parse({
                        endpointId: endpoint.endpointId,
                        relayUrls: endpoint.relayUrls,
                        directAddresses: endpoint.directAddresses,
                    }),
                },
            };
        }
    }
    const preauthorized = await preauthorizeTeamCredentialProviderBrokerOpen(input, parsed.data, revalidateSession);
    if (isFailure(preauthorized)) return preauthorized;
    let initialPresence: Awaited<ReturnType<BrokerOpenPresenceReader>>;
    try {
        const brokerMachineIds = await readTeamCredentialBrokerPresenceDemand({
            resource: preauthorized.authorization.resource, pinnedMachineId: preauthorized.authorization.pinnedMachineId,
        });
        initialPresence = await input.readCurrentPresence({
            initiatorAccountId: preauthorized.authorization.initiatorEndpoint.custodianAccountId,
            initiatorMachineId: parsed.data.initiatorMachineId,
            brokerAccountId: preauthorized.authorization.resource.custodianAccountId,
            brokerMachineIds,
        });
    } catch {
        return brokerUnavailable('presence_read_failed');
    }
    const initial = await prepareBrokerOpenPlacement(db, initialPresence, preauthorized.authorization, null);
    if (isFailure(initial)) return initial;

    let selectedPoolMachineId: string | null = initial.broker?.machineId ?? null;
    let preProjection = initial;
    if (initial.resource.brokerPoolId !== null && initial.broker === null) {
        if (!input.readPoolSourceEligibility || initial.poolSnapshot === null) return failure('resource_unavailable');
        const signal = input.signal ?? new AbortController().signal;
        const genericCandidateIds = initial.poolCandidateMachineIds;
        if (genericCandidateIds.length === 0) return brokerUnavailable('no_pool_candidates');
        const eligibility = await input.readPoolSourceEligibility({
            custodianAccountId: initial.resource.custodianAccountId,
            machineIds: genericCandidateIds,
            teamId: initial.resource.teamId,
            resourceId: initial.request.resourceId,
            resourceRevision: initial.resource.revision,
            source: initial.source,
            application: initial.request.application,
            modelId: initial.request.modelId,
            // A borrowed open has the pool's revision. The chosen R1
            // candidate supplies its own exact revision during projection.
            ...(initial.poolRequest ? {} : { sourceRevision: initial.request.sourceRevision }),
            signal,
        }).catch(() => null);
        if (signal.aborted) return brokerUnavailable('eligibility_aborted');
        if (!eligibility) return brokerUnavailable('eligibility_read_failed');
        const selected = await prepareBrokerOpenPlacement(
            db, initialPresence, preauthorized.authorization, eligibility,
        );
        if (isFailure(selected)) return selected;
        const changed = preparationChangeFailure(initial, selected);
        if (changed) return changed;
        selectedPoolMachineId = selected.broker?.machineId ?? null;
        if (selectedPoolMachineId === null) return brokerUnavailable('broker_selection_missing');
        preProjection = selected;
    }

    if (selectedPoolMachineId === null) return brokerUnavailable('broker_selection_missing');
    let projectionResponse: unknown;
    try {
        projectionResponse = await input.readProviderProjection({
            teamId: preProjection.resource.teamId,
            resourceId: preProjection.request.resourceId,
            custodianAccountId: preProjection.resource.custodianAccountId,
            brokerMachineId: selectedPoolMachineId,
            source: preProjection.source,
            agentTargetKey: preProjection.request.application.agentTargetKey,
            application: preProjection.request.application,
            modelId: preProjection.request.modelId,
            ...(preProjection.poolRequest ? {} : { sourceRevision: preProjection.request.sourceRevision }),
        });
    } catch {
        return unavailableBrokerOpen('provider_catalog_unavailable');
    }

    // The open was admitted once (preauthorization, including the Run owner's
    // answer) and placed once above; placement is not decided again here.
    return await inTx(async tx => {
        // A foreign custodian's withdrawal or erasure cannot interleave with
        // the final reads (d3be34a6746).
        const audience = await readSessionAccountCursorAudienceInTx(tx,
            preProjection.sessionId ? [preProjection.sessionId] : [],
            [input.actorAccountId, preProjection.resource.custodianAccountId],
        );
        await acquireProviderBrokerConsumerAdmissionInTx(tx, {
            accountIds: audience.accountIds,
            custodianAccountIds: [preProjection.initiatorEndpoint.custodianAccountId],
        });
        if (preProjection.sessionId !== null && !await hasCurrentSessionScopedMachineAccessInTx({
            tx, accountId: input.actorAccountId, machineId: parsed.data.initiatorMachineId, sessionId: preProjection.sessionId,
        })) return consumerAdmissionFailure('resource_forbidden');
        const initiatorEndpoint = await readProviderBrokerInitiatorEndpointInTx(tx, {
            accountId: input.actorAccountId, machineId: parsed.data.initiatorMachineId, sessionId: preProjection.sessionId,
        });
        if (!initiatorEndpoint) return brokerUnavailable('initiator_endpoint_missing');
        const opened = finalizePreparedBrokerOpen(input, preProjection, projectionResponse);
        if (!opened.ok) return opened;
        // The signed candidate is returned only if its admitted job survived
        // projection. This read checks liveness without traversing authority,
        // entitlement, binding, and qualification again.
        const job = await readActiveBrokerJobInTx(tx, {
            grant: opened.authority.payload, expectedResourceRevision: preProjection.resource.revision,
            generation: false, executionRun: preauthorized.executionRun,
        });
        if (!job.ok) return job.refusalReason === 'broker_job_resource_moved'
            ? resourceChanged('prepared_resource_revision_changed') : job;
        return opened;
    }, { isolationLevel: 'ReadCommitted' });
}

/** Ordinary Session/Run opens select Pool placement at this Home boundary. */
export async function openTeamCredentialProviderBroker(
    input: TeamCredentialProviderBrokerOpenInput,
): Promise<TeamCredentialProviderBrokerOpenResult> {
    const result = await openTeamCredentialProviderBrokerWithPrincipal(input);
    return result.ok ? result : reportBrokerAdmissionFailure('open', result);
}

/** Restricted Runner opens consume their exact pre-review frozen selection. */
export async function openRunnerTeamCredentialProviderBroker(
    input: TeamCredentialProviderBrokerOpenInput & Readonly<{
        principal: VerifiedEphemeralSessionRunnerPrincipal;
    }>,
): Promise<TeamCredentialProviderBrokerOpenResult> {
    const result = await openTeamCredentialProviderBrokerWithPrincipal({
        ...input,
        runnerPrincipal: input.principal,
    });
    return result.ok ? result : reportBrokerAdmissionFailure('open', result);
}

/**
 * The one Home-side per-request admission owner. The broker job was admitted
 * once, by its signed open. Session turn publication supplies attribution,
 * not another admission prerequisite. Each model request therefore
 * reads only whether that admitted job is still active, then writes the
 * immutable request-count event (usage accounting and limits stay per request).
 */
type TeamCredentialProviderBrokerRequestAdmissionInput = Readonly<{
    authenticatedBrokerAccountId: string;
    request: ProviderBrokerRequestAdmissionV1;
    observedAt: Date;
    verifyAuthority: (authority: SignedProviderBrokerModelRouteGrantV1) => boolean;
    resolveExecutionRunCurrentness?: TeamCredentialExecutionRunCurrentnessResolver;
}>;

export async function admitTeamCredentialProviderBrokerRequest(
    input: TeamCredentialProviderBrokerRequestAdmissionInput,
): Promise<TeamCredentialProviderBrokerRequestAdmissionResult> {
    const result = await admitTeamCredentialProviderBrokerRequestUnreported(input);
    return result.ok ? result : reportBrokerAdmissionFailure('request', result);
}

async function admitTeamCredentialProviderBrokerRequestUnreported(
    input: TeamCredentialProviderBrokerRequestAdmissionInput,
): Promise<TeamCredentialProviderBrokerRequestAdmissionResult> {
    const parsed = ProviderBrokerRequestAdmissionV1Schema.safeParse(input.request);
    if (!parsed.success || !input.verifyAuthority(parsed.data.authority)) return failure('invalid_request');
    let executionRun: CurrentExecutionRun | null = null;
    const grant = parsed.data.authority.payload;
    if (grant.consumer.kind === 'execution_run') {
        if (!input.resolveExecutionRunCurrentness) return failure('execution_run_authority_unavailable');
        const current = await input.resolveExecutionRunCurrentness({
            executionRunId: grant.consumer.executionRunId,
            requestingAccountId: grant.initiator.accountId,
            workerMachineId: grant.initiator.machineId,
            expectedOccurrenceId: grant.executionRunOccurrenceId ?? null,
        });
        if (!current.ok) return current;
        executionRun = current;
    }
    return await inTx(tx => admitTeamCredentialProviderBrokerRequestInTx(
        tx,
        input,
        parsed.data,
        executionRun,
    ), { isolationLevel: "ReadCommitted" /* Recorded period spend is read from the accounting counter; in-flight overshoot is accepted. */ });
}

const brokerRequestPolicySchema = z.nullable(TeamCredentialRequestPolicyV1Schema);

export function readBrokerRequestPolicy(value: string | null) {
    try {
        const parsed = brokerRequestPolicySchema.safeParse(value === null ? null : JSON.parse(value));
        return parsed.success ? parsed : null;
    } catch {
        return null;
    }
}

type ActiveBrokerJob = Readonly<{
    ok: true;
    sessionId: string | null;
    storageAccountId: string;
    turnId: string | null;
    source: TeamCredentialSourceBindingV1;
    quotaVisible: boolean;
    requestPolicySnapshot?: ProviderBrokerRequestPolicyProjectionV1;
    brokerEndpoint?: MachineIrohEndpointAuthorityV1 | null;
}>;

function parseJoinedBrokerCapabilities(raw: unknown): unknown {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch { return null; }
}

/**
 * "This admitted broker job is still active" (owner rulings 10-29/10-30).
 * Requester permission is decided once at open. Each request checks only the
 * signed job fingerprint against the current resource revision and placement,
 * the signed credential, and the Session/turn or Run occurrence. Withdrawal
 * writers advance the resource revision in their own transaction. The broker
 * source owner pins the member it forwards under, preserving usage attribution.
 */
async function readActiveBrokerJobInTx(
    tx: Tx,
    input: Readonly<{
        grant: SignedProviderBrokerModelRouteGrantV1['payload'];
        generation: boolean;
        executionRun: CurrentExecutionRun | null;
        includeBrokerEndpoint?: true;
    }> & (Readonly<{ expectedResourceRevision?: number; includeRequestPolicy?: never }> | Readonly<{ includeRequestPolicy: true; expectedResourceRevision?: never }>),
): Promise<ActiveBrokerJob | Failure> {
    const { grant } = input;
    let sessionId: string | null;
    const run = input.executionRun;
    if (grant.consumer.kind === 'session') {
        sessionId = grant.consumer.sessionId;
    } else if (run === null) {
        // Metadata reads consume the signed occurrence; only model requests
        // carry the Run owner's live turn witness.
        if (input.generation) return failure('execution_run_authority_unavailable');
        sessionId = null;
    } else {
        // The Run owner's own currentness, resolved before this transaction.
        if (!grant.executionRunOccurrenceId || run.occurrenceId !== grant.executionRunOccurrenceId) {
            return closedFailure('operation_not_current', 'execution_run_occurrence_mismatch');
        }
        // Generation needs an active turn; admitted non-generation work
        // (token counting) is still accounted against the Run below.
        if (input.generation && run.runtimeState !== 'active_turn') {
            return closedFailure('operation_not_current', 'execution_run_turn_not_active');
        }
        const consumer = brokerOperationConsumer(grant.consumer, run, grant.poolRequest?.resourceId ?? grant.resourceId);
        if ('ok' in consumer) return consumer;
        sessionId = run.parentSessionId;
    }
    const row = await readActiveBrokerJobRowsInTx(tx, {
        accountId: grant.initiator.accountId, resourceId: grant.resourceId, sessionId,
        ...(input.includeRequestPolicy ? { includeRequestPolicy: true } : {}),
        ...(input.includeBrokerEndpoint ? { brokerMachineId: grant.target.machineId } : {}),
    });
    if (!auth.isSignedCredentialAccountCurrent(row && { tokenEpoch: Number(row.tokenEpoch), status: row.status }, grant.initiatorTokenEpoch)) {
        return failure('operation_not_current');
    }
    const resource = row?.resourceId ? {
        id: row.resourceId, teamId: row.teamId, custodianAccountId: row.custodianAccountId,
        enabled: Number(row.enabled) === 1, revision: Number(row.revision), quotaVisible: Number(row.quotaVisible) === 1,
        sourceBindingJson: row.sourceBindingJson, brokerMachineId: row.brokerMachineId, brokerPoolId: row.brokerPoolId,
    } : null;
    // A signed job proves a past admission. Only a fresh admission can
    // disclose what happened to the resource after that job ended.
    const placementFingerprint = resource?.enabled ? resolveTeamCredentialBrokerPlacementFingerprint(resource) : null;
    if (!resource || placementFingerprint === null
        || resource.teamId !== grant.teamId || resource.custodianAccountId !== grant.target.custodianAccountId
        || resolveTeamCredentialBrokerJobFingerprint(placementFingerprint, resource.revision) !== grant.brokerPlacementFingerprint) {
        return closedFailure('operation_not_current', 'broker_job_resource_moved');
    }
    // The broker evaluates this request's model against the revision it sends;
    // Home checks that the policy read still names this current resource.
    if (input.expectedResourceRevision !== undefined && resource.revision !== input.expectedResourceRevision) {
        return resourceChanged('request_catalog_resource_revision_mismatch',
            { expectedRevision: input.expectedResourceRevision, observedRevision: resource.revision });
    }
    const sourceBinding = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!sourceBinding.success) return bindingFailure('resource_unavailable', 'resource_corrupt');
    const session = row?.sessionAccountId ? {
        accountId: row.sessionAccountId, active: Number(row.sessionActive) === 1,
        archivedAt: Number(row.sessionArchived) === 1 ? true : null,
        publisherFenceCurrent: Number(row.sessionPublisherFenceCurrent) === 1,
        latestTurnId: row.latestTurnId, latestTurnStatus: row.latestTurnStatus,
    } : null;
    if (sessionId !== null) {
        if (!session || session.accountId !== grant.initiator.accountId || session.archivedAt !== null) {
            return closedFailure('session_not_active', 'session_missing_or_inactive');
        }
        const refusal = classifyProviderBrokerSessionPresence(session);
        if (refusal === 'broker_unavailable') return brokerUnavailable('session_presence_unavailable');
        if (refusal) return closedFailure(refusal, 'session_missing_or_inactive');
    }
    let turnId: string | null = null;
    if (grant.consumer.kind === 'execution_run') {
        turnId = input.generation ? input.executionRun?.activeTurnId ?? null : null;
    } else if (input.generation && session?.latestTurnId && session.latestTurnStatus === 'in_progress') {
        // The signed open already admitted this job. A model request can reach
        // Home before its first (or next) turn-begin publication. An available
        // in-progress witness supplies attribution; publication is not job activity.
        const turn = row?.turnId === session.latestTurnId ? row : null;
        if (!turn) return closedFailure('operation_not_current', 'session_turn_not_in_progress');
        if (turn.usageActorAccountId !== grant.initiator.accountId
            || turn.teamCredentialResourceId !== (grant.poolRequest?.resourceId ?? grant.resourceId)
            || turn.credentialDeliveryMode !== 'brokered') return closedFailure('operation_not_current', 'session_turn_binding_mismatch');
        turnId = session.latestTurnId;
    }
    const brokerEndpoint = input.includeBrokerEndpoint
        ? projectAvailableMachineIrohEndpointAuthority(row?.brokerMachineFoundId
            ? {
                revokedAt: row.brokerRevokedAt ? new Date(row.brokerRevokedAt) : null,
                replacedByMachineId: row.brokerReplacedByMachineId ?? null,
                operationProtocolCapabilities: parseJoinedBrokerCapabilities(row.brokerCapabilities),
                operationProtocolCapabilitiesRevision: row.brokerCapabilitiesRevision === null || row.brokerCapabilitiesRevision === undefined
                    ? null : Number(row.brokerCapabilitiesRevision),
            }
            : null)
        : undefined;
    const activeJob: ActiveBrokerJob = {
        ok: true as const,
        sessionId,
        storageAccountId: session?.accountId ?? grant.initiator.accountId,
        turnId,
        source: sourceBinding.data,
        quotaVisible: canDiscloseBrokerInferenceQuota(resource.quotaVisible, sourceBinding.data, grant.poolRequest !== undefined),
        ...(brokerEndpoint !== undefined ? { brokerEndpoint } : {}),
    };
    if (!input.includeRequestPolicy) return activeJob;
    const policy = row?.requestPolicyJson === undefined ? null : readBrokerRequestPolicy(row.requestPolicyJson);
    if (!policy) return bindingFailure('resource_unavailable', 'resource_corrupt');
    return { ...activeJob, requestPolicySnapshot: {
        resourceRevision: resource.revision, source: sourceBinding.data, policy: policy.data,
    } };
}

/**
 * The pool's already-accounted request selects a member; it does not confer
 * any entitlement to that source. The upstream open below admits the exact
 * requester against the independently shared Resource.
 */
async function resolveBorrowedPoolRequestInTx(
    tx: Tx,
    request: ProviderBrokerOpenRequestV1,
    executionRun: CurrentExecutionRun | null,
): Promise<Readonly<{
    request: ProviderBrokerOpenRequestV1;
    poolRequest: PoolRequest;
    poolService: Extract<TeamCredentialSourceBindingV1, { kind: 'connected_pool' }>['target']['service'];
}> | Failure> {
    if (!request.poolMember) return failure('invalid_request');
    const { authority: { payload: grant }, usageEventId } = request.poolMember;
    const job = await readActiveBrokerJobInTx(tx, {
        grant, generation: false, executionRun, expectedResourceRevision: request.expectedResourceRevision,
    });
    if (!job.ok) return job;
    if (job.source.kind !== 'connected_pool') return failure('invalid_request');
    const admitted = await tx.usageEvent.findFirst({
        where: {
            id: usageEventId,
            source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
            accountId: job.storageAccountId,
            sessionId: job.sessionId,
            executionRunId: grant.consumer.kind === 'execution_run' ? grant.consumer.executionRunId : null,
            teamCredentialResourceId: grant.resourceId,
            teamCredentialActorAccountId: grant.initiator.accountId,
            brokerMachineId: grant.target.machineId,
            machineId: grant.initiator.machineId,
            credentialDeliveryMode: 'brokered',
        },
        select: { modelId: true, turnId: true, teamCredentialSourceCredentialId: true },
    });
    if (!admitted?.modelId || !admitted.teamCredentialSourceCredentialId) return failure('invalid_request');
    const memberKey = admitted.teamCredentialSourceCredentialId;
    const pool = await readQualifiedConnectedAccountGroupSourceSnapshotInTx(tx, {
        accountId: grant.target.custodianAccountId,
        service: job.source.target.service,
        groupId: job.source.target.groupId,
    });
    if (!pool || pool.incarnation !== job.source.poolIncarnation || pool.activeTeamCredentialMemberKey !== memberKey) {
        return failure('access_removed');
    }
    const member = await tx.connectedServiceAuthGroupMember.findFirst({
        where: {
            id: memberKey,
            accountId: grant.target.custodianAccountId,
            groupDbId: job.source.poolIncarnation,
            enabled: true,
        },
        select: { teamCredentialResource: { select: { id: true, revision: true } } },
    });
    const upstream = member?.teamCredentialResource;
    if (!upstream) return failure('access_removed');
    return {
        poolService: job.source.target.service,
        request: { ...request, resourceId: upstream.id, expectedResourceRevision: upstream.revision, modelId: admitted.modelId },
        poolRequest: { resourceId: grant.resourceId, usageEventId, modelId: admitted.modelId, turnId: admitted.turnId },
    };
}

async function admitTeamCredentialProviderBrokerRequestInTx(
    tx: Tx,
    input: TeamCredentialProviderBrokerRequestAdmissionInput,
    request: ProviderBrokerRequestAdmissionV1,
    executionRun: CurrentExecutionRun | null,
): Promise<TeamCredentialProviderBrokerRequestAdmissionResult> {
    const { authority, expectedResourceRevision, requestFacts } = request;
    const grant = authority.payload;
    if (grant.target.custodianAccountId !== input.authenticatedBrokerAccountId) {
        return closedFailure('resource_forbidden', 'broker_custodian_mismatch');
    }
    const routeMatchesApplication = (
        requestFacts.routeKind === 'openai_responses' && grant.application.protocol === 'openai-responses'
    ) || (
        requestFacts.routeKind === 'openai_chat_completions' && grant.application.protocol === 'openai-chat'
    ) || (
        requestFacts.routeKind === 'anthropic_messages' && grant.application.protocol === 'anthropic'
    );
    // The model is a current request fact, not signed identity: one open serves
    // every model the resource allows now. The broker's one request-policy
    // owner evaluated it against the policy at `expectedResourceRevision`,
    // which the active-job lookup requires to be the current revision
    // (`04-private-iroh-broker-transport.md:270`; `PLAN.md:438` "Home does not
    // become another model/effort/cap evaluator").
    if (!routeMatchesApplication || (grant.poolRequest && requestFacts.modelId !== grant.poolRequest.modelId)) {
        return failure('invalid_request');
    }
    const job = await readActiveBrokerJobInTx(tx, {
        grant,
        expectedResourceRevision,
        generation: requestFacts.generation,
        executionRun,
    });
    if (!job.ok) return job;
    const executionRunId = grant.consumer.kind === 'execution_run' ? grant.consumer.executionRunId : null;
    const usage = await admitTeamCredentialUsageInTx(tx, {
        storageAccountId: job.storageAccountId,
        sessionId: job.sessionId,
        turnId: grant.poolRequest ? grant.poolRequest.turnId : job.turnId,
        observedAt: input.observedAt,
        requestId: grant.poolRequest?.usageEventId ?? request.requestId,
        modelId: requestFacts.modelId,
        usageRoute: executionRunId === null
            ? 'agent_runtime_session_turn'
            : job.sessionId === null
                ? 'agent_runtime_detached_execution_run'
                : 'agent_runtime_attached_execution_run',
        authority: {
            kind: 'teamCredentialAdmission',
            requestingAccountId: grant.initiator.accountId,
            resourceId: grant.resourceId,
            externalApiKeyId: null,
            sourceCredentialId: request.sourceMemberKey,
            workerMachineId: grant.initiator.machineId,
            brokerMachineId: grant.target.machineId,
            deliveryMode: 'brokered',
            executionRunId,
        },
    });
    if (!usage.ok) return failure(
        usage.reasonCode,
        usage.reasonCode === 'team_credential_usage_limit' ? usage.usageLimit : undefined,
    );
    if (!usage.created) return failure('duplicate_request');
    return {
        ok: true,
        resourceId: grant.resourceId,
        brokerMachineId: grant.target.machineId,
        source: job.source,
        operation: grant.consumer.kind === 'session'
            ? { kind: 'session', sessionId: grant.consumer.sessionId }
            : { kind: 'execution_run', executionRunId: grant.consumer.executionRunId },
        usageEventId: usage.usageEventId,
        quotaVisible: job.quotaVisible,
    };
}
