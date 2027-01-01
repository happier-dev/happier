import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import type {
    HostedWorkerSecretPurposeV1,
    HomeCloudSessionEmailEndpointV1,
    HostedWorkerSecretServiceV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { PluginWebhookTelegramStatusNoticeBindingV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import type { CloudDataViewClaim } from '@/app/automations/automationCloudClaimService';
import type { DeploymentAuthentication, DeploymentSourceAdmission } from '@/app/deployments/deploymentAdmission';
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

export type AdmittedHomeCloudSecretUse = Omit<AdmittedSecretUse<'always_on', 'cloud_session'>, 'expiresAt' | 'domainOwner'> & {
    readonly domainOwner: 'home_cloud_session';
    readonly transaction: Tx;
    readonly ownerAccountId: string;
    /** Absent for a Provider key a scheduled start names. */
    readonly ref?: QualifiedConnectedAccountRef;
};

export function isAdmittedSecretUse(value: unknown): value is AdmittedSecretUse | AdmittedDeploymentTargetCheckSecretUse | AdmittedHomeCloudSecretUse {
    return typeof value === 'object'
        && value !== null
        && (value as Record<PropertyKey, unknown>)[ADMITTED_SECRET_USE_BRAND] === true;
}

/** The requester has already been admitted to this effect. Only the publisher can spend its retained credential. */
export async function mintHomeCloudSecretUseInTx(tx: Tx, input: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    requesterAccountId: string;
    requestId: string;
    selection: Readonly<{ resourceId: string; revision: number; ref: QualifiedConnectedAccountRef }>;
}>): Promise<Readonly<{ ok: true; value: AdmittedHomeCloudSecretUse }>
    | Readonly<{ ok: false; error: 'session_publisher_authority_lost' }>> {
    const { publisher, selection } = input;
    const { fenceExactCurrentPublisherAuthorityInTx } = await import('@/app/session/pending/hasExactCurrentPublisherAuthorityInTx');
    if (!await fenceExactCurrentPublisherAuthorityInTx(tx, publisher, publisher.accountId, publisher.sessionId, { admittedWork: true })) {
        return { ok: false, error: 'session_publisher_authority_lost' };
    }
    const value: AdmittedHomeCloudSecretUse = Object.freeze({
        [ADMITTED_SECRET_USE_BRAND]: true as const,
        domainOwner: 'home_cloud_session',
        transaction: tx,
        service: 'always_on',
        purpose: 'cloud_session',
        workerIdentity: 'home_cloud_session_publisher',
        jobId: input.requestId,
        bindingId: publisher.sessionId,
        ownerAccountId: publisher.accountId,
        requesterAccountId: input.requesterAccountId,
        resourceId: selection.resourceId,
        expectedRevision: selection.revision,
        ref: selection.ref,
    });
    return { ok: true, value };
}

/** The verified email endpoint selects the person's exact Allow and cannot renew it during this read. */
export async function mintHomeCloudEmailSecretUseInTx(tx: Tx, input: Readonly<{
    ownerAccountId: string;
    endpointId: string;
    requestId: string;
}>): Promise<Readonly<{ use: AdmittedHomeCloudSecretUse; emailEndpoint: HomeCloudSessionEmailEndpointV1 }> | null> {
    const { readOwnedHomeCloudEmailEndpointSelectionInTx } = await import('./savedSecretResourceService');
    const selected = await readOwnedHomeCloudEmailEndpointSelectionInTx(tx, input);
    if (!selected) return null;
    const { selection, emailEndpoint } = selected;
    const use: AdmittedHomeCloudSecretUse = Object.freeze({
        [ADMITTED_SECRET_USE_BRAND]: true as const,
        domainOwner: 'home_cloud_session',
        transaction: tx,
        service: 'always_on',
        purpose: 'cloud_session',
        workerIdentity: 'home_cloud_email',
        jobId: input.requestId,
        bindingId: input.endpointId,
        ownerAccountId: input.ownerAccountId,
        requesterAccountId: input.ownerAccountId,
        resourceId: selection.resourceId,
        expectedRevision: selection.revision,
        ref: selection.ref,
    });
    return { use, emailEndpoint };
}

/** One read for the signed-in owner who selected this cloud model catalog. */
export async function mintHomeCloudModelListSecretUseInTx(tx: Tx, input: Readonly<{
    requesterAccountId: string;
    requestId: string;
    ref: QualifiedConnectedAccountRef;
    accountEncryptionMode: 'plain' | 'e2ee';
}>): Promise<Readonly<{ ok: true; value: AdmittedHomeCloudSecretUse }>
    | Readonly<{ ok: false; error: 'cloud_credential_missing' | 'broker_operation_unavailable' }>> {
    const { readOwnedHomeCloudCredentialSelectionInTx } = await import('./savedSecretResourceService');
    const { requesterAccountId, requestId, ref, accountEncryptionMode } = input;
    const selection = await readOwnedHomeCloudCredentialSelectionInTx(tx, {
        ownerAccountId: requesterAccountId, ref, accountEncryptionMode,
    });
    if (!selection) return { ok: false, error: 'cloud_credential_missing' };
    if ('error' in selection) return { ok: false, error: selection.error };
    return { ok: true, value: Object.freeze({
        [ADMITTED_SECRET_USE_BRAND]: true as const,
        domainOwner: 'home_cloud_session',
        transaction: tx,
        service: 'always_on',
        purpose: 'cloud_session',
        workerIdentity: 'home_cloud_model_list',
        jobId: requestId,
        bindingId: ref.accountId,
        ownerAccountId: requesterAccountId,
        requesterAccountId,
        resourceId: selection.resourceId,
        expectedRevision: selection.revision,
        ref,
    }) };
}

/** One read for the computer that holds this Run. `sealHeldRunSignIns` has read that claim in the same transaction. */
export function mintHeldRunSecretUseInTx(tx: Tx, input: Readonly<{
    grant: Readonly<{ accountId: string; runId: string; managedId: string }>;
    /** Without `ref`: a Provider key the start names, which its owner allowed for the Home. */
    selection: Readonly<{ resourceId: string; revision: number; ref?: QualifiedConnectedAccountRef }>;
}>): AdmittedHomeCloudSecretUse {
    const { grant, selection } = input;
    return Object.freeze({
        [ADMITTED_SECRET_USE_BRAND]: true as const,
        domainOwner: 'home_cloud_session',
        transaction: tx,
        service: 'always_on',
        purpose: 'cloud_session',
        workerIdentity: 'home_workflow_run_computer',
        jobId: grant.runId,
        bindingId: grant.managedId,
        ownerAccountId: grant.accountId,
        requesterAccountId: grant.accountId,
        resourceId: selection.resourceId,
        expectedRevision: selection.revision,
        ...(selection.ref ? { ref: selection.ref } : {}),
    });
}

type HostedTargetCheckScope = Readonly<{
    serverId: string;
    projectSourceId?: string;
    newProject?: import('@happier-dev/protocol/deployments/storedAppInputV1').DeploymentNewProjectV1;
    environmentId?: string;
    requesterAccountId: string;
    authentication: DeploymentAuthentication;
}>;

type HostedTargetCheckEnvironment = Readonly<{
    id: string;
    projectSourceId: string;
    controllerMachineId: string | null;
}>;

export type PreAdmittedHostedTargetCheckSecretInput<
    TEnvironment extends HostedTargetCheckEnvironment = HostedTargetCheckEnvironment,
> = Readonly<{
    projectSourceId: string;
    admission: DeploymentSourceAdmission;
    environment?: TEnvironment;
    hostedCredential: Readonly<{ resourceId: string; resourceRevision: number }>;
}>;

type HostedTargetCheckSecretUseMintResult<TEnvironment extends HostedTargetCheckEnvironment> =
    | Readonly<{
        ok: true;
        source: DeploymentSourceAdmission['source'];
        repository: DeploymentSourceAdmission['source']['repository'];
        owner: DeploymentSourceAdmission['owner'];
        environment: TEnvironment | undefined;
        use: AdmittedDeploymentTargetCheckSecretUse;
    }>
    | Readonly<{
        ok: false;
        error: 'deployment_unavailable' | 'deployment_access_denied' | 'unsupported_action';
    }>;

function authorizeHostedTargetCheckScope<TEnvironment extends HostedTargetCheckEnvironment>(
    canAdmitHostedDeployment: typeof import('@/app/deployments/deploymentAdmission').canAdmitHostedDeployment,
    input: Readonly<{
        projectSourceId: string;
        admission: DeploymentSourceAdmission;
        environment: TEnvironment | undefined;
        requesterAccountId: string;
        authentication: DeploymentAuthentication;
        admittedTeamCheck?: boolean;
    }>,
) {
    if (!input.projectSourceId || input.admission.source.id !== input.projectSourceId) {
        return { ok: false as const, error: 'deployment_unavailable' as const };
    }
    if (input.environment && input.environment.projectSourceId !== input.projectSourceId) {
        return { ok: false as const, error: 'deployment_unavailable' as const };
    }
    if (!input.admittedTeamCheck && !canAdmitHostedDeployment(input.admission.owner, input.requesterAccountId, input.authentication)) {
        return { ok: false as const, error: 'deployment_access_denied' as const };
    }
    if (input.environment && input.environment.controllerMachineId !== null) {
        return { ok: false as const, error: 'unsupported_action' as const };
    }
    return {
        ok: true as const,
        source: input.admission.source,
        repository: input.admission.source.repository,
        owner: input.admission.owner,
        environment: input.environment,
        use: undefined,
    };
}

function createDeploymentTargetCheckSecretUse(
    tx: Tx,
    input: Readonly<{
        bindingId: string;
        requestId: string;
        requesterAccountId: string;
        hostedCredential: Readonly<{ resourceId: string; resourceRevision: number }>;
    }>,
): AdmittedDeploymentTargetCheckSecretUse {
    return Object.freeze({
        [ADMITTED_SECRET_USE_BRAND]: true as const,
        transaction: tx,
        domainOwner: 'deployment_target_check',
        workerIdentity: 'deployment_worker',
        service: 'always_on',
        purpose: 'api_deploy',
        jobId: input.requestId,
        bindingId: input.bindingId,
        requesterAccountId: input.requesterAccountId,
        resourceId: input.hostedCredential.resourceId,
        expectedRevision: input.hostedCredential.resourceRevision,
    });
}

async function refuseHostedTargetCheckScopeInTx(tx: Tx, input: HostedTargetCheckScope, owner: ProjectSourceOwnerV1,
    checkCredential?: PreAdmittedHostedTargetCheckSecretInput['hostedCredential'],
) {
    if (checkCredential) {
        const { isHostedDeploymentOwner } = await import('@/app/deployments/deploymentAdmission');
        if (isHostedDeploymentOwner(owner, input.requesterAccountId)) {
            const { readPinnedHostedDeploymentBrokerEntryDigestInTx } = await import('./savedSecretResourceService');
            const pinned = await readPinnedHostedDeploymentBrokerEntryDigestInTx(tx, input.requesterAccountId, checkCredential);
            if (pinned.ok && pinned.entryDigest) return { ok: false as const, error: 'broker_signer_unavailable' as const };
        }
    }
    return { ok: false as const, error: 'deployment_access_denied' as const };
}

/** Resolve the Home-side association scope for an immediate hosted target read. */
export async function readHostedTargetCheckScopeInTx(tx: Tx, input: HostedTargetCheckScope,
    options: Readonly<{ checkCredential?: PreAdmittedHostedTargetCheckSecretInput['hostedCredential']; privateBroker?: true }> = {},
) {
    const { checkCredential } = options;
    const { canAdmitHostedDeployment, canAdmitHostedTeamDeployment, resolveDeploymentEnvironmentAdmissionInTx } = await import('@/app/deployments/deploymentAdmission');
    const { loadDeploymentEnvironmentInTx } = await import('@/app/deployments/deploymentEnvironmentService');
    if (input.newProject) {
        if (input.projectSourceId !== undefined || input.environmentId !== undefined) {
            return { ok: false as const, error: 'deployment_unavailable' as const };
        }
        const { readCurrentServerIdentityId } = await import('@/app/serverIdentity/serverIdentity');
        if (await readCurrentServerIdentityId(process.env, tx) !== input.serverId) {
            return { ok: false as const, error: 'deployment_unavailable' as const };
        }
        if (!canAdmitHostedDeployment(input.newProject.owner, input.requesterAccountId, input.authentication)) {
            return refuseHostedTargetCheckScopeInTx(tx, input, input.newProject.owner, checkCredential);
        }
        return {
            ok: true as const,
            source: undefined,
            repository: input.newProject.repository,
            owner: input.newProject.owner,
            environment: undefined,
            use: undefined,
        };
    }
    if (!input.projectSourceId) return { ok: false as const, error: 'deployment_unavailable' as const };
    const environmentRead = input.environmentId
        ? await loadDeploymentEnvironmentInTx(tx, input.requesterAccountId, input.serverId, input.environmentId, input.authentication)
        : undefined;
    if (environmentRead?.ok === false) return environmentRead;
    const loaded = environmentRead ?? await resolveDeploymentEnvironmentAdmissionInTx(
        tx, input.requesterAccountId, { serverId: input.serverId, projectSourceId: input.projectSourceId, includeDeletedSource: false }, input.authentication,
    );
    if (!loaded.ok) return loaded;
    const environment = environmentRead?.row;
    const owner = loaded.admission.owner;
    let admittedTeamCheck = false;
    if (owner.kind === 'team' && environment
        && canAdmitHostedTeamDeployment(input.authentication) && loaded.admission.canManage) {
        const { readDeploymentCredentialCustody } = await import('@/app/deployments/privateBroker/submitPrivateBrokerOperation');
        if (options.privateBroker || readDeploymentCredentialCustody() === 'home') {
            const { isTeamHostedDeploymentEnvironmentInTx } = await import('@/app/deployments/deploymentStoredContent');
            admittedTeamCheck = await isTeamHostedDeploymentEnvironmentInTx(tx, owner, environment);
        }
    }
    const scope = authorizeHostedTargetCheckScope(canAdmitHostedDeployment, {
        projectSourceId: input.projectSourceId,
        admission: loaded.admission,
        environment, admittedTeamCheck,
        requesterAccountId: input.requesterAccountId,
        authentication: input.authentication,
    });
    if (checkCredential && !scope.ok && scope.error === 'deployment_access_denied'
        && (!environment || environment.controllerMachineId === null)) {
        return refuseHostedTargetCheckScopeInTx(tx, input, loaded.admission.owner, checkCredential);
    }
    return scope;
}

/** Pin a Home-escrow credential open to the transaction that admits the target read. */
export async function mintDeploymentTargetCheckSecretUseInTx(tx: Tx, input: HostedTargetCheckScope & Readonly<{
    requestId: string;
    hostedCredential: PreAdmittedHostedTargetCheckSecretInput['hostedCredential'];
    reportCheckSignerUnavailable: boolean;
}>) {
    const scope = await readHostedTargetCheckScopeInTx(tx, input, {
        checkCredential: input.reportCheckSignerUnavailable ? input.hostedCredential : undefined,
    });
    if (!scope.ok) return scope;
    const bindingId = input.projectSourceId ?? `new-project:${input.newProject!.requestKey}`;
    const use = createDeploymentTargetCheckSecretUse(tx, {
        bindingId,
        requestId: input.requestId,
        requesterAccountId: input.requesterAccountId,
        hostedCredential: input.hostedCredential,
    });
    return { ...scope, use };
}

/**
 * Pin Home-escrow credential opens for pre-admitted `(admission, environment)` items in the same
 * transaction, verifying `serverId` once and delegating to the canonical target-check scope owner.
 */
export async function mintDeploymentTargetCheckSecretUsesInTx<
    TEnvironment extends HostedTargetCheckEnvironment = HostedTargetCheckEnvironment,
>(
    tx: Tx,
    input: Readonly<{
        serverId: string;
        requesterAccountId: string;
        requestId: string;
        authentication: DeploymentAuthentication;
        items: readonly PreAdmittedHostedTargetCheckSecretInput<TEnvironment>[];
    }>,
): Promise<readonly HostedTargetCheckSecretUseMintResult<TEnvironment>[]> {
    if (input.items.length === 0) return [];
    const { readCurrentServerIdentityId } = await import('@/app/serverIdentity/serverIdentity');
    if (await readCurrentServerIdentityId(process.env, tx) !== input.serverId) {
        return input.items.map(() => ({ ok: false as const, error: 'deployment_unavailable' as const }));
    }
    const { canAdmitHostedDeployment } = await import('@/app/deployments/deploymentAdmission');
    return input.items.map(item => {
        const scope = authorizeHostedTargetCheckScope(canAdmitHostedDeployment, {
            projectSourceId: item.projectSourceId,
            admission: item.admission,
            environment: item.environment,
            requesterAccountId: input.requesterAccountId,
            authentication: input.authentication,
        });
        if (!scope.ok) return scope;
        const use = createDeploymentTargetCheckSecretUse(tx, {
            bindingId: item.projectSourceId,
            requestId: input.requestId,
            requesterAccountId: input.requesterAccountId,
            hostedCredential: item.hostedCredential,
        });
        return { ...scope, use };
    });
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
 * Which revision of a person's Saved Secret the Home uses for work that runs later: the current one. Replacing a key
 * keeps its computers, syncs, posts and alerts running. The reader checks owner, access and consent on that
 * revision. An armed Workflow keeps the revision it names: nobody can renew the sealed copy in its arm.
 */
async function readFollowedSecretRevisionInTx(tx: Tx, resourceId: string): Promise<number | null> {
    const resource = await tx.savedSecretResource.findUnique({ where: { id: resourceId }, select: { revision: true } });
    return resource?.revision ?? null;
}

/**
 * Mints a credential use from the requester's live Machine or its pending hosted orphan cleanup.
 * A computer the Home runs follows its Saved Secret, so the Home can still stop and delete it after an edit.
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
    const followed = input.hostedPreset ? await readFollowedSecretRevisionInTx(tx, input.resourceId) : null;
    return createAdmittedSecretUse({
        domainOwner: 'managed_machine',
        requesterAccountId: input.requesterAccountId,
        resourceId: input.resourceId,
        expectedRevision: followed ?? input.expectedRevision,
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
 * Mint the requester's Saved Secret for an already admitted Growth job. A sync or post follows its Saved Secret; the
 * canonical worker reader checks access and persisted consent.
 */
export async function mintGrowthWorkerSecretUseInTx<P extends GrowthWorkerSecretPurpose>(
    tx: Tx,
    input: Readonly<{
        requesterAccountId: string;
        resourceId: string;
        purpose: P;
        jobId: string;
        expiresAt: Date;
        now?: Date;
    } & (P extends 'growth_gsc_sync' ? { expectedTeamId?: string | null } : { expectedTeamId: string | null })>,
): Promise<AdmittedSecretUseMintResult<'always_on', P>> {
    if (input.purpose !== 'growth_gsc_sync' && input.expectedTeamId === undefined) {
        return { ok: false, error: 'invalid_usage_context' };
    }
    // The reader qualifies the requester against the resource's current
    // grants; a Team recipient may differ from its Account owner.
    const expectedRevision = await readFollowedSecretRevisionInTx(tx, input.resourceId);
    if (expectedRevision === null) return { ok: false, error: 'binding_not_found' };
    return createAdmittedSecretUse({
        ...input,
        expectedRevision,
        domainOwner: 'growth_worker',
        service: 'always_on',
        bindingId: input.resourceId,
        workerIdentity: 'growth-worker',
        now: input.now ?? new Date(),
    });
}

type HostedChannelsDeliveryDestination = import('@happier-dev/channels-protocol/v1').ConversationNotificationDestinationV1;
type HostedChannelsDeliveryRequest = Readonly<{
    destination: HostedChannelsDeliveryDestination;
    resultId: string;
    signal: AbortSignal;
}>;
const hostedChannelsCustodyRequired = { kind: 'refused', code: 'offline_delivery_requires_home_custody' } as const;
const hostedChannelsDestinationMismatch = { kind: 'refused', code: 'offline_delivery_destination_mismatch' } as const;

type HostedChannelsDeliveryResult =
    | typeof hostedChannelsCustodyRequired
    | typeof hostedChannelsDestinationMismatch
    | Readonly<{
        kind: 'admitted';
        connection: NonNullable<ReturnType<typeof import('@happier-dev/plugins-channels').projectHostedChannelsDeliveryConnection>>;
        destination: HostedChannelsDeliveryDestination;
        connectionRevision: number;
        outboundTextLimit: import('@happier-dev/channels-protocol/v1').ConversationOutboundTextLimitV1 | undefined;
        store: ReturnType<typeof import('@happier-dev/plugins-channels').createConversationOutwardDeliveryCollectionStore>;
        readRetained: () => ReturnType<ReturnType<typeof import('@happier-dev/plugins-channels').createConversationOutwardDeliveryCollectionStore>['lookup']>;
        authority: import('@happier-dev/plugins-channels').ConversationOutwardDeliveryAuthority;
        openCredential: () => Promise<string | null>;
    }>;

/** Scope the Channels delivery store and credential use to one running View occurrence. */
export async function acquireHostedChannelsDelivery(
    input: Readonly<{ claim: CloudDataViewClaim; workerId: string; templateVersion?: number }>,
    request: HostedChannelsDeliveryRequest,
): Promise<HostedChannelsDeliveryResult> {
    const { claim, workerId } = input;
    const { requesterAccountId: accountId, automationId, runId, dataViewId, dataViewRevision } = claim;
    const { resultId, signal } = request;
    const [
        { ConversationNotificationDestinationV1Schema },
        { createCanonicalJsonSigningInput },
        { CHANNEL_STATE_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 },
        { TELEGRAM_CHANNEL_PLUGIN_ID },
        channels,
        { createHostedChannelsDeliveryCollection, readHostedChannelsLogicalRowInTx },
        { readActiveCloudDataViewLeaseInTx },
        { computeHostedChannelsDestinationDigest, readCurrentHostedChannelsArmInTx, readCurrentHostedChannelsConnectionPinInTx },
        { readHostedDataViewDeliveryBindingInTx },
        { acquireAccountEncryptionTransitionFenceInTx },
        { acquireWorkflowPublicationLocksInTx },
        { readHostedWorkerSavedSecretInTx },
        { PluginError },
    ] = await Promise.all([
        import('@happier-dev/channels-protocol/v1'),
        import('@happier-dev/protocol/crypto/canonicalJson'),
        import('@happier-dev/protocol/actions/channelManagementActionIdsV1'),
        import('@happier-dev/plugins-channel-telegram/hosted'),
        import('@happier-dev/plugins-channels'),
        import('@/app/automations/hostedChannelsDeliveryStorage'),
        import('@/app/automations/automationCloudClaimService'),
        import('@/app/automations/automationArmingGrant'),
        import('@/app/dataViews/hostedDataViewPublication'),
        import('@/app/encryption/accountEncryptionTransition'),
        import('@/app/workflows/acquireWorkflowPublicationLocksInTx'),
        import('./savedSecretResourceService'),
        import('@happier-dev/plugin-sdk/errors'),
    ]);
    const parsed = ConversationNotificationDestinationV1Schema.safeParse(request.destination);
    if (!parsed.success) return hostedChannelsDestinationMismatch;
    const destination = parsed.data;
    const destinationDigest = computeHostedChannelsDestinationDigest(destination);
    const source = { kind: 'automationResult', resultDelivery: 'finalResult', automationRunId: runId, automationId, resultId } as const;
    const selectCustodyRow = (routingIdentityKey: string, connectionId: string) =>
        channels.deriveConversationOutwardDeliveryCustodyId({ routingIdentityKey, obligation: { connectionId, source } });

    async function readScope(tx: Tx) {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, automationIds: [automationId], runIds: [runId] });
        const now = new Date();
        const leaseExpiresAt = await readActiveCloudDataViewLeaseInTx(tx, { claim, workerId, now, templateVersion: input.templateVersion });
        if (!leaseExpiresAt) return hostedChannelsCustodyRequired;
        const binding = await readHostedDataViewDeliveryBindingInTx(tx, { accountId, dataViewId, dataViewRevision });
        if (!binding) return hostedChannelsCustodyRequired;
        if (binding.destinationDigest !== destinationDigest || binding.connectionId !== destination.connectionId) {
            return hostedChannelsDestinationMismatch;
        }
        const { connectionId, connectionRevision, credentialResourceId: resourceId } = binding;
        const account = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'serializing', { includeSettings: true });
        if (account.status !== 'ready' || account.account.status !== 'active') return hostedChannelsCustodyRequired;
        if (account.account.currentness.encryptionMode === 'e2ee') {
            const arm = await readCurrentHostedChannelsArmInTx(tx, {
                accountId, automationId, dataViewId, dataViewRevision, selectCustodyRow,
            });
            if (!arm?.scopedCustody) return hostedChannelsCustodyRequired;
            return {
                kind: 'current' as const, identity: arm.armIdentity, connection: arm.connection, connectionId, connectionRevision,
                outboundTextLimit: arm.custody?.outboundTextLimit, ...arm.scopedCustody, resourceId,
                expiresAt: leaseExpiresAt,
            };
        }

        const pin = await readCurrentHostedChannelsConnectionPinInTx(tx, accountId, binding);
        if (!pin) return hostedChannelsCustodyRequired;
        const { row } = await readHostedChannelsLogicalRowInTx(tx, {
            accountId, rowId: connectionId,
            ref: { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, collectionId: CHANNEL_STATE_COLLECTION_ID, ...pin },
        });
        if (!row) return hostedChannelsCustodyRequired;
        const connection = channels.projectHostedChannelsDeliveryConnection(row, { connectionId, connectionRevision, providerPluginId: TELEGRAM_CHANNEL_PLUGIN_ID });
        const custody = connection && await channels.projectHostedChannelsConnectionCustody(row);
        if (!connection || !custody) return hostedChannelsCustodyRequired;
        const rowId = await selectCustodyRow(custody.routingIdentityKey, connectionId);
        if (!rowId) return hostedChannelsCustodyRequired;
        return {
            kind: 'current' as const, identity: null, connection, connectionId, connectionRevision, rowId, ...custody,
            resourceDataKey: undefined, resourceId, expiresAt: leaseExpiresAt,
        };
    }

    const initial = await inTx(readScope, { transactionClass: 'hosted-channels-delivery', signal });
    if (initial.kind === 'refused') return initial;
    initial.resourceDataKey?.fill(0);
    const { connection, connectionId, connectionRevision, identity, routingIdentityKey, outboundTextLimit, rowId } = initial;
    type Scope = Extract<Awaited<ReturnType<typeof readScope>>, { kind: 'current' }>;
    const useCurrentScope = <T>(operation: (tx: Tx, scope: Scope) => Promise<T>, operationSignal?: AbortSignal) =>
        inTx(async tx => {
            const current = await readScope(tx);
            if (current.kind === 'refused') throw new PluginError({ code: current.code });
            try {
                if (current.identity !== identity || current.rowId !== rowId || current.connectionRevision !== connectionRevision) {
                    throw new PluginError({ code: hostedChannelsCustodyRequired.code });
                }
                return await operation(tx, current);
            } finally {
                current.resourceDataKey?.fill(0);
            }
        }, { transactionClass: 'hosted-channels-delivery', signal: operationSignal ?? signal });

    const matchesDestination = (obligation: Readonly<{
        connectionId: string;
        endpoint: HostedChannelsDeliveryDestination['endpoint'];
        bindingId?: string;
        replyContext?: unknown;
        newThread?: unknown;
        source: import('@happier-dev/plugins-channels').ConversationOutwardDeliveryObligation['source'];
    }>) =>
        obligation.bindingId === undefined && obligation.replyContext === undefined && obligation.newThread === undefined
        && createCanonicalJsonSigningInput(obligation.source) === createCanonicalJsonSigningInput(source)
        && computeHostedChannelsDestinationDigest({
            connectionId: obligation.connectionId, endpoint: obligation.endpoint,
        }) === destinationDigest;

    const store = channels.createConversationOutwardDeliveryCollectionStore({
        selectedConnection: { connectionId, routingIdentityKey, accepts: matchesDestination },
        deliveriesCollection: createHostedChannelsDeliveryCollection({
            accountId, collectionId: channels.CHANNEL_DELIVERIES_COLLECTION.id, useCurrentScope,
        }),
        signal,
    });
    const authority: import('@happier-dev/plugins-channels').ConversationOutwardDeliveryAuthority = {
        async checkCurrentness(check) {
            if (!matchesDestination(check.record.obligation) || check.record.custodyId !== rowId) {
                return { kind: 'suppressed', reason: 'currentnessUnavailable' };
            }
            try {
                return await useCurrentScope(async () => ({ kind: 'current' as const }), check.signal);
            } catch (error) {
                if (check.signal.aborted) return { kind: 'suppressed', reason: 'cancelled' };
                if (error instanceof PluginError && (error.code === hostedChannelsCustodyRequired.code
                    || error.code === hostedChannelsDestinationMismatch.code)) {
                    return { kind: 'suppressed', reason: 'currentnessUnavailable' };
                }
                return { kind: 'unavailable', reason: 'stateUnavailable' };
            }
        },
    };

    return {
        kind: 'admitted' as const, connection, destination, connectionRevision, outboundTextLimit, store, authority,
        readRetained: () => store.lookupSelected(rowId),
        openCredential: () => useCurrentScope(async (tx, current) => {
            const expectedRevision = await readFollowedSecretRevisionInTx(tx, current.resourceId);
            if (expectedRevision === null) return null;
            const admitted = createAdmittedSecretUse({
                resourceId: current.resourceId, expectedRevision,
                domainOwner: 'data_view', requesterAccountId: accountId, service: 'always_on', purpose: 'telegram_automation_result',
                jobId: runId, bindingId: dataViewId, workerIdentity: workerId, expiresAt: current.expiresAt, now: new Date(),
            });
            if (!admitted.ok) return null;
            const secret = await readHostedWorkerSavedSecretInTx(tx, admitted.value);
            return secret.ok ? secret.value.secretValue : null;
        }),
    };
}
