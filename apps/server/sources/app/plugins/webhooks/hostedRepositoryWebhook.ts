import { HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED } from '@happier-dev/protocol/automations/event-setup-result';
import { randomBytes } from 'node:crypto';
import { BROKER_JOBS_PATH_V1, BROKER_PROVIDER_REGISTRATIONS_PATH_V1, BrokerJobSuccessV1Schema,
    BrokerProviderRegistrationChangeResultV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { QualifiedPluginActionIdSchema } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { HostedRepositoryWebhookSetupV1Schema, type HostedRepositoryWebhookRegisterV1,
    type HostedRepositoryWebhookStageV1 } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { BrokerWebhookVerifierSettingsV1Schema, StoredPrivateWebhookBindingV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { brokerFailure, brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readHomeConfigEnv } from '@/app/home/settings/homeSettings';
import { readHostedBrokerContributions } from '@/app/plugins/readHostedBrokerContributions';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';

import { createInitialPluginWebhookCredentialTxV1 } from './credentialStore';
import { markPluginWebhookRouteAccountsChangedInTxV1 } from './accountChange';
import { formatPluginWebhookEndpointPublicUrlV1, revokePluginWebhookEndpointV1 } from './endpointStore';
import { HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND } from './routingKind';

const hostedOperations = readHostedBrokerContributions([]);
const setupKind = HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND;
const active = { enabled: true, revokedAt: null, releasedAt: null } as const;

function sourceInstance(repositoryId: string, endpointId: string) {
    return `hosted-repository:${repositoryId}:${endpointId}`;
}

export async function stageHostedRepositoryWebhook(accountId: string, input: HostedRepositoryWebhookStageV1) {
    const selection = await hostedOperations.readAction(input.actionId);
    const declaration = selection?.operation.repositoryWebhook;
    const publicBase = resolveConfiguredPublicServerUrl(await readHomeConfigEnv());
    if (!publicBase || new URL(publicBase).protocol !== 'https:' || !declaration || !selection?.operation.registration) return;
    const { pluginId } = selection.plugin;
    const { contributionLocalId, eventLocalId, handlerActionId } = declaration;
    const verifierKind = input.homeToken ? declaration.homeTokenVerifierKind : declaration.verifierKind;
    if (!verifierKind) return;
    const opaqueRouteId = `wh_route_${randomBytes(16).toString('base64url')}`;
    const id = formatPluginWebhookEndpointIdV1(randomBytes(16));
    const sourceInstanceId = sourceInstance(input.repositoryId, id);
    const publicUrl = formatPluginWebhookEndpointPublicUrlV1(publicBase, opaqueRouteId);
    return inTx(async tx => {
        const { id: routeId } = await tx.pluginWebhookRoute.create({
            data: { opaqueRouteId, verifierKind, routingKind: 'accountEndpoint', policyVersion: 1 },
            select: { id: true },
        });
        const { revision } = await tx.pluginWebhookEndpoint.create({
            data: {
                id, routeId, accountId, pluginId, sourceInstanceId,
                webhookContributionId: contributionLocalId, handlerActionId,
                checkIdDigest: id, ensureIdempotencyKey: id, ensureRequestFingerprint: input.actionId,
                setupKind, routingKind: 'accountEndpoint',
            },
            select: { revision: true },
        });
        await tx.pluginWebhookRoute.update({ where: { id: routeId }, data: { accountEndpointId: id } });
        return { webhookEndpointId: id, routeId, revision, kind: verifierKind, sourceInstanceId, publicUrl,
            contribution: { pluginId, localId: contributionLocalId }, event: { pluginId, localId: eventLocalId } };
    });
}

async function removeHostedProviderWebhook(operationId: string, signal: AbortSignal) {
    const answer = await submitPrivateBrokerRequestWithStatus(BROKER_PROVIDER_REGISTRATIONS_PATH_V1,
        { registrationRef: operationId, operation: 'remove' }, BrokerProviderRegistrationChangeResultV1Schema, signal);
    const result = BrokerProviderRegistrationChangeResultV1Schema.safeParse(answer.body);
    return result.success && result.data.outcome === 'removed';
}

export async function retireHostedRepositoryWebhook(accountId: string, webhookEndpointId: string, signal: AbortSignal) {
    const endpoint = await db.pluginWebhookEndpoint.findFirst({
        where: { id: webhookEndpointId, accountId, setupKind },
        select: { revision: true, routeId: true },
    });
    if (!endpoint) return { kind: 'retained' as const };
    const revoked = await revokePluginWebhookEndpointV1({
        accountId, webhookEndpointId, expectedRevision: endpoint.revision,
        idempotencyKey: `${webhookEndpointId}:retire:${endpoint.revision}`, onlyIfUnused: true,
    });
    if (revoked.kind === 'inUse') return { kind: 'retained' as const };
    const route = await db.pluginWebhookRoute.findUnique({ where: { id: endpoint.routeId }, select: { privateBrokerCredential: true } });
    const reference = StoredPrivateWebhookBindingV1Schema.safeParse(route?.privateBrokerCredential).data?.repositoryRegistration;
    if (!reference || await removeHostedProviderWebhook(reference.operationId, signal)) return { kind: 'removed' as const };
    return { kind: 'unavailable' as const, code: HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED };
}

export async function registerHostedRepositoryWebhook(accountId: string, input: HostedRepositoryWebhookRegisterV1, signal: AbortSignal) {
    const denied = { status: 403, body: brokerUnavailable() };
    const { job, webhookEndpointId } = input;
    const { requester, homeId, brokerId, actionId, operationId } = job.press.request;
    const operands = HostedRepositoryWebhookSetupV1Schema.safeParse(job.input).data;
    if (!operands || requester.accountId !== accountId || requester.sessionId !== null) return denied;
    const publicBase = resolveConfiguredPublicServerUrl(await readHomeConfigEnv());
    if (!publicBase) return denied;
    const where = { id: webhookEndpointId, accountId, setupKind, ...active };
    const reserved = await inTx(async tx => {
        if (homeId !== await readCurrentServerIdentityId(process.env, tx)) return false;
        const endpoint = await tx.pluginWebhookEndpoint.findFirst({ where, select: {
            revision: true, routeId: true, sourceInstanceId: true, ensureRequestFingerprint: true,
            route: { select: { opaqueRouteId: true, enabled: true, revokedAt: true, privateBrokerCredential: true } },
        } });
        if (!endpoint?.route.enabled || endpoint.route.revokedAt || endpoint.ensureRequestFingerprint !== actionId
            || endpoint.sourceInstanceId !== sourceInstance(operands.repositoryId, webhookEndpointId)
            || operands.publicUrl !== formatPluginWebhookEndpointPublicUrlV1(publicBase, endpoint.route.opaqueRouteId)) return false;
        const binding = StoredPrivateWebhookBindingV1Schema.safeParse(endpoint.route.privateBrokerCredential).data;
        if (!binding?.active || !('endpoint' in binding.reference)) return false;
        const pin = BrokerWebhookVerifierSettingsV1Schema.safeParse(binding.signedVerifierEntry?.entry.settings.webhookVerifier).data;
        if (!pin || pin.homeToken !== operands.homeToken || Boolean(pin.homeToken) !== Boolean(input.homeVerificationToken)
            || pin.repositoryOrigin !== operands.repositoryOrigin) return false;
        const { reference } = binding;
        if (reference.accountId !== accountId || reference.homeId !== homeId || reference.brokerId !== brokerId
            || reference.endpoint.endpointId !== webhookEndpointId || reference.endpoint.routeId !== endpoint.routeId
            || reference.endpoint.endpointRevision !== endpoint.revision) return false;
        if (binding.repositoryRegistration) return binding.repositoryRegistration.operationId === operationId;
        await tx.pluginWebhookRoute.update({ where: { id: endpoint.routeId }, data: {
            privateBrokerCredential: { ...binding, repositoryRegistration: { operationId, confirmed: false } },
        } });
        return true;
    }, { isolationLevel: 'Serializable' });
    if (!reserved) return denied;

    const answer = await submitPrivateBrokerRequestWithStatus(BROKER_JOBS_PATH_V1, job, BrokerJobSuccessV1Schema, signal);
    const receipt = BrokerJobSuccessV1Schema.safeParse(answer.body).data;
    if (answer.status < 200 || answer.status >= 300 || !receipt) return answer;
    if (!receipt.result || typeof receipt.result !== 'object' || !('registrationRef' in receipt.result)
        || receipt.result.registrationRef !== operationId) return denied;
    const confirmed = await inTx(async tx => {
        const endpoint = await tx.pluginWebhookEndpoint.findFirst({ where,
            select: { routeId: true, route: { select: { privateBrokerCredential: true } } } });
        if (!endpoint) return false;
        const binding = StoredPrivateWebhookBindingV1Schema.safeParse(endpoint.route.privateBrokerCredential).data;
        if (!binding?.active || binding.repositoryRegistration?.operationId !== operationId) return false;
        if (!binding.repositoryRegistration.confirmed) {
            if (input.homeVerificationToken) {
                await createInitialPluginWebhookCredentialTxV1(tx, { routeId: endpoint.routeId,
                    credentialVersionId: operationId, secret: input.homeVerificationToken, hostedHomeToken: true });
            }
            await tx.pluginWebhookRoute.update({ where: { id: endpoint.routeId }, data: {
                privateBrokerCredential: { ...binding, repositoryRegistration: { operationId, confirmed: true } },
            } });
            await markPluginWebhookRouteAccountsChangedInTxV1(tx, endpoint.routeId);
        }
        return true;
    }, { isolationLevel: 'Serializable' });
    if (confirmed) return answer;
    const removed = await removeHostedProviderWebhook(operationId, signal);
    return { status: 409, body: brokerFailure(removed ? 'setup_stale' : HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED) };
}

/** The Automation writer can attach only the stored, confirmed repository endpoint and its declared push Event. */
export async function readHostedRepositoryWebhookEndpointTx(tx: Tx, input: Readonly<{
    accountId: string; webhookEndpointId: string; sourceInstanceId: string; event: PluginContributionIdentityV1;
}>) {
    const endpoint = await tx.pluginWebhookEndpoint.findFirst({
        where: { id: input.webhookEndpointId, accountId: input.accountId, sourceInstanceId: input.sourceInstanceId,
            setupKind, ...active, route: { enabled: true, revokedAt: null } },
        select: { ensureRequestFingerprint: true, route: { select: { privateBrokerCredential: true } } },
    });
    if (!endpoint) return false;
    const binding = StoredPrivateWebhookBindingV1Schema.safeParse(endpoint.route.privateBrokerCredential).data;
    if (!binding?.active || !binding.repositoryRegistration?.confirmed) return false;
    const actionId = QualifiedPluginActionIdSchema.safeParse(endpoint.ensureRequestFingerprint).data;
    const selection = actionId && await hostedOperations.readAction(actionId);
    return Boolean(selection && selection.plugin.pluginId === input.event.pluginId
        && selection.operation.repositoryWebhook?.eventLocalId === input.event.localId);
}
