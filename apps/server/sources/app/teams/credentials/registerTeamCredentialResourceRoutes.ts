import { TeamCredentialErrorCodeV1Schema, teamCredentialErrorHttpStatusV1, TeamCredentialResourceAudienceGrantV1Schema, TeamCredentialResourceAudienceInputV1Schema, TeamCredentialResourceCreateInputV1Schema, TeamCredentialResourceDeleteInputV1Schema, TeamCredentialResourceErrorV1Schema, TeamCredentialResourceMemberGrantV1Schema, TeamCredentialResourcePageV1Schema, TeamCredentialResourceEntitledPageV1Schema, TeamCredentialResourceGetInputV1Schema, TeamCredentialResourceReadInputV1Schema, TeamCredentialResourceListInputV1Schema, TeamCredentialResourceSummaryV1Schema, TeamCredentialResourceMutationResultV1Schema, TeamCredentialResourceUpdateInputV1Schema, TeamCredentialResourceActivityReadInputV1Schema, TeamCredentialResourceActivityPageV1Schema, TeamCredentialRequestPolicySupportInputV1Schema, TeamCredentialRequestPolicySupportOutputV1Schema, TeamCredentialSessionUsePolicyV1Schema, type TeamCredentialErrorCodeV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialTestActionInputV1Schema, TeamCredentialTestActionOutputV1Schema, TeamCredentialPreparationOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialSourceCandidateListInputV1Schema, TeamCredentialSourceCandidateListOutputV1Schema, TeamCredentialSourceResourceListInputV1Schema, TeamCredentialSourceResourceListOutputV1Schema, TeamCredentialSourceResourceAdministrationV1Schema, TeamCredentialUsageLimitDeleteInputV1Schema, TeamCredentialUsageLimitListInputV1Schema, TeamCredentialUsageLimitListOutputV1Schema, TeamCredentialUsageLimitUpsertInputV1Schema, TeamCredentialUsageLimitUpsertOutputV1Schema, TeamCredentialUsageQueryInputV1Schema, TeamCredentialUsageQueryResultV1Schema, TeamCredentialExternalApiKeyCreateInputV1Schema, TeamCredentialExternalApiKeyAuthorizeInputV1Schema, TeamCredentialExternalApiKeyAuthorizeOutputV1Schema, TeamCredentialExternalApiKeyCreateOutputV1Schema, TeamCredentialExternalApiKeyListInputV1Schema, TeamCredentialExternalApiKeyListOutputV1Schema, TeamCredentialExternalApiKeyRevokeInputV1Schema, TeamCredentialExternalApiKeyRevokeOutputV1Schema, TeamCredentialExternalApiKeyRevokeAllInputV1Schema, TeamCredentialExternalApiKeyRevokeAllOutputV1Schema } from '@happier-dev/protocol/teams';
import { readTeamCredentialActionDeclaration } from './actionDeclarationAdmission';
import { RunnerBrokerReadinessRequestV1Schema } from '@happier-dev/protocol/ephemeralRunner/brokerReadinessRequestV1';
import { RunnerBrokerReadinessResponseV1Schema } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { TeamCredentialDirectMaterialRouteParamsV1Schema, TeamCredentialDirectMaterialReadQueryV1Schema, TeamCredentialDirectMaterialMineResponseV1Schema, TeamCredentialDirectMaterialOpenRequestV1Schema, TeamCredentialDirectMaterialPreparationResponseV1Schema, TeamCredentialDirectMaterialUpsertRequestV1Schema, TeamCredentialDirectMaterialUpsertResponseV1Schema, TeamCredentialDirectMaterialWithdrawRequestV1Schema, TeamCredentialDirectMaterialWithdrawResponseV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TeamCredentialNativeBindingReadRequestV1Schema, TeamCredentialNativeBindingReadResponseV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { readManagedNativeCredentialBindingForGuestInTx } from '@/app/machines/managed/credentialDeliveryAdmission';
import { TeamCredentialDirectMaterialCensusOutputV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialCensusV1';
import { PROVIDER_BROKER_READINESS_AUTHORIZE_HTTP_PATH_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { resolveTeamCredentialExternalApiAvailability } from '@happier-dev/protocol/features/payload/capabilities/teamCredentialCapabilities';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { parseProviderContributionIdentityV1 } from "@happier-dev/protocol/providers/contribution-identity";
import { DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderTeamCredentialResourceTestCandidateResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { z } from "zod/mini";
import { logger } from "@/utils/logging/log";
import type { Fastify } from "@/app/api/types";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { AccountRouteAuthenticationForbiddenResponseSchema } from "@/app/api/utils/enableAuthentication";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { db } from "@/storage/db";
import { createServerFeatureGatedRouteApp } from "@/app/features/catalog/serverFeatureGate";
import { readHomeEffectiveEnv, resolveServerFeaturesForGating } from "@/app/features/catalog/serverFeatureGate";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { readTeamOperationAuthenticationFromRequest } from "../actorContext";
import { readTeamCredentialCustodianResourcePageInTx } from './resourceCustodianRead';
import { publishTeamCredentialMaterialChangedInTx } from "../teamChanges";
import { classifyMachineDaemonPresence, getMachineDaemonPresenceInventory, type MachineDaemonPresenceInventory } from "@/app/machines/machineDaemonPresence";
import {
    getMachinePoolCandidateSnapshot,
    getMachinePoolCandidateSnapshots,
    type MachinePoolCandidateSnapshot,
} from "@/app/machines/pools/machinePoolService";
import { createTeamCredentialResourceInTx } from "./resourceCreate";
import { listTeamCredentialSourceCandidatesInTx } from "./resourceSourceCandidates";
import { deleteTeamCredentialResourceInTx } from "./resourceDelete";
import { setTeamCredentialAudienceInTx } from "./resourceAudience";
import { updateTeamCredentialResourceInTx } from "./resourceUpdate";
import { readTeamCredentialActivityInTx } from "./resourceActivity";
import { deleteTeamCredentialUsageLimitInTx, listTeamCredentialUsageLimitsInTx, upsertTeamCredentialUsageLimitInTx } from "./resourceLimits";
import { queryTeamCredentialUsage } from "./resourceUsage";
import {
    createTeamCredentialExternalApiKeyInTx,
    authorizeTeamCredentialExternalApiKeyInTx,
    listTeamCredentialExternalApiKeysInTx,
    revokeAllTeamCredentialExternalApiKeysInTx,
    revokeTeamCredentialExternalApiKeyInTx,
} from "./externalApiKey";
import { authorizeRunnerBrokerReadiness } from "./runnerBrokerReadinessAuthorization";
import { registerTeamCredentialProviderBrokerRoutes } from "./providerBrokerRoutes";
import { projectTeamCredentialCatalogModels } from './catalogModels';
import { isTeamCredentialModelAllowed } from './providerModelProjection';
import { readTeamCredentialBrokerPlacement, readTeamCredentialBrokerPresenceDemand } from './brokerPlacementResolver';
import { classifyTeamCredentialBrokerMachineEligibility } from './brokerMachineEligibility';
import { projectTeamCredentialResourceDisplayNameForRecipient } from './privateLabels';
import { readTeamCredentialAllowedRoutes, readTeamCredentialDeliveryConfiguration } from './resourceDeliveryRead';
import {
    resolveTeamCredentialResourceSourcesInTx,
    type TeamCredentialResourceSourceResolution,
} from './resourceSourceResolver';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { projectSourceAuthenticationReadiness } from './sourceReadiness';
import { projectMachinePoolPrivateLabelForRecipient } from '@/app/machines/pools/privateLabels';
import { projectTeamCredentialCatalogBrokerReadiness, projectTeamCredentialBrokerSourceRefusal,
    readTeamCredentialBrokerReadiness, readTeamCredentialBrokerSourceEligibility, type TeamCredentialBrokerEligibility } from './brokerReadiness';
import {
    prepareTeamCredentialRecipientMaterialInTx,
    readTeamCredentialDirectMaterialCensusInTx,
    readTeamCredentialPreparationInTx,
    readCurrentTeamCredentialRecipientMaterialInTx,
    upsertTeamCredentialRecipientMaterialsBatchInTx,
    withdrawTeamCredentialRecipientMaterialInTx,
} from "./recipientMaterial";
import {
    projectTeamCredentialResourceSummaryInTx,
    projectTeamCredentialBrokerPresentationInTx,
    readTeamCredentialCatalogInTx,
    readTeamCredentialDiscoveryInTx,
    readTeamCredentialResourceAdministrationInTx,
    readTeamCredentialResourcePageInTx,
    readTeamCredentialSourceResourceAdministrationInTx,
} from "./resourceRead";
import {
    authorizeTeamCredentialResourceTestInTx,
    resolveAuthorizedTeamCredentialResourceTestPlacementInTx,
    selectAuthorizedTeamCredentialResourceTestBrokerInTx,
} from "./resourceTest";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { createExecutionRunBrokerCurrentnessResolver } from "./executionRunBrokerAuthorityResolver";
import {
    prepareTeamCredentialRequestPolicySupportInTx,
    readTeamCredentialBrokerRefusalReason,
    resolveTeamCredentialRequestPolicySupport,
    type TeamCredentialRequestPolicySupportEvidence,
} from "./resourceRequestPolicySupport";

const errors = { 400: TeamCredentialResourceErrorV1Schema,
    403: z.union([TeamCredentialResourceErrorV1Schema, AccountRouteAuthenticationForbiddenResponseSchema]),
    404: TeamCredentialResourceErrorV1Schema, 409: TeamCredentialResourceErrorV1Schema,
    503: TeamCredentialResourceErrorV1Schema } as const;
type ErrorReply = Readonly<{
    code: (status: 400 | 403 | 404 | 409 | 503) => {
        send: (body: Readonly<{ error: TeamCredentialErrorCodeV1; message?: string }>) => void;
    };
}>;
/**
 * The status is decided by the protocol's own mapper rather than repeated here,
 * so a client that reads the vocabulary back cannot disagree with the route that
 * sent it. An unrecognized string keeps the previous default instead of becoming
 * a 500.
 */
function fail(reply: ErrorReply, error: TeamCredentialErrorCodeV1, message?: string): void {
    const parsed = TeamCredentialErrorCodeV1Schema.parse(error);
    const status = teamCredentialErrorHttpStatusV1(parsed);
    reply.code(status).send({ error, ...(message === undefined ? {} : { message }) });
}

class TeamCredentialCreateProjectionFailure extends Error {
    constructor(readonly code: 'resource_corrupt' | 'resource_not_found') {
        super(code);
    }
}

type TeamCredentialResourceSummary = z.infer<typeof TeamCredentialResourceSummaryV1Schema>;
type BrokerPresentation = TeamCredentialResourceSummary['brokerPresentation'];
type BrokerPoolAvailability = Pick<BrokerPresentation['eligiblePools'][number], 'availability' | 'availableMachineCount' | 'reason'>;

function projectTeamCredentialBrokerTargets(
    targets: readonly BrokerPresentation['eligibleTargets'][number][],
    presence: MachineDaemonPresenceInventory,
): BrokerPresentation['eligibleTargets'] {
    return targets.map(({ machineId, displayName, availability }) => {
        const target = { machineId, displayName };
        if (availability === 'update_required') return { ...target, availability };
        switch (classifyMachineDaemonPresence(presence, machineId)) {
            case 'connected': return { ...target, availability: 'available' };
            case 'disconnected': return { ...target, availability: 'offline' };
            case 'unknown': return { ...target, availability: 'not_verified', reason: 'broker_presence_unknown' };
        }
    });
}
type TeamCredentialResourceTestCandidate = z.infer<typeof DaemonProviderTeamCredentialResourceTestCandidateResponseV1Schema>
    | Readonly<{ status: 'unavailable'; reason: 'response_invalid' }>;

async function readTeamCredentialProviderConnectionPresentation(
    app: Fastify,
    input: Readonly<{
        custodianAccountId: string;
        machineId: string;
        source: Extract<NonNullable<TeamCredentialResourceSummary['source']>, { kind: 'provider_connection' }>;
    }>,
) {
    const rpc = await app.forwardRpcForUser({
        userId: input.custodianAccountId,
        method: `${input.machineId}:${RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE}`,
        params: { machineId: input.machineId, connectionId: input.source.connectionId },
    });
    if (!rpc.ok) return { status: 'unknown' } as const;
    const parsed = DaemonProviderConnectionsDescribeResponseV1Schema.safeParse(rpc.result);
    if (!parsed.success || parsed.data.status !== 'success') return { status: 'unknown' } as const;
    const connection = parsed.data.connections.find(candidate => candidate.connectionId === input.source.connectionId);
    if (!connection) return { status: 'changed' } as const;
    const offer = connection.teamCredentialSourceOffer;
    if (offer === null
        || offer.connectionId !== input.source.connectionId
        || offer.connectionSecurityFingerprint !== input.source.connectionSecurityFingerprint
        || offer.credentialSlotId !== input.source.credentialSlotId) {
        return { status: 'changed' } as const;
    }
    const contribution = parseProviderContributionIdentityV1(connection.contributionKey);
    if (contribution === null) return { status: 'unknown' } as const;
    return {
        status: 'current',
        sourcePresentation: {
            kind: 'provider' as const,
            provider: { identity: contribution.identity, definitionRevision: 1 as const },
        },
    } as const;
}

async function readTeamCredentialResourceCandidates(
    app: Fastify,
    input: Readonly<{
        custodianAccountId: string;
        machineIds: readonly string[];
        teamId: string;
        resourceId: string;
        resourceRevision: number;
        source: NonNullable<TeamCredentialResourceSummary['source']>;
        currentOnly: boolean;
    }>,
): Promise<readonly Readonly<{ machineId: string; candidate: TeamCredentialResourceTestCandidate | null }>[]> {
    return await Promise.all(input.machineIds.map(async machineId => {
        const rpc = await app.forwardRpcForUser({
            userId: input.custodianAccountId,
            method: `${machineId}:${RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_RESOURCE_TEST_CANDIDATE}`,
            params: {
                machineId,
                teamId: input.teamId,
                resourceId: input.resourceId,
                expectedResourceRevision: input.resourceRevision,
                source: input.source,
                ...(input.currentOnly ? { refreshPolicy: 'current_only' as const } : {}),
            },
        });
        if (!rpc.ok) return { machineId, candidate: null };
        const parsed = DaemonProviderTeamCredentialResourceTestCandidateResponseV1Schema.safeParse(rpc.result);
        // Preserve the Home's content-free parse observation without echoing broker payloads.
        return { machineId, candidate: parsed.success ? parsed.data : { status: 'unavailable', reason: 'response_invalid' } as const };
    }));
}

async function projectMissingTeamCredentialReadinessSourcesInTx(
    tx: Tx,
    missingForProjection: readonly TeamCredentialResourceSummary[],
): Promise<Map<string, TeamCredentialResourceSummary>> {
    const projectedMissingById = new Map<string, TeamCredentialResourceSummary>();
    const resourceIds = [...new Set(missingForProjection.map(resource => resource.id))];
    if (resourceIds.length === 0) return projectedMissingById;

    const rows: Array<{
        id: string;
        teamId: string;
        custodianAccountId: string;
        displayName: string;
        enabled: boolean;
        revision: number;
        disclosureCeiling: string;
        sessionUsePolicy: string;
        sourceBindingJson: string;
        requestPolicyJson: string | null;
        brokerMachineId: string | null;
        brokerPoolId: string | null;
        allMembersDeliveryMode: string | null;
    }> = [];
    for (const chunk of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1 })) {
        rows.push(...await tx.teamCredentialResource.findMany({
            where: { id: { in: [...chunk] } },
            select: {
                id: true,
                teamId: true,
                custodianAccountId: true,
                displayName: true,
                enabled: true,
                revision: true,
                disclosureCeiling: true,
                sessionUsePolicy: true,
                sourceBindingJson: true,
                requestPolicyJson: true,
                brokerMachineId: true,
                brokerPoolId: true,
                allMembersDeliveryMode: true,
            },
        }));
    }
    if (rows.length === 0) return projectedMissingById;

    const rowById = new Map(rows.map(row => [row.id, row]));
    const foundResourceIds = rows.map(row => row.id);
    const custodianAccountIds = [...new Set(rows.map(row => row.custodianAccountId))];

    const [groupGrantsRows, memberGrantsRows, machines, pools] = await Promise.all([
        (async () => {
            const out: Array<{ resourceId: string; teamGroupId: string; deliveryMode: string }> = [];
            for (const chunk of portableQueryChunks({ values: foundResourceIds, bindingsPerValue: 1 })) {
                out.push(...await tx.teamCredentialGroupGrant.findMany({
                    where: { resourceId: { in: [...chunk] } },
                    select: { resourceId: true, teamGroupId: true, deliveryMode: true },
                    orderBy: { teamGroupId: "asc" },
                }));
            }
            return out;
        })(),
        (async () => {
            const out: Array<{ resourceId: string; teamMembershipId: string; deliveryMode: string }> = [];
            for (const chunk of portableQueryChunks({ values: foundResourceIds, bindingsPerValue: 1 })) {
                out.push(...await tx.teamCredentialMemberGrant.findMany({
                    where: { resourceId: { in: [...chunk] } },
                    select: { resourceId: true, teamMembershipId: true, deliveryMode: true },
                    orderBy: { teamMembershipId: "asc" },
                }));
            }
            return out;
        })(),
        (async () => {
            const out: Array<{
                id: string;
                accountId: string;
                kind: "personal" | "managed";
                revokedAt: Date | null;
                replacedByMachineId: string | null;
                operationProtocolCapabilities: unknown;
                operationProtocolCapabilitiesRevision: number | null;
            }> = [];
            for (const chunk of portableQueryChunks({ values: custodianAccountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                out.push(...await tx.machine.findMany({
                    where: { accountId: { in: [...chunk] }, revokedAt: null, replacedByMachineId: null },
                    select: {
                        id: true,
                        accountId: true,
                        kind: true,
                        revokedAt: true,
                        replacedByMachineId: true,
                        operationProtocolCapabilities: true,
                        operationProtocolCapabilitiesRevision: true,
                    },
                    orderBy: [{ accountId: "asc" }, { id: "asc" }],
                }));
            }
            return out;
        })(),
        (async () => {
            const out: Array<{ id: string; accountId: string; name: string }> = [];
            for (const chunk of portableQueryChunks({ values: custodianAccountIds, bindingsPerValue: 1 })) {
                out.push(...await tx.machinePool.findMany({
                    where: { accountId: { in: [...chunk] } },
                    select: { id: true, accountId: true, name: true },
                    orderBy: [{ accountId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
                }));
            }
            return out;
        })(),
    ]);

    const groupGrantsByResourceId = new Map<string, Array<{ teamGroupId: string; deliveryMode: string }>>();
    for (const grant of groupGrantsRows) {
        const list = groupGrantsByResourceId.get(grant.resourceId) ?? [];
        list.push({ teamGroupId: grant.teamGroupId, deliveryMode: grant.deliveryMode });
        groupGrantsByResourceId.set(grant.resourceId, list);
    }
    const memberGrantsByResourceId = new Map<string, Array<{ teamMembershipId: string; deliveryMode: string }>>();
    for (const grant of memberGrantsRows) {
        const list = memberGrantsByResourceId.get(grant.resourceId) ?? [];
        list.push({ teamMembershipId: grant.teamMembershipId, deliveryMode: grant.deliveryMode });
        memberGrantsByResourceId.set(grant.resourceId, list);
    }

    const brokerPresentationByAccountId = new Map<string, {
        eligibleTargets: BrokerPresentation['eligibleTargets'];
        eligiblePools: BrokerPresentation['eligiblePools'];
    }>();
    for (const accountId of custodianAccountIds) {
        brokerPresentationByAccountId.set(accountId, { eligibleTargets: [], eligiblePools: [] });
    }
    for (const machine of machines) {
        const presentation = brokerPresentationByAccountId.get(machine.accountId);
        if (!presentation) continue;
        const eligibility = classifyTeamCredentialBrokerMachineEligibility(machine);
        if (eligibility === 'ineligible') continue;
        presentation.eligibleTargets.push({
            machineId: machine.id,
            displayName: null,
            ...(eligibility === 'eligible'
                ? { availability: 'not_verified' as const, reason: 'broker_presence_not_checked' as const }
                : { availability: 'update_required' as const }),
        });
    }
    for (const pool of pools) {
        brokerPresentationByAccountId.get(pool.accountId)?.eligiblePools.push({
            poolId: pool.id,
            displayName: projectMachinePoolPrivateLabelForRecipient({
                serialized: pool.name,
                recipientAccountId: pool.accountId,
            }),
            availability: 'not_verified',
            reason: 'source_eligibility_not_checked',
            availableMachineCount: null,
        });
    }

    type ParsedBinding = ReturnType<typeof readTeamCredentialSourceBinding>;
    const parsedSourceByResourceId = new Map<string, ParsedBinding>();
    const sourceResolutionRequests: Array<{
        resourceId: string;
        custodianAccountId: string;
        source: NonNullable<TeamCredentialResourceSummary['source']>;
    }> = [];
    for (const row of rows) {
        const parsed = readTeamCredentialSourceBinding(row.sourceBindingJson);
        parsedSourceByResourceId.set(row.id, parsed);
        if (parsed.success) {
            sourceResolutionRequests.push({
                resourceId: row.id,
                custodianAccountId: row.custodianAccountId,
                source: parsed.data,
            });
        }
    }
    const resolvedSources = sourceResolutionRequests.length > 0
        ? await resolveTeamCredentialResourceSourcesInTx(
            tx,
            sourceResolutionRequests.map(({ custodianAccountId, source }) => ({ custodianAccountId, source })),
        )
        : [];
    const sourceResolutionByResourceId = new Map<string, TeamCredentialResourceSourceResolution>(
        sourceResolutionRequests.map((request, index) => [request.resourceId, resolvedSources[index]!]),
    );

    type BrokerChoicesValue = NonNullable<ReturnType<typeof brokerPresentationByAccountId.get>>;
    const brokerChoiceIndexesByAccountId = new Map<string, Readonly<{
        targetsByMachineId: ReadonlyMap<string, BrokerChoicesValue['eligibleTargets'][number]>;
        poolsByPoolId: ReadonlyMap<string, BrokerChoicesValue['eligiblePools'][number]>;
    }>>();
    const getBrokerChoiceIndexes = (custodianAccountId: string, choices: BrokerChoicesValue) => {
        let indexed = brokerChoiceIndexesByAccountId.get(custodianAccountId);
        if (!indexed) {
            indexed = {
                targetsByMachineId: new Map(choices.eligibleTargets.map(target => [target.machineId, target] as const)),
                poolsByPoolId: new Map(choices.eligiblePools.map(pool => [pool.poolId, pool] as const)),
            };
            brokerChoiceIndexesByAccountId.set(custodianAccountId, indexed);
        }
        return indexed;
    };

    for (const resource of missingForProjection) {
        const row = rowById.get(resource.id);
        if (!row) continue;
        const custodianDisplayName = projectTeamCredentialResourceDisplayNameForRecipient({
            serialized: row.displayName,
            recipientAccountId: row.custodianAccountId,
        });
        if (custodianDisplayName === null) continue;

        const parsedSource = parsedSourceByResourceId.get(row.id)!;
        let source = parsedSource.success ? parsedSource.data : null;
        let requestPolicyValue: unknown = null;
        let corrupt = false;
        try {
            if (parsedSource.success || parsedSource.reason !== 'invalid_json') {
                requestPolicyValue = row.requestPolicyJson === null ? null : JSON.parse(row.requestPolicyJson);
            }
        } catch {
            corrupt = true;
            source = null;
            requestPolicyValue = null;
        }
        if (source === null) continue;

        const parsedRequestPolicy = TeamCredentialResourceSummaryV1Schema.shape.requestPolicy.safeParse(requestPolicyValue);
        const parsedCeiling = readTeamCredentialDeliveryConfiguration(row.disclosureCeiling);
        const parsedSessionPolicy = TeamCredentialSessionUsePolicyV1Schema.safeParse(row.sessionUsePolicy);
        const parsedAllMembersMode = row.allMembersDeliveryMode === null
            ? { success: true as const, data: null }
            : readTeamCredentialAllowedRoutes(row.allMembersDeliveryMode);
        for (const grant of groupGrantsByResourceId.get(row.id) ?? []) {
            const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
            if (!TeamCredentialResourceAudienceGrantV1Schema.safeParse({
                teamGroupId: grant.teamGroupId,
                allowedRoutes: routes.success ? routes.data : null,
            }).success) {
                corrupt = true;
            }
        }
        for (const grant of memberGrantsByResourceId.get(row.id) ?? []) {
            const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
            if (!TeamCredentialResourceMemberGrantV1Schema.safeParse({
                teamMembershipId: grant.teamMembershipId,
                allowedRoutes: routes.success ? routes.data : null,
            }).success) {
                corrupt = true;
            }
        }
        corrupt ||= !parsedSource.success
            || !parsedRequestPolicy.success
            || !parsedCeiling.success
            || !parsedSessionPolicy.success
            || !parsedAllMembersMode.success;

        const brokerChoices = brokerPresentationByAccountId.get(row.custodianAccountId) ?? {
            eligibleTargets: [],
            eligiblePools: [],
        };
        const brokerIndexes = getBrokerChoiceIndexes(row.custodianAccountId, brokerChoices);
        const sourceResolution = sourceResolutionByResourceId.get(row.id) ?? null;
        const placementRead = readTeamCredentialBrokerPlacement(row);
        const placement = placementRead.ok ? placementRead.placement : null;

        let status: Readonly<{
            readiness: TeamCredentialResourceSummary['readiness'];
            recoveryAction: TeamCredentialResourceSummary['recoveryAction'];
        }>;
        if (corrupt) {
            status = { readiness: { kind: "resource_corrupt" }, recoveryAction: "source_owner_action" };
        } else if (!row.enabled) {
            status = { readiness: { kind: "resource_unavailable" }, recoveryAction: "choose_another_resource" };
        } else if (!sourceResolution || sourceResolution.status !== "current") {
            status = { readiness: { kind: "source_unavailable" }, recoveryAction: "source_owner_action" };
        } else {
            const authReadiness = projectSourceAuthenticationReadiness(sourceResolution);
            if (authReadiness) {
                status = { readiness: authReadiness, recoveryAction: "source_owner_action" };
            } else if (source.kind === "provider_connection") {
                status = { readiness: { kind: "resource_unavailable" }, recoveryAction: "choose_another_resource" };
            } else if (parsedCeiling.success && parsedCeiling.data.policy.preferredAllowedModes.some(route => route !== 'brokered')) {
                status = { readiness: { kind: "available" }, recoveryAction: null };
            } else if (!placementRead.ok) {
                status = { readiness: { kind: "resource_corrupt" }, recoveryAction: "source_owner_action" };
            } else if (placementRead.placement === null) {
                status = { readiness: { kind: "broker_unavailable" }, recoveryAction: "select_broker" };
            } else if (placementRead.placement.kind === "machine_pool") {
                status = row.brokerPoolId !== null && brokerIndexes.poolsByPoolId.has(row.brokerPoolId)
                    ? { readiness: { kind: "broker_unavailable", reason: "projection_unavailable" }, recoveryAction: "retry" }
                    : { readiness: { kind: "broker_unavailable" }, recoveryAction: "select_broker" };
            } else if (!row.brokerMachineId) {
                status = { readiness: { kind: "broker_unavailable" }, recoveryAction: "select_broker" };
            } else {
                const selected = brokerIndexes.targetsByMachineId.get(row.brokerMachineId);
                if (!selected) {
                    status = { readiness: { kind: "broker_unavailable" }, recoveryAction: "select_broker" };
                } else if (selected.availability === "update_required") {
                    status = { readiness: { kind: "update_required" }, recoveryAction: "update_required" };
                } else {
                    status = { readiness: { kind: "broker_unavailable", reason: "projection_unavailable" }, recoveryAction: "retry" };
                }
            }
        }

        const sourcePresentation: TeamCredentialResourceSummary['sourcePresentation'] = source.kind === "provider_connection"
            ? null
            : {
                kind: "connected_service",
                service: source.kind === "connected_account" ? source.target.account.service : source.target.service,
            };
        const selectedTarget = row.brokerMachineId === null
            ? null
            : brokerIndexes.targetsByMachineId.get(row.brokerMachineId) ?? null;
        const selectedPool = row.brokerPoolId === null
            ? null
            : brokerIndexes.poolsByPoolId.get(row.brokerPoolId) ?? null;

        projectedMissingById.set(resource.id, {
            ...resource,
            displayName: custodianDisplayName,
            source,
            sourcePresentation,
            brokerPlacement: placement,
            readiness: status.readiness,
            recoveryAction: status.recoveryAction,
            brokerPresentation: {
                selectedTarget,
                eligibleTargets: brokerChoices.eligibleTargets,
                selectedPool,
                eligiblePools: brokerChoices.eligiblePools,
            },
        });
    }
    return projectedMissingById;
}

/**
 * Composes the source owner's current broker/Provider facts into administration.
 * Other Team managers receive only safe readiness and Provider identity; exact
 * source bindings, Machine ids, Pool ids, and placement remain owner-private.
 */
export async function projectTeamCredentialBrokerAdministrationReadiness(
    app: Fastify,
    viewerAccountId: string,
    resources: readonly TeamCredentialResourceSummary[],
    privateReadinessResources?: ReadonlyMap<string, TeamCredentialResourceSummary>,
): Promise<TeamCredentialResourceSummary[]> {
    const missingForProjection = resources.filter(resource =>
        privateReadinessResources?.get(resource.id) === undefined
        && !(resource.custodianAccountId === viewerAccountId && resource.source !== null),
    );
    const projectedMissingById = missingForProjection.length > 0
        ? await inReadSnapshot(tx => projectMissingTeamCredentialReadinessSourcesInTx(tx, missingForProjection))
        : new Map<string, TeamCredentialResourceSummary>();
    const sourceViews = resources.flatMap(resource => {
        const prepared = privateReadinessResources?.get(resource.id);
        if (prepared !== undefined) {
            return [{ visible: resource, sourceView: prepared, revealPlacement: resource.custodianAccountId === viewerAccountId } as const];
        }
        if (resource.custodianAccountId === viewerAccountId && resource.source !== null) {
            return [{ visible: resource, sourceView: resource, revealPlacement: true } as const];
        }
        const projected = projectedMissingById.get(resource.id);
        return projected ? [{ visible: resource, sourceView: projected, revealPlacement: false } as const] : [];
    });
    if (sourceViews.length === 0) return [...resources];
    const presenceByAccountId = new Map<string, Awaited<ReturnType<typeof getMachineDaemonPresenceInventory>>>();
    await Promise.all([...new Set(sourceViews.map(entry => entry.sourceView.custodianAccountId))].map(async accountId => {
        presenceByAccountId.set(accountId, await getMachineDaemonPresenceInventory({
            accountId,
            io: app.machineDaemonPresence,
        }));
    }));
    const poolIdsByAccountId = new Map<string, Set<string>>();
    for (const { sourceView } of sourceViews) {
        const poolIds = poolIdsByAccountId.get(sourceView.custodianAccountId) ?? new Set<string>();
        for (const pool of sourceView.brokerPresentation.eligiblePools) poolIds.add(pool.poolId);
        if (sourceView.brokerPlacement?.kind === 'machine_pool') poolIds.add(sourceView.brokerPlacement.poolId);
        poolIdsByAccountId.set(sourceView.custodianAccountId, poolIds);
    }
    const poolSnapshots = new Map<string, MachinePoolCandidateSnapshot>();
    await Promise.all([...poolIdsByAccountId].map(async ([accountId, poolIds]) => {
        const snapshots = await getMachinePoolCandidateSnapshots({
            accountId,
            poolIds: [...poolIds],
            presence: presenceByAccountId.get(accountId)!,
        });
        for (const [poolId, snapshot] of snapshots) {
            poolSnapshots.set(`${accountId}\u0000${poolId}`, snapshot);
        }
    }));
    const { unavailable: placementReadiness } = await readTeamCredentialBrokerReadiness(app, sourceViews.map(({ sourceView }) => ({
        id: sourceView.id, custodianAccountId: sourceView.custodianAccountId,
        brokerMachineId: sourceView.brokerPlacement?.kind === 'machine' ? sourceView.brokerPlacement.machineId : null,
        brokerPoolId: sourceView.brokerPlacement?.kind === 'machine_pool' ? sourceView.brokerPlacement.poolId : null,
    })), presenceByAccountId, new Set(), poolSnapshots);
    const brokerEligibilityPromises = new Map<string, Promise<Readonly<{
        machineId: string;
        eligibility: TeamCredentialBrokerEligibility | null;
    }>>>();
    const providerPresentationPromises = new Map<string, ReturnType<typeof readTeamCredentialProviderConnectionPresentation>>();
    const readPoolSnapshot = async (resource: TeamCredentialResourceSummary, poolId: string) => {
        const key = `${resource.custodianAccountId}\u0000${poolId}`;
        const snapshot = poolSnapshots.get(key);
        return snapshot
            ? { ok: true as const, value: snapshot }
            : { ok: false as const, error: { code: 'pool_not_found' as const } };
    };
    const readBrokerEligibility = async (
        resource: TeamCredentialResourceSummary,
        source: NonNullable<TeamCredentialResourceSummary['source']>,
        machineIds: readonly string[],
    ) => await Promise.all([...new Set(machineIds)].map(machineId => {
        // Home enforces resource policy and audience before this projection.
        // Resources with the same immutable source share one Machine observation.
        const key = `${resource.custodianAccountId}\u0000${machineId}\u0000${JSON.stringify(source)}`;
        const existing = brokerEligibilityPromises.get(key);
        if (existing) return existing;
        const promise = readTeamCredentialBrokerSourceEligibility(app, {
            custodianAccountId: resource.custodianAccountId,
            machineIds: [machineId],
            teamId: resource.teamId,
            resourceId: resource.id,
            resourceRevision: resource.revision,
            source,
        }).then(rows => rows[0] ?? { machineId, eligibility: null });
        brokerEligibilityPromises.set(key, promise);
        return promise;
    }));
    const readProviderPresentation = (
        resource: TeamCredentialResourceSummary,
        source: Extract<NonNullable<TeamCredentialResourceSummary['source']>, { kind: 'provider_connection' }>,
        machineId: string,
    ) => {
        const key = `${resource.custodianAccountId}\u0000${machineId}\u0000${source.connectionId}\u0000${source.connectionSecurityFingerprint}\u0000${source.credentialSlotId}`;
        const existing = providerPresentationPromises.get(key);
        if (existing) return existing;
        const promise = readTeamCredentialProviderConnectionPresentation(app, {
            custodianAccountId: resource.custodianAccountId,
            machineId,
            source,
        });
        providerPresentationPromises.set(key, promise);
        return promise;
    };
    const projectedByResourceId = new Map<string, TeamCredentialResourceSummary>();
    await Promise.all(sourceViews.map(async ({ visible, sourceView: resource, revealPlacement }) => {
        const source = resource.source;
        if (source === null) return;
        const presence = presenceByAccountId.get(resource.custodianAccountId);
        if (!presence) return;
        const eligibleTargets = projectTeamCredentialBrokerTargets(resource.brokerPresentation.eligibleTargets, presence);
        const onlineMachineIds = eligibleTargets.flatMap(target => target.availability === 'available' ? [target.machineId] : []);
        const selectedTarget = resource.brokerPresentation.selectedTarget === null
            ? null
            : eligibleTargets.find(target => target.machineId === resource.brokerPresentation.selectedTarget?.machineId)
                ?? resource.brokerPresentation.selectedTarget;
        const availability = new Map<string, BrokerPoolAvailability>();
        const eligibilityByPoolId = new Map<string, readonly Readonly<{
            machineId: string;
            eligibility: TeamCredentialBrokerEligibility | null;
        }>[]>();
        await Promise.all(resource.brokerPresentation.eligiblePools.map(async pool => {
            const snapshot = await readPoolSnapshot(resource, pool.poolId);
            if (!snapshot.ok || snapshot.value.presenceState === 'unavailable') {
                availability.set(pool.poolId, {
                    availability: 'not_verified',
                    reason: snapshot.ok ? 'broker_presence_unknown' : snapshot.error.code,
                    availableMachineCount: null,
                });
                return;
            }
            const candidateMachineIds = snapshot.value.members.flatMap(member => (
                member.enabled && snapshot.value.availableMachineIds.has(member.machineId)
                    ? [member.machineId]
                    : []
            ));
            const candidates = await readBrokerEligibility(resource, source, candidateMachineIds);
            eligibilityByPoolId.set(pool.poolId, candidates);
            if (candidates.some(result => result.eligibility === null)) {
                availability.set(pool.poolId, {
                    availability: 'not_verified',
                    reason: 'source_eligibility_unknown',
                    availableMachineCount: null,
                });
                return;
            }
            const availableMachineCount = candidates.filter(result => result.eligibility?.status === 'eligible').length;
            const presenceKnown = snapshot.value.presenceState === 'known';
            availability.set(pool.poolId, {
                ...(availableMachineCount > 0 ? { availability: 'available' }
                    : presenceKnown ? { availability: 'unavailable' }
                    : { availability: 'not_verified', reason: 'broker_presence_unknown' }),
                availableMachineCount: presenceKnown ? availableMachineCount : null,
            });
        }));
        const eligiblePools = resource.brokerPresentation.eligiblePools.map(pool => {
            const observed = availability.get(pool.poolId);
            return observed ? { poolId: pool.poolId, displayName: pool.displayName, ...observed } : pool;
        });
        const selectedPool = resource.brokerPresentation.selectedPool === null
            ? null
            : eligiblePools.find(pool => pool.poolId === resource.brokerPresentation.selectedPool?.poolId)
                ?? resource.brokerPresentation.selectedPool;
        let candidateMachineIds = resource.brokerPlacement?.kind === 'machine'
            ? selectedTarget?.availability === 'available' ? [resource.brokerPlacement.machineId] : []
            : [];
        if (candidateMachineIds.length === 0 && resource.brokerPlacement === null) {
            candidateMachineIds = onlineMachineIds;
        }
        if (resource.brokerPlacement?.kind === 'machine_pool') {
            const selectedSnapshot = await readPoolSnapshot(resource, resource.brokerPlacement.poolId);
            candidateMachineIds = selectedSnapshot.ok && selectedSnapshot.value.presenceState !== 'unavailable'
                ? selectedSnapshot.value.members.flatMap(member => (
                    member.enabled && selectedSnapshot.value.availableMachineIds.has(member.machineId)
                        ? [member.machineId]
                        : []
                ))
                : [];
        }
        const eligibility = resource.brokerPlacement?.kind === 'machine_pool'
            ? eligibilityByPoolId.get(resource.brokerPlacement.poolId) ?? []
            : candidateMachineIds.length === 0 ? [] : await readBrokerEligibility(resource, source, candidateMachineIds);
        const hasEligibleSource = eligibility.some(candidate => candidate.eligibility?.status === 'eligible');
        const brokerRefusalReason = readTeamCredentialBrokerRefusalReason(eligibility.map(({ eligibility }) => (
            eligibility?.status === 'unavailable' ? eligibility.reason : null
        )));
        let sourcePresentation = resource.sourcePresentation;
        let providerSourceState: 'current' | 'changed' | 'unknown' = source.kind === 'provider_connection' ? 'unknown' : 'current';
        if (source.kind === 'provider_connection') {
            const presentations = await Promise.all(candidateMachineIds.map(machineId =>
                readProviderPresentation(resource, source, machineId)));
            const current = presentations.find(presentation => presentation.status === 'current');
            if (current) {
                providerSourceState = 'current';
                sourcePresentation = current.sourcePresentation;
            } else if (presentations.some(presentation => presentation.status === 'changed')) {
                providerSourceState = 'changed';
            }
        }
        // A Provider connection can still match its offer while the broker has no usable model.
        const sourceRefusal = projectTeamCredentialBrokerSourceRefusal(eligibility);
        const sourceReadiness = source.kind === 'provider_connection' && providerSourceState === 'changed'
            ? { kind: 'source_unavailable' as const }
            : source.kind === 'provider_connection' && sourceRefusal?.reason === undefined
                ? null
                : sourceRefusal;
        const nonBrokerAllowed = resource.deliveryPolicy.preferredAllowedModes.some(route => route !== 'brokered');
        const brokerReady = nonBrokerAllowed
            ? hasEligibleSource
            : !placementReadiness.has(resource.id) && hasEligibleSource;
        const brokerObservationUnknown = presence.state !== 'known'
            || eligibility.some(candidate => candidate.eligibility === null)
            || selectedPool?.availability === 'not_verified'
            || (hasEligibleSource && source.kind === 'provider_connection' && providerSourceState === 'unknown');
        const readiness = !resource.enabled
            || resource.readiness.kind === 'resource_corrupt'
            || resource.readiness.kind === 'source_unavailable'
            ? resource.readiness
            : source.kind !== 'provider_connection' && nonBrokerAllowed
                ? resource.readiness
            : sourceReadiness
            ? sourceReadiness
            : !nonBrokerAllowed && placementReadiness.has(resource.id)
                ? placementReadiness.get(resource.id)!
            : brokerReady && (source.kind !== 'provider_connection' || providerSourceState === 'current')
                ? { kind: 'available' as const }
                : resource.readiness.kind === 'update_required'
                    ? resource.readiness
                    : {
                        kind: 'broker_unavailable' as const,
                        ...(brokerRefusalReason !== null ? { reason: brokerRefusalReason }
                            : brokerObservationUnknown ? { reason: 'projection_unavailable' as const } : {}),
                    };
        const recoveryAction = !resource.enabled
            || readiness.kind === 'resource_corrupt'
            || (readiness.kind === resource.readiness.kind
                && (resource.recoveryAction === 'select_broker'
                    || resource.recoveryAction === 'update_required'
                    || resource.recoveryAction === 'source_owner_action'))
            ? resource.recoveryAction
            : readiness.kind === 'available'
            ? null
            : readiness.kind === 'source_unavailable'
                ? 'source_owner_action' as const
                : readiness.kind === 'update_required'
                    ? 'update_required' as const
                    : resource.brokerPlacement === null ? 'select_broker' as const : 'retry' as const;
        projectedByResourceId.set(resource.id, TeamCredentialResourceSummaryV1Schema.parse({
            ...(revealPlacement ? resource : visible),
            sourcePresentation,
            readiness,
            recoveryAction,
            ...(revealPlacement ? { brokerPresentation: {
                ...resource.brokerPresentation,
                selectedTarget,
                eligibleTargets,
                selectedPool,
                eligiblePools,
            } } : {}),
        }));
    }));
    return resources.map(resource => projectedByResourceId.get(resource.id) ?? resource);
}

export function registerTeamCredentialResourceRoutes(
    app: Fastify,
    env: NodeJS.ProcessEnv = process.env,
): void {
    // The family gate and the external Provider API readiness gate below both
    // answer their disabled state with the one typed credential error vocabulary
    // these routes declare, so a client decoding any refusal — feature off,
    // resource missing, or policy refused — reads the same strict schema instead
    // of a generic body that vocabulary rejects.
    const routes = createServerFeatureGatedRouteApp(
        app,
        "teams.credentialResources",
        env,
        { error: "feature_disabled" },
        503,
        { allowLegacyHomeToken: false },
    );
    // Personal Provider connections use their own feature and Account admission;
    // only the Team source arm consumes the Team-resource gate.
    registerTeamCredentialProviderBrokerRoutes(routes, app, env);
    const resolveExecutionRunCurrentness = createExecutionRunBrokerCurrentnessResolver({
        app,
        resolveServerIdentityId: () => getOrCreateServerIdentityId(env),
        createNonce: () => crypto.randomUUID(),
    });
    const directMaterialPath = "/v2/teams/:teamId/credential-resources/:resourceId/direct-material";
    routes.delete(directMaterialPath, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            params: TeamCredentialDirectMaterialRouteParamsV1Schema,
            body: TeamCredentialDirectMaterialWithdrawRequestV1Schema,
            response: { 200: TeamCredentialDirectMaterialWithdrawResponseV1Schema, ...errors },
        },
    }, async (request, reply) => {
        const params = TeamCredentialDirectMaterialRouteParamsV1Schema.safeParse(request.params);
        const body = TeamCredentialDirectMaterialWithdrawRequestV1Schema.safeParse(request.body);
        if (request.validationError || !params.success || !body.success) return fail(reply, 'invalid_resource_input');
        const result = await inTx(async tx => {
            const withdrawn = await withdrawTeamCredentialRecipientMaterialInTx(tx, {
                ...params.data, ...body.data, actorAccountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            });
            if (withdrawn.ok && withdrawn.changed) await publishTeamCredentialMaterialChangedInTx(tx, { teamId: params.data.teamId });
            return withdrawn;
        }, { isolationLevel: "ReadCommitted" /* Exclusive complete Account admission precedes withdrawal's Team/resource and source-version checks. */ });
        if (!result.ok) return fail(reply, result.reason === 'source_changed' || result.reason === 'resource_changed'
            ? 'source_replaced_or_missing' : result.reason);
        return reply.send(TeamCredentialDirectMaterialWithdrawResponseV1Schema.parse({ status: 'withdrawn' }));
    });
    routes.get(directMaterialPath, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            params: TeamCredentialDirectMaterialRouteParamsV1Schema,
            querystring: TeamCredentialDirectMaterialReadQueryV1Schema,
            response: {
                200: z.union([
                    TeamCredentialDirectMaterialPreparationResponseV1Schema,
                    TeamCredentialDirectMaterialCensusOutputV1Schema,
                    TeamCredentialPreparationOutputV1Schema,
                ]),
                ...errors,
            },
        },
    }, async (request, reply) => {
        const params = TeamCredentialDirectMaterialRouteParamsV1Schema.safeParse(request.params);
        const query = TeamCredentialDirectMaterialReadQueryV1Schema.safeParse(request.query);
        if (request.validationError || !params.success || !query.success) return fail(reply, "invalid_resource_input");
        const queryData = query.data;
        if (queryData.view === "census" || queryData.view === "readiness") {
            const result = await inReadSnapshot(async tx => queryData.view === "readiness" ? readTeamCredentialPreparationInTx(tx, {
                actorAccountId: request.userId,
                ...params.data,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            }) : readTeamCredentialDirectMaterialCensusInTx(tx, {
                actorAccountId: request.userId,
                ...params.data,
                cursor: queryData.cursor ?? null,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            }));
            if (!result.ok) {
                if (result.reason === "team_authentication_required"
                    || result.reason === "team_authentication_policy_unavailable") return fail(reply, result.reason);
                const error = result.reason === "resource_not_found" ? "resource_not_found"
                    : result.reason === "source_owner_required" ? "source_owner_required"
                        : result.reason === "resource_corrupt" ? "resource_corrupt"
                            : "source_replaced_or_missing";
                return fail(reply, error);
            }
            const { ok: _ok, ...census } = result;
            return reply.send(queryData.view === "readiness"
                ? TeamCredentialPreparationOutputV1Schema.parse(census)
                : TeamCredentialDirectMaterialCensusOutputV1Schema.parse(census));
        }
        const result = await inTx(tx => prepareTeamCredentialRecipientMaterialInTx(tx, {
            actorAccountId: request.userId,
            ...params.data,
            sourceMemberKey: queryData.sourceMemberKey,
            cursor: queryData.cursor ?? null,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }), { isolationLevel: "Serializable" /* Recipient material preparation composes resource, audience and recipient epoch currentness. */ });
        if (!result.ok) {
            if (result.reason === "team_authentication_required"
                || result.reason === "team_authentication_policy_unavailable") return fail(reply, result.reason);
            const error = result.reason === "resource_not_found" ? "resource_not_found"
                : result.reason === "source_owner_required" ? "source_owner_required"
                    : result.reason === "resource_corrupt" ? "resource_corrupt"
                        : "source_replaced_or_missing";
            return fail(reply, error);
        }
        return reply.send(TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
            homeServerIdentityId: await getOrCreateServerIdentityId(env),
            teamId: result.teamId,
            resourceId: result.resourceId,
            resourceRevision: result.resourceRevision,
            source: result.source,
            sourceMember: result.sourceMember,
            sourceCredentialIncarnation: result.sourceCredentialIncarnation,
            publishedSourceVersion: result.publishedSourceVersion,
            recipients: result.recipients,
            nextCursor: result.nextCursor,
        }));
    });

    routes.post(directMaterialPath, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            params: TeamCredentialDirectMaterialRouteParamsV1Schema,
            body: z.union([TeamCredentialDirectMaterialOpenRequestV1Schema, TeamCredentialNativeBindingReadRequestV1Schema]),
            response: { 200: z.union([TeamCredentialDirectMaterialMineResponseV1Schema, TeamCredentialNativeBindingReadResponseV1Schema]), ...errors },
        },
    }, async (request, reply) => {
        const params = TeamCredentialDirectMaterialRouteParamsV1Schema.safeParse(request.params);
        const native = TeamCredentialNativeBindingReadRequestV1Schema.safeParse(request.body);
        if (native.success) {
            if (request.validationError || !params.success || native.data.resourceId !== params.data.resourceId
                || native.data.teamId !== params.data.teamId) return fail(reply, 'invalid_resource_input');
            const homeId = await getOrCreateServerIdentityId(env);
            const result = await inTx(tx => readManagedNativeCredentialBindingForGuestInTx(tx, {
                actorAccountId: request.userId, homeId, request: native.data,
                authentication: readSessionAccessAuthenticationFromRequest(request),
            }), { isolationLevel: 'Serializable' });
            return reply.send(TeamCredentialNativeBindingReadResponseV1Schema.parse(result));
        }
        const body = TeamCredentialDirectMaterialOpenRequestV1Schema.safeParse(request.body);
        if (request.validationError || !params.success || !body.success
            || body.data.resourceId !== params.data.resourceId) return fail(reply, "invalid_resource_input");
        const actionBinding = request.externalActionExecutionAuthorizationBinding;
        if (body.data.consumer.kind === 'platform_operation' && !request.externalActionPlatformMaterialAdmission
            || body.data.consumer.kind === 'action_operation' && (!request.externalActionActionMaterialAdmission || !actionBinding)) {
            return reply.send(TeamCredentialDirectMaterialMineResponseV1Schema.parse({ status: 'unavailable', reason: 'access_removed' }));
        }
        const run = body.data.consumer.kind === "execution_run"
            ? await resolveExecutionRunCurrentness({
                executionRunId: body.data.consumer.executionRunId,
                requestingAccountId: request.userId,
                workerMachineId: body.data.consumer.workerMachineId,
                expectedOccurrenceId: null,
                resolveCredentialContext: true,
                expectedDirectMaterialUse: {
                    resourceId: body.data.resourceId,
                    ...("sourceMemberKey" in body.data
                        ? { slot: body.data.slot, sourceMemberKey: body.data.sourceMemberKey }
                        : { slot: body.data.slot, disclosedMember: body.data.disclosedMember }),
                },
            })
            : null;
        if (run && !run.ok) {
            return reply.send(TeamCredentialDirectMaterialMineResponseV1Schema.parse({
                status: "unavailable", reason: "access_removed",
            }));
        }
        const verifiedAction = request.externalActionActionMaterialAdmission;
        // A shared controller runs its owning Account's declaration. The Team
        // credential binding separately admits the requester.
        const actionAdmission = verifiedAction && actionBinding ? { ...verifiedAction,
            declarationAccountId: actionBinding.custodianAccountId, installationId: actionBinding.installationId } : undefined;
        // Declaration bodies are read before the material transaction's Account lock.
        const preparedDeclaration = actionAdmission && body.data.consumer.kind === "action_operation"
            ? await readTeamCredentialActionDeclaration({ accountId: actionAdmission.declarationAccountId,
                machineId: actionAdmission.machineId, machineInstallationId: actionAdmission.installationId,
                consumer: body.data.consumer, directRootActionId: actionAdmission.rootActionId })
            : null;
        const result = await inTx(tx => readCurrentTeamCredentialRecipientMaterialInTx(tx, {
            ...params.data,
            recipientAccountId: request.userId,
            ...(actionAdmission ? { actionAdmission: { ...actionAdmission, preparedDeclaration } } : {}),
            ...("sourceMemberKey" in body.data
                ? { slot: body.data.slot, sourceMemberKey: body.data.sourceMemberKey }
                : { slot: body.data.slot, disclosedMember: body.data.disclosedMember }),
            consumer: body.data.consumer.kind !== "execution_run"
                ? body.data.consumer
                : {
                    kind: "execution_run" as const,
                    parentSessionId: run?.parentSessionId ?? null,
                    ...run?.credentialContext,
                },
            sessionAuthentication: readSessionAccessAuthenticationFromRequest(request),
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }), { isolationLevel: "Serializable" /* Material disclosure composes access, source version and recipient encryption epoch. */ });
        if (!result.ok) {
            if (result.outcome === "operation_error") return fail(reply, result.error);
            if (result.reason === 'team_seat_required') return reply.code(403).send({ error: result.reason });
            return reply.send(TeamCredentialDirectMaterialMineResponseV1Schema.parse({ status: "unavailable", reason: result.reason }));
        }
        return reply.send(TeamCredentialDirectMaterialMineResponseV1Schema.parse({
            status: "ready",
            recipientMode: result.recipientMode,
            admittedResource: result.admittedResource,
            stored: result.stored,
            expected: {
                homeServerIdentityId: await getOrCreateServerIdentityId(env),
                teamId: params.data.teamId,
                resourceId: params.data.resourceId,
                resourceRevision: result.resourceRevision,
                recipientAccountId: request.userId,
                sourceMemberKey: result.sourceMemberKey,
                sourceVersion: result.sourceVersion,
            },
        }));
    });

    routes.put(directMaterialPath, {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            params: TeamCredentialDirectMaterialRouteParamsV1Schema,
            body: TeamCredentialDirectMaterialUpsertRequestV1Schema,
            response: { 200: TeamCredentialDirectMaterialUpsertResponseV1Schema, ...errors },
        },
    }, async (request, reply) => {
        const params = TeamCredentialDirectMaterialRouteParamsV1Schema.safeParse(request.params);
        const body = TeamCredentialDirectMaterialUpsertRequestV1Schema.safeParse(request.body);
        if (request.validationError || !params.success || !body.success) return fail(reply, "invalid_resource_input");
        const results = await inTx(async tx => {
            const batch = await upsertTeamCredentialRecipientMaterialsBatchInTx(tx, {
                actorAccountId: request.userId,
                teamId: params.data.teamId,
                resourceId: params.data.resourceId,
                items: body.data.items,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            });
            if (!batch.ok) return batch;
            const itemResults: z.infer<typeof TeamCredentialDirectMaterialUpsertResponseV1Schema>["results"] = batch.results.map((result, index) => {
                const item = body.data.items[index]!;
                return result.ok ? {
                    status: "stored" as const,
                    recipientAccountId: result.recipientAccountId,
                    sourceMemberKey: result.sourceMemberKey,
                    sourceVersion: result.sourceVersion,
                } : {
                    status: "unavailable" as const,
                    recipientAccountId: item.recipientAccountId,
                    sourceMemberKey: item.sourceMemberKey,
                    reason: result.reason === "resource_changed" || result.reason === "material_changed"
                        ? "source_changed" as const
                        : result.reason === "resource_not_found" || result.reason === "source_owner_required"
                            ? "access_removed" as const
                            : result.reason === "team_authentication_required"
                                || result.reason === "team_authentication_policy_unavailable"
                                ? "temporarily_unavailable" as const
                                : result.reason,
                };
            });
            // Only changed material is news to its readers. It does not change
            // source authority and must not start another source census.
            if (batch.changedAnyTuple) {
                await publishTeamCredentialMaterialChangedInTx(tx, { teamId: params.data.teamId });
            }
            return { ok: true as const, results: itemResults };
        }, { isolationLevel: "ReadCommitted" /* Complete batch Account admission precedes the Team guard and fresh tuple currentness checks. */ });
        if (!results.ok) return fail(reply, results.error);
        return reply.send(TeamCredentialDirectMaterialUpsertResponseV1Schema.parse({ results: results.results }));
    });
    routes.post(PROVIDER_BROKER_READINESS_AUTHORIZE_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        schema: {
            params: TeamCredentialResourceGetInputV1Schema,
            body: RunnerBrokerReadinessRequestV1Schema,
            response: {
                200: RunnerBrokerReadinessResponseV1Schema,
                400: TeamCredentialResourceErrorV1Schema,
                403: z.union([z.strictObject({}), TeamCredentialResourceErrorV1Schema]),
                404: TeamCredentialResourceErrorV1Schema,
                409: TeamCredentialResourceErrorV1Schema,
                503: TeamCredentialResourceErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        const result = await authorizeRunnerBrokerReadiness({
            custodianAccountId: request.userId,
            resourceId: request.params.resourceId,
            request: request.body,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        });
        if (!result) return reply.code(403).send({});
        if (!result.ok) return fail(reply, result.error);
        const checked = result.request;
        return reply.send({
            v: 1,
            binding: {
                homeServerIdentityId: checked.homeServerIdentityId,
                activationId: checked.activationId,
                launchManifestCommitment: checked.launchManifestCommitment,
                resourceId: checked.resourceId,
                agentTargetKey: checked.agentTargetKey,
                modelId: checked.modelId,
                protocol: checked.protocol,
                initiator: checked.initiator,
                target: checked.target,
            },
            credentialSelectionBinding: result.credentialSelectionBinding,
            readiness: result.readiness,
        });
    });
    routes.post(homeDomainActionPathForMethod("teams.credentials.list", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceListInputV1Schema, response: { 200: TeamCredentialResourcePageV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const authentication = readTeamOperationAuthenticationFromRequest(request);
        const selection = request.body;
        const result = await inReadSnapshot(tx => 'scope' in selection ? readTeamCredentialCustodianResourcePageInTx(tx, {
                actorAccountId: request.userId, authentication, cursor: selection.cursor, limit: selection.limit, projection: selection.projection,
            }) : readTeamCredentialResourcePageInTx(tx, {
                teamId: selection.teamId,
                cursor: selection.cursor,
                limit: selection.limit,
                filter: selection.filter,
                actorAccountId: request.userId,
                authentication,
            }));
            if (!result.ok) return fail(reply, result.error);
            if ('directSources' in result.page) return reply.send({ ...result.page, resources: [] });
            const enriched = await projectTeamCredentialBrokerAdministrationReadiness(
                app,
                request.userId,
                result.page.resources,
                new Map(result.readinessResources.map(resource => [resource.id, resource])),
            );
            if ('scope' in selection || selection.filter !== 'needs_attention') {
                return reply.send({ ...result.page, resources: enriched });
            }
            const attention = enriched.filter(resource => resource.readiness.kind !== 'available');
            return reply.send({ ...result.page, resources: attention });
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.requestPolicySupport.get", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: TeamCredentialRequestPolicySupportInputV1Schema,
            response: { 200: TeamCredentialRequestPolicySupportOutputV1Schema, ...errors },
        },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialRequestPolicySupportInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const prepared = await inTx(tx => prepareTeamCredentialRequestPolicySupportInTx(tx, {
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            ...body.data,
        }));
        if (!prepared.ok) {
            if ("error" in prepared) return fail(reply, prepared.error);
            return reply.send(TeamCredentialRequestPolicySupportOutputV1Schema.parse({
                status: "unavailable",
                reason: prepared.unavailable,
            }));
        }
        return reply.send(await resolveTeamCredentialRequestPolicySupport(app, prepared));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.sources.list", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialSourceCandidateListInputV1Schema, response: { 200: TeamCredentialSourceCandidateListOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialSourceCandidateListInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inReadSnapshot(async tx => {
            const sources = await listTeamCredentialSourceCandidatesInTx(tx, {
                actorAccountId: request.userId, teamId: body.data.teamId,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            });
            if (!sources.ok) return sources;
            return { ...sources, brokerPresentation: await projectTeamCredentialBrokerPresentationInTx(tx, request.userId) };
        });
        if (!result.ok) return fail(reply, result.error);
        const { eligibleTargets, eligiblePools } = result.brokerPresentation;
        const presence = await getMachineDaemonPresenceInventory({
            accountId: request.userId,
            io: app.machineDaemonPresence,
            machineIds: eligibleTargets.flatMap(target => target.availability === 'update_required' ? [] : [target.machineId]),
        });
        return reply.send(TeamCredentialSourceCandidateListOutputV1Schema.parse({
            candidates: result.candidates,
            supportedKinds: result.supportedKinds,
            brokerPresentation: {
                selectedTarget: null,
                selectedPool: null,
                eligibleTargets: projectTeamCredentialBrokerTargets(eligibleTargets, presence),
                eligiblePools,
            },
        }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.sourceResources.list", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: {
            body: TeamCredentialSourceResourceListInputV1Schema,
            response: { 200: TeamCredentialSourceResourceListOutputV1Schema, ...errors },
        },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialSourceResourceListInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const sourceRows = await inReadSnapshot(tx => readTeamCredentialSourceResourceAdministrationInTx(tx, {
            actorAccountId: request.userId,
            source: body.data.source,
            ...(body.data.cursor ? { cursor: body.data.cursor } : {}),
            limit: body.data.limit,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }));
        if (!sourceRows.ok) return fail(reply, sourceRows.error);
        const enriched = await projectTeamCredentialBrokerAdministrationReadiness(
            app,
            request.userId,
            sourceRows.readinessResources,
            new Map(sourceRows.readinessResources.map(resource => [resource.id, resource])),
        );
        return reply.send(TeamCredentialSourceResourceListOutputV1Schema.parse({
            resources: enriched.map(resource => TeamCredentialSourceResourceAdministrationV1Schema.parse({
                id: resource.id,
                displayName: resource.displayName,
                enabled: resource.enabled,
                revision: resource.revision,
                deliveryPolicy: resource.deliveryPolicy,
                ...(resource.directExportFailure ? { directExportFailure: resource.directExportFailure } : {}),
                brokerPlacement: resource.brokerPlacement,
                brokerPresentation: resource.brokerPresentation,
                readiness: resource.readiness,
                recoveryAction: resource.recoveryAction,
                capabilities: sourceRows.page.resources.find(row => row.id === resource.id)?.capabilities
                    ?? resource.capabilities,
                createdAt: resource.createdAt,
                updatedAt: resource.updatedAt,
            })),
            nextCursor: sourceRows.page.nextCursor,
        }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.get", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceGetInputV1Schema, response: { 200: TeamCredentialResourceSummaryV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialResourceGetInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inReadSnapshot(tx => readTeamCredentialResourceAdministrationInTx(tx, {
            resourceId: body.data.resourceId,
            includeAutomationScopes: body.data.includeAutomationScopes,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }));
        if (!result.ok) return fail(reply, result.error);
        const [resource] = await projectTeamCredentialBrokerAdministrationReadiness(app, request.userId,
            [result.resource], new Map([[result.resource.id, result.readinessResource]]));
        return reply.send(resource!);
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.test", "POST"), {
        preHandler: app.authenticate,
        attachValidation: true,
        schema: {
            body: TeamCredentialTestActionInputV1Schema,
            response: { 200: TeamCredentialTestActionOutputV1Schema, ...errors },
        },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialTestActionInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const sendResult = (result: z.infer<typeof TeamCredentialTestActionOutputV1Schema>) => reply.send(
            TeamCredentialTestActionOutputV1Schema.parse({ ...result, requestId: result.requestId ?? request.id }),
        );
        const authorized = await inReadSnapshot(tx => authorizeTeamCredentialResourceTestInTx(tx, {
            actorAccountId: request.userId,
            ...body.data,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }));
        if (!authorized.ok) return fail(reply, authorized.error);
        if (authorized.authenticationFailure) return sendResult({
            result: "needs_attention", code: authorized.authenticationFailure,
            readiness: { kind: "source_unavailable", reason: authorized.authenticationFailure },
            recovery: "Reconnect the shared account and try again.",
        });
        const brokerPresence = await getMachineDaemonPresenceInventory({
            accountId: authorized.authorization.custodianAccountId,
            io: app.machineDaemonPresence,
            machineIds: await readTeamCredentialBrokerPresenceDemand({ resource: authorized.authorization }),
        });
        const prepared = await inReadSnapshot(tx => resolveAuthorizedTeamCredentialResourceTestPlacementInTx(tx, {
            authorization: authorized.authorization,
            actorAccountId: request.userId,
            brokerPresence,
        }));
        if (!prepared.ok) {
            if (prepared.error === "broker_unavailable" || prepared.error === "update_required") {
                if (prepared.error === "broker_unavailable") {
                    logger.warn({ module: "team-credential-resource-test", stage: "placement", code: "broker_unavailable" });
                }
                return sendResult({
                    result: "needs_attention",
                    readiness: { kind: prepared.error },
                    recovery: prepared.error === "update_required"
                        ? "Update the selected broker Machine and try again."
                        : "Reconnect or select the broker Machine and try again.",
                });
            }
            return fail(reply, prepared.error);
        }
        const { snapshot } = prepared;
        const candidateResults = await readTeamCredentialResourceCandidates(app, {
            custodianAccountId: snapshot.custodianAccountId,
            machineIds: snapshot.candidateMachineIds,
            teamId: snapshot.teamId,
            resourceId: snapshot.resourceId,
            resourceRevision: snapshot.expectedResourceRevision,
            source: snapshot.source,
            currentOnly: snapshot.brokerPoolId !== null,
        });
        const successfulIds = new Set(candidateResults.flatMap(({ machineId, candidate }) => (
            candidate?.status === "success" ? [machineId] : []
        )));
        let brokerMachineId = snapshot.candidateMachineIds.find(machineId => successfulIds.has(machineId)) ?? null;
        if (snapshot.brokerPoolId) {
            const currentPresence = await getMachineDaemonPresenceInventory({
                accountId: snapshot.custodianAccountId,
                io: app.machineDaemonPresence,
                machineIds: snapshot.candidateMachineIds,
            });
            const selection = await inReadSnapshot(tx => selectAuthorizedTeamCredentialResourceTestBrokerInTx(tx, {
                authorization: authorized.authorization,
                actorAccountId: request.userId,
                brokerPresence: currentPresence,
                eligibleMachineIds: successfulIds,
            }));
            if (!selection.ok && selection.error === "resource_changed") return fail(reply, "resource_changed");
            brokerMachineId = selection.ok ? selection.brokerMachineId : null;
        }
        const selected = candidateResults.find(result => result.machineId === brokerMachineId)?.candidate ?? null;
        if (brokerMachineId === null || selected === null || selected.status === "unavailable") {
            const authenticationFailure = candidateResults.some(({ candidate }) => candidate?.status === 'unavailable'
                && candidate.reason === 'connected_service_credential_reconnect_required');
            if (authenticationFailure) return sendResult({
                result: 'needs_attention', code: 'connected_service_credential_reconnect_required',
                readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' },
                recovery: 'Reconnect the shared account and try again.',
            });
            const sourceUnavailable = candidateResults.some(({ candidate }) => candidate?.status === "unavailable"
                && candidate.reason === "source_unavailable");
            const brokerRefusalReason = readTeamCredentialBrokerRefusalReason(candidateResults.map(({ candidate }) => (
                candidate?.status === "unavailable" ? candidate.reason : null
            )));
            if (sourceUnavailable || brokerRefusalReason === null) {
                logger.warn({ module: "team-credential-resource-test", stage: "candidate", code: sourceUnavailable ? "source_unavailable" : "candidate_unavailable" });
            }
            return sendResult({
                result: "needs_attention",
                readiness: sourceUnavailable
                    ? { kind: "source_unavailable" }
                    : { kind: "broker_unavailable", ...(brokerRefusalReason ? { reason: brokerRefusalReason } : {}) },
                ...(sourceUnavailable ? { code: "source_unavailable" } : {}),
                recovery: sourceUnavailable
                    ? "Repair the credential source and try again."
                    : brokerRefusalReason === 'response_invalid'
                        ? "Review the broker Machine logs and try again."
                        : brokerRefusalReason
                            ? "Review the broker application and model availability, then try again."
                            : "Reconnect the broker Machine and try again.",
            });
        }
        if (
            selected.request.teamId !== snapshot.teamId
            || selected.request.resourceId !== snapshot.resourceId
        ) {
            return sendResult({
                result: "needs_attention",
                readiness: { kind: "resource_unavailable" },
                recovery: "Refresh the credential resource and try again.",
            });
        }
        const dispatch = app.forwardTeamCredentialBrokerResourceTest;
        if (!dispatch) {
            logger.warn({ module: "team-credential-resource-test", stage: "dispatch", code: "dispatcher_unavailable" });
            return sendResult({
                result: "needs_attention",
                readiness: { kind: "broker_unavailable" },
                recovery: "Reconnect the broker Machine and try again.",
            });
        }
        const cancellation = new AbortController();
        const abort = () => cancellation.abort();
        request.raw.once("aborted", abort);
        reply.raw.once("close", abort);
        let stage: "dispatch" | "response_body" = "dispatch";
        try {
            const dispatched = await dispatch({
                actorAccountId: request.userId,
                resourceId: snapshot.resourceId,
                expectedResourceRevision: snapshot.expectedResourceRevision,
                brokerMachineId,
                application: selected.application,
                source: snapshot.source,
                verifiedCredentialEvidence: authorized.authorization.verifiedCredentialEvidence,
                request: selected.request,
                signal: cancellation.signal,
            });
            if (!dispatched.ok) {
                const readiness = dispatched.error === "broker_unavailable"
                    ? "broker_unavailable" as const
                    : dispatched.error === "policy_denied"
                        ? "policy_denied" as const
                        : "source_unavailable" as const;
                const code = dispatched.failureDetail?.code ?? dispatched.error;
                logger.warn({ module: "team-credential-resource-test", stage, code });
                return sendResult({
                    result: "needs_attention",
                    code,
                    requestId: selected.request.requestId,
                    failureDetail: dispatched.failureDetail,
                    // Each readiness kind carries only the reason its schema admits.
                    readiness: readiness === "broker_unavailable"
                        ? { kind: readiness, ...("reason" in dispatched && dispatched.reason === "incompatible"
                            ? { reason: dispatched.reason } : {}) }
                        : readiness === "source_unavailable"
                            ? { kind: readiness, ...(code === 'connected_service_credential_reconnect_required' ? { reason: code } : {}) }
                            : { kind: readiness },
                    recovery: readiness === "broker_unavailable"
                        ? "reason" in dispatched && dispatched.reason === "incompatible"
                            ? "Update the broker Machine and try again."
                            : "Reconnect the broker Machine and try again."
                        : "Review the credential source and policy, then try again.",
                });
            }
            stage = "response_body";
            for await (const _chunk of dispatched.body) {
                // Drain the bounded production response so the carrier closes.
            }
            return sendResult({
                result: "available",
                requestId: selected.request.requestId,
                readiness: { kind: "available" },
            });
        } catch {
            logger.warn({ module: "team-credential-resource-test", stage,
                code: cancellation.signal.aborted ? "request_cancelled" : "exception" });
            return sendResult({
                result: "needs_attention",
                requestId: selected.request.requestId,
                failureDetail: { code: "broker_unavailable", stage },
                readiness: { kind: "broker_unavailable" },
                recovery: "Reconnect the broker Machine and try again.",
            });
        } finally {
            request.raw.off("aborted", abort);
            reply.raw.off("close", abort);
        }
    });


    routes.post(homeDomainActionPathForMethod("teams.credentials.entitled.list", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceReadInputV1Schema, response: { 200: TeamCredentialResourceEntitledPageV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = request.body;
        const result = await inReadSnapshot(tx => readTeamCredentialCatalogInTx(tx, {
            teamId: body.teamId,
            actorAccountId: request.userId,
            ...(body.resourceId ? { resourceId: body.resourceId } : {}),
            ...(body.application ? { application: body.application } : {}),
            ...(body.executionMachineId ? { executionMachineId: body.executionMachineId } : {}),
            ...(body.cursor ? { cursor: body.cursor } : {}),
            limit: body.limit,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }));
        if (!result.ok) return fail(reply, result.error);
        if (body.brokerModelId !== undefined) {
            const brokerModel = result.projectionRequests.find(request =>
                request.resourceId === body.resourceId && request.deliveryMode === 'brokered');
            if (brokerModel && !isTeamCredentialModelAllowed(brokerModel.allowedModelIds, body.brokerModelId)) {
                return fail(reply, 'model_not_allowed');
            }
        }
        const current = await projectTeamCredentialCatalogBrokerReadiness(app, result);
        if (!body.application || current.projectionRequests.length === 0) return reply.send(current.page);
        return reply.send(await projectTeamCredentialCatalogModels(app, current, body.application));
    });

    routes.post(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceDiscoverInputV1Schema, response: { 200: TeamCredentialResourceDiscoveryPageV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = request.body;
        const result = await inReadSnapshot(tx => readTeamCredentialDiscoveryInTx(tx, {
            ...body,
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }));
        if (!result.ok) return fail(reply, result.error);
        const current = await projectTeamCredentialCatalogBrokerReadiness(app, result);
        if (body.applications) {
            const applicationPages = await Promise.all(body.applications.map(application => {
                // The application projector owns its mutable rows and per-application refusals.
                const page = { nextCursor: current.page.nextCursor, resources: current.page.resources.map(resource => ({
                    ...resource,
                    providerModels: [...resource.providerModels],
                    ...(result.unavailableNativeResourceIds.has(resource.id) ? {
                        deliveryUnavailableReason: 'provider_credential_transport_unavailable' as const,
                        recoveryAction: 'choose_another_resource' as const,
                    } : {}),
                })) };
                return current.projectionRequests.length > 0
                    ? projectTeamCredentialCatalogModels(app, { ...current, page }, application)
                    : page;
            }));
            return reply.send({ ...current.page, failures: result.page.failures, applicationPages });
        }
        const page = body.application && current.projectionRequests.length > 0
            ? await projectTeamCredentialCatalogModels(app, current, body.application) : current.page;
        return reply.send({ ...page, failures: result.page.failures });
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.activity.list", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceActivityReadInputV1Schema, response: { 200: TeamCredentialResourceActivityPageV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialResourceActivityReadInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inReadSnapshot(tx => readTeamCredentialActivityInTx(tx, {
            actorAccountId: request.userId,
            resourceId: body.data.resourceId,
            cursor: body.data.cursor,
            limit: body.data.limit,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }));
        if (!result.ok) return fail(reply, result.error);
        return reply.send(TeamCredentialResourceActivityPageV1Schema.parse(result.page));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.limits.list", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialUsageLimitListInputV1Schema, response: { 200: TeamCredentialUsageLimitListOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_limit");
        const body = TeamCredentialUsageLimitListInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_limit");
        const result = await inReadSnapshot(tx => listTeamCredentialUsageLimitsInTx(tx, {
            actorAccountId: request.userId,
            resourceId: body.data.resourceId,
            cursor: body.data.cursor,
            limit: body.data.limit,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }));
        if (!result.ok) return fail(reply, result.error);
        return reply.send(TeamCredentialUsageLimitListOutputV1Schema.parse({
            limits: result.limits,
            nextCursor: result.nextCursor,
        }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.limits.upsert", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialUsageLimitUpsertInputV1Schema, response: { 200: TeamCredentialUsageLimitUpsertOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_limit");
        const body = TeamCredentialUsageLimitUpsertInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_limit");
        const result = await inTx(tx => upsertTeamCredentialUsageLimitInTx(tx, {
            actorAccountId: request.userId,
            body: body.data,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }), { isolationLevel: "Serializable" /* Limit mutation participates in the read-usage-then-admit quota family. */ });
        if (!result.ok) return fail(reply, result.error);
        return reply.send(TeamCredentialUsageLimitUpsertOutputV1Schema.parse({
            resourceId: result.resourceId,
            revision: result.revision,
            limit: result.limit,
        }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.limits.delete", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialUsageLimitDeleteInputV1Schema, response: { 200: TeamCredentialResourceMutationResultV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_limit");
        const body = TeamCredentialUsageLimitDeleteInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_limit");
        const result = await inTx(tx => deleteTeamCredentialUsageLimitInTx(tx, {
            actorAccountId: request.userId,
            body: body.data,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }), { isolationLevel: "ReadCommitted" /* Exclusive complete Account admission precedes Team/resource locks and revision-fenced limit removal. */ });
        if (!result.ok) return fail(reply, result.error);
        return reply.send({ resourceId: result.resourceId, revision: result.revision });
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.usage.query", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialUsageQueryInputV1Schema, response: { 200: TeamCredentialUsageQueryResultV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialUsageQueryInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await queryTeamCredentialUsage(
            request.userId,
            body.data,
            readTeamOperationAuthenticationFromRequest(request),
        );
        if ("ok" in result && !result.ok) return fail(reply, result.error);
        return reply.send(result);
    });

    // One admission decision for the external Provider API family, taken by the
    // shared policy owner: it already reads the `teams.credentialResources
    // .externalApi` bit fail-closed and only narrows further on deployment
    // readiness (public HTTPS base URL). A second route-app feature gate in
    // front of it could answer nothing this one does not, so the family keeps a
    // single decision-maker — the same shape the sibling external Provider API
    // routes use.
    const requireExternalApiDeploymentReadiness = async (request: object, reply: ErrorReply) => {
        const availability = resolveTeamCredentialExternalApiAvailability(
            resolveServerFeaturesForGating(await readHomeEffectiveEnv({ env, request })),
        );
        if (!availability.available) {
            // This is the deployment's public readiness answer. It contains
            // no facts about the Team or the requested credential.
            return reply.code(503).send({
                error: "feature_disabled",
                ...(availability.reason === "feature_disabled" ? {} : { externalApiUnavailableReason: availability.reason }),
            });
        }
    };

    routes.post(homeDomainActionPathForMethod("teams.credentials.externalKeys.create", "POST"), {
        preHandler: [requireExternalApiDeploymentReadiness, app.authenticate], attachValidation: true,
        schema: { body: TeamCredentialExternalApiKeyCreateInputV1Schema, response: { 200: TeamCredentialExternalApiKeyCreateOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialExternalApiKeyCreateInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inTx(tx => createTeamCredentialExternalApiKeyInTx(tx, {
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            ...body.data,
        }), { isolationLevel: "Serializable" /* Key creation participates in resource currentness and membership/audience revocation. */ });
        if (!result.ok) return fail(reply, result.error);
        return reply.send(TeamCredentialExternalApiKeyCreateOutputV1Schema.parse({ token: result.token, key: result.key }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.externalKeys.authorize", "POST"), {
        preHandler: [requireExternalApiDeploymentReadiness, app.authenticate], attachValidation: true,
        schema: { body: TeamCredentialExternalApiKeyAuthorizeInputV1Schema, response: { 200: TeamCredentialExternalApiKeyAuthorizeOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialExternalApiKeyAuthorizeInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inTx(tx => authorizeTeamCredentialExternalApiKeyInTx(tx, {
            actorAccountId: request.userId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
            ...body.data,
        }), { isolationLevel: "Serializable" /* Key authorization participates in resource currentness and membership/audience revocation. */ });
        if (!result.ok) return fail(reply, result.error);
        return reply.send(TeamCredentialExternalApiKeyAuthorizeOutputV1Schema.parse({ key: result.key }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.externalKeys.list", "POST"), {
        preHandler: [requireExternalApiDeploymentReadiness, app.authenticate], attachValidation: true,
        schema: { body: TeamCredentialExternalApiKeyListInputV1Schema, response: { 200: TeamCredentialExternalApiKeyListOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialExternalApiKeyListInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inReadSnapshot(tx => listTeamCredentialExternalApiKeysInTx(tx, {
            actorAccountId: request.userId,
            resourceId: body.data.resourceId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }));
        if (!result.ok) return fail(reply, result.error);
        return reply.send(TeamCredentialExternalApiKeyListOutputV1Schema.parse({ keys: result.keys }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.externalKeys.revoke", "POST"), {
        preHandler: [requireExternalApiDeploymentReadiness, app.authenticate], attachValidation: true,
        schema: { body: TeamCredentialExternalApiKeyRevokeInputV1Schema, response: { 200: TeamCredentialExternalApiKeyRevokeOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialExternalApiKeyRevokeInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inTx(tx => revokeTeamCredentialExternalApiKeyInTx(tx, {
            actorAccountId: request.userId,
            resourceId: body.data.resourceId,
            keyId: body.data.keyId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }), { isolationLevel: "ReadCommitted" /* Exclusive complete Account admission precedes Team/resource locks and the key census. */ });
        if (!result.ok) return fail(reply, result.error);
        return reply.send(TeamCredentialExternalApiKeyRevokeOutputV1Schema.parse({ keyId: result.keyId, revoked: result.revoked }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.externalKeys.revokeAll", "POST"), {
        preHandler: [requireExternalApiDeploymentReadiness, app.authenticate], attachValidation: true,
        schema: { body: TeamCredentialExternalApiKeyRevokeAllInputV1Schema, response: { 200: TeamCredentialExternalApiKeyRevokeAllOutputV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialExternalApiKeyRevokeAllInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inTx(tx => revokeAllTeamCredentialExternalApiKeysInTx(tx, {
            actorAccountId: request.userId,
            resourceId: body.data.resourceId,
            authentication: readTeamOperationAuthenticationFromRequest(request),
        }), { isolationLevel: "ReadCommitted" /* Exclusive complete Account admission fences concurrently admitted keys before the census. */ });
        if (!result.ok) return fail(reply, result.error);
        return reply.send(TeamCredentialExternalApiKeyRevokeAllOutputV1Schema.parse({ resourceId: result.resourceId, revokedCount: result.revokedCount }));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.create", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceCreateInputV1Schema, response: { 200: TeamCredentialResourceSummaryV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialResourceCreateInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await (async () => {
            try {
                let requestPolicySupport: TeamCredentialRequestPolicySupportEvidence | undefined;
                const attempt = async () => await inTx(async tx => {
                    const created = await createTeamCredentialResourceInTx(tx, {
                        actorAccountId: request.userId,
                        authentication: readTeamOperationAuthenticationFromRequest(request),
                        requestPolicySupport,
                        ...body.data,
                    });
                    if (!created.ok) return created;
                    const projected = await projectTeamCredentialResourceSummaryInTx(tx, created.resourceId, request.userId);
                    if (!projected.ok) throw new TeamCredentialCreateProjectionFailure(projected.error);
                    return { ok: true as const, resource: projected.resource };
                }, { isolationLevel: "ReadCommitted" /* Exclusive complete Team/recipient admission precedes source, audience and broker currentness reads. */ });
                let attempted = await attempt();
                if (!attempted.ok && attempted.error === "update_required" && body.data.requestPolicy !== null) {
                    const prepared = await inTx(tx => prepareTeamCredentialRequestPolicySupportInTx(tx, {
                        actorAccountId: request.userId,
                        authentication: readTeamOperationAuthenticationFromRequest(request),
                        scope: "source_draft",
                        teamId: body.data.teamId,
                        source: body.data.source,
                        brokerPlacement: body.data.brokerPlacement,
                    }));
                    if (!prepared.ok) {
                        if ("error" in prepared) return { ok: false as const, error: prepared.error };
                        return {
                            ok: false as const,
                            error: prepared.unavailable === 'connected_service_credential_reconnect_required'
                                ? prepared.unavailable : prepared.unavailable === "broker_unavailable"
                                ? "broker_unavailable" as const
                                : prepared.unavailable === "source_unavailable"
                                    ? "source_replaced_or_missing" as const
                                    : "update_required" as const,
                        };
                    }
                    const support = await resolveTeamCredentialRequestPolicySupport(app, prepared);
                    if (support.status !== "available") {
                        return {
                            ok: false as const,
                            error: support.reason === 'connected_service_credential_reconnect_required'
                                ? support.reason : support.reason === "broker_unavailable"
                                ? "broker_unavailable" as const
                                : support.reason === "source_unavailable"
                                    ? "source_replaced_or_missing" as const
                                    : "update_required" as const,
                        };
                    }
                    requestPolicySupport = {
                        source: prepared.source,
                        sourceCurrentness: prepared.sourceCurrentness,
                        models: support.models,
                    };
                    attempted = await attempt();
                }
                return attempted;
            } catch (cause) {
                if (cause instanceof TeamCredentialCreateProjectionFailure) {
                    fail(reply, cause.code);
                    return null;
                }
                throw cause;
            }
        })();
        if (result === null) return;
        if (!result.ok) return fail(reply, result.error, 'message' in result && typeof result.message === 'string' ? result.message : undefined);
        const [resource] = await projectTeamCredentialBrokerAdministrationReadiness(app, request.userId, [result.resource]);
        return reply.send(resource!);
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.audience.set", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceAudienceInputV1Schema, response: { 200: TeamCredentialResourceMutationResultV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialResourceAudienceInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inTx(async tx => {
            const changed = await setTeamCredentialAudienceInTx(tx, {
                actorAccountId: request.userId,
                input: body.data,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            });
            return changed.ok
                ? { resourceId: changed.resourceId, revision: changed.revision }
                : changed;
        }, { isolationLevel: "ReadCommitted" /* The canonical Team guard serializes fresh audience authority and recipient cleanup with material production. */ });
        if ('ok' in result && !result.ok) return fail(reply, result.error, 'message' in result && typeof result.message === 'string' ? result.message : undefined);
        return reply.send(TeamCredentialResourceMutationResultV1Schema.parse(result));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.update", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceUpdateInputV1Schema, response: { 200: TeamCredentialResourceMutationResultV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialResourceUpdateInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const proposedRequestPolicy = body.data.replacement?.requestPolicy ?? body.data.requestPolicy;
        const attempt = async (requestPolicySupport?: TeamCredentialRequestPolicySupportEvidence) => await inTx(async tx => {
            const changed = await updateTeamCredentialResourceInTx(tx, {
                actorAccountId: request.userId,
                patch: body.data,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                requestPolicySupport,
            });
            return changed.ok
                ? { resourceId: changed.resourceId, revision: changed.revision }
                : changed;
        }, { isolationLevel: "ReadCommitted" /* The canonical Team guard and resource CAS precede fresh authority and material withdrawal. */ });
        let result = await attempt();
        if ("ok" in result && !result.ok && result.error === "update_required"
            && proposedRequestPolicy !== undefined && proposedRequestPolicy !== null) {
            const prepared = await inTx(tx => prepareTeamCredentialRequestPolicySupportInTx(tx, {
                actorAccountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                scope: "resource",
                resourceId: body.data.resourceId,
                ...(body.data.replacement?.custodian
                    ? {
                        custodian: {
                            source: body.data.replacement.custodian.source,
                            brokerPlacement: body.data.replacement.custodian.brokerPlacement,
                        },
                    }
                    : {}),
            }));
            if (!prepared.ok && "error" in prepared) return fail(reply, prepared.error);
            if (!prepared.ok && prepared.unavailable === 'connected_service_credential_reconnect_required') return fail(reply, prepared.unavailable);
            if (prepared.ok) {
                const support = await resolveTeamCredentialRequestPolicySupport(app, prepared);
                if (support.status === 'unavailable' && support.reason === 'connected_service_credential_reconnect_required') return fail(reply, support.reason);
                if (support.status === "available") {
                    result = await attempt({
                        source: prepared.source,
                        sourceCurrentness: prepared.sourceCurrentness,
                        models: support.models,
                    });
                }
            }
        }
        if ('ok' in result && !result.ok) return fail(reply, result.error, 'message' in result && typeof result.message === 'string' ? result.message : undefined);
        return reply.send(TeamCredentialResourceMutationResultV1Schema.parse(result));
    });

    routes.post(homeDomainActionPathForMethod("teams.credentials.delete", "POST"), {
        preHandler: app.authenticate, attachValidation: true,
        schema: { body: TeamCredentialResourceDeleteInputV1Schema, response: { 200: TeamCredentialResourceMutationResultV1Schema, ...errors } },
    }, async (request, reply) => {
        if (request.validationError) return fail(reply, "invalid_resource_input");
        const body = TeamCredentialResourceDeleteInputV1Schema.safeParse(request.body);
        if (!body.success) return fail(reply, "invalid_resource_input");
        const result = await inTx(async tx => {
            const deleted = await deleteTeamCredentialResourceInTx(tx, {
                actorAccountId: request.userId,
                ...body.data,
                authentication: readTeamOperationAuthenticationFromRequest(request),
            });
            return deleted.ok ? { ok: true as const, result: { resourceId: body.data.resourceId, revision: body.data.expectedRevision } } : deleted;
        }, { transactionClass: "teams.credentials.delete", isolationLevel: "ReadCommitted" /* Exclusive complete Account admission precedes Team/resource locks and currentness reads. */ });
        if (!result.ok) return fail(reply, result.error);
        return reply.send(result.result);
    });
}
