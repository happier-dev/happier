import type { DeploymentTeamPickerAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { createHash } from 'node:crypto';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { defaultRepeatKeyExpiresAt, fetchRepeatKey, saveRepeatKey, deleteRepeatKeyExact } from '@/storage/queue/repeatKey';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { TeamCredentialPoolSourceEligibilityReader } from './poolSourceEligibility';
import { brokerFailureForBindingRejection } from './brokerBindingFailure';
import {
    PROVIDER_BROKER_ACTION_ROUTE_AUDIENCE_V3,
    ProviderBrokerActionOpenRequestV3Schema,
    ProviderBrokerActionAdmissionV3Schema,
    type ProviderBrokerActionOpenRequestV3,
    type ProviderBrokerActionOpenResponseV3,
    type ProviderBrokerActionAdmissionResponseV3,
    type SignedProviderBrokerActionRouteGrantV3,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { reportBrokerAdmissionFailure } from '@/app/providers/brokerRefusalDiagnostic';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { classifyMachineDaemonPresence, type MachineDaemonPresenceInventory } from '@/app/machines/machineDaemonPresence';
import { readProviderBrokerInitiatorEndpointInTx, admitProviderBrokerTopology } from '@/app/providers/brokerConsumerAdmission';
import { signProviderBrokerActionRouteGrantV3 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { admitTeamCredentialUsageInTx } from './teamCredentialUsageAdmission';
import { projectTeamCredentialUsageSourceMemberKey } from './sourceResolution';
import { admitTeamCredentialOperationBindingInTx, admittedDeploymentBrokerEntitlementKey } from './sessionBinding';
import { admitTeamCredentialActionDeclarationInTx, readTeamCredentialActionDeclaration } from './actionDeclarationAdmission';
import { readTeamCredentialBrokerPresenceDemand, resolveTeamCredentialBrokerPlacementInTx, readTeamCredentialBrokerPlacement, resolveTeamCredentialBrokerPlacementFingerprint } from './brokerPlacementResolver';

export type TeamCredentialActionBrokerOpenInput = Readonly<{
    actorAccountId: string;
    initiatorInstallation: Readonly<{ accountId: string; installationId: string }>;
    rootActionId: string;
    admittedReviewedChildActionId?: string;
    admittedInvokedActionId?: string;
    teamPicker?: DeploymentTeamPickerAdmissionV1['teamPicker'];
    /** Active admitted deployment verified by Home's signed execution owner (never observe roots). */
    acceptedDeployment?: Readonly<{ deploymentId: string; environmentId: string; reviewedChildRole?: string }>;
    authentication: SessionAccessAuthentication;
    request: ProviderBrokerActionOpenRequestV3;
    readCurrentPresence(input: Readonly<{ initiatorAccountId: string; initiatorMachineId: string;
        brokerAccountId: string; brokerMachineIds: readonly string[] }>): Promise<Readonly<{
            initiatorPresence: MachineDaemonPresenceInventory; brokerPresence: MachineDaemonPresenceInventory }>>;
    readPoolSourceEligibility?: TeamCredentialPoolSourceEligibilityReader;
    nowMs: number;
    grantId: string;
    signingKey: Readonly<{ keyId: string; secretKey: Uint8Array }>;
    signal?: AbortSignal;
}>;

/** One root may invoke several declared roles/purposes. The key identifies
 * that credential use; its value identifies the issued signed admission. */
function finiteActionAdmissionKey(input: Readonly<{
    accountId: string;
    resourceId: string;
    consumer: ProviderBrokerActionOpenRequestV3['consumer'];
}>): string {
    return `team-credential-action:${createHash('sha256').update(createCanonicalJsonSigningInput(input)).digest('hex')}`;
}

/** Admit the Team binding and declaration before resolving transport. */
export async function openTeamCredentialActionBroker(input: TeamCredentialActionBrokerOpenInput): Promise<ProviderBrokerActionOpenResponseV3> {
    const parsed = ProviderBrokerActionOpenRequestV3Schema.safeParse(input.request);
    if (!parsed.success) return { ok: false, reasonCode: 'invalid_request' };
    const request = parsed.data;
    input.signal?.throwIfAborted();
    // A shared controller runs its owning Account's declaration.
    const declarationHost = { accountId: input.initiatorInstallation.accountId,
        machineId: request.initiatorMachineId, machineInstallationId: input.initiatorInstallation.installationId };
    const declarationInput = {
        ...declarationHost, rootActionId: input.rootActionId, consumer: request.consumer,
        pluginVersion: request.consumer.pluginVersion,
        ...(input.admittedReviewedChildActionId ? { admittedReviewedChildActionId: input.admittedReviewedChildActionId } : {}),
        admittedInvokedActionId: input.admittedInvokedActionId,
        requireDeploymentObservation: input.acceptedDeployment?.reviewedChildRole === 'observe',
        teamPicker: input.teamPicker,
    };
    const admission = await inReadSnapshot(async tx => {
        const admitted = await admitTeamCredentialOperationBindingInTx(tx, {
            consumer: { kind: 'action_operation', resourceId: request.resourceId }, accountId: input.actorAccountId,
            slot: { kind: 'connected_service_purpose', purpose: request.consumer.purpose },
            deliveryMode: 'brokered', authentication: input.authentication,
            ...(input.acceptedDeployment ? { acceptedDeployment: input.acceptedDeployment } : {}),
        });
        if (!admitted.ok) return {
            ok: false as const, reasonCode: brokerFailureForBindingRejection(admitted.reason), refusalReason: admitted.reason,
        };

        if (input.teamPicker && admitted.resource.teamId !== input.teamPicker.teamId) {
            return { ok: false as const, reasonCode: 'resource_forbidden' as const };
        }
        const preparedDeclaration = await readTeamCredentialActionDeclaration({ ...declarationHost, consumer: request.consumer }, tx);
        const declaration = await admitTeamCredentialActionDeclarationInTx(tx, {
            ...declarationInput, source: admitted.sourceBinding, preparedDeclaration,
        });
        if (!declaration.ok) return { ok: false as const, reasonCode: declaration.reason };
        return { ok: true as const, resource: { id: admitted.binding.resourceId, ...admitted.resource }, source: admitted.sourceBinding };
    }, { signal: input.signal });
    if (!admission.ok) return reportBrokerAdmissionFailure('action_open', admission);
    const { resource: hint, source } = admission;

    const brokerMachineIds = await readTeamCredentialBrokerPresenceDemand({ resource: hint });
    let presence: Awaited<ReturnType<TeamCredentialActionBrokerOpenInput['readCurrentPresence']>>;
    try {
        presence = await input.readCurrentPresence({ initiatorAccountId: input.initiatorInstallation.accountId,
            initiatorMachineId: request.initiatorMachineId, brokerAccountId: hint.custodianAccountId, brokerMachineIds });
    } catch {
        input.signal?.throwIfAborted();
        return reportBrokerAdmissionFailure('action_open', { ok: false, reasonCode: 'broker_unavailable',
            refusalReason: 'presence_read_unavailable' });
    }
    let poolEligibility: (Awaited<ReturnType<TeamCredentialPoolSourceEligibilityReader>>
        & Readonly<{ source: TeamCredentialSourceBindingV1 }>) | null = null;
    const hintedPlacement = readTeamCredentialBrokerPlacement(hint);
    if (!hintedPlacement.ok) return reportBrokerAdmissionFailure('action_open', { ok: false, reasonCode: 'resource_unavailable',
        refusalReason: 'placement_invalid' });
    if (hintedPlacement.placement?.kind === 'machine_pool') {
        if (!input.readPoolSourceEligibility) return reportBrokerAdmissionFailure('action_open', { ok: false, reasonCode: 'broker_unavailable',
            refusalReason: 'pool_source_reader_unavailable' });
        const signal = input.signal ?? new AbortController().signal;
        const eligibility = await input.readPoolSourceEligibility({ custodianAccountId: hint.custodianAccountId,
            machineIds: brokerMachineIds, teamId: hint.teamId, resourceId: hint.id, resourceRevision: hint.revision,
            source, scope: 'action_purpose', purpose: request.consumer.purpose, signal }).catch(() => null);
        signal.throwIfAborted();
        if (!eligibility) return reportBrokerAdmissionFailure('action_open', { ok: false, reasonCode: 'broker_unavailable',
            refusalReason: 'pool_source_read_unavailable' });
        poolEligibility = { ...eligibility, source };
        if (poolEligibility.eligibleMachineIds.size === 0 && [...poolEligibility.reasons.values()]
            .includes(CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired)) {
            return { ok: false, reasonCode: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired };
        }
    }
    const preparedDeclaration = await readTeamCredentialActionDeclaration({ ...declarationHost, consumer: request.consumer });
    input.signal?.throwIfAborted();
    const result = await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.actorAccountId, hint.custodianAccountId, declarationHost.accountId],
            { includeSingleAccount: true, intent: 'serializing' });
        input.signal?.throwIfAborted();
        const admitted = await admitTeamCredentialOperationBindingInTx(tx, {
            consumer: { kind: 'action_operation', resourceId: request.resourceId }, accountId: input.actorAccountId,
            slot: { kind: 'connected_service_purpose', purpose: request.consumer.purpose },
            deliveryMode: 'brokered', authentication: input.authentication,
            ...(input.acceptedDeployment ? { acceptedDeployment: input.acceptedDeployment } : {}),
        });
        if (!admitted.ok) return { ok: false as const, reasonCode: brokerFailureForBindingRejection(admitted.reason),
            refusalReason: admitted.reason };
        const resource = { id: admitted.binding.resourceId, ...admitted.resource };
        if (input.teamPicker && resource.teamId !== input.teamPicker.teamId) {
            return { ok: false as const, reasonCode: 'resource_forbidden' as const };
        }
        if (resource.custodianAccountId !== hint.custodianAccountId) {
            return { ok: false as const, reasonCode: 'resource_unavailable' as const };
        }
        // Source availability was observed outside the transaction. Consume
        // that observation only for the same source and placement admitted here.
        if (poolEligibility && (!pluginJsonValuesEqual(admitted.sourceBinding, poolEligibility.source)
            || resolveTeamCredentialBrokerPlacementFingerprint(resource) !== resolveTeamCredentialBrokerPlacementFingerprint(hint))) {
            return { ok: false as const, reasonCode: 'resource_changed' as const };
        }
        const declaration = await admitTeamCredentialActionDeclarationInTx(tx, {
            ...declarationInput, source: admitted.sourceBinding, preparedDeclaration,
        });
        if (!declaration.ok) return { ok: false as const, reasonCode: declaration.reason };
        const initiator = await readProviderBrokerInitiatorEndpointInTx(tx, {
            accountId: input.actorAccountId, machineId: request.initiatorMachineId, sessionId: null });
        if (!initiator) return { ok: false as const, reasonCode: 'broker_unavailable' as const, refusalReason: 'initiator_endpoint_unavailable' };
        const initiatorPresence = classifyMachineDaemonPresence(presence.initiatorPresence, request.initiatorMachineId);
        if (initiatorPresence !== 'connected') return { ok: false as const, reasonCode: 'broker_unavailable' as const,
            refusalReason: initiatorPresence === 'unknown' ? 'initiator_presence_unavailable' : 'initiator_offline' };
        const placement = await resolveTeamCredentialBrokerPlacementInTx(tx, { resource,
            presence: presence.brokerPresence, requestKey: request.consumer.operationId,
            poolInitiator: { machineId: request.initiatorMachineId, endpointId: initiator.endpointId },
            requiredProtocolVersion: 3,
            ...(poolEligibility ? { poolSourceEligibility: poolEligibility } : {}),
        });
        if (!placement.ok) return { ok: false as const, reasonCode: placement.error,
            ...('refusalReason' in placement ? { refusalReason: placement.refusalReason } : {}) };
        const broker = placement.broker;
        const endpoint = broker?.endpointAuthority;
        if (!broker || !endpoint) return { ok: false as const, reasonCode: 'broker_unavailable' as const,
            refusalReason: broker ? 'target_endpoint_unavailable' : 'broker_selection_missing' };
        const topology = admitProviderBrokerTopology({ machineId: request.initiatorMachineId, endpointId: initiator.endpointId },
            { machineId: broker.machineId, endpointId: endpoint.endpointId });
        if (!topology.ok) return topology;
        const admissionKey = finiteActionAdmissionKey({ accountId: input.actorAccountId,
            resourceId: resource.id, consumer: request.consumer });
        // Opens already hold the Account publication lock. A live admission
        // cannot be replaced before the carrier consumes it.
        if (await fetchRepeatKey(tx, admissionKey, new Date(input.nowMs)) !== null) {
            return { ok: false as const, reasonCode: 'operation_not_current' as const };
        }
        if (!declaration.deploymentObservation) {
            const usage = await admitTeamCredentialUsageInTx(tx, {
                storageAccountId: input.actorAccountId,
                sessionId: null,
                turnId: null,
                observedAt: new Date(input.nowMs),
                // Each option field or page may use the same read Action within one Check.
                // Keep one live grant per consumer and meter each distinct input once.
                requestId: declaration.inspectOptionsRead ? `${admissionKey}:${request.inputDigest}` : admissionKey,
                modelId: null,
                usageRoute: 'brokered_action',
                authority: {
                    kind: 'teamCredentialAdmission',
                    requestingAccountId: input.actorAccountId,
                    resourceId: resource.id,
                    externalApiKeyId: null,
                    sourceCredentialId: projectTeamCredentialUsageSourceMemberKey(admitted.sourceBinding),
                    workerMachineId: request.initiatorMachineId,
                    brokerMachineId: broker.machineId,
                    deliveryMode: 'brokered',
                    executionRunId: null,
                },
            });
            if (!usage.ok) return { ok: false as const, reasonCode: usage.reasonCode,
                ...(usage.reasonCode === 'team_credential_usage_limit' ? { usageLimit: usage.usageLimit } : {}) };
            if (!usage.created) return { ok: false as const, reasonCode: 'operation_not_current' as const };
        }
        const authority = signProviderBrokerActionRouteGrantV3({ signingKey: input.signingKey, payload: {
            v: 3, grantId: input.grantId, aud: PROVIDER_BROKER_ACTION_ROUTE_AUDIENCE_V3,
            issuedAt: input.nowMs, expiresAt: input.nowMs + DIRECT_ROUTE_GRANT_TTL_MS.directTcpTunnel,
            teamId: resource.teamId, resourceId: resource.id, source: admitted.sourceBinding,
            consumer: request.consumer, inputDigest: request.inputDigest, declaration: declaration.declaration,
            initiator: { accountId: input.actorAccountId, machineId: request.initiatorMachineId, endpointId: initiator.endpointId },
            target: { custodianAccountId: resource.custodianAccountId, machineId: broker.machineId, endpointId: endpoint.endpointId },
        } });
        await saveRepeatKey(tx, admissionKey, input.grantId, new Date(authority.payload.expiresAt));
        if (input.acceptedDeployment && resource.teamId !== null && !declaration.deploymentObservation) {
            await saveRepeatKey(
                tx,
                admittedDeploymentBrokerEntitlementKey({
                    deploymentId: input.acceptedDeployment.deploymentId,
                    accountId: input.actorAccountId,
                    resourceId: resource.id,
                }),
                resource.teamId,
                defaultRepeatKeyExpiresAt(new Date(input.nowMs)),
            );
        }
        return { ok: true as const, authority, target: { custodianAccountId: resource.custodianAccountId,
            brokerMachineId: broker.machineId, endpointId: endpoint.endpointId, endpointRevision: endpoint.revision,
            endpoint: { endpointId: endpoint.endpointId, ...(endpoint.relayUrls ? { relayUrls: [...endpoint.relayUrls] } : {}),
                ...(endpoint.directAddresses ? { directAddresses: [...endpoint.directAddresses] } : {}) } } };
    });
    return result.ok ? result : reportBrokerAdmissionFailure('action_open', result);
}

/** Consume the admitted job once across carriers. Team entitlement was
 * decided at open; withdrawals apply to the next open, not this execution. */
export async function admitTeamCredentialActionBrokerRequest(input: Readonly<{
    authenticatedBrokerAccountId: string;
    request: unknown;
    verifyAuthority(authority: SignedProviderBrokerActionRouteGrantV3): boolean;
}>): Promise<ProviderBrokerActionAdmissionResponseV3> {
    const parsed = ProviderBrokerActionAdmissionV3Schema.safeParse(input.request);
    if (!parsed.success) return { ok: false, reasonCode: 'invalid_request' };
    const authority = parsed.data.authority;
    const grant = authority.payload;
    if (grant.target.custodianAccountId !== input.authenticatedBrokerAccountId
        || !input.verifyAuthority(authority)) return { ok: false, reasonCode: 'resource_forbidden' };
    const admissionKey = finiteActionAdmissionKey({ accountId: grant.initiator.accountId,
        resourceId: grant.resourceId, consumer: grant.consumer });
    const consumed = await inTx(tx => deleteRepeatKeyExact(tx, admissionKey, grant.grantId));
    return consumed ? { ok: true } : { ok: false, reasonCode: 'operation_not_current' };
}
