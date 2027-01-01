import { ActionExecuteFailureSchema, isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AccountRecipientEnvelopeUnavailableReasonSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ArtifactAccessErrorCodeV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ReviewCommentActionIdV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { bindHomeDomainActionHttpRequestV1, bindPublicProfilePreparedHttpRequestV1, homeDomainActionOutputSchemaV1, leveledSessionSettingsHttpProjectionForOutputSchemaV1, readHomeDomainActionErrorV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { ManagedIdentityProviderTestStartResultV1Schema } from '@happier-dev/protocol/identity/providers';
import { HomeApplicationOriginV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1 } from '@happier-dev/protocol/plugins/webhooks/endpointActionIdsV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalStaleFailureDetailsSchema } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { projectConfirmedHomeActionRefusal } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { ManagedControllerRequestFailureDetailsV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { MACHINE_PRESET_ARCHIVE_ACTION_ID_V1, MACHINE_PRESET_CREATE_ACTION_ID_V1, MACHINE_PRESET_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionIdsV1';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { AccountSettingsSavedSecretReferenceSchema, type AccountSettingsSavedSecretReference } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretVaultStoreContinuationV1Schema } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { SavedSecretResourceActionErrorV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { PluginSecretSourceFailureV1Schema } from '@happier-dev/protocol/plugins/contributions/public-types';
import { readMachineProvisionerOptionsRefusalV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { isPluginErrorData } from '@happier-dev/protocol/plugins/errors';
import {
    HomeGovernanceErrorCodeV1Schema,
    homeGovernanceErrorHttpStatusV1,
    type HomeGovernanceErrorCodeV1,
} from '@happier-dev/protocol/home/governance';
import {
    TeamCredentialErrorCodeV1Schema,
    TeamIdentityConnectionTestStartResultV1Schema,
    teamCredentialErrorHttpStatusV1,
    TeamErrorCodeV1Schema,
    type TeamGroupsListInputV1,
    TeamRefInputV1Schema,
    teamErrorHttpStatusV1,
} from '@happier-dev/protocol/teams';

import { withInstalledOAuthReturnScheme } from '@/auth/providers/withInstalledOAuthReturnScheme';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { readKnownServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { homeDomainFailureKindForHttpStatus, requestHomeDomain, type HomeDomainFailure, type HomeDomainResult } from './homeServerActionTransport';

/**
 * The UI's Home family port.
 *
 * The shared Action executor owns admission, settings, approval and output
 * validation. This dependency owns exactly one thing the executor cannot know:
 * which Home the intent belongs to. Binding the scope here — rather than reading
 * a focused Home when the request is finally issued — is what makes an
 * administration screen for Home A immune to the user focusing Home B while a
 * mutation is in flight.
 */
export type HomeDomainActionExecutor = NonNullable<ActionExecutorDeps['homeDomainAction']>;

/**
 * Maps the transport's typed failure onto the shared Action failure envelope.
 *
 * The Home's own code is carried through untouched when it sent one, so a
 * surface can explain the real refusal. Transport-owned failures keep their
 * shared Action meanings: unsupported is the standard Action refusal,
 * post-dispatch uncertainty is the canonical unprefixed `outcome_unknown`, and
 * failures proven not to have reached the Home retain the Home-unreachable code.
 */
export function homeDomainActionFailureFromDomainFailure(actionId: string, failure: HomeDomainFailure<string>): ActionExecuteFailure {
    const details = failure.httpStatus === undefined ? failure.details : {
        ...(typeof failure.details === 'object' && failure.details !== null ? failure.details : {}),
        httpStatus: failure.httpStatus,
    };
    const code = failure.code || (failure.kind === 'unsupported' ? 'unsupported_action'
        : failure.kind === 'outcome_unknown' ? 'outcome_unknown' : `home_${failure.kind}`);
    return {
        ok: false,
        errorCode: code,
        error: !failure.code && failure.kind === 'unsupported' ? `unsupported_action:${actionId}` : code,
        ...(details === undefined ? {} : { details }),
        ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
        ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
        ...(failure.failureCause === undefined ? {} : { failureCause: failure.failureCause }),
    };
}

const HOME_DOMAIN_FAILURE_KINDS = [
    'unreachable',
    'unauthorized',
    'forbidden',
    'unsupported',
    'invalid',
    'conflict',
    'unknown',
] as const satisfies readonly HomeDomainFailure['kind'][];

/** The value-free bindings a refused Saved Secret delete names, in either spelling of that refusal. */
export function readSavedSecretInUseReferences(code: string | null | undefined, details: unknown): readonly AccountSettingsSavedSecretReference[] | null {
    if ((code !== 'resource_in_use' && code !== 'in_use') || typeof details !== 'object' || details === null
        || !('references' in details) || !Array.isArray(details.references)) return null;
    const references = details.references.map(reference => AccountSettingsSavedSecretReferenceSchema.safeParse(reference));
    return references.flatMap(reference => reference.success ? [reference.data] : []);
}

export function classifyHomeGovernanceRefusal<TCode extends HomeGovernanceErrorCodeV1>(code: TCode): HomeDomainFailure<TCode> {
    return { kind: homeDomainFailureKindForHttpStatus(homeGovernanceErrorHttpStatusV1(code), code), retryable: false, code };
}

/**
 * Reads a Home failure back out of the shared Action envelope.
 *
 * The envelope carries one code, so this is the exact inverse of the encoding
 * above and lives beside it: one module knows how a Home refusal is written into
 * an Action failure and how it is read back, rather than two that can drift.
 *
 * Transport retryability is re-derived from its code. A canonical domain error
 * may additionally carry schema-validated retryability and recovery details.
 */
export function homeDomainFailureFromActionFailure(
    failure: Readonly<{ errorCode?: string | undefined; details?: unknown }
        & Pick<ActionExecuteFailure, 'requestId' | 'effectAttempted' | 'failureCause'>>,
    actionId?: ActionId,
): HomeDomainFailure<string> {
    const code = failure.errorCode ?? '';
    const evidence = {
        ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
        ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
        ...(failure.failureCause === undefined ? {} : { failureCause: failure.failureCause }),
    };

    if (actionId === 'home.mtls.test' && code === 'home_unreachable') {
        const details = failure.details;
        if (typeof details === 'object' && details !== null && 'gatewayUrl' in details) {
            const gateway = HomeApplicationOriginV1Schema.safeParse(details.gatewayUrl);
            if (gateway.success && gateway.data.startsWith('https://')) {
                return { kind: 'unreachable', retryable: false, code: null, details: { gatewayUrl: gateway.data }, ...evidence };
            }
        }
    }

    // Consent ended before dispatch. Preserve its exact Action disposition as
    // a refusal rather than describing it as an unknown Home/network failure.
    if (isActionApprovalDeclinedErrorCode(code)) {
        return Object.freeze({ kind: 'forbidden' as const, retryable: false, code, ...evidence });
    }
    if (code === 'approval_stale') {
        const details = ApprovalStaleFailureDetailsSchema.safeParse(failure.details);
        return Object.freeze({ kind: 'forbidden' as const, retryable: false, code, ...evidence,
            ...(details.success ? { details: details.data } : {}) });
    }
    // The shared Action executor emits this only after its mutation dependency
    // was dispatched and the result could not be confirmed. Preserve that
    // uncertainty: presenting it as a definite offline refusal invites a
    // second, non-idempotent mutation.
    const storedVaultSource = actionId === 'secrets.create' ? SavedSecretVaultStoreContinuationV1Schema.safeParse(failure.details) : null;
    if (code === 'recipient_key_unavailable' && typeof failure.details === 'object'
        && failure.details !== null && 'reason' in failure.details) {
        const { reason } = failure.details;
        const source = actionId === 'secrets.create' && 'storedSource' in failure.details
            ? SavedSecretVaultStoreContinuationV1Schema.safeParse({ storedSource: failure.details.storedSource })
            : null;
        if (reason === 'update_required' || AccountRecipientEnvelopeUnavailableReasonSchema.safeParse(reason).success) {
            return { kind: 'unknown', retryable: false, code, ...evidence,
                details: { ...(source?.success ? source.data : {}), reason } };
        }
    }
    if (code === 'outcome_unknown') {
        return Object.freeze({ kind: 'outcome_unknown' as const, retryable: false, code, ...evidence,
            ...(storedVaultSource?.success ? { details: storedVaultSource.data } : {}) });
    }
    const rawDetails = failure.details;
    const hasHttpDetails = typeof rawDetails === 'object' && rawDetails !== null && 'httpStatus' in rawDetails;
    const cause = failure.failureCause;
    // Artifact reads can carry the Home's classified refusal in their Action cause.
    const status = hasHttpDetails ? rawDetails.httpStatus
        : cause?.phase === 'home.database.transaction' && cause.errorCode === code ? cause.httpStatus : undefined;
    const httpStatus = typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
    const domainDetails = httpStatus === undefined || !hasHttpDetails ? rawDetails : (() => {
        const { httpStatus: _httpStatus, ...domain } = rawDetails;
        return domain;
    })();
    const parsedDetails = readHomeDomainActionErrorV1(domainDetails)
        ?? (code === 'broker_operation_unavailable'
            ? readHomeDomainActionErrorV1({ error: code, details: domainDetails }) : null);
    const externalDetails = ExternalActionHttpErrorSchema.safeParse(domainDetails);
    const controllerDetails = ManagedControllerRequestFailureDetailsV1Schema.safeParse(domainDetails);
    const availability = code === 'target_unavailable' ? MachineAvailabilityDiagnosticV1Schema.safeParse(domainDetails) : null;
    const sourceFailure = actionId?.startsWith('secrets.') && typeof domainDetails === 'object' && domainDetails !== null && 'repair' in domainDetails
        ? PluginSecretSourceFailureV1Schema.safeParse({ ok: false, code, repair: domainDetails.repair }) : null;
    const inUseReferences = readSavedSecretInUseReferences(code, domainDetails);
    const presetArchiveShare = code === 'share_record_unavailable' && actionId === MACHINE_PRESET_ARCHIVE_ACTION_ID_V1
        && typeof domainDetails === 'object' && domainDetails !== null && 'actionId' in domainDetails && domainDetails.actionId === actionId
        && 'resourceId' in domainDetails && typeof domainDetails.resourceId === 'string'
        ? { actionId, resourceId: domainDetails.resourceId } : undefined;
    const presetSaveRefusal = (actionId === MACHINE_PRESET_CREATE_ACTION_ID_V1 || actionId === MACHINE_PRESET_UPDATE_ACTION_ID_V1)
        && isPluginErrorData(domainDetails) && domainDetails.code === code && 'details' in domainDetails
        ? readMachineProvisionerOptionsRefusalV1(code, domainDetails.details) : undefined;
    const details = presetSaveRefusal ? { name: 'PluginError', code, details: presetSaveRefusal }
        : presetArchiveShare ?? (storedVaultSource?.success ? storedVaultSource.data : parsedDetails?.code === code ? parsedDetails.details
        : externalDetails.success && 'code' in externalDetails.data && externalDetails.data.code === code
            ? externalDetails.data : controllerDetails.success ? controllerDetails.data : availability?.success ? availability.data
                : sourceFailure?.success ? { repair: sourceFailure.data.repair } : inUseReferences ? { references: inUseReferences } : undefined);
    const withDetails = (value: HomeDomainFailure<string>): HomeDomainFailure<string> => Object.freeze({
        ...value,
        ...evidence,
        ...(details === undefined ? {} : { details }),
        ...(httpStatus === undefined ? {} : { httpStatus }),
        ...(httpStatus !== undefined && (httpStatus >= 500 || httpStatus === 408 || httpStatus === 429) ? { retryable: true } : {}),
    });
    if (code === 'unsupported_action' || code.startsWith('unsupported_action:')) {
        return withDetails({ kind: 'unsupported' as const, retryable: false, code: null });
    }
    const transportKind = HOME_DOMAIN_FAILURE_KINDS.find((kind) => code === `home_${kind}`);
    // The Home's typed `home_forbidden` overlaps the synthesized transport spelling.
    // Validated wire details identify the Home's own refusal.
    if (transportKind && parsedDetails?.code !== code) {
        return withDetails({
            kind: transportKind,
            retryable: transportKind === 'unreachable' || transportKind === 'unknown',
            code: null,
        });
    }
    const credential = TeamCredentialErrorCodeV1Schema.safeParse(code);
    // Discovery's per-Team error has no failed HTTP response. Its original
    // Action family supplies the same retry semantics as the single-Team route;
    // shared code names in ordinary Team operations retain their own policy.
    const credentialRetryable = actionId?.startsWith('teams.credentials.') === true
        && credential.success && teamCredentialErrorHttpStatusV1(credential.data) >= 500;
    const team = TeamErrorCodeV1Schema.safeParse(code);
    if (team.success) {
        return withDetails({
            kind: homeDomainFailureKindForHttpStatus(teamErrorHttpStatusV1(team.data), team.data),
            retryable: credentialRetryable,
            code: team.data,
        });
    }
    if (credential.success) {
        return withDetails({
            kind: homeDomainFailureKindForHttpStatus(teamCredentialErrorHttpStatusV1(credential.data), credential.data),
            retryable: credentialRetryable,
            code: credential.data,
        });
    }
    const parsed = HomeGovernanceErrorCodeV1Schema.safeParse(code);
    if (parsed.success) {
        // The Home named this refusal, so it is the Home's answer and stands.
        return withDetails(classifyHomeGovernanceRefusal(parsed.data));
    }
    const savedSecret = SavedSecretResourceActionErrorV1Schema.safeParse(details);
    if (savedSecret.success && savedSecret.data.error === code
        && (code === 'backup_rekey_required' || code === 'settings_conflict' || code === 'references_conflict' && httpStatus === 409)) {
        // Resource replacement recovery, Settings CAS and reference census refusals
        // retain the Home owner's classification through the Action envelope.
        return withDetails({ kind: 'conflict', retryable: false, code });
    }
    if (parsedDetails?.code === code) {
        const retryable = typeof parsedDetails.details === 'object'
            && parsedDetails.details !== null
            && 'retryable' in parsedDetails.details
            && parsedDetails.details.retryable === true;
        return withDetails({
            kind: httpStatus === undefined ? 'unknown' : homeDomainFailureKindForHttpStatus(httpStatus, code),
            retryable,
            code: parsedDetails.code,
            details: parsedDetails.details,
        });
    }
    // The Review comments adapter and Artifact header reader carry their HTTP
    // answers even when there is no corresponding Home-domain details schema.
    if (hasHttpDetails && httpStatus !== undefined &&
        (ReviewCommentActionIdV1Schema.safeParse(actionId).success || ArtifactAccessErrorCodeV1Schema.safeParse(code).success)) {
        return withDetails({ kind: homeDomainFailureKindForHttpStatus(httpStatus, code), retryable: false, code: code || null });
    }
    // An Action refused before the Home was asked — an unknown id, a disabled
    // surface, a policy denial. None of them is a Home outcome. Retain its
    // existing Action code rather than inventing a Home/network refusal.
    return withDetails({ kind: 'unknown' as const, retryable: false, code: code || null });
}

/**
 * Projects one decoded Home-family failure for clients whose public result uses
 * a single code instead of the richer transport union.
 *
 * Domain refusals retain the Home's own code. Transport outcomes use the same
 * stable codes the Action envelope carried, so a post-dispatch response loss
 * can never collapse into an ordinary `action_failed` result at a managed
 * administration client.
 */
export function homeDomainFailureCode(failure: HomeDomainFailure<string>): string {
    if (failure.code) return failure.code;
    if (failure.kind === 'outcome_unknown') return 'outcome_unknown';
    if (failure.kind === 'unsupported') return 'unsupported_action';
    return `home_${failure.kind}`;
}

export function createHomeDomainActionExecutorForScope(
    scope: ServerAccountScope,
    errorSchema?: Readonly<{
        safeParse: (value: unknown) => { success: true; data: string } | { success: false };
    }>,
    readCurrentness?: () => boolean,
    requestAuthority?: Parameters<typeof requestHomeDomain>[0]['requestAuthority'],
): HomeDomainActionExecutor {
    return async ({ actionId, input, preparedRequest, context, signal }) => {
        const spec = getActionSpec(actionId);
        const request = preparedRequest ? bindPublicProfilePreparedHttpRequestV1(actionId, preparedRequest)
            : bindHomeDomainActionHttpRequestV1(actionId, input);
        // A snapshot's demand can end while Account settings/approval admit the
        // read. Recheck its owner immediately before issuing the transport.
        if (readCurrentness?.() === false) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        const retiredSessionId = actionId === 'session.delete' && typeof input === 'object' && input !== null
            && 'sessionId' in input && typeof input.sessionId === 'string' ? input.sessionId : null;
        const features = (actionId === 'teams.get' || actionId === 'teams.groups.list')
            && context?.surface === 'ui' && context.authority === 'present_user' && !preparedRequest
            ? readKnownServerFeaturesSnapshot({ serverId: scope.serverId }) : null;
        const teams = features?.status === 'ready' ? features.features.capabilities.teams : undefined;
        let batchableTeamRead: Parameters<typeof requestHomeDomain>[0]['batchableTeamRead'];
        if (actionId === 'teams.get' && teams?.summariesReadBatchVersion === 1) {
            const teamRef = TeamRefInputV1Schema.safeParse(input);
            if (teamRef.success) batchableTeamRead = { kind: 'summary', teamId: teamRef.data.teamId };
        }
        if (actionId === 'teams.groups.list' && teams?.groupsListBatchVersion === 1) {
            // HTTP binding already parsed this Action's exact wire schema.
            batchableTeamRead = { kind: 'groups', query: request.body as TeamGroupsListInputV1 };
        }
        const outputSchema = homeDomainActionOutputSchemaV1(actionId, preparedRequest);
        const accept = leveledSessionSettingsHttpProjectionForOutputSchemaV1(outputSchema);
        const path = context?.surface === 'ui' && context.authority === 'present_user'
            && (outputSchema === TeamIdentityConnectionTestStartResultV1Schema
                || outputSchema === ManagedIdentityProviderTestStartResultV1Schema)
            ? await withInstalledOAuthReturnScheme(request.path, { serverId: scope.serverId })
            : request.path;
        const result = await requestHomeDomain<unknown, string>({
            scope,
            method: request.method,
            path,
            input: request.body,
            schema: outputSchema,
            ...(accept ? { preference: { headerName: 'Accept', headerValue: accept } } : {}),
            ...(requestAuthority ? { requestAuthority } : {}),
            effect: spec.sideEffectClass === 'read' ? 'read' : 'write',
            ...(actionId === 'home.mtls.test' ? { certificateEvidence: true as const } : {}),
            ...(batchableTeamRead ? { batchableTeamRead } : {}),
            // The host-stamped caller authority travels to the Home, as on every other Account transport.
            ...(context?.authority === 'account_automation' ? { authorityCeiling: 'account_automation' as const } : {}),
            ...(actionId === PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1
                ? { errorSchema: ActionExecuteFailureSchema.shape.errorCode } : errorSchema ? { errorSchema } : {}),
            ...(signal ? { signal } : {}),
            ...(retiredSessionId ? { projectCurrentAccountResult: (settled: HomeDomainResult<unknown, string>) => {
                if (settled.ok || settled.failure.code === 'session_absent') {
                    getSyncSingleton().retireLocalSession(retiredSessionId, scope.serverId, { accountScope: scope, authoritativeDeletion: settled.ok });
                }
            } } : {}),
        });
        if (result.ok) return result.value;
        const failure = homeDomainActionFailureFromDomainFailure(actionId, result.failure);
        return spec.sideEffectClass === 'read' || result.failure.httpStatus === undefined ? failure
            : projectConfirmedHomeActionRefusal(failure, result.failure.httpStatus);
    };
}
