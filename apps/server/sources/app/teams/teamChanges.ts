import { acquireAccountChangePublicationLocksInTx, assertAccountChangePublicationAudienceInTx, beforeAccountChangePublication, markAccountProjectionChanges, markAccountsChanged } from "@/app/changes/markAccountChanged";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, teamCredentialMembershipChangeEntityIdV1 } from "@happier-dev/protocol/changes";
import { readDiscussionGrantAudienceForTeamsInTx, reconcileDiscussionGrantAudienceForTeamsInTx } from "@/app/discussions/accessService";
import type { AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { readTeamCredentialSourceBinding } from './credentials/sourceBindingRead';
import { hasTeamCredentialNonBrokeredGrantRoute, hasTeamCredentialNonBrokeredRoute } from './credentials/resourceDeliveryRead';
import type { QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { scheduleTeamSeatSyncInTx } from "@/app/billing/teamSeats";
import { resolveTeamViewableAccountIdsInTx } from "./viewer";
import { teamCredentialAudienceDeliveryWhere } from './credentials/resourceCandidateRead';

/**
 * The stable coalescing identity for Team invalidation.
 *
 * Point readers can use the single-Team cursor-relative hint. Home-wide
 * readers and older clients continue to consume this same Account change.
 */
export const TEAM_CHANGE_ENTITY_ID = TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1;

async function readTeamProjectionAdministratorAccountIdsInTx(tx: Tx): Promise<readonly string[]> {
    return (await tx.account.findMany({
        where: { status: "active", homeRole: { in: ["owner", "admin"] } }, select: { id: true },
    })).map(account => account.id);
}

/** Team creation has no persisted Team identity yet, but its initial recipients are known. */
export async function readTeamCreationPublicationAudienceInTx(tx: Tx, initialAccountIds: readonly string[]): Promise<readonly string[]> {
    return [...new Set([...initialAccountIds, ...await readTeamProjectionAdministratorAccountIdsInTx(tx)])].sort();
}

async function readTeamsChangedAudienceInTx(
    tx: Tx,
    input: Readonly<{
        teamIds: readonly string[];
        additionalAccountIds?: readonly string[];
        excludeAccountIds?: readonly string[];
    }>,
): Promise<readonly string[]> {
    const teamIds = [...new Set(input.teamIds)].sort();
    if (teamIds.length === 0) return [];
    const excluded = new Set(input.excludeAccountIds ?? []);
    const memberships: { accountId: string }[] = [];
    for (const ids of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        memberships.push(...await tx.teamMembership.findMany({
            where: { teamId: { in: [...ids] } },
            select: { accountId: true },
        }));
    }
    const brokerResources: { custodianAccountId: string }[] = [];
    for (const ids of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        brokerResources.push(...await tx.teamCredentialResource.findMany({
            where: { teamId: { in: [...ids] }, OR: [{ brokerMachineId: { not: null } }, { brokerPoolId: { not: null } }] },
            select: { custodianAccountId: true },
        }));
    }
    const administrators = await readTeamProjectionAdministratorAccountIdsInTx(tx);
    const audience = new Set<string>(memberships.map(({ accountId }) => accountId));
    for (const resource of brokerResources) audience.add(resource.custodianAccountId);
    for (const accountId of administrators) audience.add(accountId);
    for (const accountId of input.additionalAccountIds ?? []) audience.add(accountId);
    return [...audience].filter((accountId) => !excluded.has(accountId)).sort();
}

/** An effective membership expanded. Wake only the Team's eligible resource custodians. */
export async function publishTeamCredentialMembershipChangedInTx(tx: Tx, teamId: string): Promise<void> {
    const custodians = await tx.teamCredentialResource.findMany({
        where: {
            teamId, enabled: true,
            custodianAccount: { status: 'active' },
            ...teamCredentialAudienceDeliveryWhere('brokered'),
        },
        select: { custodianAccountId: true },
    });
    if (custodians.length === 0) return;
    const viewable = await resolveTeamViewableAccountIdsInTx(tx, {
        teamId, accountIds: [...new Set(custodians.map(row => row.custodianAccountId))],
    });
    await markAccountsChanged(tx, { accountIds: [...viewable], entityId: teamCredentialMembershipChangeEntityIdV1(teamId) });
}

/** Consumer retirement is a payload-free wake to the exact custodians, using
 * the same Team feed that already invalidates retained broker authorization. */
export async function publishTeamCredentialBrokerConsumersChangedInTx(
    tx: Tx,
    input: Readonly<{ custodianAccountIds: readonly string[] }>,
): Promise<void> {
    await markAccountsChanged(tx, { accountIds: input.custodianAccountIds, entityId: TEAM_CHANGE_ENTITY_ID });
}

/** A Team change that only the given readers can see, such as the names one member shares with its owners and admins. */
export async function publishTeamReadersChangedInTx(
    tx: Tx, input: Readonly<{ teamId: string; accountIds: readonly string[] }>,
): Promise<void> {
    await markAccountProjectionChanges(tx, "account", new Map([[TEAM_CHANGE_ENTITY_ID, [...input.accountIds].sort()]]),
        { teamId: input.teamId, previousCursor: null });
}

/** Pure complete recipient census for the Team publisher and its resource effects. */
export async function readTeamChangePublicationAudienceInTx(
    tx: Tx,
    input: Readonly<{
        teamIds: readonly string[];
        additionalAccountIds?: readonly string[];
        excludeAccountIds?: readonly string[];
        discussions?: 'unchanged';
    }>,
): Promise<readonly string[]> {
    if (input.discussions === 'unchanged') return readTeamsChangedAudienceInTx(tx, input);
    const teamAccountIds = await readTeamsChangedAudienceInTx(tx, input);
    const discussionAccountIds = await readDiscussionGrantAudienceForTeamsInTx(tx, input);
    return [...new Set([...teamAccountIds, ...discussionAccountIds])].sort();
}

/**
 * `discussions: 'unchanged'` is for publishers whose mutation cannot change
 * Team or Group membership, so Team-granted Discussion audiences stay as they
 * are. This includes changes to credentials, branding, and pending invitations.
 * Reconciling there re-published every Team-granted Discussion on each write.
 */
export async function publishTeamsChangedInTx(
    tx: Tx,
    input: Readonly<{ teamIds: readonly string[]; additionalAccountIds?: readonly string[]; excludeAccountIds?: readonly string[] }>,
    options: Readonly<{
        entityId?: typeof TEAM_CHANGE_ENTITY_ID | typeof TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1;
        discussions: 'reconcile' | 'unchanged';
    }> = { discussions: 'reconcile' },
): Promise<number> {
    const teamIds = [...new Set(input.teamIds)].sort();
    if (teamIds.length === 0) return 0;
    const entityId = options.entityId ?? TEAM_CHANGE_ENTITY_ID;
    if (options.discussions === 'reconcile') {
        await reconcileDiscussionGrantAudienceForTeamsInTx(tx, { teamIds, additionalAccountIds: input.additionalAccountIds });
    }
    const recipients = await readTeamsChangedAudienceInTx(tx, { ...input, teamIds });
    beforeAccountChangePublication(tx, recipients, async () => {
        const current = await readTeamsChangedAudienceInTx(tx, { ...input, teamIds });
        assertAccountChangePublicationAudienceInTx(tx, current);
    });
    if (entityId === TEAM_CHANGE_ENTITY_ID && teamIds.length === 1) {
        const viewable = await resolveTeamViewableAccountIdsInTx(tx, { teamId: teamIds[0], accountIds: recipients });
        const preciseRecipients = recipients.filter(accountId => viewable.has(accountId));
        const coarseRecipients = recipients.filter(accountId => !viewable.has(accountId));
        let count = 0;
        if (preciseRecipients.length > 0) {
            count += (await markAccountProjectionChanges(tx, "account", new Map([[entityId, preciseRecipients]]),
                { teamId: teamIds[0], previousCursor: null })).length;
        }
        if (coarseRecipients.length > 0) {
            count += (await markAccountsChanged(tx, {
                accountIds: coarseRecipients,
                entityId,
            })).length;
        }
        return count;
    }
    return (await markAccountsChanged(tx, {
        accountIds: recipients,
        entityId,
    })).length;
}

/**
 * Wakes the Accounts whose Team projection one mutation can invalidate.
 *
 * The audience includes the canonical readers of the state this
 * mutation changed:
 *
 * - the Team's current membership, whose directory rows, capabilities, and Team
 *   detail change;
 * - every active Home `owner`/`admin`, because `manageAllTeams` gives them a
 *   Home-level administered Team directory. Creating, renaming, or archiving any
 *   Team changes that list even when no administrator is a member, and an
 *   already-mounted admin directory would otherwise stay stale. Refetch-on-view
 *   is not a substitute: the projection is live, so it must be invalidated like
 *   any other live projection.
 *
 * The administrator set is small by construction — it is the same bounded
 * audience the Home-governance publisher already wakes — so this is a bounded
 * fanout over two reader sets, not a Home-wide broadcast. Inactive Accounts are
 * excluded because they hold no authority and therefore have no administered
 * directory to invalidate. Broker resource custodians, including departed
 * members, also recheck retained consumer authorization after Team changes.
 *
 * Every Team mutation uses this one audience, including membership and directory
 * changes whose effect on an administrator is the Team detail rather than the
 * directory row. Splitting it would put a second "who reads this?" decision in
 * each caller for one concept; a wake is a cursor bump plus a refetch of the
 * canonical projection, so the cost of waking slightly wide is far below the
 * cost of a caller that reasons wrong and leaves a reader stale.
 *
 * `additionalAccountIds` carries the Accounts a mutation affects that are not
 * (or not yet) members, such as the initial owner of a Team created for someone
 * else. `excludeAccountIds` exists because `markAccountChanged` allocates a
 * cursor by incrementing `Account.seq` once per call, so an Account this
 * transaction has already marked must not be incremented again. The three
 * sources overlap freely — an administrator is often also a member and the actor
 * — so the audience is a set and each Account is marked exactly once.
 */
export async function publishTeamChangedInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        additionalAccountIds?: readonly string[];
        excludeAccountIds?: readonly string[];
        discussions?: 'unchanged';
    }>,
): Promise<number> {
    return await publishTeamsChangedInTx(tx, {
        teamIds: [input.teamId],
        additionalAccountIds: input.additionalAccountIds,
        excludeAccountIds: input.excludeAccountIds,
    }, { discussions: input.discussions ?? 'reconcile' });
}

/** Material delivery changes recipient currentness and administration readiness,
 * including on the custodian's other clients. Account-owned offers wake the
 * custodian and the affected Accounts from the material write. */
export async function publishTeamCredentialMaterialChangedInTx(
    tx: Tx,
    input: Readonly<{ teamId: string }> | Readonly<{
        teamId: null;
        custodianAccountId: string;
        recipientAccountIds: readonly string[];
    }>,
): Promise<number> {
    if (input.teamId === null) {
        return (await markAccountsChanged(tx, {
            accountIds: [input.custodianAccountId, ...input.recipientAccountIds],
            entityId: TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1,
        })).length;
    }
    return await publishTeamsChangedInTx(tx, { teamIds: [input.teamId] },
        { entityId: TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1, discussions: 'unchanged' });
}

/**
 * Invalidates every Team projection whose result depends on one Account's
 * current lifecycle or identity.
 *
 * Account suspension, retirement, erasure and provider replacement can affect
 * several Teams at once. Keeping the membership-to-Team expansion here avoids
 * teaching the Account lifecycle owner who reads Team projections, while
 * reusing the same audience and coalescing identity as ordinary Team changes.
 * There is deliberately no lifecycle-specific event or second invalidation
 * channel.
 */
export async function publishAccountTeamMembershipsChangedInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        additionalAccountIds?: readonly string[];
        excludeAccountIds?: readonly string[];
        accountErasing?: boolean;
    }>,
): Promise<number> {
    const memberships = await tx.teamMembership.findMany({
        where: { accountId: input.accountId }, select: { teamId: true, status: true },
    });
    if (input.accountErasing) {
        // An invited person may hold the first approved request before they have a membership.
        const confirmations = await tx.teamSeatRequest.findMany({
            where: { accountId: input.accountId, status: "pending_confirmation" }, select: { teamId: true },
        });
        const teamIds = new Set(confirmations.map(({ teamId }) => teamId));
        for (const { teamId, status } of memberships) {
            if (status === "active") teamIds.add(teamId);
        }
        for (const teamId of teamIds) scheduleTeamSeatSyncInTx(tx, teamId);
    }
    return await publishTeamsChangedInTx(tx, {
        teamIds: memberships.map(({ teamId }) => teamId),
        additionalAccountIds: input.additionalAccountIds,
        excludeAccountIds: input.excludeAccountIds,
    });
}

async function readAccountTeamIdsInTx(tx: Tx, accountId: string): Promise<readonly string[]> {
    const memberships = await tx.teamMembership.findMany({ where: { accountId }, select: { teamId: true } });
    return [...new Set(memberships.map(({ teamId }) => teamId))].sort();
}

/** Lifecycle admission includes Team projections and their Discussion grant effects. */
export async function readAccountTeamMembershipsChangeAudienceInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; additionalAccountIds?: readonly string[]; excludeAccountIds?: readonly string[] }>,
): Promise<readonly string[]> {
    const teamIds = await readAccountTeamIdsInTx(tx, input.accountId);
    return await readTeamChangePublicationAudienceInTx(tx, { ...input, teamIds });
}

/**
 * What a Connected Account source write changed, as the source owner observed it.
 *
 * - `source`: the source identity Team resolution reads (lifetime, status,
 *   export contract and failure, configuration) may have changed.
 * - `credential_rotation`: only the credential content and its revision
 *   changed, as on a healthy token refresh. Brokered delivery keeps using the
 *   custodian's credential and stays ready; only direct material, whose source
 *   version embeds the revision, becomes stale.
 */
export type AccountCredentialSourceChange = 'source' | 'credential_rotation';

/**
 * Resolves the current readers of the affected credential sources. The
 * Connected Account publisher uses the same service fact for these readers
 * and the custodian. A source write cannot change Team membership.
 */
export async function readAccountCredentialSourceWakeRecipientsInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; service?: QualifiedConnectedAccountServiceRef; change: AccountCredentialSourceChange }>,
): Promise<readonly string[]> {
    const { accountIds, teamAudience } = await readAccountCredentialSourcePublicationAudienceInTx(tx, input);
    if (teamAudience.teamIds.length > 0) {
        beforeAccountChangePublication(tx, accountIds, async (currentTx) => {
            assertAccountChangePublicationAudienceInTx(currentTx, await readTeamsChangedAudienceInTx(currentTx, teamAudience));
        });
    }
    return accountIds;
}

async function readAccountCredentialSourcePublicationAudienceInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; service?: QualifiedConnectedAccountServiceRef; change?: AccountCredentialSourceChange }>,
) {
    const { accountId, service } = input;
    const rotation = input.change === 'credential_rotation';
    const resources = await tx.teamCredentialResource.findMany({
        where: { custodianAccountId: accountId },
        select: {
            teamId: true, sourceBindingJson: service !== undefined,
            directSourceVersionsJson: rotation, allMembersDeliveryMode: rotation,
            groupGrants: rotation ? { select: { deliveryMode: true } } : false,
            memberGrants: rotation ? { select: { deliveryMode: true } } : false,
            accountGrants: { select: { accountId: true, deliveryMode: rotation } },
        },
    });
    const affected = service ? resources.filter(resource => {
        const parsed = readTeamCredentialSourceBinding(resource.sourceBindingJson);
        // A corrupt binding cannot establish irrelevance. Preserve the wake
        // that lets current admission withdraw any previously issued material.
        if (!parsed.success) return true;
        const source = parsed.data;
        if (source.kind !== 'connected_account' && source.kind !== 'connected_pool') return false;
        const sourceService = source.kind === 'connected_account' ? source.target.account.service : source.target.service;
        return sourceService.pluginId === service.pluginId && sourceService.localId === service.localId;
    }) : resources;

    const teamIds = new Set<string>();
    const accountIds = new Set<string>();
    for (const resource of affected) {
        // A rotation reaches readers of source versions, including grants that
        // have yet to publish their first direct material.
        if (resource.teamId !== null) {
            if (!rotation || resource.directSourceVersionsJson != null || hasTeamCredentialNonBrokeredRoute({
                allMembersDeliveryMode: resource.allMembersDeliveryMode ?? null,
                groupGrants: resource.groupGrants ?? [],
                memberGrants: resource.memberGrants ?? [],
            })) {
                teamIds.add(resource.teamId);
            }
            continue;
        }
        const grants = rotation ? resource.accountGrants.filter(grant => hasTeamCredentialNonBrokeredGrantRoute(grant.deliveryMode))
            : resource.accountGrants;
        if (!rotation || resource.directSourceVersionsJson != null || grants.length > 0) {
            accountIds.add(accountId);
        }
        for (const grant of grants) accountIds.add(grant.accountId);
    }
    const teamAudience = { teamIds: [...teamIds], additionalAccountIds: [accountId] };
    for (const recipientId of await readTeamsChangedAudienceInTx(tx, teamAudience)) accountIds.add(recipientId);
    return { accountIds: [...accountIds].sort(), teamAudience };
}

/** Complete live publication audience of the Account's credential sources,
 * including Team audiences and standalone grants. */
export async function readAccountCredentialSourceTeamAdmissionAccountIdsInTx(
    tx: Tx, input: Readonly<{ accountId: string }>,
): Promise<readonly string[]> {
    const audience = await readAccountCredentialSourcePublicationAudienceInTx(tx, input);
    return [...new Set([input.accountId, ...audience.accountIds])].sort();
}

/** Admit source changes with their caller's strongest intent across the complete
 * publication scope. Return the same census check for a later source fence. */
export async function acquireAccountCredentialSourceTeamAdmissionInTx(
    tx: Tx, input: Readonly<{ accountId: string; intent: AccountAdmissionIntent }>,
): Promise<() => Promise<void>> {
    const accountIds = await readAccountCredentialSourceTeamAdmissionAccountIdsInTx(tx, input);
    await acquireAccountChangePublicationLocksInTx(tx, accountIds, { includeSingleAccount: true, intent: input.intent });
    const admitted = new Set(accountIds);
    const recheck = async () => {
        if ((await readAccountCredentialSourceTeamAdmissionAccountIdsInTx(tx, input)).some(accountId => !admitted.has(accountId))) {
            throw new TransactionReplayRequiredError("transaction-account-audience-changed");
        }
    };
    await recheck();
    return recheck;
}

/**
 * Invalidates the Team projections that read one managed identity provider.
 *
 * Home-owned providers may be bound to several Teams, while a Team-owned
 * provider normally resolves back to its owner Team. The provider lifecycle
 * must not duplicate that ownership rule or broadcast to unrelated Teams, so
 * it supplies the exact provider identity and this owner expands the current
 * connection rows into the ordinary deduplicated Team audience.
 */
export async function publishIdentityProviderTeamsChangedInTx(
    tx: Tx,
    input: Readonly<{ providerInstanceId: string }>,
): Promise<number> {
    const teamIds = await readIdentityProviderTeamIdsInTx(tx, input.providerInstanceId);
    return await publishTeamsChangedInTx(tx, { teamIds });
}

export async function readIdentityProviderTeamIdsInTx(tx: Tx, providerInstanceId: string): Promise<readonly string[]> {
    const connections = await tx.teamIdentityConnection.findMany({
        where: { providerInstanceId },
        select: { teamId: true },
    });
    return [...new Set(connections.flatMap(({ teamId }) => teamId === null ? [] : [teamId]))].sort();
}

/** Complete live Team/Discussion recipients of a managed provider change. */
export async function readIdentityProviderTeamsChangeAudienceInTx(
    tx: Tx, input: Readonly<{ providerInstanceId: string }>,
): Promise<readonly string[]> {
    const teamIds = await readIdentityProviderTeamIdsInTx(tx, input.providerInstanceId);
    return await readTeamChangePublicationAudienceInTx(tx, { teamIds });
}

/**
 * Invalidates Team projections backed by one Home-owned GitHub App.
 *
 * A registration is the shared mutable source for both managed identity and
 * directory consumers. Those consumers retain its installation id through
 * separate canonical relations, so expand both here and feed their union into
 * the ordinary deduplicated Team publisher. Team-owned registrations already
 * publish their exact owner Team and do not use this expansion.
 */
export async function publishGitHubAppRegistrationTeamsChangedInTx(
    tx: Tx,
    input: Readonly<{ registrationId: string }>,
): Promise<number> {
    const teamIds = await readGitHubAppRegistrationTeamIdsInTx(tx, input.registrationId);
    return await publishTeamsChangedInTx(tx, { teamIds });
}

export async function readGitHubAppRegistrationTeamsChangeAudienceInTx(
    tx: Tx, input: Readonly<{ registrationId: string }>,
): Promise<readonly string[]> {
    const teamIds = await readGitHubAppRegistrationTeamIdsInTx(tx, input.registrationId);
    return await readTeamChangePublicationAudienceInTx(tx, { teamIds });
}

export async function readGitHubAppRegistrationTeamIdsInTx(tx: Tx, registrationId: string): Promise<readonly string[]> {
    const installations = await tx.gitHubAppInstallation.findMany({
        where: { registrationId },
        select: { id: true },
    });
    if (installations.length === 0) return [];
    const installationIds = installations.map(({ id }) => id);
    const teamIds = new Set<string>();
    for (const idChunk of portableQueryChunks({ values: installationIds, bindingsPerValue: 1 })) {
        const ids = [...idChunk];
        const identityConnections = await tx.teamIdentityConnection.findMany({
            where: {
                providerInstance: { githubAppInstallationId: { in: ids } },
            },
            select: { teamId: true },
        });
        const directorySources = await tx.teamDirectorySource.findMany({
            where: { githubAppInstallationId: { in: ids } },
            select: { teamId: true },
        });
        for (const { teamId } of identityConnections) {
            if (teamId !== null) teamIds.add(teamId);
        }
        for (const { teamId } of directorySources) {
            teamIds.add(teamId);
        }
    }
    return [...teamIds].sort();
}
