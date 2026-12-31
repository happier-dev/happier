import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { projectPublicImageRef } from "@/storage/blob/files";
import { fetchLinkedProvidersForAccount } from "@/app/auth/providers/linkedProviders";
import type { FastifyReply, FastifyRequest } from "fastify";
import { type Fastify } from "../../types";
import { makeHttpEntityTag, sendJsonWithHttpEntityTag } from "@/app/api/utils/httpEntityTag";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { recordAssembledResponse } from "@/app/api/utils/enableSchemaValidation";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { buildAccountConnectedAccountsV4Projection, buildAccountConnectedServicesProjection, type AccountConnectedServicesProjection } from "./connectedServicesProjection";
import { db } from "@/storage/db";
import { afterTx, inReadSnapshot, inTx, transactionResult, type Tx } from "@/storage/inTx";
import { prismaRuntime } from "@/storage/prisma";
import { buildLinkedIdentityManagementProjectionInTx } from "@/app/auth/providers/accountLinkedIdentityManagement";
import { readRequestHomeEnv, readRequestHomeGovernancePolicy } from "@/app/home/settings/requestHomeEnv";
import { AccountNameUpdateRequestV1Schema, AccountNameUpdateResponseV1Schema, type AccountEnvelopeRepairCandidatesV1 } from "@happier-dev/protocol/account/profile";
import { projectAccountNameToLegacyFieldsV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { acquireAccountChangePublicationLocksInTx, enqueueAccountChangePublication, markAccountChanged } from "@/app/changes/markAccountChanged";
import { buildUpdateAccountUpdate, eventRouter } from "@/app/events/eventRouter";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { z } from "zod/v4";
import { readDeploymentArrivalInTx } from "@/app/deployments/deploymentReadService";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";

import { hasArtifactEnvelopeRepairCandidatesInTx } from "@/app/artifacts/artifactAccessService";
import { hasReleasedEncryptedContentInTx } from '@/app/artifacts/artifactAccountEncryptionMigrationInventory';
import { hasDiscussionEnvelopeRepairCandidatesInTx } from "@/app/discussions/access";
import { hasTaskEnvelopeRepairCandidatesInTx } from "@/app/todos/taskAccessService";
import { hasOwnedCollectionEnvelopeRepairCandidatesInTx } from "@/app/plugins/data/collections/sharingRecipientCensus";
import { hasSavedSecretEnvelopeRepairCandidatesInTx } from "@/app/account/savedSecrets/savedSecretRecipientAudience";
import { hasSessionMetadataPrivacyUpgradeCandidatesInTx } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { readConnectedAccountCatalogRowInTx } from "@/app/account/connectedAccounts/configurationRows";
import { resolveLegacyQualifiedConnectedAccountService } from "../connect/qualifiedConnectedAccounts/identity";
import { listPendingMachineContentRootIdsInTx } from "@/app/machines/machineContentRootReadiness";
import { hasTeamLabelEnvelopeRepairCandidatesInTx } from "@/app/teams/labelEnvelopes";
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from "@/app/teams/memberships/effectiveMembership";
import { resolveSupporterDisplay } from "@/app/account/profile/accountDisplayProfile";

async function readEnvelopeRepairCandidatesInTx(tx: Tx, accountId: string, plainAccount: boolean): Promise<AccountEnvelopeRepairCandidatesV1> {
    const membership = { accountId, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE };
    const artifacts = await hasArtifactEnvelopeRepairCandidatesInTx(tx, accountId);
    const tasks = await hasTaskEnvelopeRepairCandidatesInTx(tx, accountId);
    const savedSecrets = await hasSavedSecretEnvelopeRepairCandidatesInTx(tx, accountId);
    const teamLabels = await hasTeamLabelEnvelopeRepairCandidatesInTx(tx, accountId);
    const presetTeam = await tx.teamMembership.findFirst({ where: { ...membership, team: { ...membership.team,
        managedMachinePresets: { some: { archivedAt: null } },
    } }, select: { id: true } });
    const sessionMetadataUpgrades = await hasSessionMetadataPrivacyUpgradeCandidatesInTx(tx, accountId);
    const collections = !plainAccount && await hasOwnedCollectionEnvelopeRepairCandidatesInTx(tx, accountId);
    const discussions = !plainAccount && await hasDiscussionEnvelopeRepairCandidatesInTx(tx, accountId);
    return { artifacts, tasks, savedSecrets, teamLabels, machinePresets: presetTeam !== null, sessionMetadataUpgrades, collections,
        ...(discussions ? { discussions: true } : {}),
        ...(plainAccount ? { releasedContent: await hasReleasedEncryptedContentInTx(tx, accountId) } : {}) };
}

/**
 * 0.2 used a connected GitHub account for pull requests without a choice: the one saved last. An account 0.2 stored has no
 * display name, every GitHub sign-in of 0.3 stores one. Once a row of choices exists, the person's own choices hold.
 */
async function readReleasedGithubAccountIdInTx(tx: Tx, accountId: string,
    accounts: AccountConnectedServicesProjection["connectedAccountsV4"]): Promise<string | undefined> {
    const service = resolveLegacyQualifiedConnectedAccountService("github");
    const released = accounts.filter(({ ref, status, displayName }) => ref.service.pluginId === service.pluginId
        && ref.service.localId === service.localId && status !== "needs_reauth" && displayName === undefined);
    if (released.length === 0) return undefined;
    if ((await readConnectedAccountCatalogRowInTx(tx, { accountId, key: "purposes" })).status !== "absent") return undefined;
    const last = await tx.serviceAccountToken.findFirst({
        where: { accountId, servicePluginId: service.pluginId, serviceLocalId: service.localId,
            connectedAccountId: { in: released.map(({ ref }) => ref.accountId) } },
        orderBy: { updatedAt: "desc" }, select: { connectedAccountId: true },
    });
    return last?.connectedAccountId;
}

const ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT_V1 = 'application/json;happier-account-profile-projection=connected-accounts-v1';

const EMPTY_CONNECTED_SERVICES_PROJECTION: AccountConnectedServicesProjection = {
    connectedServices: [],
    connectedServicesV2: [],
    connectedServiceCredentialRevisionsV1: [],
    connectedAccountsV4: [],
    connectedAccountGroupsV4: [],
};

type PostgresAccountIdentityJson = Readonly<{
    provider: string;
    providerUserId: string;
    providerLogin: string | null;
    profile: unknown;
    showOnProfile: boolean;
    eligibilityStatus: "unknown" | "eligible" | "ineligible";
}>;

type PostgresAccountProfileSnapshotRow = Readonly<{
    name: string | null;
    firstName: string | null;
    lastName: string | null;
    username: string | null;
    avatar: Parameters<typeof projectPublicImageRef>[0];
    status: string;
    publicKey: string | null;
    encryptionMode: string;
    identities: readonly PostgresAccountIdentityJson[] | string | null;
    supporterRing: boolean;
}>;

async function readPostgresAccountProfileSnapshot(accountId: string, supporterEnabled: boolean) {
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) !== "postgres") return null;
    const rows = await inReadSnapshot(async tx => {
        if (typeof tx.$queryRaw !== "function") return null;
        return tx.$queryRaw<PostgresAccountProfileSnapshotRow[]>(prismaRuntime.sql`
            SELECT
                a."name",
                a."firstName",
                a."lastName",
                a."username",
                a."avatar",
                CAST(a."status" AS TEXT) AS "status",
                a."publicKey",
                a."encryptionMode",
                COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'provider', ai."provider",
                        'providerUserId', ai."providerUserId",
                        'providerLogin', ai."providerLogin",
                        'profile', ai."profile",
                        'showOnProfile', ai."showOnProfile",
                        'eligibilityStatus', CAST(ai."eligibilityStatus" AS TEXT)
                    ) ORDER BY ai."provider" ASC)
                    FROM "AccountIdentity" ai
                    WHERE ai."accountId" = a."id"
                ), '[]'::jsonb) AS "identities",
                a."supporterRing"
            FROM "Account" a
            WHERE a."id" = ${accountId}
              AND NOT EXISTS(SELECT 1 FROM "ServiceAccountToken" sat WHERE sat."accountId" = a."id")
              AND NOT EXISTS(SELECT 1 FROM "ConnectedServiceAuthGroup" csag WHERE csag."accountId" = a."id")
        `);
    }, { singleStatementRead: true });
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const row = rows[0]!;
    const rawIdentities = row.identities;
    const identities: readonly PostgresAccountIdentityJson[] = rawIdentities === null
        ? []
        : typeof rawIdentities === "string"
            ? (JSON.parse(rawIdentities) as PostgresAccountIdentityJson[])
            : rawIdentities;
    return {
        user: {
            name: row.name,
            firstName: row.firstName,
            lastName: row.lastName,
            username: row.username,
            avatar: row.avatar,
            status: row.status,
            publicKey: row.publicKey,
            encryptionMode: row.encryptionMode,
            AccountIdentity: identities,
        },
        supporterRingVisible: resolveSupporterDisplay(row, supporterEnabled),
    };
}

function sendAccountProfileWithContentEntityTag<T extends Record<string, unknown>>(
    request: FastifyRequest,
    reply: FastifyReply,
    contentPayload: T,
) {
    // Compute the ETag from profile content alone so volatile read-time `timestamp`
    // does not bust conditional GET validators while keeping the JSON wire schema intact.
    const etag = makeHttpEntityTag(JSON.stringify(contentPayload));
    return sendJsonWithHttpEntityTag(
        request,
        reply,
        { ...contentPayload, timestamp: Date.now() },
        etag,
    );
}

export function registerAccountProfileRoute(app: Fastify): void {
    app.post('/v1/account/profile', {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.profile") },
        schema: {
            body: AccountNameUpdateRequestV1Schema,
            response: { 200: AccountNameUpdateResponseV1Schema },
        },
    }, async (request, reply) => {
        const name = await inTx(async (tx) => {
            await acquireAccountChangePublicationLocksInTx(tx, [request.userId], { includeSingleAccount: true });
            let updatedName = request.body.name;
            enqueueAccountChangePublication(tx, [request.userId], async publicationTx => {
                // Compare only under the terminal Account writer fence so
                // concurrent equal replacements publish a single real change.
                const current = await publicationTx.account.findUniqueOrThrow({
                    where: { id: request.userId },
                    select: { name: true },
                });
                if (current.name === request.body.name) return;
                const account = await publicationTx.account.update({
                    where: { id: request.userId },
                    data: { name: request.body.name },
                    select: { name: true },
                });
                updatedName = account.name;
                const cursor = await markAccountChanged(publicationTx, {
                    accountId: request.userId, kind: 'account', entityId: 'self', hint: { name: true },
                });
                afterTx(publicationTx, () => eventRouter.emitUpdate({
                    userId: request.userId,
                    payload: buildUpdateAccountUpdate(request.userId, { name: updatedName }, cursor.resolveCursor(), randomKeyNaked(12)),
                    recipientFilter: { type: 'user-scoped-only' },
                }));
            });
            return transactionResult(() => updatedName);
        });
        return reply.send(recordAssembledResponse(AccountNameUpdateResponseV1Schema, {
            name,
            ...projectAccountNameToLegacyFieldsV1(name),
            timestamp: Date.now(),
        }));
    });
    app.get('/v1/account/profile', {
        preHandler: app.authenticate,
        schema: {
            querystring: z.object({
                includeDeploymentArrival: z.literal('1').optional(),
                includeRepairCandidates: z.literal('1').optional(),
                projection: z.enum(['full', 'self']).optional(),
            }),
        },
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.profile"),
        },
    }, async (request, reply) => {
        const userId = request.userId;
        if (request.query.projection === 'self') {
            // Single-row PK lookup: direct statement read avoids interactive RO TX framing.
            const user = await db.account.findUniqueOrThrow({
                where: { id: userId },
                select: {
                    name: true,
                    username: true,
                    avatar: true,
                },
            });
            return sendAccountProfileWithContentEntityTag(request, reply, {
                id: userId,
                name: user.name,
                ...projectAccountNameToLegacyFieldsV1(user.name),
                username: user.username,
                avatar: projectPublicImageRef(user.avatar),
            });
        }
        if (request.headers.accept === ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT_V1) {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const connectedAccounts = await inReadSnapshot(tx => buildAccountConnectedAccountsV4Projection({
                tx,
                accountId: userId,
                env: requestHomeEnv,
            }));
            return sendJsonWithHttpEntityTag(request, reply, {
                id: userId,
                connectedAccountsV4: connectedAccounts.connectedAccountsV4,
                connectedAccountGroupsV4: connectedAccounts.connectedAccountGroupsV4,
            });
        }
        const [requestHomeEnv, homeGovernancePolicy] = await Promise.all([
            readRequestHomeEnv(request),
            readRequestHomeGovernancePolicy(request),
        ]);
        const connectedServiceAccountGroupsEnabled = isServerFeatureEnabledForRequest("connectedServices.accountGroups", requestHomeEnv);
        const supporterEnabled = isServerFeatureEnabledForRequest("supporter", requestHomeEnv);
        const includeOptionalSections = request.query.includeDeploymentArrival === '1'
            || request.query.includeRepairCandidates === '1';
        // On PostgreSQL, a profile without connected services can use a single
        // MVCC statement. Connected profiles use the full snapshot below.
        const pgSnapshot = !includeOptionalSections ? await readPostgresAccountProfileSnapshot(userId, supporterEnabled) : null;
        if (pgSnapshot) {
            if (pgSnapshot.user.AccountIdentity.length === 0) {
                return sendAccountProfileWithContentEntityTag(request, reply, {
                    id: userId,
                    name: pgSnapshot.user.name,
                    ...projectAccountNameToLegacyFieldsV1(pgSnapshot.user.name),
                    username: pgSnapshot.user.username,
                    avatar: projectPublicImageRef(pgSnapshot.user.avatar),
                    ...(pgSnapshot.supporterRingVisible ? { supporterRingVisible: true } : {}),
                    linkedProviders: [],
                    linkedIdentityManagementV1: [],
                    connectedServices: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedServices,
                    connectedServicesV2: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedServicesV2,
                    connectedServiceCredentialRevisionsV1: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedServiceCredentialRevisionsV1,
                    connectedAccountsV4: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedAccountsV4,
                    connectedAccountGroupsV4: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedAccountGroupsV4,
                });
            }
            const { linkedProviders, linkedIdentityManagementV1 } = await inReadSnapshot(async tx => {
                const linkedProviders = await fetchLinkedProvidersForAccount({
                    tx,
                    accountId: userId,
                    preloadedIdentities: pgSnapshot.user.AccountIdentity,
                });
                const linkedIdentityManagementV1 = await buildLinkedIdentityManagementProjectionInTx(tx, {
                    accountId: userId,
                    env: requestHomeEnv,
                    preloadedAccount: pgSnapshot.user,
                    homeGovernancePolicy,
                });
                return { linkedProviders, linkedIdentityManagementV1 };
            });
            return sendAccountProfileWithContentEntityTag(request, reply, {
                id: userId,
                name: pgSnapshot.user.name,
                ...projectAccountNameToLegacyFieldsV1(pgSnapshot.user.name),
                username: pgSnapshot.user.username,
                avatar: projectPublicImageRef(pgSnapshot.user.avatar),
                ...(pgSnapshot.supporterRingVisible ? { supporterRingVisible: true } : {}),
                linkedProviders,
                linkedIdentityManagementV1,
                connectedServices: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedServices,
                connectedServicesV2: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedServicesV2,
                connectedServiceCredentialRevisionsV1: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedServiceCredentialRevisionsV1,
                connectedAccountsV4: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedAccountsV4,
                connectedAccountGroupsV4: EMPTY_CONNECTED_SERVICES_PROJECTION.connectedAccountGroupsV4,
            });
        }
        const { user, connectedServiceProjection, linkedProviders, linkedIdentityManagementV1, deploymentArrival, repairCandidates, pendingMachineContentRootIds, releasedGithubAccountId, supporterRingVisible } = await inReadSnapshot(async tx => {
            // Load Account and AccountIdentity once in this snapshot so linked-provider
            // presentation and linked-identity management share the same rows.
            const user = await tx.account.findUniqueOrThrow({
                where: { id: userId },
                select: {
                    name: true,
                    firstName: true,
                    lastName: true,
                    username: true,
                    avatar: true,
                    status: true,
                    publicKey: true,
                    encryptionMode: true,
                    supporterRing: true,
                    AccountIdentity: {
                        orderBy: { provider: "asc" },
                        select: {
                            provider: true,
                            providerUserId: true,
                            providerLogin: true,
                            profile: true,
                            showOnProfile: true,
                            eligibilityStatus: true,
                        },
                    },
                },
            });

            const connectedServiceProjection = await buildAccountConnectedServicesProjection({
                tx,
                accountId: userId,
                includeGroups: connectedServiceAccountGroupsEnabled,
                env: requestHomeEnv,
            });
            const currentLinkedProviders = await fetchLinkedProvidersForAccount({
                tx,
                accountId: userId,
                preloadedIdentities: user.AccountIdentity,
            });
            const currentManagement = await buildLinkedIdentityManagementProjectionInTx(tx, {
                accountId: userId,
                env: requestHomeEnv,
                preloadedAccount: user,
                homeGovernancePolicy,
            });
            const deploymentArrival = request.query.includeDeploymentArrival === '1'
                ? await readDeploymentArrivalInTx(tx, userId, readTeamOperationAuthenticationFromRequest(request)) : undefined;
            const repairCandidates = request.query.includeRepairCandidates === '1'
                ? await readEnvelopeRepairCandidatesInTx(tx, userId, user.encryptionMode === 'plain') : undefined;
            const pendingMachineContentRootIds = repairCandidates && user.encryptionMode === 'e2ee'
                ? await listPendingMachineContentRootIdsInTx(tx, userId) : [];
            const releasedGithubAccountId = repairCandidates
                ? await readReleasedGithubAccountIdInTx(tx, userId, connectedServiceProjection.connectedAccountsV4) : undefined;
            return {
                user,
                connectedServiceProjection,
                linkedProviders: currentLinkedProviders,
                linkedIdentityManagementV1: currentManagement,
                deploymentArrival,
                repairCandidates,
                pendingMachineContentRootIds,
                releasedGithubAccountId,
                supporterRingVisible: resolveSupporterDisplay(user, supporterEnabled),
            };
        });
        return sendAccountProfileWithContentEntityTag(request, reply, {
            id: userId,
            name: user.name,
            ...projectAccountNameToLegacyFieldsV1(user.name),
            username: user.username,
            avatar: projectPublicImageRef(user.avatar),
            ...(supporterRingVisible ? { supporterRingVisible: true } : {}),
            linkedProviders,
            linkedIdentityManagementV1,
            connectedServices: connectedServiceProjection.connectedServices,
            connectedServicesV2: connectedServiceProjection.connectedServicesV2,
            connectedServiceCredentialRevisionsV1: connectedServiceProjection.connectedServiceCredentialRevisionsV1,
            connectedAccountsV4: connectedServiceProjection.connectedAccountsV4,
            connectedAccountGroupsV4: connectedServiceProjection.connectedAccountGroupsV4,
            ...(deploymentArrival === undefined ? {} : { deploymentArrival }),
            ...(repairCandidates === undefined ? {} : { repairCandidates }),
            ...(pendingMachineContentRootIds.length === 0 ? {} : { pendingMachineContentRootIds }),
            ...(releasedGithubAccountId === undefined ? {} : { releasedGithubAccountId }),
        });
    });
}
