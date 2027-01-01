import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { isBrokerTypedAccountModeV1 } from '@/app/deployments/privateBroker/privateBrokerTypedAccountMode';
import { listHostedDeploymentBrokerSavedSecretPinsInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { projectConnectedPoolSourceResolution } from './sourceResolution';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { TeamCredentialSourceCandidateV1Schema, teamCredentialSourceCandidateIdV1, type TeamCredentialSourceCandidateV1 } from '@happier-dev/protocol/teams';

import type { Tx } from "@/storage/inTx";
import { TeamMembershipStatus } from "@/storage/enums.generated";
import { resolveAccountDisplayLabelV1 } from "@/app/account/profile/accountDisplayProfile";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { listQualifiedConnectedAccountSourceOffersInTx } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import {
    readQualifiedConnectedAccountGroupSourceSnapshotsInTx,
    type QualifiedConnectedAccountGroupSourceSnapshot,
} from "@/app/api/routes/connect/qualifiedConnectedAccounts/groupRepository";
import { resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import { resolveTeamCredentialCapabilities } from "../capabilities";
import { admitAccountCredentialResourceCustodianInTx } from "./resourceAccess";
import { qualifyTeamCredentialOperationInTx } from "./resourceRead";

/**
 * The source families this Home can actually offer today.
 *
 * A Provider connection lives in the owner's Account Settings, which the Home
 * stores opaquely and may not read at all when the Account is end-to-end
 * encrypted. Home therefore cannot enumerate it or produce its security
 * fingerprint. The authenticated custodian client may compose those candidates
 * from its canonical local Provider registry and return the selected strict
 * binding through create; `supportedKinds` advertises that consumed path, not
 * Home-side Provider authority.
 *
 * Connected Accounts are projected by their canonical repository, which pairs
 * safe current presentation with the immutable credential-row lifetime. This
 * adapter never parses stored credential metadata or invents a label from the
 * qualified routing identity.
 */
const SUPPORTED_KINDS = ["connected_account", "connected_pool", "provider_connection"] as const;

export type ListTeamCredentialSourceCandidatesResult =
    | Readonly<{
        ok: true;
        candidates: readonly TeamCredentialSourceCandidateV1[];
        supportedKinds: readonly TeamCredentialSourceCandidateV1["source"]["kind"][];
        unencryptedMembers: readonly Readonly<{ teamMembershipId: string; displayName: string | null }>[];
    }>
    | Readonly<{ ok: false; error: "not_found_or_not_visible" | "forbidden" | "team_authentication_required" | "team_authentication_policy_unavailable" }>;

/**
 * Every source the authenticated Account may offer, each carrying
 * the exact lifetime a resource would pin.
 *
 * The pin is the point. A resource stores the owning credential row for an
 * Account and the persisted incarnation for a Pool so that deleting and
 * recreating either one does not silently retarget the Team's resource at
 * different upstream material. Neither identity appears in the Connected Account
 * read projections a client holds, so a client assembling its own binding would
 * have to invent or omit the pin — which is how a stale choice becomes a
 * successful offer. The Home reads both here, beside the offer decision it
 * already owns, and the chooser sends the binding back unchanged.
 *
 * Nothing about the credential itself crosses this boundary: no token, expiry,
 * refresh lease, configuration or scope. Every row is already this Account's
 * own, because only a source's custodian may offer it.
 */
export async function listTeamCredentialSourceCandidatesInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; teamId: string | null; brokerSources?: 'v1'; authentication: TeamOperationAuthenticationContext }>,
): Promise<ListTeamCredentialSourceCandidatesResult> {
    const { actorAccountId, teamId } = input;
    let mayShareSavedSecrets = false;
    if (teamId === null) {
        if (!await admitAccountCredentialResourceCustodianInTx(tx, { actorAccountId, custodianAccountId: actorAccountId })) {
            return { ok: false, error: "forbidden" };
        }
    } else {
        const actor = await resolveTeamActorContextInTx(tx, { teamId, actorAccountId });
        if (!actor) return { ok: false, error: "not_found_or_not_visible" };
        const capabilities = resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt });
        mayShareSavedSecrets = capabilities.manageCredentials && input.brokerSources === 'v1';
        if (!capabilities.offerOwnCredential) {
            return { ok: false, error: "forbidden" };
        }
        const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
        if (!qualification.ok) return qualification;
    }

    // Unpaged on purpose: these are the actor's own hand-created Pools and this
    // Team's own resources, both authored one at a time in Settings, so the
    // answer is the size of what one person made rather than of the Home. The
    // condition that would invalidate that is a Pool source that some automation
    // creates in bulk; a chooser cursor belongs with that producer, not ahead of
    // it.
    const accounts = await listQualifiedConnectedAccountSourceOffersInTx(tx, {
        accountId: input.actorAccountId,
    });
    const pools = await tx.connectedServiceAuthGroup.findMany({
        where: { accountId: input.actorAccountId },
        select: {
            id: true,
            servicePluginId: true,
            serviceLocalId: true,
            groupId: true,
            displayName: true,
            _count: { select: { members: { where: { enabled: true } } } },
        },
        orderBy: [{ servicePluginId: "asc" }, { serviceLocalId: "asc" }, { groupId: "asc" }],
    });
    const existing = await tx.teamCredentialResource.findMany({
        where: teamId === null ? { teamId, custodianAccountId: actorAccountId } : { teamId },
        select: { id: true, custodianAccountId: true, sourceBindingJson: true },
    });

    // Which candidate each existing resource already occupies, keyed by the same
    // pinned identity the chooser uses. Offering one source twice would give the
    // Team two policies over one credential with no rule for which wins.
    const offeredByCandidateId = new Map<string, string>();
    const candidates: TeamCredentialSourceCandidateV1[] = [];
    for (const resource of existing) {
        const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
        if (!source.success) continue;
        const candidateId = teamCredentialSourceCandidateIdV1(source.data);
        if ((source.data.kind === "provider_connection" || source.data.kind === 'saved_secret')
            && resource.custodianAccountId !== input.actorAccountId) continue;
        if (offeredByCandidateId.has(candidateId)) continue;
        offeredByCandidateId.set(candidateId, resource.id);
        // This is the existing pin. The daemon supplies the live candidate and its presentation.
        if (source.data.kind === "provider_connection") {
            const association = TeamCredentialSourceCandidateV1Schema.safeParse({
                source: source.data,
                candidateId,
                label: "Provider connection",
                memberCount: null,
                directExportSupport: "supported",
                offeredByResourceId: resource.id,
            });
            if (association.success) candidates.push(association.data);
        }
    }

    for (const account of accounts) {
        if (account.secretLocation === 'broker' && input.brokerSources !== 'v1') continue;
        const brokerHeldDirect = account.secretLocation === 'broker' && input.teamId !== null
            && account.authenticationModeId !== null
            && isBrokerTypedAccountModeV1(account.ref.service, account.authenticationModeId);
        const source = TeamCredentialSourceBindingV1Schema.parse({
            v: 1,
            kind: "connected_account",
            target: {
                kind: "account",
                account: account.ref,
            },
            credentialIncarnation: account.credentialIncarnation,
        });
        const candidateId = teamCredentialSourceCandidateIdV1(source);
        candidates.push(TeamCredentialSourceCandidateV1Schema.parse({
            source,
            candidateId,
            label: account.label,
            ...(account.secretLocation === 'broker' ? { secretLocation: 'broker' as const } : {}),
            memberCount: null,
            directExportSupport: brokerHeldDirect ? 'supported' : account.directExportSupport,
            ...(!brokerHeldDirect && account.directExportFailure ? { directExportFailure: account.directExportFailure } : {}),
            offeredByResourceId: offeredByCandidateId.get(candidateId) ?? null,
        }));
    }
    const parsedPools: {
        pool: (typeof pools)[number];
        source: Extract<ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse>, { kind: "connected_pool" }>;
    }[] = [];
    for (const pool of pools) {
        const source = TeamCredentialSourceBindingV1Schema.safeParse({
            v: 1,
            kind: "connected_pool",
            target: {
                kind: "group",
                service: { pluginId: pool.servicePluginId, localId: pool.serviceLocalId },
                groupId: pool.groupId,
            },
            poolIncarnation: pool.id,
        });
        if (!source.success || source.data.kind !== "connected_pool") continue;
        parsedPools.push({ pool, source: source.data });
    }
    const snapshots: (QualifiedConnectedAccountGroupSourceSnapshot | null)[] = [];
    for (const chunk of portableQueryChunks({ values: parsedPools, bindingsPerValue: 2, fixedBindings: 1 })) {
        snapshots.push(...await readQualifiedConnectedAccountGroupSourceSnapshotsInTx(
            tx,
            chunk.map(({ source }) => ({
                accountId: input.actorAccountId,
                service: source.target.service,
                groupId: source.target.groupId,
            })),
        ));
    }
    for (let index = 0; index < parsedPools.length; index += 1) {
        const { pool, source } = parsedPools[index]!;
        const snapshot = snapshots[index] ?? null;
        if (!snapshot || snapshot.incarnation !== source.poolIncarnation) continue;
        const resolution = projectConnectedPoolSourceResolution(source, snapshot);
        if (resolution.status !== 'current') continue;
        const candidateId = teamCredentialSourceCandidateIdV1(source);
        candidates.push(TeamCredentialSourceCandidateV1Schema.parse({
            source,
            candidateId,
            label: pool.displayName ?? pool.groupId,
            // Enabled members only. A Pool whose members are all switched off
            // has nothing to select from, and reporting its full roster would
            // read as capacity the source owner has deliberately withdrawn.
            memberCount: pool._count.members,
            directExportSupport: resolution.directExportSupport,
            ...(resolution.directExportFailure ? { directExportFailure: resolution.directExportFailure } : {}),
            offeredByResourceId: offeredByCandidateId.get(candidateId) ?? null,
        }));
    }

    if (mayShareSavedSecrets) {
        for (const pin of await listHostedDeploymentBrokerSavedSecretPinsInTx(tx, actorAccountId)) {
            const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'saved_secret', ...pin });
            const candidateId = teamCredentialSourceCandidateIdV1(source);
            candidates.push({ source, candidateId, label: 'Saved Secret', memberCount: null,
                secretLocation: 'broker', directExportSupport: 'unsupported', offeredByResourceId: offeredByCandidateId.get(candidateId) ?? null });
        }
    }

    // A first share is offered from its declared contract. The custodian checks the
    // current credential at delivery, including expiry recorded after a prior read.
    const shareCandidates = candidates.map(candidate => {
        if (candidate.offeredByResourceId !== null || !candidate.directExportFailure) return candidate;
        const { directExportFailure: _historicalFailure, ...offer } = candidate;
        return offer;
    });
    const unencryptedMembers = teamId === null ? [] : await listUnencryptedMembersInTx(tx, { actorAccountId, teamId });
    return { ok: true, candidates: shareCandidates, supportedKinds: mayShareSavedSecrets ? [...SUPPORTED_KINDS, 'saved_secret'] : SUPPORTED_KINDS, unencryptedMembers };
}

/** The members an encrypted sharer must be told about before allowing direct delivery to them. */
async function listUnencryptedMembersInTx(tx: Tx, input: Readonly<{ actorAccountId: string; teamId: string }>) {
    const sharer = await tx.account.findUnique({ where: { id: input.actorAccountId }, select: { encryptionMode: true } });
    if (sharer?.encryptionMode !== "e2ee") return [];
    const members = await tx.teamMembership.findMany({
        where: { teamId: input.teamId, status: TeamMembershipStatus.active, account: { encryptionMode: "plain" } },
        select: { id: true, account: { select: { name: true, username: true } } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return members.map(member => ({ teamMembershipId: member.id, displayName: resolveAccountDisplayLabelV1(member.account) }));
}
