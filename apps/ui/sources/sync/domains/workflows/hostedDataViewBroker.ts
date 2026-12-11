import { Platform } from 'react-native';
import { bindSavedDatabaseQueryParametersV1, computeSavedDatabaseQueryContentDigestV1, isDatabaseQueryAnalyticsViewV1,
    type AnalyticsViewHostedConsentResultV1Schema, type SavedAnalyticsViewV1,
    type SavedDatabaseQueryReadResultV1 } from '@happier-dev/database-protocol/v1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import {
    PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, PrivateBrokerAnalyticsViewDefinitionV1Schema,
    PrivateBrokerDataViewArmResultV1Schema, PrivateBrokerDataViewEnrollmentPackageV1Schema, PrivateBrokerDataViewRequestV1Schema,
    computePrivateBrokerDataViewSourceDigestV1, createPrivateBrokerDataViewArmSigningInputV1,
    type PrivateBrokerDataViewArmV1, type PrivateBrokerDataViewEnrollmentPackageV1,
    type PrivateBrokerDataViewRequestV1, type SignedPrivateBrokerDataViewArmV1,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { serverAccountScopeKeySuffix, serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createPersistentUiState } from '@/sync/domains/state/persistentUiState';
import { signInstalledPrivateBrokerProof } from '@/sync/ops/actions/actionAccountAutomationArming';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { WorkflowActionError } from './workflowActionError';

type Operation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal?: AbortSignal }>;
type Enrollment = PrivateBrokerDataViewEnrollmentPackageV1;
type BrokerSource = PrivateBrokerDataViewArmV1['source'];
type DatabaseReceipt = NonNullable<ReturnType<typeof AnalyticsViewHostedConsentResultV1Schema.parse>['brokerSource']>;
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
    localEnrollments.set(serverAccountScopedResourceKey(lifetime.scope, automationId),
        { artifactId, arm: { automationId, triggerId, triggerRevision }, enrollment });
}

export function brokerRefusal(code: string): never {
    throw new WorkflowActionError({ rawCode: code, message: code });
}

export function requireInstalledDataViewBrokerClient({ accountLifetime, signal }: Operation) {
    if (Platform.OS === 'web') brokerRefusal('broker_signer_unavailable');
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
    if (view.source.kind === 'product-analytics') {
        const { query, collectorMachineId } = view.source;
        if (target.kind !== 'analytics_view' || receipt || savedQuery || collectorMachineId
            || !areServerProfileIdentifiersEquivalent(query.input.serverId, binding.homeId) || query.input.environmentId !== target.environmentId) {
            brokerRefusal('broker_scope_mismatch');
        }
        const measure = (query.operation === 'funnel' || (query.operation === 'trend' && series?.kind === 'alert'))
            && 'measure' in view.presentation ? { measure: view.presentation.measure } : {};
        const parsed = PrivateBrokerAnalyticsViewDefinitionV1Schema.safeParse({ ...query,
            input: { ...query.input, serverId: binding.homeId }, ...measure });
        if (!parsed.success) brokerRefusal('data_view_rearm_required');
        return { kind: 'analytics_view', definition: parsed.data, ownerAccountId: target.ownerAccountId };
    }
    if (target.kind !== 'database_query' || !exactMatch(view.source.savedQuery, target.savedQuery)) {
        brokerRefusal('broker_scope_mismatch');
    }
    const mapping = series?.kind === 'alert' && isDatabaseQueryAnalyticsViewV1(view) ? view.presentation.series : undefined;
    let query;
    if (savedQuery) {
        const { ownerAccountId, rowId, revision, connectionRef, sql, parameters, status, contentDigest } = savedQuery;
        if (receipt || status !== 'verified' || sql === undefined || !exactMatch({ ownerAccountId, rowId, revision }, target.savedQuery)) {
            brokerRefusal('broker_scope_mismatch');
        }
        query = { sql, connectionRef, parameters, contentDigest };
    } else {
        if (!receipt || !exactMatch(receipt.savedQuery, target.savedQuery)
            || receipt.engine !== target.engine || receipt.credentialResourceId !== binding.resourceId
            || receipt.credentialRevision !== binding.resourceRevision || !exactMatch(receipt.definition.series ?? null, mapping ?? null)) {
            brokerRefusal('broker_scope_mismatch');
        }
        const { statement, connectionRef, parameters } = receipt.definition;
        query = { sql: statement.sql, connectionRef, parameters: [...parameters], contentDigest: receipt.contentDigest };
    }
    const { sql, connectionRef, parameters, contentDigest } = query;
    if (!exactMatch(connectionRef, target.connectionRef) || contentDigest !== target.queryContentDigest
        || computeSavedDatabaseQueryContentDigestV1({ sql, connectionRef, parameters }) !== contentDigest) {
        brokerRefusal('broker_scope_mismatch');
    }
    const bound = bindSavedDatabaseQueryParametersV1({ parameters: view.parameters ?? [] }, query);
    if (receipt && !exactMatch(receipt.definition.statement, bound.statement)) brokerRefusal('broker_scope_mismatch');
    return { kind: 'database_query', engine: target.engine, connectionRef, savedQuery: target.savedQuery,
        contentDigest: computePrivateBrokerDataViewSourceDigestV1({ ...bound, parameters, ...(mapping ? { series: mapping } : {}) }) };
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

async function captureInstalledBrokerAccount(enrollment: Enrollment, operation: Operation) {
    requireInstalledDataViewBrokerClient(operation);
    const { accountLifetime, signal } = operation;
    const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
    try {
        if (account.serverIdentityId !== enrollment.binding.homeId || account.accountId !== enrollment.binding.accountId
            || account.credentialAuthorityKind !== 'account' || await account.resolveAccountMode(signal) !== 'e2ee') {
            brokerRefusal('broker_signer_unavailable');
        }
        account.assertCurrent();
        return account;
    } catch (error) {
        account.dispose();
        throw error;
    }
}

export async function assertHostedDataViewBrokerAccount(enrollment: Enrollment, operation: Operation) {
    (await captureInstalledBrokerAccount(enrollment, operation)).dispose();
}

/** The installed Account signs the exact authoring intent. Home only relays the request. */
export async function writeHostedDataViewBroker(
    enrollment: Enrollment, intent: BrokerIntent, operation: Operation,
    pending?: { signed?: SignedPrivateBrokerDataViewArmV1 },
) {
    const { accountLifetime, signal } = operation;
    const account = await captureInstalledBrokerAccount(enrollment, operation);
    try {
        let signed = pending?.signed;
        const replay = signed?.request;
        if (replay && Object.entries(enrollment.binding).some(([field, value]) => Reflect.get(replay, field) !== value)) {
            brokerRefusal('broker_scope_mismatch');
        }
        if (!signed || signed.request.expiresAt <= Date.now()) {
            const request = await prepareBrokerRequest(enrollment, intent);
            const signature = await signInstalledPrivateBrokerProof({
                homeId: enrollment.binding.homeId, accountId: account.accountId, credentials: account.credentials,
                isCurrent: () => accountLifetime.isCurrent() && !signal?.aborted,
            }, enrollment.accountSigningPublicKey, createPrivateBrokerDataViewArmSigningInputV1(request));
            account.assertCurrent();
            if (!signature) brokerRefusal('broker_signer_unavailable');
            signed = { request, signature };
            if (pending) pending.signed = signed;
        }
        const result = await requestHomeDomain({ scope: accountLifetime.scope, requestAuthority: {
            ...account, requestWithResponse: account.requestHomeAction, isAccountCurrent: account.accountOnlyLifetime.isCurrent,
        },
            path: PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, method: 'POST', effect: 'write', signal,
            schema: PrivateBrokerDataViewArmResultV1Schema, errorSchema: ActionExecuteFailureSchema.shape.errorCode, input: signed });
        if (!result.ok) {
            const actionFailure = homeDomainActionFailureFromDomainFailure(PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, result.failure);
            throw new WorkflowActionError({ rawCode: actionFailure.errorCode, message: actionFailure.error,
                rawDetails: actionFailure.details, actionFailure });
        }
        if (pending) delete pending.signed;
    } finally {
        account.dispose();
    }
}

export async function disarmHostedDataViewBroker(
    automationId: string, removesEffect: (triggerId: string) => boolean, operation: Operation,
) {
    const stored = readHostedDataViewBrokerArm(operation.accountLifetime, automationId);
    if (stored && removesEffect(stored.arm.triggerId)) {
        await writeHostedDataViewBroker(stored.enrollment, { operation: 'dataView.disarm', ...stored.arm }, operation);
    }
}

export async function disarmHostedDataViewBrokerForArtifact(artifactId: string, operation: Operation) {
    const arms = localEnrollments.observe(serverAccountScopeKeySuffix(operation.accountLifetime.scope)).read();
    for (const stored of Object.values(arms)) {
        if (stored?.artifactId === artifactId) {
            await writeHostedDataViewBroker(stored.enrollment, { operation: 'dataView.disarm', ...stored.arm }, operation);
        }
    }
}
