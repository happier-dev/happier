import { randomBytes } from 'node:crypto';
import { z } from 'zod/mini';
import tweetnacl from 'tweetnacl';

import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { intersectComparableQuotaFreshness, mergeComparableQuotaWindows, projectComparableQuotaContribution, type QuotaRefusal } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import type { ConnectedServiceQuotaLimitSelectionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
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
import { readQualifiedConnectedAccountUsageRecordsWithSources } from '@/app/api/routes/connect/qualifiedConnectedAccounts/usageRepository';
import { deriveEd25519SigningSeed } from '@/app/crypto/derivedEd25519SigningKey';
import { signProviderBrokerQuotaRouteGrantV4 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { classifyMachineDaemonPresence } from '@/app/machines/machineDaemonPresence';
import { admitProviderBrokerTopology, readProviderBrokerInitiatorEndpointInTx } from '@/app/providers/brokerConsumerAdmission';
import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from '@/modules/serverKeyring';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import {
    groupTeamCredentialBrokerPlacementResources, readTeamCredentialBrokerPresenceDemand,
    resolveTeamCredentialBrokerPlacementInTx, selectTeamCredentialBrokerPoolMachine,
} from './brokerPlacementResolver';
import { resolveTeamCredentialBrokerMachinePresentInTx } from './brokerMachineEligibility';
import type { TeamCredentialProviderBrokerOpenInput } from './providerBrokerAdmission';
import {
    resolveTeamCredentialEntitlementsForResourcesInTx,
    TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
    type TeamCredentialEntitlementDecision,
} from './resourceAccess';
import { resolveTeamCredentialResourceSourcesInTx } from './resourceSourceResolver';
import { readOwnedAcceptedSessionTeamCredentialProviderModelBindingInTx } from './sessionBinding';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';

type Failure = Extract<ProviderBrokerQuotaOpenResponseV4, { ok: false }>;
type Source = Exclude<TeamCredentialSourceBindingV1, { kind: 'provider_connection' }>;

const QUOTA_RESOURCE_SELECT = {
    ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
    brokerMachineId: true, brokerPoolId: true,
    quotaVisible: true, sourceBindingJson: true,
    custodianAccount: { select: { ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT.custodianAccount.select, encryptionMode: true } },
} as const;

/** Load the addressed shares and decide the recipient's current entitlement to each. */
async function readEntitledQuotaResourcesInTx(tx: Tx, actorAccountId: string, resourceIds: readonly string[]) {
    const readResourceChunk = (ids: readonly string[]) => tx.teamCredentialResource.findMany({
        where: { id: { in: [...ids] } },
        select: QUOTA_RESOURCE_SELECT,
    });
    const resources: Awaited<ReturnType<typeof readResourceChunk>> = [];
    for (const ids of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1 })) {
        resources.push(...await readResourceChunk(ids));
    }
    const decisions = await resolveTeamCredentialEntitlementsForResourcesInTx(tx,
        resources.map(resource => ({ resource, accountId: actorAccountId })));
    const byId = new Map(resources.map((resource, index) => [resource.id, projectEntitledQuotaResource(resource, decisions[index]!)]));
    return resourceIds.map(resourceId => byId.get(resourceId) ?? { ok: false, reasonCode: 'access_removed' } as const);
}

function projectEntitledQuotaResource<T extends Readonly<{ quotaVisible: boolean; sourceBindingJson: string }>>(
    resource: T,
    entitlement: TeamCredentialEntitlementDecision,
) {
    if (!entitlement.ok) {
        const reasonCode = entitlement.reason === 'access_removed' || entitlement.reason === 'disabled'
            || entitlement.reason === 'team_seat_required'
            ? entitlement.reason : 'quota_unavailable';
        return { ok: false, reasonCode } as const;
    }
    if (!resource.quotaVisible) return { ok: false, reasonCode: 'quota_hidden' } as const;
    const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    if (!source.success || source.data.kind === 'provider_connection' || source.data.kind === 'saved_secret') {
        return { ok: false, reasonCode: 'quota_unavailable' } as const;
    }
    return { ok: true, resource, source: source.data } as const;
}

async function readQuotaSourcesInTx(tx: Tx, actorAccountId: string, resourceIds: readonly string[]) {
    const entitled = await readEntitledQuotaResourcesInTx(tx, actorAccountId, resourceIds);
    const currentness = await resolveTeamCredentialResourceSourcesInTx(tx, entitled.flatMap(result => result.ok
        ? [{ custodianAccountId: result.resource.custodianAccountId, source: result.source }]
        : []));
    let currentIndex = 0;
    return entitled.map(result => {
        if (!result.ok) return result;
        const source = currentness[currentIndex++];
        if (source?.status !== 'current') return { ok: false, reasonCode: 'quota_unavailable' } as const;
        return { ...result, current: source.requestPolicyCurrentness } as const;
    });
}

type AdmittedSource = Extract<Awaited<ReturnType<typeof readQuotaSourcesInTx>>[number], { ok: true }>;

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
    targetXWingPublicKey: z.string().check(z.base64()),
});

const QUOTA_ADMISSION_KEY_PURPOSE = 'happier.provider-broker.quota-admission.v1';
const readPurposeKeys = createServerAuthPurposeKeyReader(QUOTA_ADMISSION_KEY_PURPOSE);

/** The sealing key first, then the ones retained so a changed server secret still opens what is under way. */
function readQuotaAdmissionKeys(env: NodeJS.ProcessEnv): readonly Uint8Array[] {
    const ring = readPurposeKeys(env);
    const legacySecret = readLegacyServerMasterSecret(env);
    return [
        ...(ring ? [ring.active, ...ring.previous] : []),
        ...(legacySecret ? [deriveEd25519SigningSeed(legacySecret, QUOTA_ADMISSION_KEY_PURPOSE)] : []),
    ];
}

function sealQuotaAdmission(plaintext: Uint8Array, key: Uint8Array): Uint8Array {
    const nonce = randomBytes(tweetnacl.secretbox.nonceLength);
    return Buffer.concat([nonce, tweetnacl.secretbox(plaintext, nonce, key)]);
}

function openQuotaAdmission(bundle: Uint8Array, keys: readonly Uint8Array[]): Uint8Array | null {
    if (bundle.length < tweetnacl.secretbox.nonceLength + tweetnacl.secretbox.overheadLength) return null;
    const nonce = bundle.subarray(0, tweetnacl.secretbox.nonceLength);
    const sealed = bundle.subarray(tweetnacl.secretbox.nonceLength);
    for (const key of keys) {
        const opened = tweetnacl.secretbox.open(sealed, nonce, key);
        if (opened) return opened;
    }
    return null;
}

export async function admitTeamCredentialQuotaRead(input: Readonly<{
    authenticatedBrokerAccountId: string;
    authority: SignedProviderBrokerQuotaRouteGrantV4;
    env: NodeJS.ProcessEnv;
    verifyAuthority(authority: SignedProviderBrokerQuotaRouteGrantV4): boolean;
}>): Promise<ProviderBrokerQuotaAdmissionResponseV4> {
    if (!input.verifyAuthority(input.authority)) return { ok: false, reasonCode: 'invalid_request' };
    const grant = input.authority.payload;
    if (input.authenticatedBrokerAccountId !== grant.target.custodianAccountId) {
        return { ok: false, reasonCode: 'resource_forbidden' };
    }
    const plaintext = openQuotaAdmission(Buffer.from(grant.sealedAdmission, 'base64'), readQuotaAdmissionKeys(input.env));
    if (!plaintext) return { ok: false, reasonCode: 'invalid_request' };
    const parsedWitness = QuotaAdmissionWitnessSchema.safeParse(JSON.parse(new TextDecoder().decode(plaintext)));
    if (!parsedWitness.success) return { ok: false, reasonCode: 'invalid_request' };
    const witness = parsedWitness.data;
    const actorAccountId = grant.initiator.accountId;
    // The signed grant carries the Home-sealed witness of the shares admitted at open,
    // so pool layout, source currentness and Session placement are not decided again.
    // This second call applies only the current Team quota decision (SEC72): the
    // actor's entitlement and the witnessed revisions of every share.
    const admission = await inReadSnapshot(async tx => {
        const resourceIds = [...new Set([grant.resourceId, ...witness.sources.map(source => source.resourceId)])];
        const entitled = await readEntitledQuotaResourcesInTx(tx, actorAccountId, resourceIds);
        const root = entitled[0]!;
        if (!root.ok) return root;
        const byId = new Map(resourceIds.map((resourceId, index) => [resourceId, entitled[index]!]));
        const sources: Readonly<{ teamId: string | null; resourceId: string; source: Source }>[] = [];
        for (const { resourceId, revision } of witness.sources) {
            const source = byId.get(resourceId)!;
            if (!source.ok) return source;
            if (source.resource.revision !== revision || source.resource.custodianAccountId !== grant.target.custodianAccountId
                || source.resource.custodianAccount.encryptionMode !== 'e2ee') {
                return { ok: false, reasonCode: 'quota_unavailable' } as const;
            }
            // The custodian checks each source against the share its owner recorded.
            sources.push({ teamId: source.resource.teamId, resourceId, source: source.source });
        }
        if (root.resource.revision !== witness.rootRevision) return { ok: false, reasonCode: 'quota_unavailable' } as const;
        return { ok: true, sources } as const;
    });
    if (!admission.ok) return admission;
    const clear = Buffer.from(JSON.stringify(admission.sources));
    try {
        return { ok: true, sealedSources: Buffer.from(sealXWingBoxV1({
            plaintext: clear,
            recipientPublicKey: Buffer.from(witness.targetXWingPublicKey, 'base64'),
            purpose: 'team-credential', context: new TextEncoder().encode(grant.grantId),
            kem: await loadXWingDraft11(), randomBytes,
        })).toString('base64') };
    } finally { clear.fill(0); }
}

async function readPlainContributions(
    tx: Tx,
    admitted: readonly AdmittedSource[],
    nowMs: number,
    quotaLimitSelection?: ConnectedServiceQuotaLimitSelectionV1,
) {
    type Account = Readonly<{ account: QualifiedConnectedAccountRef; quotaRefusal?: QuotaRefusal | null }>;
    const accountsByCustodian = new Map<string, Account[]>();
    for (const { resource: { custodianAccountId }, source, current } of admitted) {
        const accounts: readonly Account[] = source.kind === 'connected_account'
            ? [source.target]
            : current.kind === 'connected_pool'
                ? current.snapshot.members.flatMap(member => member.enabled && 'account' in member ? [member] : [])
                : [];
        const group = accountsByCustodian.get(custodianAccountId) ?? [];
        for (const account of accounts) group.push(account);
        accountsByCustodian.set(custodianAccountId, group);
    }
    const contributions = [];
    for (const [accountId, accounts] of accountsByCustodian) {
        const records = await readQualifiedConnectedAccountUsageRecordsWithSources({
            accountId, refs: accounts.map(({ account }) => account),
        }, tx);
        const snapshots = records.flatMap((result, index) => {
            if (result.status === 'rejected') throw result.reason;
            const stored = result.value;
            if (stored.status !== 'resolved' || stored.record.payloadMode !== 'plain_json_v1' || !stored.record.snapshot) return [];
            const snapshot = stored.record.snapshot;
            return [{ ...accounts[index]!, snapshot, meters: snapshot.meters }];
        });
        contributions.push(projectComparableQuotaContribution(snapshots, nowMs, quotaLimitSelection));
    }
    return contributions;
}

type TeamCredentialQuotaBrokerContext = Readonly<{
    actorAccountId: string;
    readCurrentPresence: TeamCredentialProviderBrokerOpenInput['readCurrentPresence'];
    nowMs: number;
    grantId: string;
    signingKey?: Readonly<{ keyId: string; secretKey: Uint8Array }>;
    env: NodeJS.ProcessEnv;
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
            if (!selected.binding?.resourceId || selected.binding.deliveryMode !== 'brokered') {
                return { ok: false, reasonCode: 'not_bound' } as const;
            }
            request = { v: 4, resourceId: selected.binding.resourceId, initiatorMachineId, consumer: { kind: 'quota_read', sessionId } };
        } else {
            request = input.request;
        }
        const root = (await readQuotaSourcesInTx(tx, input.actorAccountId, [request.resourceId]))[0]!;
        if (!root.ok) return root satisfies Failure;
        // The root's admitted pool layout determines which upstream shares to load.
        const { upstreamIds, rootHasLocalMembers } = readQuotaPoolLayout(root);
        const upstream = await readQuotaSourcesInTx(tx, input.actorAccountId, upstreamIds);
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
        const plainContributions = await readPlainContributions(tx, plain, input.nowMs, quotaLimitSelection);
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
            const placements: Array<Awaited<ReturnType<typeof resolveTeamCredentialBrokerPlacementInTx>>> = [];
            for (const { resource } of placementGroups) {
                placements.push(await resolveTeamCredentialBrokerPlacementInTx(tx, {
                    resource, presence: presence.brokerPresence, requestKey: input.grantId,
                    poolInitiator: initiator, requiredProtocolVersion: 4,
                }));
            }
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
                select: { installationXWingPublicKey: true },
            });
            return { ok: true, target, installationXWingPublicKey: machine?.installationXWingPublicKey } as const;
        });
        if (!brokerage.ok) return brokerage;
        const { target, installationXWingPublicKey } = brokerage;
        const targetEndpoint = target?.endpointAuthority;
        if (!target || !targetEndpoint || !installationXWingPublicKey || !admitProviderBrokerTopology(initiator, {
            machineId: target.machineId, endpointId: targetEndpoint.endpointId,
        }).ok) return { ok: false, reasonCode: 'broker_unavailable' };
        let authority;
        try {
            // The recipient routes only the opaque grant. Home re-admits these
            // exact shares before it seals any source binding to the broker.
            const witness = {
                rootRevision: admitted.root.resource.revision,
                sources: sources.map(({ resource }) => ({ resourceId: resource.id, revision: resource.revision })),
                targetXWingPublicKey: Buffer.from(installationXWingPublicKey).toString('base64'),
            } satisfies z.infer<typeof QuotaAdmissionWitnessSchema>;
            const sealedAdmission = Buffer.from(sealQuotaAdmission(
                Buffer.from(JSON.stringify(witness)), readQuotaAdmissionKeys(input.env)[0]!,
            )).toString('base64');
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
    return { ok: true, routes: routed.filter((result): result is ProviderBrokerQuotaRouteV4 => !('ok' in result)), plainWindows, freshness, ...(selection ? { selection } : {}) };
}
