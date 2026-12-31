import { bindSavedDatabaseQueryParametersV1, computeSavedDatabaseQueryContentDigestV1, isDatabaseQueryAnalyticsViewV1,
    resolveAnalyticsViewAlertSeriesV1, resolveHostedDatabaseViewDeliveryProjectionV1, resolveHostedProductAnalyticsViewDeliveryProjectionV1,
    type AnalyticsViewHostedDatabaseSourceV1Schema, type SavedAnalyticsViewV1,
    type SavedDatabaseQueryReadResultV1 } from '@happier-dev/database-protocol/v1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import {
    PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1,
    PrivateBrokerAnalyticsViewDefinitionV1Schema, createPrivateBrokerDataViewCancelSigningInputV1,
    PrivateBrokerDataViewArmResultV1Schema, PrivateBrokerDataViewEnrollmentPackageV1Schema, PrivateBrokerDataViewRequestV1Schema,
    computePrivateBrokerDataViewSourceDigestV1, createPrivateBrokerDataViewArmSigningInputV1,
    type PrivateBrokerDataViewArmV1, type PrivateBrokerDataViewEnrollmentPackageV1,
    type PrivateBrokerDataViewRequestV1, type SignedPrivateBrokerDataViewArmV1,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { listAutomationDefinitions, requireEveryAutomationRow } from '@/sync/api/automations/apiAutomations';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createPersistentUiState } from '@/sync/domains/state/persistentUiState';
import { signInstalledPrivateBrokerProof } from '@/sync/ops/actions/actionAccountAutomationArming';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { enrollPlainInstalledBrokerSigningSeed, plainInstalledBrokerSignerKey, readPlainInstalledBrokerSigningSeed } from '@/sync/ops/actions/plainInstalledBrokerSigner';

import type { AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { WorkflowActionError } from './workflowActionError';

type Operation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal?: AbortSignal }>;
type Enrollment = PrivateBrokerDataViewEnrollmentPackageV1;
type BrokerSource = PrivateBrokerDataViewArmV1['source'];
type DatabaseReceipt = ReturnType<typeof AnalyticsViewHostedDatabaseSourceV1Schema.parse>;
type TriggerPin = Pick<PrivateBrokerDataViewArmV1, 'automationId' | 'triggerId' | 'triggerRevision'>;
type AuthoredArm = Omit<PrivateBrokerDataViewArmV1, keyof Enrollment['binding'] | 'issuedAt' | 'expiresAt'>;

const localEnrollments = createPersistentUiState('private-data-view-enrollment-v1', value => {
    if (!value || typeof value !== 'object' || !('arm' in value) || !('enrollment' in value)
        || !('artifactId' in value) || typeof value.artifactId !== 'string') return null;
    const enrollment = PrivateBrokerDataViewEnrollmentPackageV1Schema.safeParse(value.enrollment);
    if (!value.arm || typeof value.arm !== 'object' || !('automationId' in value.arm) || typeof value.arm.automationId !== 'string'
        || !('triggerId' in value.arm) || typeof value.arm.triggerId !== 'string'
        || !('triggerRevision' in value.arm) || typeof value.arm.triggerRevision !== 'number'
        || !Number.isSafeInteger(value.arm.triggerRevision) || value.arm.triggerRevision < 0 || !enrollment.success) return null;
    const { automationId, triggerId, triggerRevision } = value.arm;
    return { artifactId: value.artifactId, arm: { automationId, triggerId, triggerRevision }, enrollment: enrollment.data };
}, { syncWebKeys: false });

export function readHostedDataViewBrokerArm(lifetime: ServerAccountScopeLifetime, automationId: string) {
    return localEnrollments.read(serverAccountScopedResourceKey(lifetime.scope, automationId)) ?? null;
}

export function retainHostedDataViewBrokerEnrollment(lifetime: ServerAccountScopeLifetime, artifactId: string, arm: TriggerPin, enrollment: Enrollment) {
    const { automationId, triggerId, triggerRevision } = arm;
    localEnrollments.setStrict(serverAccountScopedResourceKey(lifetime.scope, automationId),
        { artifactId, arm: { automationId, triggerId, triggerRevision }, enrollment });
}

export function brokerRefusal(code: string): never {
    throw new WorkflowActionError({ rawCode: code, message: code });
}

export function requireInstalledDataViewBrokerClient({ accountLifetime, signal }: Operation) {
    if (readInstalledBrokerClient() === null) brokerRefusal('broker_signer_unavailable');
    signal?.throwIfAborted();
    if (!accountLifetime.isCurrent()) brokerRefusal('action_account_scope_changed');
}

function exactMatch(left: unknown, right: unknown) {
    return createCanonicalJsonSigningInput(left) === createCanonicalJsonSigningInput(right);
}

/** Recover executable operands from the opened View and the independently supplied enrollment pin. */
export function bindHostedDataViewBrokerSource(view: SavedAnalyticsViewV1, enrollment: Enrollment,
    { receipt, savedQuery, series }: Readonly<{
        receipt?: DatabaseReceipt;
        savedQuery?: SavedDatabaseQueryReadResultV1;
        series?: PrivateBrokerDataViewArmV1['series'];
    }> = {}): BrokerSource {
    const { target, binding } = enrollment;
    if (view.access !== 'owner' || view.ownerAccountId !== binding.accountId) brokerRefusal('data_view_access_denied');
    if (series?.kind === 'alert') {
        const eligibility = resolveAnalyticsViewAlertSeriesV1(view);
        if (!eligibility.ok) brokerRefusal(eligibility.code);
    }
    if (!isDatabaseQueryAnalyticsViewV1(view)) {
        const { query, collectorMachineId } = view.source;
        if (target.kind !== 'analytics_view' || receipt || savedQuery || collectorMachineId
            || !areServerProfileIdentifiersEquivalent(query.input.serverId, binding.homeId) || query.input.environmentId !== target.environmentId) {
            brokerRefusal('broker_scope_mismatch');
        }
        const measure = query.operation === 'breakdown' ? {} : resolveHostedProductAnalyticsViewDeliveryProjectionV1(view, series?.kind);
        const parsed = PrivateBrokerAnalyticsViewDefinitionV1Schema.safeParse({ ...query,
            input: { ...query.input, serverId: binding.homeId }, ...measure });
        if (!parsed.success) brokerRefusal('data_view_rearm_required');
        return { kind: 'analytics_view', definition: parsed.data };
    }
    if (target.kind !== 'database_query' || !exactMatch(view.source.savedQuery, target.savedQuery)) {
        brokerRefusal('broker_scope_mismatch');
    }
    const projection = resolveHostedDatabaseViewDeliveryProjectionV1(view, series?.kind);
    let query: Pick<SavedDatabaseQueryReadResultV1, 'connectionRef' | 'contentDigest'> & Readonly<{
        sql: string; parameters: DatabaseReceipt['definition']['parameters'] }>;
    if (savedQuery) {
        const { ownerAccountId, rowId, revision, connectionRef, sql, parameters, status, contentDigest } = savedQuery;
        if (receipt || status !== 'verified' || sql === undefined || !exactMatch({ ownerAccountId, rowId, revision }, target.savedQuery)) {
            brokerRefusal('broker_scope_mismatch');
        }
        query = { sql, connectionRef, parameters, contentDigest };
    } else {
        if (!receipt || !exactMatch(receipt.savedQuery, target.savedQuery)
            || receipt.engine !== target.engine || receipt.credentialResourceId !== binding.resourceId
            || receipt.credentialRevision !== binding.resourceRevision || !exactMatch(receipt.definition.series ?? null, projection.series ?? null)
            || receipt.definition.reportTable !== projection.reportTable) {
            brokerRefusal('broker_scope_mismatch');
        }
        const { statement, connectionRef, parameters } = receipt.definition;
        query = { sql: statement.sql, connectionRef, parameters: [...parameters], contentDigest: receipt.contentDigest };
    }
    const { sql, connectionRef, contentDigest } = query;
    const parameters = [...query.parameters];
    if (!exactMatch(connectionRef, target.connectionRef) || contentDigest !== target.queryContentDigest
        || computeSavedDatabaseQueryContentDigestV1({ sql, connectionRef, parameters }) !== contentDigest) {
        brokerRefusal('broker_scope_mismatch');
    }
    const bound = bindSavedDatabaseQueryParametersV1({ parameters: view.parameters ?? [] }, { ...query, parameters });
    if (receipt && !exactMatch(receipt.definition.statement, bound.statement)) brokerRefusal('broker_scope_mismatch');
    return { kind: 'database_query', engine: target.engine, connectionRef, savedQuery: target.savedQuery,
        contentDigest: computePrivateBrokerDataViewSourceDigestV1({ ...bound, parameters, ...projection }) };
}

type BrokerIntent = AuthoredArm | (TriggerPin & { operation: 'dataView.disarm' })
    | { operation: 'dataView.enroll'; connectionString: string };

async function prepareBrokerRequest(enrollment: Enrollment, intent: BrokerIntent): Promise<PrivateBrokerDataViewRequestV1> {
    const { binding, proofLifetimeMs, wrappingKey } = enrollment;
    const issuedAt = Date.now();
    const scope = { ...binding, issuedAt, expiresAt: issuedAt + proofLifetimeMs };
    if (intent.operation === 'dataView.enroll') {
        const publicKey = decodeCanonicalBase64UrlFixedLength(wrappingKey.publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
        if (enrollment.target.kind !== 'database_query' || !intent.connectionString.trim() || !publicKey) brokerRefusal('broker_enrollment_invalid');
        const envelope = await sealPrivateBrokerCredentialV1({ keyId: wrappingKey.keyId, publicKey }, binding,
            intent.connectionString.trim(), getRandomBytes);
        return PrivateBrokerDataViewRequestV1Schema.parse({ ...scope, operation: intent.operation, envelope });
    }
    return PrivateBrokerDataViewRequestV1Schema.parse({ ...scope, ...intent });
}

async function captureInstalledBrokerAccount(operation: Operation, binding?: Enrollment['binding']) {
    requireInstalledDataViewBrokerClient(operation);
    const { accountLifetime, signal } = operation;
    const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
    try {
        const homeId = account.serverIdentityId;
        if (!homeId || account.credentialAuthorityKind !== 'account'
            || (binding && (homeId !== binding.homeId || account.accountId !== binding.accountId))) {
            brokerRefusal('broker_signer_unavailable');
        }
        const mode = await account.resolveAccountMode(signal);
        const plainSignerKey = mode === 'plain' ? await plainInstalledBrokerSignerKey(homeId, account.accountId) : null;
        account.assertCurrent();
        signal?.throwIfAborted();
        return { account, plainSignerKey, homeId };
    } catch (error) {
        account.dispose();
        throw error;
    }
}

export async function resolvePlainHostedDataViewBrokerPublicKey(operation: Operation) {
    const { account, plainSignerKey } = await captureInstalledBrokerAccount(operation);
    try {
        if (!plainSignerKey) return null;
        const seed = await enrollPlainInstalledBrokerSigningSeed(plainSignerKey, operation.signal);
        try {
            const publicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
            account.assertCurrent();
            return publicKey;
        } finally {
            seed.fill(0);
        }
    } finally {
        account.dispose();
    }
}

export async function requiresHostedDataViewDeliveryArm(operation: Operation): Promise<boolean> {
    const { account, plainSignerKey } = await captureInstalledBrokerAccount(operation);
    account.dispose();
    return plainSignerKey === null;
}

export async function assertHostedDataViewBrokerAccount(enrollment: Enrollment, operation: Operation) {
    const { account, plainSignerKey } = await captureInstalledBrokerAccount(operation, enrollment.binding);
    try {
        if (plainSignerKey) {
            const seed = await readPlainInstalledBrokerSigningSeed(plainSignerKey);
            if (!seed) brokerRefusal('broker_signer_unavailable');
            try {
                if (encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') !== enrollment.accountSigningPublicKey) {
                    brokerRefusal('broker_signer_unavailable');
                }
            } finally {
                seed.fill(0);
            }
            account.assertCurrent();
            operation.signal?.throwIfAborted();
        }
    } finally {
        account.dispose();
    }
}

async function signPlainDataViewBrokerProof(key: string, publicKey: string | null, message: Uint8Array) {
    const seed = await readPlainInstalledBrokerSigningSeed(key);
    if (!seed) return null;
    try {
        const signature = await signAccountMlDsa65(message, seed, getRandomBytes);
        return publicKey === null || await verifyAccountMlDsa65(message, signature, decodeBase64(publicKey, 'base64url'))
            ? encodeBase64(signature, 'base64url') : null;
    } finally {
        seed.fill(0);
    }
}

export async function signBrokerConsentWithInstalledAccount(account: LazyActionAccountContext,
    binding: Readonly<{ homeId: string; accountId: string }>, publicKey: string | null, message: Uint8Array, signal?: AbortSignal) {
    requireInstalledDataViewBrokerClient({ accountLifetime: account.accountLifetime, signal });
    const homeId = account.serverIdentityId;
    if (!homeId || homeId !== binding.homeId || account.accountId !== binding.accountId
        || account.credentialAuthorityKind !== 'account') return null;
    const mode = await account.resolveAccountMode(signal);
    account.assertCurrent();
    signal?.throwIfAborted();
    const signature = mode === 'plain'
        ? await signPlainDataViewBrokerProof(await plainInstalledBrokerSignerKey(homeId, account.accountId), publicKey, message)
        : await signInstalledPrivateBrokerProof({ homeId, accountId: account.accountId, credentials: account.credentials,
            isCurrent: () => account.accountLifetime.isCurrent() && !signal?.aborted }, publicKey, message);
    account.assertCurrent();
    signal?.throwIfAborted();
    return signature;
}

/** The installed Account signs the exact authoring intent. Home only relays the request. */
export async function writeHostedDataViewBroker(
    enrollment: Enrollment, intent: BrokerIntent, operation: Operation,
    pending?: { signed?: SignedPrivateBrokerDataViewArmV1 },
) {
    const { accountLifetime, signal } = operation;
    const { account, plainSignerKey } = await captureInstalledBrokerAccount(operation, enrollment.binding);
    try {
        let signed = pending?.signed;
        const replay = signed?.request;
        if (replay && Object.entries(enrollment.binding).some(([field, value]) => Reflect.get(replay, field) !== value)) {
            brokerRefusal('broker_scope_mismatch');
        }
        if (!signed || signed.request.expiresAt <= Date.now()) {
            const request = await prepareBrokerRequest(enrollment, intent);
            const message = createPrivateBrokerDataViewArmSigningInputV1(request);
            const signature = plainSignerKey ? await signPlainDataViewBrokerProof(plainSignerKey, enrollment.accountSigningPublicKey, message)
                : await signInstalledPrivateBrokerProof({
                homeId: enrollment.binding.homeId, accountId: account.accountId, credentials: account.credentials,
                isCurrent: () => accountLifetime.isCurrent() && !signal?.aborted,
            }, enrollment.accountSigningPublicKey, message);
            account.assertCurrent();
            signal?.throwIfAborted();
            if (!signature) brokerRefusal('broker_signer_unavailable');
            signed = { request, signature };
            if (pending) pending.signed = signed;
        }
        await submitSignedDataViewRequest(account, PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, signed, operation);
        if (pending) delete pending.signed;
    } finally {
        account.dispose();
    }
}

async function submitSignedDataViewRequest(account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>,
    path: typeof PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1 | typeof PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1,
    input: unknown, { accountLifetime, signal }: Operation) {
    const result = await requestHomeDomain({ scope: accountLifetime.scope, requestAuthority: {
        ...account, requestWithResponse: account.requestHomeAction, isAccountCurrent: account.accountOnlyLifetime.isCurrent,
    }, path, method: 'POST', effect: 'write', signal, schema: PrivateBrokerDataViewArmResultV1Schema,
        errorSchema: ActionExecuteFailureSchema.shape.errorCode, input });
    if (!result.ok) {
        const actionFailure = homeDomainActionFailureFromDomainFailure(path, result.failure);
        throw new WorkflowActionError({ rawCode: actionFailure.errorCode, message: actionFailure.error,
            rawDetails: actionFailure.details, actionFailure });
    }
}

/** Cancel the exact admitted trigger. A local copy of the original enrollment is unnecessary. */
export async function disarmHostedDataViewBroker(arm: TriggerPin, operation: Operation) {
    const { account, plainSignerKey, homeId } = await captureInstalledBrokerAccount(operation);
    try {
        const request = { ...arm, homeId, accountId: account.accountId, issuedAt: Date.now() };
        const message = createPrivateBrokerDataViewCancelSigningInputV1(request);
        const signature = plainSignerKey ? await signPlainDataViewBrokerProof(plainSignerKey, null, message)
            : await signInstalledPrivateBrokerProof({ homeId, accountId: account.accountId, credentials: account.credentials,
                isCurrent: () => operation.accountLifetime.isCurrent() && !operation.signal?.aborted }, null, message);
        account.assertCurrent();
        operation.signal?.throwIfAborted();
        if (!signature) brokerRefusal('broker_signer_unavailable');
        await submitSignedDataViewRequest(account, PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1, { request, signature }, operation);
    } finally {
        account.dispose();
    }
}

export async function disarmHostedDataViewTriggers(
    definition: Pick<AutomationDefinitionDetail, 'id' | 'observationOnly'> & Readonly<{
        triggers: readonly Readonly<{ id: string; revision: number; kind: string; enabled: boolean }>[];
    }>,
    removesEffect: (triggerId: string) => boolean,
    operation: Operation,
) {
    const { brokerDelivery, brokerDeliveryReview } = definition.observationOnly ?? {};
    const missingReview = brokerDelivery !== undefined && brokerDeliveryReview === undefined;
    const retiredPermission = brokerDelivery !== undefined && brokerDelivery.input === undefined;
    const affected = definition.triggers.filter(trigger =>
        trigger.kind === 'schedule' && (trigger.enabled || missingReview || retiredPermission) && removesEffect(trigger.id));
    if (affected.length === 0) return;
    if (brokerDelivery) {
        const notWithdrawn = { brokerPermissionWithdrawal: 'not_withdrawn' } as const;
        if (!brokerDeliveryReview) return notWithdrawn;
        if (affected.length !== 1) brokerRefusal('data_view_rearm_required');
        const { accountLifetime, signal } = operation;
        const { scope } = accountLifetime;
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try {
            const custody = bindUiBrokerAccount(account, signal);
            if (custody.kind !== 'bound') {
                requireInstalledDataViewBrokerClient(operation);
                brokerRefusal('broker_scope_mismatch');
            }
            const { withdrawHostedDataViewBrokerDelivery } = await import('./hostedDataViewDeliveryBroker');
            await withdrawHostedDataViewBrokerDelivery(custody.broker, scope.accountId, brokerDelivery, brokerDeliveryReview,
                { automationId: definition.id, triggerId: affected[0]!.id });
            return;
        } catch (error) {
            if (!retiredPermission) throw error;
            signal?.throwIfAborted();
            account.assertCurrent();
            return notWithdrawn;
        } finally {
            account.dispose();
        }
    }
    for (const trigger of affected) {
        await disarmHostedDataViewBroker({ automationId: definition.id, triggerId: trigger.id, triggerRevision: trigger.revision }, operation);
    }
}

export async function disarmHostedDataViewBrokerForArtifact(artifactId: string, operation: Operation) {
    const { accountLifetime, signal } = operation;
    const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
    try {
        let cursor: string | null = null;
        do {
            // Disarming must reach every Automation of the Artifact; an unreadable one refuses rather than staying armed.
            const page: Awaited<ReturnType<typeof listAutomationDefinitions>> = requireEveryAutomationRow(await listAutomationDefinitions(account.credentials,
                { hostedDataViewArtifactId: artifactId, ...(cursor ? { cursor } : {}) }, account));
            account.assertCurrent();
            signal?.throwIfAborted();
            for (const definition of page.automations) {
                if (definition.hostedDataViewArtifactId !== artifactId) brokerRefusal('broker_scope_mismatch');
                const receipt = await disarmHostedDataViewTriggers(definition, () => true, operation);
                if (receipt?.brokerPermissionWithdrawal === 'not_withdrawn') brokerRefusal('data_view_rearm_required');
            }
            cursor = page.nextCursor;
        } while (cursor !== null);
    } finally {
        account.dispose();
    }
}
