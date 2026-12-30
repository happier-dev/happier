import type {
    PluginContributionRef,
} from '../plugins/registration/contracts.js';
import type {
    ConnectedAccountAuthenticationContext as PluginConnectedAccountAuthenticationContext,
    ConnectedAccountOAuthBeginRequest,
    ConnectedAccountOAuthCompletion as PluginConnectedAccountOAuthCompletion,
    ConnectedAccountOAuthBeginResult,
    ConnectedAccountDeviceBeginResult,
    ConnectedAccountAuthCompletionResult,
    ConnectedAccountDevicePollResult,
    ConnectedAccountReconciliationResult,
    ConnectedAccountStageAccountConfiguration,
    ConnectedAccountManualInput,
} from './authenticationTypes.js';
import { applyConnectedAccountConfigurationFields, type ConnectedAccountConfigurationOwner, type ConnectedAccountConfigurationRecord } from './configurationOwner.js';
import { resolveConnectedAccountAttemptTransactionExpiry, type ConnectedAccountAttemptTransactionRecord, type PendingConnectedAccountAttemptTransaction } from './attemptTransactionApi.js';
import { type ConnectedAccountDirectExportContractV1, resolveConnectedAccountDirectExportContractV1, isConnectedAccountApiKeyModeV1, listConnectedAccountSecretCredentialKeysV1, nameNewConnectedAccountSecretV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { QualifiedConnectedAccountIdSchema, sameQualifiedConnectedAccountRef,
    connectedAccountSourceCustodyV1Equal, type ConnectedAccountSourceCustodyV1 } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { isQualifiedConnectedAccountProfileActiveV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { PluginConnectedAccountAuthenticationModeV2, PluginConnectedAccountConfigurationFieldV2, QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import type { MachineTargetV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { areConnectedAccountManualFieldsValidV1 } from '@happier-dev/protocol/connect/execute-configuration-action';
import { normalizeLegacyConnectedServiceUxDiagnosticCode } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { formatBrokerOAuthAppReturnV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { resolveConnectedAccountOAuthCallbackUrlV1 } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import type { ConnectedAccountDaemonCommand, ConnectedAccountDaemonControlResponse, ConnectedAccountOAuthDenialDiagnostic } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';

import { ConnectedAccountAuthenticationModeUnavailableError, ConnectedAccountRuntimeInvocationNotStartedError } from './runtimeInvocationError.js';
import { projectConnectedAccountFailure } from './failureProjection.js';
import type { PluginDiagnosticData } from '../plugins/errors.js';
import { readPluginFetchTransportFailure } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import type { SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ConnectedAccountManualAttemptBasis } from './manualAttemptDraft.js';

type MaybePromise<T> = T | Promise<T>;
type PluginConnectedAccountCredentialStore =
    PluginConnectedAccountAuthenticationContext['attemptCredentials'];
type PluginConnectedAccountRuntimeConfiguration =
    PluginConnectedAccountAuthenticationContext['configuration'];
type PluginConnectedAccountRef = Extract<
    PluginConnectedAccountAuthenticationContext['attempt'],
    { kind: 'reconnect' }
>['account'];

export type ConnectedAccountAttemptSettlementResult =
    | Readonly<{ status: 'connected'; account: PluginConnectedAccountRef }>
    | Readonly<{ status: 'conflict' | 'rejected' | 'unavailable'; code: string; diagnostic?: PluginDiagnosticData }>;
export type ConnectedAccountOAuthCallbackCompletion = Extract<ConnectedAccountDaemonCommand, { operation: 'completeOAuth' }>['completion'];

export type ConnectedAccountAttemptConfigurationAdmission =
    | Readonly<{
        status: 'ready';
        snapshot: PluginConnectedAccountRuntimeConfiguration;
        /**
         * Opaque full-replacement account configuration staged for the first credential settlement.
         * The attempt owner never opens this envelope.
         */
        stagedAccountConfigurationContent?: unknown;
    }>
    | Readonly<{
        status: 'configurationRequired';
        target: PluginConnectedAccountRuntimeConfiguration['target'];
        missingFieldIds: readonly string[];
    }>
    | Readonly<{
        status: 'conflict' | 'unavailable';
        code: string;
    }>;

export type ConnectedAccountAttemptModeAdmission = Readonly<{
    service: PluginContributionRef;
    serviceName?: string;
    descriptor: PluginConnectedAccountAuthenticationModeV2;
    authenticationModeCardinality?: 'single' | 'multiple';
    /** Process-local fence for provider callbacks; never persisted. */
    occurrenceId: string;
    /** Durable byte/source authority used to restore the attempt after restart. */
    sourceCustody: ConnectedAccountSourceCustodyV1;
    /** Retains the admitted executable and form contract until attempt cleanup. */
    runtimeCustody?: Readonly<{
        invoke(input: ConnectedAccountAttemptProviderInvocation): Promise<unknown>;
        release(): Promise<void>;
    }>;
}>;

export type ConnectedAccountAttemptProviderOperation =
    | Readonly<{
        kind: 'beginOAuth';
        request: ConnectedAccountOAuthBeginRequest;
    }>
    | Readonly<{ kind: 'beginDevice' }>
    | Readonly<{ kind: 'submitManual'; fields: Readonly<Record<string, string>> }>
    | Readonly<{ kind: 'completeOAuth'; completion: PluginConnectedAccountOAuthCompletion }>
    | Readonly<{ kind: 'pollDevice' }>
    | Readonly<{ kind: 'reconcile' }>
    | Readonly<{ kind: 'cancel' }>;

type AuthenticationAttemptContext = Pick<
    PluginConnectedAccountAuthenticationContext,
    'service' | 'attempt' | 'configuration' | 'attemptCredentials'
> & Readonly<{
    stageAccountConfiguration?: ConnectedAccountStageAccountConfiguration;
}>;

export type ConnectedAccountAttemptProviderInvocation = Readonly<{
    admission: ConnectedAccountAttemptModeAdmission & Readonly<{ modeId: string }>;
    operation: ConnectedAccountAttemptProviderOperation;
    context: AuthenticationAttemptContext;
    /** Private host timing evidence, captured before runtime completion and cleanup. */
    onInvocationStarted?(invokedAtMs: number): void;
    signal?: AbortSignal;
}>;

type ProviderResult =
    | ConnectedAccountOAuthBeginResult
    | ConnectedAccountDeviceBeginResult
    | ConnectedAccountAuthCompletionResult
    | ConnectedAccountDevicePollResult
    | ConnectedAccountReconciliationResult;

type ValidatedProviderResult = ProviderResult & Readonly<{
    failureClass?: 'rateLimit';
    retryNotBeforeMs?: number;
}>;

export type AcquiredConnectedAccountCompletionObservation = Readonly<{
    snapshot: NonNullable<Extract<ConnectedAccountAuthCompletionResult, { status: 'connected' }>['completionObservation']>;
    acquiredAtMs: number;
}>;

export type ConnectedAccountAttemptSettlementRequest = Readonly<{
    intent: 'connect' | 'reconnect';
    service: PluginContributionRef;
    accountId: string;
    authenticationModeId: string;
    credentialKind?: QualifiedConnectedAccountCredentialSnapshotV4['metadata']['kind'];
    includesApiKey?: true;
    accessMode?: QualifiedConnectedAccountCredentialSnapshotV4['metadata']['accessMode'];
    directExportContract?: ConnectedAccountDirectExportContractV1 | null;
    contributionContractVersion?: string;
    expectedCredentialRevision: string | null;
    expectedCredentialConfigurationRevision: string | null;
    expectedConfigurationRevision: string;
    sourceCustody: ConnectedAccountSourceCustodyV1;
    stagedCredentials: Readonly<Record<string, string>>;
    /** Declared manual keys keep stable resource identities across uncertain settlement. */
    credentialSecretResources?: Readonly<Record<string, Readonly<{ resourceId: string; displayName: string }>>>;
    credentialSecretRefs?: Readonly<Record<string, SharedSavedSecretReferenceSelectionV1>>;
    stagedAccountConfigurationContent?: unknown;
    providerIdentity?: QualifiedConnectedAccountCredentialSnapshotV4['metadata']['providerIdentity'];
    scopeSelection?: QualifiedConnectedAccountCredentialSnapshotV4['metadata']['scopeSelection'];
    authenticationProvenance?: QualifiedConnectedAccountCredentialSnapshotV4['metadata']['authenticationProvenance'];
    /** Invocation-local only; the prepared durable settlement never contains this observation. */
    completionObservation?: AcquiredConnectedAccountCompletionObservation;
    displayName: string;
    scopes: readonly string[];
}>;

export type ConnectedAccountDeviceTransactionSnapshot = Readonly<{
    attemptId: string;
    createdAtMs: number;
    intent: 'connect' | 'reconnect';
    service: PluginContributionRef;
    account?: PluginConnectedAccountRef;
    modeId: string;
    sourceCustody: ConnectedAccountSourceCustodyV1;
    expectedCredentialRevision: string | null;
    expectedCredentialConfigurationRevision: string | null;
    expectedConfigurationRevision: string;
    expiresAtMs: number;
    pollIntervalMs: number;
    nextPollAtMs: number;
    verificationUri: string;
    verificationUriComplete?: string;
    userCode?: string;
    stagedCredentials: Readonly<Record<string, string>>;
    stagedAccountConfigurationContent?: unknown;
    preparedSettlement?: Omit<ConnectedAccountAttemptSettlementRequest, 'completionObservation'>;
}>;

export type ConnectedAccountOAuthTransactionSnapshot = Readonly<{
    attemptId: string;
    createdAtMs: number;
    intent: 'connect' | 'reconnect';
    service: PluginContributionRef;
    account?: PluginConnectedAccountRef;
    modeId: string;
    sourceCustody: ConnectedAccountSourceCustodyV1;
    expectedCredentialRevision: string | null;
    expectedCredentialConfigurationRevision: string | null;
    expectedConfigurationRevision: string;
    phase: 'starting' | 'awaitingOAuth' | 'configurationRequired' | 'outcomeUnknown';
    configurationFields?: readonly PluginConnectedAccountConfigurationFieldV2[];
    authenticationProvenance?: ConnectedAccountAttemptSettlementRequest['authenticationProvenance'];
    authorizationUrl?: string;
    issuer?: string;
    issuerResponseParameterRequired?: boolean;
    expiresAtMs?: number;
    stagedCredentials: Readonly<Record<string, string>>;
    stagedAccountConfigurationContent?: unknown;
    preparedSettlement?: Omit<ConnectedAccountAttemptSettlementRequest, 'completionObservation'>;
}>;

export type ConnectedAccountOAuthTransaction = Readonly<{
    request: ConnectedAccountOAuthBeginRequest;
    expiresAtMs?: number;
    snapshot?: ConnectedAccountOAuthTransactionSnapshot;
    acknowledge?(
        snapshot: ConnectedAccountOAuthTransactionSnapshot,
    ): MaybePromise<void>;
    acceptCompletion<Completion extends ConnectedAccountOAuthCallbackCompletion>(
        completion: Completion,
    ): MaybePromise<Completion & { pkceVerifier: string }>;
    close(): MaybePromise<void>;
}>;

export type ConnectedAccountOAuthTransactionOwner = Readonly<{
    create(input: Readonly<{
        attemptId: string;
        service: PluginContributionRef;
        snapshot: ConnectedAccountOAuthTransactionSnapshot;
        callbackUrl?: string;
    }>): Promise<ConnectedAccountOAuthTransaction>;
    read?(
        attemptId: string,
        record?: ConnectedAccountAttemptTransactionRecord,
    ): MaybePromise<
        (ConnectedAccountOAuthTransaction & Readonly<{
            snapshot: ConnectedAccountOAuthTransactionSnapshot;
        }>)
        | null
    >;
}>;

export type ConnectedAccountDeviceTransactionOwner = Readonly<{
    acknowledge(input: ConnectedAccountDeviceTransactionSnapshot): MaybePromise<void>;
    read(attemptId: string, record?: ConnectedAccountAttemptTransactionRecord): MaybePromise<ConnectedAccountDeviceTransactionSnapshot | null>;
    clear(attemptId: string): MaybePromise<void>;
}>;

export type ConnectedAccountAttemptAddressSnapshot = Readonly<{
    attemptId: string;
    kind: 'manual' | 'oauth' | 'device';
    phase: 'configurationRequired' | 'awaitingManual' | 'starting';
    createdAtMs: number;
    intent: 'connect' | 'reconnect';
    service: PluginContributionRef;
    modeId: string;
    manual?: ConnectedAccountManualAttemptBasis;
}>;

export type ConnectedAccountAttemptAddressOwner = Readonly<{
    acknowledge(snapshot: ConnectedAccountAttemptAddressSnapshot, createOnly?: true): Promise<Readonly<{ expiresAtMs: number }>>;
    read(attemptId: string): Promise<ConnectedAccountAttemptTransactionRecord | null>;
    readManualDraft?(record: ConnectedAccountAttemptTransactionRecord): Promise<ConnectedAccountManualAttemptBasis | null>;
    readConfiguration?(record: ConnectedAccountAttemptTransactionRecord): Promise<ConnectedAccountConfigurationRecord | null>;
    replaceConfiguration?(input: Readonly<{
        attemptId: string;
        record: ConnectedAccountAttemptTransactionRecord;
        configuration: ConnectedAccountConfigurationRecord;
    }>): Promise<void>;
    clear(attemptId: string): MaybePromise<void>;
}>;

function hasRestorableTransaction(input: Readonly<{
    kind: ConnectedAccountAttemptTransactionRecord['kind'];
    phase: ConnectedAccountAttemptTransactionRecord['scope']['phase'];
}>): boolean {
    return input.kind === 'manual'
        ? input.phase === 'awaitingManual' || input.phase === 'configurationRequired'
        : input.kind === 'oauth' || (input.kind === 'device' && input.phase !== 'configurationRequired');
}

export type ConnectedAccountAttemptResponse =
    | Readonly<{ status: 'starting'; attemptId: string }>
    | Readonly<{ status: 'awaitingManual'; attemptId: string }>
    | Readonly<{
        status: 'awaitingOAuth';
        attemptId: string;
        authorizationUrl?: string;
        brokerEntryDigest?: string;
        callbackUrl: string;
        expiresAtMs?: number;
    }>
    | Readonly<{
        status: 'awaitingDeviceAuthorization';
        attemptId: string;
        verificationUri?: string;
        verificationUriComplete?: string;
        userCode?: string;
        expiresAtMs?: number;
        pollIntervalMs?: number;
    }>
    | Readonly<{
        status: 'configurationRequired';
        attemptId?: string;
        target: PluginConnectedAccountRuntimeConfiguration['target'];
        missingFieldIds: readonly string[];
    }>
    | Readonly<{ status: 'pending'; attemptId: string; retryAfterMs: number }>
    | Readonly<{ status: 'outcomeUnknown'; attemptId: string; diagnostic: unknown }>
    | Readonly<{ status: 'reconnectRequired'; attemptId: string; code: string; diagnostic?: unknown }>
    | Readonly<{ status: 'connected'; attemptId: string; account: PluginConnectedAccountRef; includesApiKey?: true;
        accessMode?: ConnectedAccountAttemptSettlementRequest['accessMode'] }>
    | Readonly<{ status: 'cancelled'; attemptId: string }>
    | Readonly<{
        status: 'cleanupPending';
        attemptId: string;
        code: 'connected_account_attempt_cleanup_pending';
    }>
    | Readonly<{
        status: 'rejected' | 'unavailable';
        attemptId?: string;
        code: string;
        diagnostic?: unknown;
        failureClass?: 'rateLimit';
        retryNotBeforeMs?: number;
    }>
    | Readonly<{
        status: 'conflict';
        attemptId?: string;
        code: string;
        diagnostic?: unknown;
    }>;

type AttemptResponse = ConnectedAccountAttemptResponse;

type InstalledOAuthAttempt = Readonly<{
    authorizationUrl: string;
    callbackUrl: string;
    entryDigest: string;
    complete(returnUrl: string): Promise<PluginConnectedAccountRef>;
    close(): void;
}>;

type ActiveStoredAttempt = {
    id: string;
    active: boolean;
    createdAtMs: number;
    intent: 'connect' | 'reconnect';
    account: PluginConnectedAccountRef | null;
    expectedProviderIdentity?: QualifiedConnectedAccountCredentialSnapshotV4['metadata']['providerIdentity'];
    expectedCredentialRevision: string | null;
    expectedCredentialConfigurationRevision: string | null;
    admission: ConnectedAccountAttemptModeAdmission & Readonly<{ modeId: string }>;
    configuration: Extract<ConnectedAccountAttemptConfigurationAdmission, { status: 'ready' }> | null;
    credentials: ReturnType<typeof createAttemptCredentialStore>;
    manualSubmission?: Pick<ConnectedAccountManualInput, 'selectedSecrets' | 'savedSecretName'>;
    pendingDurableOperations: number;
    preparedSettlement: Omit<ConnectedAccountAttemptSettlementRequest, 'completionObservation'> | null;
    completionObservation?: ConnectedAccountAttemptSettlementRequest['completionObservation'];
    preparedSettlementAcknowledged: boolean;
    decisiveSettlement: Promise<AttemptResponse> | null;
    providerStart?: Readonly<{ promise: Promise<AttemptResponse>; settle(response: AttemptResponse): void }>;
    oauthTransaction: ConnectedAccountOAuthTransaction | null;
    oauthExpiresAtMs: number | null;
    installedOAuth?: InstalledOAuthAttempt;
    /** Acknowledged addressed-record lifetime; never a new provider deadline. */
    addressExpiresAtMs?: number;
    oauthAuthorizationUrl: string | null;
    oauthIssuer?: string;
    oauthIssuerResponseParameterRequired?: boolean;
    configurationFields?: readonly PluginConnectedAccountConfigurationFieldV2[];
    authenticationProvenance?: ConnectedAccountAttemptSettlementRequest['authenticationProvenance'];
    device: {
        expiresAtMs: number;
        pollIntervalMs: number;
        nextPollAtMs: number;
        verificationUri: string;
        verificationUriComplete?: string;
        userCode?: string;
    } | null;
    phase:
        | 'configurationRequired'
        | 'starting'
        | 'awaitingManual'
        | 'awaitingOAuth'
        | 'awaitingDeviceAuthorization'
        | 'inFlight'
        | 'outcomeUnknown'
        | 'reconnectRequired'
        | 'connected'
        | 'cancelled'
        | 'rejected';
    lastResponse: AttemptResponse | null;
    cleanupTerminalResponse: null;
    terminalResponseCustody?: { released: boolean };
};

type AttemptTarget = Readonly<{
    intent: 'connect' | 'reconnect';
    service: PluginContributionRef;
    account: PluginConnectedAccountRef | null;
    expectedProviderIdentity?: QualifiedConnectedAccountCredentialSnapshotV4['metadata']['providerIdentity'];
    modeId: string;
    expectedCredentialRevision: string | null;
    expectedCredentialConfigurationRevision: string | null;
    expectedConfigurationRevision?: string;
}>;

type RestoringStoredAttempt = {
    id: string;
    active: boolean;
    createdAtMs: number;
    credentials: ReturnType<typeof createAttemptCredentialStore>;
    pendingDurableOperations: number;
    oauthTransaction: ConnectedAccountOAuthTransaction | null;
    phase: 'restoring';
    lastResponse: Extract<AttemptResponse, { status: 'pending' }>;
    cleanupTerminalResponse: null;
    runtimeCustody?: ConnectedAccountAttemptModeAdmission['runtimeCustody'];
    terminalResponseCustody?: { released: boolean };
};

type CleanupPendingStoredAttempt = {
    id: string;
    active: false;
    createdAtMs: number;
    credentials: ReturnType<typeof createAttemptCredentialStore>;
    pendingDurableOperations: number;
    oauthTransaction: ConnectedAccountOAuthTransaction | null;
    phase: 'cleanupPending';
    lastResponse: Extract<AttemptResponse, { status: 'cleanupPending' }>;
    cleanupTerminalResponse: AttemptResponse;
    logService: PluginContributionRef | null;
    settlementPrepared: boolean;
    cleanupPromise: Promise<void> | null;
    runtimeCustody?: ConnectedAccountAttemptModeAdmission['runtimeCustody'];
    terminalResponseCustody: { released: boolean };
    cleanupTargets: Readonly<{
        oauthTransaction: boolean;
        deviceTransaction: boolean;
        addressTransaction: boolean;
        configuration: boolean;
    }>;
    cleanupTargetRevisions: Readonly<{
        oauthTransaction: number;
        deviceTransaction: number;
        addressTransaction: number;
        configuration: number;
    }>;
};

type StoredAttempt =
    | ActiveStoredAttempt
    | RestoringStoredAttempt
    | CleanupPendingStoredAttempt;

function sameService(left: PluginContributionRef, right: PluginContributionRef): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

type ProviderIdentity = NonNullable<QualifiedConnectedAccountCredentialSnapshotV4['metadata']['providerIdentity']>;

function sameProviderAccount(current: ProviderIdentity | undefined, incoming: ProviderIdentity): boolean {
    return current?.accountId === incoming.accountId
        && (current?.organizationId ?? null) === (incoming.organizationId ?? null);
}

export function listConnectedAccountProfilesMatchingProviderIdentity(
    profiles: readonly QualifiedConnectedAccountProfileV4[],
    service: PluginContributionRef,
    identity: ProviderIdentity,
): QualifiedConnectedAccountProfileV4[] {
    return profiles.filter(profile => sameService(profile.ref.service, service)
        && sameProviderAccount(profile.providerIdentity, identity))
        .sort((left, right) => left.ref.accountId.localeCompare(right.ref.accountId));
}

function snapshotSourceMatchesAdmission(
    snapshot: ConnectedAccountOAuthTransactionSnapshot | ConnectedAccountDeviceTransactionSnapshot,
    admission: ConnectedAccountAttemptModeAdmission,
): boolean {
    return connectedAccountSourceCustodyV1Equal(snapshot.sourceCustody, admission.sourceCustody);
}

/**
 * Classifies a rejected `runtime.admit` / `runtime.isCurrent` call.
 *
 * The contribution registry answers a retired or disposed generation with the
 * typed `ConnectedAccountRuntimeInvocationNotStartedError` instead of an
 * absent lease, so a caller can tell "reload and retry" from "this generation
 * has no usable runtime for the service". Discarding the error collapses both
 * into `connected_account_runtime_unavailable` and hides that fact from the
 * connect surface. The typed error maps onto the same drift response this
 * owner already returns when the non-throwing currentness check reports the
 * admission is stale. A missing mode retains its typed admission refusal so
 * placement can delegate to a selected Machine. Other rejections stay unavailable
 * with their own typed code and cause (an untyped one is `connected_account_runtime_unavailable`).
 * These outcomes admit no attempt, so the reason becomes legible without loosening
 * fail-closed admission.
 */
function runtimeAdmissionFailure(error: unknown): Readonly<{
    status: 'conflict' | 'unavailable';
    code: string;
    diagnostic?: PluginDiagnosticData;
}> {
    if (error instanceof ConnectedAccountAuthenticationModeUnavailableError) {
        return { status: 'unavailable', code: error.code };
    }
    if (error instanceof ConnectedAccountRuntimeInvocationNotStartedError) return { status: 'conflict', code: error.code };
    const { code, diagnostic } = projectConnectedAccountFailure(error, {
        code: { fallback: 'connected_account_runtime_unavailable' }, phase: 'connected_account.admission' });
    return { status: 'unavailable', code, ...(diagnostic ? { diagnostic } : {}) };
}

function internalAttemptFailure(error: unknown, attemptId: string, phase: string): AttemptResponse {
    return {
        status: 'unavailable',
        attemptId,
        ...projectConnectedAccountFailure(error, {
            code: { outcome: 'connected_account_attempt_internal_unavailable' }, phase,
        }),
    };
}

function createAttemptCredentialStore(): PluginConnectedAccountCredentialStore & Readonly<{
    snapshot(): Readonly<Record<string, string>>;
    clear(): void;
}> {
    const values = new Map<string, string>();
    return Object.freeze({
        async get(key: string) {
            return values.get(key) ?? null;
        },
        async set(key: string, value: string) {
            values.set(key, value);
        },
        async delete(key: string) {
            values.delete(key);
        },
        snapshot() {
            return Object.freeze(Object.fromEntries(values));
        },
        clear() {
            values.clear();
        },
    });
}

function diagnosticCode(diagnostic: unknown, fallback: string): string {
    if (
        typeof diagnostic === 'object'
        && diagnostic !== null
        && 'code' in diagnostic
        && typeof diagnostic.code === 'string'
        && diagnostic.code.length > 0
    ) {
        return normalizeLegacyConnectedServiceUxDiagnosticCode(diagnostic.code);
    }
    return fallback;
}

function isCanonicalAccountId(value: unknown): value is string {
    const parsed = QualifiedConnectedAccountIdSchema.safeParse(value);
    return parsed.success && parsed.data === value;
}

function snapshotProviderResult(value: unknown): ValidatedProviderResult {
    // Registration owns the typed SDK ABI; this copy only detaches attempt custody.
    return structuredClone(value) as ValidatedProviderResult;
}

function isInitialProviderEndpointUnreachable(
    error: unknown,
    operation: ConnectedAccountAttemptProviderOperation,
    signal?: AbortSignal,
): boolean {
    if (
        (operation.kind !== 'beginOAuth' && operation.kind !== 'beginDevice')
        || signal?.aborted
    ) {
        return false;
    }
    const cause = readPluginFetchTransportFailure(error);
    return cause !== null && cause.errorClass !== 'AbortError';
}

export class ConnectedAccountAttemptCleanupError extends Error {
    readonly code = 'connected_account_attempt_cleanup_pending';
    readonly attemptId: string;

    constructor(attemptId: string) {
        super('Connected-account attempt cleanup is pending');
        this.name = 'ConnectedAccountAttemptCleanupError';
        this.attemptId = attemptId;
    }
}

export function createConnectedAccountAuthenticationAttemptOwner(params: Readonly<{
    createAttemptId(): string;
    createAccountId(): string;
    createSavedSecretResourceId?(): MaybePromise<string>;
    readSelectedSecrets?(selections: NonNullable<ConnectedAccountManualInput['selectedSecrets']>, signal?: AbortSignal): Promise<Readonly<Record<string, string>>>;
    now(): number;
    /** The Home's advertised web app (`capabilities.server.webappUrl`), whose relay a mode without its own callback uses. */
    readHomeWebappUrl?(): MaybePromise<string | undefined>;
    resolveExecutionMachine?(): MachineTargetV1 | null;
    onBackgroundTransition?(input: Readonly<{
        response: ConnectedAccountAttemptResponse;
        service: PluginContributionRef;
        settlementPhase: 'notPrepared' | 'prepared' | 'cleanupPending' | 'settled';
    }>): void;
    accounts: Readonly<{
        listProfiles?(service: PluginContributionRef): Promise<readonly QualifiedConnectedAccountProfileV4[]>;
        findByProviderIdentity?(input: Readonly<{
            service: PluginContributionRef;
            providerIdentity: NonNullable<QualifiedConnectedAccountCredentialSnapshotV4['metadata']['providerIdentity']>;
            /** Private staged grant material; never serialized or published. */
            stagedCredentials: Readonly<Record<string, string>>;
        }>): Promise<QualifiedConnectedAccountProfileV4 | null>;
        readExact(account: PluginConnectedAccountRef): Promise<Readonly<{
            account: PluginConnectedAccountRef;
            authenticationModeId: string;
            credentialRevision: string;
            configurationRevision: string | null;
            providerIdentity?: QualifiedConnectedAccountCredentialSnapshotV4['metadata']['providerIdentity'];
        }> | null>;
    }>;
    configuration: Readonly<{
        admit(input: Readonly<{
            intent: 'connect' | 'reconnect';
            service: PluginContributionRef;
            account?: PluginConnectedAccountRef;
            mode: PluginConnectedAccountAuthenticationModeV2;
            attemptId?: string;
            expectedConfigurationRevision?: string;
            occurrenceId: string;
            sourceCustody: ConnectedAccountSourceCustodyV1;
        }>): Promise<ConnectedAccountAttemptConfigurationAdmission>;
        isCurrent(
            snapshot: PluginConnectedAccountRuntimeConfiguration,
        ): MaybePromise<boolean>;
        destroyAttempt?(attemptId: string): MaybePromise<void>;
        stageAccountConfiguration?: ConnectedAccountConfigurationOwner['stageAccountConfiguration'];
    }>;
    runtime: Readonly<{
        admit(input: Readonly<{
            service: PluginContributionRef;
            modeId: string;
        }>): Promise<ConnectedAccountAttemptModeAdmission>;
        isCurrent(admission: ConnectedAccountAttemptModeAdmission): MaybePromise<boolean>;
        invoke(input: ConnectedAccountAttemptProviderInvocation): Promise<unknown>;
    }>;
    assertEffectfulOperationAllowed?(input: Readonly<{
        intent: 'connect' | 'reconnect';
        service: PluginContributionRef;
        attemptId: string;
        authenticationModeId: string;
        authenticationModeCardinality?: 'single' | 'multiple';
        configurationState: 'unconfigured' | 'configured';
    }>): MaybePromise<void>;
    oauth: ConnectedAccountOAuthTransactionOwner;
    beginInstalledOAuth?(input: Readonly<{
        admission: ActiveStoredAttempt['admission'];
        ref: PluginConnectedAccountRef;
        configuration: NonNullable<ActiveStoredAttempt['configuration']>;
        expectedCredentialRevision: string | null;
        expectedConfigurationRevision: string | null;
    }>): Promise<InstalledOAuthAttempt | null>;
    attemptAddresses?: ConnectedAccountAttemptAddressOwner;
    deviceTransactions?: ConnectedAccountDeviceTransactionOwner;
    lateEvidence?: Readonly<{
        reconcile(input: Readonly<{
            attemptId: string;
            service: PluginContributionRef;
            account?: PluginConnectedAccountRef;
        }>): Promise<ProviderResult>;
    }>;
    settlement: Readonly<{
        settle(request: ConnectedAccountAttemptSettlementRequest, configuration?: ActiveStoredAttempt['configuration']): Promise<ConnectedAccountAttemptSettlementResult>;
        reconcile?(request: ConnectedAccountAttemptSettlementRequest, configuration?: ActiveStoredAttempt['configuration']): Promise<ConnectedAccountAttemptSettlementResult>;
    }>;
}>): Readonly<{
    selectResumableAttempts(attempts: readonly PendingConnectedAccountAttemptTransaction[]): Promise<
        Extract<ConnectedAccountDaemonControlResponse, { status: 'pendingAttempts' }>['attempts']
    >;
    ensureRestored(input: Readonly<{
        attemptId: string;
        record?: ConnectedAccountAttemptTransactionRecord;
        signal?: AbortSignal;
        forCancellation?: true;
    }>): Promise<AttemptResponse | null>;
    beginConnect(input: Readonly<{
        service: PluginContributionRef;
        modeId: string;
        expectedConfigurationRevision?: string;
    }>): Promise<AttemptResponse>;
    beginReconnect(input: Readonly<{
        account: PluginConnectedAccountRef;
        expectedConfigurationRevision?: string;
    }>): Promise<AttemptResponse>;
    continueConnect(input: Readonly<{
        attemptId: string;
        expectedConfigurationRevision?: string;
    }>): Promise<AttemptResponse>;
    resolveConfigurationControlTarget(input: Readonly<{
        attemptId: string;
        record?: ConnectedAccountAttemptTransactionRecord;
    }>): Promise<Readonly<{
        target: Extract<
            PluginConnectedAccountRuntimeConfiguration['target'],
            { kind: 'attempt' }
        >;
        mode: PluginConnectedAccountAuthenticationModeV2;
        occurrenceId: string;
        sourceCustody: ConnectedAccountSourceCustodyV1;
    }> | null>;
    resumeDevice(input: Readonly<{
        attemptId: string;
        record?: ConnectedAccountAttemptTransactionRecord;
        /** Generic restoration is passive; explicit resume keeps prepared settlement semantics. */
        restoreOnly?: boolean;
    }>): Promise<AttemptResponse>;
    submitManual(input: ConnectedAccountManualInput & Readonly<{
        attemptId: string;
        signal?: AbortSignal;
    }>): Promise<AttemptResponse>;
    completeOAuth(input: Readonly<{
        attemptId: string;
        completion: ConnectedAccountOAuthCallbackCompletion;
        signal?: AbortSignal;
    }>): Promise<AttemptResponse>;
    pollDevice(input: Readonly<{
        attemptId: string;
        signal?: AbortSignal;
    }>): Promise<AttemptResponse>;
    reconcile(input: Readonly<{
        attemptId: string;
        signal?: AbortSignal;
    }>): Promise<AttemptResponse>;
    cancel(input: Readonly<{ attemptId: string }>): Promise<AttemptResponse>;
    read(input: Readonly<{ attemptId: string; waitForProviderStart?: boolean; signal?: AbortSignal }>): Promise<AttemptResponse>;
    inspectObservability(attemptId: string): Readonly<{
        service: PluginContributionRef | null;
        settlementPhase: 'notPrepared' | 'prepared' | 'settling' | 'cleanupPending' | 'settled';
    }> | null;
    releaseTerminalResponse(attemptId: string): void;
    dispose(): void;
}> {
    const attempts = new Map<string, StoredAttempt>();
    const reservedAttemptIds = new Set<string>();
    const terminalResponses = new Map<string, Readonly<{
        response: AttemptResponse;
        service: PluginContributionRef | null;
        settlementPrepared: boolean;
        custody: { released: boolean };
    }>>();

    function unavailable(attemptId?: string): AttemptResponse {
        return {
            status: 'unavailable',
            ...(attemptId ? { attemptId } : {}),
            code: 'connected_account_attempt_not_found',
        };
    }

    async function destroyAttempt(
        attempt: StoredAttempt,
        terminalResponse: AttemptResponse,
        options?: Readonly<{
            skipOAuthTransactionCleanup?: boolean;
            skipDeviceTransactionCleanup?: boolean;
            skipAddressTransactionCleanup?: boolean;
            skipConfigurationCleanup?: boolean;
            retainTerminalResponse?: boolean;
        }>,
    ): Promise<void> {
        if (attempt.phase === 'cleanupPending') {
            await continueCleanupAttempt(attempt, options);
            return;
        }
        const current = attempts.get(attempt.id);
        if (current !== attempt) {
            if (current?.phase === 'cleanupPending') {
                await continueCleanupAttempt(current);
            }
            return;
        }
        attempt.active = false;
        if ('admission' in attempt) {
            attempt.installedOAuth?.close();
            attempt.providerStart?.settle(terminalResponse);
        }
        const cleanupAttempt: CleanupPendingStoredAttempt = {
            id: attempt.id,
            active: false,
            createdAtMs: attempt.createdAtMs,
            credentials: attempt.credentials,
            pendingDurableOperations: attempt.pendingDurableOperations,
            oauthTransaction: attempt.oauthTransaction,
            phase: 'cleanupPending',
            lastResponse: {
                status: 'cleanupPending',
                attemptId: attempt.id,
                code: 'connected_account_attempt_cleanup_pending',
            },
            cleanupTerminalResponse: terminalResponse,
            logService: 'admission' in attempt ? attempt.admission.service : null,
            settlementPrepared: 'preparedSettlement' in attempt && attempt.preparedSettlement !== null,
            cleanupPromise: null,
            runtimeCustody: 'admission' in attempt ? attempt.admission.runtimeCustody : attempt.runtimeCustody,
            terminalResponseCustody: attempt.terminalResponseCustody ??= { released: false },
            cleanupTargets: Object.freeze({
                oauthTransaction: options?.skipOAuthTransactionCleanup !== true,
                deviceTransaction: options?.skipDeviceTransactionCleanup !== true
                    && (('device' in attempt && attempt.device !== null)
                        || (attempt.phase === 'restoring' && attempt.oauthTransaction === null)),
                addressTransaction: options?.skipAddressTransactionCleanup !== true && 'addressExpiresAtMs' in attempt
                    && attempt.addressExpiresAtMs !== undefined
                    && attempt.oauthTransaction === null
                    && (!('device' in attempt) || attempt.device === null),
                configuration: options?.skipConfigurationCleanup !== true,
            }),
            cleanupTargetRevisions: Object.freeze({
                oauthTransaction:
                    options?.skipOAuthTransactionCleanup === true ? 0 : 1,
                deviceTransaction:
                    options?.skipDeviceTransactionCleanup === true ? 0 : 1,
                addressTransaction: 1,
                configuration:
                    options?.skipConfigurationCleanup === true ? 0 : 1,
            }),
        };
        attempts.set(attempt.id, cleanupAttempt);
        await continueCleanupAttempt(cleanupAttempt, options);
    }

    async function performCleanupAttempt(
        attempt: CleanupPendingStoredAttempt,
        options?: Readonly<{ retainTerminalResponse?: boolean }>,
    ): Promise<void> {
        attempt.credentials.clear();
        const cleanupTargets = attempt.cleanupTargets;
        const cleanupTargetRevisions = attempt.cleanupTargetRevisions;
        const oauthTransaction = attempt.oauthTransaction;
        const cleanupResults = await Promise.allSettled([
            Promise.resolve().then(async () => {
                if (cleanupTargets.oauthTransaction) {
                    await oauthTransaction?.close();
                }
            }),
            Promise.resolve().then(async () => {
                if (cleanupTargets.deviceTransaction) {
                    await params.deviceTransactions?.clear(attempt.id);
                }
            }),
            Promise.resolve().then(async () => {
                if (cleanupTargets.addressTransaction) {
                    await params.attemptAddresses?.clear(attempt.id);
                }
            }),
            Promise.resolve().then(async () => {
                if (cleanupTargets.configuration) {
                    await params.configuration.destroyAttempt?.(attempt.id);
                }
            }),
        ]);
        attempt.cleanupTargets = Object.freeze({
            oauthTransaction:
                attempt.cleanupTargetRevisions.oauthTransaction
                    !== cleanupTargetRevisions.oauthTransaction
                || (
                    cleanupTargets.oauthTransaction
                    && cleanupResults[0]?.status === 'rejected'
                ),
            deviceTransaction:
                attempt.cleanupTargetRevisions.deviceTransaction
                    !== cleanupTargetRevisions.deviceTransaction
                || (
                    cleanupTargets.deviceTransaction
                    && cleanupResults[1]?.status === 'rejected'
                ),
            addressTransaction:
                attempt.cleanupTargetRevisions.addressTransaction
                    !== cleanupTargetRevisions.addressTransaction
                || (cleanupTargets.addressTransaction
                    && cleanupResults[2]?.status === 'rejected'),
            configuration:
                attempt.cleanupTargetRevisions.configuration
                    !== cleanupTargetRevisions.configuration
                || (
                    cleanupTargets.configuration
                    && cleanupResults[3]?.status === 'rejected'
                ),
        });
        if (cleanupResults.some((result) => result.status === 'rejected')) {
            throw new ConnectedAccountAttemptCleanupError(attempt.id);
        }
        if (
            attempt.pendingDurableOperations > 0
            || attempt.cleanupTargets.oauthTransaction
            || attempt.cleanupTargets.deviceTransaction
            || attempt.cleanupTargets.addressTransaction
            || attempt.cleanupTargets.configuration
        ) {
            return;
        }
        await attempt.runtimeCustody?.release();
        if (attempts.get(attempt.id) === attempt) {
            attempts.delete(attempt.id);
            scheduleExpiryReclaim();
        }
        if (!attempt.terminalResponseCustody.released && options?.retainTerminalResponse !== false && !disposed) {
            terminalResponses.set(attempt.id, {
                response: attempt.cleanupTerminalResponse,
                service: attempt.logService,
                settlementPrepared: attempt.settlementPrepared,
                custody: attempt.terminalResponseCustody,
            });
        }
    }

    function continueCleanupAttempt(
        attempt: CleanupPendingStoredAttempt,
        options?: Readonly<{ retainTerminalResponse?: boolean }>,
    ): Promise<void> {
        if (attempt.cleanupPromise) return attempt.cleanupPromise;
        let resolveCleanup!: () => void;
        let rejectCleanup!: (reason: unknown) => void;
        const cleanupPromise = new Promise<void>((resolve, reject) => {
            resolveCleanup = resolve;
            rejectCleanup = reject;
        });
        attempt.cleanupPromise = cleanupPromise;
        void performCleanupAttempt(attempt, options).then(
            () => {
                if (attempts.get(attempt.id) === attempt) {
                    attempt.cleanupPromise = null;
                }
                resolveCleanup();
            },
            (error) => {
                if (attempts.get(attempt.id) === attempt) {
                    attempt.cleanupPromise = null;
                }
                rejectCleanup(error);
            },
        );
        return cleanupPromise;
    }

    async function expireAttemptIfNeeded(
        attempt: StoredAttempt,
    ): Promise<AttemptResponse | null> {
        if (
            attempt.phase === 'cleanupPending'
            || attempt.phase === 'restoring'
        ) return null;
        if (!isAttemptExpired(attempt)) return null;
        const response: AttemptResponse = {
            status: 'unavailable',
            attemptId: attempt.id,
            code: 'connected_account_attempt_expired',
        };
        await destroyAttempt(attempt, response);
        return response;
    }

    function attemptExpiryMs(attempt: StoredAttempt): number | null {
        if (attempt.phase === 'awaitingOAuth') return attempt.oauthExpiresAtMs;
        if (attempt.phase === 'awaitingDeviceAuthorization') return attempt.device?.expiresAtMs ?? null;
        return null;
    }

    function isAttemptExpired(attempt: StoredAttempt): boolean {
        if ((attempt.phase === 'awaitingManual' || attempt.phase === 'configurationRequired')
            && attempt.addressExpiresAtMs !== undefined) {
            return params.now() >= attempt.addressExpiresAtMs;
        }
        const expiresAtMs = attemptExpiryMs(attempt);
        return expiresAtMs !== null && params.now() >= expiresAtMs;
    }

    async function reclaimExpiredChallenges(): Promise<void> {
        for (const attempt of [...attempts.values()]) {
            if (attempts.get(attempt.id) !== attempt) continue;
            try {
                await expireAttemptIfNeeded(attempt);
            } catch (error) {
                if (!(error instanceof ConnectedAccountAttemptCleanupError)) {
                    throw error;
                }
            }
        }
    }

    // One timer closes expired provider challenges without unrelated traffic.
    // Manual work and entered/prepared effects have no host-invented deadline.
    let disposed = false;
    let expiryTimer: ReturnType<typeof setTimeout> | null = null;
    let expiryTimerTargetMs: number | null = null;

    function earliestLiveAttemptExpiryMs(): number | null {
        let earliest: number | null = null;
        for (const attempt of attempts.values()) {
            if (
                attempt.phase === 'cleanupPending'
                || attempt.phase === 'restoring'
            ) continue;
            const expiresAtMs = attemptExpiryMs(attempt);
            if (expiresAtMs === null) continue;
            if (earliest === null || expiresAtMs < earliest) {
                earliest = expiresAtMs;
            }
        }
        return earliest;
    }

    function clearExpiryTimer(): void {
        if (expiryTimer) {
            clearTimeout(expiryTimer);
        }
        expiryTimer = null;
        expiryTimerTargetMs = null;
    }

    function scheduleExpiryReclaim(): void {
        if (disposed) return;
        const earliest = earliestLiveAttemptExpiryMs();
        if (earliest === null) {
            clearExpiryTimer();
            return;
        }
        if (expiryTimer && expiryTimerTargetMs === earliest) return;
        clearExpiryTimer();
        const delayMs = Math.max(0, earliest - params.now());
        const timer = setTimeout(() => {
            expiryTimer = null;
            expiryTimerTargetMs = null;
            void reclaimExpiredChallenges()
                .then(() => {
                    if (!disposed) {
                        scheduleExpiryReclaim();
                    }
                })
                .catch(() => {
                    // Reclaim already isolates per-attempt cleanup failures;
                    // an unexpected failure stops automatic re-arming until
                    // the next admission or restoration arms the timer again.
                });
        }, delayMs);
        // Attempt reclamation must never keep a daemon process alive on its own.
        const timerHandle: unknown = timer;
        if (typeof timerHandle === 'object' && timerHandle !== null
            && 'unref' in timerHandle && typeof timerHandle.unref === 'function') {
            timerHandle.unref();
        }
        expiryTimer = timer;
        expiryTimerTargetMs = earliest;
    }

    async function reserveAttemptId(): Promise<string> {
        await reclaimExpiredChallenges();
        const attemptId = params.createAttemptId();
        if (!attemptId || attempts.has(attemptId) || reservedAttemptIds.has(attemptId)) {
            throw new Error('Connected-account attempt ids must be unique non-empty strings');
        }
        reservedAttemptIds.add(attemptId);
        return attemptId;
    }

    function installRestoration(attempt: RestoringStoredAttempt): boolean {
        if (
            !attempt.id
            || attempts.has(attempt.id)
            || reservedAttemptIds.has(attempt.id)
        ) {
            return false;
        }
        attempts.set(attempt.id, attempt);
        return true;
    }

    async function prepareReconnectTarget(account: PluginConnectedAccountRef) {
        const exact = await params.accounts.readExact(account);
        if (!exact || !sameQualifiedConnectedAccountRef(exact.account, account)) return null;
        return {
            intent: 'reconnect' as const,
            service: exact.account.service,
            account: exact.account,
            expectedProviderIdentity: exact.providerIdentity,
            modeId: exact.authenticationModeId,
            expectedCredentialRevision: exact.credentialRevision,
            expectedCredentialConfigurationRevision: exact.configurationRevision,
        };
    }

    async function admitTargetConfiguration(
        target: AttemptTarget,
        admission: ConnectedAccountAttemptModeAdmission,
        attemptId?: string,
        newAttempt?: true,
    ) {
        return await params.configuration.admit({
            intent: target.intent,
            service: target.service,
            ...(target.account ? { account: target.account } : {}),
            mode: admission.descriptor,
            occurrenceId: admission.occurrenceId,
            sourceCustody: admission.sourceCustody,
            ...(attemptId ? { attemptId } : {}),
            ...(newAttempt ? { newAttempt } : {}),
            ...(target.expectedConfigurationRevision
                ? { expectedConfigurationRevision: target.expectedConfigurationRevision }
                : {}),
        });
    }

    async function begin(input: AttemptTarget, restored?: Readonly<{
        attemptId: string; createdAtMs: number; expiresAtMs: number; sourceCustody: ConnectedAccountSourceCustodyV1;
        phase: 'awaitingManual' | 'configurationRequired';
    }>): Promise<AttemptResponse> {
        if (disposed) return unavailable();
        let admitted: ConnectedAccountAttemptModeAdmission;
        try {
            admitted = await params.runtime.admit({
                service: input.service,
                modeId: input.modeId,
            });
        } catch (error) {
            return runtimeAdmissionFailure(error);
        }
        let custodyTransferred = false;
        try {
        if (disposed) return unavailable();
        if (
            !sameService(admitted.service, input.service)
            || admitted.descriptor.id !== input.modeId
        ) {
            return {
                status: 'unavailable',
                code: 'connected_account_authentication_mode_mismatch',
            };
        }
        if (restored && (admitted.descriptor.kind !== 'manual'
            || !connectedAccountSourceCustodyV1Equal(admitted.sourceCustody, restored.sourceCustody))) {
            return { status: 'conflict', attemptId: restored.attemptId, code: 'connected_account_runtime_generation_changed' };
        }

        const needsAttemptTarget = (
            'configuration' in admitted.descriptor
            && admitted.descriptor.configuration?.scope === 'account'
        )
            && input.intent === 'connect';
        if (restored && (attempts.has(restored.attemptId) || reservedAttemptIds.has(restored.attemptId))) {
            return { status: 'conflict', attemptId: restored.attemptId, code: 'connected_account_attempt_in_progress' };
        }
        const reservedAttemptId = restored?.attemptId ?? (needsAttemptTarget
            ? await reserveAttemptId()
            : null);
        const newManualAttempt = !restored && admitted.descriptor.kind === 'manual' ? true : undefined;
        if (restored) reservedAttemptIds.add(restored.attemptId);
        let configuration: ConnectedAccountAttemptConfigurationAdmission;
        try {
            configuration = await admitTargetConfiguration(input, admitted, reservedAttemptId ?? undefined,
                newManualAttempt);
        } catch (error) {
            if (reservedAttemptId) {
                reservedAttemptIds.delete(reservedAttemptId);
                if (!restored) await params.configuration.destroyAttempt?.(reservedAttemptId);
            }
            throw error;
        }
        if (disposed) {
            if (reservedAttemptId) {
                reservedAttemptIds.delete(reservedAttemptId);
                if (!restored) await params.configuration.destroyAttempt?.(reservedAttemptId);
            }
            return unavailable();
        }
        // Saving complete values does not continue a retained configuration form.
        if (configuration.status !== 'ready' || restored?.phase === 'configurationRequired') {
            if (configuration.status === 'configurationRequired' || configuration.status === 'ready') {
                const response: AttemptResponse = {
                    status: 'configurationRequired',
                    ...(reservedAttemptId ? { attemptId: reservedAttemptId } : {}),
                    target: configuration.status === 'ready' ? configuration.snapshot.target : configuration.target,
                    missingFieldIds: configuration.status === 'ready' ? [] : Object.freeze([...configuration.missingFieldIds]),
                };
                if (reservedAttemptId) {
                    reservedAttemptIds.delete(reservedAttemptId);
                    const attempt: ActiveStoredAttempt = {
                        id: reservedAttemptId,
                        active: true,
                        createdAtMs: restored?.createdAtMs ?? params.now(),
                        ...(restored ? { addressExpiresAtMs: restored.expiresAtMs } : {}),
                        intent: input.intent,
                        account: input.account,
                        expectedProviderIdentity: input.expectedProviderIdentity,
                        expectedCredentialRevision: input.expectedCredentialRevision,
                        expectedCredentialConfigurationRevision:
                            input.expectedCredentialConfigurationRevision,
                        admission: Object.freeze({
                            ...admitted,
                            modeId: admitted.descriptor.id,
                        }),
                        configuration: null,
                        credentials: createAttemptCredentialStore(),
                        pendingDurableOperations: 0,
                        preparedSettlement: null,
                        preparedSettlementAcknowledged: false,
                        decisiveSettlement: null,
                        oauthTransaction: null,
                        oauthExpiresAtMs: null,
                        oauthAuthorizationUrl: null,
                        device: null,
                        phase: 'inFlight',
                        lastResponse: null,
                        cleanupTerminalResponse: null,
                    };
                    attempts.set(reservedAttemptId, attempt);
                    custodyTransferred = true;
                    const addressFailure = restored ? null : await acknowledgeAttemptAddress(attempt, 'configurationRequired',
                        { createOnly: newManualAttempt });
                    if (addressFailure) return addressFailure;
                    attempt.phase = 'configurationRequired';
                    attempt.lastResponse = response;
                    scheduleExpiryReclaim();
                }
                return response;
            }
            if (reservedAttemptId) {
                reservedAttemptIds.delete(reservedAttemptId);
                if (!restored) await params.configuration.destroyAttempt?.(reservedAttemptId);
            }
            return {
                status: configuration.status,
                code: configuration.code,
            };
        }
        if (
            input.expectedConfigurationRevision !== undefined
            && configuration.snapshot.revision !== input.expectedConfigurationRevision
        ) {
            if (reservedAttemptId) {
                reservedAttemptIds.delete(reservedAttemptId);
                if (!restored) await params.configuration.destroyAttempt?.(reservedAttemptId);
            }
            return {
                status: 'conflict',
                code: 'connected_account_configuration_changed',
            };
        }

        const attemptId = reservedAttemptId ?? await reserveAttemptId();
        if (disposed) {
            reservedAttemptIds.delete(attemptId);
            if (reservedAttemptId && !restored) await params.configuration.destroyAttempt?.(reservedAttemptId);
            return unavailable();
        }
        const phase = admitted.descriptor.kind === 'manual'
            ? 'awaitingManual'
            : admitted.descriptor.kind === 'oauthAuthorizationCode'
                ? 'awaitingOAuth'
                : 'awaitingDeviceAuthorization';
        const attempt: ActiveStoredAttempt = {
            id: attemptId,
            active: true,
            createdAtMs: restored?.createdAtMs ?? params.now(),
            ...(restored ? { addressExpiresAtMs: restored.expiresAtMs } : {}),
            intent: input.intent,
            account: input.account,
            expectedProviderIdentity: input.expectedProviderIdentity,
            expectedCredentialRevision: input.expectedCredentialRevision,
            expectedCredentialConfigurationRevision:
                input.expectedCredentialConfigurationRevision,
            admission: Object.freeze({
                ...admitted,
                modeId: admitted.descriptor.id,
            }),
            configuration,
            credentials: createAttemptCredentialStore(),
            pendingDurableOperations: 0,
            preparedSettlement: null,
            preparedSettlementAcknowledged: false,
            decisiveSettlement: null,
            oauthTransaction: null,
            oauthExpiresAtMs: null,
            oauthAuthorizationUrl: null,
            device: null,
            phase,
            lastResponse: null,
            cleanupTerminalResponse: null,
        };
        reservedAttemptIds.delete(attemptId);
        attempts.set(attemptId, attempt);
        custodyTransferred = true;
        scheduleExpiryReclaim();
        const operationAdmissionFailure =
            await rejectAttemptWhenEffectfulOperationIsDisallowed(attempt);
        if (operationAdmissionFailure) return operationAdmissionFailure;
        const response: AttemptResponse = phase === 'awaitingManual'
            ? { status: phase, attemptId }
            : { status: 'starting', attemptId };
        if (phase === 'awaitingManual') {
            attempt.phase = 'inFlight';
            const addressFailure = restored ? null : await acknowledgeAttemptAddress(attempt, 'awaitingManual', { createOnly: newManualAttempt });
            if (addressFailure) return addressFailure;
            attempt.phase = 'awaitingManual';
        }
        attempt.lastResponse = response;
        if (phase !== 'awaitingManual') {
            attempt.phase = 'starting';
            startProviderFlowInBackground(attempt);
        }
        return response;
        } finally {
            if (!custodyTransferred) await admitted.runtimeCustody?.release();
        }
    }

    function readAttempt(attemptId: string): StoredAttempt | null {
        return attempts.get(attemptId) ?? null;
    }

    function attemptOwnershipFailure(
        attempt: ActiveStoredAttempt | RestoringStoredAttempt,
    ): AttemptResponse | null {
        if (!disposed && attempt.active && attempts.get(attempt.id) === attempt) return null;
        return {
            status: 'conflict',
            attemptId: attempt.id,
            code: 'connected_account_attempt_cancelled',
        };
    }

    function beginDurableOperation(
        attempt: ActiveStoredAttempt | RestoringStoredAttempt,
    ): (options?: Readonly<{ resumeCleanup?: boolean }>) => void {
        attempt.pendingDurableOperations += 1;
        let finished = false;
        return (options) => {
            if (finished) return;
            finished = true;
            const current = attempts.get(attempt.id);
            if (current === attempt) {
                attempt.pendingDurableOperations -= 1;
            } else if (current?.phase === 'cleanupPending') {
                current.pendingDurableOperations -= 1;
            } else {
                attempt.pendingDurableOperations -= 1;
            }
            if (
                options?.resumeCleanup !== false
                && current?.phase === 'cleanupPending'
                && current.pendingDurableOperations === 0
            ) {
                void continueCleanupAttempt(current).catch(() => {
                    // The same cleanup record retains failed targets for exact retry.
                });
            }
        };
    }

    async function acknowledgeAttemptAddress(
        attempt: ActiveStoredAttempt,
        phase: ConnectedAccountAttemptAddressSnapshot['phase'],
        options?: Readonly<{ createOnly?: true; includeManualContinuation?: true }>,
    ): Promise<AttemptResponse | null> {
        const finishDurableOperation = beginDurableOperation(attempt);
        try {
            if (!params.attemptAddresses) throw new Error('Addressed attempt custody is unavailable');
            const acknowledgement = await params.attemptAddresses.acknowledge({
                attemptId: attempt.id,
                kind: attempt.admission.descriptor.kind === 'manual' ? 'manual'
                    : attempt.admission.descriptor.kind === 'oauthAuthorizationCode' ? 'oauth' : 'device',
                phase,
                createdAtMs: attempt.createdAtMs,
                intent: attempt.intent,
                service: attempt.admission.service,
                modeId: attempt.admission.modeId,
                ...(attempt.admission.descriptor.kind === 'manual' && (phase !== 'starting' || options?.includeManualContinuation) ? { manual: {
                    account: attempt.account, sourceCustody: attempt.admission.sourceCustody,
                    expectedCredentialRevision: attempt.expectedCredentialRevision,
                    expectedCredentialConfigurationRevision: attempt.expectedCredentialConfigurationRevision,
                    expectedConfigurationRevision: attempt.configuration?.snapshot.revision ?? null,
                    ...(attempt.configuration?.stagedAccountConfigurationContent === undefined ? {} : {
                        stagedAccountConfigurationContent: attempt.configuration.stagedAccountConfigurationContent,
                    }),
                } } : {}),
            }, options?.createOnly);
            attempt.addressExpiresAtMs = acknowledgement.expiresAtMs;
            const ownershipFailure = attemptOwnershipFailure(attempt);
            if (ownershipFailure) {
                await compensateLateDurableWrite(attempt, 'address');
                return ownershipFailure;
            }
            return null;
        } catch (error) {
            const ownershipFailure = attemptOwnershipFailure(attempt);
            if (ownershipFailure) return ownershipFailure;
            const response = internalAttemptFailure(error, attempt.id, 'connected_account.attempt.acknowledge');
            await destroyAttempt(attempt, response, phase === 'starting'
                ? { skipAddressTransactionCleanup: true, skipConfigurationCleanup: true } : undefined);
            return response;
        } finally {
            finishDurableOperation();
        }
    }

    function contextFor(attempt: ActiveStoredAttempt, operation?: ConnectedAccountAttemptProviderOperation): AuthenticationAttemptContext {
        if (!attempt.configuration) {
            throw new Error('Connected-account provider work requires admitted configuration');
        }
        return Object.freeze({
            service: attempt.admission.service,
            attempt: attempt.intent === 'connect'
                ? Object.freeze({ kind: 'connect' as const, attemptId: attempt.id })
                : Object.freeze({
                    kind: 'reconnect' as const,
                    attemptId: attempt.id,
                    account: attempt.account!,
                }),
            configuration: attempt.configuration.snapshot,
            attemptCredentials: attempt.credentials,
            ...(attempt.admission.descriptor.kind !== 'oauthDeviceCode'
                && attempt.admission.descriptor.configuration?.scope === 'account' ? {
                async stageAccountConfiguration(replacement: Parameters<ConnectedAccountStageAccountConfiguration>[0]) {
                    if (!params.configuration.stageAccountConfiguration || !attempt.configuration
                        || (operation?.kind !== 'beginOAuth' && operation?.kind !== 'completeOAuth'
                            && operation?.kind !== 'submitManual' && operation?.kind !== 'reconcile')) {
                        throw new Error('connected_account_host_staging_unavailable');
                    }
                    const before = await checkAttemptActive(attempt);
                    if (before) throw new Error('connected_account_host_staging_stale');
                    const content = await params.configuration.stageAccountConfiguration({
                        snapshot: attempt.configuration.snapshot, replacement,
                    });
                    const after = await checkAttemptActive(attempt);
                    if (after || !attempt.configuration) throw new Error('connected_account_host_staging_stale');
                    if (replacement.fields) {
                        applyConnectedAccountConfigurationFields(attempt.admission.descriptor, replacement.fields);
                        attempt.configurationFields = replacement.fields;
                    }
                    attempt.configuration = Object.freeze({ ...attempt.configuration, stagedAccountConfigurationContent: content });
                    // Registration metadata stays under the same sealed attempt,
                    // before its redirect becomes actionable or credentials settle.
                    await acknowledgeOAuthTransaction(attempt, operation.kind === 'beginOAuth' ? 'starting' : 'outcomeUnknown');
                },
            } : {}),
        });
    }

    function deviceAuthorizationResponse(
        attemptId: string,
        device: NonNullable<ActiveStoredAttempt['device']>,
    ): Extract<AttemptResponse, { status: 'awaitingDeviceAuthorization' }> {
        return {
            status: 'awaitingDeviceAuthorization',
            attemptId,
            verificationUri: device.verificationUri,
            ...(device.verificationUriComplete === undefined
                ? {}
                : { verificationUriComplete: device.verificationUriComplete }),
            ...(device.userCode === undefined ? {} : { userCode: device.userCode }),
            expiresAtMs: device.expiresAtMs,
            pollIntervalMs: device.pollIntervalMs,
        };
    }

    function snapshotDeviceTransaction(
        attempt: ActiveStoredAttempt,
    ): ConnectedAccountDeviceTransactionSnapshot {
        if (!attempt.device || !attempt.configuration) {
            throw new Error('Connected-account device transaction requires admitted device state');
        }
        return Object.freeze({
            attemptId: attempt.id,
            createdAtMs: attempt.createdAtMs,
            intent: attempt.intent,
            service: attempt.admission.service,
            ...(attempt.account ? { account: attempt.account } : {}),
            modeId: attempt.admission.modeId,
            sourceCustody: attempt.admission.sourceCustody,
            expectedCredentialRevision: attempt.expectedCredentialRevision,
            expectedCredentialConfigurationRevision:
                attempt.expectedCredentialConfigurationRevision,
            expectedConfigurationRevision: attempt.configuration.snapshot.revision,
            expiresAtMs: attempt.device.expiresAtMs,
            pollIntervalMs: attempt.device.pollIntervalMs,
            nextPollAtMs: attempt.device.nextPollAtMs,
            verificationUri: attempt.device.verificationUri,
            ...(attempt.device.verificationUriComplete === undefined
                ? {}
                : { verificationUriComplete: attempt.device.verificationUriComplete }),
            ...(attempt.device.userCode === undefined ? {} : { userCode: attempt.device.userCode }),
            stagedCredentials: attempt.credentials.snapshot(),
            ...(attempt.configuration.stagedAccountConfigurationContent === undefined
                ? {}
                : {
                    stagedAccountConfigurationContent:
                        attempt.configuration.stagedAccountConfigurationContent,
                }),
            ...(attempt.preparedSettlement
                ? { preparedSettlement: attempt.preparedSettlement }
                : {}),
        });
    }

    function snapshotOAuthTransaction(
        attempt: ActiveStoredAttempt,
        phase: ConnectedAccountOAuthTransactionSnapshot['phase'],
    ): ConnectedAccountOAuthTransactionSnapshot {
        if (!attempt.configuration) {
            throw new Error('Connected-account OAuth transaction requires admitted configuration');
        }
        const expiresAtMs = attempt.oauthExpiresAtMs ?? undefined;
        return Object.freeze({
            attemptId: attempt.id,
            createdAtMs: attempt.createdAtMs,
            intent: attempt.intent,
            service: attempt.admission.service,
            ...(attempt.account ? { account: attempt.account } : {}),
            modeId: attempt.admission.modeId,
            sourceCustody: attempt.admission.sourceCustody,
            expectedCredentialRevision: attempt.expectedCredentialRevision,
            expectedCredentialConfigurationRevision:
                attempt.expectedCredentialConfigurationRevision,
            expectedConfigurationRevision: attempt.configuration.snapshot.revision,
            phase,
            ...(attempt.configurationFields ? { configurationFields: attempt.configurationFields } : {}),
            ...(attempt.authenticationProvenance ? { authenticationProvenance: attempt.authenticationProvenance } : {}),
            ...(attempt.oauthAuthorizationUrl === null
                ? {}
                : { authorizationUrl: attempt.oauthAuthorizationUrl }),
            ...(attempt.oauthIssuer === undefined ? {} : { issuer: attempt.oauthIssuer }),
            ...(attempt.oauthIssuerResponseParameterRequired === undefined ? {}
                : { issuerResponseParameterRequired: attempt.oauthIssuerResponseParameterRequired }),
            ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
            stagedCredentials: attempt.credentials.snapshot(),
            ...(attempt.configuration.stagedAccountConfigurationContent === undefined
                ? {}
                : {
                    stagedAccountConfigurationContent:
                        attempt.configuration.stagedAccountConfigurationContent,
                }),
            ...(attempt.preparedSettlement
                ? { preparedSettlement: attempt.preparedSettlement }
                : {}),
        });
    }

    async function acknowledgeOAuthTransaction(
        attempt: ActiveStoredAttempt,
        phase: ConnectedAccountOAuthTransactionSnapshot['phase'],
    ): Promise<void> {
        const finishDurableOperation = beginDurableOperation(attempt);
        try {
            await attempt.oauthTransaction?.acknowledge?.(
                snapshotOAuthTransaction(attempt, phase),
            );
        } finally {
            finishDurableOperation({ resumeCleanup: false });
        }
    }

    async function acknowledgeDeviceTransaction(
        attempt: ActiveStoredAttempt,
    ): Promise<void> {
        const finishDurableOperation = beginDurableOperation(attempt);
        try {
            await params.deviceTransactions?.acknowledge(
                snapshotDeviceTransaction(attempt),
            );
        } finally {
            finishDurableOperation({ resumeCleanup: false });
        }
    }

    async function checkAttemptActive(
        attempt: ActiveStoredAttempt,
    ): Promise<AttemptResponse | null> {
        const before = attemptOwnershipFailure(attempt);
        if (before) return before;
        if (isAttemptExpired(attempt)) {
            return {
                status: 'unavailable',
                attemptId: attempt.id,
                code: 'connected_account_attempt_expired',
            };
        }
        if (!attempt.configuration) {
            return {
                status: 'conflict',
                attemptId: attempt.id,
                code: 'connected_account_configuration_required',
            };
        }
        // Admission captured the configuration and credential basis. The server
        // CAS owns write currentness; subsequent steps retain local cancellation.
        return attemptOwnershipFailure(attempt);
    }

    async function readEffectfulOperationAdmissionFailure(input: Readonly<{
        intent: 'connect' | 'reconnect';
        service: PluginContributionRef;
        attemptId: string;
        authenticationModeId: string;
        authenticationModeCardinality?: 'single' | 'multiple';
        configurationState: 'unconfigured' | 'configured';
    }>): Promise<AttemptResponse | null> {
        try {
            await params.assertEffectfulOperationAllowed?.(input);
            return null;
        } catch (error) {
            const code = (
                error
                && typeof error === 'object'
                && 'code' in error
                && typeof error.code === 'string'
            )
                ? error.code
                : 'connected_account_peer_operation_admission_unavailable';
            return {
                status: 'unavailable',
                attemptId: input.attemptId,
                code,
            };
        }
    }

    async function rejectAttemptWhenEffectfulOperationIsDisallowed(
        attempt: ActiveStoredAttempt,
    ): Promise<AttemptResponse | null> {
        const failure = await readEffectfulOperationAdmissionFailure({
            intent: attempt.intent,
            service: attempt.admission.service,
            attemptId: attempt.id,
            authenticationModeId: attempt.admission.modeId,
            ...(attempt.admission.authenticationModeCardinality
                ? {
                    authenticationModeCardinality:
                        attempt.admission.authenticationModeCardinality,
                }
                : {}),
            configurationState:
                attempt.configuration?.snapshot.revision === 'unconfigured'
                    ? 'unconfigured'
                    : 'configured',
        });
        const ownershipFailure = attemptOwnershipFailure(attempt);
        if (ownershipFailure) return ownershipFailure;
        if (!failure) return null;
        attempt.phase = 'rejected';
        attempt.lastResponse = failure;
        await destroyAttempt(attempt, failure);
        return failure;
    }

    function preservePossibleProviderOutcome(
        attempt: ActiveStoredAttempt,
        currentness: AttemptResponse,
    ): AttemptResponse | null {
        if (
            currentness.status !== 'unavailable'
            || currentness.code
                !== 'connected_account_attempt_internal_unavailable'
        ) {
            return null;
        }
        attempt.phase = 'outcomeUnknown';
        const response: AttemptResponse = {
            status: 'outcomeUnknown',
            attemptId: attempt.id,
            diagnostic: {
                code: 'connected_account_provider_operation_interrupted',
            },
        };
        attempt.lastResponse = response;
        return response;
    }

    async function resolveReconciliationCurrentness(
        attempt: ActiveStoredAttempt,
        currentness: AttemptResponse,
    ): Promise<AttemptResponse> {
        if (!attempt.active || attempts.get(attempt.id) !== attempt) {
            return currentness;
        }
        const uncertain = preservePossibleProviderOutcome(
            attempt,
            currentness,
        );
        if (uncertain) return uncertain;
        await destroyAttempt(attempt, currentness);
        return currentness;
    }

    async function cleanUpAfterDeviceAcknowledgementDrift(
        attempt: ActiveStoredAttempt,
        drift: AttemptResponse,
    ): Promise<void> {
        if (attemptOwnershipFailure(attempt)) {
            await compensateLateDurableWrite(attempt);
            return;
        }
        await destroyAttempt(
            attempt,
            terminalResponses.get(attempt.id)?.response ?? drift,
        );
    }

    async function compensateLateDurableWrite(
        attempt: ActiveStoredAttempt | RestoringStoredAttempt,
        target?: 'oauth' | 'device' | 'address',
    ): Promise<void> {
        const current = attempts.get(attempt.id);
        if (current?.phase === 'cleanupPending') {
            if (attempt.oauthTransaction) {
                current.oauthTransaction = attempt.oauthTransaction;
            }
            current.cleanupTargets = Object.freeze({
                oauthTransaction:
                    current.cleanupTargets.oauthTransaction
                    || target === 'oauth'
                    || (
                        target === undefined
                        && attempt.oauthTransaction !== null
                    ),
                deviceTransaction:
                    current.cleanupTargets.deviceTransaction
                    || target === 'device'
                    || (
                        target === undefined
                        && 'device' in attempt
                        && attempt.device !== null
                    ),
                addressTransaction: target === 'address'
                    || (target !== 'oauth' && target !== 'device'
                        && current.cleanupTargets.addressTransaction),
                configuration: current.cleanupTargets.configuration,
            });
            current.cleanupTargetRevisions = Object.freeze({
                oauthTransaction:
                    current.cleanupTargetRevisions.oauthTransaction
                    + (
                        target === 'oauth'
                        || (
                            target === undefined
                            && attempt.oauthTransaction !== null
                        )
                            ? 1
                            : 0
                    ),
                deviceTransaction:
                    current.cleanupTargetRevisions.deviceTransaction
                    + (
                        target === 'device'
                        || (
                            target === undefined
                            && 'device' in attempt
                            && attempt.device !== null
                        )
                            ? 1
                            : 0
                    ),
                configuration:
                    current.cleanupTargetRevisions.configuration,
                addressTransaction: current.cleanupTargetRevisions.addressTransaction
                    + (target === 'address' ? 1 : 0),
            });
            await continueCleanupAttempt(current);
            if (
                attempts.get(attempt.id) === current
                && current.pendingDurableOperations === 0
            ) {
                await continueCleanupAttempt(current);
            }
            return;
        }
        const terminalResponse =
            terminalResponses.get(attempt.id)?.response
            ?? {
                status: 'cancelled' as const,
                attemptId: attempt.id,
            };
        const cleanupAttempt: CleanupPendingStoredAttempt = {
            id: attempt.id,
            active: false,
            createdAtMs: attempt.createdAtMs,
            credentials: attempt.credentials,
            pendingDurableOperations: 0,
            oauthTransaction: attempt.oauthTransaction,
            phase: 'cleanupPending',
            lastResponse: {
                status: 'cleanupPending',
                attemptId: attempt.id,
                code: 'connected_account_attempt_cleanup_pending',
            },
            cleanupTerminalResponse: terminalResponse,
            logService: 'admission' in attempt ? attempt.admission.service : null,
            settlementPrepared: 'preparedSettlement' in attempt && attempt.preparedSettlement !== null,
            cleanupPromise: null,
            runtimeCustody: 'admission' in attempt ? attempt.admission.runtimeCustody : attempt.runtimeCustody,
            terminalResponseCustody: attempt.terminalResponseCustody ??= { released: false },
            cleanupTargets: Object.freeze({
                oauthTransaction: target === 'oauth'
                    || (target === undefined && attempt.oauthTransaction !== null),
                deviceTransaction: target === 'device'
                    || (
                        target === undefined
                        && 'device' in attempt
                        && attempt.device !== null
                    ),
                addressTransaction: target === 'address',
                configuration: false,
            }),
            cleanupTargetRevisions: Object.freeze({
                oauthTransaction: target === 'oauth'
                    || (target === undefined && attempt.oauthTransaction !== null)
                    ? 1
                    : 0,
                deviceTransaction: target === 'device'
                    || (
                        target === undefined
                        && 'device' in attempt
                        && attempt.device !== null
                    )
                    ? 1
                    : 0,
                configuration: 0,
                addressTransaction: target === 'address' ? 1 : 0,
            }),
        };
        attempts.set(attempt.id, cleanupAttempt);
        await continueCleanupAttempt(cleanupAttempt);
    }

    function discardLocalAttempt(attempt: ActiveStoredAttempt | RestoringStoredAttempt): void {
        if (attempts.get(attempt.id) === attempt) {
            attempts.delete(attempt.id);
        }
        attempt.active = false;
        attempt.credentials.clear();
    }

    async function resolvePreparedAcknowledgementCurrentness(
        attempt: ActiveStoredAttempt,
        currentness: AttemptResponse,
    ): Promise<AttemptResponse> {
        if (attemptOwnershipFailure(attempt)) {
            await compensateLateDurableWrite(attempt);
            return currentness;
        }
        return await resolveReconciliationCurrentness(
            attempt,
            currentness,
        );
    }

    async function acknowledgePreparedSettlement(
        attempt: ActiveStoredAttempt,
    ): Promise<AttemptResponse | null> {
        if (attempt.preparedSettlementAcknowledged) return null;
        try {
            if (attempt.oauthTransaction) {
                await acknowledgeOAuthTransaction(attempt, 'outcomeUnknown');
            } else if (attempt.device && params.deviceTransactions) {
                await acknowledgeDeviceTransaction(attempt);
            } else {
                attempt.preparedSettlementAcknowledged = true;
                return null;
            }
        } catch (error) {
            const ownershipFailure = attemptOwnershipFailure(attempt);
            if (ownershipFailure) {
                await compensateLateDurableWrite(
                    attempt,
                    attempt.oauthTransaction ? 'oauth' : 'device',
                );
                return ownershipFailure;
            }
            attempt.phase = 'outcomeUnknown';
            const code = attempt.oauthTransaction
                ? 'connected_account_oauth_settlement_persistence_unavailable'
                : 'connected_account_device_settlement_persistence_unavailable';
            const response: AttemptResponse = {
                status: 'outcomeUnknown',
                attemptId: attempt.id,
                diagnostic: projectConnectedAccountFailure(error, {
                    code: { outcome: code },
                    phase: 'connected_account.attempt.settlement',
                }).diagnostic ?? { code },
            };
            attempt.lastResponse = response;
            return response;
        }
        attempt.preparedSettlementAcknowledged = true;
        const currentness = await checkAttemptActive(attempt);
        if (!currentness) return null;
        return await resolvePreparedAcknowledgementCurrentness(
            attempt,
            currentness,
        );
    }

    async function completeDecisiveSettlement(
        attempt: ActiveStoredAttempt,
        request: ConnectedAccountAttemptSettlementRequest,
        outcomeUnknownResponse: Extract<AttemptResponse, { status: 'outcomeUnknown' }>,
        reconciliationOnly: boolean,
    ): Promise<AttemptResponse> {
        const operation = reconciliationOnly
            ? params.settlement.reconcile
            : params.settlement.settle;
        if (!operation) {
            const response: AttemptResponse = {
                status: 'reconnectRequired',
                attemptId: attempt.id,
                code:
                    'connected_account_authentication_reconciliation_unavailable',
            };
            attempt.phase = 'reconnectRequired';
            attempt.lastResponse = response;
            await destroyAttempt(attempt, response);
            return response;
        }
        let settlement: Awaited<ReturnType<typeof params.settlement.settle>>;
        try {
            settlement = await operation(attempt.completionObservation
                ? { ...request, completionObservation: attempt.completionObservation }
                : request, attempt.configuration);
        } catch (error) {
            const ownershipFailure = attemptOwnershipFailure(attempt);
            if (ownershipFailure) return ownershipFailure;
            attempt.phase = 'outcomeUnknown';
            const response: AttemptResponse = { ...outcomeUnknownResponse,
                diagnostic: projectConnectedAccountFailure(error, {
                    code: { outcome: 'connected_account_settlement_outcome_unknown' },
                    phase: 'connected_account.attempt.settlement',
                }).diagnostic ?? outcomeUnknownResponse.diagnostic,
            };
            attempt.lastResponse = response;
            return response;
        }
        const afterSettlement = attemptOwnershipFailure(attempt);
        if (afterSettlement) return afterSettlement;
        if (settlement.status !== 'connected') {
            if (reconciliationOnly && settlement.status === 'unavailable'
                && settlement.code !== 'connected_account_authentication_reconciliation_unavailable') {
                attempt.phase = 'outcomeUnknown';
                const response: AttemptResponse = { status: 'outcomeUnknown', attemptId: attempt.id,
                    diagnostic: settlement.diagnostic ?? { code: settlement.code } };
                attempt.lastResponse = response;
                return response;
            }
            const response: AttemptResponse = {
                status: reconciliationOnly ? 'reconnectRequired' : settlement.status,
                attemptId: attempt.id,
                code: settlement.code,
                ...(settlement.diagnostic === undefined ? {} : { diagnostic: settlement.diagnostic }),
            };
            attempt.lastResponse = response;
            if (reconciliationOnly) {
                attempt.phase = 'reconnectRequired';
            }
            await destroyAttempt(attempt, response);
            return response;
        }
        if (!sameQualifiedConnectedAccountRef(settlement.account, {
            service: request.service,
            accountId: request.accountId,
        })) {
            const response: AttemptResponse = {
                status: 'conflict',
                attemptId: attempt.id,
                code: 'connected_account_settlement_identity_mismatch',
            };
            attempt.lastResponse = response;
            await destroyAttempt(attempt, response);
            return response;
        }
        attempt.phase = 'connected';
        const response: AttemptResponse = {
            status: 'connected',
            attemptId: attempt.id,
            account: settlement.account,
            ...(request.includesApiKey ? { includesApiKey: request.includesApiKey } : {}),
            ...(request.accessMode ? { accessMode: request.accessMode } : {}),
        };
        attempt.lastResponse = response;
        await destroyAttempt(attempt, response);
        return response;
    }

    async function settlePrepared(
        attempt: ActiveStoredAttempt,
        phaseAlreadyClaimed = false,
        reconciliationOnly = false,
    ): Promise<AttemptResponse> {
        const request = attempt.preparedSettlement;
        if (!request) {
            throw new Error('Connected-account settlement must be prepared before commit');
        }
        if (!phaseAlreadyClaimed) {
            if (attempt.phase !== 'outcomeUnknown') {
                return {
                    status: 'conflict',
                    attemptId: attempt.id,
                    code: attempt.phase === 'inFlight'
                        ? 'connected_account_attempt_in_progress'
                        : 'connected_account_attempt_phase_mismatch',
                };
            }
            attempt.phase = 'inFlight';
        }
        const acknowledgement = await acknowledgePreparedSettlement(attempt);
        if (acknowledgement) return acknowledgement;
        const drift = await checkAttemptActive(attempt);
        if (drift) {
            return await resolveReconciliationCurrentness(attempt, drift);
        }
        const beforeSettlement = attemptOwnershipFailure(attempt);
        if (beforeSettlement) return beforeSettlement;
        const outcomeUnknownResponse: AttemptResponse = {
            status: 'outcomeUnknown',
            attemptId: attempt.id,
            diagnostic: {
                code: 'connected_account_settlement_outcome_unknown',
            },
        };
        attempt.lastResponse = outcomeUnknownResponse;

        let resolveDecisiveSettlement!: (response: AttemptResponse) => void;
        let rejectDecisiveSettlement!: (reason: unknown) => void;
        const decisiveSettlement = new Promise<AttemptResponse>((resolve, reject) => {
            resolveDecisiveSettlement = resolve;
            rejectDecisiveSettlement = reject;
        });
        attempt.decisiveSettlement = decisiveSettlement;
        void (async () => {
            try {
                resolveDecisiveSettlement(await completeDecisiveSettlement(
                    attempt,
                    request,
                    outcomeUnknownResponse,
                    reconciliationOnly,
                ));
            } catch (error) {
                rejectDecisiveSettlement(error);
            } finally {
                if (attempt.decisiveSettlement === decisiveSettlement) {
                    attempt.decisiveSettlement = null;
                }
            }
        })();
        return await decisiveSettlement;
    }

    async function settleConnected(
        attempt: ActiveStoredAttempt,
        result: Extract<ProviderResult, { status: 'connected' }>,
        authenticationProvenance: ConnectedAccountAttemptSettlementRequest['authenticationProvenance'],
        completionObservation: AcquiredConnectedAccountCompletionObservation | undefined,
    ): Promise<AttemptResponse> {
        if (attempt.preparedSettlement) {
            return await settlePrepared(attempt, true);
        }
        const drift = await checkAttemptActive(attempt);
        if (drift) {
            return await resolveReconciliationCurrentness(attempt, drift);
        }
        const expectedIdentity = attempt.expectedProviderIdentity;
        // Accounts saved before 0.2.17 hold no organization; the same provider account then gains the one it signs in with.
        const savedOrganizationId = expectedIdentity?.organizationId ?? null;
        const identityMismatch = expectedIdentity?.accountId && result.providerIdentity?.accountId
            && (expectedIdentity.accountId !== result.providerIdentity.accountId
                || (savedOrganizationId !== null && savedOrganizationId !== (result.providerIdentity.organizationId ?? null)));
        if (attempt.account && (identityMismatch
            || (result.accountId !== undefined && attempt.account.accountId !== result.accountId))) {
            attempt.phase = 'rejected';
            const response: AttemptResponse = {
                status: 'rejected',
                attemptId: attempt.id,
                code: 'connected_account_reconnect_identity_mismatch',
            };
            attempt.lastResponse = response;
            await destroyAttempt(attempt, response);
            return response;
        }
        const { descriptor, service, modeId } = attempt.admission;
        const identity = result.providerIdentity;
        const nativeImport = descriptor.kind === 'manual' && descriptor.credentialOrigin === 'native_import';
        // The tuple must identify a person within a namespace. A workspace token can only prove the workspace.
        // Post-authentication choices can identify different destinations even for the same provider identity.
        const matchVerifiedIdentity = result.accountId === undefined && Boolean(identity?.organizationId)
            && identity?.accountId !== identity?.organizationId
            && ((descriptor.kind === 'oauthAuthorizationCode' && !descriptor.postAuthenticationFieldIds?.length)
                || (descriptor.kind === 'manual' && descriptor.credentialOrigin === 'authentication'));
        if (!attempt.account && identity?.accountId && (nativeImport || matchVerifiedIdentity)) {
            try {
                const existing = nativeImport
                    ? await params.accounts.findByProviderIdentity?.({
                        service, providerIdentity: identity, stagedCredentials: attempt.credentials.snapshot(),
                    })
                    : listConnectedAccountProfilesMatchingProviderIdentity(
                        await params.accounts.listProfiles?.(service) ?? [], service, identity,
                    ).find(candidate => candidate.authenticationModeId === modeId);
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) return ownershipFailure;
                if (existing) {
                    if (nativeImport && isQualifiedConnectedAccountProfileActiveV4(existing, params.now())) {
                        attempt.phase = 'connected';
                        const response: AttemptResponse = { status: 'connected', attemptId: attempt.id, account: existing.ref };
                        attempt.lastResponse = response;
                        await destroyAttempt(attempt, response);
                        return response;
                    }
                    const target = await prepareReconnectTarget(existing.ref);
                    const afterTarget = attemptOwnershipFailure(attempt);
                    if (afterTarget) return afterTarget;
                    if (!target || target.modeId !== attempt.admission.modeId) {
                        const response: AttemptResponse = { status: 'conflict', attemptId: attempt.id,
                            code: target ? 'connected_account_authentication_mode_mismatch' : 'connected_account_credential_changed' };
                        await destroyAttempt(attempt, response);
                        return response;
                    }
                    if (matchVerifiedIdentity && !sameProviderAccount(target.expectedProviderIdentity, identity)) {
                        const response: AttemptResponse = { status: 'conflict', attemptId: attempt.id,
                            code: 'connected_account_credential_changed' };
                        await destroyAttempt(attempt, response);
                        return response;
                    }
                    const configuration = await admitTargetConfiguration(target, attempt.admission);
                    const afterConfiguration = attemptOwnershipFailure(attempt);
                    if (afterConfiguration) return afterConfiguration;
                    if (configuration.status !== 'ready') {
                        const response: AttemptResponse = configuration.status === 'configurationRequired'
                            ? { status: 'configurationRequired', target: configuration.target, missingFieldIds: configuration.missingFieldIds }
                            : { status: configuration.status, attemptId: attempt.id, code: configuration.code };
                        await destroyAttempt(attempt, response);
                        return response;
                    }
                    attempt.intent = target.intent;
                    attempt.account = target.account;
                    attempt.expectedProviderIdentity = target.expectedProviderIdentity;
                    attempt.expectedCredentialRevision = target.expectedCredentialRevision;
                    attempt.expectedCredentialConfigurationRevision = target.expectedCredentialConfigurationRevision;
                    attempt.configuration = configuration;
                }
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) return ownershipFailure;
                const response = internalAttemptFailure(error, attempt.id, 'connected_account.attempt.match_account');
                await destroyAttempt(attempt, response);
                return response;
            }
        }
        let accountId: string;
        if (attempt.account) {
            accountId = attempt.account.accountId;
        } else if (result.accountId !== undefined) {
            if (result.accountId === attempt.id) {
                attempt.phase = 'rejected';
                const response: AttemptResponse = {
                    status: 'rejected',
                    attemptId: attempt.id,
                    code: 'connected_account_attempt_identity_forbidden',
                };
                attempt.lastResponse = response;
                await destroyAttempt(attempt, response);
                return response;
            }
            accountId = result.accountId;
        } else {
            try {
                accountId = params.createAccountId();
            } catch {
                accountId = '';
            }
            if (!isCanonicalAccountId(accountId) || accountId === attempt.id) {
                attempt.phase = 'rejected';
                const response: AttemptResponse = {
                    status: 'unavailable',
                    attemptId: attempt.id,
                    code: 'connected_account_identity_unavailable',
                };
                attempt.lastResponse = response;
                await destroyAttempt(attempt, response);
                return response;
            }
        }
        const stagedCredentials = attempt.credentials.snapshot();
        const secretFields = listConnectedAccountSecretCredentialKeysV1(attempt.admission.descriptor);
        const secretResources: Record<string, Readonly<{ resourceId: string; displayName: string }>> = {};
        const secretRefs: Record<string, SharedSavedSecretReferenceSelectionV1> = {};
        const createsSeveral = [...secretFields].filter(([key, fieldId]) =>
            Object.hasOwn(stagedCredentials, key) && !attempt.manualSubmission?.selectedSecrets?.[fieldId]).length > 1;
        for (const [key, fieldId] of secretFields) {
            if (!Object.hasOwn(stagedCredentials, key)) continue;
            const selected = attempt.manualSubmission?.selectedSecrets?.[fieldId];
            if (selected) { secretRefs[key] = selected; continue; }
            let resourceId: string | undefined;
            try { resourceId = await params.createSavedSecretResourceId?.(); } catch { /* Report the existing persistence refusal. */ }
            const ownershipFailure = attemptOwnershipFailure(attempt);
            if (ownershipFailure) return ownershipFailure;
            if (!resourceId) {
                const response: AttemptResponse = { status: 'unavailable', attemptId: attempt.id,
                    code: 'connected_account_credential_persistence_unavailable' };
                await destroyAttempt(attempt, response);
                return response;
            }
            const field = attempt.admission.descriptor.kind === 'manual'
                ? attempt.admission.descriptor.fields.find(field => field.id === fieldId) : undefined;
            const title = typeof field?.title === 'string' ? field.title : field?.title?.fallback;
            secretResources[key] = { resourceId,
                displayName: nameNewConnectedAccountSecretV1({ name: attempt.manualSubmission?.savedSecretName, fieldTitle: title ?? key, createsSeveral }) };
        }
        attempt.completionObservation = completionObservation;
        const accessMode = result.accessMode
            ?? (isConnectedAccountApiKeyModeV1(attempt.admission.descriptor) ? 'apiKey' : undefined);
        attempt.preparedSettlement = Object.freeze({
            intent: attempt.intent,
            service: attempt.admission.service,
            accountId,
            authenticationModeId: attempt.admission.modeId,
            ...(result.credentialKind ? { credentialKind: result.credentialKind } : {}),
            ...(result.includesApiKey ? { includesApiKey: result.includesApiKey } : {}),
            ...(accessMode ? { accessMode } : {}),
            directExportContract: resolveConnectedAccountDirectExportContractV1(attempt.admission.descriptor, result.credentialKind),
            expectedCredentialRevision: attempt.expectedCredentialRevision,
            expectedCredentialConfigurationRevision:
                attempt.expectedCredentialConfigurationRevision,
            expectedConfigurationRevision: attempt.configuration!.snapshot.revision,
            sourceCustody: attempt.admission.sourceCustody,
            stagedCredentials,
            ...(Object.keys(secretResources).length ? { credentialSecretResources: Object.freeze(secretResources) } : {}),
            ...(Object.keys(secretRefs).length ? { credentialSecretRefs: Object.freeze(secretRefs) } : {}),
            ...(attempt.configuration!.stagedAccountConfigurationContent !== undefined
                ? { stagedAccountConfigurationContent: attempt.configuration!.stagedAccountConfigurationContent }
                : {}),
            ...(result.providerIdentity ? { providerIdentity: result.providerIdentity } : {}),
            ...(authenticationProvenance ? { authenticationProvenance } : {}),
            displayName: result.displayName,
            scopes: Object.freeze([...result.scopes]),
            ...(result.scopeSelection ? { scopeSelection: result.scopeSelection } : {}),
        });
        attempt.preparedSettlementAcknowledged =
            !attempt.oauthTransaction && !attempt.device;
        return await settlePrepared(attempt, true);
    }

    async function handleProviderResult(
        attempt: ActiveStoredAttempt,
        result: ValidatedProviderResult,
        successfulAuthentication: boolean,
        acquiredAtMs: number,
    ): Promise<AttemptResponse> {
        // A later configuration choice does not change when or where OAuth succeeded.
        const executionMachine = successfulAuthentication
            && (result.status === 'connected' || result.status === 'configurationRequired')
            && (attempt.admission.descriptor.kind !== 'manual'
                || attempt.admission.descriptor.credentialOrigin === 'authentication')
            ? params.resolveExecutionMachine?.() : null;
        const authenticationProvenance = executionMachine
            ? Object.freeze({ authenticatedAt: params.now(), machine: Object.freeze({ ...executionMachine }) })
            : attempt.authenticationProvenance;
        if (result.status === 'configurationRequired') {
            const mode = applyConnectedAccountConfigurationFields(attempt.admission.descriptor, result.fields);
            const configuration = await params.configuration.admit({
                intent: attempt.intent, service: attempt.admission.service,
                ...(attempt.account ? { account: attempt.account } : {}),
                mode, attemptId: attempt.id, occurrenceId: attempt.admission.occurrenceId,
                sourceCustody: attempt.admission.sourceCustody,
            });
            const ownershipFailure = attemptOwnershipFailure(attempt);
            if (ownershipFailure) return ownershipFailure;
            if (configuration.status !== 'ready' && configuration.status !== 'configurationRequired') {
                const response: AttemptResponse = { status: configuration.status, attemptId: attempt.id, code: configuration.code };
                await destroyAttempt(attempt, response);
                return response;
            }
            attempt.configurationFields = result.fields;
            attempt.authenticationProvenance = authenticationProvenance;
            if (attempt.admission.descriptor.kind === 'manual' && attempt.configuration?.snapshot.target.kind === 'attempt') {
                // Publish the settings basis before offering another save. The running
                // attempt retains the credential and still cannot resume on another host.
                const addressFailure = await acknowledgeAttemptAddress(attempt, 'starting', { includeManualContinuation: true });
                if (addressFailure) return addressFailure;
            }
            try {
                await acknowledgeOAuthTransaction(attempt, 'configurationRequired');
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) {
                    await compensateLateDurableWrite(attempt, 'oauth');
                    return ownershipFailure;
                }
                const unavailableResponse: AttemptResponse = {
                    status: 'unavailable', attemptId: attempt.id,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_oauth_transaction_unavailable' },
                        phase: 'connected_account.attempt.transaction',
                    }),
                };
                await destroyAttempt(attempt, unavailableResponse);
                return unavailableResponse;
            }
            const afterPersistence = attemptOwnershipFailure(attempt);
            if (afterPersistence) return afterPersistence;
            const response: AttemptResponse = {
                status: 'configurationRequired', attemptId: attempt.id,
                target: configuration.status === 'ready' ? configuration.snapshot.target : configuration.target,
                missingFieldIds: configuration.status === 'ready' ? [] : configuration.missingFieldIds,
            };
            attempt.phase = 'configurationRequired';
            attempt.lastResponse = response;
            return response;
        }
        if (result.status === 'connected') {
            return await settleConnected(attempt, result, authenticationProvenance,
                result.completionObservation ? { snapshot: result.completionObservation, acquiredAtMs } : undefined);
        }
        if (result.status === 'outcomeUnknown') {
            const drift = await checkAttemptActive(attempt);
            if (drift) {
                const uncertain = preservePossibleProviderOutcome(
                    attempt,
                    drift,
                );
                if (uncertain) return uncertain;
            }
            if (drift) {
                attempt.lastResponse = drift;
                await destroyAttempt(attempt, drift);
                return drift;
            }
            if (attempt.admission.descriptor.outcomeReconciliation === 'none') {
                attempt.phase = 'reconnectRequired';
                const response: AttemptResponse = {
                    status: 'reconnectRequired',
                    attemptId: attempt.id,
                    code: 'connected_account_authentication_outcome_unknown',
                    diagnostic: result.diagnostic,
                };
                attempt.lastResponse = response;
                await destroyAttempt(attempt, response);
                return response;
            }
            attempt.phase = 'outcomeUnknown';
            if (attempt.oauthTransaction) {
                try {
                    await acknowledgeOAuthTransaction(attempt, 'outcomeUnknown');
                } catch (error) {
                    const ownershipFailure = attemptOwnershipFailure(attempt);
                    if (ownershipFailure) {
                        await compensateLateDurableWrite(attempt, 'oauth');
                        return ownershipFailure;
                    }
                    const response: AttemptResponse = {
                        status: 'outcomeUnknown',
                        attemptId: attempt.id,
                        diagnostic: projectConnectedAccountFailure(error, {
                            code: { outcome: 'connected_account_oauth_transaction_persistence_unavailable' },
                            phase: 'connected_account.attempt.transaction',
                        }).diagnostic ?? { code: 'connected_account_oauth_transaction_persistence_unavailable' },
                    };
                    attempt.lastResponse = response;
                    return response;
                }
                const afterAcknowledge = await checkAttemptActive(attempt);
                if (afterAcknowledge) {
                    const uncertain = preservePossibleProviderOutcome(
                        attempt,
                        afterAcknowledge,
                    );
                    if (uncertain) return uncertain;
                }
                if (
                    afterAcknowledge
                    && attemptOwnershipFailure(attempt)
                ) {
                    await compensateLateDurableWrite(attempt);
                    return afterAcknowledge;
                }
                if (afterAcknowledge) {
                    await destroyAttempt(attempt, afterAcknowledge);
                    return afterAcknowledge;
                }
            }
            const response: AttemptResponse = {
                status: 'outcomeUnknown',
                attemptId: attempt.id,
                diagnostic: result.diagnostic,
            };
            attempt.lastResponse = response;
            return response;
        }
        const drift = await checkAttemptActive(attempt);
        if (drift) {
            const uncertain = preservePossibleProviderOutcome(attempt, drift);
            if (uncertain) return uncertain;
            attempt.lastResponse = drift;
            await destroyAttempt(attempt, drift);
            return drift;
        }
        if (result.status === 'awaitingOAuthRedirect') {
            // The transaction snapshot reads the provider expiry, so stage it before
            // the durable write. The actionable phase and its response stay
            // unpublished until that acknowledgement lands and the attempt is proven
            // still current: an eager read or completion must never act on
            // authorization this daemon could not recover after a restart.
            const transactionExpiry = attempt.oauthTransaction!.expiresAtMs;
            attempt.oauthExpiresAtMs = transactionExpiry === undefined
                ? result.expiresAtMs ?? null
                : Math.min(transactionExpiry, result.expiresAtMs ?? transactionExpiry);
            attempt.oauthAuthorizationUrl = result.authorizationUrl;
            attempt.oauthIssuer = result.issuer;
            attempt.oauthIssuerResponseParameterRequired = result.issuerResponseParameterRequired;
            const response: AttemptResponse = {
                status: 'awaitingOAuth',
                attemptId: attempt.id,
                authorizationUrl: result.authorizationUrl,
                callbackUrl: attempt.oauthTransaction!.request.callbackUrl,
                ...(attempt.oauthExpiresAtMs === null ? {} : { expiresAtMs: attempt.oauthExpiresAtMs }),
            };
            try {
                await acknowledgeOAuthTransaction(attempt, 'awaitingOAuth');
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) {
                    await compensateLateDurableWrite(attempt, 'oauth');
                    return ownershipFailure;
                }
                const unavailableResponse: AttemptResponse = {
                    status: 'unavailable',
                    attemptId: attempt.id,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_oauth_transaction_unavailable' },
                        phase: 'connected_account.attempt.transaction',
                    }),
                };
                attempt.lastResponse = unavailableResponse;
                await destroyAttempt(attempt, unavailableResponse);
                return unavailableResponse;
            }
            const afterAcknowledge = await checkAttemptActive(attempt);
            if (afterAcknowledge) {
                const uncertain = preservePossibleProviderOutcome(
                    attempt,
                    afterAcknowledge,
                );
                if (uncertain) return uncertain;
                if (attemptOwnershipFailure(attempt)) {
                    await compensateLateDurableWrite(attempt);
                } else {
                    await destroyAttempt(attempt, afterAcknowledge);
                }
                return afterAcknowledge;
            }
            attempt.phase = 'awaitingOAuth';
            attempt.lastResponse = response;
            scheduleExpiryReclaim();
            return response;
        }
        if (result.status === 'awaitingDeviceAuthorization') {
            // Same publication rule as the OAuth branch: the snapshot needs the device
            // state, but the actionable phase and response wait for the durable
            // acknowledgement and the currentness recheck.
            attempt.device = {
                expiresAtMs: result.expiresAtMs ?? resolveConnectedAccountAttemptTransactionExpiry({ now: params.now() }),
                pollIntervalMs: result.pollIntervalMs,
                nextPollAtMs: params.now() + result.pollIntervalMs,
                verificationUri: result.verificationUri,
                ...(result.verificationUriComplete === undefined
                    ? {}
                    : { verificationUriComplete: result.verificationUriComplete }),
                ...(result.userCode === undefined ? {} : { userCode: result.userCode }),
            };
            try {
                await acknowledgeDeviceTransaction(attempt);
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) {
                    await compensateLateDurableWrite(attempt, 'device');
                    return ownershipFailure;
                }
                const response: AttemptResponse = {
                    status: 'unavailable',
                    attemptId: attempt.id,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_device_transaction_unavailable' },
                        phase: 'connected_account.attempt.transaction',
                    }),
                };
                await destroyAttempt(attempt, response);
                return response;
            }
            const afterAcknowledge = await checkAttemptActive(attempt);
            if (afterAcknowledge) {
                const uncertain = preservePossibleProviderOutcome(
                    attempt,
                    afterAcknowledge,
                );
                if (uncertain) return uncertain;
                await cleanUpAfterDeviceAcknowledgementDrift(attempt, afterAcknowledge);
                return afterAcknowledge;
            }
            const response = deviceAuthorizationResponse(attempt.id, attempt.device);
            attempt.phase = 'awaitingDeviceAuthorization';
            attempt.lastResponse = response;
            scheduleExpiryReclaim();
            return response;
        }
        if (result.status === 'pending') {
            const republishesDevicePhase =
                attempt.admission.descriptor.kind === 'oauthDeviceCode';
            // `outcomeUnknown` is an uncertainty phase, not an actionable one, so it is
            // published immediately. The device phase re-publication waits for the same
            // acknowledgement and currentness recheck as its first publication.
            if (!republishesDevicePhase) attempt.phase = 'outcomeUnknown';
            if (attempt.oauthTransaction) {
                try {
                    await acknowledgeOAuthTransaction(attempt, 'outcomeUnknown');
                } catch (error) {
                    const ownershipFailure = attemptOwnershipFailure(attempt);
                    if (ownershipFailure) {
                        await compensateLateDurableWrite(attempt, 'oauth');
                        return ownershipFailure;
                    }
                    const response: AttemptResponse = {
                        status: 'outcomeUnknown',
                        attemptId: attempt.id,
                        diagnostic: projectConnectedAccountFailure(error, {
                            code: { outcome: 'connected_account_oauth_transaction_persistence_unavailable' },
                            phase: 'connected_account.attempt.transaction',
                        }).diagnostic ?? { code: 'connected_account_oauth_transaction_persistence_unavailable' },
                    };
                    attempt.lastResponse = response;
                    return response;
                }
                const afterAcknowledge = await checkAttemptActive(attempt);
                if (afterAcknowledge) {
                    const uncertain = preservePossibleProviderOutcome(
                        attempt,
                        afterAcknowledge,
                    );
                    if (uncertain) return uncertain;
                    if (attemptOwnershipFailure(attempt)) {
                        await compensateLateDurableWrite(attempt);
                    } else {
                        await destroyAttempt(attempt, afterAcknowledge);
                    }
                    return afterAcknowledge;
                }
            }
            if (attempt.device) {
                attempt.device.pollIntervalMs = Math.max(
                    attempt.device.pollIntervalMs,
                    result.retryAfterMs,
                );
                attempt.device.nextPollAtMs = params.now() + attempt.device.pollIntervalMs;
                try {
                    await acknowledgeDeviceTransaction(attempt);
                } catch (error) {
                    const ownershipFailure = attemptOwnershipFailure(attempt);
                    if (ownershipFailure) {
                        await compensateLateDurableWrite(attempt, 'device');
                        return ownershipFailure;
                    }
                    const response: AttemptResponse = {
                        status: 'unavailable',
                        attemptId: attempt.id,
                        ...projectConnectedAccountFailure(error, {
                            code: { outcome: 'connected_account_device_transaction_unavailable' },
                            phase: 'connected_account.attempt.transaction',
                        }),
                    };
                    attempt.lastResponse = response;
                    await destroyAttempt(attempt, response);
                    return response;
                }
                const afterAcknowledge = await checkAttemptActive(attempt);
                if (afterAcknowledge) {
                    const uncertain = preservePossibleProviderOutcome(
                        attempt,
                        afterAcknowledge,
                    );
                    if (uncertain) return uncertain;
                    await cleanUpAfterDeviceAcknowledgementDrift(attempt, afterAcknowledge);
                    return afterAcknowledge;
                }
            }
            if (republishesDevicePhase) {
                attempt.phase = 'awaitingDeviceAuthorization';
            }
            const response: AttemptResponse = {
                status: 'pending',
                attemptId: attempt.id,
                retryAfterMs: result.retryAfterMs,
            };
            attempt.lastResponse = response;
            return response;
        }
        const response: AttemptResponse = {
            status: result.status,
            attemptId: attempt.id,
            code: diagnosticCode(
                result.diagnostic,
                result.status === 'rejected'
                    ? 'connected_account_authentication_rejected'
                    : 'connected_account_authentication_unavailable',
            ),
            diagnostic: result.diagnostic,
            ...(result.failureClass === undefined
                ? {}
                : { failureClass: result.failureClass }),
            ...(result.retryNotBeforeMs === undefined
                ? {}
                : { retryNotBeforeMs: result.retryNotBeforeMs }),
        };
        if (attempt.admission.descriptor.kind === 'manual') {
            // A refused candidate leaves the existing form/address available
            // for correction on every host. No credential has settled.
            attempt.credentials.clear();
            attempt.manualSubmission = undefined;
            const addressFailure = await acknowledgeAttemptAddress(attempt, 'awaitingManual');
            if (addressFailure) return addressFailure;
            attempt.phase = 'awaitingManual';
            attempt.lastResponse = { status: 'awaitingManual', attemptId: attempt.id };
            return response;
        }
        attempt.phase = 'rejected';
        attempt.lastResponse = response;
        await destroyAttempt(attempt, response);
        return response;
    }

    async function invoke(
        attempt: ActiveStoredAttempt,
        operation: ConnectedAccountAttemptProviderOperation,
        signal?: AbortSignal,
        manualSubmission?: ActiveStoredAttempt['manualSubmission'],
    ): Promise<AttemptResponse> {
        if (isAttemptExpired(attempt)) return (await expireAttemptIfNeeded(attempt))!;
        attempt.phase = 'inFlight';
        if (operation.kind === 'submitManual') {
            // Retain the address while removing the draft before provider work.
            const addressFailure = await acknowledgeAttemptAddress(attempt, 'starting');
            if (addressFailure) return addressFailure;
        }
        const before = await checkAttemptActive(attempt);
        if (before) {
            attempt.phase = 'rejected';
            attempt.lastResponse = before;
            await destroyAttempt(attempt, before);
            return before;
        }
        const admissionFailure =
            await rejectAttemptWhenEffectfulOperationIsDisallowed(attempt);
        if (admissionFailure) return admissionFailure;
        const afterAdmissionCurrentness = await checkAttemptActive(attempt);
        if (afterAdmissionCurrentness) {
            const ownershipFailure = attemptOwnershipFailure(attempt);
            if (ownershipFailure) return ownershipFailure;
            attempt.phase = 'rejected';
            attempt.lastResponse = afterAdmissionCurrentness;
            await destroyAttempt(attempt, afterAdmissionCurrentness);
            return afterAdmissionCurrentness;
        }
        if (operation.kind === 'submitManual') attempt.manualSubmission = manualSubmission;
        const manualSelections = manualSubmission?.selectedSecrets;
        if (manualSelections && Object.keys(manualSelections).length && operation.kind === 'submitManual') {
            try {
                if (!params.readSelectedSecrets || attempt.admission.descriptor.kind !== 'manual') {
                    throw new Error('connected_account_credential_secret_unavailable');
                }
                const selectedFields = await params.readSelectedSecrets(manualSelections, signal);
                const selectedMode = { ...attempt.admission.descriptor,
                    fields: attempt.admission.descriptor.fields.filter(field => Object.hasOwn(manualSelections, field.id)) };
                if (!areConnectedAccountManualFieldsValidV1(selectedMode, selectedFields)) {
                    throw new Error('connected_account_credential_secret_unavailable');
                }
                operation = { ...operation, fields: Object.freeze({ ...operation.fields, ...selectedFields }) };
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) return ownershipFailure;
                const response: AttemptResponse = { status: 'unavailable', attemptId: attempt.id,
                    ...projectConnectedAccountFailure(error, {
                        code: { fallback: 'connected_account_credential_secret_unavailable' },
                        phase: 'connected_account.attempt.secrets',
                    }) };
                await destroyAttempt(attempt, response);
                return response;
            }
        }
        const beforeInvocation = attemptOwnershipFailure(attempt);
        if (beforeInvocation) return beforeInvocation;
        // Hosts that delegate to the CLI runtime pass its existing admission clock.
        // Other hosts acquire at this call boundary, before any runtime wait.
        let acquiredAtMs = params.now();
        let result: unknown;
        try {
            result = await params.runtime.invoke({
                admission: attempt.admission,
                operation,
                context: contextFor(attempt, operation),
                onInvocationStarted: invokedAtMs => { acquiredAtMs = invokedAtMs; },
                ...(signal ? { signal } : {}),
            });
        } catch (error) {
            if (isInitialProviderEndpointUnreachable(error, operation, signal)) {
                const code = 'provider_endpoint_unreachable';
                console.warn(code);
                result = { status: 'unavailable', diagnostic: { code, severity: 'error' } };
            } else {
                // An effect may have run, so the outcome stays unknown; the provider's cause still travels.
                const code = 'connected_account_provider_operation_interrupted';
                const { diagnostic } = projectConnectedAccountFailure(error, { code: { outcome: code }, phase: 'connected_account.provider' });
                result = { status: 'outcomeUnknown', diagnostic: diagnostic ?? { code, severity: 'error' } };
            }
        }
        return await handleProviderResult(
            attempt,
            snapshotProviderResult(result),
            operation.kind === 'submitManual'
                || operation.kind === 'completeOAuth'
                || operation.kind === 'pollDevice',
            acquiredAtMs,
        );
    }

    async function beginProviderFlow(attempt: ActiveStoredAttempt): Promise<AttemptResponse> {
        if (attempt.admission.descriptor.kind === 'manual') return attempt.lastResponse!;
        const beforeProviderFlow = attemptOwnershipFailure(attempt);
        if (beforeProviderFlow) return beforeProviderFlow;
        if (attempt.admission.descriptor.kind === 'oauthDeviceCode') {
            if (params.deviceTransactions) {
                let existingTransaction: ConnectedAccountDeviceTransactionSnapshot | null;
                try {
                    existingTransaction = await params.deviceTransactions.read(
                        attempt.id,
                    );
                } catch (error) {
                    const response: AttemptResponse = {
                        status: 'unavailable',
                        attemptId: attempt.id,
                        ...projectConnectedAccountFailure(error, {
                            code: { outcome: 'connected_account_device_transaction_unavailable' },
                            phase: 'connected_account.attempt.transaction',
                        }),
                    };
                    attempt.lastResponse = response;
                    await destroyAttempt(attempt, response, {
                        // The availability read failed before a transaction or
                        // provider effect existed, so retrying the same failed
                        // remote cleanup would turn a safe refusal into a
                        // permanent cleanup-pending loop.
                        skipDeviceTransactionCleanup: true,
                    });
                    return response;
                }
                if (existingTransaction !== null) {
                    const response: AttemptResponse = {
                        status: 'conflict',
                        attemptId: attempt.id,
                        code: 'connected_account_device_transaction_conflict',
                    };
                    attempt.lastResponse = response;
                    await destroyAttempt(attempt, response, {
                        // A colliding durable identity is not this attempt's
                        // transaction and must never be deleted by it.
                        skipDeviceTransactionCleanup: true,
                    });
                    return response;
                }
            }
            return await invoke(attempt, { kind: 'beginDevice' });
        }
        attempt.phase = 'inFlight';
        const before = await checkAttemptActive(attempt);
        if (before) {
            await destroyAttempt(attempt, before);
            return before;
        }
        const operationAdmissionFailure =
            await rejectAttemptWhenEffectfulOperationIsDisallowed(attempt);
        if (operationAdmissionFailure) return operationAdmissionFailure;
        const beforeTransaction = attemptOwnershipFailure(attempt);
        if (beforeTransaction) return beforeTransaction;
        if (params.beginInstalledOAuth) {
            let installed: InstalledOAuthAttempt | null;
            try {
                installed = await params.beginInstalledOAuth({
                    admission: attempt.admission,
                    ref: attempt.account ?? { service: attempt.admission.service, accountId: params.createAccountId() },
                    configuration: attempt.configuration!,
                    expectedCredentialRevision: attempt.expectedCredentialRevision,
                    expectedConfigurationRevision: attempt.expectedCredentialConfigurationRevision,
                });
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) return ownershipFailure;
                const response: AttemptResponse = { status: 'unavailable', attemptId: attempt.id,
                    ...projectConnectedAccountFailure(error, {
                        code: { fallback: 'broker_operation_unavailable' }, phase: 'connected_account.attempt.start',
                    }) };
                await destroyAttempt(attempt, response);
                return response;
            }
            if (installed) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) { installed.close(); return ownershipFailure; }
                attempt.installedOAuth = installed;
                attempt.oauthExpiresAtMs = attempt.addressExpiresAtMs
                    ?? resolveConnectedAccountAttemptTransactionExpiry({ now: params.now() });
                const response: AttemptResponse = {
                    status: 'awaitingOAuth', attemptId: attempt.id,
                    authorizationUrl: installed.authorizationUrl, callbackUrl: installed.callbackUrl,
                    brokerEntryDigest: installed.entryDigest, expiresAtMs: attempt.oauthExpiresAtMs,
                };
                attempt.phase = 'awaitingOAuth';
                attempt.lastResponse = response;
                scheduleExpiryReclaim();
                return response;
            }
        }
        let transaction: StoredAttempt['oauthTransaction'];
        // A provider-fixed callback needs no Home read.
        const homeWebappUrl = attempt.admission.descriptor.callbackUrl ? undefined : await params.readHomeWebappUrl?.();
        const finishDurableOperation = beginDurableOperation(attempt);
        try {
            transaction = await params.oauth.create({
                attemptId: attempt.id,
                service: attempt.admission.service,
                snapshot: snapshotOAuthTransaction(attempt, 'starting'),
                callbackUrl: resolveConnectedAccountOAuthCallbackUrlV1({
                    ...(attempt.admission.descriptor.callbackUrl
                        ? { declared: attempt.admission.descriptor.callbackUrl } : {}),
                    ...(homeWebappUrl ? { homeWebappUrl } : {}),
                }),
            });
        } catch (error) {
            finishDurableOperation();
            const ownershipFailure = attemptOwnershipFailure(attempt);
            if (ownershipFailure) return ownershipFailure;
            const response: AttemptResponse = {
                status: 'unavailable',
                attemptId: attempt.id,
                ...projectConnectedAccountFailure(error, {
                    code: { outcome: 'connected_account_oauth_transaction_unavailable' },
                    phase: 'connected_account.attempt.transaction',
                }),
            };
            await destroyAttempt(attempt, response);
            return response;
        }
        attempt.oauthTransaction = transaction;
        const ownershipFailure = attemptOwnershipFailure(attempt);
        if (ownershipFailure) {
            try {
                await compensateLateDurableWrite(attempt, 'oauth');
            } finally {
                finishDurableOperation();
            }
            return ownershipFailure;
        }
        finishDurableOperation();
        const afterTransaction = await checkAttemptActive(attempt);
        if (afterTransaction) {
            if (attemptOwnershipFailure(attempt)) {
                await compensateLateDurableWrite(attempt, 'oauth');
            } else {
                await destroyAttempt(attempt, afterTransaction);
            }
            return afterTransaction;
        }
        return await invoke(attempt, {
            kind: 'beginOAuth',
            request: transaction.request,
        });
    }

    function startProviderFlowInBackground(attempt: ActiveStoredAttempt): void {
        let resolveStart!: (response: AttemptResponse) => void;
        const promise = new Promise<AttemptResponse>(resolve => { resolveStart = resolve; });
        const pending = {
            promise,
            settle(response: AttemptResponse): void {
                if (attempt.providerStart === pending) delete attempt.providerStart;
                resolveStart(response);
            },
        };
        attempt.providerStart = pending;
        const report = (response: AttemptResponse) => {
            try {
                params.onBackgroundTransition?.({
                    response,
                    service: attempt.admission.service,
                    settlementPhase: attempt.preparedSettlement
                        ? attempt.active ? 'prepared' : 'settled'
                        : 'notPrepared',
                });
            } catch {
                // Observability cannot turn a completed provider transition into a failure.
            }
        };
        void beginProviderFlow(attempt).then(response => {
            pending.settle(response);
            report(response);
        }).catch(async (error) => {
            if (!attempt.active || attempts.get(attempt.id) !== attempt) return;
            const response = internalAttemptFailure(error, attempt.id, 'connected_account.attempt.start');
            attempt.lastResponse = response;
            pending.settle(response);
            try {
                await destroyAttempt(attempt, response);
            } catch {
                // destroyAttempt retains cleanup failures for the cleanup retry path.
            }
            report(response);
        });
    }

    async function restoreOAuthAttempt(
        attemptId: string,
        record?: ConnectedAccountAttemptTransactionRecord,
    ): Promise<
        | Readonly<{ attempt: ActiveStoredAttempt }>
        | Readonly<{ response: AttemptResponse }>
    > {
        if (!params.oauth.read) {
            return { response: unavailable(attemptId) };
        }
        const credentials = createAttemptCredentialStore();
        const restoration: RestoringStoredAttempt = {
            id: attemptId,
            active: true,
            createdAtMs: params.now(),
            credentials,
            pendingDurableOperations: 0,
            oauthTransaction: null,
            phase: 'restoring',
            lastResponse: {
                status: 'pending',
                attemptId,
                retryAfterMs: 1,
            },
            cleanupTerminalResponse: null,
        };
        if (!installRestoration(restoration)) {
            credentials.clear();
            return {
                response: {
                    status: 'conflict',
                    attemptId,
                    code: 'connected_account_attempt_capacity_exhausted',
                },
            };
        }
        let transaction: Awaited<ReturnType<NonNullable<typeof params.oauth.read>>>;
        const finishDurableOperation = beginDurableOperation(restoration);
        try {
            transaction = await params.oauth.read(attemptId, record);
        } catch (error) {
            finishDurableOperation();
            const ownershipFailure = attemptOwnershipFailure(restoration);
            if (ownershipFailure) {
                return { response: ownershipFailure };
            }
            discardLocalAttempt(restoration);
            return {
                response: {
                    status: 'unavailable',
                    attemptId,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_oauth_transaction_unavailable' },
                        phase: 'connected_account.attempt.transaction',
                    }),
                },
            };
        }
        const afterRead = attemptOwnershipFailure(restoration);
        if (afterRead) {
            if (transaction) {
                restoration.oauthTransaction = transaction;
                try {
                    await compensateLateDurableWrite(restoration, 'oauth');
                } finally {
                    finishDurableOperation();
                }
            } else {
                finishDurableOperation();
            }
            return { response: afterRead };
        }
        finishDurableOperation();
        if (!transaction) {
            discardLocalAttempt(restoration);
            return { response: unavailable(attemptId) };
        }
        restoration.oauthTransaction = transaction;
        let snapshot = transaction.snapshot;
        restoration.createdAtMs = snapshot?.createdAtMs ?? params.now();
        const cleanUpTerminal = async (
            response: AttemptResponse,
        ): Promise<Readonly<{ response: AttemptResponse }>> => ({
            response: await (async () => {
                await destroyAttempt(restoration, response, {
                    retainTerminalResponse: false,
                });
                return response;
            })(),
        });
        if (
            !snapshot
            || snapshot.attemptId !== attemptId
            || snapshot.modeId.length === 0
            || !snapshot.sourceCustody
            || !Number.isFinite(snapshot.createdAtMs)
            || (
                snapshot.expiresAtMs !== undefined
                && (
                    !Number.isFinite(snapshot.expiresAtMs)
                    || snapshot.expiresAtMs <= params.now()
                )
            )
            || snapshot.phase === 'starting'
            || (
                snapshot.expectedCredentialConfigurationRevision !== null
                && (
                    typeof snapshot.expectedCredentialConfigurationRevision
                        !== 'string'
                    || snapshot.expectedCredentialConfigurationRevision.length === 0
                )
            )
            || (
                snapshot.intent === 'connect'
                ? (
                    snapshot.account !== undefined
                    || snapshot.expectedCredentialConfigurationRevision !== null
                )
                : snapshot.account === undefined
            )
        ) {
            return await cleanUpTerminal({
                status: 'unavailable',
                attemptId,
                code: snapshot?.phase === 'starting'
                    ? 'connected_account_oauth_authorization_interrupted'
                    : 'connected_account_attempt_not_found',
            });
        }
        const operationAdmissionFailure =
            await readEffectfulOperationAdmissionFailure({
                intent: snapshot.intent,
                service: snapshot.service,
                attemptId,
                authenticationModeId: snapshot.modeId,
                configurationState:
                    snapshot.expectedConfigurationRevision === 'unconfigured'
                        ? 'unconfigured'
                        : 'configured',
            });
        const afterOperationAdmission =
            attemptOwnershipFailure(restoration);
        if (afterOperationAdmission) {
            return { response: afterOperationAdmission };
        }
        if (operationAdmissionFailure) {
            return await cleanUpTerminal(operationAdmissionFailure);
        }
            let admitted: ConnectedAccountAttemptModeAdmission;
            try {
                admitted = await params.runtime.admit({
                    service: snapshot.service,
                    modeId: snapshot.modeId,
                });
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(restoration);
                if (ownershipFailure) return { response: ownershipFailure };
                return await cleanUpTerminal({
                    ...runtimeAdmissionFailure(error),
                    attemptId,
                });
            }
            const afterAdmission = attemptOwnershipFailure(restoration);
            if (afterAdmission) {
                await admitted.runtimeCustody?.release();
                return { response: afterAdmission };
            }
            restoration.runtimeCustody = admitted.runtimeCustody;
            let runtimeCurrent: boolean;
            try {
                runtimeCurrent = await params.runtime.isCurrent(admitted);
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(restoration);
                if (ownershipFailure) return { response: ownershipFailure };
                return await cleanUpTerminal({
                    ...runtimeAdmissionFailure(error),
                    attemptId,
                });
            }
            const afterRuntime = attemptOwnershipFailure(restoration);
            if (afterRuntime) return { response: afterRuntime };
            if (
                admitted.descriptor.kind !== 'oauthAuthorizationCode'
                || admitted.descriptor.id !== snapshot.modeId
                || !snapshotSourceMatchesAdmission(snapshot, admitted)
                || !sameService(admitted.service, snapshot.service)
                || !runtimeCurrent
            ) {
                return await cleanUpTerminal({
                    status: 'conflict',
                    attemptId,
                    code: 'connected_account_runtime_generation_changed',
                });
            }
            let expectedProviderIdentity: ActiveStoredAttempt['expectedProviderIdentity'];
            if (snapshot.intent === 'reconnect' && !snapshot.preparedSettlement) {
                let exact: Awaited<ReturnType<typeof params.accounts.readExact>>;
                try {
                    exact = await params.accounts.readExact(snapshot.account!);
                } catch (error) {
                    const ownershipFailure = attemptOwnershipFailure(restoration);
                    if (ownershipFailure) return { response: ownershipFailure };
                    return await cleanUpTerminal(internalAttemptFailure(error, attemptId, 'connected_account.attempt.restore_account'));
                }
                const afterAccountRead = attemptOwnershipFailure(restoration);
                if (afterAccountRead) return { response: afterAccountRead };
                if (
                    !exact
                    || !sameQualifiedConnectedAccountRef(exact.account, snapshot.account!)
                    || exact.authenticationModeId !== snapshot.modeId
                    || exact.credentialRevision !== snapshot.expectedCredentialRevision
                    || exact.configurationRevision
                        !== snapshot.expectedCredentialConfigurationRevision
                ) {
                    return await cleanUpTerminal({
                        status: 'conflict',
                        attemptId,
                        code: 'connected_account_credential_changed',
                    });
                }
                expectedProviderIdentity = exact.providerIdentity;
            }
            let configuration: ConnectedAccountAttemptConfigurationAdmission;
            try {
                configuration = await params.configuration.admit({
                    intent: snapshot.intent,
                    service: snapshot.service,
                    ...(snapshot.account ? { account: snapshot.account } : {}),
                    mode: admitted.descriptor,
                    occurrenceId: admitted.occurrenceId,
                    sourceCustody: admitted.sourceCustody,
                    ...(snapshot.intent === 'connect' ? { attemptId: snapshot.attemptId } : {}),
                    expectedConfigurationRevision: snapshot.expectedConfigurationRevision,
                });
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(restoration);
                if (ownershipFailure) return { response: ownershipFailure };
                return await cleanUpTerminal({
                    status: 'unavailable',
                    attemptId,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_configuration_unavailable' },
                        phase: 'connected_account.attempt.configuration',
                    }),
                });
            }
            const afterConfiguration = attemptOwnershipFailure(restoration);
            if (afterConfiguration) return { response: afterConfiguration };
            if (
                configuration.status !== 'ready'
                || configuration.snapshot.revision !== snapshot.expectedConfigurationRevision
            ) {
                return await cleanUpTerminal({
                    status: 'conflict',
                    attemptId,
                    code: 'connected_account_configuration_changed',
                });
            }
            try {
                for (const [key, value] of Object.entries(snapshot.stagedCredentials)) {
                    await credentials.set(key, value);
                }
            } catch {
                return await cleanUpTerminal({
                    status: 'conflict',
                    attemptId,
                    code: 'connected_account_oauth_transaction_invalid',
                });
            }
            const afterCredentials = attemptOwnershipFailure(restoration);
            if (afterCredentials) {
                credentials.clear();
                return { response: afterCredentials };
            }
            const preparedSettlement = snapshot.preparedSettlement;
            if (
                preparedSettlement
                && (
                    preparedSettlement.intent !== snapshot.intent
                    || !sameService(preparedSettlement.service, snapshot.service)
                    || !connectedAccountSourceCustodyV1Equal(
                        preparedSettlement.sourceCustody,
                        admitted.sourceCustody,
                    )
                    || preparedSettlement.authenticationModeId !== snapshot.modeId
                    || preparedSettlement.expectedCredentialRevision !== snapshot.expectedCredentialRevision
                    || preparedSettlement.expectedCredentialConfigurationRevision
                        !== snapshot.expectedCredentialConfigurationRevision
                    || preparedSettlement.expectedConfigurationRevision !== snapshot.expectedConfigurationRevision
                    || !isCanonicalAccountId(preparedSettlement.accountId)
                    || (
                        snapshot.account !== undefined
                        && !sameQualifiedConnectedAccountRef({
                            service: preparedSettlement.service,
                            accountId: preparedSettlement.accountId,
                        }, snapshot.account)
                    )
                )
            ) {
                return await cleanUpTerminal({
                    status: 'conflict',
                    attemptId,
                    code: 'connected_account_oauth_transaction_invalid',
                });
            }
            let deferredConfiguration: ConnectedAccountAttemptConfigurationAdmission | undefined;
            if (snapshot.phase === 'configurationRequired' && snapshot.configurationFields) {
                deferredConfiguration = await params.configuration.admit({
                    intent: snapshot.intent, service: snapshot.service,
                    ...(snapshot.account ? { account: snapshot.account } : {}),
                    mode: applyConnectedAccountConfigurationFields(admitted.descriptor, snapshot.configurationFields),
                    attemptId: snapshot.attemptId, occurrenceId: admitted.occurrenceId, sourceCustody: admitted.sourceCustody,
                });
                const ownershipFailure = attemptOwnershipFailure(restoration);
                if (ownershipFailure) return { response: ownershipFailure };
            }
            const response: AttemptResponse = snapshot.phase === 'configurationRequired'
                ? {
                    status: 'configurationRequired', attemptId,
                    target: configuration.snapshot.target,
                    missingFieldIds: deferredConfiguration?.status === 'configurationRequired'
                        ? deferredConfiguration.missingFieldIds : [],
                }
                : snapshot.phase === 'awaitingOAuth'
                ? {
                    status: 'awaitingOAuth',
                    attemptId,
                    callbackUrl: transaction.request.callbackUrl,
                    ...(snapshot.authorizationUrl === undefined
                        ? {}
                        : { authorizationUrl: snapshot.authorizationUrl }),
                    ...(snapshot.expiresAtMs === undefined
                        ? {}
                        : { expiresAtMs: snapshot.expiresAtMs }),
                }
                : {
                    status: 'outcomeUnknown',
                    attemptId,
                    diagnostic: {
                        code: preparedSettlement
                            ? 'connected_account_settlement_outcome_unknown'
                            : 'connected_account_provider_operation_interrupted',
                    },
                };
            const attempt: ActiveStoredAttempt = {
                id: snapshot.attemptId,
                active: true,
                createdAtMs: snapshot.createdAtMs,
                intent: snapshot.intent,
                account: snapshot.account ?? null,
                expectedProviderIdentity,
                expectedCredentialRevision: snapshot.expectedCredentialRevision,
                expectedCredentialConfigurationRevision:
                    snapshot.expectedCredentialConfigurationRevision,
                admission: Object.freeze({
                    ...admitted,
                    modeId: admitted.descriptor.id,
                }),
                configuration,
                credentials,
                pendingDurableOperations: 0,
                preparedSettlement: preparedSettlement ?? null,
                preparedSettlementAcknowledged: preparedSettlement !== undefined,
                decisiveSettlement: null,
                oauthTransaction: transaction,
                oauthExpiresAtMs: snapshot.expiresAtMs ?? null,
                oauthAuthorizationUrl: snapshot.authorizationUrl ?? null,
                ...(snapshot.configurationFields ? { configurationFields: snapshot.configurationFields } : {}),
                ...(snapshot.authenticationProvenance ? { authenticationProvenance: snapshot.authenticationProvenance } : {}),
                ...(snapshot.issuer === undefined ? {} : { oauthIssuer: snapshot.issuer }),
                ...(snapshot.issuerResponseParameterRequired === undefined ? {}
                    : { oauthIssuerResponseParameterRequired: snapshot.issuerResponseParameterRequired }),
                device: null,
                phase: snapshot.phase,
                lastResponse: response,
                cleanupTerminalResponse: null,
            };
            const beforeActivation = attemptOwnershipFailure(restoration);
            if (beforeActivation) return { response: beforeActivation };
            attempts.set(attempt.id, attempt);
            scheduleExpiryReclaim();
            return { attempt };
    }

    const owner: ReturnType<typeof createConnectedAccountAuthenticationAttemptOwner> = Object.freeze({
        async selectResumableAttempts(pending) {
            const candidates = await Promise.all(pending.map(async candidate => {
                const local = attempts.get(candidate.attemptId);
                if (local && 'admission' in local) {
                    return local.account ? { ...candidate, reconnectAccountId: local.account.accountId } : candidate;
                }
                if (!local && candidate.kind === 'oauth' && candidate.phase === 'configurationRequired') {
                    const transaction = await params.oauth.read?.(candidate.attemptId);
                    if (!transaction?.snapshot.configurationFields) return null;
                    const account = transaction.snapshot.account;
                    return account ? { ...candidate, reconnectAccountId: account.accountId } : candidate;
                }
                if (!local && !hasRestorableTransaction(candidate)) return null;
                if (candidate.intent !== 'reconnect') return candidate;

                // Only the attempt owner can read the saved target from the sealed transaction.
                // Keep an unreadable target available to explicitly addressed recovery.
                try {
                    const { attemptId, kind } = candidate;
                    let account: PluginConnectedAccountRef | null | undefined;
                    if (kind === 'device') {
                        account = (await params.deviceTransactions?.read(attemptId))?.account;
                    } else if (kind === 'oauth') {
                        account = (await params.oauth.read?.(attemptId))?.snapshot.account;
                    } else {
                        const record = await params.attemptAddresses?.read(attemptId);
                        if (record?.kind === 'manual') {
                            account = (await params.attemptAddresses?.readManualDraft?.(record))?.account;
                        }
                    }
                    return account ? { ...candidate, reconnectAccountId: account.accountId } : candidate;
                } catch {
                    return candidate;
                }
            }));
            return candidates.filter(candidate => candidate !== null);
        },
        async ensureRestored(input) {
            input.signal?.throwIfAborted();
            const local = readAttempt(input.attemptId);
            // Another tab can finish OAuth on Home while this tab still has the
            // pre-exchange attempt. Use the same decoder as a fresh tab.
            const staleOAuth = local?.phase === 'awaitingOAuth'
                && input.record?.kind === 'oauth' && input.record.scope.phase === 'configurationRequired' ? local : null;
            if ((local && !staleOAuth) || terminalResponses.has(input.attemptId)) return null;
            let record: ConnectedAccountAttemptTransactionRecord | null;
            try {
                record = input.record ?? await params.attemptAddresses?.read(input.attemptId) ?? null;
            } catch (error) {
                return internalAttemptFailure(error, input.attemptId, 'connected_account.attempt.restore');
            }
            input.signal?.throwIfAborted();
            if (record?.kind === 'manual' && record.scope.phase === 'starting') {
                return { status: 'reconnectRequired', attemptId: input.attemptId,
                    code: 'connected_account_authentication_outcome_unknown' };
            }
            if (!record || !hasRestorableTransaction({ kind: record.kind, phase: record.scope.phase })) {
                return unavailable(input.attemptId);
            }
            if (record.kind === 'manual') {
                let manual: ConnectedAccountManualAttemptBasis | null;
                try { manual = await params.attemptAddresses?.readManualDraft?.(record) ?? null; }
                catch (error) { return internalAttemptFailure(error, input.attemptId, 'connected_account.attempt.restore_manual'); }
                input.signal?.throwIfAborted();
                if (!manual) return unavailable(input.attemptId);
                if (input.forCancellation) {
                    // An unsubmitted draft has no provider effect to restore. Its
                    // addressed contents still pass the ordinary decoder above.
                    const credentials = createAttemptCredentialStore();
                    const restoration: RestoringStoredAttempt & { addressExpiresAtMs: number } = {
                        id: input.attemptId, active: true, createdAtMs: record.scope.createdAtMs,
                        credentials, pendingDurableOperations: 0, oauthTransaction: null,
                        phase: 'restoring', lastResponse: { status: 'pending', attemptId: input.attemptId, retryAfterMs: 1 },
                        cleanupTerminalResponse: null, addressExpiresAtMs: record.expiresAtMs,
                    };
                    if (!installRestoration(restoration)) { credentials.clear(); return null; }
                    await destroyAttempt(restoration, { status: 'cancelled', attemptId: input.attemptId }, {
                        skipOAuthTransactionCleanup: true, skipDeviceTransactionCleanup: true,
                    });
                    return null;
                }
                const reconnectTarget = manual.account ? await prepareReconnectTarget(manual.account) : null;
                if (manual.account && (!reconnectTarget
                    || reconnectTarget.expectedCredentialRevision !== manual.expectedCredentialRevision
                    || reconnectTarget.expectedCredentialConfigurationRevision !== manual.expectedCredentialConfigurationRevision)) {
                    return { status: 'conflict', attemptId: input.attemptId, code: 'connected_account_credential_changed' };
                }
                const response = await begin({ intent: record.scope.intent, service: record.scope.service,
                    modeId: record.scope.modeId, account: manual.account,
                    expectedProviderIdentity: reconnectTarget?.expectedProviderIdentity,
                    expectedCredentialRevision: manual.expectedCredentialRevision,
                    expectedCredentialConfigurationRevision: manual.expectedCredentialConfigurationRevision,
                    ...(manual.expectedConfigurationRevision === null ? {}
                        : { expectedConfigurationRevision: manual.expectedConfigurationRevision }),
                }, { attemptId: input.attemptId, createdAtMs: record.scope.createdAtMs,
                    expiresAtMs: record.expiresAtMs, sourceCustody: manual.sourceCustody,
                    phase: record.scope.phase === 'configurationRequired' ? 'configurationRequired' : 'awaitingManual' });
                return response.status === 'awaitingManual' || response.status === 'configurationRequired' ? null : response;
            }
            if (record.kind === 'oauth') {
                // Drop only the tab's projection. The addressed transaction
                // holds the earned credentials and must survive the handoff.
                if (staleOAuth) discardLocalAttempt(staleOAuth);
                const restoring = restoreOAuthAttempt(input.attemptId, record);
                void staleOAuth?.admission.runtimeCustody?.release().catch(() => undefined);
                const restored = await restoring;
                return 'response' in restored ? restored.response : null;
            }
            const response = await owner.resumeDevice({ attemptId: input.attemptId, record, restoreOnly: true });
            const restored = readAttempt(input.attemptId);
            return restored && 'admission' in restored ? null : response;
        },
        releaseTerminalResponse(attemptId) {
            const terminal = terminalResponses.get(attemptId);
            if (terminal) terminal.custody.released = true;
            terminalResponses.delete(attemptId);
            const attempt = attempts.get(attemptId);
            if (attempt?.phase === 'cleanupPending') attempt.terminalResponseCustody.released = true;
        },
        inspectObservability(attemptId) {
            const attempt = attempts.get(attemptId);
            if (attempt?.phase === 'cleanupPending') {
                return Object.freeze({
                    service: attempt.logService,
                    settlementPhase: 'cleanupPending' as const,
                });
            }
            if (attempt?.phase === 'restoring') {
                return Object.freeze({ service: null, settlementPhase: 'notPrepared' as const });
            }
            if (attempt) {
                return Object.freeze({
                    service: attempt.admission.service,
                    settlementPhase: attempt.preparedSettlement
                        ? attempt.phase === 'inFlight' ? 'settling' as const : 'prepared' as const
                        : 'notPrepared' as const,
                });
            }
            const terminal = terminalResponses.get(attemptId);
            return terminal ? Object.freeze({
                service: terminal.service,
                settlementPhase: terminal.settlementPrepared ? 'settled' as const : 'notPrepared' as const,
            }) : null;
        },
        async beginConnect(input) {
            return await begin({
                intent: 'connect',
                service: input.service,
                account: null,
                modeId: input.modeId,
                expectedCredentialRevision: null,
                expectedCredentialConfigurationRevision: null,
                ...(input.expectedConfigurationRevision
                    ? { expectedConfigurationRevision: input.expectedConfigurationRevision }
                    : {}),
            });
        },
        async beginReconnect(input) {
            const target = await prepareReconnectTarget(input.account);
            if (!target) {
                return {
                    status: 'unavailable',
                    code: 'connected_account_not_found',
                };
            }
            return await begin({
                ...target,
                ...(input.expectedConfigurationRevision
                    ? { expectedConfigurationRevision: input.expectedConfigurationRevision }
                : {}),
            });
        },
        async resolveConfigurationControlTarget(input) {
            if (await owner.ensureRestored(input) !== null) return null;
            const attempt = readAttempt(input.attemptId);
            if (attempt && await expireAttemptIfNeeded(attempt)) return null;
            if (
                !attempt
                || !attempt.active
                || attempt.phase !== 'configurationRequired'
                || attempt.lastResponse?.status !== 'configurationRequired'
                || attempt.lastResponse.target.kind !== 'attempt'
                || attempt.lastResponse.target.attemptId !== attempt.id
                || !sameService(
                    attempt.lastResponse.target.service,
                    attempt.admission.service,
                )
                || attempt.lastResponse.target.modeId !== attempt.admission.modeId
            ) {
                return null;
            }
            const target = attempt.lastResponse.target;
            attempt.phase = 'inFlight';
            let runtimeCurrent: boolean;
            try {
                runtimeCurrent =
                    await params.runtime.isCurrent(attempt.admission);
            } catch {
                if (attemptOwnershipFailure(attempt)) return null;
                attempt.phase = 'configurationRequired';
                return null;
            }
            if (attemptOwnershipFailure(attempt)) return null;
            attempt.phase = 'configurationRequired';
            if (!runtimeCurrent) return null;
            return Object.freeze({
                target,
                mode: attempt.configurationFields
                    ? applyConnectedAccountConfigurationFields(attempt.admission.descriptor, attempt.configurationFields)
                    : attempt.admission.descriptor,
                occurrenceId: attempt.admission.occurrenceId,
                sourceCustody: attempt.admission.sourceCustody,
            });
        },
        async resumeDevice(input) {
            const existing = readAttempt(input.attemptId);
            if (existing) {
                if ('admission' in existing && existing.preparedSettlement
                    && existing.phase === 'outcomeUnknown' && !input.restoreOnly) {
                    return await settlePrepared(existing, false, true);
                }
                // Poll replies omit display data. A new form resumes the already
                // acknowledged challenge, rather than replaying that pending reply.
                if ('admission' in existing && existing.device
                    && (existing.lastResponse?.status === 'pending'
                        || existing.lastResponse?.status === 'awaitingDeviceAuthorization')) {
                    return deviceAuthorizationResponse(existing.id, existing.device);
                }
                return existing.lastResponse ?? unavailable(input.attemptId);
            }
            const deviceTransactions = params.deviceTransactions;
            if (!deviceTransactions) {
                return {
                    status: 'unavailable',
                    attemptId: input.attemptId,
                    code: 'connected_account_device_transaction_unavailable',
                };
            }
            const credentials = createAttemptCredentialStore();
            const restoration: RestoringStoredAttempt = {
                id: input.attemptId,
                active: true,
                createdAtMs: params.now(),
                credentials,
                pendingDurableOperations: 0,
                oauthTransaction: null,
                phase: 'restoring',
                lastResponse: {
                    status: 'pending',
                    attemptId: input.attemptId,
                    retryAfterMs: 1,
                },
                cleanupTerminalResponse: null,
            };
            if (!installRestoration(restoration)) {
                credentials.clear();
                return {
                    status: 'conflict',
                    attemptId: input.attemptId,
                    code: 'connected_account_attempt_capacity_exhausted',
                };
            }
            let snapshot: Awaited<ReturnType<typeof deviceTransactions.read>>;
            const finishDurableOperation =
                beginDurableOperation(restoration);
            try {
                snapshot = await deviceTransactions.read(input.attemptId, input.record);
            } catch (error) {
                finishDurableOperation();
                const ownershipFailure = attemptOwnershipFailure(restoration);
                if (ownershipFailure) return ownershipFailure;
                discardLocalAttempt(restoration);
                return {
                    status: 'unavailable',
                    attemptId: input.attemptId,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_device_transaction_unavailable' },
                        phase: 'connected_account.attempt.transaction',
                    }),
                };
            }
            const afterRead = attemptOwnershipFailure(restoration);
            if (afterRead) {
                if (snapshot) {
                    try {
                        await compensateLateDurableWrite(
                            restoration,
                            'device',
                        );
                    } finally {
                        finishDurableOperation();
                    }
                } else {
                    finishDurableOperation();
                }
                return afterRead;
            }
            finishDurableOperation();
            if (!snapshot) {
                discardLocalAttempt(restoration);
                return unavailable(input.attemptId);
            }
            restoration.createdAtMs = snapshot.createdAtMs;
            const cleanUpTerminal = async (
                response: AttemptResponse,
            ): Promise<AttemptResponse> => {
                await destroyAttempt(restoration, response, {
                    retainTerminalResponse: false,
                });
                return response;
            };
            if (
                snapshot.attemptId !== input.attemptId
                || snapshot.expiresAtMs <= params.now()
                || snapshot.modeId.length === 0
                || !snapshot.sourceCustody
                || (
                    snapshot.expectedCredentialConfigurationRevision !== null
                    && (
                        typeof snapshot.expectedCredentialConfigurationRevision
                            !== 'string'
                        || snapshot.expectedCredentialConfigurationRevision.length === 0
                    )
                )
                || (
                    snapshot.intent === 'connect'
                    && snapshot.expectedCredentialConfigurationRevision !== null
                )
            ) {
                return await cleanUpTerminal({
                    status: 'unavailable',
                    attemptId: input.attemptId,
                    code: 'connected_account_device_authorization_expired',
                });
            }
            const operationAdmissionFailure =
                await readEffectfulOperationAdmissionFailure({
                    intent: snapshot.intent,
                    service: snapshot.service,
                    attemptId: input.attemptId,
                    authenticationModeId: snapshot.modeId,
                    configurationState:
                        snapshot.expectedConfigurationRevision
                            === 'unconfigured'
                            ? 'unconfigured'
                            : 'configured',
                });
            const afterOperationAdmission =
                attemptOwnershipFailure(restoration);
            if (afterOperationAdmission) return afterOperationAdmission;
            if (operationAdmissionFailure) {
                return await cleanUpTerminal(operationAdmissionFailure);
            }
                let admitted: ConnectedAccountAttemptModeAdmission;
                try {
                    admitted = await params.runtime.admit({
                        service: snapshot.service,
                        modeId: snapshot.modeId,
                    });
                } catch (error) {
                    const ownershipFailure =
                        attemptOwnershipFailure(restoration);
                    if (ownershipFailure) return ownershipFailure;
                    return await cleanUpTerminal({
                        ...runtimeAdmissionFailure(error),
                        attemptId: input.attemptId,
                    });
                }
                const afterAdmission = attemptOwnershipFailure(restoration);
                if (afterAdmission) {
                    await admitted.runtimeCustody?.release();
                    return afterAdmission;
                }
                restoration.runtimeCustody = admitted.runtimeCustody;
                let runtimeCurrent: boolean;
                try {
                    runtimeCurrent = await params.runtime.isCurrent(admitted);
                } catch (error) {
                    const ownershipFailure =
                        attemptOwnershipFailure(restoration);
                    if (ownershipFailure) return ownershipFailure;
                    return await cleanUpTerminal({
                        ...runtimeAdmissionFailure(error),
                        attemptId: input.attemptId,
                    });
                }
                const afterRuntime = attemptOwnershipFailure(restoration);
                if (afterRuntime) return afterRuntime;
                if (
                    admitted.descriptor.kind !== 'oauthDeviceCode'
                    || admitted.descriptor.id !== snapshot.modeId
                    || !snapshotSourceMatchesAdmission(snapshot, admitted)
                    || !sameService(admitted.service, snapshot.service)
                    || !runtimeCurrent
                ) {
                    return await cleanUpTerminal({
                        status: 'conflict',
                        attemptId: input.attemptId,
                        code: 'connected_account_runtime_generation_changed',
                    });
                }
                let expectedProviderIdentity: ActiveStoredAttempt['expectedProviderIdentity'];
                if (snapshot.intent === 'reconnect' && !snapshot.preparedSettlement) {
                    if (!snapshot.account) {
                        return await cleanUpTerminal({
                            status: 'conflict',
                            attemptId: input.attemptId,
                            code: 'connected_account_device_transaction_invalid',
                        });
                    }
                    let exact: Awaited<ReturnType<typeof params.accounts.readExact>>;
                    try {
                        exact = await params.accounts.readExact(snapshot.account);
                    } catch (error) {
                        const ownershipFailure =
                            attemptOwnershipFailure(restoration);
                        if (ownershipFailure) return ownershipFailure;
                        return await cleanUpTerminal(internalAttemptFailure(error, input.attemptId, 'connected_account.attempt.restore_account'));
                    }
                    const afterAccountRead =
                        attemptOwnershipFailure(restoration);
                    if (afterAccountRead) return afterAccountRead;
                    if (
                        !exact
                        || !sameQualifiedConnectedAccountRef(exact.account, snapshot.account)
                        || exact.authenticationModeId !== snapshot.modeId
                        || exact.credentialRevision !== snapshot.expectedCredentialRevision
                        || exact.configurationRevision
                            !== snapshot.expectedCredentialConfigurationRevision
                    ) {
                        return await cleanUpTerminal({
                            status: 'conflict',
                            attemptId: input.attemptId,
                            code: 'connected_account_credential_changed',
                        });
                    }
                    expectedProviderIdentity = exact.providerIdentity;
                }
                let configuration: ConnectedAccountAttemptConfigurationAdmission;
                try {
                    configuration = await params.configuration.admit({
                        intent: snapshot.intent,
                        service: snapshot.service,
                        ...(snapshot.account ? { account: snapshot.account } : {}),
                        mode: admitted.descriptor,
                        occurrenceId: admitted.occurrenceId,
                        sourceCustody: admitted.sourceCustody,
                        ...(snapshot.intent === 'connect' ? { attemptId: snapshot.attemptId } : {}),
                        expectedConfigurationRevision: snapshot.expectedConfigurationRevision,
                    });
                } catch (error) {
                    const ownershipFailure =
                        attemptOwnershipFailure(restoration);
                    if (ownershipFailure) return ownershipFailure;
                    return await cleanUpTerminal({
                        status: 'unavailable',
                        attemptId: input.attemptId,
                        ...projectConnectedAccountFailure(error, {
                            code: { outcome: 'connected_account_configuration_unavailable' },
                            phase: 'connected_account.attempt.configuration',
                        }),
                    });
                }
                const afterConfiguration =
                    attemptOwnershipFailure(restoration);
                if (afterConfiguration) return afterConfiguration;
                if (
                    configuration.status !== 'ready'
                    || configuration.snapshot.revision !== snapshot.expectedConfigurationRevision
                ) {
                    return await cleanUpTerminal({
                        status: 'conflict',
                        attemptId: input.attemptId,
                        code: 'connected_account_configuration_changed',
                    });
                }
                try {
                    for (const [key, value] of Object.entries(snapshot.stagedCredentials)) {
                        await credentials.set(key, value);
                    }
                } catch {
                    return await cleanUpTerminal({
                        status: 'conflict',
                        attemptId: input.attemptId,
                        code: 'connected_account_device_transaction_invalid',
                    });
                }
                const afterCredentials =
                    attemptOwnershipFailure(restoration);
                if (afterCredentials) {
                    credentials.clear();
                    return afterCredentials;
                }
                const preparedSettlement = snapshot.preparedSettlement;
                if (
                    preparedSettlement
                    && (
                        preparedSettlement.intent !== snapshot.intent
                        || !sameService(preparedSettlement.service, snapshot.service)
                        || !connectedAccountSourceCustodyV1Equal(
                            preparedSettlement.sourceCustody,
                            admitted.sourceCustody,
                        )
                        || preparedSettlement.authenticationModeId !== snapshot.modeId
                        || preparedSettlement.expectedCredentialRevision !== snapshot.expectedCredentialRevision
                        || preparedSettlement.expectedCredentialConfigurationRevision
                            !== snapshot.expectedCredentialConfigurationRevision
                        || preparedSettlement.expectedConfigurationRevision !== snapshot.expectedConfigurationRevision
                        || !isCanonicalAccountId(preparedSettlement.accountId)
                        || (
                            snapshot.account !== undefined
                            && !sameQualifiedConnectedAccountRef({
                                service: preparedSettlement.service,
                                accountId: preparedSettlement.accountId,
                            }, snapshot.account)
                        )
                    )
                ) {
                    return await cleanUpTerminal({
                        status: 'conflict',
                        attemptId: input.attemptId,
                        code: 'connected_account_device_transaction_invalid',
                    });
                }
                const attempt: ActiveStoredAttempt = {
                    id: snapshot.attemptId,
                    active: true,
                    createdAtMs: snapshot.createdAtMs,
                    intent: snapshot.intent,
                    account: snapshot.account ?? null,
                    expectedProviderIdentity,
                    expectedCredentialRevision: snapshot.expectedCredentialRevision,
                    expectedCredentialConfigurationRevision:
                        snapshot.expectedCredentialConfigurationRevision,
                    admission: Object.freeze({
                        ...admitted,
                        modeId: admitted.descriptor.id,
                    }),
                    configuration,
                    credentials,
                    pendingDurableOperations: 0,
                    preparedSettlement: preparedSettlement ?? null,
                    preparedSettlementAcknowledged: preparedSettlement !== undefined,
                    decisiveSettlement: null,
                    oauthTransaction: null,
                    oauthExpiresAtMs: null,
                    oauthAuthorizationUrl: null,
                    device: {
                        expiresAtMs: snapshot.expiresAtMs,
                        pollIntervalMs: snapshot.pollIntervalMs,
                        nextPollAtMs: snapshot.nextPollAtMs,
                        verificationUri: snapshot.verificationUri,
                        ...(snapshot.verificationUriComplete === undefined
                            ? {}
                            : { verificationUriComplete: snapshot.verificationUriComplete }),
                        ...(snapshot.userCode === undefined ? {} : { userCode: snapshot.userCode }),
                    },
                    phase: 'awaitingDeviceAuthorization',
                    lastResponse: null,
                    cleanupTerminalResponse: null,
                };
                const response = deviceAuthorizationResponse(attempt.id, snapshot);
                if (preparedSettlement) {
                    attempt.phase = 'outcomeUnknown';
                    attempt.lastResponse = {
                        status: 'outcomeUnknown',
                        attemptId: attempt.id,
                        diagnostic: { code: 'connected_account_settlement_outcome_unknown' },
                    };
                    const beforeActivation =
                        attemptOwnershipFailure(restoration);
                    if (beforeActivation) return beforeActivation;
                    attempts.set(attempt.id, attempt);
                    scheduleExpiryReclaim();
                    return input.restoreOnly ? attempt.lastResponse : await settlePrepared(attempt, false, true);
                }
                attempt.lastResponse = response;
                const beforeActivation =
                    attemptOwnershipFailure(restoration);
                if (beforeActivation) return beforeActivation;
                attempts.set(attempt.id, attempt);
                scheduleExpiryReclaim();
                return response;
        },
        async continueConnect(input) {
            const attempt = readAttempt(input.attemptId);
            if (!attempt) return unavailable(input.attemptId);
            const expired = await expireAttemptIfNeeded(attempt);
            if (expired) return expired;
            if (attempt.phase !== 'configurationRequired' || attempt.intent !== 'connect') {
                return {
                    status: 'conflict',
                    attemptId: input.attemptId,
                    code: attempt.phase === 'inFlight'
                        ? 'connected_account_attempt_in_progress'
                        : 'connected_account_attempt_phase_mismatch',
                    };
            }
            attempt.phase = 'inFlight';
            let configuration: ConnectedAccountAttemptConfigurationAdmission;
            try {
                configuration = await params.configuration.admit({
                    intent: 'connect',
                    service: attempt.admission.service,
                    mode: attempt.configurationFields
                        ? applyConnectedAccountConfigurationFields(attempt.admission.descriptor, attempt.configurationFields)
                        : attempt.admission.descriptor,
                    attemptId: attempt.id,
                    occurrenceId: attempt.admission.occurrenceId,
                    sourceCustody: attempt.admission.sourceCustody,
                    ...(input.expectedConfigurationRevision
                        ? { expectedConfigurationRevision: input.expectedConfigurationRevision }
                        : {}),
                });
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) return ownershipFailure;
                attempt.phase = 'configurationRequired';
                return {
                    status: 'unavailable',
                    attemptId: input.attemptId,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_configuration_unavailable' },
                        phase: 'connected_account.attempt.configuration',
                    }),
                };
            }
            const afterConfiguration = attemptOwnershipFailure(attempt);
            if (afterConfiguration) return afterConfiguration;
            if (configuration.status !== 'ready') {
                if (configuration.status === 'configurationRequired') {
                    attempt.phase = 'configurationRequired';
                    const response: AttemptResponse = {
                        status: 'configurationRequired',
                        attemptId: attempt.id,
                        target: configuration.target,
                        missingFieldIds: Object.freeze([...configuration.missingFieldIds]),
                    };
                    attempt.lastResponse = response;
                    return response;
                }
                const response: AttemptResponse = {
                    status: configuration.status,
                    attemptId: attempt.id,
                    code: configuration.code,
                };
                await destroyAttempt(attempt, response);
                return response;
            }
            if (
                input.expectedConfigurationRevision !== undefined
                && configuration.snapshot.revision !== input.expectedConfigurationRevision
            ) {
                const response: AttemptResponse = {
                    status: 'conflict',
                    attemptId: attempt.id,
                    code: 'connected_account_configuration_changed',
                };
                await destroyAttempt(attempt, response);
                return response;
            }
            if (
                configuration.snapshot.target.kind !== 'attempt'
                || configuration.snapshot.target.attemptId !== attempt.id
                || !sameService(configuration.snapshot.target.service, attempt.admission.service)
                || configuration.snapshot.target.modeId !== attempt.admission.modeId
            ) {
                const response: AttemptResponse = {
                    status: 'conflict',
                    attemptId: attempt.id,
                    code: 'connected_account_configuration_target_mismatch',
                };
                await destroyAttempt(attempt, response);
                return response;
            }
            attempt.configuration = configuration;
            // Provider-discovered fields exist only after authentication staged its credential.
            if (attempt.configurationFields) {
                return await invoke(attempt, { kind: 'reconcile' });
            }
            const operationAdmissionFailure =
                await rejectAttemptWhenEffectfulOperationIsDisallowed(attempt);
            if (operationAdmissionFailure) return operationAdmissionFailure;
            const beforeProviderFlow = attemptOwnershipFailure(attempt);
            if (beforeProviderFlow) return beforeProviderFlow;
            attempt.phase = attempt.admission.descriptor.kind === 'manual'
                ? 'awaitingManual'
                : attempt.admission.descriptor.kind === 'oauthAuthorizationCode'
                    ? 'awaitingOAuth'
                    : 'awaitingDeviceAuthorization';
            const response: AttemptResponse = attempt.phase === 'awaitingManual'
                ? { status: 'awaitingManual', attemptId: attempt.id }
                : { status: 'starting', attemptId: attempt.id };
            if (attempt.phase === 'awaitingManual') {
                attempt.phase = 'inFlight';
                const addressFailure = await acknowledgeAttemptAddress(attempt, 'awaitingManual');
                if (addressFailure) return addressFailure;
                attempt.phase = 'awaitingManual';
            }
            attempt.lastResponse = response;
            if (attempt.phase !== 'awaitingManual') {
                attempt.phase = 'starting';
                startProviderFlowInBackground(attempt);
            }
            return response;
        },
        async submitManual(input) {
            const attempt = readAttempt(input.attemptId);
            if (!attempt) return unavailable(input.attemptId);
            if (attempt.phase !== 'awaitingManual' || attempt.admission.descriptor.kind !== 'manual') {
                return {
                    status: 'conflict',
                    attemptId: input.attemptId,
                    code: attempt.phase === 'inFlight'
                        ? 'connected_account_attempt_in_progress'
                        : 'connected_account_attempt_phase_mismatch',
                };
            }
            const selectedFieldIds = new Set(listConnectedAccountSecretCredentialKeysV1(attempt.admission.descriptor).values());
            if (!areConnectedAccountManualFieldsValidV1(attempt.admission.descriptor, input.fields, input.selectedSecrets)
                || Object.keys(input.selectedSecrets ?? {}).some(fieldId => !selectedFieldIds.has(fieldId))) {
                return {
                    status: 'rejected', attemptId: attempt.id,
                    code: 'connected_account_manual_fields_invalid',
                };
            }
            return await invoke(attempt, {
                kind: 'submitManual',
                fields: Object.freeze({ ...input.fields }),
            }, input.signal, {
                selectedSecrets: input.selectedSecrets && Object.freeze({ ...input.selectedSecrets }),
                savedSecretName: input.savedSecretName?.trim() || undefined,
            });
        },
        async completeOAuth(input) {
            let attempt = readAttempt(input.attemptId);
            if (!attempt) {
                const restored = await restoreOAuthAttempt(input.attemptId);
                if ('response' in restored) return restored.response;
                attempt = restored.attempt;
            }
            if (attempt.phase === 'outcomeUnknown') {
                if (attempt.preparedSettlement) {
                    return await settlePrepared(attempt, false, true);
                }
                if (attempt.admission.descriptor.outcomeReconciliation === 'none') {
                    const response: AttemptResponse = {
                        status: 'reconnectRequired',
                        attemptId: attempt.id,
                        code: 'connected_account_authentication_outcome_unknown',
                        diagnostic: attempt.lastResponse?.status === 'outcomeUnknown'
                            ? attempt.lastResponse.diagnostic : undefined,
                    };
                    attempt.phase = 'reconnectRequired';
                    attempt.lastResponse = response;
                    await destroyAttempt(attempt, response);
                    return response;
                }
                return attempt.lastResponse ?? {
                    status: 'outcomeUnknown',
                    attemptId: attempt.id,
                    diagnostic: { code: 'connected_account_provider_operation_interrupted' },
                };
            }
            if (
                attempt.phase !== 'awaitingOAuth'
                || attempt.admission.descriptor.kind !== 'oauthAuthorizationCode'
            ) {
                return {
                    status: 'conflict',
                    attemptId: input.attemptId,
                    code: attempt.phase === 'inFlight'
                        ? 'connected_account_attempt_in_progress'
                        : 'connected_account_attempt_phase_mismatch',
                    };
            }
            attempt.phase = 'inFlight';
            const beforeCompletion = await checkAttemptActive(attempt);
            if (beforeCompletion) {
                attempt.phase = 'rejected';
                attempt.lastResponse = beforeCompletion;
                await destroyAttempt(attempt, beforeCompletion);
                return beforeCompletion;
            }
            const operationAdmissionFailure =
                await rejectAttemptWhenEffectfulOperationIsDisallowed(attempt);
            if (operationAdmissionFailure) return operationAdmissionFailure;
            const beforeCompletionEffect = attemptOwnershipFailure(attempt);
            if (beforeCompletionEffect) return beforeCompletionEffect;
            if (attempt.installedOAuth) {
                const installed = attempt.installedOAuth;
                const { completion } = input;
                if (!('code' in completion) || completion.state !== installed.entryDigest
                    || completion.callbackUrl !== installed.callbackUrl || completion.iss !== undefined) {
                    attempt.phase = 'awaitingOAuth';
                    return { status: 'rejected', attemptId: attempt.id, code: 'connected_account_oauth_completion_invalid' };
                }
                let account: PluginConnectedAccountRef;
                try {
                    account = await installed.complete(formatBrokerOAuthAppReturnV1(
                        installed.callbackUrl, completion.state, completion.code));
                } catch (error) {
                    const ownershipFailure = attemptOwnershipFailure(attempt);
                    if (ownershipFailure) return ownershipFailure;
                    const failure = projectConnectedAccountFailure(error, {
                        code: { fallback: 'broker_operation_unavailable' }, phase: 'connected_account.attempt.complete',
                    });
                    if (failure.code === 'connected_account_oauth_denied') {
                        const response: AttemptResponse = { status: 'rejected', attemptId: attempt.id, ...failure };
                        await destroyAttempt(attempt, response);
                        return response;
                    }
                    attempt.phase = 'awaitingOAuth';
                    return { status: 'unavailable', attemptId: attempt.id, ...failure };
                }
                attempt.phase = 'connected';
                const response: AttemptResponse = { status: 'connected', attemptId: attempt.id, account };
                await destroyAttempt(attempt, response);
                return response;
            }
            // RFC 9207: compare the returned issuer exactly before consuming the
            // callback or sending its code to the authorization server.
            if ((input.completion.iss !== undefined && input.completion.iss !== attempt.oauthIssuer)
                || (input.completion.iss === undefined && attempt.oauthIssuerResponseParameterRequired === true)) {
                const response: AttemptResponse = {
                    status: 'rejected', attemptId: attempt.id,
                    code: 'connected_account_oauth_issuer_invalid',
                };
                if ('denial' in input.completion) attempt.phase = 'awaitingOAuth';
                else await destroyAttempt(attempt, response);
                return response;
            }
            let completion: ConnectedAccountOAuthCallbackCompletion & { pkceVerifier: string };
            try {
                completion = await attempt.oauthTransaction!.acceptCompletion(input.completion);
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) return ownershipFailure;
                const response: AttemptResponse = {
                    status: 'rejected',
                    attemptId: attempt.id,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_oauth_completion_invalid' },
                        phase: 'connected_account.attempt.completion',
                    }),
                };
                if ('denial' in input.completion) attempt.phase = 'awaitingOAuth';
                else await destroyAttempt(attempt, response);
                return response;
            }
            const afterCompletion = attemptOwnershipFailure(attempt);
            if (afterCompletion) {
                await compensateLateDurableWrite(attempt, 'oauth');
                return afterCompletion;
            }
            if ('denial' in completion) {
                const machineId = params.resolveExecutionMachine?.()?.machineId;
                const diagnostic: ConnectedAccountOAuthDenialDiagnostic = {
                    denial: completion.denial,
                    ...(attempt.admission.serviceName ? { providerName: attempt.admission.serviceName } : {}),
                    retry: attempt.account && attempt.intent === 'reconnect'
                        ? { operation: 'beginReconnect', account: attempt.account }
                        : { operation: 'beginConnect', service: attempt.admission.service, modeId: attempt.admission.modeId },
                    ...(machineId ? { machineId } : {}),
                };
                const response: AttemptResponse = { status: 'rejected', attemptId: attempt.id,
                    code: 'connected_account_oauth_denied', diagnostic };
                await destroyAttempt(attempt, response);
                return response;
            }
            attempt.phase = 'outcomeUnknown';
            attempt.lastResponse = {
                status: 'outcomeUnknown',
                attemptId: attempt.id,
                diagnostic: { code: 'connected_account_provider_operation_interrupted' },
            };
            try {
                await acknowledgeOAuthTransaction(attempt, 'outcomeUnknown');
            } catch (error) {
                const ownershipFailure = attemptOwnershipFailure(attempt);
                if (ownershipFailure) {
                    await compensateLateDurableWrite(attempt, 'oauth');
                    return ownershipFailure;
                }
                const response: AttemptResponse = {
                    status: 'unavailable',
                    attemptId: attempt.id,
                    ...projectConnectedAccountFailure(error, {
                        code: { outcome: 'connected_account_oauth_transaction_unavailable' },
                        phase: 'connected_account.attempt.transaction',
                    }),
                };
                attempt.phase = 'rejected';
                attempt.lastResponse = response;
                await destroyAttempt(attempt, response);
                return response;
            }
            const afterAcknowledge = await checkAttemptActive(attempt);
            if (afterAcknowledge) {
                const uncertain = preservePossibleProviderOutcome(
                    attempt,
                    afterAcknowledge,
                );
                if (uncertain) return uncertain;
                if (attemptOwnershipFailure(attempt)) {
                    await compensateLateDurableWrite(attempt);
                } else {
                    await destroyAttempt(attempt, afterAcknowledge);
                }
                return afterAcknowledge;
            }
            return await invoke(attempt, {
                kind: 'completeOAuth',
                completion: Object.freeze({ ...completion }),
            }, input.signal);
        },
        async pollDevice(input) {
            const attempt = readAttempt(input.attemptId);
            if (!attempt) return unavailable(input.attemptId);
            if (
                attempt.phase !== 'awaitingDeviceAuthorization'
                || attempt.admission.descriptor.kind !== 'oauthDeviceCode'
            ) {
                return {
                    status: 'conflict',
                    attemptId: input.attemptId,
                    code: attempt.phase === 'inFlight'
                        ? 'connected_account_attempt_in_progress'
                        : 'connected_account_attempt_phase_mismatch',
                };
            }
            const nowMs = params.now();
            if (!attempt.device || nowMs >= attempt.device.expiresAtMs) {
                const response: AttemptResponse = {
                    status: 'unavailable',
                    attemptId: attempt.id,
                    code: 'connected_account_device_authorization_expired',
                };
                await destroyAttempt(attempt, response);
                return response;
            }
            if (nowMs < attempt.device.nextPollAtMs) {
                return {
                    status: 'pending',
                    attemptId: attempt.id,
                    retryAfterMs: Math.max(
                        1,
                        attempt.device.nextPollAtMs - nowMs,
                    ),
                };
            }
            return await invoke(attempt, { kind: 'pollDevice' }, input.signal);
        },
        async reconcile(input) {
            const attempt = readAttempt(input.attemptId);
            if (!attempt) {
                return terminalResponses.get(input.attemptId)?.response
                    ?? unavailable(input.attemptId);
            }
            const expired = await expireAttemptIfNeeded(attempt);
            if (expired) return expired;
            if (attempt.phase === 'reconnectRequired') return attempt.lastResponse ?? unavailable(input.attemptId);
            if (attempt.phase !== 'outcomeUnknown') {
                return {
                    status: 'conflict',
                    attemptId: input.attemptId,
                    code: attempt.phase === 'inFlight'
                        ? 'connected_account_attempt_in_progress'
                        : 'connected_account_attempt_phase_mismatch',
                };
            }
            if (attempt.preparedSettlement) {
                return await settlePrepared(attempt, false, true);
            }
            if (attempt.admission.descriptor.outcomeReconciliation === 'providerCheck') {
                attempt.phase = 'inFlight';
                const before = await checkAttemptActive(attempt);
                if (before) {
                    return await resolveReconciliationCurrentness(
                        attempt,
                        before,
                    );
                }
                return await invoke(attempt, { kind: 'reconcile' }, input.signal);
            }
            if (
                attempt.admission.descriptor.outcomeReconciliation === 'lateEvidence'
                && params.lateEvidence
            ) {
                attempt.phase = 'inFlight';
                const before = await checkAttemptActive(attempt);
                if (before) {
                    return await resolveReconciliationCurrentness(
                        attempt,
                        before,
                    );
                }
                const operationAdmissionFailure =
                    await rejectAttemptWhenEffectfulOperationIsDisallowed(
                        attempt,
                    );
                if (operationAdmissionFailure) {
                    return operationAdmissionFailure;
                }
                const beforeLateEvidence = attemptOwnershipFailure(attempt);
                if (beforeLateEvidence) return beforeLateEvidence;
                const acquiredAtMs = params.now();
                let result: ProviderResult;
                try {
                    result = await params.lateEvidence.reconcile({
                        attemptId: attempt.id,
                        service: attempt.admission.service,
                        ...(attempt.account ? { account: attempt.account } : {}),
                    });
                } catch (error) {
                    const currentness = await checkAttemptActive(attempt);
                    if (currentness) {
                        return await resolveReconciliationCurrentness(
                            attempt,
                            currentness,
                        );
                    }
                    attempt.phase = 'outcomeUnknown';
                    const response: AttemptResponse = {
                        status: 'outcomeUnknown',
                        attemptId: attempt.id,
                        diagnostic: projectConnectedAccountFailure(error, {
                            code: { outcome: 'connected_account_late_evidence_unavailable' },
                            phase: 'connected_account.attempt.reconciliation',
                        }).diagnostic ?? { code: 'connected_account_late_evidence_unavailable' },
                    };
                    attempt.lastResponse = response;
                    return response;
                }
                return await handleProviderResult(
                    attempt,
                    snapshotProviderResult(result),
                    false,
                    acquiredAtMs,
                );
            }
            attempt.phase = 'reconnectRequired';
            const response: AttemptResponse = {
                status: 'reconnectRequired',
                attemptId: attempt.id,
                code: 'connected_account_authentication_reconciliation_unavailable',
                diagnostic: attempt.lastResponse?.status === 'outcomeUnknown'
                    ? attempt.lastResponse.diagnostic : undefined,
            };
            attempt.lastResponse = response;
            await destroyAttempt(attempt, response);
            return response;
        },
        async cancel(input) {
            const attempt = readAttempt(input.attemptId);
            if (!attempt) {
                const terminal = terminalResponses.get(input.attemptId);
                if (terminal) terminal.custody.released = true;
                terminalResponses.delete(input.attemptId);
                return terminal?.response ?? unavailable(input.attemptId);
            }
            if (attempt.phase === 'cleanupPending') {
                const terminalResponse = attempt.cleanupTerminalResponse;
                try {
                    await continueCleanupAttempt(attempt);
                } catch {
                    return attempts.get(input.attemptId)?.lastResponse
                        ?? attempt.lastResponse;
                }
                return terminalResponses.get(input.attemptId)?.response
                    ?? terminalResponse;
            }
            if (attempt.phase === 'restoring') {
                const response: AttemptResponse = {
                    status: 'cancelled',
                    attemptId: attempt.id,
                };
                await destroyAttempt(attempt, response);
                return response;
            }
            if (attempt.decisiveSettlement) {
                return await attempt.decisiveSettlement;
            }
            if (
                attempt.preparedSettlement
                && attempt.phase === 'outcomeUnknown'
                && attempt.lastResponse?.status === 'outcomeUnknown'
            ) {
                return attempt.lastResponse;
            }
            const expired = await expireAttemptIfNeeded(attempt);
            if (expired) return expired;
            const shouldCancelProvider = attempt.admission.descriptor.kind !== 'manual'
                && attempt.configuration !== null;
            attempt.active = false;
            if (shouldCancelProvider) {
                const context = contextFor(attempt);
                void Promise.resolve().then(async () => {
                    await params.runtime.invoke({
                        admission: attempt.admission,
                        operation: { kind: 'cancel' },
                        context,
                    });
                }).catch(() => undefined);
            }
            attempt.phase = 'cancelled';
            const response: AttemptResponse = {
                status: 'cancelled',
                attemptId: attempt.id,
            };
            attempt.lastResponse = response;
            await destroyAttempt(attempt, response);
            return response;
        },
        async read(input) {
            input.signal?.throwIfAborted();
            let attempt = readAttempt(input.attemptId);
            if (!attempt) {
                const restored = await owner.ensureRestored({ attemptId: input.attemptId, signal: input.signal });
                if (restored) return restored;
                attempt = readAttempt(input.attemptId);
            }
            if (!attempt) {
                return terminalResponses.get(input.attemptId)?.response
                    ?? unavailable(input.attemptId);
            }
            if (attempt.phase === 'cleanupPending') {
                const terminalResponse = attempt.cleanupTerminalResponse;
                try {
                    await continueCleanupAttempt(attempt);
                } catch {
                    return attempts.get(input.attemptId)?.lastResponse
                        ?? attempt.lastResponse;
                }
                return terminalResponses.get(input.attemptId)?.response
                    ?? terminalResponse;
            }
            const providerStart = input.waitForProviderStart && 'admission' in attempt ? attempt.providerStart : undefined;
            const expired = await expireAttemptIfNeeded(attempt);
            if (!expired && providerStart) {
                const pending = providerStart.promise;
                if (!input.signal) return await pending;
                const signal = input.signal;
                return await new Promise<AttemptResponse>((resolve, reject) => {
                    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
                    signal.addEventListener('abort', abort, { once: true });
                    if (signal.aborted) abort();
                    else void pending.then(response => { signal.removeEventListener('abort', abort); resolve(response); });
                });
            }
            return expired ?? attempt.lastResponse ?? unavailable(input.attemptId);
        },
        dispose() {
            disposed = true;
            clearExpiryTimer();
            terminalResponses.clear();
            for (const attempt of attempts.values()) {
                if ('admission' in attempt) {
                    attempt.installedOAuth?.close();
                    const retired = attemptOwnershipFailure(attempt);
                    if (retired) attempt.providerStart?.settle(retired);
                }
                const custody = 'admission' in attempt ? attempt.admission.runtimeCustody : attempt.runtimeCustody;
                void custody?.release().catch(() => undefined);
            }
        },
    });
    return owner;
}
