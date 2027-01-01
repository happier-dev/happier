import { RequestPluginCollectionQueryPageV1Schema, RequestPluginSharedCollectionPageV1Schema } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { readRequestPluginCollectionQuery } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { RequestPluginCollectionQueryV1Schema } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { createRecoverySelectedResealHistoryReader, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { createCliAccountScopedCryptoMaterialSnapshot } from '@/auth/accountScopedCryptoMaterial';
import { admitAccountWritePolicy, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PluginAccountAvailabilityIntentReadAnswerV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { snapshotIntentRead, type AccountPluginDeclarationCensus } from '@/plugins/availability/accountReads';
import { readCurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import axios from '@/api/client/credentialAxios';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes as nodeRandomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { logger } from '@/ui/logger';

import { PluginAvailabilityActionHttpPathsV1, pluginAvailabilityCollectionWritersClaimActionOutputV1Answer } from '@happier-dev/protocol/plugins/availability/actions';
import {
    COLLECTION_WRITER_CLAIM_FORMAT_HEADER, COLLECTION_WRITER_SHARED_ACTION_SCHEMAS_V1,
    packCollectionWriterManifestClaimV1,
} from '@happier-dev/protocol/plugins/availability/collectionWriterClaimWire';
import {
    PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
    PluginAvailabilityCollectionWritersClaimBatchOutputV1Schema,
    type PluginAvailabilityCollectionWritersClaimActionInputV1,
} from '@happier-dev/protocol/plugins/availability/actions';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { PluginAccountKvRowError, assertPluginAccountKvExpectedVersionV1, clonePluginAccountKvRowV1, commitPluginAccountKvMutationV1, createEmptyPluginAccountKvRowV1, deletePluginAccountKvEntryV1, listPluginAccountKvEntriesV1, normalizePluginAccountKvLogicalKeyV1, projectPluginAccountKvEntryV1, readPluginAccountKvEntryV1, setPluginAccountKvEntryV1, PluginAccountStorageMutationRequestV1Schema, PluginAccountStorageMutationResponseV1Schema, PluginAccountStorageReadResponseV1Schema, PluginAccountStorageRowV1Schema, PluginAccountStorageUnavailableV1Schema, assertPluginAccountStorageEnvelopeForModeV1, openPluginAccountStoragePrivatePayloadWithHistoryV1, sealPluginAccountStoragePrivatePayloadV1 } from '@happier-dev/protocol/plugins/data/accountKvV1';
import type { PluginAccountStorageEntryV1, AccountEncryptionCurrentnessResponse, AccountScopedCryptoMaterial, NormalizedPluginAccountCollectionContractV1, PluginCollectionLogicalDecodeFailureReasonV1, PluginAccountCollectionContributionV1, PluginCollectionCandidatePreparationBindingV1, PluginCollectionContractRefV1, PluginDataCollectionsCapabilities, PluginCollectionMutationOperationV1, PluginCollectionMutationRequestMeasurementV1, PluginCollectionMutationRequestV1, PluginCollectionMutationResultV1, PluginCollectionRowV1, PluginCollectionLogicalValueV1, PluginAccountStorageRowV1 } from '@happier-dev/protocol';
import { PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1, PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1, PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1, PLUGIN_COLLECTION_GET_HTTP_PATH_V1, PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, PluginCollectionCandidatePreparationBindingV1Schema, PluginCollectionCandidatePreparationErrorV1Schema, PluginCollectionCandidatePreparationRetireRequestV1Schema, PluginCollectionCandidatePreparationRetireResultV1Schema, PluginCollectionCandidatePreparationSourcePageRequestV1Schema, PluginCollectionCandidatePreparationSourcePageResultV1Schema, PluginCollectionCandidatePreparationStageRequestV1Schema, PluginCollectionCandidatePreparationStageResultV1Schema, PluginCollectionGetRequestV1Schema, PluginCollectionGetResultV1Schema, PLUGIN_COLLECTION_FORGET_HTTP_PATH_V1, PluginCollectionForgetRequestV1Schema, PluginCollectionForgetResultV1Schema, PluginCollectionMutationErrorV1Schema, PluginCollectionMutationResultV1Schema, PluginCollectionQueryRequestV1Schema, PluginCollectionQueryResultV1Schema, PluginCollectionReadErrorV1Schema, normalizePluginAccountCollectionContractV1, resolveEffectivePluginCollectionLimitsV1, resolvePluginCollectionIdentityTagV1, splitPluginCollectionCandidatePreparationStageRequestsForKnownLimitsV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PLUGIN_COLLECTION_LIMITS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';
import { PluginCollectionPrivatePayloadV1Schema, PluginCollectionQuotaIncompatibleErrorV1Schema } from '@happier-dev/protocol/plugins/data/collectionRowV1';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { assertPluginCollectionContentEnvelopeForModeV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { admitsPluginCollectionRowResourceKeyV1, createPluginCollectionSharingClientV1 } from '@happier-dev/protocol/plugins/data/collectionSharingClientV1';
import { PluginCollectionSharingErrorV1Schema } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { PluginAccountCollectionContributionV1Schema, resolvePluginCollectionMigrationChainV1 } from '@happier-dev/protocol/plugins/data/collectionContributionV1';
import { PluginCollectionRowIdV1Schema } from '@happier-dev/protocol/plugins/data/collectionUiQueryWireV1';
import { encodePluginCollectionIndexTuplePrefixV1, getPluginCollectionScalarKindV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PLUGIN_COLLECTION_PRESENCE_HTTP_PATH_V1, PluginCollectionPresenceRequestV1Schema, PluginCollectionPresenceResultV1Schema,
    type PluginCollectionPresenceRequestV1, type PluginCollectionPresenceResultV1 } from '@happier-dev/protocol/plugins/data/collectionPresenceV1';
import { compilePluginJsonSchema, createPluginJsonSchemaZodValueAdapter, preparePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { answerReader, createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { createPluginCollectionLogicalRowReaderV1, decodePluginCollectionLogicalRowV1, encodePluginCollectionLogicalValueV1, preparePluginCollectionLogicalMutationRequestV1, type PluginCollectionRowKeyV1, type PluginCollectionLogicalEncodeOutcomeV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    isPluginError,
    PluginError,
    type JsonValue,
    type PluginAccountCollectionMigrationRuntimeProjection,
} from '@happier-dev/plugin-sdk';
import { normalizePluginAccountCollectionMigrationRuntimeProjection } from '@/plugins/authoring/registrationProjections';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import type {
    PluginAccountCollectionDefinition,
    PluginAccountCollectionForDefinition,
    PluginAccountCollectionIndexes,
    PluginAccountCollectionValue,
    PluginCollectionInvalidation,
    PluginCollectionMutation,
    PluginCollectionQuery,
    PluginCollectionRow,
    PluginCollectionSharing,
    PluginCollectionWatchQuery,
} from '@happier-dev/plugin-sdk/collections';
import type {
    AccountKvEntry,
    AccountKvListItem,
    AccountKvService,
    AccountKvTransaction,
    PluginAccountStorageScope,
} from '@happier-dev/plugin-sdk/storage';

import { isActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { readSignedHomeAuthorizationHttpError, SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { readAccountEncryptionCurrentnessForRead, waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { openResourceDataKey, readOwnAccountXWingPublicKey, ResourceDataKeyUnavailableError, sealOwnResourceDataKey, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { CHANNEL_STATE_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { CHANNEL_STATE_INGRESS_SELECTOR_V1 } from '@happier-dev/channels-protocol/v1/action-ids';
import { openItemShareRecordForPress } from '@/api/client/readShareRecord';
import {
    getActiveAccountSettingsSnapshot,
    getActiveAccountSettingsSnapshotLifetimeToken,
    subscribeActiveAccountLifetimeChanges,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsHttpBaseUrl } from '@/settings/accountSettings/resolveAccountSettingsHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import { serializeCanonicalPluginManifest } from '@/plugins/manifest/serialize';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import type { AccountPluginWriterClaim, AccountPluginWriterClaims, PendingAccountPluginWriterClaim } from './accountWriterClaims';
import { isWriterClaimLayoutRefusal, type PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import { runTracedExternalActionInnerStage, traceExternalActionInnerStage, type ExternalActionInnerDiagnostic } from '@/daemon/externalActions/externalActionPhase';

import { canUseLocalRuntimeAccount, carriesNonLocalRequesterAuthority, readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readRequesterAccountActionTransportContext, readRequestPluginData } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRequesterAccountEncryptionMaterialSnapshot } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { changeRequestPluginKvV1, changeRequestPluginRowV1, readRequestPluginKvV1, readRequestPluginRowV1, type RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import type { PluginAccountStorageRequester, StablePluginAccountStorageHost } from './storage';
import { observeAccountChangeRows } from '@/api/observeAccountChanges';
import {
    subscribePluginAccountCollectionWatchInvalidation,
    readPluginAccountAvailabilityChangeKey,
    readPluginAccountCollectionChangeKey,
    readPluginAccountCollectionWatchInvalidations,
    readPluginAccountKvChangeKey,
    type PluginAccountCollectionWatchInvalidation,
    type PluginAccountCollectionWatchSubscription,
} from './pluginAccountSettingsChangeBroker';

export type { PluginAccountCollectionWatchInvalidation } from './pluginAccountSettingsChangeBroker';

export type AccountPluginDataHttpClient = Readonly<{
    get(url: string, config: Readonly<Record<string, unknown>>): Promise<Readonly<{
        status: number;
        data: unknown;
    }>>;
    /** `body` is already-encoded JSON; see `serializeRequestBody`. */
    post(url: string, body: string, config: Readonly<Record<string, unknown>>): Promise<Readonly<{
        status: number;
        data: unknown;
        headers?: Readonly<Record<string, unknown>>;
    }>>;
}>;

/**
 * Process-owned dependencies for the canonical Account Data host. The
 * collection contract census remains supplied by each resolved runtime
 * registry; callers can only replace the authenticated Account/system port.
 */
export type AccountPluginDataStorageHostDependencies = Readonly<{
    /** The daemon retains the existing claim results across registry/host replacement. */
    writerClaims?: AccountPluginWriterClaims;
    readCredentials?: () => Promise<StoredCredentials | null>;
    isCurrentAccount?: (credentials: StoredCredentials) => boolean | Promise<boolean>;
    resolveAccountScopeKey?: () => string | null;
    http?: AccountPluginDataHttpClient;
    resolveBaseUrl?: () => string;
    readTransportIdentity?: () => object | null;
    isAccountChangesCurrent?: () => boolean;
    /** Delegates to the canonical Account currentness producer; it owns no local mode or key state. */
    resolveAccountEncryptionCurrentness?: (
        credentials: StoredCredentials,
        signal?: AbortSignal,
    ) => Promise<AccountEncryptionCurrentnessResponse>;
    randomBytes?: (length: number) => Uint8Array;
    /**
     * Optional read-only daemon cache. Collection mutation admission never
     * fetches features: absent, old, or unavailable snapshots remain
     * server-authoritative.
     */
    resolveServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
    subscribeChanges?: (
        subscription: PluginAccountCollectionWatchSubscription,
        listener: (hint: PluginAccountCollectionWatchInvalidation) => void,
    ) => () => void;
    /**
     * The admitted manifest of a plugin the daemon, not a portable Account
     * release, selects (bundled first-party, trusted development, drop-in)
     * and that declares Account-scoped contributions. Only such a plugin
     * claims a release-less Account intent with it; a managed portable
     * install is selected by the present user through its release.
     * Equal declarations rebuilt by reload keep their successful claim;
     * a changed declaration is admitted independently of code-byte identity.
     */
    resolveReleaseLessDeclaration?: (pluginId: string) => CanonicalPluginManifest | null;
    /** The exact declaring module, loaded by the existing activation/source owner. */
    resolveReleaseLessCollectionMigrations?: (pluginId: string) => Promise<PluginAccountCollectionMigrationRuntimeProjection | null>;
}>;

type CandidatePreparationTriggerKind = NonNullable<ExternalActionInnerDiagnostic['collectionPreparationTriggerKind']>;
type CandidatePreparationDiagnostic = Pick<ExternalActionInnerDiagnostic,
    'pluginId' | 'collectionId' | 'collectionPreparationTriggerKind'>;

type BoundAccountDataLifecycle = Readonly<{
    pluginId: string;
    /** Present for plugin bindings; migration preparation has its own candidate authority. */
    occurrenceId?: string;
    consumerId?: string;
    signal: AbortSignal;
    isOccurrenceCurrent(): boolean | Promise<boolean>;
    /** Captured from the canonical active-Account publication owner at admission. */
    accountLifetimeToken: number;
    candidatePreparationDiagnostic?: CandidatePreparationDiagnostic;
}>;

type BoundCollection = Readonly<{
    contract: NormalizedPluginAccountCollectionContractV1;
    validate: ReturnType<typeof compilePluginJsonSchema>;
    storedValueSchema: ReturnType<typeof createPluginJsonSchemaZodValueAdapter>;
}>;

type AdmittedCollection = {
    contract: NormalizedPluginAccountCollectionContractV1;
    prepared?: BoundCollection;
    definitions: WeakMap<PluginAccountCollectionDefinition, BoundCollection>;
    reads?: Readonly<{
        scopeKey: string;
        accountLifetimeToken: number;
        mode: 'plain' | 'e2ee';
        material: AccountScopedContentCryptoMaterial | null;
        rows: Map<string, Readonly<{
            row: PluginCollectionRow<PluginAccountCollectionValue<PluginAccountCollectionDefinition>>;
            encryptedDataKey?: string | null;
        }>>;
    }>;
};

/**
 * Host-private capability for one exact target artifact. The Protocol binding
 * and SDK callback projection are the only cross-host contracts; this handle
 * neither selects Availability nor exposes a second readiness owner.
 */
export type CollectionMigrationCandidateHandle = Readonly<{
    prepare(): Promise<void>;
    /** Aborts local work, drains it, then asks Data to retire this exact stage set. */
    retire(): Promise<void>;
}>;

type StorageBinding = Parameters<StablePluginAccountStorageHost['bind']>[0];
type DigestClaim = Extract<PluginAvailabilityCollectionWritersClaimActionInputV1, { pluginId: string }>;
// The matched nl1 21,048,349-byte request spent up to 695 ms on Home's
// overlapping loop delay and 345 ms in COMMIT. A 200 ms proportional input
// budget is about 6 MB, rounded down for scheduling and GC variance.
const BACKGROUND_CLAIM_BATCH_TARGET_BYTES = 5 * 1024 * 1024;
const CLAIM_BATCH_BODY_PREFIX = '{"claims":[';
const CLAIM_BATCH_BODY_SUFFIX = ']}';
const CLAIM_BATCH_ENVELOPE_BYTES = CLAIM_BATCH_BODY_PREFIX.length + CLAIM_BATCH_BODY_SUFFIX.length;
type DeclarationClaimPublication = Readonly<{
    submit(input: Readonly<{ digestClaim: DigestClaim; manifest: CanonicalPluginManifest }>): Promise<boolean>;
    joinsPending(): void;
    prioritize(): void;
}>;

export type AccountPluginDataStorageHost = StablePluginAccountStorageHost & Readonly<{
    isOwnChannelIngressCollectionRow(row: object, accountId: string, baseUrl: string, sessionId?: string): boolean;
    readWriterClaimDiagnostics(
        pluginIds: Iterable<string>,
        isOccurrenceCurrent: (pluginId: string, occurrenceId: string | undefined) => boolean,
    ): Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
    /** Host-only physical demand read. It neither binds plugin services nor claims a writer. */
    readCollectionPresence(
        request: PluginCollectionPresenceRequestV1,
        binding: Parameters<StablePluginAccountStorageHost['bind']>[0],
    ): Promise<PluginCollectionPresenceResultV1 & Readonly<{ accountScopeKey: string }>>;
    /** Host declaration publication does not grant the plugin Account storage access. */
    claimReleaseLessDeclaration(binding: StorageBinding): Promise<void>;
    /** Stage a prospective development writer without replacing the Account's active writer. */
    prepareReleaseLessCollectionMigration(binding: StorageBinding): Promise<(() => Promise<void>) | undefined>;
    /** Publish the admitted startup set through the same single-claim owner. */
    claimReleaseLessDeclarations(
        bindings: readonly StorageBinding[],
        census?: AccountPluginDeclarationCensus,
        publication?: Readonly<{ onPrepared(): void; transportReady: Promise<void> }>,
    ): Promise<readonly PromiseSettledResult<void>[]>;
    /**
     * Retires a durable stage that was already prepared. This deliberately
     * requires only the current Account/request authority: the target module
     * may no longer be executable when cleanup runs.
     */
    retireCollectionMigrationCandidate(input: Readonly<{
        binding: PluginCollectionCandidatePreparationBindingV1;
        signal: AbortSignal;
        isCurrent(): boolean | Promise<boolean>;
    }>): Promise<void>;
    createCollectionMigrationCandidate(input: Readonly<{
        binding: PluginCollectionCandidatePreparationBindingV1;
        triggerKind?: CandidatePreparationTriggerKind;
        /** Exact incumbent release contract, supplied by the Account release owner. */
        sourceContract: NormalizedPluginAccountCollectionContractV1;
        /** Exact prospective artifact contract, supplied by the target artifact owner. */
        targetContract: NormalizedPluginAccountCollectionContractV1;
        declarations: readonly PluginAccountCollectionContributionV1[];
        runtime: PluginAccountCollectionMigrationRuntimeProjection;
        signal: AbortSignal;
        isOccurrenceCurrent(): boolean | Promise<boolean>;
    }>): CollectionMigrationCandidateHandle;
}>;

const ACCOUNT_DATA_UNAVAILABLE_CODE = 'plugin_account_storage_unavailable';
// The Rows owner's typed requester cause: a token root admitted without content access.
const REQUESTER_ACCOUNT_MATERIAL_UNAVAILABLE_CODE = 'requester_account_material_unavailable';
const ACCOUNT_ENCRYPTION_CURRENTNESS_HTTP_PATH = '/v1/account/encryption/currentness';
const COLLECTION_UNDECLARED_CODE = 'plugin_collection_undeclared';
const COLLECTION_INVALID_VALUE_CODE = 'plugin_collection_invalid_value';
const COLLECTION_PROTOCOL_INVALID_CODE = 'plugin_collection_protocol_invalid';
const COLLECTION_CONFLICT_CODE = 'plugin_collection_conflict';
const COLLECTION_CANCELLED_CODE = 'plugin_collection_cancelled';
const GENERATION_STALE_CODE = 'plugin_generation_stale';
const ACCOUNT_KV_CONFLICT_CODE = 'plugin_account_kv_conflict';
const ACCOUNT_KV_INVALID_CODE = 'plugin_account_kv_invalid';
const COLLECTION_WRITERS_CLAIM_HTTP_PATH = PluginAvailabilityActionHttpPathsV1[
    'account.plugins.availability.collectionWriters.claim'
];
/** A present-user release selection outranks the claim; that is a settled answer. */
const COLLECTION_WRITERS_CLAIM_SETTLED_REFUSAL = 'plugin_intent_release_selected';
const collectionWriterClaimBatchAnswer = answerReader(PluginAvailabilityCollectionWritersClaimBatchOutputV1Schema);

type CandidatePreparationStageRequest = ReturnType<
    typeof PluginCollectionCandidatePreparationStageRequestV1Schema.parse
>;
type CandidatePreparationStageItem = CandidatePreparationStageRequest['items'][number];

const accountKvTransactionContext = new AsyncLocalStorage<ReadonlySet<object>>();

/**
 * Encodes one request body, or reports that this runtime's `JSON.stringify`
 * refused it.
 *
 * The host serializes here rather than letting the transport do it because only
 * the operation that runs the serializer can truthfully say a refusal came from
 * the serializer. Protocol's strict-JSON admission is iterative and carries no
 * depth quota, while the daemon runs on recursive `JSON.stringify` builds, so an
 * admitted value can still be one this runtime cannot encode; the measured
 * per-engine spread is recorded once with the Protocol strict-JSON owner
 * (`packages/protocol/src/plugins/contributions/strictJsonValue.ts`), which is
 * why no depth is pre-validated anywhere.
 *
 * The throwable is not a discriminator: the same `RangeError` class covers a
 * response longer than the engine's maximum string length, so classifying by it
 * across a whole request would report a recoverable outage as permanently
 * invalid caller data and take it off the retry path. A body this runtime cannot
 * encode, by contrast, can never be written, so its caller is told the value is
 * permanently invalid — the same outcome the direct Plugin UI client reports for
 * the same input, because the two realms must not disagree about one value.
 */
function serializeRequestBody(body: unknown): string | null {
    try {
        return JSON.stringify(body);
    } catch {
        return null;
    }
}

function dataError(
    code: string,
    message: string,
    retryable = false,
    details?: JsonValue,
): PluginError {
    return new PluginError({
        code,
        message,
        ...(retryable ? { retryable: true } : {}),
        ...(details === undefined ? {} : { details }),
    });
}

/**
 * Home's typed signed-request refusal (`credential_scope_denied`, or a revoked
 * token's `invalid_token`) reaches the plugin as its own code; every Data path
 * already rethrows a PluginError, so storage never recasts it as unavailable.
 * The credential transport throws the refusal; an injected client returns it.
 */
function readHomeScopeRefusal(error: unknown): PluginError | null {
    if (!(error instanceof SignedHomeAuthorizationHttpError) || error.code === 'action_forbidden') return null;
    return toAccountDataRefusal(error.failure);
}

function toAccountDataRefusal(failure: ActionExecuteFailure): PluginError {
    return new PluginError({ code: failure.errorCode, message: failure.error, effectAttempted: false,
        ...(failure.details === undefined ? {} : { details: normalizeStrictJsonValue(failure.details) }),
        ...(failure.failureCause === undefined ? {} : { failureCause: failure.failureCause }) });
}

function encodeWriterClaimFallback(
    claim: Parameters<typeof packCollectionWriterManifestClaimV1>[0],
    expanded: string,
    supportsSharedSchemas: boolean,
): string {
    if (!supportsSharedSchemas) return expanded;
    const packed = packCollectionWriterManifestClaimV1(claim);
    const encoded = packed === null ? null : serializeRequestBody(packed);
    return encoded !== null && Buffer.byteLength(encoded) < Buffer.byteLength(expanded) ? encoded : expanded;
}

function passHomeScopeRefusals(http: AccountPluginDataHttpClient): AccountPluginDataHttpClient {
    const settle = async <T extends Readonly<{ status: number; data: unknown }>>(url: string, send: () => Promise<T>) => {
        let response: T;
        try {
            response = await send();
        } catch (error) {
            throw readHomeScopeRefusal(error) ?? error;
        }
        const refusal = response.status === 401 || response.status === 403
            ? readHomeScopeRefusal(readSignedHomeAuthorizationHttpError(response.status, response.data, url)) : null;
        if (refusal) throw refusal;
        return response;
    };
    return {
        get: (url, config) => settle(url, () => http.get(url, config)),
        post: (url, body, config) => settle(url, () => http.post(url, body, config)),
    };
}

function writerClaimRefusal(code: string, collectionId?: string, retryable = false): PluginError {
    if (code !== 'plugin_collection_contract_conflict') {
        return dataError(code, 'Account Collection writer claim was refused', retryable);
    }
    const subject = collectionId ? `Account Collection "${collectionId}"` : 'Account Collection';
    return dataError(code,
        `${subject} contract changed without a schemaVersion bump. Update the plugin schemaVersion and migration, then reload the corrected plugin.`,
        false, collectionId === undefined ? undefined : { collectionId });
}

function accountKvOutcomeUnknown(message: string): PluginError {
    return new PluginError({ code: 'plugin_account_storage_outcome_unknown', message, effectAttempted: true });
}

function createUnavailableAccountCollection<
    TDefinition extends PluginAccountCollectionDefinition,
>(refusal: string | (() => PluginError)): PluginAccountCollectionForDefinition<TDefinition> {
    const refuse = typeof refusal === 'string' ? () => new PluginError({
        code: refusal,
        message: 'Account plugin collection is not declared for this Account Data binding',
    }) : refusal;
    const unavailable = (): never => { throw refuse(); };
    const unavailableAsync = <T>(): Promise<T> => Promise.reject(refuse());
    return Object.freeze({
        sharing: Object.freeze({ setGrant: unavailableAsync, listGrants: unavailableAsync, revokeGrant: unavailableAsync, revokeTeamGrants: unavailableAsync,
            sharedWithMe: unavailableAsync, get: unavailableAsync, put: unavailableAsync }),
        identityTag: unavailableAsync,
        get: unavailableAsync,
        put: unavailableAsync,
        delete: unavailableAsync,
        forget: unavailableAsync,
        query: unavailableAsync,
        batch: unavailableAsync,
        limits: unavailableAsync,
        measureBatch: unavailableAsync,
        watch: unavailable,
    }) as PluginAccountCollectionForDefinition<TDefinition>;
}

function collectionContractMatchesRef(
    contract: NormalizedPluginAccountCollectionContractV1,
    ref: PluginCollectionContractRefV1,
): boolean {
    return contract.pluginId === ref.pluginId
        && contract.collectionId === ref.collectionId
        && contract.schemaVersion === ref.schemaVersion
        && contract.contractDigest === ref.contractDigest;
}

/** What a person reads when a plugin version can't take over its stored data, on its page and on a refused operation. */
function writerClaimQuotaRefusalMessage(dimension: string, effectiveMaximum: number): string {
    const limit = `${effectiveMaximum} ${dimension.endsWith('Rows') ? 'items' : 'bytes'}`;
    return `This plugin version can't take over your saved data: it goes over a limit of ${limit}. Nothing was deleted. `
        + "Go back to the earlier plugin version. If this version still opens your data, you can delete what you don't need and save again.";
}

function parseCandidatePreparationError(value: unknown): PluginError | null {
    const parsed = answerReader(PluginCollectionCandidatePreparationErrorV1Schema).safeParse(value);
    if (!parsed.success) return null;
    const details = parsed.data.error === 'collection_quota_incompatible'
        ? normalizeStrictJsonValue({
            dimension: parsed.data.dimension,
            effectiveMaximum: parsed.data.effectiveMaximum,
        })
        : undefined;
    return dataError(
        parsed.data.error,
        parsed.data.error === 'collection_quota_incompatible'
            ? writerClaimQuotaRefusalMessage(parsed.data.dimension, parsed.data.effectiveMaximum)
            : `Account Collection candidate preparation was rejected: ${parsed.data.error}`,
        false,
        details,
    );
}

function requestConfig(credentials: StoredCredentials, signal: AbortSignal, automation = false) {
    return {
        headers: {
            ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
            Authorization: `Bearer ${credentials.token}`,
            ...(automation ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' } : {}),
            'Content-Type': 'application/json',
        },
        // POST bodies have already passed the owning serializer. Axios's
        // default string transform would parse the same bytes again.
        transformRequest: [],
        validateStatus: () => true,
        signal,
    };
}

function composeOperationSignal(lifetimeSignal: AbortSignal, operationSignal?: AbortSignal): AbortSignal {
    if (!operationSignal || operationSignal === lifetimeSignal) return lifetimeSignal;
    return AbortSignal.any([lifetimeSignal, operationSignal]);
}

function checkBoundCurrent(
    lifecycle: BoundAccountDataLifecycle,
    operationSignal?: AbortSignal,
): void | Promise<void> {
    if (lifecycle.signal.aborted || operationSignal?.aborted) {
        throw dataError(COLLECTION_CANCELLED_CODE, 'Plugin Account Collection operation was cancelled');
    }
    if (getActiveAccountSettingsSnapshotLifetimeToken() !== lifecycle.accountLifetimeToken) {
        throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account Data is unavailable for the current Account');
    }
    const current = lifecycle.isOccurrenceCurrent();
    if (typeof current === 'boolean') {
        if (!current) {
            throw dataError(GENERATION_STALE_CODE, 'Plugin Account Collection invocation generation is stale');
        }
        return;
    }
    return current.then((isCurrent) => {
        if (lifecycle.signal.aborted || operationSignal?.aborted) {
            throw dataError(COLLECTION_CANCELLED_CODE, 'Plugin Account Collection operation was cancelled');
        }
        if (getActiveAccountSettingsSnapshotLifetimeToken() !== lifecycle.accountLifetimeToken) {
            throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account Data is unavailable for the current Account');
        }
        if (!isCurrent) {
            throw dataError(GENERATION_STALE_CODE, 'Plugin Account Collection invocation generation is stale');
        }
    });
}

async function assertBoundCurrent(lifecycle: BoundAccountDataLifecycle, operationSignal?: AbortSignal): Promise<void> {
    await checkBoundCurrent(lifecycle, operationSignal);
}

function asJsonObject(value: JsonValue): Readonly<Record<string, JsonValue>> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, JsonValue>>
        : null;
}

const accountKeyElsewhere = () => dataError(REQUESTER_ACCOUNT_MATERIAL_UNAVAILABLE_CODE,
    "This is saved encrypted in your Account, and your encryption key isn't on this computer.");

function createContinuedCollectionReads<TDefinition extends PluginAccountCollectionDefinition>(
    collection: BoundCollection, lifecycle: BoundAccountDataLifecycle, send: NonNullable<ReturnType<typeof readRequestPluginCollectionQuery>>,
) {
    type Value = PluginAccountCollectionValue<TDefinition>;
    const identity = { pluginId: lifecycle.pluginId, collectionId: collection.contract.collectionId };
    const call = async (operation: unknown, signal?: AbortSignal) => {
        await assertBoundCurrent(lifecycle, signal);
        const page = await send(RequestPluginCollectionQueryV1Schema.parse(operation));
        await assertBoundCurrent(lifecycle, signal);
        return page;
    };
    const open = <T extends { value: Readonly<Record<string, JsonValue>> }>(row: T) => {
        const value = parseStoredCollectionValue<Value>(collection, row.value);
        if (!value) throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection value does not satisfy its admitted schema');
        return Object.freeze({ ...row, value });
    };
    const query = async (query: PluginCollectionQuery, options?: Readonly<{ signal?: AbortSignal }>) => {
        const page = RequestPluginCollectionQueryPageV1Schema.parse(await call({ ...identity, kind: 'query', query }, options?.signal));
        return Object.freeze({ ...page, rows: page.rows.map(open) });
    };
    const sharedWithMe = async (...[query = {}, options]: Parameters<PluginCollectionSharing<Value>['sharedWithMe']>) => {
        const page = RequestPluginSharedCollectionPageV1Schema.parse(await call({ ...identity, kind: 'sharedWithMe', query }, options?.signal));
        return Object.freeze({ ...page, rows: page.rows.map(open) });
    };
    return { query, sharedWithMe };
}

/** On a computer without the person's key: the rows their own App sent along, and nothing else. The App saves what changed. */
function createSentAccountCollection<TDefinition extends PluginAccountCollectionDefinition>(
    collection: BoundCollection, sent: RequestPluginDataV1, lifecycle: BoundAccountDataLifecycle, randomBytes: (length: number) => Uint8Array,
    continued: ReturnType<typeof createContinuedCollectionReads<TDefinition>> | undefined,
): PluginAccountCollectionForDefinition<TDefinition> {
    type Value = PluginAccountCollectionValue<TDefinition>;
    const { collectionId } = collection.contract;
    const readRow = async (rowId: string, signal?: AbortSignal, ownerAccountId?: string) => {
        await assertBoundCurrent(lifecycle, signal);
        const row = readRequestPluginRowV1(sent, { collectionId, rowId, ...(ownerAccountId ? { ownerAccountId } : {}) });
        if (row === undefined) throw accountKeyElsewhere();
        if (row === null) return null;
        const value = parseStoredCollectionValue<Value>(collection, structuredClone(row.value));
        if (!value) throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection value does not satisfy its admitted schema');
        return Object.freeze({ rowId, revision: row.revision, value, access: row.access });
    };
    const readForChange = async (rowId: string, expectedRevision: number | 'absent', signal?: AbortSignal) => {
        const revision = (await readRow(rowId, signal))?.revision;
        if ((revision ?? 'absent') !== expectedRevision) {
            throw dataError(COLLECTION_CONFLICT_CODE, 'Collection mutation conflicted with a newer row revision');
        }
        return (revision ?? 0) + 1;
    };
    const closed = createUnavailableAccountCollection<TDefinition>(accountKeyElsewhere);
    const sentRows: Partial<PluginAccountCollectionForDefinition<PluginAccountCollectionDefinition>> = {
        async get(rowId, options) {
            const row = await readRow(rowId, options?.signal);
            return row && Object.freeze({ rowId, revision: row.revision, value: row.value });
        },
        async put(value, options) {
            const { rowId } = splitLogicalPut({ collection, value, encryptionMode: 'plain', material: null, writePolicy: null, randomBytes });
            const revision = await readForChange(rowId, options.expectedRevision, options.signal);
            changeRequestPluginRowV1(sent, { collectionId, rowId },
                { revision, value: PluginCollectionPrivatePayloadV1Schema.parse(structuredClone(value)) });
            return Object.freeze({ rowId, revision, value: structuredClone(value) });
        },
        async delete(rowId, options) {
            const revision = await readForChange(rowId, options.expectedRevision, options.signal);
            changeRequestPluginRowV1(sent, { collectionId, rowId }, null);
            return Object.freeze({ rowId, revision, deleted: true as const });
        },
        // The App drops the deletion mark whenever it saves a removed row.
        async forget(rowId, options) {
            if (await readRow(rowId, options.signal)) throw dataError(COLLECTION_CONFLICT_CODE, 'Collection forget conflicted with a newer row revision');
            return Object.freeze({ rowId, forgotten: true as const });
        },
        // What came along stays as it was sent.
        watch: () => Object.freeze({ dispose() {} }),
        sharing: Object.freeze({ ...closed.sharing, async get({ ownerAccountId, rowId }, options) {
            const row = await readRow(rowId, options?.signal, ownerAccountId);
            if (!row?.access) throw accountKeyElsewhere();
            return Object.freeze({ rowId, revision: row.revision, value: row.value, ownerAccountId, access: row.access });
        } }),
    };
    const sentCollection = { ...closed, ...sentRows } as PluginAccountCollectionForDefinition<TDefinition>;
    return Object.freeze(continued ? { ...sentCollection, query: continued.query,
        sharing: Object.freeze({ ...sentCollection.sharing, sharedWithMe: continued.sharedWithMe }) } : sentCollection);
}

/**
 * Account KV logical-key semantics live in the Protocol owner so the daemon and
 * the direct Plugin UI client cannot drift. The daemon keeps only the
 * translation into its own `PluginError` vocabulary.
 */
function inAccountKvRowAlgebra<T>(operation: () => T): T {
    try {
        return operation();
    } catch (error) {
        if (error instanceof PluginAccountKvRowError) {
            throw dataError(error.code, error.message);
        }
        throw error;
    }
}

async function inAccountKvRowAlgebraAsync<T>(operation: () => Promise<T>): Promise<T> {
    try {
        return await operation();
    } catch (error) {
        if (error instanceof PluginAccountKvRowError) {
            throw dataError(error.code, error.message);
        }
        throw error;
    }
}

function normalizeAccountKvKey(key: string): string {
    return inAccountKvRowAlgebra(() => normalizePluginAccountKvLogicalKeyV1(key));
}

function createEmptyAccountKvRow(): PluginAccountStorageRowV1 {
    return createEmptyPluginAccountKvRowV1();
}

function cloneAccountKvRow(row: PluginAccountStorageRowV1): PluginAccountStorageRowV1 {
    return clonePluginAccountKvRowV1(row);
}

function accountKvEntryAt(
    row: PluginAccountStorageRowV1,
    key: string,
): PluginAccountStorageEntryV1 | undefined {
    return readPluginAccountKvEntryV1(row, key);
}

function toAccountKvEntry<TValue extends JsonValue = JsonValue>(
    entry: PluginAccountStorageEntryV1,
): AccountKvEntry<TValue> {
    return inAccountKvRowAlgebra(() => projectPluginAccountKvEntryV1<TValue>(entry));
}

function assertAccountKvExpectedVersion(
    row: PluginAccountStorageRowV1,
    key: string,
    expectedVersion: number | 'absent',
): PluginAccountStorageEntryV1 | undefined {
    return inAccountKvRowAlgebra(
        () => assertPluginAccountKvExpectedVersionV1(row, key, expectedVersion),
    );
}

function setAccountKvEntry(
    row: PluginAccountStorageRowV1,
    key: string,
    value: JsonValue,
    previous: PluginAccountStorageEntryV1 | undefined,
): number {
    return inAccountKvRowAlgebra(() => setPluginAccountKvEntryV1(row, key, value, previous));
}

function deleteAccountKvEntry(
    row: PluginAccountStorageRowV1,
    key: string,
    previous: PluginAccountStorageEntryV1,
): number {
    return inAccountKvRowAlgebra(() => deletePluginAccountKvEntryV1(row, key, previous));
}

function parseCollectionError(
    value: unknown,
    kind: 'read' | 'mutation',
    writerRefusal?: PluginError | null,
): PluginError | null {
    const parsed = kind === 'read'
        ? PluginCollectionReadErrorV1Schema.safeParse(value)
        : PluginCollectionMutationErrorV1Schema.safeParse(value);
    if (!parsed.success) return null;
    // A failed claim only explains this mutation once Home confirms there is
    // no matching writer. An existing writer may still admit the operation.
    if (kind === 'mutation' && parsed.data.error === 'collection_writer_contract_unavailable' && writerRefusal) {
        return writerRefusal;
    }
    if (parsed.data.error === 'collection_update_required') {
        return dataError(parsed.data.error, 'Update Happier on this Machine, then try again.');
    }
    const details = parsed.data.error === 'collection_relation_restricted'
        ? normalizeStrictJsonValue({
            dependentCount: parsed.data.dependentCount,
            continuation: parsed.data.continuation,
        })
        : parsed.data.error === 'collection_quota_incompatible'
            ? normalizeStrictJsonValue({
                dimension: parsed.data.dimension,
                effectiveMaximum: parsed.data.effectiveMaximum,
            })
            : undefined;
    return dataError(
        parsed.data.error,
        `Account Collection server rejected the operation: ${parsed.data.error}`,
        false,
        details,
    );
}

/**
 * The daemon's translation of the shared Protocol codec's encode failures into
 * this realm's `PluginError` vocabulary. Missing Account crypto material is an
 * Account-availability fact; the envelope ceiling is a known-no-effect quota
 * refusal. Malformed values and crypto failures remain invalid authored values.
 */
function collectionEncodeFailureError(
    failure: Extract<PluginCollectionLogicalEncodeOutcomeV1, { status: 'failed' }>,
): PluginError {
    switch (failure.reason) {
        case 'value-schema-invalid':
            return dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection value does not satisfy its admitted schema');
        case 'row-identity-invalid':
            return dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection row identity is invalid');
        case 'projection-invalid':
            return dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection server-readable projection is invalid');
        case 'private-payload-invalid':
            return dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection private payload is invalid');
        case 'private-payload-too-large':
            return dataError('collection_quota_incompatible', 'Collection private envelope exceeds its encoded limit', false, {
                dimension: failure.dimension,
                effectiveMaximum: failure.effectiveMaximum,
            });
        case 'encryption-material-unavailable':
            return dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account encryption material is unavailable');
    }
}

/** Every decode failure is a stored-row/protocol fact, never an author mistake. */
function collectionDecodeFailureError(
    reason: PluginCollectionLogicalDecodeFailureReasonV1,
): PluginError {
    switch (reason) {
        case 'content-mode-mismatch':
            return dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection content does not match the current Account encryption mode');
        case 'content-identity-mismatch':
            return dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection row content was sealed for another row');
        case 'projection-mismatch':
            return dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection projection does not match its admitted server-readable fields');
        case 'private-payload-overlaps-projection':
            return dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection private payload overlaps an admitted projection field');
        case 'row-schema-invalid':
            return dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection row does not satisfy its admitted schema');
    }
}

/** A row's own key names its owner, so work without an Account identity can't use one. */
function collectionRowKey(resourceDataKey: Uint8Array | null | undefined, credentials: StoredCredentials): PluginCollectionRowKeyV1 {
    if (!resourceDataKey) return {};
    const ownerAccountId = readAccountIdFromToken(credentials.token);
    if (!ownerAccountId) throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'A shared Collection row requires an authenticated Account identity');
    return { resourceDataKey, ownerAccountId };
}

function splitLogicalPut(input: Readonly<{
    collection: BoundCollection;
    value: PluginAccountCollectionValue<PluginAccountCollectionDefinition>;
    encryptionMode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial | null;
    writePolicy: AdmittedAccountWritePolicy | null;
    randomBytes: (length: number) => Uint8Array;
}> & PluginCollectionRowKeyV1): Pick<Extract<PluginCollectionMutationOperationV1, { kind: 'put' }>, 'kind' | 'rowId' | 'content' | 'projection'> {
    const value = asJsonObject(input.value);
    if (!value) {
        throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection value does not satisfy its admitted schema');
    }
    const rowKey: PluginCollectionRowKeyV1 = input.resourceDataKey ? { resourceDataKey: input.resourceDataKey, ownerAccountId: input.ownerAccountId } : {};
    const encoded = encodePluginCollectionLogicalValueV1({
        contract: input.collection.contract,
        isValidLogicalValue: (candidate) => isValidPluginJsonSchemaValue(
            input.collection.validate,
            candidate,
        ),
        value,
        encryptionMode: input.encryptionMode,
        material: input.material,
        writePolicy: input.writePolicy,
        ...rowKey,
        randomBytes: input.randomBytes,
    });
    if (encoded.status === 'failed') throw collectionEncodeFailureError(encoded);
    return {
        kind: 'put',
        rowId: encoded.rowId,
        content: encoded.content,
        projection: encoded.projection,
    };
}

function parseStoredCollectionValue<TValue extends PluginAccountCollectionValue<PluginAccountCollectionDefinition>>(
    collection: BoundCollection,
    value: PluginCollectionLogicalValueV1,
): TValue | null {
    const parsed = collection.storedValueSchema.safeParse(value);
    if (!parsed.success || !parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) return null;
    // The canonical stored-read parser validates the admitted logical schema.
    return parsed.data as TValue;
}

async function openCollectionResourceDataKeyForWrite(
    collection: BoundCollection,
    envelope: string | null,
    credentials: StoredCredentials,
    refreshOwnCopy: () => Promise<Uint8Array | null>,
): Promise<Uint8Array> {
    try {
        const opened = await openResourceDataKey({ credentials, mode: 'e2ee', dataEncryptionKey: envelope, purpose: 'collection' });
        if (opened.mode === 'e2ee' && admitsPluginCollectionRowResourceKeyV1(collection.contract, true, opened.authoredBy)) return opened.dataKey;
        opened.dataKey?.fill(0);
        throw collectionDecodeFailureError('content-mode-mismatch');
    } catch (error) {
        if (!(error instanceof ResourceDataKeyUnavailableError)) throw error;
        const refreshed = await refreshOwnCopy();
        if (!refreshed) throw error;
        return refreshed;
    }
}

async function mergeLogicalRow<TValue extends PluginAccountCollectionValue<PluginAccountCollectionDefinition>>(input: Readonly<{
    collection: BoundCollection;
    row: PluginCollectionRowV1;
    encryptionMode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial | null;
    reader?: ReturnType<typeof createPluginCollectionLogicalRowReaderV1>;
    keyCopyNotAccountMade?: true;
}> & PluginCollectionRowKeyV1): Promise<PluginCollectionRow<TValue>> {
    const rowKey: PluginCollectionRowKeyV1 = input.resourceDataKey ? { resourceDataKey: input.resourceDataKey, ownerAccountId: input.ownerAccountId } : {};
    const opening = {
        contract: input.collection.contract,
        parseStoredLogicalValue: (value: Readonly<Record<string, JsonValue>>) => parseStoredCollectionValue<TValue>(input.collection, value),
        row: input.row,
        encryptionMode: input.encryptionMode,
        material: input.material,
        ...rowKey,
    };
    const decoded = input.reader
        ? await input.reader.decode<TValue>(opening)
        : decodePluginCollectionLogicalRowV1<TValue>(opening);
    if (decoded.status === 'failed') throw collectionDecodeFailureError(decoded.reason);
    return Object.freeze({
        rowId: decoded.rowId,
        revision: decoded.revision,
        value: decoded.value,
        ...(input.keyCopyNotAccountMade ? { keyCopyNotAccountMade: true as const } : {}),
    });
}

/**
 * The one direct Account Data client. It consumes the already-normalized
 * Collection contribution projection, stamps writer authority itself, and
 * owns the bounded Account-KV snapshot/CAS adapter through its distinct
 * Protocol envelope contract.
 */
type AccountKvObservedRow = Readonly<{ row: PluginAccountStorageRowV1; expectedRevision: number | 'absent' }>;
type AccountKvPendingRead = {
    result: Promise<AccountKvObservedRow>;
    controller: AbortController;
    borrowers: number;
};
type AccountKvReadState = {
    key: string;
    snapshot?: AccountKvObservedRow;
    pending?: AccountKvPendingRead;
};

export function createAccountPluginDataStorageHost(params: Readonly<{
    contracts: readonly NormalizedPluginAccountCollectionContractV1[];
    randomBytes?: (length: number) => Uint8Array;
    retirementSignal?: AbortSignal;
    subscribeChanges?: (
        subscription: PluginAccountCollectionWatchSubscription,
        listener: (hint: PluginAccountCollectionWatchInvalidation) => void,
    ) => () => void;
} & AccountPluginDataStorageHostDependencies>): AccountPluginDataStorageHost {
    // Preserve reader custody on the returned object. Channels owns the row's lifecycle.
    const channelIngressReads = new WeakMap<object, Readonly<{ accountId: string; baseUrl: string; sessionId: string | null }>>();
    const contractsByPluginAndCollection = new Map<string, AdmittedCollection>();
    for (const contract of params.contracts) {
        contractsByPluginAndCollection.set(`${contract.pluginId}\u0000${contract.collectionId}`, {
            contract,
            definitions: new WeakMap(),
        });
    }
    const readCredentials = params.readCredentials ?? readStoredCredentials;
    const http = passHomeScopeRefusals(params.http ?? axios);
    const resolveBaseUrl = params.resolveBaseUrl ?? resolveAccountSettingsHttpBaseUrl;
    const resolveAccountEncryptionCurrentness = params.resolveAccountEncryptionCurrentness
        ?? (async (credentials: StoredCredentials, signal?: AbortSignal) => (
            await fetchAccountEncryptionCurrentness({
                credentials: credentials, token: credentials.token,
                serverBaseUrl: resolveBaseUrl(),
                timeoutMs: 0,
                ...(signal ? { signal } : {}),
            })
        ));
    const isCurrentAccount = params.isCurrentAccount ?? ((credentials: StoredCredentials): boolean => {
        const active = getActiveAccountSettingsSnapshot();
        return Boolean(active && (!active.scopeKey || active.scopeKey === resolveAccountSettingsScopeKey(credentials)));
    });
    const resolveAccountScopeKey = params.resolveAccountScopeKey ?? (() => (
        getActiveAccountSettingsSnapshot()?.scopeKey ?? null
    ));
    const currentAccountScopeKey = (): string | null => {
        try {
            const scopeKey = resolveAccountScopeKey();
            return typeof scopeKey === 'string' && scopeKey.length > 0 ? scopeKey : null;
        } catch {
            return null;
        }
    };
    const randomBytes = params.randomBytes ?? ((length: number) => new Uint8Array(nodeRandomBytes(length)));
    const resolveServerFeaturesSnapshot = params.resolveServerFeaturesSnapshot;
    const subscribeChanges = params.subscribeChanges ?? subscribePluginAccountCollectionWatchInvalidation;
    const resolveReleaseLessDeclaration = params.resolveReleaseLessDeclaration ?? (() => null);
    const writerClaimsByScope: AccountPluginWriterClaims = params.writerClaims ?? new Map();
    const writerClaimKey = (baseUrl: string, scopeKey: string, pluginId: string) => JSON.stringify([baseUrl, scopeKey, pluginId]);

    let kvReadStatesByTransport = new WeakMap<object, Map<string, AccountKvReadState>>();
    if (params.retirementSignal && !params.retirementSignal.aborted) {
        const clearKvReadStates = () => { kvReadStatesByTransport = new WeakMap(); };
        const unsubscribe = subscribeActiveAccountLifetimeChanges(clearKvReadStates);
        params.retirementSignal.addEventListener('abort', () => {
            unsubscribe();
            clearKvReadStates();
        }, { once: true });
    }

    const readKnownCollectionLimits = (): PluginDataCollectionsCapabilities | undefined => {
        try {
            const featureSnapshot = resolveServerFeaturesSnapshot?.();
            return featureSnapshot?.status === 'ready'
                ? featureSnapshot.features.capabilities.pluginDataCollections
                : undefined;
        } catch {
            return undefined;
        }
    };

    const createBoundRequestContext = (
        lifecycle: BoundAccountDataLifecycle,
        requester?: PluginAccountStorageRequester,
    ) => {
        const context = requester?.approvalContext;
        const requesterServerId = context?.serverId ?? undefined;
        const external = requester?.externalActionContext;
        const authorizations = [
            external?.externalActionExecutionAuthorization,
            context?.externalActionExecutionAuthorization,
            context?.callerInputAuthorization,
        ];
        const authorization = authorizations.find(proof => proof !== undefined);
        const transport = authorization
            ? readRequesterAccountActionTransportContext(authorization)
            : requester?.sessionAccount;
        // An API-token root has no Account credential. Its admission projected the
        // requester's content (signed root HTTP plus material): that projection is the
        // only custody here. Without it the person must grant the token content access.
        const tokenRoot = !transport && authorization && 'credentialId' in authorization.binding ? authorization : undefined;
        const tokenHttp = tokenRoot?.requesterHttpProjection;
        const tokenProjection = tokenRoot?.requesterAccountProjection;
        const tokenCustody = tokenRoot && tokenHttp && tokenProjection
            && tokenHttp.accountId === tokenRoot.binding.accountId && tokenProjection.accountId === tokenRoot.binding.accountId
            ? Object.freeze({ http: tokenHttp, projection: tokenProjection, effectActionId: tokenRoot.binding.actionId,
                // An identity handle for this bound context only: it carries no bearer, so
                // a request that missed the signed path is refused by Home.
                credentials: Object.freeze({ token: '', encryption: null }) satisfies StoredCredentials as StoredCredentials })
            : undefined;
        const requesterMaterialUnavailable = () => dataError(REQUESTER_ACCOUNT_MATERIAL_UNAVAILABLE_CODE,
            'Grant this token content access to use Account Data. Content access only works on your own computers.');
        const sessionCaller = Boolean(requester?.agentCaller || context?.sessionActionOrigin
            || authorization?.binding.sessionActionOrigin || (context && isAgentCaller(context)));
        const automation = sessionCaller || external?.authority === 'account_automation'
            || context?.authority === 'account_automation' || requester?.authority === 'account_automation';
        const expectedAccountId = requester?.accountId === undefined
            ? readAdmittedActionRequesterAccountId(context, external?.externalActionExecutionAuthorization)
            : requester.accountId ?? undefined;
        const needsLocalAdmission = expectedAccountId !== undefined || sessionCaller
            || carriesNonLocalRequesterAuthority(context) || external !== undefined;
        const accountBaseUrl = () => transport?.serverHttpBaseUrl ?? tokenHttp?.serverHttpBaseUrl ?? resolveBaseUrl();
        // Requester-bound transports do not own the installed Account's change stream.
        // Leave that stream, retained rows, and declaration claims with its owner.
        const accountScopeKey = () => transport || tokenRoot ? null : currentAccountScopeKey();
        const accountRequestConfig = async (
            credentials: StoredCredentials,
            signal: AbortSignal,
            request: Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>,
        ) => {
            const config = requestConfig(credentials, signal, automation);
            if (!tokenRoot) return config;
            if (!tokenCustody || credentials !== tokenCustody.credentials) throw requesterMaterialUnavailable();
            // The Workbench child signs its own Collection reads. Home checks the
            // original requester's grant for this exact effect under the root.
            const source = tokenRoot.binding.contributedActionId;
            const effectActionId = lifecycle.consumerId === DATABASE_STATEMENT_RUN_ACTION_ID_V1
                && (source === `${ANALYTICS_VIEWS_PLUGIN_ID}/actions/${ANALYTICS_VIEW_ACTION_IDS.read}`
                    || source === `${WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.pluginId}/actions/${WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.localId}`)
                && request.method === 'POST' && request.path === PLUGIN_COLLECTION_GET_HTTP_PATH_V1
                ? lifecycle.consumerId : tokenCustody.effectActionId;
            const headers = await tokenCustody.http.createRequestHeaders({ ...request, effectActionId, signal });
            if (!headers) throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account Data is not admitted for this token request');
            return { ...config, headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...headers,
                'Content-Type': 'application/json' } };
        };
        const transportAccountId = transport ? readAccountIdFromToken(transport.credentials.token) : null;
        const permitsTransportCustody = requester?.accountId !== null && transportAccountId !== null
            && (!expectedAccountId || expectedAccountId === transportAccountId)
            && !external?.externalActionCredential && !context?.externalActionCredential
            && authorizations.every(proof => (
                !proof || (proof.binding.accountId === transportAccountId && 'authentication' in proof.binding
                    && (proof.binding.authentication.kind === 'account' || proof.binding.authentication.kind === 'terminal'))
            ));

        const assertCurrentAccount = async (
            credentials: StoredCredentials,
            operationSignal?: AbortSignal,
        ): Promise<void> => {
            await assertBoundCurrent(lifecycle, operationSignal);
            if (tokenRoot && !tokenCustody) throw requesterMaterialUnavailable();
            let current = false;
            try {
                if (tokenCustody) {
                    current = credentials === tokenCustody.credentials
                        && (!expectedAccountId || expectedAccountId === tokenCustody.projection.accountId)
                        && await tokenCustody.projection.isCurrent();
                } else if (transport) {
                    current = permitsTransportCustody && credentials === transport.credentials
                        && await transport.isCurrent(signalFor(operationSignal));
                } else {
                    const accountId = needsLocalAdmission ? readAccountIdFromToken(credentials.token) : null;
                    const localContext = context ? { ...context, signal: signalFor(operationSignal) } : undefined;
                    current = (!needsLocalAdmission || (!external
                        && (!sessionCaller || expectedAccountId !== undefined)
                        && (!expectedAccountId || expectedAccountId === accountId)
                        && await canUseLocalRuntimeAccount(localContext, accountId, requesterServerId)))
                        && await isCurrentAccount(credentials);
                }
            } catch {
                current = false;
            }
            await assertBoundCurrent(lifecycle, operationSignal);
            if (!current) {
                throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account Data requires current custody for the admitted requester');
            }
        };
        const signalFor = (operationSignal?: AbortSignal): AbortSignal => (
            composeOperationSignal(lifecycle.signal, operationSignal)
        );
        const currentCredentials = async (operationSignal?: AbortSignal): Promise<StoredCredentials> => {
            await assertBoundCurrent(lifecycle, operationSignal);
            if (tokenRoot && !tokenCustody) throw requesterMaterialUnavailable();
            const current = transport ? transport.credentials : tokenCustody ? tokenCustody.credentials : await readCredentials();
            await assertBoundCurrent(lifecycle, operationSignal);
            if (!current) {
                throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account Data requires current Account credentials');
            }
            await assertCurrentAccount(current, operationSignal);
            return current;
        };
        const currentEncryption = async (
            current: StoredCredentials,
            operationSignal?: AbortSignal,
            freshness: 'observed' | 'fresh' = 'fresh',
        ): Promise<Readonly<{
            mode: 'plain' | 'e2ee';
            material: AccountScopedContentCryptoMaterial | null;
            writePolicy: AdmittedAccountWritePolicy;
            revision: number;
            readPredecessorHistory?: (signal?: AbortSignal) => Promise<RecoverySelectedResealHistory | null>;
        }>> => {
            const signal = signalFor(operationSignal);
            try {
                const currentness = await runTracedExternalActionInnerStage('collection.encryption.currentness', async () => {
                    // ApiMachine's authenticated holder owns the subscription.
                    // Borrow only its exact credential/Home identity; absent
                    // holders retain this operation's fresh transport and signal.
                    if (tokenCustody) {
                        const config = await accountRequestConfig(current, signal,
                            { method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_HTTP_PATH });
                        return await waitForObservation(fetchAccountEncryptionCurrentness({ token: current.token,
                            authorizationHeaders: config.headers, serverBaseUrl: accountBaseUrl(), timeoutMs: 0, signal }), signal);
                    }
                    const readInput = {
                        token: current.token, credentials: current, serverBaseUrl: accountBaseUrl(), timeoutMs: 0, signal,
                    };
                    const read = freshness === 'observed' && (transport || !params.resolveAccountEncryptionCurrentness)
                        ? readAccountEncryptionCurrentnessForRead(readInput)
                        : transport
                            ? fetchAccountEncryptionCurrentness(readInput)
                            : resolveAccountEncryptionCurrentness(current, signal);
                    return await waitForObservation(read, signal);
                });
                await assertCurrentAccount(current, operationSignal);
                // This computer's keys can't vouch for a token's Account, so the mode its content access was admitted with does.
                if (tokenCustody && currentness.mode !== tokenCustody.projection.accountEncryptionMode) {
                    throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account encryption does not match what this token was admitted with');
                }
                const writePolicy = admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null });
                if (currentness.mode === 'plain') {
                    return Object.freeze({ mode: 'plain', material: null, writePolicy, revision: currentness.version });
                }
                // Somebody working on another person's computer: their sign-in is here, their encryption key never is.
                if (transport && current.encryption === null) {
                    throw accountKeyElsewhere();
                }
                if (currentness.rotatedContentKeyFingerprint) {
                    // API-token admission currently carries only the predecessor key.
                    if (tokenCustody) throw requesterMaterialUnavailable();
                    const admitted = await resolveCliAccountContentStorageForIdentity({
                        currentness, credentials: current, predecessor: 'read', signal,
                        predecessorHistoryHome: { serverBaseUrl: accountBaseUrl() },
                    }).catch(error => {
                        if (error instanceof Error && 'code' in error && error.code === 'account_storage_currentness_unavailable') {
                            throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Current Account content root is unavailable');
                        }
                        throw error;
                    });
                    await assertCurrentAccount(current, operationSignal);
                    return Object.freeze({ mode: admitted.mode, material: admitted.material, writePolicy,
                        revision: currentness.version, readPredecessorHistory: admitted.readPredecessorHistory });
                }
                let material: AccountScopedCryptoMaterial;
                let contentPublicKeyFingerprint: string;
                try {
                    const snapshot = tokenRoot
                        ? readRequesterAccountEncryptionMaterialSnapshot(tokenRoot)
                        : createCliAccountScopedCryptoMaterialSnapshot(current);
                    if (!snapshot || snapshot.contentPublicKeyFingerprint === null) throw new Error('Account encryption material is unavailable');
                    material = snapshot.material;
                    contentPublicKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                        snapshot.contentPublicKeyFingerprint,
                    );
                } catch {
                    throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account encryption material is unavailable');
                }
                if (
                    currentness.contentKeyFingerprint === null
                    || currentness.contentKeyFingerprint !== contentPublicKeyFingerprint
                ) {
                    throw dataError(
                        ACCOUNT_DATA_UNAVAILABLE_CODE,
                        'Account encryption material does not match current Account state',
                    );
                }
                return Object.freeze({ mode: 'e2ee', material, writePolicy, revision: currentness.version });
            } catch (error) {
                await assertBoundCurrent(lifecycle, operationSignal);
                if (isPluginError(error)) throw error;
                if (isActionExecuteFailure(error)) throw toAccountDataRefusal(error);
                throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account encryption currentness request failed', true);
            }
        };
        const readStoredCollectionHistory = (
            encryption: Awaited<ReturnType<typeof currentEncryption>>,
            credentials: StoredCredentials,
            operationSignal?: AbortSignal,
        ) => {
            const { readPredecessorHistory } = encryption;
            return readPredecessorHistory && (async () => {
                try {
                    return await readPredecessorHistory(signalFor(operationSignal));
                } catch (error) {
                    await assertCurrentAccount(credentials, operationSignal);
                    throw error;
                }
            });
        };
        const post = async (input: Readonly<{
            path: string;
            body: unknown;
            /** Canonical-row mutations settle independently of later currentness. */
            kind?: 'read' | 'mutation';
            credentials: StoredCredentials;
            operationSignal?: AbortSignal;
            parseError: (value: unknown, status: number) => PluginError | null;
            unavailableMessage: string;
            diagnosticClaimAttemptId?: string;
            diagnosticCollectionId?: string;
            encodedBody?: string | null;
            onClaimFormat?: (supportsSharedSchemas: boolean) => void;
            onReadBaseUrl?: (baseUrl: string) => void;
        }>): Promise<unknown> => {
            const signal = signalFor(input.operationSignal);
            const encodedBody = input.encodedBody === undefined
                ? serializeRequestBody(input.body)
                : input.encodedBody;
            if (encodedBody === null) {
                throw dataError(
                    COLLECTION_INVALID_VALUE_CODE,
                    'Collection request cannot be serialized by this runtime',
                );
            }
            await assertCurrentAccount(input.credentials, input.operationSignal);
            try {
                const operation = input.path === PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1 ? 'claim_batch'
                    : input.path === COLLECTION_WRITERS_CLAIM_HTTP_PATH ? 'claim'
                    : input.path === PLUGIN_COLLECTION_GET_HTTP_PATH_V1 ? 'get'
                    : input.path === PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1 ? 'query'
                    : input.path === PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1 ? 'mutation'
                    : input.path === PLUGIN_COLLECTION_FORGET_HTTP_PATH_V1 ? 'forget'
                    : 'candidate';
                const diagnostic: CandidatePreparationDiagnostic & { httpStatus?: number; claimAttemptId?: string; operationId?: string } = {
                    pluginId: lifecycle.pluginId,
                    ...lifecycle.candidatePreparationDiagnostic,
                    ...(lifecycle.consumerId ? { operationId: lifecycle.consumerId } : {}),
                    ...(input.diagnosticCollectionId ? { collectionId: input.diagnosticCollectionId } : {}),
                    ...(input.diagnosticClaimAttemptId ? { claimAttemptId: input.diagnosticClaimAttemptId } : {}),
                };
                const response = await runTracedExternalActionInnerStage(`collection.http.${operation}`, async () => {
                    const config = await accountRequestConfig(input.credentials, signal,
                        { method: 'POST', path: input.path, body: input.body });
                    const publisher = operation === 'claim' || operation === 'claim_batch'
                        ? await createDefaultPluginInstallationPublisherHeader({ method: 'POST', path: input.path, body: input.body })
                        : null;
                    const baseUrl = accountBaseUrl();
                    input.onReadBaseUrl?.(baseUrl);
                    const result = await http.post(
                        `${baseUrl}${input.path}`,
                        encodedBody,
                        publisher ? { ...config, headers: { ...config.headers,
                            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisher } } : config,
                    );
                    diagnostic.httpStatus = result.status;
                    return result;
                }, diagnostic);
                if (input.kind !== 'mutation') {
                    await assertCurrentAccount(input.credentials, input.operationSignal);
                }
                input.onClaimFormat?.(response.headers?.[COLLECTION_WRITER_CLAIM_FORMAT_HEADER]
                    === COLLECTION_WRITER_SHARED_ACTION_SCHEMAS_V1);
                if (response.status >= 200 && response.status < 300) return response.data;
                const rollback = readHomeDomainConfirmedRollbackV1(response.status, response.data);
                if (rollback) {
                    throw dataError(rollback.code, 'The plugin data update timed out and nothing was changed. Try saving again.', true, rollback.details);
                }
                throw input.parseError(response.data, response.status)
                    ?? (input.kind === 'mutation' ? dataError(
                        'plugin_collection_outcome_unknown',
                        'Account Collection mutation may have committed without a valid acknowledgement',
                    ) : dataError(
                        ACCOUNT_DATA_UNAVAILABLE_CODE,
                        input.unavailableMessage,
                        response.status >= 500,
                    ));
            } catch (error) {
                if (input.kind !== 'mutation') await assertBoundCurrent(lifecycle, input.operationSignal);
                if (isPluginError(error)) throw error;
                if (input.kind === 'mutation') {
                    throw dataError('plugin_collection_outcome_unknown', 'Account Collection mutation outcome is unknown');
                }
                throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, `${input.unavailableMessage} failed`, true);
            }
        };
        const claimCollectionWriters = async (
            manifest: CanonicalPluginManifest,
            credentials: StoredCredentials,
            operationSignal?: AbortSignal,
            prepare?: true,
            diagnosticClaimAttemptId?: string,
        ): Promise<unknown> => {
            let supportsSharedSchemas = false;
            const digestClaim = { pluginId: manifest.id, manifestDigestSha256: computePluginManifestDigestV2(manifest) };
            const send = (body: unknown, encodedBody?: string, onClaimFormat?: (supported: boolean) => void) => post({
                path: COLLECTION_WRITERS_CLAIM_HTTP_PATH,
                body,
                ...(encodedBody === undefined ? {} : { encodedBody }),
                ...(onClaimFormat === undefined ? {} : { onClaimFormat }),
                credentials,
                ...(operationSignal ? { operationSignal } : {}),
                parseError: (value, status) => {
                    const refusal = asJsonObject(value as JsonValue);
                    if (!refusal || typeof refusal.error !== 'string') return null;
                    if (refusal.error === 'plugin_collection_contract_conflict' && status !== 409) return null;
                    return parseCandidatePreparationError(value) ?? writerClaimRefusal(refusal.error,
                        typeof refusal.collectionId === 'string' ? refusal.collectionId : undefined);
                },
                unavailableMessage: 'Account Collection writer claim',
                ...(diagnosticClaimAttemptId ? { diagnosticClaimAttemptId } : {}),
            });
            try {
                return await send({ ...digestClaim, ...(prepare ? { prepare } : {}) }, undefined,
                    supported => { supportsSharedSchemas = supported; });
            } catch (error) {
                if (!isPluginError(error) || error.code !== 'plugin_declaration_not_found') throw error;
            }
            // A miss asks for the admitted body once, through the same
            // publisher proof and claim owner as the digest request.
            const fallback = { manifest, ...(prepare ? { prepare } : {}) };
            const expanded = serializeRequestBody(fallback);
            return await send(fallback, expanded === null ? undefined
                : encodeWriterClaimFallback(fallback, expanded, supportsSharedSchemas));
        };
        const prepareCollectionWriterClaim = async (
            manifest: CanonicalPluginManifest,
            credentials: StoredCredentials,
            operationSignal: AbortSignal | undefined,
            triggerKind: CandidatePreparationTriggerKind,
            diagnosticClaimAttemptId?: string,
            promote = false,
        ): Promise<(() => Promise<void>) | undefined> => {
            let preparation;
            try {
                preparation = pluginAvailabilityCollectionWritersClaimActionOutputV1Answer.parse(
                    await claimCollectionWriters(manifest, credentials, operationSignal, true, diagnosticClaimAttemptId),
                );
            } catch (error) {
                if (promote || !isPluginError(error) || error.code !== 'plugin_intent_writable_collections_not_ready') throw error;
                // The prepare route also refuses a first writer. Confirm absence at the same
                // Account authority before treating this as an ordinary first publication.
                const current = snapshotIntentRead(lifecycle.pluginId, PluginAccountAvailabilityIntentReadAnswerV1.parse(await post({
                    path: PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'],
                    body: { pluginId: lifecycle.pluginId, omitDeclarations: true },
                    kind: 'read',
                    credentials,
                    ...(operationSignal ? { operationSignal } : {}),
                    parseError: () => null,
                    unavailableMessage: 'Account Collection writer intent',
                })));
                if (current.intent === null) return;
                throw error;
            }
            if (!preparation.preparation?.length) {
                if (!promote) return;
                throw dataError('plugin_intent_writable_collections_not_ready', 'Collection writer preparation is unavailable');
            }
            const runtime = await params.resolveReleaseLessCollectionMigrations?.(lifecycle.pluginId);
            await assertBoundCurrent(lifecycle, operationSignal);
            if (!runtime) throw dataError('collection_candidate_preparation_invalid', 'Declaring module migration callbacks are unavailable');
            const stages: CollectionMigrationCandidateHandle[] = [];
            const retireStages = async (): Promise<void> => {
                await Promise.all(stages.map(async stage => {
                    try {
                        await stage.retire();
                    } catch (error) {
                        // Exact-stage cleanup remains retryable by the Data lifecycle owner.
                        logger.warnLocalFile('[PLUGIN DATA] Could not retire a Collection candidate stage', {
                            pluginId: lifecycle.pluginId,
                            code: isPluginError(error) ? error.code : ACCOUNT_DATA_UNAVAILABLE_CODE,
                        });
                    }
                }));
            };
            try {
                for (const item of preparation.preparation) {
                    const targetContract = contractsByPluginAndCollection.get(`${lifecycle.pluginId}\u0000${item.binding.target.collectionId}`)?.contract;
                    if (!targetContract) throw dataError('collection_candidate_preparation_contract_mismatch', 'Target Collection is not admitted');
                    const stage = host.createCollectionMigrationCandidate({
                        binding: item.binding,
                        triggerKind,
                        sourceContract: normalizePluginAccountCollectionContractV1({ pluginId: lifecycle.pluginId, contribution: item.source }),
                        targetContract,
                        declarations: manifest.contributes.accountCollections ?? [],
                        runtime,
                        signal: signalFor(operationSignal),
                        isOccurrenceCurrent: lifecycle.isOccurrenceCurrent,
                    });
                    stages.push(stage);
                    await stage.prepare();
                }
                if (!promote) return retireStages;
                await claimCollectionWriters(manifest, credentials, operationSignal, undefined, diagnosticClaimAttemptId);
                return undefined;
            } catch (error) {
                // Publication retries resume with the exact staged revisions. A write during the
                // change removes only its own row's copy, so the other copies stay good for the next
                // attempt. A rejected development occurrence loses its stage when the candidate is discarded.
                const resumable = promote && isPluginError(error) && (error.retryable === true
                    || error.code === 'plugin_intent_writable_collections_not_ready'
                    || error.code === 'collection_candidate_preparation_source_changed');
                if (!resumable) await retireStages();
                throw error;
            }
        };
        /**
         * The release-less Availability claim for a daemon-selected plugin,
         * carrying its admitted manifest. It is best effort: the server's
         * Collection, webhook, and Event admission stay the only authorities,
         * so transient failures remain retryable by the next real operation,
         * without replaying a failed batch on background publication. A
         * quota refusal or contract conflict stays settled for the exact
         * declaration, live Account, occurrence and availability inputs.
         * A confirmed transaction timeout retries only on a later write.
         */
        const ensureWriterClaim = async (
            credentials: StoredCredentials,
            operationSignal: AbortSignal | undefined,
            trigger: 'read' | 'mutation' | 'key-preparation' | 'declaration-publication',
            publication?: DeclarationClaimPublication,
        ): Promise<PluginError | null> => {
            const manifest = resolveReleaseLessDeclaration(lifecycle.pluginId);
            if (!manifest) return null;
            const scopeKey = accountScopeKey();
            if (scopeKey === null) {
                // A requester read can join an installed declaration for the same Account and Home.
                // Its own transport still makes the read. Only the installed Account publishes the claim.
                if (!transport || trigger !== 'read') return null;
                const claim = writerClaimsByScope.get(writerClaimKey(accountBaseUrl(),
                    resolveAccountSettingsScopeKey(credentials), lifecycle.pluginId));
                if (!claim || claim.manifest !== manifest || claim.occurrenceId !== lifecycle.occurrenceId
                    || claim.accountLifetimeToken !== lifecycle.accountLifetimeToken
                    || !claim.result || isPluginError(claim.result)) return null;
                const { result, diagnosticClaimAttemptId } = claim;
                const pending = diagnosticClaimAttemptId
                    ? result.tracedWait ??= runTracedExternalActionInnerStage('collection.writer_claim.wait',
                        () => result.promise, { claimAttemptId: diagnosticClaimAttemptId })
                    : result.promise;
                try {
                    return await waitForObservation(pending, signalFor(operationSignal));
                } catch (error) {
                    await assertBoundCurrent(lifecycle, operationSignal);
                    throw error;
                }
            }
            const key = writerClaimKey(accountBaseUrl(), scopeKey, lifecycle.pluginId);
            const availabilityChangeKey = readPluginAccountAvailabilityChangeKey(scopeKey, lifecycle.pluginId);
            const realDemand = trigger !== 'declaration-publication';
            const triggerKind = realDemand ? 'collection-operation' : trigger;
            const readClaimOutcome = (receipt: AccountPluginWriterClaim) => {
                const { result, diagnosticClaimAttemptId } = receipt;
                if (result === null || isPluginError(result)) return result;
                // Only the startup set publishes in the background. Every other caller waits for
                // this one declaration, so it leaves the batch instead of waiting for the whole set.
                if ((realDemand || !publication) && receipt.manifest === manifest && receipt.occurrenceId === lifecycle.occurrenceId
                    && receipt.accountLifetimeToken === lifecycle.accountLifetimeToken
                    && receipt.availabilityChangeKey === availabilityChangeKey) {
                    result.prioritize?.();
                }
                if (!realDemand || !diagnosticClaimAttemptId) return result.promise;
                // A background publication can already be in flight. Measure the
                // first Collection demand that actually has to wait on this attempt.
                return result.tracedWait ??= runTracedExternalActionInnerStage('collection.writer_claim.wait',
                    () => result.promise, { claimAttemptId: diagnosticClaimAttemptId });
            };
            const isTransientRefusal = (refusal: PluginError | null): boolean => refusal !== null
                && refusal.code !== 'plugin_collection_contract_conflict'
                && !isWriterClaimLayoutRefusal(refusal.code)
                && refusal.code !== COLLECTION_WRITERS_CLAIM_SETTLED_REFUSAL;
            let claim = writerClaimsByScope.get(key);
            // Reload replaces storage hosts and may reparse an unchanged manifest.
            // Successful admission belongs to the declaration and live Account,
            // not the executable occurrence. Refusals keep their recovery inputs.
            while (claim && claim.accountLifetimeToken === lifecycle.accountLifetimeToken
                && (claim.manifest !== manifest || claim.occurrenceId !== lifecycle.occurrenceId)
                && (claim.manifest === manifest
                    || serializeCanonicalPluginManifest(claim.manifest) === serializeCanonicalPluginManifest(manifest))) {
                const retained = claim;
                const outcome = readClaimOutcome(retained);
                if (outcome instanceof Promise) publication?.joinsPending();
                const refusal = outcome instanceof Promise ? await outcome : outcome;
                await assertBoundCurrent(lifecycle, operationSignal);
                claim = writerClaimsByScope.get(key);
                if (claim !== retained) continue;
                if (refusal === null || (!realDemand && isTransientRefusal(refusal))) {
                    claim = { ...retained, result: refusal, manifest, occurrenceId: lifecycle.occurrenceId };
                    writerClaimsByScope.set(key, claim);
                }
                break;
            }
            let availabilityRefused = false;
            while (claim && claim.manifest === manifest
                && claim.occurrenceId === lifecycle.occurrenceId
                && claim.accountLifetimeToken === lifecycle.accountLifetimeToken
                && claim.availabilityChangeKey !== availabilityChangeKey) {
                const outcome = readClaimOutcome(claim);
                if (outcome instanceof Promise) publication?.joinsPending();
                const refusal = outcome instanceof Promise ? await outcome : outcome;
                // A peer may already have published the retry while this caller waited.
                const currentClaim = writerClaimsByScope.get(key);
                if (currentClaim !== claim) {
                    claim = currentClaim;
                    continue;
                }
                availabilityRefused = refusal !== null;
                break;
            }
            // Only a new real Collection demand retries a settled transient
            // failure. A rolled-back promotion waits for a new write. Callers
            // joining an in-flight batch do not replay its failure.
            if (realDemand && claim?.manifest === manifest
                && claim.occurrenceId === lifecycle.occurrenceId
                && claim.accountLifetimeToken === lifecycle.accountLifetimeToken
                && isPluginError(claim.result) && (isTransientRefusal(claim.result)
                    || (trigger === 'mutation' && (claim.result.code === 'database_transaction_timeout'
                        || (claim.result.code === 'collection_quota_incompatible'
                            && claim.storedRowsKey !== readPluginAccountCollectionChangeKey(scopeKey, lifecycle.pluginId)))))) {
                writerClaimsByScope.delete(key);
                claim = undefined;
            }
            if (!claim || claim.manifest !== manifest
                || claim.occurrenceId !== lifecycle.occurrenceId
                || claim.accountLifetimeToken !== lifecycle.accountLifetimeToken
                || availabilityRefused) {
                // The payload belongs to this transport attempt. Admission keeps
                // the declaration identity and result, not a second serialized
                // copy of its complete schema graph for the Account lifetime.
                const digestClaim = { pluginId: manifest.id, manifestDigestSha256: computePluginManifestDigestV2(manifest) };
                // A background publication can start the promise another Action later awaits.
                // This diagnostic-only id joins those records without exposing claim inputs.
                const diagnosticClaimAttemptId = process.env.HAPPIER_WEB_LATENCY_TRACE === '1' ? randomUUID() : undefined;
                traceExternalActionInnerStage('collection.writer_claim.start', {
                    ...(diagnosticClaimAttemptId ? { claimAttemptId: diagnosticClaimAttemptId } : {}),
                    pluginId: lifecycle.pluginId,
                    claimOccurrenceId: lifecycle.occurrenceId,
                    claimProducerPid: process.pid,
                    claimProducerKind: configuration.isDaemonProcess ? 'daemon' : 'cli',
                    collectionPreparationTriggerKind: triggerKind,
                    claimAbsent: claim === undefined,
                    declarationChanged: claim !== undefined && claim.manifest !== manifest,
                    occurrenceChanged: claim !== undefined && claim.occurrenceId !== lifecycle.occurrenceId,
                    accountChanged: claim !== undefined && claim.accountLifetimeToken !== lifecycle.accountLifetimeToken,
                    availabilityChanged: claim !== undefined && claim.availabilityChangeKey !== availabilityChangeKey,
                });
                const result: PendingAccountPluginWriterClaim = { ...(publication ? { prioritize: publication.prioritize } : {}),
                    promise: (async () => {
                    try {
                        if (!await publication?.submit({ digestClaim, manifest })) {
                            await claimCollectionWriters(manifest, credentials, operationSignal, undefined, diagnosticClaimAttemptId);
                        }
                        return;
                    } catch (error) {
                        if (!isPluginError(error)
                            || error.code !== 'plugin_intent_writable_collections_not_ready') throw error;
                    }
                    await prepareCollectionWriterClaim(manifest, credentials, operationSignal, triggerKind, diagnosticClaimAttemptId, true);
                })().then(() => null, (error: unknown) => {
                    // Keep the failed attempt at its declaration owner. A bind or
                    // registry publication is not a recovery action.
                    return isPluginError(error) ? error
                        : dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account Collection writer claim failed', true);
                }).then(outcome => {
                    const current = writerClaimsByScope.get(key);
                    if (current?.result !== result) return outcome;
                    current.result = outcome;
                    const collections = manifest.contributes.accountCollections;
                    if (outcome && isWriterClaimLayoutRefusal(outcome.code) && collections.length > 0) {
                        const quota = PluginCollectionQuotaIncompatibleErrorV1Schema.safeParse({
                            ...asJsonObject(outcome.details ?? null), error: outcome.code,
                        });
                        logger.warnLocalFile('[PLUGIN DATA] Collection writer layout change stalled', {
                            pluginId: lifecycle.pluginId,
                            ...(collections.length === 1 ? { collectionId: collections[0]!.id }
                                : { collectionIds: collections.map(collection => collection.id) }),
                            code: outcome.code,
                            ...(quota.success ? { dimension: quota.data.dimension, effectiveMaximum: quota.data.effectiveMaximum } : {}),
                        });
                    }
                    return outcome;
                }) };
                claim = { manifest, occurrenceId: lifecycle.occurrenceId,
                    accountLifetimeToken: lifecycle.accountLifetimeToken, availabilityChangeKey, result,
                    storedRowsKey: readPluginAccountCollectionChangeKey(scopeKey, lifecycle.pluginId),
                    ...(diagnosticClaimAttemptId ? { diagnosticClaimAttemptId } : {}) };
                writerClaimsByScope.set(key, claim);
            } else if (claim.result !== null && !isPluginError(claim.result)) {
                publication?.joinsPending();
            }
            const outcome = readClaimOutcome(claim);
            const refusal = outcome instanceof Promise ? await outcome : outcome;
            await assertBoundCurrent(lifecycle, operationSignal);
            if (refusal?.code === 'plugin_collection_contract_conflict') throw refusal;
            return refusal;
        };
        const currentWriterClaim = () => {
            const scopeKey = accountScopeKey();
            const claim = scopeKey === null ? undefined
                : writerClaimsByScope.get(writerClaimKey(accountBaseUrl(), scopeKey, lifecycle.pluginId));
            return claim?.accountLifetimeToken === lifecycle.accountLifetimeToken
                && claim.occurrenceId === lifecycle.occurrenceId ? claim : undefined;
        };
        /** While the stored rows keep their old layout, a row this version can't read has this cause. */
        const readLayoutRefusal = (): PluginError | null => {
            const result = currentWriterClaim()?.result;
            return isPluginError(result) && isWriterClaimLayoutRefusal(result.code) ? result : null;
        };
        const captureWriterClaimBeforeDelete = () => {
            const claim = currentWriterClaim();
            return () => {
                if (!claim || currentWriterClaim() !== claim || !isPluginError(claim.result)
                    || claim.result.code !== 'collection_quota_incompatible') return;
                // The committed delete changed the quota input of this exact claim, before its
                // change notice arrives. Keep the reason settled until the next real save consumes it.
                claim.storedRowsKey = null;
            };
        };
        const request = async (input: Readonly<{
            path: string;
            body: unknown;
            kind: 'read' | 'mutation';
            credentials: StoredCredentials;
            operationSignal?: AbortSignal;
            diagnosticCollectionId?: string;
            compatibleDelete?: boolean;
            onReadBaseUrl?: (baseUrl: string) => void;
        }>): Promise<unknown> => {
            let writerRefusal: PluginError | null = null;
            try {
                if (!input.compatibleDelete) {
                    writerRefusal = await ensureWriterClaim(input.credentials, input.operationSignal, input.kind);
                }
            } catch (error) {
                if (input.kind !== 'read' || !isPluginError(error) || error.code !== 'plugin_collection_contract_conflict') throw error;
                // A retained exact ref may still be readable. Data's server
                // resolver, not the writer claim or this adapter, admits it.
                writerRefusal = error;
            }
            return await post({
            path: input.path,
            body: input.body,
            kind: input.kind,
            credentials: input.credentials,
            diagnosticCollectionId: input.diagnosticCollectionId,
            ...(input.onReadBaseUrl ? { onReadBaseUrl: input.onReadBaseUrl } : {}),
            ...(input.operationSignal ? { operationSignal: input.operationSignal } : {}),
                parseError: (value, status) => {
                    const error = parseCollectionError(value, input.kind, writerRefusal);
                    // An Account ahead of this reader admits its claim, so a refused
                    // read beside a conflict is the conflict: updating won't repair it.
                    return writerRefusal?.code === 'plugin_collection_contract_conflict'
                        && ((status === 404 && error?.code === 'collection_unavailable')
                            || error?.code === 'collection_update_required')
                        ? writerRefusal : error;
                },
                unavailableMessage: 'Account Collection transport is unavailable',
            });
        };
        const createSharingClient = async <TValue extends PluginAccountCollectionValue<PluginAccountCollectionDefinition>>(
            collection: BoundCollection, operationSignal?: AbortSignal, writerDemand?: 'key-preparation' | 'mutation',
        ) => {
            const credentials = await currentCredentials(operationSignal);
            const encryption = await currentEncryption(credentials, operationSignal);
            const accountId = readAccountIdFromToken(credentials.token);
            if (!accountId) throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Collection sharing requires an authenticated Account identity');
            const writerRefusal = writerDemand ? await ensureWriterClaim(credentials, operationSignal, writerDemand) : null;
            return createPluginCollectionSharingClientV1<TValue>({
                accountId,
                accountMode: encryption.mode,
                readHomeId: async () => readServerIdentityIdFromFeaturesSnapshot(await fetchServerFeaturesSnapshot({
                    serverUrl: accountBaseUrl(), signal: operationSignal,
                })),
                contract: collection.contract,
                isValidLogicalValue: (value): value is TValue => isValidPluginJsonSchemaValue(collection.validate, value),
                parseStoredLogicalValue: value => parseStoredCollectionValue<TValue>(collection, value),
                requireCurrent: () => assertCurrentAccount(credentials, operationSignal),
                isTypedError: isPluginError,
                openShareRecord: async () => encryption.mode === 'plain' ? { mode: 'plain' }
                    : await openItemShareRecordForPress({ credentials, serverBaseUrl: accountBaseUrl(), signal: operationSignal }, 'collection'),
                request: async (path, body, options) => ({ status: 200, body: await post({
                    path, body, kind: options.kind, credentials, operationSignal,
                    diagnosticCollectionId: collection.contract.collectionId,
                    parseError: value => {
                        const collectionError = parseCollectionError(value, options.kind, writerRefusal);
                        const parsed = PluginCollectionSharingErrorV1Schema.safeParse(value);
                        if (!parsed.success) return collectionError;
                        if (collectionError) {
                            return new PluginError({ ...collectionError.data,
                                details: { ...asJsonObject(collectionError.data.details ?? null), outcome: 'refused' } });
                        }
                        return dataError(parsed.data.error, 'Collection sharing request was refused', false,
                            { ...parsed.data, outcome: 'refused' });
                    },
                    unavailableMessage: 'Collection sharing transport is unavailable',
                }) }),
                crypto: {
                    accountMaterial: encryption.material,
                    readPredecessorHistory: readStoredCollectionHistory(encryption, credentials, operationSignal),
                    readWritePolicy: async () => encryption.writePolicy,
                    randomBytes,
                    sealOwnDataKey: key => {
                        if (!credentials.encryption) throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account content encryption is unavailable');
                        return sealOwnResourceDataKey(credentials.encryption, 'collection', key);
                    },
                    readOwnXWingPublicKey: () => readOwnAccountXWingPublicKey(credentials),
                    openKey: async (encryptedDataKey, history) => {
                        const opened = await openResourceDataKey({ credentials, mode: 'e2ee', dataEncryptionKey: encryptedDataKey,
                            purpose: 'collection', history });
                        return opened.mode === 'e2ee' ? opened : null;
                    },
                },
                // The code alone: a page shows its plugin's text for it.
                createError: (code, outcome) => new PluginError({ code: outcome === 'uncertain' ? 'plugin_collection_outcome_unknown' : code,
                    ...(outcome === 'failed' ? { retryable: true } : {}) }),
            });
        };
        const sent = readRequestPluginData(authorization, context?.requesterSessionBootstrap).find(data => data.pluginId === lifecycle.pluginId);
        const approved = requester?.approvedCollections;
        const collectionApproval = approved?.collections.find(data => data.pluginId === lifecycle.pluginId);
        return Object.freeze({
            accountBaseUrl,
            accountScopeKey,
            permitsTransportCustody: Boolean(transport && permitsTransportCustody),
            accountRequestConfig,
            automation,
            needsLocalAdmission,
            assertCurrentAccount,
            signalFor,
            currentCredentials,
            currentEncryption,
            readStoredCollectionHistory,
            ensureWriterClaim,
            captureWriterClaimBeforeDelete,
            readLayoutRefusal,
            prepareCollectionWriterClaim,
            createSharingClient,
            post,
            request,
            collectionApproval,
            approvedCollectionQuery: approved?.query,
            continueRequestPluginCollection: readRequestPluginCollectionQuery(authorization, context?.requesterSessionBootstrap),
            queryCollections: sent?.queries,
            sentPluginData: sent?.queries && (authorization?.binding.accountEncryptionMode
                ?? context?.requesterSessionBootstrap?.accountEncryptionMode) === 'plain' ? undefined : sent,
        });
    };

    const publishDeclaration = async (binding: StorageBinding, publication?: DeclarationClaimPublication): Promise<void> => {
        if (binding.signal.aborted || currentAccountScopeKey() === null
            || resolveReleaseLessDeclaration(binding.pluginId) === null) return;
        const lifecycle: BoundAccountDataLifecycle = {
            pluginId: binding.pluginId,
            occurrenceId: binding.occurrenceId,
            signal: binding.signal,
            isOccurrenceCurrent: binding.isOccurrenceCurrent,
            accountLifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
        };
        const context = createBoundRequestContext(lifecycle);
        const credentials = await context.currentCredentials();
        await context.ensureWriterClaim(credentials, undefined, 'declaration-publication', publication && {
            ...publication,
            async submit(input) {
                await context.assertCurrentAccount(credentials);
                return publication.submit(input);
            },
        });
    };

    const host: AccountPluginDataStorageHost = Object.freeze({
        isOwnChannelIngressCollectionRow(row: object, accountId: string, baseUrl: string, sessionId?: string) {
            const read = channelIngressReads.get(row);
            return read?.accountId === accountId && read.baseUrl === baseUrl && read.sessionId === (sessionId ?? null);
        },
        readWriterClaimDiagnostics(pluginIds, isOccurrenceCurrent) {
            const scopeKey = currentAccountScopeKey();
            if (scopeKey === null || params.retirementSignal?.aborted) return {};
            const baseUrl = resolveBaseUrl();
            const accountLifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
            const diagnostics: Record<string, readonly PluginCompatibilityDiagnostic[]> = {};
            for (const pluginId of pluginIds) {
                const claim = writerClaimsByScope.get(writerClaimKey(baseUrl, scopeKey, pluginId));
                if (!claim || claim.accountLifetimeToken !== accountLifetimeToken
                    || claim.manifest !== resolveReleaseLessDeclaration(pluginId)
                    || !isOccurrenceCurrent(pluginId, claim.occurrenceId)
                    || claim.availabilityChangeKey !== readPluginAccountAvailabilityChangeKey(scopeKey, pluginId)
                    || !isPluginError(claim.result) || !isWriterClaimLayoutRefusal(claim.result.code)) continue;
                const code = claim.result.code;
                const quota = PluginCollectionQuotaIncompatibleErrorV1Schema.safeParse({
                    ...asJsonObject(claim.result.details ?? null), error: code,
                });
                diagnostics[pluginId] = [{
                    code,
                    stage: 'recovery',
                    message: claim.result.message,
                    ...(quota.success ? { details: { dimension: quota.data.dimension, effectiveMaximum: quota.data.effectiveMaximum } } : {}),
                }];
            }
            return diagnostics;
        },
        async readCollectionPresence(requestInput, binding) {
            const request = PluginCollectionPresenceRequestV1Schema.parse(requestInput);
            const lifecycle: BoundAccountDataLifecycle = { ...binding,
                accountLifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() };
            const context = createBoundRequestContext(lifecycle);
            const credentials = await context.currentCredentials();
            const result = PluginCollectionPresenceResultV1Schema.parse(await context.post({
                path: PLUGIN_COLLECTION_PRESENCE_HTTP_PATH_V1, body: request, kind: 'read', credentials,
                parseError: () => null, unavailableMessage: 'Account Collection presence is unavailable',
            }));
            // Missing or foreign identities cannot be interpreted as empty.
            const expected = new Set(request.collections.map(({ pluginId, collectionId }) => `${pluginId}\u0000${collectionId}`));
            if (result.collections.length !== expected.size || result.collections.some(({ pluginId, collectionId }) =>
                !expected.delete(`${pluginId}\u0000${collectionId}`)) || expected.size > 0) {
                throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Account Collection presence response is incomplete');
            }
            await context.assertCurrentAccount(credentials);
            const accountScopeKey = currentAccountScopeKey();
            if (!accountScopeKey) throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account Collection presence lost its Account');
            return Object.freeze({ ...result, accountScopeKey });
        },
        claimReleaseLessDeclaration: publishDeclaration,
        async prepareReleaseLessCollectionMigration(binding) {
            const manifest = resolveReleaseLessDeclaration(binding.pluginId);
            if (binding.signal.aborted || currentAccountScopeKey() === null
                || !manifest?.contributes.accountCollections.some(collection => collection.migrations.length > 0)) return;
            const context = createBoundRequestContext({
                ...binding, accountLifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
            });
            return await context.prepareCollectionWriterClaim(
                manifest, await context.currentCredentials(), undefined, 'explicit-candidate',
            );
        },
        async claimReleaseLessDeclarations(bindings, census, publication) {
            const first = bindings[0];
            if (!first || currentAccountScopeKey() === null) {
                publication?.onPrepared();
                return [];
            }
            const accountLifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
            const lifetimeSignal = params.retirementSignal ?? AbortSignal.any([]);
            const context = createBoundRequestContext({
                pluginId: first.pluginId, signal: lifetimeSignal, isOccurrenceCurrent: () => !lifetimeSignal.aborted,
                accountLifetimeToken,
            });
            type Claim = Readonly<{
                digestClaim: DigestClaim;
                manifest: CanonicalPluginManifest;
                respond: PromiseWithResolvers<boolean>;
                isPrioritized(): boolean;
            }>;
            // Each exact claim still owns its pending result. It either submits
            // fresh work here or settles by joining an already-pending claim.
            const slots = bindings.map(binding => {
                const ready = Promise.withResolvers<Claim | null>();
                let joined = false;
                let prioritized = false;
                const respond = Promise.withResolvers<boolean>();
                const result = publishDeclaration(binding, {
                    submit(input) {
                        if (joined || prioritized) return Promise.resolve(false);
                        ready.resolve({ ...input, respond, isPrioritized: () => prioritized });
                        return respond.promise;
                    },
                    prioritize() {
                        prioritized = true;
                        ready.resolve(null);
                        // Let the same receipt use its single-claim path. A batch
                        // already on the wire may rejoin it but cannot settle it again.
                        respond.resolve(false);
                    },
                    // Release assembly before awaiting another batch's exact claim.
                    joinsPending() {
                        joined = true;
                        ready.resolve(null);
                    },
                }).finally(() => ready.resolve(null));
                return { ready: ready.promise, result };
            });
            const results = Promise.allSettled(slots.map(slot => slot.result));
            const claims = (await Promise.all(slots.map(slot => slot.ready))).filter(claim => claim !== null);
            publication?.onPrepared();
            if (claims.length === 0) return results;
            try {
                if (publication) await waitForObservation(publication.transportReady, lifetimeSignal);
                const credentials = await context.currentCredentials();
                const send = async (
                    items: readonly PluginAvailabilityCollectionWritersClaimActionInputV1[],
                    encodedBody: string,
                ) => {
                    let supportsSharedSchemas = false;
                    const output = collectionWriterClaimBatchAnswer.parse(await context.post({
                        path: PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
                        credentials,
                        body: { claims: items },
                        encodedBody,
                        onClaimFormat: supported => { supportsSharedSchemas = supported; },
                        unavailableMessage: 'Account Collection writer publication',
                        parseError: value => {
                            const error = asJsonObject(value as JsonValue);
                            return typeof error?.error === 'string'
                                ? dataError(error.error, 'Account Collection writer publication was refused') : null;
                        },
                    }));
                    const expected = new Set(items.map(item => 'manifest' in item ? item.manifest.id : item.pluginId));
                    const byPluginId = new Map(output.results.map(result => [result.pluginId, result]));
                    if (output.results.length !== expected.size || byPluginId.size !== expected.size
                        || [...expected].some(pluginId => !byPluginId.has(pluginId))) {
                        throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Account Collection writer publication is incomplete');
                    }
                    return { byPluginId, supportsSharedSchemas };
                };
                type Outcome = ReturnType<typeof PluginAvailabilityCollectionWritersClaimBatchOutputV1Schema.parse>['results'][number];
                const settle = (claim: Claim, outcome: Outcome | undefined) => {
                    if (outcome && 'error' in outcome) {
                        claim.respond.reject(writerClaimRefusal(outcome.error, outcome.collectionId, outcome.retryable));
                    } else {
                        claim.respond.resolve(true);
                    }
                };
                const sameAccountReads = census?.accountScopeKey === resolveAccountSettingsScopeKey(credentials)
                    && census.serverUrl.replace(/\/+$/, '') === resolveBaseUrl().replace(/\/+$/, '') ? census.reads : undefined;
                const currentInstallation = sameAccountReads && claims.some(({ digestClaim }) =>
                    sameAccountReads.get(digestClaim.pluginId)?.machineDeclarations?.length)
                    ? await readCurrentMachineInstallation() : null;
                await context.assertCurrentAccount(credentials);

                const toPublish: Claim[] = [];
                for (const claim of claims) {
                    if (claim.isPrioritized()) continue;
                    const { digestClaim: { pluginId, manifestDigestSha256 }, manifest } = claim;
                    const read = sameAccountReads?.get(pluginId);
                    const declaresDigest = (entry: { declarationDigestSha256: string }) =>
                        entry.declarationDigestSha256 === manifestDigestSha256;
                    const holders = read?.machineDeclarations?.filter(entry => declaresDigest(entry.declaration)) ?? [];
                    const intent = read?.intent;
                    if (currentInstallation && intent?.enabled && intent.desiredVersion === null
                        && holders.some(entry => entry.machineId === currentInstallation.machineId
                            && entry.machineInstallationId === currentInstallation.identity.installationId)
                        && (manifest.contributes.accountCollections ?? []).every(contribution => {
                            const local = contractsByPluginAndCollection.get(`${pluginId}\u0000${contribution.id}`)?.contract;
                            return local?.schemaVersion === contribution.schemaVersion
                                && intent.writableCollections.some(ref => collectionContractMatchesRef(local, ref));
                        })) {
                        // Settle the existing exact-claim receipt from the admitted
                        // Home observation so the next Collection demand also reuses it.
                        settle(claim, undefined);
                        continue;
                    }
                    toPublish.push(claim);
                }
                type QueuedClaim = Readonly<{
                    claim: Claim;
                    input: PluginAvailabilityCollectionWritersClaimActionInputV1;
                    encoded: string;
                }>;
                const sendChunks = async (
                    queued: readonly (Claim & { supportsSharedSchemas?: boolean })[],
                    includeManifest: boolean,
                ) => {
                    const misses: (Claim & { supportsSharedSchemas: boolean })[] = [];
                    let chunk: QueuedClaim[] = [];
                    let bytes = CLAIM_BATCH_ENVELOPE_BYTES;
                    const flush = async () => {
                        const items = chunk.filter(({ claim }) => !claim.isPrioritized());
                        chunk = [];
                        bytes = CLAIM_BATCH_ENVELOPE_BYTES;
                        if (items.length === 0) return;
                        const { byPluginId, supportsSharedSchemas } = await send(items.map(({ input }) => input),
                            CLAIM_BATCH_BODY_PREFIX + items.map(({ encoded }) => encoded).join(',') + CLAIM_BATCH_BODY_SUFFIX);
                        for (const { claim, input } of items) {
                            if (claim.isPrioritized()) continue;
                            const outcome = byPluginId.get(claim.digestClaim.pluginId);
                            if (outcome && 'error' in outcome && outcome.error === 'plugin_declaration_not_found'
                                && !('manifest' in input)) {
                                misses.push({ ...claim, supportsSharedSchemas });
                            } else {
                                settle(claim, outcome);
                            }
                        }
                    };
                    for (const claim of queued) {
                        if (claim.isPrioritized()) continue;
                        const input = includeManifest ? { manifest: claim.manifest } : claim.digestClaim;
                        const encoded = serializeRequestBody(input);
                        if (encoded === null) {
                            throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection request cannot be serialized by this runtime');
                        }
                        const inputBytes = Buffer.byteLength(encoded);
                        if (chunk.length > 0 && bytes + 1 + inputBytes > BACKGROUND_CLAIM_BATCH_TARGET_BYTES) {
                            await flush();
                        }
                        if (claim.isPrioritized()) continue;
                        // An individual valid declaration is indivisible under
                        // this protocol. Preserve its receipt in its own request.
                        bytes += inputBytes + (chunk.length > 0 ? 1 : 0);
                        chunk.push({ claim, input, encoded: 'manifest' in input
                            ? encodeWriterClaimFallback(input, encoded, claim.supportsSharedSchemas === true) : encoded });
                    }
                    await flush();
                    return misses;
                };
                // The startup census can settle an exact receipt, but only Home
                // can say whether it holds this digest when the claim arrives.
                const misses = await sendChunks(toPublish, false);
                if (misses.length > 0) await sendChunks(misses, true);
            } catch (error) {
                for (const { respond } of claims) respond.reject(error);
            }
            return results;
        },
        async retireCollectionMigrationCandidate(input): Promise<void> {
            let binding: PluginCollectionCandidatePreparationBindingV1;
            try {
                binding = PluginCollectionCandidatePreparationBindingV1Schema.parse(input.binding);
            } catch {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate retirement binding is invalid',
                );
            }

            const lifecycle: BoundAccountDataLifecycle = {
                pluginId: binding.target.pluginId,
                signal: input.signal,
                isOccurrenceCurrent: input.isCurrent,
                accountLifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
            };
            const requestContext = createBoundRequestContext(lifecycle);
            const credentials = await requestContext.currentCredentials();
            let requestBody: ReturnType<typeof PluginCollectionCandidatePreparationRetireRequestV1Schema.parse>;
            try {
                requestBody = PluginCollectionCandidatePreparationRetireRequestV1Schema.parse({ binding });
            } catch {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate retirement request is invalid',
                );
            }
            const response = await requestContext.post({
                path: PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1,
                body: requestBody,
                kind: 'mutation',
                credentials,
                parseError: parseCandidatePreparationError,
                unavailableMessage: 'Collection candidate retirement is unavailable',
            });
            const parsed = PluginCollectionCandidatePreparationRetireResultV1Schema.safeParse(response);
            if (!parsed.success) {
                throw dataError(
                    COLLECTION_PROTOCOL_INVALID_CODE,
                    'Collection candidate retirement response is invalid',
                );
            }
        },
        createCollectionMigrationCandidate(input): CollectionMigrationCandidateHandle {
            let binding: PluginCollectionCandidatePreparationBindingV1;
            try {
                binding = PluginCollectionCandidatePreparationBindingV1Schema.parse(input.binding);
            } catch {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate preparation binding is invalid',
                );
            }

            const admittedTargetContract = contractsByPluginAndCollection.get(
                `${binding.target.pluginId}\u0000${binding.target.collectionId}`,
            )?.contract;
            if (
                !collectionContractMatchesRef(input.sourceContract, binding.source)
                || !collectionContractMatchesRef(input.targetContract, binding.target)
                || !admittedTargetContract
                || !collectionContractMatchesRef(admittedTargetContract, binding.target)
                || admittedTargetContract.contractDigest !== input.targetContract.contractDigest
            ) {
                throw dataError(
                    'collection_candidate_preparation_contract_mismatch',
                    'Collection candidate contracts do not match their exact binding',
                );
            }
            const sourceContract = input.sourceContract;
            const targetContract = input.targetContract;

            const targetDeclarations = input.declarations.filter((declaration) => (
                declaration.id === binding.target.collectionId
            ));
            if (targetDeclarations.length !== 1) {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate target declaration is not unique',
                );
            }
            const parsedTargetDeclaration = PluginAccountCollectionContributionV1Schema.safeParse(targetDeclarations[0]);
            if (!parsedTargetDeclaration.success) {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate target declaration is invalid',
                );
            }
            let declaredTargetContract: NormalizedPluginAccountCollectionContractV1;
            try {
                declaredTargetContract = normalizePluginAccountCollectionContractV1({
                    pluginId: binding.target.pluginId,
                    contribution: parsedTargetDeclaration.data,
                });
            } catch {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate target declaration could not be normalized',
                );
            }
            if (
                !collectionContractMatchesRef(declaredTargetContract, binding.target)
                || declaredTargetContract.contractDigest !== targetContract.contractDigest
            ) {
                throw dataError(
                    'collection_candidate_preparation_contract_mismatch',
                    'Collection candidate target declaration does not match its admitted contract',
                );
            }

            let runtime: PluginAccountCollectionMigrationRuntimeProjection;
            try {
                runtime = normalizePluginAccountCollectionMigrationRuntimeProjection(
                    input.runtime,
                    input.declarations,
                );
            } catch {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate migration callbacks do not match the target declarations',
                );
            }
            const targetMigrations = runtime[binding.target.collectionId];
            if (!targetMigrations) {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate target migration callbacks are unavailable',
                );
            }

            let sourceValidate: ReturnType<typeof compilePluginJsonSchema>;
            let targetValidate: ReturnType<typeof compilePluginJsonSchema>;
            try {
                sourceValidate = compilePluginJsonSchema(sourceContract.schema);
                targetValidate = compilePluginJsonSchema(targetContract.schema);
            } catch {
                throw dataError(
                    'collection_candidate_preparation_invalid',
                    'Collection candidate contract schema is invalid',
                );
            }
            const source: BoundCollection = Object.freeze({ contract: sourceContract, validate: sourceValidate,
                storedValueSchema: createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(sourceContract.schema)) });
            const target: BoundCollection = Object.freeze({ contract: targetContract, validate: targetValidate,
                storedValueSchema: createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(targetContract.schema)) });
            const abort = new AbortController();
            const lifecycle: BoundAccountDataLifecycle = {
                pluginId: binding.target.pluginId,
                signal: composeOperationSignal(input.signal, abort.signal),
                isOccurrenceCurrent: input.isOccurrenceCurrent,
                accountLifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
                candidatePreparationDiagnostic: {
                    pluginId: binding.target.pluginId,
                    collectionId: binding.target.collectionId,
                    collectionPreparationTriggerKind: input.triggerKind ?? 'explicit-candidate',
                },
            };
            const requestContext = createBoundRequestContext(lifecycle);
            // This is deliberately not a general Account request port. It is
            // captured only after ordinary current-Account admission, closes
            // over one exact retire request, and is released on its one use
            // so an A→B transition can clean A stages without issuing B work.
            let postExactRetire: (() => Promise<void>) | null = null;
            const captureExactRetire = (credentials: StoredCredentials): void => {
                if (postExactRetire) return;
                let encodedBody: string | null;
                let baseUrl: string;
                try {
                    encodedBody = serializeRequestBody(
                        PluginCollectionCandidatePreparationRetireRequestV1Schema.parse({ binding }),
                    );
                    baseUrl = resolveBaseUrl();
                } catch {
                    throw dataError(
                        'collection_candidate_preparation_invalid',
                        'Collection candidate retirement authority could not be captured',
                    );
                }
                if (encodedBody === null) {
                    throw dataError(
                        'collection_candidate_preparation_invalid',
                        'Collection candidate retirement request cannot be serialized by this runtime',
                    );
                }
                const retireBody = encodedBody;
                let retainedCredentials: StoredCredentials | null = credentials;
                let retainedBaseUrl: string | null = baseUrl;
                postExactRetire = async (): Promise<void> => {
                    try {
                        const exactCredentials = retainedCredentials;
                        const exactBaseUrl = retainedBaseUrl;
                        if (!exactCredentials || !exactBaseUrl) {
                            throw dataError(
                                'collection_candidate_preparation_invalid',
                                'Collection candidate retirement authority was already released',
                            );
                        }
                        const response = await http.post(
                            `${exactBaseUrl}${PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1}`,
                            retireBody,
                            requestConfig(exactCredentials, new AbortController().signal),
                        );
                        if (response.status < 200 || response.status >= 300) {
                            throw parseCandidatePreparationError(response.data)
                                ?? dataError(
                                    ACCOUNT_DATA_UNAVAILABLE_CODE,
                                    'Collection candidate retirement is unavailable',
                                    response.status >= 500,
                                );
                        }
                        const parsed = PluginCollectionCandidatePreparationRetireResultV1Schema.safeParse(response.data);
                        if (!parsed.success) {
                            throw dataError(
                                COLLECTION_PROTOCOL_INVALID_CODE,
                                'Collection candidate retirement response is invalid',
                            );
                        }
                    } catch (error) {
                        if (isPluginError(error)) throw error;
                        throw dataError(
                            ACCOUNT_DATA_UNAVAILABLE_CODE,
                            'Collection candidate retirement request failed',
                            true,
                        );
                    } finally {
                        retainedCredentials = null;
                        retainedBaseUrl = null;
                    }
                };
            };

            const prepareCandidate = async (): Promise<void> => {
                let chain: typeof targetMigrations | undefined;
                let cursor: string | undefined;
                for (;;) {
                    await assertBoundCurrent(lifecycle);
                    const credentials = await requestContext.currentCredentials();
                    captureExactRetire(credentials);
                    let requestBody: ReturnType<typeof PluginCollectionCandidatePreparationSourcePageRequestV1Schema.parse>;
                    try {
                        requestBody = PluginCollectionCandidatePreparationSourcePageRequestV1Schema.parse({
                            binding,
                            ...(cursor === undefined ? {} : { cursor }),
                            limit: 50,
                        });
                    } catch {
                        throw dataError(
                            'collection_candidate_preparation_invalid',
                            'Collection candidate source page request is invalid',
                        );
                    }
                    const response = await requestContext.post({
                        path: PLUGIN_COLLECTION_CANDIDATE_PREPARATION_SOURCE_PAGE_HTTP_PATH_V1,
                        body: requestBody,
                        credentials,
                        parseError: parseCandidatePreparationError,
                        unavailableMessage: 'Collection candidate source page is unavailable',
                    });
                    const parsed = PluginCollectionCandidatePreparationSourcePageResultV1Schema.safeParse(response);
                    if (!parsed.success) {
                        throw dataError(
                            COLLECTION_PROTOCOL_INVALID_CODE,
                            'Collection candidate source page response is invalid',
                        );
                    }
                    const sourceRows = parsed.data.rows.filter(row => !row.alreadyStaged);
                    if (sourceRows.length === 0) {
                        cursor = parsed.data.nextCursor;
                        if (cursor === undefined) return;
                        continue;
                    }
                    if (chain === undefined) {
                        const declarations = resolvePluginCollectionMigrationChainV1({
                            sourceSchemaVersion: source.contract.schemaVersion,
                            targetSchemaVersion: target.contract.schemaVersion,
                            readableSchemaVersions: target.contract.readableSchemaVersions,
                            migrations: target.contract.migrations,
                        });
                        if (declarations === null || targetMigrations.length !== target.contract.migrations.length) {
                            throw dataError(
                                COLLECTION_INVALID_VALUE_CODE,
                                'Collection candidate migration callbacks do not match the exact source-to-target chain',
                            );
                        }
                        chain = targetMigrations.slice(targetMigrations.length - declarations.length);
                    }
                    // One authenticated page is one read admission. The final
                    // stage has its own fresh mode/key admission after callbacks.
                    const sourceEncryption = await requestContext.currentEncryption(credentials, undefined, 'observed');
                    const migratedRows: Array<Readonly<{
                        rowId: string;
                        revision: number;
                        value: PluginAccountCollectionValue<PluginAccountCollectionDefinition>;
                        resourceDataKey?: Uint8Array;
                    }>> = [];
                    const readHistory = requestContext.readStoredCollectionHistory(sourceEncryption, credentials);
                    const reader = readHistory && createPluginCollectionLogicalRowReaderV1(readHistory);
                    try {
                        for (const sourceRow of sourceRows) {
                            await assertBoundCurrent(lifecycle);
                            const resourceDataKey = sourceRow.content.t === 'encrypted' && sourceRow.content.k === 'collection'
                                ? await openCollectionResourceDataKeyForWrite(source, sourceRow.encryptedDataKey ?? null, credentials,
                                    async () => (await requestContext.createSharingClient(source)).openOwnKeyForWrite(sourceRow.rowId))
                                : undefined;
                            const logical = await mergeLogicalRow<PluginAccountCollectionValue<PluginAccountCollectionDefinition>>({
                                collection: source,
                                row: sourceRow,
                                encryptionMode: sourceEncryption.mode,
                                material: sourceEncryption.material,
                                ...collectionRowKey(resourceDataKey, credentials),
                                reader,
                            });
                            await requestContext.assertCurrentAccount(credentials);
                            let targetValue = logical.value;
                            for (const migration of chain) {
                                await assertBoundCurrent(lifecycle);
                                try {
                                    targetValue = await migration.migrate(targetValue, Object.freeze({ currentRevision: sourceRow.revision }));
                                } catch (error) {
                                    await assertBoundCurrent(lifecycle);
                                    if (isPluginError(error)) throw error;
                                    throw dataError(
                                        COLLECTION_INVALID_VALUE_CODE,
                                        'Collection candidate migration rejected the retained row',
                                    );
                                }
                                await assertBoundCurrent(lifecycle);
                            }

                            migratedRows.push({ rowId: sourceRow.rowId, revision: sourceRow.revision, value: targetValue, resourceDataKey });
                        }
                    } finally {
                        reader?.dispose();
                    }
                    if (migratedRows.length > 0) {
                        const targetCredentials = await requestContext.currentCredentials();
                        // A mode/key commit can precede its socket publication.
                        // Seal the complete page only after every async callback
                        // settles, so earlier rows cannot carry an older mode.
                        const targetEncryption = await requestContext.currentEncryption(targetCredentials);
                        const stageItems: CandidatePreparationStageItem[] = migratedRows.map(row => {
                            const targetOperation = splitLogicalPut({
                                collection: target,
                                value: row.value,
                                encryptionMode: targetEncryption.mode,
                                material: targetEncryption.material,
                                writePolicy: targetEncryption.writePolicy,
                                ...collectionRowKey(row.resourceDataKey, targetCredentials),
                                randomBytes,
                            });
                            if (targetOperation.rowId !== row.rowId) {
                                throw dataError(
                                    'collection_candidate_preparation_invalid',
                                    'Collection candidate migration changed a row identity',
                                );
                            }
                            return {
                                source: { rowId: row.rowId, revision: row.revision },
                                target: { content: targetOperation.content, projection: targetOperation.projection },
                            };
                        });
                        await assertBoundCurrent(lifecycle);
                        let stageRequests: readonly CandidatePreparationStageRequest[];
                        try {
                            const collectionLimits = readKnownCollectionLimits();
                            stageRequests = collectionLimits
                                ? splitPluginCollectionCandidatePreparationStageRequestsForKnownLimitsV1({
                                    binding,
                                    items: stageItems,
                                    limits: collectionLimits,
                                })
                                : [PluginCollectionCandidatePreparationStageRequestV1Schema.parse({
                                    binding,
                                    items: stageItems,
                                })];
                        } catch {
                            throw dataError(
                                'collection_candidate_preparation_invalid',
                                'Collection candidate target stage is invalid',
                            );
                        }
                        for (const [stageIndex, stageRequest] of stageRequests.entries()) {
                            if (stageIndex > 0) {
                                // A previous chunk awaited Home. Revalidate the
                                // exact sealing credentials before reusing any
                                // encoded targets; key rotation fails closed.
                                const encryption = await requestContext.currentEncryption(targetCredentials);
                                if (encryption.mode !== targetEncryption.mode) {
                                    throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account encryption changed during Collection candidate staging');
                                }
                            }
                            await assertBoundCurrent(lifecycle);
                            const stageResponse = await requestContext.post({
                                path: PLUGIN_COLLECTION_CANDIDATE_PREPARATION_STAGE_HTTP_PATH_V1,
                                body: stageRequest,
                                credentials: targetCredentials,
                                parseError: parseCandidatePreparationError,
                                unavailableMessage: 'Collection candidate stage is unavailable',
                            });
                            await assertBoundCurrent(lifecycle);
                            const stageResult = PluginCollectionCandidatePreparationStageResultV1Schema.safeParse(stageResponse);
                            if (!stageResult.success || stageResult.data.results.length !== stageRequest.items.length) {
                                throw dataError(
                                    COLLECTION_PROTOCOL_INVALID_CODE,
                                    'Collection candidate stage response is invalid',
                                );
                            }
                            if (stageResult.data.results.some((result) => result.status === 'sourceChanged')) {
                                throw dataError(
                                    'collection_candidate_preparation_source_changed',
                                    'Collection candidate source changed before its target stage could be recorded',
                                );
                            }
                        }
                    }
                    cursor = parsed.data.nextCursor;
                    if (cursor === undefined) return;
                }
            };

            let activePreparation: Promise<void> | null = null;
            let retirement: Promise<void> | null = null;
            const prepare = (): Promise<void> => {
                if (activePreparation) return activePreparation;
                const operation = prepareCandidate();
                activePreparation = operation;
                const clearActivePreparation = (): void => {
                    if (activePreparation === operation) activePreparation = null;
                };
                void operation.then(clearActivePreparation, clearActivePreparation);
                return operation;
            };
            const retire = (): Promise<void> => {
                if (retirement) return retirement;
                abort.abort();
                const draining = activePreparation;
                const capturedPostExactRetire = postExactRetire;
                // Drop the only retained A authority before awaiting the
                // drain. The closure remains reachable only by this one
                // retirement operation and accepts no caller-controlled data.
                postExactRetire = null;
                retirement = (async () => {
                    try {
                        await draining;
                    } catch {
                        // The exact retire endpoint owns the durable cleanup;
                        // cancellation/staleness is expected while draining.
                    }
                    await capturedPostExactRetire?.();
                })();
                return retirement;
            };
            return Object.freeze({ prepare, retire });
        },
        bind(binding): PluginAccountStorageScope | null {
            // Account Data is not an ambient fallback service. Activation only
            // vends it while the canonical Account lifetime is already known;
            // after that admission, each operation retains its typed
            // currentness and mode checks as the Account can move.
            if (binding.signal.aborted || currentAccountScopeKey() === null) {
                return null;
            }
            const lifecycle: BoundAccountDataLifecycle = {
                pluginId: binding.pluginId,
                occurrenceId: binding.occurrenceId,
                consumerId: binding.consumerId,
                signal: binding.signal,
                isOccurrenceCurrent: binding.isOccurrenceCurrent,
                accountLifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
            };
            const kvScopeIdentity = Object.freeze({});
            // Handles retain this invocation's cancellation and authority. Only
            // readonly declaration admission and schema preparation belong to
            // the registry-owned contract lifetime shared by fresh invocations.
            const boundCollections = new WeakMap<PluginAccountCollectionDefinition,
                PluginAccountCollectionForDefinition<PluginAccountCollectionDefinition>>();
            const latestQueryCursorByCollectionKey = new Map<string, Readonly<{
                accountScopeKey: string;
                changeCursor: number;
            }>>();

            const collectionQueryCursorKey = (
                contract: NormalizedPluginAccountCollectionContractV1,
            ): string => `${contract.pluginId}\u0000${contract.collectionId}\u0000${contract.contractDigest}`;

            const recordCollectionQueryCursor = (
                contract: NormalizedPluginAccountCollectionContractV1,
                accountScopeKey: string,
                changeCursor: number,
            ): void => {
                const key = collectionQueryCursorKey(contract);
                const previous = latestQueryCursorByCollectionKey.get(key);
                if (
                    previous === undefined
                    || previous.accountScopeKey !== accountScopeKey
                    || changeCursor > previous.changeCursor
                ) {
                    latestQueryCursorByCollectionKey.set(key, Object.freeze({ accountScopeKey, changeCursor }));
                }
            };

            const {
                accountBaseUrl,
                accountScopeKey: resolveBoundScopeKey,
                permitsTransportCustody,
                accountRequestConfig,
                automation,
                needsLocalAdmission,
                assertCurrentAccount,
                signalFor,
                currentCredentials,
                currentEncryption,
                readStoredCollectionHistory,
                createSharingClient,
                ensureWriterClaim,
                captureWriterClaimBeforeDelete,
                readLayoutRefusal,
                post,
                request,
                sentPluginData: sent,
                collectionApproval,
                approvedCollectionQuery,
                continueRequestPluginCollection,
                queryCollections,
            } = createBoundRequestContext(lifecycle, binding.requester);
            // Binding a service performs no publication. The daemon publishes
            // declarations explicitly; real Collection demand claims here.

            type AccountKvSnapshot = Readonly<{
                row: PluginAccountStorageRowV1;
                expectedRevision: number | 'absent';
                credentials: StoredCredentials;
                mode: 'plain' | 'e2ee';
                material: AccountScopedContentCryptoMaterial | null;
            }>;

            const accountKvPath = `/v1/account/plugin-storage/${encodeURIComponent(lifecycle.pluginId)}`;
            const accountKvUrl = (): string => `${accountBaseUrl()}${accountKvPath}`;

            type KvHttpResponse = Awaited<ReturnType<AccountPluginDataHttpClient['get']>>;
            const openKvResponse = async (
                response: KvHttpResponse,
                encryption: Awaited<ReturnType<typeof currentEncryption>>,
                signal: AbortSignal,
            ): Promise<AccountKvObservedRow> => {
                if (response.status < 200 || response.status >= 300) {
                    const unavailable = PluginAccountStorageUnavailableV1Schema.safeParse(response.data);
                    throw unavailable.success
                        ? dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account KV is unavailable on this server')
                        : dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account KV read is unavailable', response.status >= 500);
                }
                const parsed = answerReader(PluginAccountStorageReadResponseV1Schema).safeParse(response.data);
                if (!parsed.success) {
                    throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Account KV read response is invalid');
                }
                if (parsed.data.status === 'absent') {
                    return Object.freeze({
                        row: createEmptyAccountKvRow(),
                        expectedRevision: 'absent' as const,
                    });
                }
                if (parsed.data.status === 'deleted') {
                    return Object.freeze({
                        row: createEmptyAccountKvRow(),
                        expectedRevision: parsed.data.revision,
                    });
                }
                let row: PluginAccountStorageRowV1 | null = null;
                try {
                    const envelope = assertPluginAccountStorageEnvelopeForModeV1(parsed.data.content, encryption.mode);
                    const readPredecessorHistory = encryption.readPredecessorHistory;
                    row = envelope.t === 'plain'
                        ? envelope.v
                        : encryption.material
                            ? await openPluginAccountStoragePrivatePayloadWithHistoryV1({
                                material: encryption.material, ciphertext: envelope.c,
                                readPredecessorHistory: readPredecessorHistory && (() => readPredecessorHistory(signal)),
                            })
                            : null;
                } catch {
                    row = null;
                }
                if (!row) {
                    throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Account KV content does not match the current Account mode');
                }
                return Object.freeze({ row, expectedRevision: parsed.data.revision });
            };

            const readAccountKvSnapshot = async (operationSignal?: AbortSignal, fresh = false): Promise<AccountKvSnapshot> => {
                const credentials = await currentCredentials(operationSignal);
                const encryption = await currentEncryption(credentials, operationSignal, 'observed');
                const signal = signalFor(operationSignal);
                const url = accountKvUrl();
                const accountScopeKey = resolveBoundScopeKey();
                const transport = params.readTransportIdentity?.();
                let snapshot: AccountKvObservedRow;
                try {
                    signal.throwIfAborted();
                    if (!transport || accountScopeKey === null) {
                        snapshot = await openKvResponse(await http.get(url,
                            await accountRequestConfig(credentials, signal, { method: 'GET', path: accountKvPath })), encryption, signal);
                    } else {
                        let states = kvReadStatesByTransport.get(transport);
                        if (!states) {
                            states = new Map();
                            kvReadStatesByTransport.set(transport, states);
                        }
                        const holdSnapshot = params.isAccountChangesCurrent?.() === true;
                        const key = JSON.stringify([url, credentials.token, accountScopeKey, lifecycle.accountLifetimeToken, holdSnapshot, automation,
                            encryption.mode, encryption.revision, readPluginAccountKvChangeKey(accountScopeKey, lifecycle.pluginId),
                            readPluginAccountAvailabilityChangeKey(accountScopeKey, lifecycle.pluginId)]);
                        let state = states.get(lifecycle.pluginId);
                        if (fresh || state?.key !== key) {
                            state = { key };
                            states.set(lifecycle.pluginId, state);
                        }
                        if (state.snapshot) {
                            snapshot = state.snapshot;
                        } else {
                            let read = state.pending;
                            if (!read) {
                                const controller = new AbortController();
                                // Each borrower retains its own invocation cancellation.
                                const result = accountRequestConfig(credentials, controller.signal, { method: 'GET', path: accountKvPath })
                                    .then(config => http.get(url, config))
                                    .then(response => openKvResponse(response, encryption, controller.signal));
                                const observed = state;
                                const created = { result, controller, borrowers: 0 };
                                state.pending = created;
                                const finish = (row?: AccountKvObservedRow) => {
                                    if (observed.pending !== created) return;
                                    observed.pending = undefined;
                                    if (holdSnapshot && created.borrowers > 0 && params.isAccountChangesCurrent?.()) {
                                        observed.snapshot = row;
                                    }
                                };
                                void result.then(finish, () => finish());
                                read = created;
                            }
                            read.borrowers += 1;
                            try {
                                snapshot = await waitForObservation(read.result, signal);
                            } finally {
                                if (--read.borrowers === 0 && signal.aborted && state.pending === read) {
                                    state.pending = undefined;
                                    read.controller.abort(signal.reason);
                                }
                            }
                        }
                    }
                    await assertCurrentAccount(credentials, operationSignal);
                } catch (error) {
                    await assertBoundCurrent(lifecycle, operationSignal);
                    if (isPluginError(error)) throw error;
                    throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account KV read request failed', true);
                }
                return Object.freeze({ ...snapshot, credentials, mode: encryption.mode, material: encryption.material });
            };

            const writeAccountKvSnapshot = async (input: Readonly<{
                snapshot: AccountKvSnapshot;
                row: PluginAccountStorageRowV1;
                operationSignal?: AbortSignal;
            }>): Promise<'updated' | 'conflict'> => {
                // Final sealing keeps a fresh Home witness even when opening
                // the row borrowed the incumbent subscription's identity.
                const encryption = await currentEncryption(input.snapshot.credentials, input.operationSignal);
                await assertCurrentAccount(input.snapshot.credentials, input.operationSignal);
                let content: unknown;
                try {
                    content = Object.keys(input.row.values).length === 0
                        ? null
                        : encryption.mode === 'plain'
                            ? { t: 'plain' as const, v: PluginAccountStorageRowV1Schema.parse(input.row) }
                            : {
                                t: 'encrypted' as const,
                                c: sealPluginAccountStoragePrivatePayloadV1({
                                    material: encryption.material ?? (() => {
                                        throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account encryption material is unavailable');
                                    })(),
                                    writePolicy: encryption.writePolicy,
                                    payload: PluginAccountStorageRowV1Schema.parse(input.row),
                                    randomBytes,
                                }),
                            };
                } catch (error) {
                    if (isPluginError(error)) throw error;
                    throw dataError(ACCOUNT_KV_INVALID_CODE, 'Account KV row exceeds its published bounds');
                }
                let body: ReturnType<typeof PluginAccountStorageMutationRequestV1Schema.parse>;
                try {
                    body = PluginAccountStorageMutationRequestV1Schema.parse({
                        expectedRevision: input.snapshot.expectedRevision,
                        content,
                    });
                } catch {
                    throw dataError(ACCOUNT_KV_INVALID_CODE, 'Account KV mutation does not satisfy the wire contract');
                }
                const encodedBody = serializeRequestBody(body);
                if (encodedBody === null) {
                    throw dataError(
                        ACCOUNT_KV_INVALID_CODE,
                        'Account KV row cannot be serialized by this runtime',
                    );
                }
                const signal = signalFor(input.operationSignal);
                await assertCurrentAccount(input.snapshot.credentials, input.operationSignal);
                const transport = params.readTransportIdentity?.();
                let response: Readonly<{ status: number; data: unknown }>;
                try {
                    response = await http.post(
                        accountKvUrl(),
                        encodedBody,
                        await accountRequestConfig(input.snapshot.credentials, signal,
                            { method: 'POST', path: accountKvPath, body }),
                    );
                } catch (error) {
                    // A typed Home refusal settled before any effect; only transport loss is unknown.
                    if (isPluginError(error)) throw error;
                    throw accountKvOutcomeUnknown('Account KV write outcome is unknown');
                } finally {
                    if (transport) kvReadStatesByTransport.get(transport)?.delete(lifecycle.pluginId);
                    const currentTransport = params.readTransportIdentity?.();
                    if (currentTransport && currentTransport !== transport) {
                        kvReadStatesByTransport.get(currentTransport)?.delete(lifecycle.pluginId);
                    }
                }
                if (response.status < 200 || response.status >= 300) {
                    const unavailable = PluginAccountStorageUnavailableV1Schema.safeParse(response.data);
                    throw unavailable.success
                        ? dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Account KV is unavailable on this server')
                        : accountKvOutcomeUnknown('Account KV write outcome is unknown');
                }
                const parsed = answerReader(PluginAccountStorageMutationResponseV1Schema).safeParse(response.data);
                if (!parsed.success) {
                    throw accountKvOutcomeUnknown('Account KV mutation acknowledgement is invalid');
                }
                if (parsed.data.status === 'conflict') {
                    return 'conflict';
                }
                return 'updated';
            };

            const readKvSnapshot = async (operationSignal?: AbortSignal, fresh?: boolean): Promise<AccountKvObservedRow | AccountKvSnapshot> => {
                if (!sent) return await readAccountKvSnapshot(operationSignal, fresh);
                const values = [...readRequestPluginKvV1(sent)].flatMap(([key, entry]) => entry ? [[key, entry] as const] : []);
                return { row: cloneAccountKvRow({ v: 1, values: Object.fromEntries(values) }), expectedRevision: 'absent' };
            };
            /** Nobody let this computer read what wasn't sent, and it can't tell whether it exists. */
            const admitKvKey = (key: string): string => {
                const normalized = normalizeAccountKvKey(key);
                if (sent && !readRequestPluginKvV1(sent).has(normalized)) throw accountKeyElsewhere();
                return normalized;
            };

            const createAccountKvScope = (): AccountKvService => {
                const assertKvTransactionNotNested = (): void => {
                    if ((accountKvTransactionContext.getStore()?.size ?? 0) > 0) {
                        throw dataError(ACCOUNT_KV_INVALID_CODE, 'Nested Account KV transactions are unavailable');
                    }
                };
                const mutate = async <T>(
                    operation: (transaction: AccountKvTransaction) => Promise<T>,
                    operationSignal?: AbortSignal,
                ): Promise<T> => {
                    await assertBoundCurrent(lifecycle, operationSignal);
                    const snapshot = await readKvSnapshot(operationSignal);
                    const row = cloneAccountKvRow(snapshot.row);
                    const written = new Set<string>();
                    const transactionSignals = new Set<AbortSignal>();
                    let active = true;
                    const assertTransactionActive = async (signal?: AbortSignal): Promise<void> => {
                        if (!active) {
                            throw dataError(ACCOUNT_KV_INVALID_CODE, 'Account KV transaction handle is no longer active');
                        }
                        await assertBoundCurrent(lifecycle, operationSignal);
                        if (signal) {
                            transactionSignals.add(signal);
                            await assertBoundCurrent(lifecycle, signal);
                        }
                    };
                    const transaction: AccountKvTransaction = Object.freeze({
                        async get<TValue extends JsonValue = JsonValue>(key: string, options?: Readonly<{ signal?: AbortSignal }>) {
                            await assertTransactionActive(options?.signal);
                            const normalizedKey = admitKvKey(key);
                            const entry = accountKvEntryAt(row, normalizedKey);
                            return entry ? toAccountKvEntry<TValue>(entry) : null;
                        },
                        async set(key: string, value: JsonValue, options: Readonly<{
                            expectedVersion: number | 'absent';
                            signal?: AbortSignal;
                        }>) {
                            await assertTransactionActive(options?.signal);
                            const normalizedKey = admitKvKey(key);
                            const previous = assertAccountKvExpectedVersion(
                                row,
                                normalizedKey,
                                options.expectedVersion,
                            );
                            const version = setAccountKvEntry(row, normalizedKey, value, previous);
                            written.add(normalizedKey);
                            return Object.freeze({ version });
                        },
                        async delete(key: string, options: Readonly<{
                            expectedVersion: number;
                            signal?: AbortSignal;
                        }>) {
                            await assertTransactionActive(options?.signal);
                            const normalizedKey = admitKvKey(key);
                            const previous = assertAccountKvExpectedVersion(
                                row,
                                normalizedKey,
                                options.expectedVersion,
                            );
                            if (!previous) {
                                throw dataError(ACCOUNT_KV_CONFLICT_CODE, 'Account KV key is absent');
                            }
                            const version = deleteAccountKvEntry(row, normalizedKey, previous);
                            written.add(normalizedKey);
                            return Object.freeze({ version, deleted: true as const });
                        },
                    });
                    try {
                        const result = await accountKvTransactionContext.run(
                            new Set([kvScopeIdentity]),
                            async () => await operation(transaction),
                        );
                        const commitSignal = transactionSignals.size === 0
                            ? operationSignal
                            : AbortSignal.any([
                                ...(operationSignal ? [operationSignal] : []),
                                ...transactionSignals,
                            ]);
                        await assertBoundCurrent(lifecycle, commitSignal);
                        if (written.size > 0) {
                            if (!('credentials' in snapshot)) {
                                for (const key of written) changeRequestPluginKvV1(sent!, key, row.values[key]!);
                                return result;
                            }
                            await inAccountKvRowAlgebraAsync(async () => await commitPluginAccountKvMutationV1({
                                snapshot,
                                pendingRow: row,
                                assertCurrent: async () => await assertBoundCurrent(lifecycle, commitSignal),
                                write: async (currentSnapshot, currentRow) => await writeAccountKvSnapshot({
                                    snapshot: currentSnapshot,
                                    row: currentRow,
                                    operationSignal: commitSignal,
                                }),
                            }));
                        }
                        return result;
                    } finally {
                        active = false;
                    }
                };

                return Object.freeze({
                    async get<TValue extends JsonValue = JsonValue>(key: string, options?: Readonly<{ signal?: AbortSignal; fresh?: boolean }>) {
                        await assertBoundCurrent(lifecycle, options?.signal);
                        const normalized = admitKvKey(key);
                        const snapshot = await readKvSnapshot(options?.signal, options?.fresh);
                        const entry = accountKvEntryAt(snapshot.row, normalized);
                        return entry ? toAccountKvEntry<TValue>(entry) : null;
                    },
                    async set(key: string, value: JsonValue, options: Readonly<{
                        expectedVersion: number | 'absent';
                        signal?: AbortSignal;
                    }>) {
                        return await mutate(
                            async (transaction) => await transaction.set(key, value, options),
                            options.signal,
                        );
                    },
                    async delete(key: string, options: Readonly<{
                        expectedVersion: number;
                        signal?: AbortSignal;
                    }>) {
                        return await mutate(
                            async (transaction) => await transaction.delete(key, options),
                            options.signal,
                        );
                    },
                    async list(options: Readonly<{
                        cursor?: string;
                        limit?: number;
                        prefix?: string;
                        signal?: AbortSignal;
                        fresh?: boolean;
                    }> = {}) {
                        await assertBoundCurrent(lifecycle, options.signal);
                        // Validate the request shape before spending a read, then
                        // page through the Protocol row owner so the daemon and the
                        // direct Plugin UI client cannot disagree about ordering,
                        // cursor identity, or tombstone visibility.
                        if (sent) throw accountKeyElsewhere();
                        inAccountKvRowAlgebra(() => listPluginAccountKvEntriesV1({
                            row: createEmptyAccountKvRow(),
                            revision: -1,
                            ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
                            ...(options.limit === undefined ? {} : { limit: options.limit }),
                        }));
                        const snapshot = await readAccountKvSnapshot(options.signal, options.fresh);
                        return inAccountKvRowAlgebra(() => listPluginAccountKvEntriesV1({
                            row: snapshot.row,
                            revision: snapshot.expectedRevision === 'absent' ? -1 : snapshot.expectedRevision,
                            ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
                            ...(options.limit === undefined ? {} : { limit: options.limit }),
                            ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
                        })) as Readonly<{
                            items: readonly AccountKvListItem[];
                            nextCursor?: string;
                        }>;
                    },
                    async transaction<T>(operation: (transaction: AccountKvTransaction) => Promise<T>, options?: Readonly<{ signal?: AbortSignal }>) {
                        assertKvTransactionNotNested();
                        return await mutate(operation, options?.signal);
                    },
                });
            };

            const bindDeclaredCollection = <TDefinition extends PluginAccountCollectionDefinition>(
                definition: TDefinition,
            ): PluginAccountCollectionForDefinition<TDefinition> => {
                const rememberChannelIngressReads = lifecycle.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1
                    && definition.id === CHANNEL_STATE_COLLECTION_ID
                    ? (rows: readonly PluginCollectionRow<Readonly<Record<string, JsonValue>>>[], credentials: StoredCredentials, baseUrl: string | undefined) => {
                        const accountId = readAccountIdFromToken(credentials.token);
                        if (!accountId || !baseUrl) return;
                        const selector = CHANNEL_STATE_INGRESS_SELECTOR_V1;
                        for (const row of rows) {
                            if (row.keyCopyNotAccountMade) continue;
                            const kind = row.value[selector.recordKindField];
                            if (kind !== selector.bindingRecordKind && kind !== selector.obligationRecordKind) continue;
                            const payload = asJsonObject(row.value.payload ?? null);
                            const target = asJsonObject(payload?.target ?? null);
                            if (target?.kind === 'session' && typeof target.sessionId === 'string') {
                                channelIngressReads.set(row, { accountId, baseUrl, sessionId: target.sessionId });
                            } else if (target?.kind === 'threadRouter' && kind === selector.bindingRecordKind) {
                                channelIngressReads.set(row, { accountId, baseUrl, sessionId: null });
                            }
                        }
                    }
                    : undefined;
                const existing = boundCollections.get(definition);
                if (existing) return existing as PluginAccountCollectionForDefinition<TDefinition>;
                let collection: BoundCollection;
                let admitted: AdmittedCollection | undefined;
                try {
                    admitted = contractsByPluginAndCollection.get(
                        `${lifecycle.pluginId}\u0000${definition.id}`,
                    );
                    if (!admitted) return createUnavailableAccountCollection<TDefinition>(COLLECTION_UNDECLARED_CODE);
                    const prepared = admitted.definitions.get(definition);
                    if (prepared) {
                        collection = prepared;
                    } else {
                        const parsed = PluginAccountCollectionContributionV1Schema.safeParse(
                            projectPluginAccountCollectionDeclaration(definition.id, definition),
                        );
                        if (!parsed.success) return createUnavailableAccountCollection<TDefinition>(COLLECTION_UNDECLARED_CODE);
                        const requested = normalizePluginAccountCollectionContractV1({
                            pluginId: lifecycle.pluginId,
                            contribution: parsed.data,
                        });
                        if (admitted.contract.contractDigest !== requested.contractDigest) {
                            return createUnavailableAccountCollection<TDefinition>(COLLECTION_UNDECLARED_CODE);
                        }
                        // Channels reconciliation enters with a fresh Action
                        // binding on each pass. Preparing at the binding lifetime
                        // recompiles its large static schema on the event loop.
                        if (!admitted.prepared) {
                            const schema = preparePluginJsonSchema(admitted.contract.schema);
                            admitted.prepared = Object.freeze({
                                contract: admitted.contract,
                                validate: schema.validate,
                                storedValueSchema: createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(schema.jsonSchema)),
                            });
                        }
                        collection = admitted.prepared;
                        admitted.definitions.set(definition, collection);
                    }
                } catch {
                    return createUnavailableAccountCollection<TDefinition>(COLLECTION_UNDECLARED_CODE);
                }

                const approvedForCollection = collectionApproval?.queries?.includes(collection.contract.collectionId)
                    ? collectionApproval : undefined;
                const sentQuery = queryCollections?.includes(collection.contract.collectionId) ? continueRequestPluginCollection : undefined;
                const query = sentQuery ?? (approvedForCollection ? approvedCollectionQuery : undefined);
                const continued = query ? createContinuedCollectionReads<TDefinition>(collection, lifecycle, query) : undefined;
                const collectionData = sent ?? approvedForCollection;
                if (collectionData) {
                    const sentCollection = createSentAccountCollection<TDefinition>(collection, collectionData, lifecycle, randomBytes, continued);
                    boundCollections.set(definition, sentCollection);
                    return sentCollection;
                }

                const readWireRow = async (rowId: string, credentials: StoredCredentials, operationSignal?: AbortSignal,
                    onReadBaseUrl?: (baseUrl: string) => void) => {
                    let body: ReturnType<typeof PluginCollectionGetRequestV1Schema.parse>;
                    try {
                        body = PluginCollectionGetRequestV1Schema.parse({
                            pluginId: lifecycle.pluginId,
                            collectionId: collection.contract.collectionId,
                            readerContext: {
                                pluginId: collection.contract.pluginId,
                                collectionId: collection.contract.collectionId,
                                schemaVersion: collection.contract.schemaVersion,
                                contractDigest: collection.contract.contractDigest,
                            },
                            rowId,
                        });
                    } catch {
                        throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection row identity is invalid');
                    }
                    const response = await request({ path: PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
                        diagnosticCollectionId: collection.contract.collectionId, body, kind: 'read', credentials, operationSignal,
                        ...(onReadBaseUrl ? { onReadBaseUrl } : {}) });
                    const parsed = PluginCollectionGetResultV1Schema.safeParse(response);
                    if (!parsed.success) throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection read response is invalid');
                    return parsed.data;
                };

                type RevisionKey = Readonly<{
                    rowId: string;
                    revision: number;
                    encryptionRevision: number;
                    // Undefined denotes Account custody. A resource with a
                    // missing wrap still takes the existing typed refusal.
                    resourceEnvelope: string | null | undefined;
                }>;
                const measuredRevisionKeys = new WeakMap<object, RevisionKey>();

                /**
                 * The one place a plugin's logical mutations become wire
                 * operations. `measureBatch` and `batch` share it so a plugin
                 * that sizes its own batches measures exactly the bytes the
                 * mutation will send, private envelope and projection included.
                 */
                const sealMutationRequest = async (
                    operations: readonly PluginCollectionMutation<PluginAccountCollectionValue<PluginAccountCollectionDefinition>>[],
                    operationSignal?: AbortSignal,
                    measuring = false,
                ): Promise<Readonly<{
                    credentials: StoredCredentials;
                    request: PluginCollectionMutationRequestV1;
                    encodedBytes: number;
                    measurement: PluginCollectionMutationRequestMeasurementV1;
                }>> => {
                    const credentials = await currentCredentials(operationSignal);
                    // Measurement and mutation share this fresh pre-sealing boundary.
                    const encryption = await currentEncryption(credentials, operationSignal);
                    const putsToRead: Array<Readonly<{
                        operation: Extract<typeof operations[number], { kind: 'put' }>;
                        rowId: string;
                    }>> = [];
                    let needsAbsenceProof = false;
                    for (const operation of operations) {
                        if (operation.kind !== 'put') continue;
                        if (operation.expectedRevision === 'absent') {
                            if (needsAbsenceProof) continue;
                            needsAbsenceProof = true;
                        } else if (encryption.mode === 'plain') {
                            continue;
                        }
                        const { rowId } = splitLogicalPut({ collection, value: operation.value, encryptionMode: 'plain', material: null, writePolicy: null, randomBytes });
                        putsToRead.push({ operation, rowId });
                    }
                    const resourceDataKeys = new Map<string, Uint8Array>();
                    const reads = new Map<string, ReturnType<typeof readWireRow>>();
                    const read = (rowId: string) => {
                        const existing = reads.get(rowId);
                        if (existing) return existing;
                        const result = readWireRow(rowId, credentials, operationSignal);
                        reads.set(rowId, result);
                        return result;
                    };
                    const measuredKeys: Array<readonly [object, RevisionKey]> = [];
                    const keyReads = putsToRead.map(async ({ operation, rowId }) => {
                        const measured = measuredRevisionKeys.get(operation.value);
                        if (!measuring) measuredRevisionKeys.delete(operation.value);
                        const reuse = !measuring && measured?.rowId === rowId
                            && measured.revision === operation.expectedRevision
                            && measured.encryptionRevision === encryption.revision;
                        const snapshot = reuse ? null : await read(rowId);
                        const row = snapshot?.row;
                        // A new row takes no key from a row the Home still returns: earlier readers may hold it.
                        const resourceEnvelope = operation.expectedRevision === 'absent' ? undefined
                            : reuse ? measured.resourceEnvelope
                            : row?.content.t === 'encrypted' && row.content.k === 'collection'
                                ? row.encryptedDataKey ?? null : undefined;
                        if (resourceEnvelope !== undefined) {
                            resourceDataKeys.set(rowId, await openCollectionResourceDataKeyForWrite(collection, resourceEnvelope, credentials,
                                async () => (await sharingClient(operationSignal, 'key-preparation')).openOwnKeyForWrite(rowId)));
                        }
                        // Only a live exact revision can be reused. The server
                        // compares it before applying a write and key promotion
                        // advances it.
                        if (measuring && row && row.revision === operation.expectedRevision) {
                            measuredKeys.push([operation.value, {
                                rowId, revision: row.revision, encryptionRevision: encryption.revision, resourceEnvelope,
                            }]);
                        }
                        return operation.expectedRevision === 'absent' ? snapshot?.absenceEpoch : undefined;
                    });
                    const absenceEpoch = (await Promise.all(keyReads)).find(epoch => epoch !== undefined);
                    const { ownerAccountId } = collectionRowKey(resourceDataKeys.values().next().value, credentials);
                    const prepared = preparePluginCollectionLogicalMutationRequestV1({
                        contract: collection.contract,
                        isValidLogicalValue: (value): value is PluginCollectionLogicalValueV1 => isValidPluginJsonSchemaValue(
                            collection.validate,
                            value,
                        ),
                        operations,
                        encryptionMode: encryption.mode,
                        material: encryption.material,
                        writePolicy: encryption.writePolicy,
                        ...(ownerAccountId ? { resourceKeys: { ownerAccountId, keys: resourceDataKeys } } : {}),
                        randomBytes,
                        absenceEpoch,
                    });
                    if (prepared.status === 'failed') {
                        if (prepared.reason !== 'mutation-request-invalid') {
                            throw collectionEncodeFailureError(prepared);
                        }
                        throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection mutation does not satisfy the wire contract');
                    }
                    for (const [value, key] of measuredKeys) measuredRevisionKeys.set(value, key);
                    return Object.freeze({
                        credentials,
                        request: prepared.request,
                        encodedBytes: prepared.encodedBytes,
                        measurement: prepared.measurement,
                    });
                };

                const mutate = async (
                    operations: readonly PluginCollectionMutation<PluginAccountCollectionValue<PluginAccountCollectionDefinition>>[],
                    operationSignal?: AbortSignal,
                ): Promise<PluginCollectionMutationResultV1> => {
                    await assertBoundCurrent(lifecycle, operationSignal);
                    if (operations.length === 0 || operations.length > 100) {
                        throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection batch must contain between one and one hundred operations');
                    }
                    const sealed = await sealMutationRequest(operations, operationSignal);
                    const { credentials, request: requestBody } = sealed;
                    // This is intentionally advisory and cache-only. The
                    // server remains the sole owner of row, collection, and
                    // Account aggregate enforcement, while a known current
                    // capability can reject an otherwise-certain batch before
                    // its transport side effect.
                    const collectionLimits = readKnownCollectionLimits();
                    if (collectionLimits) {
                        const incompatibility = requestBody.operations.length > collectionLimits.maxBatchRows
                            ? {
                                dimension: 'maxBatchRows' as const,
                                effectiveMaximum: collectionLimits.maxBatchRows,
                            }
                            : sealed.encodedBytes > collectionLimits.maxBatchBytes
                                ? {
                                    dimension: 'maxBatchBytes' as const,
                                    effectiveMaximum: collectionLimits.maxBatchBytes,
                                }
                                : null;
                        if (incompatibility) {
                            throw dataError(
                                'collection_quota_incompatible',
                                'Collection batch exceeds the known server deployment limit',
                                false,
                                incompatibility,
                            );
                        }
                    }
                    const compatibleDelete = requestBody.operations.every(operation => operation.kind === 'delete');
                    const markDeleteCommitted = compatibleDelete ? captureWriterClaimBeforeDelete() : undefined;
                    const response = await request({
                        path: PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1,
                        body: requestBody,
                        kind: 'mutation',
                        compatibleDelete,
                        credentials,
                        operationSignal,
                    });
                    const parsed = PluginCollectionMutationResultV1Schema.safeParse(response);
                    if (!parsed.success) {
                        throw dataError('plugin_collection_outcome_unknown', 'Collection mutation acknowledgement is invalid');
                    }
                    if (parsed.data.status === 'updated' && parsed.data.results.some(result => result.deleted)) markDeleteCommitted?.();
                    return parsed.data;
                };

                /**
                 * The exact revision a retention owner already proved
                 * unreachable is the whole currentness witness, so this is one
                 * request. The server advances Collection absence currentness
                 * inside the same transaction, and a direct read cannot see a
                 * tombstone anyway — re-reading before retrying could never
                 * resolve a revision conflict, only spin on it.
                 */
                const forgetRowForRetention = async (
                    rowId: string,
                    expectedRevision: number,
                    operationSignal?: AbortSignal,
                ): Promise<boolean> => {
                    const credentials = await currentCredentials(operationSignal);
                    const response = await request({
                        path: PLUGIN_COLLECTION_FORGET_HTTP_PATH_V1,
                        body: PluginCollectionForgetRequestV1Schema.parse({
                            pluginId: lifecycle.pluginId,
                            collectionId: collection.contract.collectionId,
                            writerContext: {
                                schemaVersion: collection.contract.schemaVersion,
                                contractDigest: collection.contract.contractDigest,
                            },
                            rowId,
                            expectedRevision,
                        }),
                        kind: 'mutation',
                        credentials,
                        operationSignal,
                    });
                    const parsed = PluginCollectionForgetResultV1Schema.safeParse(response);
                    if (!parsed.success) {
                        throw dataError('plugin_collection_outcome_unknown', 'Collection forget acknowledgement is invalid');
                    }
                    return parsed.data.status === 'forgotten';
                };

                const materialize = async (
                    row: PluginCollectionRowV1,
                    mode: 'plain' | 'e2ee',
                    material: AccountScopedContentCryptoMaterial | null,
                    credentials: StoredCredentials,
                    reader?: ReturnType<typeof createPluginCollectionLogicalRowReaderV1>,
                    history?: ResourceDataKeyHistory,
                ): Promise<PluginCollectionRow<PluginAccountCollectionValue<TDefinition>>> => {
                    // Transport and current Account admission still run for every
                    // read. Only the stored logical value is retained by this
                    // admitted contract, at its latest server-issued row revision.
                    const scopeKey = resolveBoundScopeKey();
                    const retainedForAccount = scopeKey ? admitted : undefined;
                    const prior = retainedForAccount?.reads;
                    const previousMaterial = prior?.material;
                    const sameContentRoot = previousMaterial?.contentRoot && material?.contentRoot
                        ? timingSafeEqual(previousMaterial.contentRoot, material.contentRoot)
                        : previousMaterial?.contentRoot === material?.contentRoot;
                    const sameMaterial = previousMaterial === null ? material === null
                        : previousMaterial !== undefined && material !== null && sameContentRoot
                            && (previousMaterial.type === 'contentRoot' && material.type === 'contentRoot'
                                || previousMaterial.type === 'legacy' && material.type === 'legacy'
                                    && timingSafeEqual(previousMaterial.secret, material.secret)
                                || previousMaterial.type === 'dataKey' && material.type === 'dataKey'
                                    && timingSafeEqual(previousMaterial.machineKey, material.machineKey));
                    if (retainedForAccount && (!prior || prior.scopeKey !== scopeKey
                        || prior.accountLifetimeToken !== lifecycle.accountLifetimeToken
                        || prior.mode !== mode || !sameMaterial)) {
                        retainedForAccount.reads = scopeKey ? {
                            scopeKey, accountLifetimeToken: lifecycle.accountLifetimeToken,
                            mode, material, rows: new Map(),
                        } : undefined;
                    }
                    const rows = retainedForAccount?.reads?.rows;
                    const retained = rows?.get(row.rowId);
                    // The wire schema already admits the envelope. Its mode is
                    // not implied by revision equality, including on a warm hit.
                    if ((mode === 'plain') !== (row.content.t === 'plain')) {
                        throw collectionDecodeFailureError('content-mode-mismatch');
                    }
                    if (mode === 'e2ee') {
                        try { assertPluginCollectionContentEnvelopeForModeV1(row.content, mode); }
                        catch { throw collectionDecodeFailureError('content-mode-mismatch'); }
                    }
                    if (retained?.row.revision === row.revision && retained.encryptedDataKey === row.encryptedDataKey) {
                        return Object.freeze({ ...retained.row, value: structuredClone(retained.row.value) }) as PluginCollectionRow<PluginAccountCollectionValue<TDefinition>>;
                    }
                    const opened = row.content.t === 'encrypted' && row.content.k === 'collection'
                        ? await openResourceDataKey({ credentials, mode: 'e2ee', dataEncryptionKey: row.encryptedDataKey ?? null,
                            purpose: 'collection', history }) : null;
                    let decoded: PluginCollectionRow<PluginAccountCollectionValue<TDefinition>>;
                    try {
                        if (opened?.mode === 'e2ee' && !admitsPluginCollectionRowResourceKeyV1(collection.contract, true, opened.authoredBy)) {
                            opened.dataKey.fill(0);
                            throw collectionDecodeFailureError('content-mode-mismatch');
                        }
                        decoded = await mergeLogicalRow<PluginAccountCollectionValue<TDefinition>>({ collection, row, encryptionMode: mode, material, reader,
                            ...(opened?.mode === 'e2ee' && opened.authoredBy !== 'account' ? { keyCopyNotAccountMade: true } : {}),
                            ...collectionRowKey(opened?.dataKey, credentials) });
                    } catch (error) {
                        throw isPluginError(error) && error.code === COLLECTION_PROTOCOL_INVALID_CODE
                            ? readLayoutRefusal() ?? error : error;
                    } finally {
                        if (opened?.mode === 'e2ee' && opened.historical) opened.dataKey.fill(0);
                    }
                    // The server-issued revision identifies the retained logical row.
                    // Clone values on store and return to isolate callers from retention.
                    rows?.set(row.rowId, {
                        encryptedDataKey: row.encryptedDataKey,
                        row: { ...decoded, value: structuredClone(decoded.value) },
                    });
                    return decoded;
                };

                const withStoredRowReader = async <T>(
                    encryption: Awaited<ReturnType<typeof currentEncryption>>,
                    credentials: StoredCredentials,
                    operationSignal: AbortSignal | undefined,
                    read: (reader?: ReturnType<typeof createPluginCollectionLogicalRowReaderV1>, history?: ResourceDataKeyHistory) => Promise<T>,
                ): Promise<T> => {
                    const readHistory = readStoredCollectionHistory(encryption, credentials, operationSignal);
                    if (!readHistory) return await read();
                    const history = createRecoverySelectedResealHistoryReader(readHistory);
                    const reader = createPluginCollectionLogicalRowReaderV1(history);
                    try {
                        return await read(reader, history);
                    } finally {
                        history.dispose();
                    }
                };

                const sharingClient = (operationSignal?: AbortSignal, writerDemand?: 'key-preparation' | 'mutation') =>
                    createSharingClient<PluginAccountCollectionValue<TDefinition>>(collection, operationSignal, writerDemand);
                const sharing: PluginCollectionSharing<PluginAccountCollectionValue<TDefinition>> = Object.freeze({
                    async setGrant(rowId, input, options) { return await (await sharingClient(options?.signal, 'mutation')).setGrant(rowId, input); },
                    async listGrants(rowId, options) { return await (await sharingClient(options?.signal)).listGrants(rowId); },
                    async revokeGrant(rowId, input, options) { return await (await sharingClient(options?.signal, 'mutation')).revokeGrant(rowId, input); },
                    async revokeTeamGrants(rowIds, options) { return await (await sharingClient(options?.signal, 'mutation')).revokeTeamGrants(rowIds); },
                    async sharedWithMe(input, options) {
                        if (continued) return await continued.sharedWithMe(input, options);
                        return await (await sharingClient(options?.signal)).sharedWithMe(input);
                    },
                    async get(address, options) { return await (await sharingClient(options?.signal)).get(address); },
                    async put(input, options) { return await (await sharingClient(options?.signal, 'mutation')).put(input); },
                });

                const bound: PluginAccountCollectionForDefinition<TDefinition> = Object.freeze({
                    sharing,
                    async forget(
                        rowId: string,
                        options: Readonly<{ expectedRevision: number; signal?: AbortSignal }>,
                    ) {
                        if (!await forgetRowForRetention(rowId, options.expectedRevision, options.signal)) {
                            throw dataError(COLLECTION_CONFLICT_CODE, 'Collection forget conflicted with a newer row revision');
                        }
                        admitted?.reads?.rows.delete(rowId);
                        return Object.freeze({ rowId, forgotten: true as const });
                    },
                    async identityTag(
                        request: Readonly<{ field: string; components: readonly string[] }>,
                        options?: Readonly<{ signal?: AbortSignal }>,
                    ) {
                        // The admitted contract, not the caller, decides which
                        // purposes exist, and that admit/refuse decision lives
                        // with the contract in Protocol so the daemon and the
                        // direct Plugin UI client cannot drift.
                        const credentials = await currentCredentials(options?.signal);
                        // This local tag has no later server admission point.
                        const encryption = await currentEncryption(credentials, options?.signal);
                        const resolved = await resolvePluginCollectionIdentityTagV1({
                            contract: collection.contract,
                            accountEncryptionMode: encryption.mode,
                            material: encryption.material,
                            readPredecessorHistory: readStoredCollectionHistory(encryption, credentials, options?.signal),
                            field: request.field,
                            components: request.components,
                        });
                        await assertCurrentAccount(credentials, options?.signal);
                        if (resolved.status === 'failed') {
                            throw resolved.reason === 'field-not-declared'
                                ? dataError(
                                    COLLECTION_INVALID_VALUE_CODE,
                                    'Collection identity tag names a field the admitted contract does not declare',
                                )
                                : dataError(
                                    ACCOUNT_DATA_UNAVAILABLE_CODE,
                                    'Account encryption material is unavailable',
                                );
                        }
                        return resolved.tag;
                    },
                    async get(rowId: string, options?: Readonly<{ signal?: AbortSignal }>) {
                        const credentials = await currentCredentials(options?.signal);
                        const encryption = await currentEncryption(credentials, options?.signal, 'observed');
                        let readBaseUrl: string | undefined;
                        const snapshot = await readWireRow(rowId, credentials, options?.signal,
                            rememberChannelIngressReads ? (baseUrl) => { readBaseUrl = baseUrl; } : undefined);
                        if (!snapshot.row) {
                            await assertCurrentAccount(credentials, options?.signal);
                            admitted?.reads?.rows.delete(rowId);
                            return null;
                        }
                        const { row } = snapshot;
                        const materialized = await withStoredRowReader(encryption, credentials, options?.signal, (reader, history) => (
                            materialize(row, encryption.mode, encryption.material, credentials, reader, history)
                        ));
                        await assertCurrentAccount(credentials, options?.signal);
                        rememberChannelIngressReads?.([materialized], credentials, readBaseUrl);
                        return materialized;
                    },
                    async put(
                        value: PluginAccountCollectionValue<TDefinition>,
                        options: Readonly<{ expectedRevision: number | 'absent'; signal?: AbortSignal }>,
                    ) {
                        const result = await mutate([{
                            kind: 'put',
                            value,
                            expectedRevision: options.expectedRevision,
                        }], options.signal);
                        if (result.status === 'conflict') {
                            throw dataError(COLLECTION_CONFLICT_CODE, 'Collection mutation conflicted with a newer row revision');
                        }
                        const entry = result.results[0];
                        if (!entry || entry.deleted) {
                            throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection mutation response omitted its updated row');
                        }
                        const logical = splitLogicalPut({
                            collection,
                            value,
                            encryptionMode: 'plain',
                            material: null,
                            writePolicy: null,
                            randomBytes,
                        });
                        if (entry.rowId !== logical.rowId) {
                            throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection mutation response changed the row identity');
                        }
                        const projection = logical.projection;
                        const row = await mergeLogicalRow<PluginAccountCollectionValue<TDefinition>>({
                            collection,
                            row: {
                                rowId: entry.rowId,
                                revision: entry.revision,
                                content: { t: 'plain', v: logical.content.t === 'plain' ? logical.content.v : {} },
                                projection,
                            },
                            encryptionMode: 'plain',
                            material: null,
                        });
                        return row;
                    },
                    async delete(rowId: string, options: Readonly<{ expectedRevision: number; signal?: AbortSignal }>) {
                        const result = await mutate([{
                            kind: 'delete',
                            rowId,
                            expectedRevision: options.expectedRevision,
                        }], options.signal);
                        if (result.status === 'conflict') {
                            throw dataError(COLLECTION_CONFLICT_CODE, 'Collection mutation conflicted with a newer row revision');
                        }
                        const entry = result.results[0];
                        if (!entry || !entry.deleted || entry.rowId !== rowId) {
                            throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection delete response omitted its deleted row');
                        }
                        admitted?.reads?.rows.delete(rowId);
                        return Object.freeze({ rowId: entry.rowId, revision: entry.revision, deleted: true as const });
                    },
                    async query(requestInput: PluginCollectionQuery, options?: Readonly<{ signal?: AbortSignal }>) {
                        if (continued) return await continued.query(requestInput, options);
                        const credentials = await currentCredentials(options?.signal);
                        const encryption = await currentEncryption(credentials, options?.signal, 'observed');
                        if (requestInput.index !== PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1
                            && !collection.contract.indexes.some((index) => index.id === requestInput.index)) {
                            throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection query names an undeclared index');
                        }
                        let requestBody: ReturnType<typeof PluginCollectionQueryRequestV1Schema.parse>;
                        try {
                            requestBody = PluginCollectionQueryRequestV1Schema.parse({
                                pluginId: lifecycle.pluginId,
                                collectionId: collection.contract.collectionId,
                                readerContext: {
                                    pluginId: collection.contract.pluginId,
                                    collectionId: collection.contract.collectionId,
                                    schemaVersion: collection.contract.schemaVersion,
                                    contractDigest: collection.contract.contractDigest,
                                },
                                indexId: requestInput.index,
                                prefix: requestInput.prefix ?? [],
                                ...(requestInput.prefixes === undefined ? {} : { prefixes: requestInput.prefixes }),
                                ...(requestInput.range ? { range: requestInput.range } : {}),
                                order: requestInput.order,
                                ...(requestInput.cursor ? { cursor: requestInput.cursor } : {}),
                                ...(requestInput.limit ? { limit: requestInput.limit } : {}),
                                ...(requestInput.includeWriterContractRef ? { includeWriterContractRef: true } : {}),
                            });
                        } catch {
                            throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection query is invalid');
                        }
                        let readBaseUrl: string | undefined;
                        const response = await request({
                            path: PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1,
                            ...(rememberChannelIngressReads ? { onReadBaseUrl: (baseUrl: string) => { readBaseUrl = baseUrl; } } : {}),
                            diagnosticCollectionId: collection.contract.collectionId,
                            body: requestBody,
                            kind: 'read',
                            credentials,
                            operationSignal: options?.signal,
                        });
                        const parsed = PluginCollectionQueryResultV1Schema.safeParse(response);
                        if (!parsed.success || (requestInput.includeWriterContractRef && !parsed.data.writerContractRef)) {
                            throw dataError(COLLECTION_PROTOCOL_INVALID_CODE, 'Collection query response is invalid');
                        }
                        const rows = await withStoredRowReader(encryption, credentials, options?.signal, (reader, history) => Promise.all(
                            parsed.data.rows.map(row => materialize(row, encryption.mode, encryption.material, credentials, reader, history)),
                        ));
                        await assertCurrentAccount(credentials, options?.signal);
                        rememberChannelIngressReads?.(rows, credentials, readBaseUrl);
                        const accountScopeKey = resolveBoundScopeKey();
                        if (accountScopeKey) {
                            recordCollectionQueryCursor(collection.contract, accountScopeKey, parsed.data.changeCursor);
                        }
                        return Object.freeze({
                            rows: Object.freeze(rows),
                            ...(requestInput.includeWriterContractRef ? { writerContractRef: parsed.data.writerContractRef } : {}),
                            ...(parsed.data.nextCursor ? { nextCursor: parsed.data.nextCursor } : {}),
                            changeCursor: parsed.data.changeCursor,
                        });
                    },
                    async batch(
                        operations: readonly PluginCollectionMutation<PluginAccountCollectionValue<TDefinition>>[],
                        options?: Readonly<{ signal?: AbortSignal }>,
                    ) {
                        return await mutate(operations, options?.signal);
                    },
                    async limits(options?: Readonly<{ signal?: AbortSignal }>) {
                        await assertBoundCurrent(lifecycle, options?.signal);
                        return resolveEffectivePluginCollectionLimitsV1({
                            deployment: readKnownCollectionLimits(),
                            quota: collection.contract.quota,
                        });
                    },
                    async measureBatch(
                        operations: readonly PluginCollectionMutation<PluginAccountCollectionValue<TDefinition>>[],
                        options?: Readonly<{ signal?: AbortSignal }>,
                    ) {
                        await assertBoundCurrent(lifecycle, options?.signal);
                        if (operations.length === 0) {
                            throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection batch measurement requires at least one operation');
                        }
                        // A plugin measures precisely because its candidates do
                        // not fit one request, so measurement seals in
                        // request-sized windows. Costs are additive and the
                        // shell is identical in every window, so the reported
                        // decomposition is exact for any subset.
                        const window = PLUGIN_COLLECTION_LIMITS_V1.maximumMutationBatchRows;
                        const operationEncodedBytes: number[] = [];
                        let overheadEncodedBytes = 0;
                        for (let offset = 0; offset < operations.length; offset += window) {
                            const sealed = await sealMutationRequest(
                                operations.slice(offset, offset + window),
                                options?.signal,
                                true,
                            );
                            overheadEncodedBytes = sealed.measurement.overheadEncodedBytes;
                            operationEncodedBytes.push(...sealed.measurement.operationEncodedBytes);
                        }
                        return Object.freeze({
                            overheadEncodedBytes,
                            operationEncodedBytes: Object.freeze(operationEncodedBytes),
                        });
                    },
                    watch(
                        requestInput: PluginCollectionWatchQuery<PluginAccountCollectionIndexes<TDefinition>>,
                        listener: (invalidation: PluginCollectionInvalidation) => void,
                    ) {
                        // `watch()` is a synchronous SDK API, but Resource
                        // admission currentness is asynchronous. A sync stale
                        // binding still fails synchronously. Register the local,
                        // content-free wakeup immediately so async admission
                        // cannot lose a notice; every author callback still
                        // waits for its canonical Account-owner check.
                        const initialCurrentness = checkBoundCurrent(lifecycle);
                        if (!('kind' in requestInput) && !collection.contract.indexes.some((index) => index.id === requestInput.index)) {
                            throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection watch names an undeclared index');
                        }
                        const row = 'kind' in requestInput && requestInput.kind === 'row'
                            ? PluginCollectionRowIdV1Schema.safeParse(requestInput.rowId)
                            : undefined;
                        if (row && !row.success) {
                            throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection row identity is invalid');
                        }
                        const deliverInvalidation = (changeCursor: number, rowIds?: readonly string[]): void => {
                            listener(rowIds
                                ? Object.freeze({ kind: 'changed', changeCursor, rowIds: Object.freeze([...rowIds]) })
                                : Object.freeze({ kind: 'reset', changeCursor }));
                        };
                        const accountScopeKey = resolveBoundScopeKey();
                        if (!accountScopeKey) {
                            if (!row?.success || !permitsTransportCustody) {
                                throw dataError(ACCOUNT_DATA_UNAVAILABLE_CODE, 'Collection watch requires Account change custody');
                            }
                            let disposed = false;
                            let subscription: ReturnType<typeof observeAccountChangeRows> | undefined;
                            const dispose = () => {
                                if (disposed) return;
                                disposed = true;
                                lifecycle.signal.removeEventListener('abort', dispose);
                                if (subscription) void subscription.dispose().catch(() => undefined);
                            };
                            lifecycle.signal.addEventListener('abort', dispose, { once: true });
                            void currentCredentials().then(credentials => {
                                if (disposed) return;
                                subscription = observeAccountChangeRows({
                                    token: credentials.token, serverUrl: accountBaseUrl(), kinds: ['pluginDomain'],
                                }, {
                                    onRows(rows) {
                                        if (disposed) return;
                                        let exactCursor: number | undefined;
                                        for (const hint of readPluginAccountCollectionWatchInvalidations(rows)) {
                                            if (hint.kind === 'reset') {
                                                deliverInvalidation(hint.changeCursor);
                                                return;
                                            }
                                            if (hint.pluginId !== lifecycle.pluginId
                                                || hint.collectionId !== collection.contract.collectionId) continue;
                                            if (hint.full) {
                                                deliverInvalidation(hint.changeCursor);
                                                return;
                                            }
                                            if (hint.contractDigest === collection.contract.contractDigest && hint.rowIds?.includes(row.data)) {
                                                exactCursor ??= hint.changeCursor;
                                            }
                                        }
                                        if (exactCursor !== undefined) deliverInvalidation(exactCursor, [row.data]);
                                    },
                                    onError: dispose,
                                });
                            }).catch(dispose);
                            if (initialCurrentness !== undefined) void initialCurrentness.catch(dispose);
                            return Object.freeze({ dispose });
                        }
                        const indexSelection = 'kind' in requestInput ? undefined : (() => {
                            const index = collection.contract.indexes.find(index => index.id === requestInput.index)!;
                            const prefixes = requestInput.prefixes ?? [requestInput.prefix ?? []];
                            try {
                                return { indexId: index.id, prefixes: prefixes.map(prefix => {
                                    if (prefix.length > index.fields.length) throw new Error('Invalid index prefix');
                                    const encoded = encodePluginCollectionIndexTuplePrefixV1({ fields: prefix.map((value, position) => {
                                        const field = index.fields[position]!;
                                        return { value, direction: field.direction,
                                            kind: getPluginCollectionScalarKindV1({ schema: collection.contract.schema, field: field.field }) };
                                    }) });
                                    return Buffer.from(encoded).toString('hex');
                                }) };
                            } catch {
                                throw dataError(COLLECTION_INVALID_VALUE_CODE, 'Collection watch has an invalid index prefix');
                            }
                        })();
                        let disposed = false;
                        let upstreamDispose: (() => void) | null = null;
                        const dispose = (): void => {
                            if (disposed) return;
                            disposed = true;
                            lifecycle.signal.removeEventListener('abort', dispose);
                            upstreamDispose?.();
                        };
                        lifecycle.signal.addEventListener('abort', dispose, { once: true });
                        const recordedQuery = latestQueryCursorByCollectionKey.get(
                            collectionQueryCursorKey(collection.contract),
                        );
                        const startingCursor = recordedQuery?.accountScopeKey === accountScopeKey
                            ? recordedQuery.changeCursor
                            : undefined;
                        const start = (): void => {
                            if (disposed) return;
                            upstreamDispose = subscribeChanges({
                                accountScopeKey,
                                pluginId: lifecycle.pluginId,
                                collectionId: collection.contract.collectionId,
                                contractDigest: collection.contract.contractDigest,
                                ...(row?.success ? { rowId: row.data } : {}),
                                ...(indexSelection ? { indexSelection } : {}),
                                ...(startingCursor !== undefined ? { startingCursor } : {}),
                            }, (hint) => {
                                if (disposed) return;
                                const deliverHint = (): void => {
                                    if (disposed || resolveBoundScopeKey() !== accountScopeKey) {
                                        dispose();
                                        return;
                                    }
                                    if (hint.kind === 'reset') {
                                        deliverInvalidation(hint.changeCursor);
                                    } else if (
                                        hint.pluginId === lifecycle.pluginId
                                        && hint.collectionId === collection.contract.collectionId
                                        && hint.contractDigest === collection.contract.contractDigest
                                    ) {
                                        deliverInvalidation(hint.changeCursor, hint.full ? undefined : hint.rowIds);
                                    }
                                };
                                let currentness: void | Promise<void>;
                                try {
                                    currentness = needsLocalAdmission
                                        ? currentCredentials().then(() => undefined)
                                        : checkBoundCurrent(lifecycle);
                                } catch {
                                    dispose();
                                    return;
                                }
                                if (currentness === undefined) {
                                    deliverHint();
                                } else {
                                    void currentness.then(deliverHint, () => {
                                        dispose();
                                    });
                                }
                            });
                            if (disposed) upstreamDispose();
                            // A flip just after initial admission still closes
                            // the live observer, even when no change hint
                            // arrives to trigger the callback guard above.
                            try {
                                const currentness = checkBoundCurrent(lifecycle);
                                if (currentness !== undefined) {
                                    void currentness.catch(() => {
                                        dispose();
                                    });
                                }
                            } catch {
                                dispose();
                            }
                        };
                        if (needsLocalAdmission) {
                            void currentCredentials().then(start, dispose);
                        } else {
                            start();
                        }
                        if (initialCurrentness !== undefined) {
                            void initialCurrentness.catch(() => {
                                dispose();
                            });
                        }
                        return Object.freeze({ dispose });
                    },
                });
                boundCollections.set(definition, bound);
                return bound;
            };

            return Object.freeze({
                kv: createAccountKvScope(),
                collection: bindDeclaredCollection,
            });
        },
    });
    return host;
}
