import { projectPublicImageRef } from "@/storage/blob/files";
import { fetchLinkedProvidersForAccount } from "@/app/auth/providers/linkedProviders";
import { type Fastify } from "../../types";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { buildAccountConnectedServicesProjection } from "./connectedServicesProjection";
import { afterTx, inReadSnapshot, inTx, transactionResult, type Tx } from "@/storage/inTx";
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
import { hasTaskEnvelopeRepairCandidatesInTx } from "@/app/todos/taskAccessService";
import { hasSavedSecretEnvelopeRepairCandidatesInTx } from "@/app/account/savedSecrets/savedSecretRecipientAudience";
import { hasSessionMetadataPrivacyUpgradeCandidatesInTx } from "@/app/session/metadata/sessionMetadataRecipientProjection";
import { hasTeamLabelEnvelopeRepairCandidatesInTx } from "@/app/teams/labelEnvelopes";
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from "@/app/teams/memberships/effectiveMembership";

async function readEnvelopeRepairCandidatesInTx(tx: Tx, accountId: string): Promise<AccountEnvelopeRepairCandidatesV1> {
    const membership = { accountId, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE };
    const [artifacts, tasks, savedSecrets, teamLabels, presetTeam, sessionMetadataUpgrades] = await Promise.all([
        hasArtifactEnvelopeRepairCandidatesInTx(tx, accountId),
        hasTaskEnvelopeRepairCandidatesInTx(tx, accountId),
        hasSavedSecretEnvelopeRepairCandidatesInTx(tx, accountId),
        hasTeamLabelEnvelopeRepairCandidatesInTx(tx, accountId),
        tx.teamMembership.findFirst({ where: { ...membership, team: { ...membership.team,
            managedMachinePresets: { some: { archivedAt: null } },
        } }, select: { id: true } }),
        hasSessionMetadataPrivacyUpgradeCandidatesInTx(tx, accountId),
    ]);
    return { artifacts, tasks, savedSecrets, teamLabels, machinePresets: presetTeam !== null, sessionMetadataUpgrades };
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
        return reply.send({ name, ...projectAccountNameToLegacyFieldsV1(name), timestamp: Date.now() });
    });
    app.get('/v1/account/profile', {
        preHandler: app.authenticate,
        schema: { querystring: z.object({ includeDeploymentArrival: z.literal('1').optional(), includeRepairCandidates: z.literal('1').optional() }) },
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.profile"),
        },
    }, async (request, reply) => {
        const [requestHomeEnv, homeGovernancePolicy] = await Promise.all([
            readRequestHomeEnv(request),
            readRequestHomeGovernancePolicy(request),
        ]);
        const userId = request.userId;
        const connectedServiceAccountGroupsEnabled = isServerFeatureEnabledForRequest("connectedServices.accountGroups", requestHomeEnv);
        const { user, connectedServiceProjection, linkedProviders, linkedIdentityManagementV1, deploymentArrival, repairCandidates } = await inReadSnapshot(async tx => {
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
                    AccountIdentity: {
                        orderBy: { provider: "asc" },
                        select: {
                            provider: true,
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
            const [currentLinkedProviders, currentManagement, deploymentArrival, repairCandidates] = await Promise.all([
                fetchLinkedProvidersForAccount({
                    tx,
                    accountId: userId,
                    preloadedIdentities: user.AccountIdentity,
                    homeGovernancePolicy,
                }),
                buildLinkedIdentityManagementProjectionInTx(tx, {
                    accountId: userId,
                    env: requestHomeEnv,
                    preloadedAccount: user,
                    homeGovernancePolicy,
                }),
                request.query.includeDeploymentArrival === '1'
                    ? readDeploymentArrivalInTx(tx, userId, readTeamOperationAuthenticationFromRequest(request)) : undefined,
                request.query.includeRepairCandidates === '1' ? readEnvelopeRepairCandidatesInTx(tx, userId) : undefined,
            ]);
            return {
                user,
                connectedServiceProjection,
                linkedProviders: currentLinkedProviders,
                linkedIdentityManagementV1: currentManagement,
                deploymentArrival,
                repairCandidates,
            };
        });
        return reply.send({
            id: userId,
            timestamp: Date.now(),
            name: user.name,
            ...projectAccountNameToLegacyFieldsV1(user.name),
            username: user.username,
            avatar: projectPublicImageRef(user.avatar),
            linkedProviders,
            linkedIdentityManagementV1,
            connectedServices: connectedServiceProjection.connectedServices,
            connectedServicesV2: connectedServiceProjection.connectedServicesV2,
            connectedServiceCredentialRevisionsV1: connectedServiceProjection.connectedServiceCredentialRevisionsV1,
            connectedAccountsV4: connectedServiceProjection.connectedAccountsV4,
            connectedAccountGroupsV4: connectedServiceProjection.connectedAccountGroupsV4,
            ...(deploymentArrival === undefined ? {} : { deploymentArrival }),
            ...(repairCandidates === undefined ? {} : { repairCandidates }),
        });
    });
}
