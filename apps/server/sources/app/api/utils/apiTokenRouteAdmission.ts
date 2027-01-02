import type { ApiTokenSessionActionQueryMode } from '@/app/api/types';
import { z } from "zod/mini";
import { isMachineCliSignIn } from "@/app/auth/accountSignIns";
import { encodeBase64 } from "privacy-kit";

import type {
    RestrictedCredentialRouteBinding,
    RestrictedCredentialRouteMachineField,
    RestrictedCredentialRouteSessionSelector,
} from "../types";
import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";
import type { AuthTokenAuthenticationEvidenceV1, AuthTokenAuthority, AuthTokenKind } from '@happier-dev/protocol/auth/authToken';
import { evaluateApiTokenGrantV1, isApiTokenGrantRestrictedV1, type ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { canCredentialDecideV1 } from "@happier-dev/protocol/actions/decisionAuthority";
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, isSessionSpawnHomeDefaultsReadEffectV1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability/actions';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_MAINTENANCE_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import type { VerifiedApiTokenPrincipal, VerifiedAuthToken } from "@/app/auth/auth";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { readCurrentSessionAccessForOperation, type AdmittedSessionRoutingFacts, type EffectiveSessionAccess, type SessionCapability } from "@/app/session/access/sessionAccess";
import { readExternalActionPendingResetStartPurpose } from '@/app/auth/externalActionPendingResetStartPurpose';
import { isExternalActionApprovalReplyPurpose } from '@/app/auth/externalActionApprovalReplyPurpose';
import { PluginInstallationPublisherProofError, readPluginInstallationPublisherHeader } from "@/app/plugins/installations/publisherProof";
import { readActivePressedWorkflowRunInTx, readPressedWorkflowStepRecordId, readWorkflowFilmRequesterInTx } from "@/app/workflows/pressedWorkflowRunAdmission";
import type { ExternalActionApprovalDecisionAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { VerifiedExternalActionExecutionRequest } from "@/app/auth/externalActionExecutionAuthorization";
import type { VerifiedRequestPrincipal } from "./verifyRequestPrincipal";
import type { FastifyRequest } from "fastify";
import { ManagedRestrictedRunDeliveryV1Schema } from "@happier-dev/protocol/machines/enrollmentV1";
import { HostedRestrictedRunDeliveryV2Schema } from "@happier-dev/protocol/automations/automationApiV3";
import type { HostedRestrictedWorkflowClaimTarget } from "@/app/automations/automationArmingGrant";
import { WORK_SPENDING_LIMIT_REACHED_V1 } from "@happier-dev/protocol/automations/automationTriggerDispositionV1";
import { WORKFLOW_START_FILTERED_V1, WorkflowStartRefusalCodeV1Schema } from "@happier-dev/protocol/workflows/triggers/triggerTargetV1";
import { bindWorkflowRunFilmHttpPathV1, PRESSED_WORKFLOW_RUN_HEADER_V1, WORKFLOW_RUN_FILM_HTTP_PATH, WORKFLOW_RUN_STORAGE_HTTP_PATH } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import {
    AUTOMATION_WORKER_CLAIM_HTTP_PATH,
    DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
    resolveExactAutomationWorkerPublisher,
    type ExactAutomationWorkerPublisher,
} from "@/app/api/routes/automations/automationWorkerPublisher";
import { db } from "@/storage/db";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { homeDomainActionTransportV1 } from "@happier-dev/protocol/actions/homeDomainActionFamily";
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1, ProviderBrokerOpenRequestV1Schema } from "@happier-dev/protocol/providers/brokerRouteGrantV1";
import { TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1 } from "@happier-dev/protocol/teams/credentials/actionIdsV1";
import { TEAM_CREDENTIAL_ACTION_PATHS_V1 } from "@happier-dev/protocol/teams/credentials/actionsV1";
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 } from "@happier-dev/protocol/teams/credentials/resourceV1";
import { readAcceptedSessionTeamCredentialProviderModelBindingInTx } from "@/app/teams/credentials/sessionBinding";
import type { SessionInputMachineTargetV1 } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";
import { SessionWorkDepthV1Schema } from "@happier-dev/protocol/sessions/creation/sessionCreateOriginV1";
import { bindExternalActionExecutionAuthorizationHttpPathV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HTTP_PATH_TEMPLATE_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readMachineIdsMadeForOneRunInTx } from "@/app/machines/machineAccess";
import { HOME_BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { isWorkflowRunHeldByMachine, workflowRunHeldByMachineWhere } from "@/app/workflows/workflowRunHeldByMachine";
import { readSessionMachineBindingStateInTx, readSessionMachineEnvelopeInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { SessionMessageReplyProgressV1Schema } from "@happier-dev/protocol/sessions/messages/sessionMessageReplyV1";
import { isCurrentSessionInputMachineTargetInTx, readPlacedWorkflowInputInvocation, readRetainedSessionMachineBinding } from "@/app/session/messages/sessionInputAdmission";
import { bindRestrictedSessionSocketSigningPathV1, deriveRestrictedSpawnSessionCreationTagV1, readRestrictedSessionRuntimeCallV1,
    readRestrictedSpawnSessionIdentityV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { MANAGED_SESSION_BIRTH_HEADER_V1, readSessionLaunchHeaderV1,
    SESSION_LAUNCH_HEADER_V1, SessionManagedCreationV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SESSION_BIRTH_PROJECT_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionBirthLaunchWitnessV1';
import { SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

export type RestrictedMachineSessionPlacement = Readonly<{
    accountId: string; homeId: string; machineId: string; installationId: string;
    /** The one Session this start belongs to. */
    start: ReturnType<typeof readRestrictedSpawnSessionIdentityV1>;
}>;

export type RestrictedMachineSessionAdmission =
    | Readonly<{ kind: "birth" | "session_key" | "team_model" }>
    | Readonly<{ kind: "envelope" | "selected_grants"; custodianAccountId: string; installationId: string;
        /** A start by API key that names saved secrets, which the Home itself seals. */
        apiTokenStart?: VerifiedExternalActionExecutionRequest["binding"] }>
    | Readonly<{ kind: "runtime-detail" | "runtime-socket" | "runtime-quota-retry" | "follow-inactive-observation" } & RestrictedMachineSessionPlacement>
    | Readonly<{ kind: "runtime-call"; sessionId: string; stepReplyUnavailable?: true } & RestrictedMachineSessionPlacement>;

export type RestrictedMachineSessionRoute = RestrictedMachineSessionAdmission["kind"];

const TEAM_MODEL_OFFER_ROUTE = TEAM_CREDENTIAL_ACTION_PATHS_V1[TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1];

/** Identify the installed Session transports for the signed proof adapter. Scope is checked after verification. */
export function readRestrictedMachineSessionRoute(request: AuthenticatedRouteRequest): RestrictedMachineSessionRoute | undefined {
    const path = request.routeOptions?.url;
    if (path === "/v1/sessions" && request.method === "POST") return "birth";
    if (path === "/v2/sessions/:sessionId" && request.method === "GET") return "runtime-detail";
    if (path === SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1.inactiveObservations && request.method === "POST") return "follow-inactive-observation";
    if (path === "/v2/sessions/:sessionId/pending/:localId/action" && request.method === "PATCH"
        && readRecord(request.body)?.expectedQuotaRefusalAtMs !== undefined) return "runtime-quota-retry";
    // Only an installed sign-in sends a bearer beside its proof; every other signed read keeps its exact URL.
    if (path !== undefined && readRestrictedSessionRuntimeCallV1(request.method ?? "", path)
        && request.headers?.authorization !== undefined) return "runtime-call";
    if (path === "/v1/access-keys/:sessionId/:machineId" && request.method === "GET") return "envelope";
    if (path === "/v1/access-keys/:sessionId/:machineId" && request.method === "POST"
        || path === "/v1/access-keys/:sessionId/:machineId/machine-envelope" && request.method === "PUT") return "session_key";
    if (path === "/v1/sessions/:sessionId/machine-secret-grants" && request.method === "POST") return "selected_grants";
    const body = readRecord(request.body);
    if ((path === TEAM_MODEL_OFFER_ROUTE || path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)
        && request.method === "POST" && (body?.sessionId !== undefined || request.headers?.authorization !== undefined)) return "team_model";
    if (path === PROVIDER_BROKER_OPEN_HTTP_PATH_V1 && request.method === "POST" && body?.v === 1 && body.consumer !== undefined) return "team_model";
    return undefined;
}

/**
 * What the installation signed. The Session process's own calls (`RESTRICTED_SESSION_RUNTIME_CALLS_V1`) aren't
 * known when the Session starts, so it makes them with the proof of its live connection: a GET of the socket path
 * that names this one Session, with no body. Every other signed request is verified as sent.
 */
export function readRestrictedMachineSessionSignedRequest(request: AuthenticatedRouteRequest & Readonly<{ method: string; url: string }>,
    route: RestrictedMachineSessionRoute | undefined, logicalBody: unknown): Readonly<{ method: string; path: string; body: unknown }> {
    const sessionId = readRecord(request.params)?.sessionId;
    return route === "runtime-call" && typeof sessionId === "string"
        ? { method: "GET", path: bindRestrictedSessionSocketSigningPathV1(sessionId), body: undefined }
        : { method: request.method, path: request.url, body: logicalBody };
}

// The birth writer checks managed creation against the requester's signed
// installation. Other relation fields require their own authorized birth paths.
const restrictedBirthFields = new Set(["tag", "metadataLayoutVersion", "sharedMetadata", "ownerMetadata",
    "displayProjectionV1", "agentState", "dataEncryptionKey", "encryptionMode", "usageTimingV1", "originKind", "workDepth", "currentStorageState",
    "managedCreation"]);
/** A person's start for one place in a Discussion. The birth writer checks that place, its reservation and that the start is theirs. */
const discussionBirthFields = new Set(["discussionParticipant", "discussionParticipantLaunch"]);

/** Admit one exact foreign spawn relay, its native birth, and the newly born Session's first reads. */
export async function admitRestrictedMachineActionRoute(
    installation: Pick<VerifiedRequestPrincipal, "kind" | "accountId" | "signIn" | "restrictedMachine"> | undefined,
    action: Pick<VerifiedExternalActionExecutionRequest, "binding" | "restrictedMachineSpawn" | "restrictedMachineSpawnPhysical" | "admittedRootRelay" | "admittedPresetCreation"
        | "boundMachineSigned" | "currentnessResponse" | "effectActionId" | "target">,
    request: AuthenticatedRouteRequest,
    sessionRoute: RestrictedMachineSessionRoute | undefined,
): Promise<true | false | RestrictedMachineSessionAdmission> {
    const opensTeamBroker = sessionRoute === "team_model" && request.routeOptions?.url === PROVIDER_BROKER_OPEN_HTTP_PATH_V1;
    const step = action.binding.enrolledWorkflowRunStep;
    if (opensTeamBroker && (step && !step.teamModel || !("authentication" in action.binding))) return false;
    // Another Action of the enrolled Run, which the Home signed for this step. It works like any Action, while this computer runs the Run.
    if (action.binding.enrolledWorkflowRunStep && action.binding.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) {
        return action.boundMachineSigned === true && (action.binding.enrolledWorkflowRunStep.pressed
            || await isWorkflowRunHeldByMachine({ accountId: action.binding.accountId,
                runId: action.binding.enrolledWorkflowRunStep.runId, machineId: action.binding.machineId }));
    }
    if (!installation && action.restrictedMachineSpawn !== true) return true;
    if (action.restrictedMachineSpawn !== true || action.boundMachineSigned !== true) return false;
    const binding = action.binding;
    const exactMachineEffect = action.effectActionId === binding.actionId
        && action.target.kind === "machine" && action.target.machineId === binding.machineId;
    // The executing daemon's exact root verification returns status only.
    if (!installation && action.currentnessResponse && exactMachineEffect) return true;
    // A start on a computer the Home made first reads that computer's own record, signed by the computer alone. The verifier
    // took one record of this Home; the route answers only the record enrolled as this Machine, to a requester who may read it.
    if (!installation && exactMachineEffect && request.method === "POST"
        && request.url === managedMachineActionEndpointPathV1("machines.managed.get")) return true;
    const { machineId, installationId } = binding;
    if (action.restrictedMachineSpawnPhysical) {
        const scope = installation?.restrictedMachine;
        if (!installation || !scope || installation.signIn?.machineId !== machineId
            || installation.accountId !== binding.custodianAccountId || scope.homeId !== binding.serverIdentityId
            || scope.machineId !== machineId || scope.installationId !== installationId) return false;
    } else if (installation && (!isMachineCliSignIn({ authTokenKind: installation.kind, authMachineId: installation.signIn?.machineId })
        || installation.signIn?.machineId !== machineId
        || installation.accountId !== binding.custodianAccountId)) return false;
    // The verifier bound this child to the admitted Preset, controller and request; its own route decides the rest.
    if (action.admittedPresetCreation === true) return true;
    if (binding.accountEncryptionMode === "e2ee"
        && (binding.restrictedSessionSpawnCodec !== true || binding.restrictedSpawnBeforeActionSelection === undefined)) return false;
    if (action.admittedRootRelay === true) return true;
    // Every start reads the Home's defaults, as on the person's own computer. The verifier allows only that projection.
    if (isSessionSpawnHomeDefaultsReadEffectV1(binding.actionId, action.effectActionId)) {
        return !binding.enrolledWorkflowRunStep || binding.enrolledWorkflowRunStep.pressed === true
            || await isWorkflowRunHeldByMachine({ accountId: binding.accountId, runId: binding.enrolledWorkflowRunStep.runId, machineId });
    }
    if (!sessionRoute || !exactMachineEffect || binding.target.kind !== "machine" || binding.target.machineId !== machineId
        || binding.sessionActionOrigin || binding.workflowActionOrigin || binding.handoffContinuation || binding.managedContinuation) return false;

    const start = readRestrictedSpawnSessionIdentityV1(binding);
    if (sessionRoute === "follow-inactive-observation") {
        if (!installation || binding.accountId === binding.custodianAccountId
            || binding.nativeCredentialSpawnChild || binding.enrolledWorkflowRunStep || binding.movesSession) return false;
        return { kind: sessionRoute, accountId: binding.accountId, homeId: binding.serverIdentityId, machineId, installationId, start };
    }
    const body = readRecord(request.body);
    if (sessionRoute === "birth") {
        // A start that moves a Session creates none.
        if (binding.movesSession) return false;
        const tag = deriveRestrictedSpawnSessionCreationTagV1(binding);
        const launchHeader = request.headers?.[SESSION_LAUNCH_HEADER_V1];
        const launch = readSessionLaunchHeaderV1(launchHeader);
        const stepRunId = body?.originKind === "run_step" && typeof body.originRunId === "string" ? body.originRunId : undefined;
        // A place names the computer it is kept for. A Crew or sealed launch names no computer, so nothing is compared here.
        const placeMachineId = readRecord(readRecord(body?.discussionParticipantLaunch)?.executionTarget)?.machineId;
        const answersInDiscussion = body?.originKind === "discussion" && !binding.enrolledWorkflowRunStep
            && (placeMachineId === undefined || placeMachineId === machineId);
        // A requester-sealed birth carries the admitted depth without identifying the parent Session.
        const hasScopedWorkDepth = body?.workDepth !== undefined
            && binding.accountEncryptionMode === "e2ee" && binding.accountId !== binding.custodianAccountId
            && SessionWorkDepthV1Schema.safeParse(body.workDepth).success;
        // The signed Session writer checks the allocation for plain births and fresh controller-backed births.
        // A Home-rented encrypted birth also requires the exact allocation in the guest's pairing.
        if (body?.managedCreation !== undefined && binding.accountEncryptionMode !== "plain") {
            const scope = installation?.restrictedMachine;
            const creation = SessionManagedCreationV1Schema.safeParse(body.managedCreation);
            if (!action.restrictedMachineSpawnPhysical || binding.accountEncryptionMode !== "e2ee"
                || binding.accountId !== binding.custodianAccountId || binding.enrolledWorkflowRunStep || stepRunId !== undefined
                || !scope || !creation.success || creation.data.homeId !== scope.homeId) return false;
            if (scope.managedEnrollment) {
                if (creation.data.controller || creation.data.managedId !== scope.managedEnrollment.managedId) return false;
            } else if (!creation.data.controller) return false;
        }
        if (request.url !== "/v1/sessions" || !body || body.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1
            || body.tag !== tag || !Object.keys(body).every(field => restrictedBirthFields.has(field) || stepRunId !== undefined
                    && (field === "originRunId" || field === "ownerRecipientContentPublicKeyFingerprint")
                || field === "manager" && (stepRunId !== undefined || binding.accountId !== binding.custodianAccountId)
                // The person's device names an encrypted Session: it seals the owner record to that id.
                || field === "preparedFinalSessionId" && binding.accountEncryptionMode === "e2ee"
                || answersInDiscussion && discussionBirthFields.has(field))
            || stepRunId === undefined && (body.originKind !== undefined && body.originKind !== "none" && !answersInDiscussion
                || body.workDepth !== undefined && body.workDepth !== 0 && !hasScopedWorkDepth)
            || request.headers?.[SESSION_BIRTH_PROJECT_HEADER_V1] !== undefined
            || request.headers?.[MANAGED_SESSION_BIRTH_HEADER_V1] !== undefined
            || launchHeader !== undefined && (launch?.machineId !== machineId || launch?.installationId !== installationId)) return false;
        // A computer starts step Sessions only for a Run of this person that it is running itself.
        if (binding.enrolledWorkflowRunStep && stepRunId !== binding.enrolledWorkflowRunStep.runId) return false;
        if (stepRunId !== undefined && !binding.enrolledWorkflowRunStep?.pressed
            && !await isWorkflowRunHeldByMachine({ accountId: binding.accountId, runId: stepRunId, machineId })) return false;
        return { kind: "birth" };
    }

    if (sessionRoute === "team_model") {
        // Only the Team model the person recorded for this Session, and only while the Session is placed here. A pressed
        // Workflow's Agent step that runs without a Session has the one model its start confirmed, while its Run is active here.
        if (!body) return false;
        const consumer = opensTeamBroker ? readRecord(body.consumer) : undefined;
        const teamSessionId = opensTeamBroker ? consumer?.sessionId : body.sessionId;
        const stepModel = teamSessionId === undefined && step?.pressed ? step.teamModel : undefined;
        if (typeof teamSessionId !== "string" && !stepModel) return false;
        let teamId = body.teamId;
        let resourceId = body.resourceId;
        if (opensTeamBroker) {
            if (request.url !== PROVIDER_BROKER_OPEN_HTTP_PATH_V1
                || (consumer?.kind !== "session" && consumer?.kind !== "execution_run")
                || body.initiatorMachineId !== machineId) return false;
            if (step?.teamModel) {
                if (step.teamModel.deliveryMode !== "brokered") return false;
                const exact = ProviderBrokerOpenRequestV1Schema.safeParse(body);
                if (!exact.success || exact.data.consumer.kind !== (stepModel ? "execution_run" : "session") || exact.data.poolMember !== undefined
                    || exact.data.resourceId !== step.teamModel.resourceId
                    || exact.data.modelId !== step.teamModel.modelId || exact.data.application.agentTargetKey !== step.teamModel.agentTargetKey) return false;
            }
        } else {
            if (body.executionMachineId !== machineId || body.cursor !== undefined || body.observeSource !== undefined) return false;
            if (request.url === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
                if (body.plannedSession !== undefined || !Array.isArray(body.teamIds)
                    || !Array.isArray(body.resourceIds) || body.resourceIds.length !== 1) return false;
                if (body.teamIds.length === 1) [teamId] = body.teamIds;
                else if (body.teamIds.length === 0 && body.includeAccountShares === true) teamId = null;
                else return false;
                [resourceId] = body.resourceIds;
            } else if (request.url !== TEAM_MODEL_OFFER_ROUTE) return false;
        }
        if (stepModel && !opensTeamBroker && (resourceId !== stepModel.resourceId || teamId !== stepModel.teamId)) return false;
        return await inReadSnapshot(async tx => {
            if (typeof teamSessionId !== "string") {
                return !!step && await readActivePressedWorkflowRunInTx(tx, { runId: step.runId, accountId: binding.accountId,
                    custodianAccountId: binding.custodianAccountId, machineId, installationId }) !== null;
            }
            if (!await readRunningRestrictedMachineSessionInTx(tx, { accountId: binding.accountId, homeId: binding.serverIdentityId, machineId, installationId, start },
                teamSessionId, { admittedWork: true })) return false;
            const recorded = await readAcceptedSessionTeamCredentialProviderModelBindingInTx(tx, teamSessionId);
            return !!recorded && recorded.resourceId !== null && recorded.resourceId === resourceId
                && (opensTeamBroker ? recorded.deliveryMode === "brokered" : recorded.teamId === teamId)
                && (!opensTeamBroker || !step?.teamModel || recorded.teamId === step.teamModel.teamId
                    && recorded.providerModelSelection?.agentTargetKey === step.teamModel.agentTargetKey
                    && recorded.providerModelSelection.modelId === step.teamModel.modelId);
        }) ? { kind: sessionRoute } : false;
    }

    const params = readRecord(request.params);
    if (!params) return false;
    const sessionId = params.sessionId;
    if (typeof sessionId !== "string") return false;
    const encodedSessionId = encodeURIComponent(sessionId);
    if (sessionRoute === "runtime-detail" || sessionRoute === "runtime-socket") {
        const path = sessionRoute === "runtime-detail" ? `/v2/sessions/${encodedSessionId}` : bindRestrictedSessionSocketSigningPathV1(sessionId);
        if (request.method !== "GET" || request.body !== undefined || request.url !== path) return false;
        return { kind: sessionRoute, accountId: binding.accountId, homeId: binding.serverIdentityId, machineId, installationId, start };
    }
    if (sessionRoute === "runtime-call" || sessionRoute === "runtime-quota-retry") {
        const quotaRetry = sessionRoute === "runtime-quota-retry";
        const call = quotaRetry ? undefined : readRestrictedSessionRuntimeCallV1(request.method ?? "", request.routeOptions?.url ?? "");
        if (quotaRetry ? typeof params.localId !== "string"
            || request.url !== `/v2/sessions/${encodedSessionId}/pending/${encodeURIComponent(params.localId)}/action`
            : !call || call.bodyMode !== undefined && body?.mode !== call.bodyMode) return false;
        const scope = { accountId: binding.accountId, homeId: binding.serverIdentityId, machineId, installationId, start };
        const checksStepInput = call?.enrolledStepInput || quotaRetry && binding.enrolledWorkflowRunStep !== undefined;
        return await inReadSnapshot(async tx => {
            if (!await readRunningRestrictedMachineSessionInTx(tx, scope, sessionId, { admittedWork: true })) return false;
            const stepInput = checksStepInput
                ? await admitEnrolledStepInput(tx, binding, { ...scope, sessionId }, params.localId, call?.method === "GET")
                : true;
            if (stepInput === false) return false;
            return quotaRetry ? { kind: "runtime-quota-retry", ...scope }
                : { kind: "runtime-call", sessionId, ...scope, ...(stepInput === "reply-unavailable" ? { stepReplyUnavailable: true as const } : {}) };
        });
    }
    if (sessionRoute === "session_key") {
        // Everybody else's key comes from their own device. A cold computer made this Session for its enrolled Run itself.
        const path = `/v1/access-keys/${encodedSessionId}/${encodeURIComponent(machineId)}`;
        if (!binding.enrolledWorkflowRunStep || params.machineId !== machineId
            || request.url !== (request.method === "PUT" ? `${path}/machine-envelope` : path)) return false;
    } else if (sessionRoute === "envelope") {
        if (request.body !== undefined || params.machineId !== machineId
            || request.url !== `/v1/access-keys/${encodedSessionId}/${encodeURIComponent(machineId)}`) return false;
    } else if (request.url !== `/v1/sessions/${encodedSessionId}/machine-secret-grants`
        // An enrolled step can publish the person's sealed grants or record the model lent to this step.
        || body?.operation !== "read" && !(body?.operation === "set" && step)
            && !(body?.operation === "pick" && step?.teamModel && body.modelChange === undefined)
        || body.sessionId !== sessionId || body.machineId !== machineId
        || body.installationId !== installationId) return false;

    const session = await db.session.findFirst({ where: { id: sessionId, accountId: binding.accountId, AND: start, archivedAt: null },
        select: { id: true, accountId: true, runtimeMachineTarget: true } });
    if (session !== null && sessionRoute === "session_key") return { kind: sessionRoute };
    // The birth writes this placement with the Session. A Machine the Session has left reads its key and secrets no more.
    const placement = session && readRetainedSessionMachineBinding(session);
    return sessionRoute === "session_key" || placement?.machineId !== machineId || placement.installationId !== installationId ? false : { kind: sessionRoute, custodianAccountId: binding.custodianAccountId,
        installationId, ...(binding.startSavedSecrets || binding.startConnectedAccounts ? { apiTokenStart: binding } : {}) };
}

/** The signed start binds placement. The retained input binds the invocation within the Run, or the Discussion that asked this Session. */
async function admitEnrolledStepInput(tx: Tx, binding: VerifiedExternalActionExecutionRequest["binding"], placement: SessionInputMachineTargetV1,
    localId: unknown, readsReply: boolean): Promise<boolean | "reply-unavailable"> {
    const step = binding.enrolledWorkflowRunStep;
    if (typeof localId !== "string" || !step && !readsReply) return false;
    if (step && !readPressedWorkflowStepRecordId(step.runId, step.creationKey)) return false;
    if (step && !step.pressed && !await isWorkflowRunHeldByMachine({ accountId: binding.accountId, runId: step.runId,
        machineId: binding.machineId }, tx)) return false;
    const address = { where: { sessionId_localId: { sessionId: placement.sessionId, localId } },
        select: { replyProgress: true, inputAdmissionReceipt: true } };
    const input = await tx.sessionPendingMessage.findUnique(address) ?? await tx.sessionMessage.findUnique(address);
    if (!step) {
        const progress = SessionMessageReplyProgressV1Schema.safeParse(input?.replyProgress).data;
        return progress?.discussion?.participantSessionId === placement.sessionId && !progress.workflow;
    }
    if (!input) return readsReply ? "reply-unavailable" : true;
    return readPlacedWorkflowInputInvocation(input, step.runId, placement) !== undefined;
}

export const PRESENT_USER_REQUIRED_ERROR = "present_user_required" as const;
export const SESSION_RUNTIME_PUBLIC_AUTH_FORBIDDEN_ERROR = "session_runtime_public_auth_forbidden" as const;
export const SessionRuntimePublicAuthForbiddenResponseSchema = z.strictObject({
    error: z.literal(SESSION_RUNTIME_PUBLIC_AUTH_FORBIDDEN_ERROR),
});

/**
 * HTTP ingress keeps the PAT's exact Action/target restriction. Session access
 * itself is decided once, by the route's Session access owner (which also caps
 * capabilities at the token ceiling), so the hook does not resolve it a second time.
 */
export function isApiTokenSessionRouteGranted(input: Readonly<{
    principal: VerifiedApiTokenPrincipal;
    sessionId: string;
    actionId: ActionId;
    targetMachineId?: string | null;
}>): boolean {
    return evaluateApiTokenGrantV1({ grant: input.principal.grant, actionId: input.actionId,
        target: { kind: 'session', sessionId: input.sessionId }, targetMachineId: input.targetMachineId }).ok;
}

/** The same grant, target and effective Session access admission for every direct PAT transport. */
export async function admitApiTokenSessionOperation(input: Readonly<{
    principal: VerifiedApiTokenPrincipal;
    sessionId: string;
    actionId: ActionId;
    capability?: SessionCapability;
    authentication?: SessionAccessAuthentication;
    targetMachineId?: string | null;
    routing?: Parameters<typeof readCurrentSessionAccessForOperation>[0]['routing'];
}>): Promise<Readonly<{ ok: true; access: EffectiveSessionAccess; routingSession?: AdmittedSessionRoutingFacts }>
    | Readonly<{ ok: false; error: "credential_scope_denied" | "present_user_required" }>> {
    const grant = input.principal.grant;
    const authentication = {
        env: process.env,
        ...input.authentication,
        authority: input.principal.authority,
        authenticationEvidence: input.principal.authenticationEvidence,
        apiTokenGrant: grant,
    } satisfies SessionAccessAuthentication;
    const decision = await readCurrentSessionAccessForOperation({
        accountId: input.principal.accountId, sessionId: input.sessionId, authentication,
        routing: input.routing,
        apiTokenAction: { actionId: input.actionId, targetMachineId: input.targetMachineId },
        ...(input.capability ? { capability: input.capability } : {}),
    });
    if (decision.status !== "allowed") return { ok: false, error: "credential_scope_denied" };
    if (input.capability === "approveRuntimePermissions"
        && !canCredentialDecideV1({ authority: authentication.authority, grant })) {
        return { ok: false, error: "present_user_required" };
    }
    return { ok: true, access: decision.access,
        ...(decision.routingSession ? { routingSession: decision.routingSession } : {}) };
}

type OptionalPublicAuthCandidate = Readonly<{
    userId: string;
    authTokenKind: AuthTokenKind;
    authority: AuthTokenAuthority;
    authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
}>;

type RejectedRestrictedPublicAuthCandidate = Readonly<{
    status: "rejected_restricted";
    authTokenKind: "ephemeral_session_runner";
}>;

export type OptionalPublicAuthDisposition =
    | Readonly<{ status: "anonymous" }>
    | Readonly<{
        status: "authenticated";
        principal: Omit<OptionalPublicAuthCandidate, "authority"> & Readonly<{
            authority: Exclude<AuthTokenAuthority, "session_runtime">;
        }>;
    }>
    | Readonly<{ status: "session_runtime_forbidden" }>;

/**
 * One disposition for credentials presented to optional-auth public surfaces.
 *
 * PAT and Directory credentials retain their established anonymous-compatible
 * behavior, while an ordinary Account/terminal credential may enrich the public
 * request. A verified restricted Session runtime is different: silently dropping
 * it would let that credential continue through a public token/cookie path with
 * authority it was never issued to exercise.
 */
export function resolveOptionalPublicAuthDisposition(
    verified: OptionalPublicAuthCandidate | RejectedRestrictedPublicAuthCandidate | null,
): OptionalPublicAuthDisposition {
    if (!verified) return { status: "anonymous" };
    if ("status" in verified) return { status: "session_runtime_forbidden" };
    if (verified.authTokenKind === "ephemeral_session_runner") {
        return { status: "session_runtime_forbidden" };
    }
    if (
        (verified.authTokenKind === "account" || verified.authTokenKind === "terminal")
        && verified.authority !== "session_runtime"
    ) {
        return {
            status: "authenticated",
            principal: { ...verified, authority: verified.authority },
        };
    }
    return { status: "anonymous" };
}

type AuthenticatedRouteRequest = Readonly<{
    method?: string;
    url?: string;
    headers?: Readonly<Record<string, unknown>>;
    authTokenKind?: unknown;
    authTokenLegacy?: unknown;
    authMachineId?: string | null;
    authRestrictedMachine?: VerifiedAuthToken["restrictedMachine"];
    authTerminalCredential?: VerifiedAuthToken["terminalCredential"];
    restrictedMachineRunAdmission?: RestrictedMachineRunAdmission;
    restrictedMachineSessionAdmission?: RestrictedMachineSessionAdmission;
    userId?: unknown;
    sessionRuntimePrincipal?: VerifiedEphemeralSessionRunnerPrincipal;
    apiTokenPrincipal?: Readonly<{ grant: ApiTokenGrantV1 }>;
    params?: unknown;
    body?: unknown;
    query?: unknown;
    externalActionExecutionAuthorized?: unknown;
    externalActionEffectActionId?: unknown;
    routeOptions?: Readonly<{
        url?: string;
        config?: Readonly<{
            allowApiToken?: unknown;
            allowRestrictedMachineRegistration?: unknown;
            allowScopedApiToken?: unknown;
            allowOAuthMcpToken?: unknown;
            apiTokenSessionAction?: unknown;
            apiTokenSessionActionWhen?: ApiTokenSessionActionQueryMode;
            apiTokenSessionActionByBodyOp?: Readonly<Record<string, ActionId>>;
            allowAccountDirectoryToken?: unknown;
            allowCommunityIndexPublisherToken?: unknown;
            allowLegacyHomeToken?: unknown;
            restrictedCredentialBinding?: RestrictedCredentialRouteBinding;
        }>;
    }>;
}>;

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>>
        : null;
}

/** Authentication has already established the current exact registration. */
export function resolveEnrolledRestrictedMachineScope(
    scope: VerifiedAuthToken["restrictedMachine"],
    registeredMachineId: string | null | undefined,
): VerifiedAuthToken["restrictedMachine"] {
    return scope && registeredMachineId === scope.machineId ? scope : undefined;
}

function isRestrictedMachineSessionResumeRoute(request: AuthenticatedRouteRequest): boolean {
    return request.method === "GET" && request.routeOptions?.url === "/v2/sessions/:sessionId";
}

/** Decide exact placement in the same snapshot used to read the Session detail. */
export async function resolveRestrictedMachineSessionDetailAdmissionInTx(
    tx: Tx,
    request: AuthenticatedRouteRequest,
): Promise<Readonly<{ accountId: string; machineEnvelope: string | null; signedRuntime: boolean }> | "session_archived" | "session_gone" | undefined> {
    if (!isRestrictedMachineSessionResumeRoute(request)) return undefined;
    const signed = request.restrictedMachineSessionAdmission?.kind === "runtime-detail"
        ? request.restrictedMachineSessionAdmission : undefined;
    const scope = signed ?? (request.authTokenKind === "restricted_machine"
        ? resolveEnrolledRestrictedMachineScope(request.authRestrictedMachine, request.authMachineId) : undefined);
    const sessionId = readRecord(request.params)?.sessionId;
    if (!scope || typeof sessionId !== "string") return undefined;

    const session = await readRetainedRestrictedMachineSessionPlacementInTx(tx, scope, sessionId, signed ? { admittedWork: true } : undefined);
    if (session && session.archivedAt !== null) return signed ? "session_archived" : undefined;
    // The Machine keeps a signed start for a person who may come back, but not for a Session that is deleted or moved away.
    if (!session && signed) {
        const elsewhere = await tx.session.findFirst({ where: { OR: [{ id: sessionId }, { accountId: signed.accountId, ...signed.start }] },
            select: { id: true, accountId: true, runtimeMachineTarget: true } });
        const placement = elsewhere && readRetainedSessionMachineBinding(elsewhere);
        if (!elsewhere || placement && placement.machineId !== signed.machineId) return "session_gone";
    }
    if (!session || (!signed && session.publisherGeneration === 0n)) return undefined;

    const envelope = await readSessionMachineEnvelopeInTx(tx, {
        accountId: session.accountId, machineId: scope.machineId, sessionId,
    });
    if (signed && session.encryptionMode !== "plain" && !envelope) return undefined;
    return { accountId: session.accountId, machineEnvelope: envelope ? encodeBase64(envelope) : null, signedRuntime: Boolean(signed) };
}

/** The Session one start created, still placed on that installation and, when encrypted, with its key delivered there. */
export async function readRunningRestrictedMachineSessionInTx(tx: Tx, scope: RestrictedMachineSessionPlacement, sessionId: string,
    options?: Readonly<{ admittedWork: true }>) {
    const session = await readRestrictedMachineSessionPlacementInTx(tx, scope, sessionId, options);
    return session && (session.encryptionMode === "plain" || await readSessionMachineEnvelopeInTx(tx, {
        accountId: scope.accountId, machineId: scope.machineId, sessionId,
    })) ? session : undefined;
}

export async function readRestrictedMachineSessionPlacementInTx(...args: Parameters<typeof readRetainedRestrictedMachineSessionPlacementInTx>) {
    const session = await readRetainedRestrictedMachineSessionPlacementInTx(...args);
    return session?.archivedAt === null ? session : undefined;
}

/** The same placement, also of an archived Session: unarchived, it is used there again. */
async function readRetainedRestrictedMachineSessionPlacementInTx(
    tx: Tx,
    scope: RestrictedMachineSessionPlacement | NonNullable<VerifiedAuthToken["restrictedMachine"]>,
    sessionId: string,
    options?: Readonly<{ admittedWork: true }>,
) {
    const session = await tx.session.findUnique({
        where: { id: sessionId, ...("start" in scope ? { accountId: scope.accountId, AND: scope.start } : {}) },
        select: { id: true, accountId: true, active: true, archivedAt: true, runtimeMachineTarget: true,
            publisherGeneration: true, encryptionMode: true },
    });
    if (!session) return undefined;
    const target = readRetainedSessionMachineBinding(session);
    if (!target || target.homeId !== scope.homeId || target.machineId !== scope.machineId
        || target.installationId !== scope.installationId) return undefined;
    // The running process was admitted when it registered, so removed access lets it finish. A stopped
    // Session, a new connection and a restarted process ask for current access.
    if (options?.admittedWork && session.active) {
        return await isCurrentSessionInputMachineTargetInTx(tx, target, options) ? session : undefined;
    }
    const bindingState = await readSessionMachineBindingStateInTx(tx, {
        accountId: session.accountId,
        machineId: scope.machineId,
        sessionId,
    });
    return bindingState === "available" ? session : undefined;
}

type RestrictedMachineRunRoute = "claim" | "accepted-snapshot.resolve" | "initialize"
    | "invocations.record_admission" | "invocations.read_admission" | "started" | "usage.spending" | "named-plugins" | "run-team" | "film";

const RESTRICTED_RUN_HEARTBEAT_ROUTE = "/v3/automations/runs/:runId/heartbeat";
const RESTRICTED_RUN_FAIL_ROUTE = "/v3/automations/runs/:runId/fail";
const TEAM_READ_ROUTE = homeDomainActionTransportV1("teams.get").path;
/** What a started Run's own step loop reads and writes. It lists no Runs and hands the Run key to nobody. */
const startedRestrictedRunOperations: ReadonlySet<unknown> = new Set(["get", "run-key.census", "run-revisions.read", "invocations.current", "invocations.get",
    "invocations.list", "invocations.admit", "invocations.fact", "invocations.recover", "observation.reserve", "transition", "usage.month", "usage.settle"]);

export type RestrictedMachineRunAdmission = Readonly<{
    route: RestrictedMachineRunRoute;
    publisher: ExactAutomationWorkerPublisher;
    hostedClaim?: HostedRestrictedWorkflowClaimTarget;
    filmRequesterAccountId?: string;
    pressedClaim?: Readonly<{ custodianAccountId: string; rental?: Readonly<{ requestId: string; managedId: string }> }>;
    pressedRun?: Readonly<{ runId: string }> & NonNullable<Awaited<ReturnType<typeof readActivePressedWorkflowRunInTx>>>;
}>;

/** The Action a cold computer asks the Home to sign for one step of the Run it was enrolled for. The route checks that the person's start holds it. */
function readEnrolledRunStepActionId(request: AuthenticatedRouteRequest): string | undefined {
    const actionId = readRecord(request.params)?.actionId;
    return request.routeOptions?.url === EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HTTP_PATH_TEMPLATE_V1 && typeof actionId === "string"
        && readRecord(request.body)?.enrolledWorkflowRunStep !== undefined ? actionId : undefined;
}

const ACCOUNT_PLUGIN_LIST_HTTP_PATH = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.intents.list"];

/** Before it offers an Agent, a Restricted computer asks which of the plugins it names the person turned off. */
function isNamedPluginRead(request: AuthenticatedRouteRequest): boolean {
    return request.routeOptions?.url === ACCOUNT_PLUGIN_LIST_HTTP_PATH && Array.isArray(readRecord(request.body)?.pluginIds);
}

function readRestrictedMachineRunRoute(request: AuthenticatedRouteRequest): RestrictedMachineRunRoute | undefined {
    if (request.method !== "POST") return undefined;
    if (request.routeOptions?.url === AUTOMATION_WORKER_CLAIM_HTTP_PATH) return "claim";
    if (request.routeOptions?.url === RESTRICTED_RUN_HEARTBEAT_ROUTE || request.routeOptions?.url === RESTRICTED_RUN_FAIL_ROUTE) return "started";
    if (readEnrolledRunStepActionId(request) !== undefined) return "started";
    if (isNamedPluginRead(request)) return "named-plugins";
    if (request.routeOptions?.url === TEAM_READ_ROUTE) return "run-team";
    if (request.routeOptions?.url === WORKFLOW_RUN_FILM_HTTP_PATH) return "film";
    if (request.routeOptions?.url !== WORKFLOW_RUN_STORAGE_HTTP_PATH) return undefined;
    const operation = readRecord(request.body)?.operation;
    if (operation === "usage.spending") return operation;
    if (startedRestrictedRunOperations.has(operation)) return "started";
    return operation === "accepted-snapshot.resolve" || operation === "initialize"
        || operation === "invocations.record_admission" || operation === "invocations.read_admission" ? operation : undefined;
}

/** A Run it holds has no accepted start yet while the computer checks and installs what the start needs. */
async function holdsRun(accountId: string, runId: string, machineId: string, begun: boolean, visibleTeamId?: string): Promise<boolean> {
    return await db.automationRun.findFirst({ select: { id: true }, where: { id: runId, accountId, workflowCustodyState: { not: null },
        ...workflowRunHeldByMachineWhere(machineId),
        ...(begun ? { workflowCheckpointEnvelope: { not: null } } : {}), ...(visibleTeamId === undefined ? {} : { visibleTeamId }) } }) !== null;
}

/** The existing Machine proof authenticates the installer; the leased assignment supplies the requester. */
async function resolvePressedMachineRunAdmission(
    request: FastifyRequest, route: RestrictedMachineRunRoute, body: Record<string, unknown>,
    scope?: NonNullable<VerifiedAuthToken["restrictedMachine"]>,
): Promise<RestrictedMachineRunAdmission | undefined> {
    const sign = async (machineId: string, path: string, captureVerifiedMachine = false) => {
        const publisher = await resolveExactAutomationWorkerPublisher({ dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
            accountId: request.userId, request, machineId, path, captureVerifiedMachine });
        if (scope && publisher?.machineInstallationId !== scope.installationId) return undefined;
        return publisher ?? undefined;
    };
    if (route === "claim") {
        if (!scope || body.scope !== "workflow" || body.machineId !== scope.machineId || body.restrictedRunGrant !== undefined) return undefined;
        const publisher = await sign(scope.machineId, AUTOMATION_WORKER_CLAIM_HTTP_PATH, true);
        return publisher && { route, publisher, pressedClaim: { custodianAccountId: request.userId,
            ...(scope.managedEnrollment ? { rental: scope.managedEnrollment } : {}) } };
    }
    if (route !== "started" && route !== "initialize" && route !== "accepted-snapshot.resolve" && route !== "usage.spending") return undefined;
    const heartbeat = request.routeOptions?.url === RESTRICTED_RUN_HEARTBEAT_ROUTE;
    const refusal = request.routeOptions?.url === RESTRICTED_RUN_FAIL_ROUTE;
    const spendingRefusal = refusal && body.errorCode === WORK_SPENDING_LIMIT_REACHED_V1;
    const stepActionId = readEnrolledRunStepActionId(request);
    const step = stepActionId === undefined ? undefined : readRecord(body.enrolledWorkflowRunStep);
    const runId = heartbeat || refusal ? readRecord(request.params)?.runId : step ? step.runId : body.runId;
    const machineId = heartbeat || refusal || step ? body.machineId : body.publisherMachineId;
    if (typeof runId !== "string" || typeof machineId !== "string" || (scope && machineId !== scope.machineId)
        || (scope?.managedEnrollment && scope.managedEnrollment.requestId !== runId)
        || body.prepareAdmission !== undefined || body.retainedHistory !== undefined
        || body.restrictedRunGrant !== undefined) return undefined;
    if (refusal && (!(body.terminalState === "skipped" ? body.errorCode === WORKFLOW_START_FILTERED_V1 || spendingRefusal
        : body.terminalState === undefined && WorkflowStartRefusalCodeV1Schema.safeParse(body.errorCode).success)
        || body.errorDetailEnvelope !== null || body.producedSessionId != null)) return undefined;
    if (!scope && !step && request.headers[PRESSED_WORKFLOW_RUN_HEADER_V1] !== runId) return undefined;
    let installationId = scope?.installationId;
    if (!installationId) {
        try {
            installationId = readPluginInstallationPublisherHeader(request.headers)?.proof.installationId;
        } catch (error) {
            if (error instanceof PluginInstallationPublisherProofError) return undefined;
            throw error;
        }
    }
    if (!installationId) return undefined;
    const keptStartOnly = route === "accepted-snapshot.resolve" || route === "usage.spending" || spendingRefusal;
    const beforeBegin = heartbeat || refusal || route === "initialize" || keptStartOnly
        || body.operation === "get" || body.operation === "run-key.census";
    const stepRecordId = readPressedWorkflowStepRecordId(runId, step?.creationKey);
    if (step && !stepRecordId) return undefined;
    const authorization = await readActivePressedWorkflowRunInTx(db, {
        runId, custodianAccountId: request.userId, machineId, installationId, beforeBegin, keptStartOnly, stepRecordId, stepActionId,
    });
    if (!authorization || scope && authorization.binding.serverIdentityId !== scope.homeId) return undefined;
    const publisher = await sign(machineId, heartbeat ? `/v3/automations/runs/${encodeURIComponent(runId)}/heartbeat`
        : refusal ? `/v3/automations/runs/${encodeURIComponent(runId)}/fail`
        : stepActionId ? bindExternalActionExecutionAuthorizationHttpPathV1(stepActionId) : WORKFLOW_RUN_STORAGE_HTTP_PATH);
    return publisher?.machineInstallationId === installationId
        ? { route, publisher, pressedRun: { ...authorization, runId } } : undefined;
}

async function resolveWorkflowFilmMachineAdmission(
    request: FastifyRequest, scope?: NonNullable<VerifiedAuthToken["restrictedMachine"]>,
): Promise<RestrictedMachineRunAdmission | undefined> {
    const { runId, invocationId } = readRecord(request.params) ?? {};
    const machineId = readRecord(request.body)?.publisherMachineId;
    if (typeof runId !== "string" || typeof invocationId !== "string" || typeof machineId !== "string") return undefined;
    if (scope ? scope.machineId !== machineId
        || (scope.managedEnrollment && scope.managedEnrollment.requestId !== runId)
        : request.headers[PRESSED_WORKFLOW_RUN_HEADER_V1] !== runId) return undefined;
    const publisher = await resolveExactAutomationWorkerPublisher({ dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
        accountId: request.userId, request, machineId, path: bindWorkflowRunFilmHttpPathV1(runId, invocationId) });
    if (!publisher || (scope && publisher.machineInstallationId !== scope.installationId)) return undefined;
    const filmRequesterAccountId = await readWorkflowFilmRequesterInTx(db, {
        runId, custodianAccountId: request.userId, machineId, installationId: publisher.machineInstallationId,
        homeId: scope?.homeId, hostedForAccount: Boolean(scope?.managedEnrollment && !scope.managedEnrollment.pressedWorkflow),
    });
    return filmRequesterAccountId ? { route: "film", publisher, filmRequesterAccountId } : undefined;
}

export async function resolvePressedFullMachineRunAdmission(request: FastifyRequest): Promise<RestrictedMachineRunAdmission | undefined> {
    const route = readRestrictedMachineRunRoute(request);
    if (route === "film") return resolveWorkflowFilmMachineAdmission(request);
    if (route !== "started" && route !== "initialize" && route !== "accepted-snapshot.resolve" && route !== "usage.spending") return undefined;
    const body = readRecord(request.body);
    return body ? resolvePressedMachineRunAdmission(request, route, body) : undefined;
}

/** Bind the signed request to the Run frozen in the managed enrollment. The Run owner rechecks its arm, assignment and lease in the transaction. */
export async function resolveRestrictedMachineRunAdmission(request: FastifyRequest): Promise<RestrictedMachineRunAdmission | undefined> {
    if (request.authTokenKind !== "restricted_machine") return undefined;
    const route = readRestrictedMachineRunRoute(request);
    const scope = resolveEnrolledRestrictedMachineScope(request.authRestrictedMachine, request.authMachineId);
    if (!route || !scope) return undefined;
    if (route === "film") return resolveWorkflowFilmMachineAdmission(request, scope);
    if (route === "named-plugins") {
        // This read names no Run and no computer: the sign-in does. One made for a Run asks only while it holds that Run.
        if ((await readMachineIdsMadeForOneRunInTx(db, [scope.machineId])).size > 0
            && !(scope.managedEnrollment && await holdsRun(request.userId, scope.managedEnrollment.requestId, scope.machineId, false))) return undefined;
        const publisher = await resolveExactAutomationWorkerPublisher({ dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
            accountId: request.userId, request, machineId: scope.machineId, path: ACCOUNT_PLUGIN_LIST_HTTP_PATH });
        return publisher?.machineInstallationId === scope.installationId ? { route, publisher } : undefined;
    }
    const body = readRecord(request.body);
    if (!body) return undefined;
    if (!scope.managedEnrollment || scope.managedEnrollment.pressedWorkflow) {
        return resolvePressedMachineRunAdmission(request, route, body, scope);
    }
    const enrollment = scope.managedEnrollment;
    if (route === "run-team") {
        // The Sessions of its Run are shown to the Team that sees the Run. It reads that one Team, and only while it holds the Run.
        if (typeof body.teamId !== "string" || !await holdsRun(request.userId, enrollment.requestId, scope.machineId, true, body.teamId)) return undefined;
        const publisher = await resolveExactAutomationWorkerPublisher({ dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
            accountId: request.userId, request, machineId: scope.machineId, path: TEAM_READ_ROUTE });
        return publisher?.machineInstallationId === scope.installationId ? { route, publisher } : undefined;
    }
    if (route === "started" || route === "usage.spending") {
        // This computer's lease on the enrolled Run is the whole right: it ends with the Run.
        const runId = enrollment.requestId;
        const heartbeat = request.routeOptions?.url === RESTRICTED_RUN_HEARTBEAT_ROUTE;
        // It says why it refused the start: a code of the fixed list, no text. A Run that has begun ends another way.
        const refusal = request.routeOptions?.url === RESTRICTED_RUN_FAIL_ROUTE;
        if (refusal && (!(body.terminalState === "skipped"
            ? body.errorCode === WORKFLOW_START_FILTERED_V1 || body.errorCode === WORK_SPENDING_LIMIT_REACHED_V1
            : body.terminalState === undefined && WorkflowStartRefusalCodeV1Schema.safeParse(body.errorCode).success)
            || body.errorDetailEnvelope !== null || body.producedSessionId != null)) return undefined;
        const stepActionId = readEnrolledRunStepActionId(request);
        const stepStart = stepActionId !== undefined;
        // Before `initialize` has begun the Run with its sealed start, this computer only renews its lease, reads or refuses.
        const beforeBegin = heartbeat || refusal || route === "usage.spending"
            || body.operation === "get" || body.operation === "run-key.census";
        if ((heartbeat || refusal ? readRecord(request.params)?.runId : stepStart ? readRecord(body.enrolledWorkflowRunStep)?.runId : body.runId) !== runId
            || (heartbeat || refusal || stepStart ? body.machineId : body.publisherMachineId) !== scope.machineId
            || !await holdsRun(request.userId, runId, scope.machineId, !beforeBegin)) return undefined;
        const publisher = await resolveExactAutomationWorkerPublisher({ dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
            accountId: request.userId, request, machineId: scope.machineId,
            path: heartbeat ? `/v3/automations/runs/${encodeURIComponent(runId)}/heartbeat`
                : refusal ? `/v3/automations/runs/${encodeURIComponent(runId)}/fail`
                : stepStart ? bindExternalActionExecutionAuthorizationHttpPathV1(stepActionId) : WORKFLOW_RUN_STORAGE_HTTP_PATH });
        return publisher?.machineInstallationId === scope.installationId ? { route, publisher } : undefined;
    }
    const hostedClaim = route === "claim" && body.restrictedRunGrant === undefined ? {
        accountId: request.userId, homeId: scope.homeId, machineId: scope.machineId,
        installationId: scope.installationId, managedId: enrollment.managedId, runId: enrollment.requestId,
    } : undefined;
    const legacy = ManagedRestrictedRunDeliveryV1Schema.safeParse(body.restrictedRunGrant);
    const delegated = route === "claim" ? undefined : HostedRestrictedRunDeliveryV2Schema.safeParse(body.restrictedRunGrant);
    const grant = legacy.success ? legacy.data : delegated?.success ? delegated.data : undefined;
    if (!hostedClaim && (!grant || grant.homeId !== scope.homeId || grant.accountId !== request.userId
        || grant.machineId !== scope.machineId || grant.installationId !== scope.installationId
        || grant.managedId !== enrollment.managedId || grant.runId !== enrollment.requestId
        || grant.automationRunId !== enrollment.requestId)) return undefined;
    if (route === "claim") {
        if (body.scope !== "workflow" || body.machineId !== scope.machineId) return undefined;
    } else if (!grant || body.publisherMachineId !== scope.machineId || body.runId !== grant.runId) {
        return undefined;
    } else if (route === "accepted-snapshot.resolve") {
        if (body.automationId !== grant.automationId
            || body.originSessionId !== undefined || body.resultDelivery !== undefined) {
            return undefined;
        }
    }
    const envelopes = body.recipientKeyEnvelopes;
    if ((route === "accepted-snapshot.resolve" || route === "invocations.record_admission")
        && Array.isArray(envelopes) && envelopes.some(entry => readRecord(entry)?.recipientAccountId !== request.userId)) return undefined;
    const publisher = await resolveExactAutomationWorkerPublisher({
        dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
        accountId: request.userId,
        request,
        path: route === "claim" ? AUTOMATION_WORKER_CLAIM_HTTP_PATH : WORKFLOW_RUN_STORAGE_HTTP_PATH,
        machineId: scope.machineId,
        captureVerifiedMachine: route === "claim",
    });
    return publisher?.machineInstallationId === scope.installationId
        ? { route, publisher, ...(hostedClaim ? { hostedClaim } : {}) } : undefined;
}

/** The incumbent static Session operation; query-selected semantics are admitted at this same boundary. */
export function resolveApiTokenSessionActionForRoute(request: AuthenticatedRouteRequest): ActionId | undefined {
    const byBodyOp = request.routeOptions?.config?.apiTokenSessionActionByBodyOp;
    if (byBodyOp) {
        // The batch body names its op; the op, never the route, selects the granted Action.
        const kind = readRecord(readRecord(request.body)?.op)?.kind;
        return typeof kind === 'string' && Object.hasOwn(byBodyOp, kind) ? byBodyOp[kind] : undefined;
    }
    const action = request.routeOptions?.config?.apiTokenSessionAction;
    const mode = request.routeOptions?.config?.apiTokenSessionActionWhen;
    if (mode) {
        const value = readRecord(request.query)?.[mode.field];
        if (value === mode.equals) return mode.actionId;
        if (value !== undefined && !(mode.field === 'withdraw' && value === 'false')) return undefined;
    }
    return typeof action === 'string' ? action as ActionId : undefined;
}

/**
 * Signed composite Actions may use the incumbent Session readers under their
 * normal access/projection owner. A mutation must name the route's actual
 * effect, including query-selected custody semantics, not merely its root.
 */
export function isExternalActionSessionRoutePurposeAllowed(
    request: AuthenticatedRouteRequest,
    effectActionId: string,
    approvalDecisionAdmission?: ExternalActionApprovalDecisionAdmissionV1,
): boolean {
    const config = request.routeOptions?.config;
    if (config?.apiTokenSessionAction === undefined && config?.apiTokenSessionActionWhen === undefined
        && config?.apiTokenSessionActionByBodyOp === undefined) return true;
    const actionId = resolveApiTokenSessionActionForRoute(request);
    if (actionId === 'session.message.send' && isExternalActionApprovalReplyPurpose({ actionId: effectActionId,
        method: request.method ?? '', path: request.url ?? '', body: request.body, admission: approvalDecisionAdmission })) return true;
    if (effectActionId === 'session.pending.action.set' && actionId === 'session.message.send') {
        // The incumbent PATCH retains direct message-send credential admission.
        // Its named Action spends only that same catalog-declared operation.
        const transport = getActionSpec(effectActionId).serverTransport;
        return request.method?.toUpperCase() === transport?.method
            && request.routeOptions?.url === transport?.path;
    }
    if ((effectActionId === 'session.pending.resetStart.set' && actionId === 'session.message.send')
        || (effectActionId === 'session.pending.resetStart.cancel' && actionId === 'session.pending.withdraw')) {
        return readExternalActionPendingResetStartPurpose({ actionId: effectActionId,
            method: request.method ?? '', path: request.url ?? request.routeOptions?.url ?? '', body: request.body }) !== null;
    }
    return actionId !== undefined
        && (getActionSpec(actionId).sideEffectClass === 'read' || actionId === effectActionId);
}

export function readRestrictedCredentialRouteField(
    request: AuthenticatedRouteRequest,
    field: RestrictedCredentialRouteSessionSelector | RestrictedCredentialRouteMachineField,
): unknown {
    if (typeof field !== "string") {
        const values = field.map(candidate => readRestrictedCredentialRouteField(request, candidate))
            .filter(value => value !== undefined);
        return values.length === 1 ? values[0] : undefined;
    }
    const params = readRecord(request.params);
    const body = readRecord(request.body);
    const query = readRecord(request.query);
    switch (field) {
        case "params.sessionId":
            return params?.sessionId;
        case "params.destinationSessionId":
            return params?.destinationSessionId;
        case "params.sourceSessionId":
            return params?.sourceSessionId;
        case "body.sessionId":
            return body?.sessionId;
        case "body.underSessionId":
            return body?.underSessionId;
        case "body.managerSessionId":
            return body?.managerSessionId;
        case "body.expectedManagerSessionId":
            return body?.expectedManagerSessionId;
        case "body.subject.id": {
            const subject = readRecord(body?.subject);
            return subject?.kind === "session" ? subject.id : undefined;
        }
        case "body.consumer.sessionId": {
            const consumer = readRecord(body?.consumer);
            return consumer?.kind === "session"
                || (consumer?.kind === "execution_run" && request.routeOptions?.url === PROVIDER_BROKER_OPEN_HTTP_PATH_V1)
                ? consumer.sessionId : undefined;
        }
        case "query.sessionId":
            return query?.sessionId;
        case "query.sessionAccessSessionId":
            return query?.sessionAccessSessionId;
        case "body.machineId":
            return body?.machineId;
        case "body.initiatorMachineId":
            return body?.initiatorMachineId;
    }
}

/** Project every declared operand once; only an explicitly nullable field may omit a Session with null. */
export function readRestrictedCredentialRouteSessionIds(
    request: AuthenticatedRouteRequest,
    binding: Extract<RestrictedCredentialRouteBinding, { scope: 'session' }>,
): readonly string[] | null {
    if (binding.session === 'body.sessionIds') {
        // Every listed Session is an operand: a missing, empty or malformed list names none.
        const listed = readRecord(request.body)?.sessionIds;
        if (!Array.isArray(listed) || listed.length === 0
            || !listed.every((id): id is string => typeof id === 'string' && id.length > 0)) return null;
        return [...listed];
    }
    const primary = readRestrictedCredentialRouteField(request, binding.session);
    if (typeof primary !== 'string' || primary.length === 0) return null;
    const sessionIds = [primary];
    for (const operand of binding.additionalSessions ?? []) {
        const nullable = typeof operand === 'object' && 'field' in operand;
        const value = readRestrictedCredentialRouteField(request, nullable ? operand.field : operand);
        if (nullable && value === null) continue;
        if (typeof value !== 'string' || value.length === 0) return null;
        sessionIds.push(value);
    }
    return sessionIds;
}

/**
 * A Runner credential is admitted on a route that declares how the request
 * names its Session and Machine, and only when those exact values are the ones
 * the credential was issued for. A route that declares no binding is not a
 * Runner surface and fails closed.
 */
function isEphemeralSessionRunnerRequestBound(request: AuthenticatedRouteRequest): boolean {
    const principal = request.sessionRuntimePrincipal;
    if (!principal || request.userId !== principal.accountId) return false;
    const binding = request.routeOptions?.config?.restrictedCredentialBinding;
    if (!binding || ("allowSessionRuntime" in binding && binding.allowSessionRuntime === false)) return false;
    if (binding.scope === "account") return true;
    if (binding.scope === 'session_managed_subtree') {
        return readRestrictedCredentialRouteField(request, binding.session) === principal.sessionId;
    }
    return isEphemeralSessionRunnerBoundToSessionTarget({
        principal,
        sessionIds: readRestrictedCredentialRouteSessionIds(request, binding),
        machine: binding.machine === undefined ? { declared: false }
            : { declared: true, value: readRestrictedCredentialRouteField(request, binding.machine), optional: binding.machineOptional === true },
    });
}

/**
 * The Runner binding rule for a Session-scoped target, shared by HTTP routes
 * and Session-socket events: every named Session is the credential's own, and
 * a declared Machine operand (absent only where optional) is its own Machine.
 */
export function isEphemeralSessionRunnerBoundToSessionTarget(params: Readonly<{
    principal: Pick<VerifiedEphemeralSessionRunnerPrincipal, 'sessionId' | 'machineId'>;
    sessionIds: readonly string[] | null;
    machine: Readonly<{ declared: false }> | Readonly<{ declared: true; value: unknown; optional: boolean }>;
}>): boolean {
    if (params.sessionIds === null || params.sessionIds.some(sessionId => sessionId !== params.principal.sessionId)) return false;
    if (!params.machine.declared) return true;
    if (params.machine.optional && (params.machine.value === undefined || params.machine.value === null)) return true;
    return params.machine.value === params.principal.machineId;
}

/** Restricted kinds never gain ordinary Home transport capabilities. */
export function isRestrictedAuthTokenKind(
    kind: unknown,
): boolean {
    switch (kind) {
        case "account":
        case "terminal":
            return false;
        case "api_token":
        case "account_directory":
        case "community_index_publisher":
        case "ephemeral_session_runner":
        default:
            return true;
    }
}

/**
 * A released pre-marker Home credential stays valid at the Home, so a route
 * family that opts out of it refuses it as a permission answer (clients retire
 * stored credentials only on 401). Its refusal names this cause, because only
 * signing in again fixes it.
 */
export function isLegacyHomeCredentialDeniedForRoute(
    request: AuthenticatedRouteRequest,
    allowLegacyHomeToken = request.routeOptions?.config?.allowLegacyHomeToken,
): boolean {
    return (request.authTokenKind === "account" || request.authTokenKind === "terminal")
        && request.authTokenLegacy === true
        && allowLegacyHomeToken === false;
}

/**
 * Restricted credentials are opt-in at the HTTP route boundary, and
 * Directory-only routes reject ordinary Home credentials. A verified external
 * Action execution has already reconstructed its exact current PAT principal;
 * the explicit domain handler therefore applies that PAT's normal authority
 * without a second route-local Action-id registry.
 */
export function isRestrictedAuthTokenDeniedForRoute(
    request: AuthenticatedRouteRequest,
): boolean {
    if (request.authTerminalCredential?.pendingManagedEnrollment) {
        const path = request.routeOptions?.url;
        return !(request.method === "GET" && (path === "/v1/features/authenticated" || path === "/v1/account/encryption/currentness")
            || request.method === "POST" && path === "/v1/machines");
    }
    const runRoute = readRestrictedMachineRunRoute(request);
    if (runRoute && readRecord(request.body)?.restrictedRunGrant !== undefined && request.authTokenKind !== "restricted_machine") {
        return true;
    }
    switch (request.authTokenKind) {
        case "account":
        case "terminal":
            return request.routeOptions?.config?.allowAccountDirectoryToken === true
                || isLegacyHomeCredentialDeniedForRoute(request);
        case "api_token":
            if (request.externalActionExecutionAuthorized === true) return false;
            if (request.apiTokenPrincipal?.grant.oauth !== undefined) {
                return request.routeOptions?.config?.allowOAuthMcpToken !== true;
            }
            if (resolveApiTokenSessionActionForRoute(request) !== undefined
                && request.routeOptions?.config?.restrictedCredentialBinding?.scope === "session") return false;
            if (request.routeOptions?.config?.allowApiToken !== true) return true;
            return request.apiTokenPrincipal !== undefined
                && isApiTokenGrantRestrictedV1(request.apiTokenPrincipal.grant)
                && request.routeOptions.config.allowScopedApiToken !== true;
        case "account_directory": {
            const admission = request.routeOptions?.config?.allowAccountDirectoryToken;
            return admission !== true && admission !== "alongsideHome";
        }
        case "community_index_publisher":
            return request.routeOptions?.config?.allowCommunityIndexPublisherToken !== true;
        case "restricted_machine": {
            const scope = request.authRestrictedMachine;
            if (!scope) return true;
            if (runRoute) return request.restrictedMachineRunAdmission?.route !== runRoute;
            if (request.method === "POST" && request.routeOptions?.url === HOME_BROKER_JOBS_PATH_V1
                && readRecord(readRecord(request.body)?.delivery)?.run !== undefined) {
                // The jobs route checks the held Run and the Broker verifies the exact signed delivery.
                return !resolveEnrolledRestrictedMachineScope(scope, request.authMachineId)?.managedEnrollment;
            }
            if (request.method === "GET") {
                const path = request.routeOptions?.url;
                // Before registration, the signed scope is present but its sign-in has no Machine binding.
                if (!resolveEnrolledRestrictedMachineScope(scope, request.authMachineId)) return true;
                // The detail route consults the committed placement inside its read snapshot.
                if (isRestrictedMachineSessionResumeRoute(request)) return false;
                return (path !== "/v1/machines/:id" && path !== "/v1/machines/:id/installation-data-key")
                    || readRecord(request.params)?.id !== scope.machineId;
            }
            const body = readRecord(request.body);
            if (request.method === "POST" && request.routeOptions?.url === EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HTTP_PATH_TEMPLATE_V1
                && readRecord(request.params)?.actionId === SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1) {
                if (!resolveEnrolledRestrictedMachineScope(scope, request.authMachineId)) return true;
                if (body?.kind === 'owned_handoff_finite_carrier') {
                    return body.targetMachineId !== scope.machineId || body.targetInstallationId !== scope.installationId;
                }
                if (body?.kind === 'handoff_finite_carrier') {
                    const binding = readRecord(readRecord(body.authorization)?.binding);
                    return binding?.machineId !== scope.machineId || binding?.installationId !== scope.installationId;
                }
                return true;
            }
            // It carries out the maintenance choices its custodian made for it, so it reads its own.
            if (request.method === "POST" && request.routeOptions?.url === getActionSpec(MACHINE_MAINTENANCE_GET_ACTION_ID_V1).serverTransport?.path) {
                return !resolveEnrolledRestrictedMachineScope(scope, request.authMachineId) || body?.machineId !== scope.machineId;
            }
            return request.routeOptions?.config?.allowRestrictedMachineRegistration !== true
                || request.method !== "POST" || !body || body.id !== scope.machineId || body.installationId !== scope.installationId;
        }
        case "ephemeral_session_runner":
            return !isEphemeralSessionRunnerRequestBound(request);
        default:
            return true;
    }
}
