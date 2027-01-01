import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { readWebhookAddress } from './settleManagedRepositoryWebhookSaves';
import { readManagedSep3415WebhookRequest, registerManagedSep3415Webhook, sep3415RegistrationTriggerSelect } from './registerManagedSep3415Webhook';
import { isManagedSep3415EndpointKey, isManagedSep3415OpaqueRoute } from './endpointStore';
import { isSep3415WebhookContributionV1 } from './sep3415SubscriptionMetadata';
import { BrokerPermissionEnrollmentSuccessV1Schema, BrokerPermissionWithdrawalReceiptV1Schema, BrokerPermissionWithdrawalV1Schema,
    computeBrokerPermissionDigestV1,
    isBrokerEventPermissionV1, type BrokerPermissionEnrollmentV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import type { z } from 'zod/mini';

import {
    BrokerEntrySuccessV1Schema, computeBrokerEntryDigestV1, type BrokerEntrySubmissionV1,
} from '@happier-dev/protocol/broker/brokerEntryV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import {
    BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1,
    BrokerWebhookVerifierSettingsV1Schema,
    PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1,
    PrivateWebhookBrokerReferenceV1Schema,
    PrivateWebhookCredentialResultV1Schema,
    StoredEndpointEventPermissionsV1Schema,
    StoredPrivateWebhookBindingV1Schema,
    StoredSharedGitHubWebhookBindingV1Schema,
    type SignedPrivateWebhookCredentialV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { PluginWebhookSignedVerifierKindV1Schema } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { brokerFailure, brokerUncertain, brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';

import { markPluginWebhookRouteAccountsChangedInTxV1 } from './accountChange';
import { HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND } from './routingKind';
import { readPluginWebhookVerificationEvidenceKindV1, usesProviderWebhookSigningSecretV1 } from './verifiers/catalog';

export async function writePrivateWebhookCredential(accountId: string, signed: z.output<typeof SignedPrivateWebhookCredentialV1Schema>,
    signal: AbortSignal) {
    const { request } = signed;
    if (request.accountId !== accountId) return brokerFailure('broker_signer_unavailable');
    const reference = PrivateWebhookBrokerReferenceV1Schema.parse({
        brokerId: request.brokerId, homeId: request.homeId, accountId, tenantId: request.tenantId,
        projectId: request.projectId, resourceId: request.resourceId, resourceRevision: request.resourceRevision,
        provider: request.provider, routeId: request.routeId, endpointId: request.endpointId,
        endpointRevision: request.endpointRevision,
    });
    const endpoint = {
        id: reference.endpointId, accountId, routeId: reference.routeId,
        ...(request.operation === 'webhook.enroll' ? { revision: reference.endpointRevision } : {}),
        enabled: true, revokedAt: null, releasedAt: null, routingKind: 'accountEndpoint',
        route: { verifierKind: 'github_hmac_sha256_v1', enabled: true, revokedAt: null },
    } as const;
    const active = request.operation !== 'webhook.withdraw';
    if (active && !await db.pluginWebhookEndpoint.findFirst({ where: endpoint, select: { id: true } })) return brokerUnavailable();

    const result = await submitPrivateBrokerRequest(PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, signed,
        PrivateWebhookCredentialResultV1Schema, signal);
    if (!result.ok) return result;

    const committed = await inTx(async tx => {
        const route = await tx.pluginWebhookRoute.findUnique({ where: { id: reference.routeId },
            select: { privateBrokerCredential: true } });
        if (!route) return !active;
        const previous = StoredPrivateWebhookBindingV1Schema.safeParse(route.privateBrokerCredential);
        const prior = previous.data?.reference;
        if (prior && 'endpoint' in prior) return !active;
        const sameBinding = prior !== undefined
            && createCanonicalJsonSigningInput(prior) === createCanonicalJsonSigningInput(reference);
        if (request.operation === 'webhook.withdraw') {
            // Withdrawal belongs to the Broker even after Home retires or re-enrolls the endpoint.
            if (!previous.data?.active || !sameBinding) return true;
        } else {
            if (previous.data?.active && sameBinding) return true;
            if (request.operation === 'webhook.enroll') {
                if (previous.data?.active || prior?.resourceId === reference.resourceId
                    || (!previous.success && route.privateBrokerCredential !== null)) return false;
            } else {
                if (!previous.data?.active || !prior || reference.resourceRevision !== prior.resourceRevision + 1
                    || createCanonicalJsonSigningInput({ ...prior, resourceRevision: reference.resourceRevision })
                        !== createCanonicalJsonSigningInput(reference)) return false;
            }
            // Serialize credential changes with endpoint retirement and active-route changes.
            const current = await tx.pluginWebhookEndpoint.updateMany({ where: endpoint, data: { providerConfirmedAt: null } });
            if (current.count !== 1) return false;
        }
        await tx.pluginWebhookRoute.update({ where: { id: reference.routeId }, data: {
            privateBrokerCredential: { reference, active }, currentCredentialId: null, previousCredentialId: null,
        } });
        await tx.pluginWebhookCredential.deleteMany({ where: { routeId: reference.routeId } });
        await markPluginWebhookRouteAccountsChangedInTxV1(tx, reference.routeId);
        return true;
    }, { isolationLevel: 'Serializable' });
    return committed ? result : brokerUnavailable();
}

export function projectBrokerWebhookVerifier(route: Readonly<{
    opaqueRouteId?: string;
    id: string; verifierKind: string; privateBrokerCredential: unknown;
}>, providerRepositoryHookId: string | null, sharedEndpoint?: Readonly<{ installationId: string | null; brokerEventPermissions: unknown }>) {
    if (sharedEndpoint) {
        const stored = StoredSharedGitHubWebhookBindingV1Schema.safeParse(route.privateBrokerCredential).data;
        if (!stored || !sharedEndpoint.installationId || route.verifierKind !== 'github_hmac_sha256_v1') return;
        const eventPermissions = StoredEndpointEventPermissionsV1Schema.safeParse(sharedEndpoint.brokerEventPermissions).data;
        return { routeId: route.id, kind: 'github_hmac_sha256_v1' as const, githubInstallationId: sharedEndpoint.installationId,
            current: { entryDigest: stored.reference.entryDigest, ...(eventPermissions ? { eventPermissions } : {}) } };
    }
    const installed = StoredPrivateWebhookBindingV1Schema.safeParse(route.privateBrokerCredential).data;
    if (providerRepositoryHookId !== null
        && (!isManagedSep3415OpaqueRoute(route.opaqueRouteId) || !installed?.active || !('endpoint' in installed.reference))) return;
    if (installed?.active && 'resourceRevision' in installed.reference) return;
    const kind = PluginWebhookSignedVerifierKindV1Schema.safeParse(route.verifierKind);
    const hostedRepository = installed?.active && installed.repositoryRegistration?.confirmed;
    const homeToken = hostedRepository
        && BrokerWebhookVerifierSettingsV1Schema.safeParse(installed.signedVerifierEntry?.entry.settings.webhookVerifier).data?.homeToken;
    if (!kind.success || readPluginWebhookVerificationEvidenceKindV1(kind.data) !== (homeToken ? 'shared-token' : 'signed')) return;
    const current = installed?.active && 'endpoint' in installed.reference ? {
        entryDigest: installed.reference.verifierEntryDigest,
        ...(installed.eventPermissions ? { eventPermissions: installed.eventPermissions } : {}),
        ...(installed.signedVerifierEntry ? { signedEntry: installed.signedVerifierEntry } : {}),
    } : undefined;
    if (!current && usesProviderWebhookSigningSecretV1(kind.data)) return;
    return { routeId: route.id, kind: kind.data, ...(current ? { current } : {}),
        ...(installed?.active && installed.repositoryRegistration?.confirmed ? { hostedRepository: true as const } : {}) };
}

function readPrivateWebhookEndpoint({ entry, sealedSecret }: BrokerEntrySubmissionV1) {
    const { accountId, ref, destination, completion, settings } = entry;
    if (!sealedSecret || 'savedSecret' in ref || destination !== null || completion) return;
    const pin = BrokerWebhookVerifierSettingsV1Schema.safeParse(settings.webhookVerifier);
    if (!pin.success || pin.data.endpointId !== ref.accountId
        || readPluginWebhookVerificationEvidenceKindV1(pin.data.kind) !== (pin.data.homeToken ? 'shared-token' : 'signed')) return;
    const { endpointId, endpointRevision, routeId, kind } = pin.data;
    if ((entry.replaces && endpointRevision < 2) || (pin.data.homeEntryDigest && !entry.replaces)) return;
    const where = {
        id: endpointId, routeId, accountId,
        pluginId: ref.service.pluginId, webhookContributionId: ref.service.localId,
        enabled: true, revokedAt: null, releasedAt: null, routingKind: 'accountEndpoint',
        ...(pin.data.homeToken ? { setupKind: HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND } : {}),
        providerRepositoryHookId: null, route: { verifierKind: kind, enabled: true, revokedAt: null },
    } as const;
    return { where, endpoint: { routeId, endpointId, endpointRevision }, homeEntryDigest: pin.data.homeEntryDigest };
}

function selectWebhookVerifierEnrollment(
    target: NonNullable<ReturnType<typeof readPrivateWebhookEndpoint>>,
    entry: BrokerEntrySubmissionV1['entry'],
    current: { revision: number; route: { privateBrokerCredential: unknown } },
) {
    const { endpoint } = target;
    const prior = StoredPrivateWebhookBindingV1Schema.safeParse(current.route.privateBrokerCredential).data;
    if (prior?.active && 'endpoint' in prior.reference) {
        const { reference } = prior;
        if (reference.brokerId !== entry.brokerId || reference.homeId !== entry.homeId || reference.accountId !== entry.accountId
            || reference.endpoint.endpointId !== endpoint.endpointId || reference.endpoint.routeId !== endpoint.routeId) return;
        if (reference.verifierEntryDigest === computeBrokerEntryDigestV1(entry)
            && current.revision === endpoint.endpointRevision) return 'replay';
        // The provider and private verifier must continue to use the same enrolled secret.
        if (prior.repositoryRegistration) return;
        if (reference.verifierEntryDigest === (target.homeEntryDigest ?? entry.replaces)
            && prior.signedVerifierEntry?.entry.ownerSigningPublicKey === entry.ownerSigningPublicKey
            && current.revision === endpoint.endpointRevision - 1) return 'replace';
        return;
    }
    if (!entry.replaces && !prior?.active && current.revision === endpoint.endpointRevision) return 'install';
}

export async function admitHomeWebhookVerifierEnrollment(body: BrokerEntrySubmissionV1) {
    if (body.entry.authenticationModeId !== BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1) return;
    const target = readPrivateWebhookEndpoint(body);
    if (!target) return brokerUnavailable();
    const current = await db.pluginWebhookEndpoint.findFirst({ where: target.where,
        select: { revision: true, route: { select: { privateBrokerCredential: true } } } });
    if (!current || !selectWebhookVerifierEnrollment(target, body.entry, current)) return brokerUnavailable();
}

/** Move the existing route to private custody after the exact signed entry is enrolled. */
export async function completeHomeWebhookVerifierEnrollment(body: BrokerEntrySubmissionV1,
    response: Readonly<{ status: number; body: unknown }>) {
    if (body.entry.authenticationModeId !== BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1
        || response.status < 200 || response.status >= 300) return response;
    const target = readPrivateWebhookEndpoint(body);
    const accepted = BrokerEntrySuccessV1Schema.safeParse(response.body);
    const { v, brokerId, homeId, accountId } = body.entry;
    if (!target || !accepted.success || accepted.data.entryDigest !== computeBrokerEntryDigestV1(body.entry)) {
        return { status: 403, body: brokerUnavailable() };
    }
    const { endpoint, where } = target;
    const reference = { v, brokerId, homeId, accountId, endpoint, verifierEntryDigest: accepted.data.entryDigest };
    const committed = await inTx(async tx => {
        const current = await tx.pluginWebhookEndpoint.findFirst({ where,
            select: { revision: true, route: { select: { privateBrokerCredential: true } } } });
        if (!current) return false;
        const enrollment = selectWebhookVerifierEnrollment(target, body.entry, current);
        if (enrollment === 'replay') return true;
        if (!enrollment) return false;
        const changed = await tx.pluginWebhookEndpoint.updateMany({ where: { ...where, revision: current.revision },
            data: { providerConfirmedAt: null, revision: endpoint.endpointRevision } });
        if (changed.count !== 1) return false;
        const previous = StoredPrivateWebhookBindingV1Schema.safeParse(current.route.privateBrokerCredential).data;
        await tx.pluginWebhookRoute.update({ where: { id: endpoint.routeId }, data: {
            privateBrokerCredential: { reference, active: true, signedVerifierEntry: { entry: body.entry, signature: body.signature },
                ...(previous?.eventPermissions ? { eventPermissions: previous.eventPermissions } : {}) },
            currentCredentialId: null, previousCredentialId: null,
        } });
        await tx.pluginWebhookCredential.deleteMany({ where: { routeId: endpoint.routeId } });
        await markPluginWebhookRouteAccountsChangedInTxV1(tx, endpoint.routeId);
        return true;
    }, { isolationLevel: 'Serializable' });
    return committed ? response : { status: 403, body: brokerUnavailable() };
}

/** Publish only the opaque permission reference on the existing verifier route. */
export async function completeHomeWebhookEventEnrollment(
    { permission }: BrokerPermissionEnrollmentV1, response: Readonly<{ status: number; body: unknown }>,
    registration?: Readonly<{ request: object; forward: ForwardManagedPluginWebhookOperation }>,
) {
    if (!isBrokerEventPermissionV1(permission) || response.status < 200 || response.status >= 300) return response;
    const { permissionId, homeId, brokerId, ownerAccountId, replaces, subject: { endpoint, verifierEntryDigest, githubInstallationId } } = permission;
    const accepted = BrokerPermissionEnrollmentSuccessV1Schema.safeParse(response.body);
    const permissionDigest = computeBrokerPermissionDigestV1(permission);
    const rejected = { status: 403, body: brokerUnavailable() };
    if (!accepted.success || accepted.data.permissionId !== permissionId || accepted.data.permissionDigest !== permissionDigest) return rejected;
    const committed = await inTx(async tx => {
        const target = { id: endpoint.endpointId, revision: endpoint.endpointRevision, accountId: ownerAccountId,
            enabled: true, revokedAt: null, releasedAt: null } as const;
        const route = await tx.pluginWebhookRoute.findFirst({
            where: { id: endpoint.routeId, enabled: true, revokedAt: null,
                ...(githubInstallationId === undefined ? { accountEndpoint: target }
                    : { endpoints: { some: { ...target, providerInstallationId: githubInstallationId } } }) },
            select: { privateBrokerCredential: true,
                endpoints: { where: { id: endpoint.endpointId }, select: { brokerEventPermissions: true } } },
        });
        const stored = githubInstallationId === undefined ? StoredPrivateWebhookBindingV1Schema.safeParse(route?.privateBrokerCredential).data : undefined;
        const shared = githubInstallationId === undefined ? undefined : StoredSharedGitHubWebhookBindingV1Schema.safeParse(route?.privateBrokerCredential).data;
        if (shared) {
            if (shared.reference.entryDigest !== verifierEntryDigest || shared.reference.homeId !== homeId
                || shared.reference.brokerId !== brokerId) return false;
        } else if (!stored?.active || !('endpoint' in stored.reference) || stored.reference.verifierEntryDigest !== verifierEntryDigest
            || stored.reference.homeId !== homeId || stored.reference.accountId !== ownerAccountId || stored.reference.brokerId !== brokerId
            || stored.reference.endpoint.endpointId !== endpoint.endpointId || stored.reference.endpoint.routeId !== endpoint.routeId) return false;
        const refs = (shared ? StoredEndpointEventPermissionsV1Schema.safeParse(route?.endpoints[0]?.brokerEventPermissions).data
            : stored?.eventPermissions) ?? [];
        if (refs.some(ref => ref.permissionId === permissionId && ref.permissionDigest === permissionDigest)) return true;
        if (replaces && !refs.some(ref => ref.permissionId === replaces.permissionId && ref.permissionDigest === replaces.permissionDigest)) {
            return false;
        }
        const eventPermissions = [...refs.filter(ref => ref.permissionId !== replaces?.permissionId),
            { permissionId, permissionDigest, ...(permission.subject.trigger
                ? { trigger: permission.subject.trigger, receiptPublicKey: permission.receiptPublicKey } : {}) }];
        if (shared) await tx.pluginWebhookEndpoint.update({ where: { id: endpoint.endpointId }, data: { brokerEventPermissions: eventPermissions } });
        else await tx.pluginWebhookRoute.update({ where: { id: endpoint.routeId }, data: { privateBrokerCredential: { ...stored!, eventPermissions } } });
        return true;
    }, { isolationLevel: 'Serializable' }).catch(() => {
        log({ module: 'webhooks' }, 'Home could not publish the accepted Broker event permission');
        return undefined;
    });
    if (committed === undefined) return { status: 409, body: brokerUncertain() };
    if (!committed) return rejected;
    const pinned = permission.subject.trigger;
    if (!registration || !pinned || githubInstallationId !== undefined) return response;
    const pending = await db.pluginWebhookEndpoint.findFirst({
        where: { id: endpoint.endpointId, routeId: endpoint.routeId, revision: endpoint.endpointRevision,
            accountId: ownerAccountId, providerRepositoryHookId: null, enabled: true, revokedAt: null, releasedAt: null },
        select: { pluginId: true, webhookContributionId: true, ensureIdempotencyKey: true },
    });
    if (!pending || !isSep3415WebhookContributionV1(pending.pluginId, pending.webhookContributionId)
        || !isManagedSep3415EndpointKey(pending.ensureIdempotencyKey)) return response;
    const trigger = await db.automationTrigger.findFirst({
        where: {
            id: pinned.triggerId, automationId: pinned.automationId, revision: pinned.triggerRevision,
            kind: 'pluginEvent', enabled: true, deletedAt: null, webhookEndpointId: endpoint.endpointId,
            automation: { accountId: ownerAccountId, enabled: true, deletedAt: null, account: { encryptionMode: 'e2ee' } },
        },
        select: sep3415RegistrationTriggerSelect,
    });
    if (!trigger) return response;
    const managedRequest = readManagedSep3415WebhookRequest(trigger, 'e2ee');
    if (!managedRequest) return response;
    const { result } = await registerManagedSep3415Webhook({
        accountId: ownerAccountId, request: managedRequest,
        publicBaseUrl: await readWebhookAddress(registration.request), forward: registration.forward,
    });
    return { ...response, body: { ...accepted.data, managedSep3415Webhook: result } };
}

/** Drop the exact retired permission from the Home projection after its Broker acknowledgement. */
export async function completeHomeWebhookEventWithdrawal(
    endpointId: string, request: z.output<typeof BrokerPermissionWithdrawalV1Schema>,
    response: Readonly<{ status: number; body: unknown }>,
) {
    if (response.status < 200 || response.status >= 300) return response;
    const receipt = BrokerPermissionWithdrawalReceiptV1Schema.safeParse(response.body).data;
    const { ownerAccountId, homeId, brokerId, permissionId, permissionDigest } = request;
    if (!receipt || receipt.homeId !== homeId || receipt.brokerId !== brokerId
        || receipt.permissionId !== permissionId || receipt.permissionDigest !== permissionDigest) {
        return { status: 403, body: brokerUnavailable() };
    }
    await inTx(async tx => {
        const route = await tx.pluginWebhookRoute.findFirst({
            where: { OR: [{ accountEndpoint: { id: endpointId, accountId: ownerAccountId } },
                { endpoints: { some: { id: endpointId, accountId: ownerAccountId } } }] },
            select: { id: true, privateBrokerCredential: true,
                endpoints: { where: { id: endpointId }, select: { brokerEventPermissions: true } } },
        });
        if (!route) return;
        const stored = StoredPrivateWebhookBindingV1Schema.safeParse(route.privateBrokerCredential).data;
        const shared = StoredSharedGitHubWebhookBindingV1Schema.safeParse(route.privateBrokerCredential).data;
        const reference = shared?.reference ?? stored?.reference;
        const refs = shared ? StoredEndpointEventPermissionsV1Schema.safeParse(route.endpoints[0]?.brokerEventPermissions).data : stored?.eventPermissions;
        if (!refs || reference?.homeId !== homeId || reference.brokerId !== brokerId) return;
        const remaining = refs.filter(ref => ref.permissionId !== permissionId || ref.permissionDigest !== permissionDigest);
        if (remaining.length === refs.length) return;
        if (shared) await tx.pluginWebhookEndpoint.update({ where: { id: endpointId }, data: { brokerEventPermissions: remaining } });
        else await tx.pluginWebhookRoute.update({ where: { id: route.id }, data: { privateBrokerCredential: { ...stored!, eventPermissions: remaining } } });
    }, { isolationLevel: 'Serializable' });
    return response;
}
