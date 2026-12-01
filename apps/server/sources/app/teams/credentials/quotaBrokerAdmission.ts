import { randomBytes } from 'node:crypto';

import { deriveBoxPublicKeyFromEd25519PublicKey, sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { mergeComparableQuotaWindows, projectComparableQuotaContribution } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import { selectConnectedServiceQuotaMetersForLimitSelection } from '@happier-dev/protocol/connect/connectedServiceQuotaLimitSelection';
import type { ConnectedServiceQuotaLimitSelectionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import {
    PROVIDER_BROKER_QUOTA_ROUTE_AUDIENCE_V4,
    type ProviderBrokerQuotaOpenRequestV4, type ProviderBrokerQuotaOpenResponseV4, type ProviderBrokerQuotaRouteV4,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { hasCurrentSessionScopedMachineAccessInTx } from '@/app/api/socket/sessionScopedBinding';
import { readQualifiedConnectedAccountUsageRecordWithSource } from '@/app/api/routes/connect/qualifiedConnectedAccounts/usageRepository';
import { signProviderBrokerQuotaRouteGrantV4 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { classifyMachineDaemonPresence } from '@/app/machines/machineDaemonPresence';
import { admitProviderBrokerTopology, readProviderBrokerInitiatorEndpointInTx } from '@/app/providers/brokerConsumerAdmission';
import { inReadSnapshot, type Tx } from '@/storage/inTx';

import {
    readTeamCredentialBrokerPresenceDemand, resolveTeamCredentialBrokerPlacementInTx, selectTeamCredentialBrokerPoolMachine,
} from './brokerPlacementResolver';
import { resolveTeamCredentialBrokerMachinePresentInTx } from './brokerMachineEligibility';
import type { TeamCredentialProviderBrokerOpenInput } from './providerBrokerAdmission';
import { resolveTeamCredentialEntitlementInTx } from './resourceAccess';
import { resolveTeamCredentialResourceSourceInTx } from './resourceSourceResolver';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';

type Failure = Extract<ProviderBrokerQuotaOpenResponseV4, { ok: false }>;
type Source = Exclude<TeamCredentialSourceBindingV1, { kind: 'provider_connection' }>;

async function readQuotaSourceInTx(tx: Tx, input: Readonly<{ actorAccountId: string; resourceId: string }>) {
    const entitlement = await resolveTeamCredentialEntitlementInTx(tx, {
        accountId: input.actorAccountId, resourceId: input.resourceId,
    });
    if (!entitlement.ok) {
        const reasonCode = entitlement.reason === 'access_removed' || entitlement.reason === 'disabled'
            ? entitlement.reason : 'quota_unavailable';
        return { ok: false, reasonCode } as const;
    }
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: {
            id: true, teamId: true, custodianAccountId: true, brokerMachineId: true, brokerPoolId: true,
            quotaVisible: true, sourceBindingJson: true, custodianAccount: { select: { encryptionMode: true } },
        },
    });
    if (!resource) return { ok: false, reasonCode: 'access_removed' } as const;
    if (!resource.quotaVisible) return { ok: false, reasonCode: 'quota_hidden' } as const;
    const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!source.success || source.data.kind === 'provider_connection') {
        return { ok: false, reasonCode: 'quota_unavailable' } as const;
    }
    const currentness = await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: resource.custodianAccountId, source: source.data,
    });
    if (currentness.status !== 'current') return { ok: false, reasonCode: 'quota_unavailable' } as const;
    return { ok: true, resource, source: source.data, current: currentness.requestPolicyCurrentness } as const;
}

type AdmittedSource = Extract<Awaited<ReturnType<typeof readQuotaSourceInTx>>, { ok: true }>;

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
        return selectConnectedServiceQuotaMetersForLimitSelection(stored.record.snapshot.meters, quotaLimitSelection);
    }));
    return projectComparableQuotaContribution(snapshots, nowMs);
}

export async function openTeamCredentialQuotaBroker(input: Readonly<{
    actorAccountId: string;
    request: ProviderBrokerQuotaOpenRequestV4;
    readCurrentPresence: TeamCredentialProviderBrokerOpenInput['readCurrentPresence'];
    nowMs: number;
    grantId: string;
    signingKey?: Readonly<{ keyId: string; secretKey: Uint8Array }>;
    signal: AbortSignal;
}>): Promise<ProviderBrokerQuotaOpenResponseV4> {
    const { request } = input;
    input.signal.throwIfAborted();
    const admitted = await inReadSnapshot(async tx => {
        const root = await readQuotaSourceInTx(tx, { actorAccountId: input.actorAccountId, resourceId: request.resourceId });
        if (!root.ok) return root satisfies Failure;
        const upstreamIds = root.current.kind === 'connected_pool'
            ? [...new Set(root.current.snapshot.members.flatMap(member =>
                member.enabled && 'teamCredential' in member ? [member.teamCredential.resourceId] : []))]
            : [];
        const upstream = await Promise.all(upstreamIds.map(resourceId => readQuotaSourceInTx(tx, {
            actorAccountId: input.actorAccountId, resourceId,
        })));
        // A pool share never delegates the pool owner's upstream permission.
        // Individually inaccessible members contribute nothing.
        const rootHasLocalMembers = root.current.kind !== 'connected_pool'
            || root.current.snapshot.members.some(member => member.enabled && 'account' in member);
        const sources = [...(rootHasLocalMembers ? [root] : []), ...upstream.flatMap(source =>
            source.ok && source.source.kind === 'connected_account' ? [source] : [])];
        if (sources.length === 0) {
            return upstream.find(source => !source.ok) ?? { ok: false, reasonCode: 'quota_unavailable' } as const;
        }
        const e2ee = sources.filter(({ resource }) => resource.custodianAccount.encryptionMode === 'e2ee');
        const plain = sources.filter(({ resource }) => resource.custodianAccount.encryptionMode === 'plain');
        let initiator = null;
        if (e2ee.length > 0) {
            const machineId = request.initiatorMachineId;
            if (!machineId) return { ok: false, reasonCode: 'machine_required' } as const;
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
        const plainWindows = mergeComparableQuotaWindows(plainContributions.flat())
            .map(({ key: _key, estimated: _estimated, observations, ...window }) => ({
                ...window, observations: initiator ? observations : 1,
            }));
        return { ok: true, root, e2ee, plainWindows, initiator, quotaLimitSelection } as const;
    });
    if (!admitted.ok) return admitted;
    const { plainWindows, quotaLimitSelection } = admitted;
    if (!admitted.initiator) return plainWindows.length === 0
        ? { ok: false, reasonCode: 'quota_unavailable' }
        : { ok: true, routes: [], plainWindows };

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
        const demandedMachines = await Promise.all(sources.map(({ resource }) => readTeamCredentialBrokerPresenceDemand({ resource })));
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
            const placements = await Promise.all(sources.map(({ resource }) => resolveTeamCredentialBrokerPlacementInTx(tx, {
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
            // The recipient only routes this grant. Only the installed custodian can resolve the sources.
            const sealedSources = Buffer.from(sealBoxBundle({
                plaintext: Buffer.from(JSON.stringify(sources.map(({ source }) => source satisfies Source))),
                recipientPublicKey: deriveBoxPublicKeyFromEd25519PublicKey(installationPublicKey),
                randomBytes,
            })).toString('base64');
            authority = signProviderBrokerQuotaRouteGrantV4({ signingKey, payload: {
                v: 4, grantId: input.grantId, aud: PROVIDER_BROKER_QUOTA_ROUTE_AUDIENCE_V4,
                issuedAt: input.nowMs, expiresAt: input.nowMs + DIRECT_ROUTE_GRANT_TTL_MS.directTcpTunnel,
                teamId: admitted.root.resource.teamId, resourceId: request.resourceId,
                sealedSources, consumer: request.consumer, initiator,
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
    return { ok: true, routes: routed.filter(result => !('ok' in result)), plainWindows };
}
