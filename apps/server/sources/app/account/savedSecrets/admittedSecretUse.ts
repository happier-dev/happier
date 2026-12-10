import type {
    HostedWorkerSecretPurposeV1,
    HostedWorkerSecretServiceV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { PluginWebhookTelegramStatusNoticeBindingV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import type { CloudDataViewClaim } from '@/app/automations/automationCloudClaimService';
import { inTx, type Tx } from '@/storage/inTx';

const ADMITTED_SECRET_USE_BRAND = Symbol('happier.savedSecrets.admittedSecretUse');

export type AdmittedSecretDomainOwner =
    | 'plugin_webhook_endpoint'
    | 'managed_machine'
    | 'deployment_environment'
    | 'data_view'
    | 'growth_worker';

export type GrowthWorkerSecretPurpose = Extract<HostedWorkerSecretPurposeV1, `growth_${string}`>;

/**
 * Unforgeable, domain-owner-minted capability authorizing one hosted worker read of a single
 * SavedSecretResource revision for a single `(service, purpose)` pair until `expiresAt`.
 *
 * Callers CANNOT construct this from a plain object literal: `readHostedWorkerSavedSecretInTx`
 * verifies the module-private brand symbol minted only after reading the real durable domain row.
 */
export interface AdmittedSecretUse<
    S extends HostedWorkerSecretServiceV1 = HostedWorkerSecretServiceV1,
    P extends HostedWorkerSecretPurposeV1 = HostedWorkerSecretPurposeV1,
> {
    readonly [ADMITTED_SECRET_USE_BRAND]: true;
    readonly domainOwner: AdmittedSecretDomainOwner;
    readonly requesterAccountId: string;
    readonly resourceId: string;
    readonly expectedRevision: number;
    readonly expectedTeamId?: string | null;
    readonly service: S;
    readonly purpose: P;
    readonly jobId: string;
    readonly bindingId: string;
    readonly workerIdentity: string;
    readonly expiresAt: Date;
}

export type AdmittedSecretUseMintError =
    | 'invalid_usage_context'
    | 'binding_not_found'
    | 'binding_secret_mismatch'
    | 'admission_expired';

export type AdmittedSecretUseMintResult<
    S extends HostedWorkerSecretServiceV1,
    P extends HostedWorkerSecretPurposeV1,
> =
    | Readonly<{ ok: true; value: AdmittedSecretUse<S, P> }>
    | Readonly<{ ok: false; error: AdmittedSecretUseMintError }>;

export type AdmittedDeploymentTargetCheckSecretUse = Omit<AdmittedSecretUse<'always_on', 'api_deploy'>, 'expiresAt' | 'domainOwner'> & {
    readonly transaction: Tx;
    readonly domainOwner: 'deployment_target_check';
};

export function isAdmittedSecretUse(value: unknown): value is AdmittedSecretUse | AdmittedDeploymentTargetCheckSecretUse {
    return typeof value === 'object'
        && value !== null
        && (value as Record<PropertyKey, unknown>)[ADMITTED_SECRET_USE_BRAND] === true;
}

/** Authorize an immediate hosted target read and pin the credential open to this transaction. */
export async function mintDeploymentTargetCheckSecretUseInTx(tx: Tx, input: Readonly<{
    serverId: string;
    projectSourceId: string;
    environmentId?: string;
    requesterAccountId: string;
    requestId: string;
    hostedCredential: { resourceId: string; resourceRevision: number };
    authentication: import('@/app/deployments/deploymentAdmission').DeploymentAuthentication;
}>) {
    const { canAdmitHostedDeployment, resolveDeploymentEnvironmentAdmissionInTx } = await import('@/app/deployments/deploymentAdmission');
    const { loadDeploymentEnvironmentInTx } = await import('@/app/deployments/deploymentEnvironmentService');
    const environmentRead = input.environmentId
        ? await loadDeploymentEnvironmentInTx(tx, input.requesterAccountId, input.serverId, input.environmentId, input.authentication)
        : undefined;
    if (environmentRead?.ok === false) return environmentRead;
    const loaded = environmentRead ?? await resolveDeploymentEnvironmentAdmissionInTx(
        tx, input.requesterAccountId, { ...input, includeDeletedSource: false }, input.authentication,
    );
    if (!loaded.ok) return loaded;
    if (loaded.admission.source.id !== input.projectSourceId) return { ok: false as const, error: 'deployment_unavailable' as const };
    if (!canAdmitHostedDeployment(loaded.admission.owner, input.requesterAccountId, input.authentication)) {
        return { ok: false as const, error: 'deployment_access_denied' as const };
    }
    const environment = environmentRead?.row;
    if (environment && environment.controllerMachineId !== null) return { ok: false as const, error: 'unsupported_action' as const };
    const use: AdmittedDeploymentTargetCheckSecretUse = Object.freeze({
        [ADMITTED_SECRET_USE_BRAND]: true as const, transaction: tx,
        domainOwner: 'deployment_target_check', workerIdentity: 'deployment_worker',
        service: 'always_on', purpose: 'api_deploy', jobId: input.requestId, bindingId: input.projectSourceId,
        requesterAccountId: input.requesterAccountId, resourceId: input.hostedCredential.resourceId,
        expectedRevision: input.hostedCredential.resourceRevision,
    });
    return { ok: true as const, use, source: loaded.admission.source, owner: loaded.admission.owner, environment };
}

function createAdmittedSecretUse<
    S extends HostedWorkerSecretServiceV1,
    P extends HostedWorkerSecretPurposeV1,
>(input: Readonly<{
    domainOwner: AdmittedSecretDomainOwner;
    requesterAccountId: string;
    resourceId: string;
    expectedRevision: number;
    expectedTeamId?: string | null;
    service: S;
    purpose: P;
    jobId: string;
    bindingId: string;
    workerIdentity: string;
    expiresAt: Date;
    now: Date;
}>): AdmittedSecretUseMintResult<S, P> {
    const requesterAccountId = input.requesterAccountId.trim();
    const resourceId = input.resourceId.trim();
    const jobId = input.jobId.trim();
    const bindingId = input.bindingId.trim();
    const workerIdentity = input.workerIdentity.trim();
    if (
        !requesterAccountId
        || !resourceId
        || !jobId
        || !bindingId
        || !workerIdentity
        || !Number.isInteger(input.expectedRevision)
        || input.expectedRevision < 1
        || (input.expectedTeamId !== undefined && input.expectedTeamId !== null && !input.expectedTeamId.trim())
        || !(input.expiresAt instanceof Date)
        || Number.isNaN(input.expiresAt.getTime())
    ) {
        return { ok: false, error: 'invalid_usage_context' };
    }
    if (input.expiresAt.getTime() <= input.now.getTime()) {
        return { ok: false, error: 'admission_expired' };
    }
    return {
        ok: true,
        value: Object.freeze({
            [ADMITTED_SECRET_USE_BRAND]: true as const,
            domainOwner: input.domainOwner,
            requesterAccountId,
            resourceId,
            expectedRevision: input.expectedRevision,
            ...(input.expectedTeamId !== undefined ? { expectedTeamId: input.expectedTeamId } : {}),
            service: input.service,
            purpose: input.purpose,
            jobId,
            bindingId,
            workerIdentity,
            expiresAt: input.expiresAt,
        }),
    };
}

/**
 * Mints an authoritative `AdmittedSecretUse` from a live, non-revoked `PluginWebhookEndpoint`
 * durable row (and verifies `telegramStatusNoticeBinding` for `channel_status_notice`).
 */
export async function mintPluginWebhookSecretUseInTx<
    P extends 'channel_status_notice' | 'webhook_ingress',
>(
    tx: Tx,
    input: Readonly<{
        endpointId: string;
        requesterAccountId: string;
        jobId: string;
        purpose: P;
        workerIdentity: string;
        expiresAt: Date;
        now?: Date;
        /** For `webhook_ingress`, the secret resource pinned on the endpoint; for `channel_status_notice`, derived from durable `telegramStatusNoticeBinding`. */
        resourceId?: string;
        expectedRevision?: number;
    }>,
): Promise<AdmittedSecretUseMintResult<'always_on', P>> {
    const now = input.now ?? new Date();
    const endpoint = await tx.pluginWebhookEndpoint.findFirst({
        where: {
            id: input.endpointId,
            accountId: input.requesterAccountId,
            enabled: true,
            revokedAt: null,
            releasedAt: null,
        },
        select: {
            id: true,
            accountId: true,
            telegramStatusNoticeBinding: true,
        },
    });
    if (!endpoint) return { ok: false, error: 'binding_not_found' };

    let resourceId: string;
    let expectedRevision: number;
    if (input.purpose === 'channel_status_notice') {
        const parsed = PluginWebhookTelegramStatusNoticeBindingV1Schema.safeParse(endpoint.telegramStatusNoticeBinding);
        if (!parsed.success) return { ok: false, error: 'binding_secret_mismatch' };
        resourceId = parsed.data.resourceId;
        expectedRevision = parsed.data.resourceRevision;
        if (
            (input.resourceId !== undefined && input.resourceId !== resourceId)
            || (input.expectedRevision !== undefined && input.expectedRevision !== expectedRevision)
        ) {
            return { ok: false, error: 'binding_secret_mismatch' };
        }
    } else {
        if (!input.resourceId || input.expectedRevision === undefined) {
            return { ok: false, error: 'invalid_usage_context' };
        }
        resourceId = input.resourceId;
        expectedRevision = input.expectedRevision;
    }

    return createAdmittedSecretUse({
        domainOwner: 'plugin_webhook_endpoint',
        requesterAccountId: input.requesterAccountId,
        resourceId,
        expectedRevision,
        service: 'always_on',
        purpose: input.purpose,
        jobId: input.jobId,
        bindingId: endpoint.id,
        workerIdentity: input.workerIdentity,
        expiresAt: input.expiresAt,
        now,
    });
}

/**
 * Mints a credential use from the requester's live Machine or its pending hosted orphan cleanup.
 */
export async function mintManagedMachineSecretUseInTx(
    tx: Tx,
    input: Readonly<{
        managedMachineId: string;
        requesterAccountId: string;
        resourceId: string;
        expectedRevision: number;
        jobId: string;
        workerIdentity: string;
        expiresAt: Date;
        now?: Date;
        hostedPreset?: true | 'orphan-cleanup';
    }>,
): Promise<AdmittedSecretUseMintResult<'always_on', 'cloud_machine_wake'>> {
    const now = input.now ?? new Date();
    const machine = await tx.managedMachine.findFirst({
        where: {
            id: input.managedMachineId,
            custodianAccountId: input.requesterAccountId,
            archivedAt: null,
            ...(input.hostedPreset ? { ...(input.hostedPreset === 'orphan-cleanup'
                ? { creationState: 'canceled', desired: 'delete', desiredWhen: 'now', enrolledMachineId: null, allocation: { in: ['bound', 'may-exist'] } }
                : { creationState: 'active' }), controllerMachineId: null,
                controllerInstallationId: null, admittedActionRequestId: input.jobId } : {}),
        },
        select: { id: true, bootstrapCredentialRef: true },
    });
    if (!machine) return { ok: false, error: 'binding_not_found' };
    const ref = machine.bootstrapCredentialRef as { kind?: unknown; resourceId?: unknown; resourceRevision?: unknown } | null;
    if (input.hostedPreset && (ref?.kind !== 'shared_resource' || ref.resourceId !== input.resourceId
        || ref.resourceRevision !== input.expectedRevision)) {
        return { ok: false, error: 'binding_secret_mismatch' };
    }
    if (!input.hostedPreset && ref && typeof ref === 'object') {
        if (typeof ref.resourceId === 'string' && ref.resourceId !== input.resourceId) {
            return { ok: false, error: 'binding_secret_mismatch' };
        }
        if (typeof ref.resourceRevision === 'number' && ref.resourceRevision !== input.expectedRevision) {
            return { ok: false, error: 'binding_secret_mismatch' };
        }
    }
    return createAdmittedSecretUse({
        domainOwner: 'managed_machine',
        requesterAccountId: input.requesterAccountId,
        resourceId: input.resourceId,
        expectedRevision: input.expectedRevision,
        service: 'always_on',
        purpose: 'cloud_machine_wake',
        jobId: input.jobId,
        bindingId: machine.id,
        workerIdentity: input.workerIdentity,
        expiresAt: input.expiresAt,
        now,
    });
}

/**
 * Pin the requester's Saved Secret for an already admitted Growth job. The
 * canonical worker reader opens the exact revision and checks persisted consent.
 */
export async function mintGrowthWorkerSecretUseInTx<P extends GrowthWorkerSecretPurpose>(
    tx: Tx,
    input: Readonly<{
        requesterAccountId: string;
        resourceId: string;
        expectedRevision: number;
        purpose: P;
        jobId: string;
        expiresAt: Date;
        now?: Date;
    } & (P extends 'growth_gsc_sync' ? { expectedTeamId?: string | null } : { expectedTeamId: string | null })>,
): Promise<AdmittedSecretUseMintResult<'always_on', P>> {
    if (input.purpose !== 'growth_gsc_sync' && input.expectedTeamId === undefined) {
        return { ok: false, error: 'invalid_usage_context' };
    }
    const resource = await tx.savedSecretResource.findUnique({
        // The reader qualifies the requester against the resource's current
        // grants; a Team recipient may differ from its Account owner.
        where: { id: input.resourceId },
        select: { id: true },
    });
    if (!resource) return { ok: false, error: 'binding_not_found' };
    return createAdmittedSecretUse({
        ...input,
        domainOwner: 'growth_worker',
        service: 'always_on',
        bindingId: resource.id,
        workerIdentity: 'growth-worker',
        now: input.now ?? new Date(),
    });
}

/** Pin the database login to one admitted hosted Data View occurrence. */
export async function mintDataViewSecretUseInTx(
    tx: Tx,
    input: Readonly<{
        runId: string;
        requesterAccountId: string;
        workerIdentity: string;
        expiresAt: Date;
        now?: Date;
    }>,
): Promise<AdmittedSecretUseMintResult<'always_on', 'data_view_query'>> {
    const run = await tx.automationRun.findFirst({
        where: { id: input.runId, accountId: input.requesterAccountId,
            cloudJobKind: 'data_view_run', state: { in: ['claimed', 'running'] } },
        select: { id: true, cloudDataViewId: true, cloudDataViewRevision: true },
    });
    if (!run?.cloudDataViewId || run.cloudDataViewRevision === null) {
        return { ok: false, error: 'binding_not_found' };
    }
    const view = await tx.dataView.findFirst({
        where: { id: run.cloudDataViewId, accountId: input.requesterAccountId, invalidatedAt: null },
        select: { id: true, revision: true, credentialResourceId: true, credentialRevision: true },
    });
    if (!view) return { ok: false, error: 'binding_not_found' };
    if (view.revision !== run.cloudDataViewRevision) {
        return { ok: false, error: 'binding_secret_mismatch' };
    }
    if (!view.credentialResourceId || view.credentialRevision === null) {
        return { ok: false, error: 'binding_not_found' };
    }
    return createAdmittedSecretUse({
        domainOwner: 'data_view', requesterAccountId: input.requesterAccountId,
        resourceId: view.credentialResourceId, expectedRevision: view.credentialRevision,
        service: 'always_on', purpose: 'data_view_query', jobId: run.id,
        bindingId: view.id, workerIdentity: input.workerIdentity,
        expiresAt: input.expiresAt, now: input.now ?? new Date(),
    });
}

/** Open a Telegram credential only for the current consented, leased View occurrence. */
export async function acquireHostedChannelsDelivery(input: Readonly<{ claim: CloudDataViewClaim; workerId: string }>) {
    const { claim, workerId } = input;
    const [{ readActiveCloudDataViewLeaseInTx }, { readCurrentHostedChannelsArmInTx },
        { acquireWorkflowPublicationLocksInTx }, { readHostedWorkerSavedSecretInTx }] = await Promise.all([
        import('@/app/automations/automationCloudClaimService'),
        import('@/app/automations/automationArmingGrant'),
        import('@/app/workflows/acquireWorkflowPublicationLocksInTx'),
        import('./savedSecretResourceService'),
    ]);
    return await inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: claim.requesterAccountId,
            automationIds: [claim.automationId], runIds: [claim.runId] });
        const now = new Date();
        const leaseExpiresAt = await readActiveCloudDataViewLeaseInTx(tx, { claim, workerId, now });
        if (!leaseExpiresAt) return null;
        const arm = await readCurrentHostedChannelsArmInTx(tx, {
            accountId: claim.requesterAccountId, automationId: claim.automationId,
            dataViewId: claim.dataViewId, dataViewRevision: claim.dataViewRevision, now,
        });
        if (!arm) return null;
        const { connection, destination, armExpiresAt, ...credential } = arm;
        const admitted = createAdmittedSecretUse({
            ...credential, domainOwner: 'data_view', requesterAccountId: claim.requesterAccountId,
            service: 'always_on', purpose: 'telegram_automation_result', jobId: claim.runId,
            bindingId: claim.dataViewId, workerIdentity: workerId, now: new Date(),
            expiresAt: armExpiresAt < leaseExpiresAt ? armExpiresAt : leaseExpiresAt,
        });
        if (!admitted.ok) return null;
        const secret = await readHostedWorkerSavedSecretInTx(tx, admitted.value);
        if (!secret.ok) return null;
        return { connection, destination, secretValue: secret.value.secretValue };
    }, { transactionClass: 'hosted-channels-delivery-credential' });
}
