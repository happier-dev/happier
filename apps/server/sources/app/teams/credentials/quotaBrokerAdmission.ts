import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod/mini';

import {
    deriveBoxPublicKeyFromEd25519PublicKey, deriveBoxPublicKeyFromSeed, deriveBoxSecretKeyFromSeed,
    openBoxBundleWithSecretKey, sealBoxBundle,
} from '@happier-dev/protocol/crypto/boxBundle';
import { intersectComparableQuotaFreshness, mergeComparableQuotaWindows, projectComparableQuotaContribution } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import { selectConnectedServiceQuotaMetersForLimitSelection } from '@happier-dev/protocol/connect/connectedServiceQuotaLimitSelection';
import type { ConnectedServiceQuotaLimitSelectionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type {
    ProviderAccountUsageSessionTeamQuotaQueryV1, ProviderAccountUsageSessionTeamQuotaSelectionV1,
} from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import {
    PROVIDER_BROKER_QUOTA_ROUTE_AUDIENCE_V4,
    type ProviderBrokerQuotaOpenRequestV4, type ProviderBrokerQuotaOpenResponseV4, type ProviderBrokerQuotaRouteV4,
    type ProviderBrokerQuotaAdmissionResponseV4, type SignedProviderBrokerQuotaRouteGrantV4, type WithBrokerQuotaFreshness,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { hasCurrentSessionScopedMachineAccessInTx } from '@/app/api/socket/sessionScopedBinding';
import { readQualifiedConnectedAccountUsageRecordWithSource } from '@/app/api/routes/connect/qualifiedConnectedAccounts/usageRepository';
import { signProviderBrokerQuotaRouteGrantV4 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { classifyMachineDaemonPresence } from '@/app/machines/machineDaemonPresence';
import { admitProviderBrokerTopology, readProviderBrokerInitiatorEndpointInTx } from '@/app/providers/brokerConsumerAdmission';
import { inReadSnapshot, type Tx } from '@/storage/inTx';

import {
    groupTeamCredentialBrokerPlacementResources, readTeamCredentialBrokerPresenceDemand,
    resolveTeamCredentialBrokerPlacementInTx, selectTeamCredentialBrokerPoolMachine,
} from './brokerPlacementResolver';
import { resolveTeamCredentialBrokerMachinePresentInTx } from './brokerMachineEligibility';
import type { TeamCredentialProviderBrokerOpenInput } from './providerBrokerAdmission';
import {
    resolveTeamCredentialEntitlementForResourceInTx,
    TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
} from './resourceAccess';
import { resolveTeamCredentialResourceSourceInTx } from './resourceSourceResolver';
import { readOwnedAcceptedSessionTeamCredentialProviderModelBindingInTx } from './sessionBinding';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';

type Failure = Extract<ProviderBrokerQuotaOpenResponseV4, { ok: false }>;
type Source = Exclude<TeamCredentialSourceBindingV1, { kind: 'provider_connection' }>;

/** The Team quota decision for one share: the actor's entitlement and the share's visible source binding. */
async function readEntitledQuotaResourceInTx(tx: Tx, input: Readonly<{ actorAccountId: string; resourceId: string }>) {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: {
            ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
            brokerMachineId: true, brokerPoolId: true,
            quotaVisible: true, sourceBindingJson: true, custodianAccount: { select: { encryptionMode: true } },
        },
    });
    if (!resource) return { ok: false, reasonCode: 'access_removed' } as const;
    const entitlement = await resolveTeamCredentialEntitlementForResourceInTx(tx, {
        resource, accountId: input.actorAccountId,
    });
    if (!entitlement.ok) {
        const reasonCode = entitlement.reason === 'access_removed' || entitlement.reason === 'disabled'
            || entitlement.reason === 'team_seat_required'
            ? entitlement.reason : 'quota_unavailable';
        return { ok: false, reasonCode } as const;
    }
    if (!resource.quotaVisible) return { ok: false, reasonCode: 'quota_hidden' } as const;
    const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!source.success || source.data.kind === 'provider_connection') {
        return { ok: false, reasonCode: 'quota_unavailable' } as const;
    }
    return { ok: true, resource, source: source.data } as const;
}

async function readQuotaSourceInTx(tx: Tx, input: Readonly<{ actorAccountId: string; resourceId: string }>) {
    const entitled = await readEntitledQuotaResourceInTx(tx, input);
    if (!entitled.ok) return entitled;
    const currentness = await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: entitled.resource.custodianAccountId, source: entitled.source,
    });
    if (currentness.status !== 'current') return { ok: false, reasonCode: 'quota_unavailable' } as const;
    return { ...entitled, current: currentness.requestPolicyCurrentness } as const;
}

type AdmittedSource = Extract<Awaited<ReturnType<typeof readQuotaSourceInTx>>, { ok: true }>;

function readQuotaPoolLayout(root: AdmittedSource) {
    if (root.current.kind !== 'connected_pool') return { upstreamIds: [], rootHasLocalMembers: true };
    const enabled = root.current.snapshot.members.filter(member => member.enabled);
    return {
        upstreamIds: [...new Set(enabled.flatMap(member => 'teamCredential' in member ? [member.teamCredential.resourceId] : []))],
        rootHasLocalMembers: enabled.some(member => 'account' in member),
    };
}

const QuotaAdmissionWitnessSchema = z.strictObject({
    rootRevision: z.int(),
    sources: z.array(z.strictObject({ resourceId: z.string(), revision: z.int() })).check(z.minLength(1)),
    targetBoxPublicKey: z.string().check(z.base64()),
});

function deriveQuotaAdmissionBoxSeed(signingSecretKey: Uint8Array): Uint8Array {
    return createHmac('sha256', signingSecretKey.subarray(0, 32)).update('happier-provider-broker-quota-admission-v4').digest();
}

export async function admitTeamCredentialQuotaRead(input: Readonly<{
    authenticatedBrokerAccountId: string;
    authority: SignedProviderBrokerQuotaRouteGrantV4;
    signingSecretKey: Uint8Array;
    verifyAuthority(authority: SignedProviderBrokerQuotaRouteGrantV4): boolean;
}>): Promise<ProviderBrokerQuotaAdmissionResponseV4> {
    if (!input.verifyAuthority(input.authority)) return { ok: false, reasonCode: 'invalid_request' };
    const grant = input.authority.payload;
    if (input.authenticatedBrokerAccountId !== grant.target.custodianAccountId) {
        return { ok: false, reasonCode: 'resource_forbidden' };
    }
    const plaintext = openBoxBundleWithSecretKey({
        bundle: Buffer.from(grant.sealedAdmission, 'base64'),
        recipientSecretKey: deriveBoxSecretKeyFromSeed(deriveQuotaAdmissionBoxSeed(input.signingSecretKey)),
    });
    if (!plaintext) return { ok: false, reasonCode: 'invalid_request' };
    const witness = QuotaAdmissionWitnessSchema.parse(JSON.parse(Buffer.from(plaintext).toString('utf8')));
    const actorAccountId = grant.initiator.accountId;
    // The signed grant carries the Home-sealed witness of the shares admitted at open,
    // so pool layout, source currentness and Session placement are not decided again.
    // This second call applies only the current Team quota decision (SEC72): the
    // actor's entitlement and the witnessed revisions of every share.
    const admission = await inReadSnapshot(async tx => {
        const root = await readEntitledQuotaResourceInTx(tx, { actorAccountId, resourceId: grant.resourceId });
        if (!root.ok) return root;
        const extraIds = [...new Set(witness.sources.map(s => s.resourceId).filter(id => id !== grant.resourceId))];
        const extraById = new Map(await Promise.all(extraIds.map(async resourceId =>
            [resourceId, await readEntitledQuotaResourceInTx(tx, { actorAccountId, resourceId })] as const)));
        const sources: Source[] = [];
        for (const { resourceId, revision } of witness.sources) {
            const source = resourceId === grant.resourceId ? root : extraById.get(resourceId)!;
            if (!source.ok) return source;
            if (source.resource.revision !== revision || source.resource.custodianAccountId !== grant.target.custodianAccountId
                || source.resource.custodianAccount.encryptionMode !== 'e2ee') {
                return { ok: false, reasonCode: 'quota_unavailable' } as const;
            }
            sources.push(source.source);
        }
        if (root.resource.revision !== witness.rootRevision) return { ok: false, reasonCode: 'quota_unavailable' } as const;
        return { ok: true, sources } as const;
    });
    if (!admission.ok) return admission;
    return { ok: true, sealedSources: Buffer.from(sealBoxBundle({
        plaintext: Buffer.from(JSON.stringify(admission.sources)),
        recipientPublicKey: Buffer.from(witness.targetBoxPublicKey, 'base64'),
        randomBytes,
    })).toString('base64') };
}

async function readPlainContribution(
    tx: Tx,
    admitted: AdmittedSource,
    nowMs: number,
    quotaLimitSelection?: ConnectedServiceQuotaLimitSelectionV1,
) {
    const { resource, source, current } = admitted;
    const refs = source.kind === 'connected_account'
        ? [source.target.account]
        : current.kind === 'connected_pool'
            ? current.snapshot.members.flatMap(member => member.enabled && 'account' in member ? [member.account] : [])
            : [];
    const snapshots = await Promise.all(refs.map(async ref => {
        const stored = await readQualifiedConnectedAccountUsageRecordWithSource({ accountId: resource.custodianAccountId, ref }, tx);
        if (stored.status !== 'resolved' || stored.record.payloadMode !== 'plain_json_v1' || !stored.record.snapshot) return [];
        const snapshot = stored.record.snapshot;
        return [{ snapshot, meters: selectConnectedServiceQuotaMetersForLimitSelection(snapshot.meters, quotaLimitSelection) }];
    }));
    return projectComparableQuotaContribution(snapshots.flat(), nowMs);
}

type TeamCredentialQuotaBrokerContext = Readonly<{
    actorAccountId: string;
    readCurrentPresence: TeamCredentialProviderBrokerOpenInput['readCurrentPresence'];
    nowMs: number;
    grantId: string;
    signingKey?: Readonly<{ keyId: string; secretKey: Uint8Array }>;
    signal: AbortSignal;
}>;

type TeamCredentialQuotaResourceRequest = Readonly<{
    request: ProviderBrokerQuotaOpenRequestV4;
}>;
type TeamCredentialQuotaSessionRequest = Readonly<{
    query: ProviderAccountUsageSessionTeamQuotaQueryV1;
}>;
type SessionQuotaOpenResult = WithBrokerQuotaFreshness<ProviderBrokerQuotaOpenResponseV4
    | Readonly<{ ok: false; reasonCode: 'not_bound' }>> & Readonly<{ selection?: ProviderAccountUsageSessionTeamQuotaSelectionV1 }>;

export function openTeamCredentialQuotaBroker(input: TeamCredentialQuotaBrokerContext & TeamCredentialQuotaResourceRequest):
    Promise<WithBrokerQuotaFreshness<ProviderBrokerQuotaOpenResponseV4>>;
export function openTeamCredentialQuotaBroker(input: TeamCredentialQuotaBrokerContext & TeamCredentialQuotaSessionRequest):
    Promise<SessionQuotaOpenResult>;
export async function openTeamCredentialQuotaBroker(
    input: TeamCredentialQuotaBrokerContext & (TeamCredentialQuotaResourceRequest | TeamCredentialQuotaSessionRequest),
): Promise<SessionQuotaOpenResult> {
    input.signal.throwIfAborted();
    const admitted = await inReadSnapshot(async tx => {
        const fromSession = 'query' in input;
        let request: ProviderBrokerQuotaOpenRequestV4;
        if (fromSession) {
            // Read the owner's accepted selection and admit its quota in the same snapshot.
            const { sessionId, initiatorMachineId } = input.query;
            const selected = await readOwnedAcceptedSessionTeamCredentialProviderModelBindingInTx(tx, {
                accountId: input.actorAccountId, sessionId,
            });
            if (!selected.ok) return { ok: false, reasonCode: 'resource_forbidden' } as const;
            if (selected.binding?.deliveryMode !== 'brokered' || !selected.binding.resourceId) {
                return { ok: false, reasonCode: 'not_bound' } as const;
            }
            request = { v: 4, resourceId: selected.binding.resourceId, initiatorMachineId, consumer: { kind: 'quota_read', sessionId } };
        } else {
            request = input.request;
        }
        const root = await readQuotaSourceInTx(tx, { actorAccountId: input.actorAccountId, resourceId: request.resourceId });
        if (!root.ok) return root satisfies Failure;
        const { upstreamIds, rootHasLocalMembers } = readQuotaPoolLayout(root);
        const upstream = await Promise.all(upstreamIds.map(resourceId => readQuotaSourceInTx(tx, {
            actorAccountId: input.actorAccountId, resourceId,
        })));
        // A pool share never delegates the pool owner's upstream permission.
        // Individually inaccessible members contribute nothing.
        const sources = [...(rootHasLocalMembers ? [root] : []), ...upstream.flatMap(source =>
            source.ok && source.source.kind === 'connected_account' ? [source] : [])];
        if (sources.length === 0) {
            return upstream.find(source => !source.ok) ?? { ok: false, reasonCode: 'quota_unavailable' } as const;
        }
        const selection = fromSession ? {
            resourceId: root.resource.id,
            service: root.source.kind === 'connected_account' ? root.source.target.account.service : root.source.target.service,
        } : undefined;
        const e2ee = sources.filter(({ resource }) => resource.custodianAccount.encryptionMode === 'e2ee');
        const plain = sources.filter(({ resource }) => resource.custodianAccount.encryptionMode === 'plain');
        let initiator = null;
        if (e2ee.length > 0) {
            const machineId = request.initiatorMachineId;
            if (!machineId) return { ok: false, reasonCode: 'machine_required', ...(selection ? { selection } : {}) } as const;
            const sessionId = request.consumer.sessionId ?? null;
            if (sessionId && !await hasCurrentSessionScopedMachineAccessInTx({
                tx, accountId: input.actorAccountId, machineId, sessionId,
            })) return { ok: false, reasonCode: 'resource_forbidden' } as const;
            const endpoint = await readProviderBrokerInitiatorEndpointInTx(tx, {
                accountId: input.actorAccountId, machineId, sessionId,
            });
            if (!endpoint) return { ok: false, reasonCode: 'quota_unavailable', reason: 'no_online_machine' } as const;
            initiator = { machineId, endpoint };
        }
        const quotaLimitSelection = root.current.kind === 'connected_pool' ? root.current.snapshot.quotaLimitSelection : undefined;
        // Plain usage and share currentness belong to one read snapshot. The
        // Home never touches quota records owned by an E2EE custodian here.
        const plainContributions = await Promise.all(plain.map(source =>
            readPlainContribution(tx, source, input.nowMs, quotaLimitSelection)));
        const plainWindows = mergeComparableQuotaWindows(plainContributions.flatMap(contribution => contribution.windows))
            .map(({ key: _key, estimated: _estimated, observations, ...window }) => ({
                ...window, observations: initiator ? observations : 1,
            }));
        const freshness = intersectComparableQuotaFreshness(plainContributions);
        return { ok: true, request, root, e2ee, plainWindows, freshness, initiator, quotaLimitSelection, selection } as const;
    });
    if (!admitted.ok) return admitted;
    const { request, plainWindows, freshness, quotaLimitSelection, selection } = admitted;
    if (!admitted.initiator) return plainWindows.length === 0
        ? { ok: false, reasonCode: 'quota_unavailable' }
        : { ok: true, routes: [], plainWindows, freshness, ...(selection ? { selection } : {}) };

    const signingKey = input.signingKey;
    if (!signingKey) return { ok: false, reasonCode: 'update_required' };
    const { machineId, endpoint } = admitted.initiator;
    const initiator = { accountId: input.actorAccountId, machineId, endpointId: endpoint.endpointId };
    const byCustodian = new Map<string, AdmittedSource[]>();
    for (const source of admitted.e2ee) {
        const custodian = source.resource.custodianAccountId;
        const sources = byCustodian.get(custodian);
        if (sources) sources.push(source);
        else byCustodian.set(custodian, [source]);
    }
    const routed = await Promise.all(Array.from(byCustodian, async ([custodianAccountId, sources]): Promise<ProviderBrokerQuotaRouteV4 | Failure> => {
        // The resolver inputs are shared by all sources at a placement. First occurrence
        // order preserves presence demand, refusal precedence and candidate ordering.
        const placementGroups = groupTeamCredentialBrokerPlacementResources(sources.map(({ resource }) => resource));
        const demandedMachines = await Promise.all(placementGroups.map(({ resource }) => readTeamCredentialBrokerPresenceDemand({ resource })));
        const presence = await input.readCurrentPresence({
            initiatorAccountId: endpoint.custodianAccountId, initiatorMachineId: initiator.machineId,
            brokerAccountId: custodianAccountId, brokerMachineIds: [...new Set(demandedMachines.flat())],
        }).catch(() => null);
        input.signal.throwIfAborted();
        if (!presence) return { ok: false, reasonCode: 'broker_unavailable' };
        if (classifyMachineDaemonPresence(presence.initiatorPresence, machineId) !== 'connected') {
            return { ok: false, reasonCode: 'quota_unavailable', reason: 'no_online_machine' };
        }
        const brokerage = await inReadSnapshot(async tx => {
            const placements = await Promise.all(placementGroups.map(({ resource }) => resolveTeamCredentialBrokerPlacementInTx(tx, {
                resource, presence: presence.brokerPresence, requestKey: input.grantId,
                poolInitiator: initiator, requiredProtocolVersion: 4,
            })));
            const candidates: Set<string>[] = [];
            for (const placement of placements) {
                if (!placement.ok) return { ok: false, reasonCode: placement.error === 'update_required'
                    ? 'update_required' : 'broker_unavailable' } as const;
                candidates.push(new Set(placement.poolSnapshot ? placement.candidateMachineIds
                    : placement.broker ? [placement.broker.machineId] : []));
            }
            const first = placements[0];
            if (!first?.ok) return { ok: false, reasonCode: 'broker_unavailable' } as const;
            const common = [...(candidates[0] ?? new Set<string>())]
                .filter(machineId => candidates.every(set => set.has(machineId)));
            // A custodian projects a single subtotal. Composing separate responses would
            // expose one share's capacity to a recipient that only sees a pooled resource.
            const machineId = first.broker && common.includes(first.broker.machineId) ? first.broker.machineId
                : first.poolSnapshot ? selectTeamCredentialBrokerPoolMachine({
                    snapshot: first.poolSnapshot, candidateMachineIds: common, requestKey: input.grantId,
                }) : null;
            if (!machineId) return { ok: false, reasonCode: 'broker_unavailable' } as const;
            const target = first.broker?.machineId === machineId ? first.broker
                : await resolveTeamCredentialBrokerMachinePresentInTx(tx, {
                    custodianAccountId, brokerMachineId: machineId, presence: presence.brokerPresence, requiredProtocolVersion: 4,
                }).then(result => result.ok ? result : null);
            const machine = target && await tx.machine.findUnique({
                where: { accountId_id: { accountId: custodianAccountId, id: machineId } },
                select: { installationPublicKey: true },
            });
            return { ok: true, target, installationPublicKey: machine?.installationPublicKey } as const;
        });
        if (!brokerage.ok) return brokerage;
        const { target, installationPublicKey } = brokerage;
        const targetEndpoint = target?.endpointAuthority;
        if (!target || !targetEndpoint || !installationPublicKey || !admitProviderBrokerTopology(initiator, {
            machineId: target.machineId, endpointId: targetEndpoint.endpointId,
        }).ok) return { ok: false, reasonCode: 'broker_unavailable' };
        let authority;
        try {
            // The recipient routes only the opaque grant. Home re-admits these
            // exact shares before it seals any source binding to the broker.
            const witness = {
                rootRevision: admitted.root.resource.revision,
                sources: sources.map(({ resource }) => ({ resourceId: resource.id, revision: resource.revision })),
                targetBoxPublicKey: Buffer.from(deriveBoxPublicKeyFromEd25519PublicKey(installationPublicKey)).toString('base64'),
            } satisfies z.infer<typeof QuotaAdmissionWitnessSchema>;
            const sealedAdmission = Buffer.from(sealBoxBundle({
                plaintext: Buffer.from(JSON.stringify(witness)),
                recipientPublicKey: deriveBoxPublicKeyFromSeed(deriveQuotaAdmissionBoxSeed(signingKey.secretKey)),
                randomBytes,
            })).toString('base64');
            authority = signProviderBrokerQuotaRouteGrantV4({ signingKey, payload: {
                v: 4, grantId: input.grantId, aud: PROVIDER_BROKER_QUOTA_ROUTE_AUDIENCE_V4,
                issuedAt: input.nowMs, expiresAt: input.nowMs + DIRECT_ROUTE_GRANT_TTL_MS.directTcpTunnel,
                teamId: admitted.root.resource.teamId, resourceId: request.resourceId,
                sealedAdmission, consumer: request.consumer, initiator,
                target: { custodianAccountId, machineId: target.machineId, endpointId: targetEndpoint.endpointId },
                ...(quotaLimitSelection ? { quotaLimitSelection } : {}),
            } });
        } catch {
            return { ok: false, reasonCode: 'quota_unavailable' };
        }
        return { authority, target: { custodianAccountId,
            brokerMachineId: target.machineId, endpointId: targetEndpoint.endpointId, endpointRevision: targetEndpoint.revision,
            endpoint: { endpointId: targetEndpoint.endpointId,
                ...(targetEndpoint.relayUrls ? { relayUrls: [...targetEndpoint.relayUrls] } : {}),
                ...(targetEndpoint.directAddresses ? { directAddresses: [...targetEndpoint.directAddresses] } : {}) },
        } };
    }));
    input.signal.throwIfAborted();
    const failure = routed.find(result => 'ok' in result);
    if (failure && 'ok' in failure) return failure;
    return { ok: true, routes: routed.filter(result => !('ok' in result)), plainWindows, freshness, ...(selection ? { selection } : {}) };
}
