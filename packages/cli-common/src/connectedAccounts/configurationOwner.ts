import { ConnectedAccountAttemptTransactionApiError } from './attemptTransactionApi.js';
import { ConnectedAccountPublicOAuthScopesV1Schema } from '@happier-dev/protocol/features/payload/capabilities/connectedServicesCapabilities';
import type { ConnectedAccountRuntimeConfiguration as PluginConnectedAccountRuntimeConfiguration } from './authenticationTypes.js';
import type { PluginContributionRef, JsonValue } from '../plugins/registration/contracts.js';
import type { QualifiedConnectedAccountConfigurationPatchV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { ConnectedAccountScopeChangeResult } from './establishedRuntimeTypes.js';
import type { PluginDiagnosticData } from '../plugins/errors.js';
import type {
    FeaturesResponse,
    PluginConnectedAccountAuthenticationModeV2,
} from '@happier-dev/protocol';

import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeConnectedAccountConfigurationV1 } from '@happier-dev/protocol/connect/execute-configuration-action';
import type { ConnectedAccountCredentialSecretReader, ConnectedAccountCredentialOperationSecretReader } from './credentialMaterial.js';

import type {
    ConnectedAccountAttemptAddressOwner,
    ConnectedAccountAttemptConfigurationAdmission,
} from './authenticationAttemptOwner.js';
import { cloneStrictPluginJsonValue } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { ConnectedAccountSourceCustodyV1 } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { PluginConnectedAccountAuthenticationModeV2Schema, requiresConnectedAccountConfigurationRevisionV1, type PluginConnectedAccountConfigurationFieldV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';

type MaybePromise<T> = T | Promise<T>;
type RuntimeIdentity = Readonly<{
    occurrenceId: string;
    sourceCustody: ConnectedAccountSourceCustodyV1;
}>;
type ConnectedAccountModeConfiguration =
    Extract<
        PluginConnectedAccountAuthenticationModeV2,
        { kind: 'oauthAuthorizationCode' | 'oauthDeviceCode' }
    >['configuration'];
type ConnectedAccountConfigurationField =
    NonNullable<ConnectedAccountModeConfiguration>['fields'][number];
type PublicOAuthClient = Awaited<ReturnType<NonNullable<PluginConnectedAccountRuntimeConfiguration['getPublicOAuthClient']>>>;
const UNCONFIGURED_REVISION = 'unconfigured';

export type ConnectedAccountConfigurationTarget =
    PluginConnectedAccountRuntimeConfiguration['target'];

export type ConnectedAccountConfigurationRecord = Readonly<{
    revision: string;
    values: Readonly<Record<string, JsonValue>>;
    secretRefs: Readonly<Record<string, string>>;
    /**
     * Account/attempt-scoped secret bytes. Persistence must keep this field
     * inside the existing opaque configuration/attempt envelope; service
     * targets use Account Settings SavedSecret references instead.
     */
    secretValues?: Readonly<Record<string, string>>;
}>;

export function parseConnectedAccountConfigurationRecordContent(
    input: unknown,
    revision: string,
    scope?: 'service' | 'account' | 'attempt',
): ConnectedAccountConfigurationRecord {
    assertBoundedIdentity(revision, 'Connected-account configuration revision');
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        throw invalid('Connected-account configuration content must be a plain object');
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) {
        throw invalid('Connected-account configuration content must be plain data');
    }
    const keys = Reflect.ownKeys(input);
    if (
        (keys.length !== 2 && keys.length !== 3)
        || !keys.includes('values')
        || !keys.includes('secretRefs')
        || (keys.length === 3 && !keys.includes('secretValues'))
    ) {
        throw invalid('Connected-account configuration content has an invalid shape');
    }
    const valuesProperty = Object.getOwnPropertyDescriptor(input, 'values');
    const secretRefsProperty = Object.getOwnPropertyDescriptor(input, 'secretRefs');
    const secretValuesProperty = Object.getOwnPropertyDescriptor(input, 'secretValues');
    if (
        !valuesProperty?.enumerable
        || !('value' in valuesProperty)
        || !secretRefsProperty?.enumerable
        || !('value' in secretRefsProperty)
        || (
            secretValuesProperty !== undefined
            && (
                !secretValuesProperty.enumerable
                || !('value' in secretValuesProperty)
            )
        )
    ) {
        throw invalid('Connected-account configuration content must be plain data');
    }
    const values = cloneOwnRecord(
        valuesProperty.value as Readonly<Record<string, unknown>>,
        (entry) => {
            try {
                return cloneStrictPluginJsonValue(entry, 'Connected-account configuration value') as JsonValue;
            } catch (error) {
                throw invalid(error instanceof Error ? error.message : 'Connected-account configuration value must contain strict JSON data');
            }
        },
    );
    const secretRefs = cloneOwnRecord(
        secretRefsProperty.value as Readonly<Record<string, unknown>>,
        (entry, key) => {
            if (
                typeof entry !== 'string'
                || entry.length === 0
                || entry.length > MAX_SECRET_REFERENCE_LENGTH
            ) {
                throw invalid(`Configuration secret reference '${key}' is invalid`);
            }
            return entry;
        },
    );
    const secretValues = secretValuesProperty === undefined
        ? undefined
        : cloneOwnRecord(
            secretValuesProperty.value as Readonly<Record<string, unknown>>,
            (entry, key) => {
                if (
                    typeof entry !== 'string'
                    || entry.length === 0
                    || entry.length > MAX_SECRET_VALUE_LENGTH
                ) {
                    throw invalid(`Inline configuration secret '${key}' is invalid`);
                }
                return entry;
            },
        );
    if (scope === 'service' && secretValues !== undefined) {
        throw new Error('Connected-account service configuration cannot contain inline secret bytes');
    }
    if (scope !== undefined && scope !== 'service' && Object.keys(secretRefs).length > 0) {
        throw new Error('Connected-account account and attempt configuration cannot contain SavedSecret references');
    }
    return Object.freeze({
        revision,
        values,
        secretRefs,
        ...(secretValues ? { secretValues } : {}),
    });
}

type ConfigurationReplacement = Readonly<{
    values: Readonly<Record<string, unknown>>;
    secretRefs: Readonly<Record<string, unknown>>;
    secretValues?: Readonly<Record<string, unknown>>;
}>;

type ConfigurationPersistenceRefusal = Readonly<{
    status: 'conflict' | 'unavailable';
    code: string;
    diagnostic?: PluginDiagnosticData;
}>;

type ConfigurationPersistenceReplaceResult =
    | Readonly<{ status: 'committed'; record: ConnectedAccountConfigurationRecord }>
    | (Omit<ConfigurationPersistenceRefusal, 'code'> & Readonly<{ code?: string }>);

type AdmittedScopeChange = Readonly<{
    credentialRevision: QualifiedConnectedAccountConfigurationPatchV4['expectedCredentialRevision'];
    effect: NonNullable<QualifiedConnectedAccountConfigurationPatchV4['scopeChange']>;
}>;

export type PrepareConnectedAccountScopeChange = (input: Readonly<{
    account: Extract<ConnectedAccountConfigurationTarget, { kind: 'account' }>['account'];
    expectedConfigurationRevision: string | null;
    values: Readonly<Record<string, JsonValue>>;
}>, signal?: AbortSignal) => Promise<Readonly<{
    credentialRevision: AdmittedScopeChange['credentialRevision'];
    decision: ConnectedAccountScopeChangeResult;
}>>;

type AttemptConfigurationTarget = Extract<ConnectedAccountConfigurationTarget, { kind: 'attempt' }>;

export type ConnectedAccountAttemptConfigurationStore = Readonly<{
    read(target: AttemptConfigurationTarget): Promise<ConnectedAccountConfigurationRecord | null>;
    replace(input: Readonly<{
        target: AttemptConfigurationTarget;
        expectedRevision: string | null;
        replacement: Omit<ConnectedAccountConfigurationRecord, 'revision'>;
    }>): Promise<
        | Readonly<{ status: 'committed'; record: ConnectedAccountConfigurationRecord }>
        | ConfigurationPersistenceRefusal
    >;
    destroy(attemptId: string): Promise<void>;
}>;

/** Configuration projection over the existing sealed attempt transaction. */
export function createConnectedAccountAttemptConfigurationStore(params: Readonly<{
    createRevision(): string;
    transactions?: Readonly<{
        address?: ConnectedAccountAttemptAddressOwner;
    }>;
}>): ConnectedAccountAttemptConfigurationStore {
    async function read(target: AttemptConfigurationTarget): Promise<ConnectedAccountConfigurationRecord | null> {
        const record = await params.transactions?.address?.read(target.attemptId);
        if (!record) return null;
        if (!sameService(record.scope.service, target.service) || record.scope.modeId !== target.modeId) return null;
        return params.transactions?.address?.readConfiguration?.(record) ?? null;
    }

    return Object.freeze({
        read,
        async replace(input: Readonly<{
            target: AttemptConfigurationTarget;
            expectedRevision: string | null;
            replacement: Omit<ConnectedAccountConfigurationRecord, 'revision'>;
        }>) {
            const code = 'connected_account_configuration_persistence_unavailable';
            const unavailable = (failureCause?: ReturnType<typeof projectActionFailureCauseV1>): ConfigurationPersistenceRefusal =>
                Object.freeze({ status: 'unavailable', code,
                    ...(failureCause ? { diagnostic: { code, severity: 'error' as const, details: { failureCause: { ...failureCause } } } } : {}) });
            const address = params.transactions?.address;
            let phase = 'connected_account.configuration.attempt_address_read';
            try {
                if (address) {
                    const transaction = await address.read(input.target.attemptId);
                    // Do not distinguish absent and inaccessible addressed transactions.
                    if (!transaction) return unavailable();
                    if (!address.readConfiguration || !address.replaceConfiguration) return unavailable({
                        phase: 'connected_account.configuration.attempt_replace', errorClass: 'Error',
                        errorCode: 'configuration_port_unavailable', httpStatus: null,
                    });
                    phase = 'connected_account.configuration.attempt_configuration_read';
                    if (!sameService(transaction.scope.service, input.target.service)
                        || transaction.scope.modeId !== input.target.modeId
                        || ((await address.readConfiguration(transaction))?.revision ?? null) !== input.expectedRevision) {
                        return Object.freeze({ status: 'conflict' as const, code: 'connected_account_configuration_changed' });
                    }
                    phase = 'connected_account.configuration.attempt_replace';
                    const record = parseConnectedAccountConfigurationRecordContent(input.replacement, params.createRevision(), 'attempt');
                    await address.replaceConfiguration({ attemptId: input.target.attemptId, record: transaction, configuration: record });
                    return Object.freeze({ status: 'committed' as const, record });
                }
                return unavailable({ phase, errorClass: 'Error', errorCode: 'address_port_unavailable', httpStatus: null });
            } catch (error) {
                if (error instanceof ConnectedAccountAttemptTransactionApiError && error.code === 'broker_operation_unavailable') {
                    return { status: 'unavailable' as const, code: error.code };
                }
                return unavailable(projectActionFailureCauseV1(error, phase));
            }
        },
        async destroy(_attemptId: string): Promise<void> {
            // The attempt lifecycle deletes the addressed transaction and its configuration together.
        },
    });
}

type ConfigurationControlView = Readonly<{
    mode: PluginConnectedAccountAuthenticationModeV2;
    status: 'ready' | 'configurationRequired';
    revision: string | null;
    values: Readonly<Record<string, JsonValue>>;
    configuredSecretFieldIds: readonly string[];
    missingFieldIds: readonly string[];
}>;

function configurationControlView(
    normalized: Awaited<ReturnType<typeof normalizeConnectedAccountConfigurationV1>>,
    mode: PluginConnectedAccountAuthenticationModeV2,
): ConfigurationControlView {
    return Object.freeze({
        mode,
        status: !modeConfiguration(mode) || normalized.revision !== null && normalized.missingFieldIds.length === 0
            ? 'ready' as const
            : 'configurationRequired' as const,
        revision: normalized.revision,
        values: normalized.values,
        configuredSecretFieldIds: Object.freeze([...new Set([
            ...Object.keys(normalized.secretRefs),
            ...Object.keys(normalized.secretValues),
        ])].sort()),
        missingFieldIds: normalized.missingFieldIds,
    });
}

type SnapshotMetadata = Readonly<{
    mode: PluginConnectedAccountAuthenticationModeV2;
    runtimeIdentity: RuntimeIdentity;
    target: ConnectedAccountConfigurationTarget;
    revision: string;
    currentnessSignal: AbortSignal;
    secretRefs: Readonly<Record<string, string>>;
    secretValues: Readonly<Record<string, string>>;
    unconfigured: boolean;
    established: boolean;
}>;

type ConfigurationCurrentnessFence = Readonly<{
    revision: string;
    controller: AbortController;
    retainedAttemptSnapshot?: PluginConnectedAccountRuntimeConfiguration;
}>;

export class ConnectedAccountConfigurationError extends Error {
    readonly code:
        | 'connected_account_configuration_invalid'
        | 'connected_account_configuration_secret_field_invalid'
        | 'connected_account_configuration_stale'
        | 'connected_account_configuration_unavailable';

    constructor(code: ConnectedAccountConfigurationError['code'], message: string) {
        super(message);
        this.name = 'ConnectedAccountConfigurationError';
        this.code = code;
    }
}

const MAX_CONFIGURATION_REVISION_LENGTH = 256;
const MAX_SECRET_REFERENCE_LENGTH = 512;
const MAX_SECRET_VALUE_LENGTH = 64 * 1024;

function invalid(message: string): ConnectedAccountConfigurationError {
    return new ConnectedAccountConfigurationError(
        'connected_account_configuration_invalid',
        message,
    );
}

function assertBoundedIdentity(value: string, label: string): void {
    if (
        typeof value !== 'string'
        || value.length === 0
        || value.length > MAX_CONFIGURATION_REVISION_LENGTH
    ) {
        throw invalid(`${label} must be a bounded non-empty string`);
    }
}

function sameService(left: PluginContributionRef, right: PluginContributionRef): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

type PublicOAuthClientRequest = Readonly<{
    service: PluginContributionRef;
    modeId: string;
    defaultScopes?: readonly string[];
}>;

export function resolveConnectedAccountPublicOAuthClient(input: PublicOAuthClientRequest & Readonly<{
    clients: FeaturesResponse['capabilities']['connectedServices']['publicOAuthClients'];
}>): Awaited<ReturnType<NonNullable<PluginConnectedAccountRuntimeConfiguration['getPublicOAuthClient']>>> {
    const matches = input.clients?.filter(client => sameService(client.service, input.service)) ?? [];
    // Never guess among conflicting operator declarations or another mode.
    if (matches.length !== 1) return null;
    const client = matches[0]!;
    if (!Object.hasOwn(client.scopesByMode, input.modeId)) return null;
    const configuredScopes = client.scopesByMode[input.modeId];
    const scopes = configuredScopes === null
        ? ConnectedAccountPublicOAuthScopesV1Schema.safeParse(input.defaultScopes).data
        : configuredScopes;
    return scopes?.length
        ? Object.freeze({ clientId: client.clientId, scopes: Object.freeze([...scopes]) })
        : null;
}

function modeConfiguration(
    mode: PluginConnectedAccountAuthenticationModeV2,
): ConnectedAccountModeConfiguration {
    return 'configuration' in mode ? mode.configuration : undefined;
}

/** Provider-discovered Account choices use the same declaration and value validator. */
export function applyConnectedAccountConfigurationFields(
    mode: PluginConnectedAccountAuthenticationModeV2,
    fields: readonly PluginConnectedAccountConfigurationFieldV2[],
): PluginConnectedAccountAuthenticationModeV2 {
    const configuration = modeConfiguration(mode);
    // OAuth and manual attempts continue a retained credential through reconcile.
    if (mode.kind === 'oauthDeviceCode' || configuration?.scope !== 'account') {
        throw invalid('Provider-discovered configuration requires Account-scoped OAuth or manual authentication');
    }
    const replacements = new Map(fields.map(field => [field.id, field]));
    if (fields.some(field => !configuration.fields.some(existing => existing.id === field.id))) {
        throw invalid('Provider-discovered configuration must replace declared fields');
    }
    const descriptor = {
        ...mode,
        configuration: { ...configuration, fields: [
            ...configuration.fields.map(field => replacements.get(field.id) ?? field),
        ] },
        ...(mode.kind !== 'oauthAuthorizationCode' || mode.postAuthenticationFieldIds === undefined ? {} : {
            postAuthenticationFieldIds: mode.postAuthenticationFieldIds.filter(id => !replacements.has(id)),
        }),
    };
    const parsed = PluginConnectedAccountAuthenticationModeV2Schema.safeParse(descriptor);
    if (!parsed.success || replacements.size !== fields.length) {
        throw invalid('Provider-discovered configuration fields are invalid');
    }
    return Object.freeze(parsed.data);
}

function cloneOwnRecord<T>(
    value: Readonly<Record<string, unknown>>,
    clone: (entry: unknown, key: string) => T,
): Readonly<Record<string, T>> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw invalid('Connected-account configuration fields must be a plain object');
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        throw invalid('Connected-account configuration fields must be plain data');
    }
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== 'string')) {
        throw invalid('Connected-account configuration fields must use string keys');
    }
    const output: Record<string, T> = Object.create(null) as Record<string, T>;
    for (const key of keys as string[]) {
        const property = Object.getOwnPropertyDescriptor(value, key);
        if (!property || !property.enumerable || !('value' in property)) {
            throw invalid('Connected-account configuration fields must be plain data');
        }
        output[key] = clone(property.value, key);
    }
    return Object.freeze(output);
}

function snapshotTarget(target: ConnectedAccountConfigurationTarget): ConnectedAccountConfigurationTarget {
    const modeId = target.modeId;
    assertBoundedIdentity(modeId, 'Connected-account configuration mode id');
    if (target.kind === 'service') {
        return Object.freeze({
            kind: 'service',
            service: Object.freeze({ ...target.service }),
            modeId,
        });
    }
    if (target.kind === 'attempt') {
        assertBoundedIdentity(target.attemptId, 'Connected-account attempt id');
        return Object.freeze({
            kind: 'attempt',
            attemptId: target.attemptId,
            service: Object.freeze({ ...target.service }),
            modeId,
        });
    }
    assertBoundedIdentity(target.account.accountId, 'Connected-account account id');
    return Object.freeze({
        kind: 'account',
        account: Object.freeze({
            service: Object.freeze({ ...target.account.service }),
            accountId: target.account.accountId,
        }),
        modeId,
    });
}

function resolveTarget(input: Readonly<{
    intent: 'connect' | 'reconnect';
    service: PluginContributionRef;
    account?: Readonly<{ service: PluginContributionRef; accountId: string }>;
    attemptId?: string;
    mode: PluginConnectedAccountAuthenticationModeV2;
}>): ConnectedAccountConfigurationTarget {
    const configuration = modeConfiguration(input.mode);
    if (!configuration || configuration.scope === 'service') {
        return snapshotTarget({
            kind: 'service',
            service: input.service,
            modeId: input.mode.id,
        });
    }
    if (input.intent === 'connect') {
        if (!input.attemptId) throw invalid('First-connect account configuration requires an exact attempt id');
        return snapshotTarget({
            kind: 'attempt',
            attemptId: input.attemptId,
            service: input.service,
            modeId: input.mode.id,
        });
    }
    if (!input.account || !sameService(input.account.service, input.service)) {
        throw invalid('Reconnect account configuration requires the exact qualified account');
    }
    return snapshotTarget({
        kind: 'account',
        account: input.account,
        modeId: input.mode.id,
    });
}

function assertTargetMatchesMode(
    target: ConnectedAccountConfigurationTarget,
    mode: PluginConnectedAccountAuthenticationModeV2,
): void {
    if (target.modeId !== mode.id) {
        throw invalid('Connected-account configuration target mode does not match its descriptor');
    }
    const scope = modeConfiguration(mode)?.scope;
    if (
        (scope === 'service' && target.kind !== 'service')
        || (scope === 'account' && target.kind === 'service')
    ) {
        throw invalid('Connected-account configuration target scope does not match its descriptor');
    }
}

function descriptorFields(
    mode: PluginConnectedAccountAuthenticationModeV2,
): readonly ConnectedAccountConfigurationField[] {
    return modeConfiguration(mode)?.fields ?? Object.freeze([]);
}

export type ConnectedAccountConfigurationOwner = Readonly<{
    /** Validate discovery output. An unchanged saved Account configuration needs no staged replacement. */
    stageAccountConfiguration(input: Readonly<{
        snapshot: PluginConnectedAccountRuntimeConfiguration;
        replacement: Readonly<{
            values: Readonly<Record<string, unknown>>;
            secretValues?: Readonly<Record<string, string>>;
            fields?: readonly PluginConnectedAccountConfigurationFieldV2[];
        }>;
    }>): Promise<Omit<ConnectedAccountConfigurationRecord, 'revision'> | undefined>;
    inspect(input: Readonly<{
        target: ConnectedAccountConfigurationTarget;
        mode: PluginConnectedAccountAuthenticationModeV2;
        occurrenceId: string;
        sourceCustody: ConnectedAccountSourceCustodyV1;
    }>): Promise<ConfigurationControlView>;
    replaceForControl(input: Readonly<{
        target: ConnectedAccountConfigurationTarget;
        mode: PluginConnectedAccountAuthenticationModeV2;
        expectedRevision: string | null;
        values: Readonly<Record<string, unknown>>;
        secretValues: Readonly<Record<string, string | null>>;
        prepareScopeChange?: PrepareConnectedAccountScopeChange;
        occurrenceId: string;
        sourceCustody: ConnectedAccountSourceCustodyV1;
    }>): Promise<
        | Readonly<{
            status: 'committed';
            snapshot: PluginConnectedAccountRuntimeConfiguration;
            configuration: ConfigurationControlView;
            scopeChanged?: true;
        }>
        | ConfigurationPersistenceRefusal
    >;
    admit(input: Readonly<{
        intent: 'connect' | 'reconnect';
        service: PluginContributionRef;
        account?: Readonly<{ service: PluginContributionRef; accountId: string }>;
        mode: PluginConnectedAccountAuthenticationModeV2;
        attemptId?: string;
        expectedConfigurationRevision?: string;
        /** The attempt owner reserved a fresh id. Initial publication is create-only. */
        newAttempt?: true;
        /** Exact record already admitted at the established invocation boundary. */
        established?: Readonly<{ record: ConnectedAccountConfigurationRecord | null }>;
        occurrenceId: string;
        sourceCustody: ConnectedAccountSourceCustodyV1;
    }>): Promise<ConnectedAccountAttemptConfigurationAdmission & Readonly<{ secretReader?: ConnectedAccountCredentialOperationSecretReader }>>;
    replace(input: Readonly<{
        target: ConnectedAccountConfigurationTarget;
        mode: PluginConnectedAccountAuthenticationModeV2;
        expectedRevision: string | null;
        replacement: ConfigurationReplacement;
        occurrenceId: string;
        sourceCustody: ConnectedAccountSourceCustodyV1;
    }>): Promise<
        | Readonly<{
            status: 'committed';
            snapshot: PluginConnectedAccountRuntimeConfiguration;
        }>
        | ConfigurationPersistenceRefusal
    >;
    isCurrent(snapshot: PluginConnectedAccountRuntimeConfiguration, options?: Readonly<{ revalidate?: boolean }>): Promise<boolean>;
    /** Host-owned revocation signal for this exact configuration snapshot. */
    currentnessSignal(snapshot: PluginConnectedAccountRuntimeConfiguration): AbortSignal;
    destroyAttempt(attemptId: string): Promise<void>;
    dispose(): void;
}>;

export function createConnectedAccountConfigurationOwner(params: Readonly<{
    read(target: ConnectedAccountConfigurationTarget): Promise<ConnectedAccountConfigurationRecord | null>;
    readPublicOAuthClient?(
        input: PublicOAuthClientRequest,
        options?: Readonly<{ signal?: AbortSignal }>,
    ): ReturnType<NonNullable<PluginConnectedAccountRuntimeConfiguration['getPublicOAuthClient']>>;
    exchangeConfidentialOAuth?(input: Parameters<NonNullable<PluginConnectedAccountRuntimeConfiguration['exchangeConfidentialOAuth']>>[0]
        & Readonly<{ target: ConnectedAccountConfigurationTarget }>,
        options?: Readonly<{ signal?: AbortSignal }>): ReturnType<NonNullable<PluginConnectedAccountRuntimeConfiguration['exchangeConfidentialOAuth']>>;
    replace(input: Readonly<{
        target: ConnectedAccountConfigurationTarget;
        expectedRevision: string | null;
        replacement: Omit<ConnectedAccountConfigurationRecord, 'revision'>;
        scopeChange?: AdmittedScopeChange;
        occurrenceId: string;
        sourceCustody: ConnectedAccountSourceCustodyV1;
    }>): Promise<ConfigurationPersistenceReplaceResult>;
    replaceForControl?(input: Readonly<{
        target: ConnectedAccountConfigurationTarget;
        expectedRevision: string | null;
        values: Readonly<Record<string, JsonValue>>;
        currentSecretRefs: Readonly<Record<string, string>>;
        secretValues: Readonly<Record<string, string>>;
        occurrenceId: string;
        sourceCustody: ConnectedAccountSourceCustodyV1;
    }>): Promise<ConfigurationPersistenceReplaceResult>;
    destroyAttempt(attemptId: string): MaybePromise<void>;
    retainAttemptSecretsInMemory?(modeId: string): boolean;
    secrets: ConnectedAccountCredentialSecretReader & Readonly<{
        has(secretId: string): Promise<boolean>;
    }>;
    isRuntimeCurrent(input: Readonly<{
        pluginId: string;
        occurrenceId: string;
        sourceCustody: ConnectedAccountSourceCustodyV1;
    }>): MaybePromise<boolean>;
}>): ConnectedAccountConfigurationOwner {
    const snapshotMetadata = new WeakMap<PluginConnectedAccountRuntimeConfiguration, SnapshotMetadata>();
    // One in-memory fence per exact target/revision. Successful CAS replacement
    // revokes the old fence so bound network clients do not need to poll.
    const currentnessFences = new Map<string, ConfigurationCurrentnessFence>();

    function targetCurrentnessKey(target: ConnectedAccountConfigurationTarget): string {
        if (target.kind === 'service') {
            return JSON.stringify(['service', target.service.pluginId, target.service.localId, target.modeId]);
        }
        if (target.kind === 'attempt') {
            return JSON.stringify([
                'attempt',
                target.attemptId,
                target.service.pluginId,
                target.service.localId,
                target.modeId,
            ]);
        }
        return JSON.stringify([
            'account',
            target.account.service.pluginId,
            target.account.service.localId,
            target.account.accountId,
            target.modeId,
        ]);
    }

    function revokeCurrentnessFence(
        target: ConnectedAccountConfigurationTarget,
        revision?: string,
    ): void {
        const key = targetCurrentnessKey(target);
        const fence = currentnessFences.get(key);
        if (!fence || (revision !== undefined && fence.revision !== revision)) return;
        currentnessFences.delete(key);
        if (!fence.controller.signal.aborted) {
            fence.controller.abort(Object.freeze({ kind: 'configurationReplaced' as const }));
        }
    }

    function currentnessSignalFor(
        target: ConnectedAccountConfigurationTarget,
        revision: string,
    ): AbortSignal {
        const key = targetCurrentnessKey(target);
        const existing = currentnessFences.get(key);
        if (existing?.revision === revision) return existing.controller.signal;
        if (existing && !existing.controller.signal.aborted) {
            existing.controller.abort(Object.freeze({ kind: 'configurationReplaced' as const }));
        }
        const controller = new AbortController();
        currentnessFences.set(key, Object.freeze({ revision, controller }));
        return controller.signal;
    }

    function retainsAttemptSecrets(target: ConnectedAccountConfigurationTarget): boolean {
        return target.kind === 'attempt' && params.retainAttemptSecretsInMemory?.(target.modeId) === true;
    }

    async function read(target: ConnectedAccountConfigurationTarget): Promise<ConnectedAccountConfigurationRecord | null> {
        const record = await params.read(target);
        if (!record || target.kind !== 'attempt') return record;
        const fence = currentnessFences.get(targetCurrentnessKey(target));
        return fence?.revision === record.revision && fence.retainedAttemptSnapshot
            ? { ...record, secretValues: snapshotMetadata.get(fence.retainedAttemptSnapshot)?.secretValues }
            : record;
    }

    async function persistReplacement(
        request: Parameters<typeof params.replace>[0],
    ): Promise<ConfigurationPersistenceReplaceResult> {
        if (!retainsAttemptSecrets(request.target)) return params.replace(request);
        const { secretValues, ...replacement } = request.replacement;
        const result = await params.replace({ ...request, replacement });
        return result.status === 'committed'
            ? { ...result, record: { ...result.record, secretValues } }
            : result;
    }

    async function assertRuntimeCurrent(
        service: PluginContributionRef,
        runtimeIdentity: RuntimeIdentity,
    ): Promise<void> {
        if (!await params.isRuntimeCurrent({ pluginId: service.pluginId, ...runtimeIdentity })) {
            throw new ConnectedAccountConfigurationError(
                'connected_account_configuration_stale',
                'Connected-account plugin runtime is no longer current',
            );
        }
    }

    async function isTargetRevisionCurrent(
        service: PluginContributionRef,
        runtimeIdentity: RuntimeIdentity,
        target: ConnectedAccountConfigurationTarget,
        expectedRevision: string | null,
    ): Promise<boolean> {
        await assertRuntimeCurrent(service, runtimeIdentity);
        const current = await read(target);
        await assertRuntimeCurrent(service, runtimeIdentity);
        return (current?.revision ?? null) === expectedRevision;
    }

    async function normalize(input: Readonly<{
        target: ConnectedAccountConfigurationTarget;
        mode: PluginConnectedAccountAuthenticationModeV2;
        record: ConnectedAccountConfigurationRecord | null;
        replacement?: ConfigurationReplacement;
    }>): Promise<Readonly<{
        revision: string | null;
        values: Readonly<Record<string, JsonValue>>;
        secretRefs: Readonly<Record<string, string>>;
        secretValues: Readonly<Record<string, string>>;
        missingFieldIds: readonly string[];
    }>> {
        try {
            return await normalizeConnectedAccountConfigurationV1({ ...input, hasSecret: params.secrets.has });
        } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'connected_account_configuration_invalid') {
                throw invalid(error.message);
            }
            throw error;
        }
    }

    function serviceForTarget(target: ConnectedAccountConfigurationTarget): PluginContributionRef {
        return target.kind === 'account' ? target.account.service : target.service;
    }

    async function resolveEffectiveMode(
        declaredMode: PluginConnectedAccountAuthenticationModeV2,
        target: ConnectedAccountConfigurationTarget,
    ) {
        let mode = declaredMode;
        let publicOAuthClient: PublicOAuthClient | undefined;
        if (mode.kind !== 'manual' && mode.clientConfiguration && mode.configuration) {
            const selected = await params.readPublicOAuthClient?.({
                service: serviceForTarget(target), modeId: target.modeId, defaultScopes: mode.scopes,
            }) ?? null;
            publicOAuthClient = selected === null ? null : Object.freeze({
                clientId: selected.clientId, scopes: Object.freeze([...selected.scopes]),
            });
            const { clientIdFieldId, scopesFieldId } = mode.clientConfiguration;
            mode = {
                ...mode,
                configuration: {
                    ...mode.configuration,
                    fields: mode.configuration.fields.map(field => {
                        if ((field.id !== clientIdFieldId && field.id !== scopesFieldId) || field.semantic !== undefined) return field;
                        const presentation: NonNullable<ConnectedAccountConfigurationField['presentation']> = { ...field.presentation };
                        if (selected === null) delete presentation.advanced;
                        else presentation.advanced = true;
                        return { ...field, required: selected === null, presentation };
                    }),
                },
            };
        }
        let displayMode: PluginConnectedAccountAuthenticationModeV2 = mode;
        if (mode.kind === 'oauthAuthorizationCode' && target.kind === 'attempt'
            && mode.configuration && mode.postAuthenticationFieldIds?.length) {
            const { configuration, postAuthenticationFieldIds, ...base } = mode;
            const fields = configuration.fields.filter(field => !postAuthenticationFieldIds.includes(field.id)
                || field.id === base.clientConfiguration?.clientIdFieldId
                || field.id === base.clientConfiguration?.scopesFieldId);
            displayMode = fields.length > 0 ? { ...base, configuration: { ...configuration, fields } } : base;
        }
        return { mode, displayMode, publicOAuthClient };
    }

    function createSnapshot(input: Readonly<{
        target: ConnectedAccountConfigurationTarget;
        mode: PluginConnectedAccountAuthenticationModeV2;
        runtimeIdentity: RuntimeIdentity;
        revision: string;
        values: Readonly<Record<string, JsonValue>>;
        secretRefs: Readonly<Record<string, string>>;
        secretValues?: Readonly<Record<string, string>>;
        unconfigured?: boolean;
        established?: boolean;
        secretReader?: ConnectedAccountCredentialOperationSecretReader;
        retainForAttempt?: boolean;
        publicOAuthClient?: PublicOAuthClient;
    }>): PluginConnectedAccountRuntimeConfiguration {
        const currentnessSignal = currentnessSignalFor(input.target, input.revision);
        const secretFields = new Set(
            descriptorFields(input.mode)
                .filter((field) => field.secret === true)
                .map((field) => field.id),
        );
        let snapshot!: PluginConnectedAccountRuntimeConfiguration;
        snapshot = Object.freeze({
            target: input.target,
            revision: input.revision,
            values: input.values,
            async getPublicOAuthClient(options) {
                options?.signal?.throwIfAborted();
                if (!await owner.isCurrent(snapshot)) {
                    throw new ConnectedAccountConfigurationError('connected_account_configuration_stale',
                        'Connected-account configuration is no longer current');
                }
                const selected = input.publicOAuthClient !== undefined ? input.publicOAuthClient : await params.readPublicOAuthClient?.({
                    service: serviceForTarget(input.target), modeId: input.target.modeId,
                    defaultScopes: input.mode.kind === 'manual' ? undefined : input.mode.scopes,
                }, options) ?? null;
                options?.signal?.throwIfAborted();
                if (!await owner.isCurrent(snapshot)) {
                    throw new ConnectedAccountConfigurationError('connected_account_configuration_stale',
                        'Connected-account configuration changed during public client retrieval');
                }
                return selected === null ? null : Object.freeze({
                    clientId: selected.clientId, scopes: Object.freeze([...selected.scopes]),
                });
            },
            ...(params.exchangeConfidentialOAuth ? { async exchangeConfidentialOAuth(
                request: Parameters<NonNullable<PluginConnectedAccountRuntimeConfiguration['exchangeConfidentialOAuth']>>[0],
                options?: Readonly<{ signal?: AbortSignal }>,
            ) {
                options?.signal?.throwIfAborted();
                if (!await owner.isCurrent(snapshot)) throw new ConnectedAccountConfigurationError(
                    'connected_account_configuration_stale', 'Connected-account configuration is no longer current');
                return params.exchangeConfidentialOAuth!({ ...request, target: input.target }, options);
            } } : {}),
            async getSecret(fieldId, options) {
                if (!secretFields.has(fieldId)) {
                    throw new ConnectedAccountConfigurationError(
                        'connected_account_configuration_secret_field_invalid',
                        'Connected-account configuration secret field is not declared',
                    );
                }
                if (options?.signal?.aborted) throw options.signal.reason ?? new Error('Operation aborted');
                if (!await owner.isCurrent(snapshot)) {
                    throw new ConnectedAccountConfigurationError(
                        'connected_account_configuration_stale',
                        'Connected-account configuration is no longer current',
                    );
                }
                const inlineSecret = input.secretValues?.[fieldId];
                const secretId = input.secretRefs[fieldId];
                if (inlineSecret === undefined && !secretId) return null;
                const secret = inlineSecret
                    ?? await (input.secretReader ?? params.secrets).read(secretId!, options);
                if (
                    secret !== null
                    && (typeof secret !== 'string' || secret.length > MAX_SECRET_VALUE_LENGTH)
                ) {
                    throw new ConnectedAccountConfigurationError(
                        'connected_account_configuration_unavailable',
                        'Connected-account configuration secret is invalid',
                    );
                }
                if (!await owner.isCurrent(snapshot)) {
                    throw new ConnectedAccountConfigurationError(
                        'connected_account_configuration_stale',
                        'Connected-account configuration changed during secret retrieval',
                    );
                }
                return secret;
            },
        });
        snapshotMetadata.set(snapshot, Object.freeze({
            mode: input.mode,
            runtimeIdentity: input.runtimeIdentity,
            target: input.target,
            revision: input.revision,
            currentnessSignal,
            secretRefs: input.secretRefs,
            secretValues: input.secretValues ?? Object.freeze({}),
            unconfigured: input.unconfigured === true,
            established: input.established === true,
        }));
        if (input.retainForAttempt && retainsAttemptSecrets(input.target) && Object.keys(input.secretValues ?? {}).length > 0) {
            const key = targetCurrentnessKey(input.target);
            const fence = currentnessFences.get(key);
            if (fence) currentnessFences.set(key, { ...fence, retainedAttemptSnapshot: snapshot });
        }
        return snapshot;
    }

    const owner = {
        async stageAccountConfiguration(input: Readonly<{
            snapshot: PluginConnectedAccountRuntimeConfiguration;
            replacement: Readonly<{
                values: Readonly<Record<string, unknown>>;
                secretValues?: Readonly<Record<string, string>>;
                fields?: readonly PluginConnectedAccountConfigurationFieldV2[];
            }>;
        }>): Promise<Omit<ConnectedAccountConfigurationRecord, 'revision'> | undefined> {
            const metadata = snapshotMetadata.get(input.snapshot);
            if (!metadata
                || metadata.target.kind === 'service'
                || modeConfiguration(metadata.mode)?.scope !== 'account') {
                throw invalid('Built-in discovery requires an admitted Account configuration');
            }
            // Admission captured this basis. Manual submission consumes its draft
            // before discovery; settlement owns the eventual persistence CAS.
            const normalized = await normalize({
                target: metadata.target, mode: input.replacement.fields
                    ? applyConnectedAccountConfigurationFields(metadata.mode, input.replacement.fields)
                    : metadata.mode, record: null,
                replacement: {
                    values: input.replacement.values,
                    secretRefs: Object.freeze({}),
                    secretValues: input.replacement.secretValues ?? Object.freeze({}),
                },
            });
            if (normalized.missingFieldIds.length > 0) {
                throw invalid(`Required configuration fields are missing: ${normalized.missingFieldIds.join(', ')}`);
            }
            if (metadata.target.kind === 'account'
                && pluginJsonValuesEqual(normalized.values, input.snapshot.values)
                && pluginJsonValuesEqual(normalized.secretValues, metadata.secretValues)) {
                return undefined;
            }
            return Object.freeze({
                values: normalized.values,
                secretRefs: normalized.secretRefs,
                ...(Object.keys(normalized.secretValues).length > 0 ? { secretValues: normalized.secretValues } : {}),
            });
        },

        async inspect(input: Readonly<{
            target: ConnectedAccountConfigurationTarget;
            mode: PluginConnectedAccountAuthenticationModeV2;
            occurrenceId: string;
            sourceCustody: ConnectedAccountSourceCustodyV1;
        }>) {
            const target = snapshotTarget(input.target);
            assertTargetMatchesMode(target, input.mode);
            const service = serviceForTarget(target);
            const runtimeIdentity = Object.freeze({
                occurrenceId: input.occurrenceId,
                sourceCustody: input.sourceCustody,
            });
            await assertRuntimeCurrent(service, runtimeIdentity);
            const effective = await resolveEffectiveMode(input.mode, target);
            // No-configuration modes are ready without a persisted sidecar.
            if (!modeConfiguration(input.mode)) {
                return configurationControlView(await normalize({ target, mode: input.mode, record: null }), input.mode);
            }
            const record = await read(target);
            await assertRuntimeCurrent(service, runtimeIdentity);
            const normalized = await normalize({ target, mode: effective.mode, record });
            return configurationControlView(normalized, effective.displayMode);
        },

        async replaceForControl(input: Readonly<{
            target: ConnectedAccountConfigurationTarget;
            mode: PluginConnectedAccountAuthenticationModeV2;
            expectedRevision: string | null;
            values: Readonly<Record<string, unknown>>;
            secretValues: Readonly<Record<string, string | null>>;
            prepareScopeChange?: PrepareConnectedAccountScopeChange;
            occurrenceId: string;
            sourceCustody: ConnectedAccountSourceCustodyV1;
        }>) {
            const target = snapshotTarget(input.target);
            assertTargetMatchesMode(target, input.mode);
            if (!modeConfiguration(input.mode)) {
                throw invalid('A mode without configuration cannot persist a configuration record');
            }
            const service = serviceForTarget(target);
            const runtimeIdentity = Object.freeze({
                occurrenceId: input.occurrenceId,
                sourceCustody: input.sourceCustody,
            });
            await assertRuntimeCurrent(service, runtimeIdentity);
            const effective = await resolveEffectiveMode(input.mode, target);
            const current = await read(target);
            await assertRuntimeCurrent(service, runtimeIdentity);
            if ((current?.revision ?? null) !== input.expectedRevision) {
                return Object.freeze({
                    status: 'conflict' as const,
                    code: 'connected_account_configuration_changed',
                });
            }
            const preview = await normalize({
                target,
                mode: effective.mode,
                record: current,
                replacement: {
                    values: input.values,
                    secretRefs: current?.secretRefs ?? Object.freeze({}),
                    secretValues: current?.secretValues ?? Object.freeze({}),
                },
            });
            const secretFields = new Map(
                descriptorFields(effective.mode)
                    .filter((field) => field.secret === true)
                    .map((field) => [field.id, field]),
            );
            const changes = cloneOwnRecord(
                input.secretValues,
                (entry, fieldId) => {
                    const field = secretFields.get(fieldId);
                    if (entry === null && target.kind === 'account' && field && field.required !== true) return null;
                    if (
                        !field
                        || typeof entry !== 'string'
                        || entry.length === 0
                        || entry.length > MAX_SECRET_VALUE_LENGTH
                    ) {
                        throw invalid(`Configuration secret replacement '${fieldId}' is invalid`);
                    }
                    return entry;
                },
            );
            await assertRuntimeCurrent(service, runtimeIdentity);
            const replacements = Object.fromEntries(
                Object.entries(changes).filter((entry): entry is [string, string] => entry[1] !== null),
            );
            let values = preview.values;
            let scopeChange: AdmittedScopeChange | undefined;
            const scopeField = effective.mode.configuration?.scopeSelectionFieldId;
            if (target.kind === 'account' && scopeField !== undefined
                && current?.values[scopeField] !== values[scopeField]) {
                if (!input.prepareScopeChange) {
                    return { status: 'unavailable' as const, code: 'connected_account_configuration_scope_unavailable' };
                }
                const { credentialRevision, decision } = await input.prepareScopeChange({
                    account: target.account, expectedConfigurationRevision: input.expectedRevision, values,
                });
                if (decision.status === 'refused') {
                    return { status: 'unavailable' as const, code: decision.diagnostic.code, diagnostic: decision.diagnostic };
                }
                values = decision.values;
                scopeChange = { credentialRevision, effect: {
                    selectedScopeId: decision.selectedScopeId,
                    ...(decision.organizationId ? { organizationId: decision.organizationId } : {}),
                    ...(decision.displayName ? { displayName: decision.displayName } : {}),
                } };
            }
            const result = await (async (): Promise<ConfigurationPersistenceReplaceResult> => {
                if (target.kind !== 'service') {
                    const secretValues = { ...current?.secretValues, ...replacements };
                    for (const [fieldId, change] of Object.entries(changes)) {
                        if (change === null) delete secretValues[fieldId];
                    }
                    return persistReplacement({
                        target,
                        expectedRevision: input.expectedRevision,
                        replacement: Object.freeze({
                            values,
                            secretRefs: Object.freeze(
                                Object.fromEntries(
                                    Object.entries(current?.secretRefs ?? {})
                                        .filter(([fieldId]) => !Object.prototype.hasOwnProperty.call(
                                            changes,
                                            fieldId,
                                        )),
                                ),
                            ),
                            secretValues: Object.freeze(secretValues),
                        }),
                        ...(scopeChange ? { scopeChange } : {}),
                        ...runtimeIdentity,
                    });
                }
                if (!params.replaceForControl) {
                    return Object.freeze({
                        status: 'unavailable' as const,
                        code: 'connected_account_configuration_atomic_persistence_unavailable',
                    });
                }
                return params.replaceForControl({
                    target,
                    expectedRevision: input.expectedRevision,
                    values: preview.values,
                    currentSecretRefs: current?.secretRefs ?? Object.freeze({}),
                    secretValues: replacements,
                    ...runtimeIdentity,
                });
            })();
            if (result.status !== 'committed') {
                return Object.freeze({
                    status: result.status,
                    code: result.code ?? (
                        result.status === 'conflict'
                            ? 'connected_account_configuration_changed'
                            : 'connected_account_configuration_unavailable'
                    ),
                    ...(result.status === 'unavailable' && result.diagnostic ? { diagnostic: result.diagnostic } : {}),
                });
            }
            revokeCurrentnessFence(target);
            await assertRuntimeCurrent(service, runtimeIdentity);
            const committed = await normalize({
                target,
                mode: effective.mode,
                record: result.record,
            });
            if (committed.revision === null || committed.missingFieldIds.length > 0) {
                throw new ConnectedAccountConfigurationError(
                    'connected_account_configuration_unavailable',
                    'Configuration persistence returned an invalid committed record',
                );
            }
            await assertRuntimeCurrent(service, runtimeIdentity);
            const snapshot = createSnapshot({
                target,
                mode: effective.mode,
                runtimeIdentity,
                revision: committed.revision,
                values: committed.values,
                secretRefs: committed.secretRefs,
                secretValues: committed.secretValues,
                retainForAttempt: true,
                publicOAuthClient: effective.publicOAuthClient,
            });
            return Object.freeze({
                status: 'committed' as const,
                snapshot,
                configuration: configurationControlView(committed, effective.displayMode),
                ...(scopeChange ? { scopeChanged: true as const } : {}),
            });
        },

        async admit(input: Readonly<{
            intent: 'connect' | 'reconnect';
            service: PluginContributionRef;
            account?: Readonly<{ service: PluginContributionRef; accountId: string }>;
            mode: PluginConnectedAccountAuthenticationModeV2;
            attemptId?: string;
            expectedConfigurationRevision?: string;
            newAttempt?: true;
            established?: Readonly<{ record: ConnectedAccountConfigurationRecord | null }>;
            occurrenceId: string;
            sourceCustody: ConnectedAccountSourceCustodyV1;
        }>): Promise<ConnectedAccountAttemptConfigurationAdmission & Readonly<{ secretReader?: ConnectedAccountCredentialOperationSecretReader }>> {
            const runtimeIdentity = Object.freeze({
                occurrenceId: input.occurrenceId,
                sourceCustody: input.sourceCustody,
            });
            await assertRuntimeCurrent(input.service, runtimeIdentity);
            const target = resolveTarget(input);
            const configuration = modeConfiguration(input.mode);
            if (!configuration) {
                const snapshot = createSnapshot({
                    target,
                    mode: input.mode,
                    runtimeIdentity,
                    revision: UNCONFIGURED_REVISION,
                    values: Object.freeze({}),
                    secretRefs: Object.freeze({}),
                    unconfigured: true,
                });
                return Object.freeze({ status: 'ready', snapshot });
            }
            const effective = await resolveEffectiveMode(input.mode, target);
            const initialAttempt = target.kind === 'attempt' && input.newAttempt === true;
            const record = input.established ? input.established.record : initialAttempt ? null : await read(target);
            await assertRuntimeCurrent(input.service, runtimeIdentity);
            // An AccountChange hint is only a wake; a new operation must not use
            // a shared Saved Secret the Home no longer authorizes.
            let secretReader: ConnectedAccountCredentialOperationSecretReader;
            try {
                secretReader = await params.secrets.admit(Object.values(record?.secretRefs ?? {})) ?? params.secrets;
            } catch {
                throw new ConnectedAccountConfigurationError(
                    'connected_account_configuration_unavailable',
                    'Connected-account configuration secrets could not be admitted',
                );
            }
            await assertRuntimeCurrent(input.service, runtimeIdentity);
            const normalized = await normalize({ target, mode: effective.mode, record });
            const requiresStoredConfiguration = modeConfiguration(effective.displayMode)
                && !(input.established && target.kind === 'account'
                    && !requiresConnectedAccountConfigurationRevisionV1(effective.displayMode));
            const revision = normalized.revision ?? (
                requiresStoredConfiguration ? null : UNCONFIGURED_REVISION
            );
            if (!initialAttempt && !input.established && !await isTargetRevisionCurrent(
                input.service,
                runtimeIdentity,
                target,
                normalized.revision,
            )) {
                return Object.freeze({
                    status: 'conflict',
                    code: 'connected_account_configuration_changed',
                });
            }
            if (
                input.expectedConfigurationRevision !== undefined
                && revision !== input.expectedConfigurationRevision
            ) {
                return Object.freeze({
                    status: 'conflict',
                    code: 'connected_account_configuration_changed',
                });
            }
            if (normalized.missingFieldIds.length > 0) {
                return Object.freeze({
                    status: 'configurationRequired',
                    target,
                    missingFieldIds: normalized.missingFieldIds,
                });
            }
            if (revision === null) {
                return Object.freeze({
                    status: 'configurationRequired',
                    target,
                    missingFieldIds: Object.freeze([]),
                });
            }
            const snapshot = createSnapshot({
                target,
                mode: effective.mode,
                runtimeIdentity,
                revision,
                values: normalized.revision === null ? Object.freeze({}) : normalized.values,
                secretRefs: normalized.secretRefs,
                secretValues: normalized.secretValues,
                publicOAuthClient: effective.publicOAuthClient,
                secretReader,
                established: input.established !== undefined,
            });
            return Object.freeze({
                status: 'ready',
                snapshot,
                secretReader,
                ...(target.kind === 'attempt' && normalized.revision !== null ? {
                    stagedAccountConfigurationContent: Object.freeze({
                        values: normalized.values,
                        secretRefs: normalized.secretRefs,
                        ...(!retainsAttemptSecrets(target) && Object.keys(normalized.secretValues).length > 0
                            ? { secretValues: normalized.secretValues }
                            : {}),
                    }),
                } : {}),
            });
        },

        async replace(input: Readonly<{
            target: ConnectedAccountConfigurationTarget;
            mode: PluginConnectedAccountAuthenticationModeV2;
            expectedRevision: string | null;
            replacement: ConfigurationReplacement;
            occurrenceId: string;
            sourceCustody: ConnectedAccountSourceCustodyV1;
        }>) {
            const target = snapshotTarget(input.target);
            assertTargetMatchesMode(target, input.mode);
            const configuration = modeConfiguration(input.mode);
            if (!configuration) {
                throw invalid('A mode without configuration cannot persist a configuration record');
            }
            const service = serviceForTarget(target);
            const runtimeIdentity = Object.freeze({
                occurrenceId: input.occurrenceId,
                sourceCustody: input.sourceCustody,
            });
            await assertRuntimeCurrent(service, runtimeIdentity);
            const effective = await resolveEffectiveMode(input.mode, target);
            const normalized = await normalize({
                target,
                mode: effective.mode,
                record: null,
                replacement: input.replacement,
            });
            if (normalized.missingFieldIds.length > 0) {
                throw invalid(`Required configuration fields are missing: ${normalized.missingFieldIds.join(', ')}`);
            }
            if (!await isTargetRevisionCurrent(
                service,
                runtimeIdentity,
                target,
                input.expectedRevision,
            )) {
                return Object.freeze({
                    status: 'conflict' as const,
                    code: 'connected_account_configuration_changed',
                });
            }
            const result = await persistReplacement({
                target,
                expectedRevision: input.expectedRevision,
                replacement: Object.freeze({
                    values: normalized.values,
                    secretRefs: normalized.secretRefs,
                    ...(Object.keys(normalized.secretValues).length > 0
                        ? { secretValues: normalized.secretValues }
                        : {}),
                }),
                ...runtimeIdentity,
            });
            if (result.status !== 'committed') {
                return Object.freeze({
                    status: result.status,
                    code: result.code ?? (
                        result.status === 'conflict'
                            ? 'connected_account_configuration_changed'
                            : 'connected_account_configuration_unavailable'
                    ),
                    ...(result.status === 'unavailable' && result.diagnostic ? { diagnostic: result.diagnostic } : {}),
                });
            }
            revokeCurrentnessFence(target);
            const committed = await normalize({ target, mode: effective.mode, record: result.record });
            if (committed.revision === null || committed.missingFieldIds.length > 0) {
                throw new ConnectedAccountConfigurationError(
                    'connected_account_configuration_unavailable',
                    'Configuration persistence returned an invalid committed record',
                );
            }
            if (!await isTargetRevisionCurrent(
                service,
                runtimeIdentity,
                target,
                committed.revision,
            )) {
                return Object.freeze({
                    status: 'conflict' as const,
                    code: 'connected_account_configuration_changed',
                });
            }
            const snapshot = createSnapshot({
                target,
                mode: effective.mode,
                runtimeIdentity,
                revision: committed.revision,
                values: committed.values,
                secretRefs: committed.secretRefs,
                secretValues: committed.secretValues,
                retainForAttempt: true,
                publicOAuthClient: effective.publicOAuthClient,
            });
            return Object.freeze({ status: 'committed' as const, snapshot });
        },

        async isCurrent(snapshot: PluginConnectedAccountRuntimeConfiguration, options?: Readonly<{ revalidate?: boolean }>): Promise<boolean> {
            const metadata = snapshotMetadata.get(snapshot);
            if (!metadata) return false;
            try {
                // Configuration belongs to its exact target and stored revision.
                // Publishing new plugin code does not replace that record.
                // A mode with no configuration declaration has no stored basis.
                // A deferred-only attempt still tracks replacement of its basis.
                if (metadata.unconfigured) return true;
                // Finite established work consumes the admitted record and its
                // existing local replacement signal. A host effect may explicitly
                // revalidate an independently stored service configuration.
                if (metadata.established && !options?.revalidate) return !metadata.currentnessSignal.aborted;
                const record = await read(metadata.target);
                const current = (record?.revision ?? UNCONFIGURED_REVISION) === metadata.revision;
                if (!current) revokeCurrentnessFence(metadata.target, metadata.revision);
                return current;
            } catch {
                throw new ConnectedAccountConfigurationError(
                    'connected_account_configuration_unavailable',
                    'Configuration persistence is unavailable',
                );
            }
        },

        currentnessSignal(snapshot: PluginConnectedAccountRuntimeConfiguration): AbortSignal {
            const metadata = snapshotMetadata.get(snapshot);
            if (metadata) return metadata.currentnessSignal;
            const controller = new AbortController();
            controller.abort(Object.freeze({ kind: 'configurationUnknown' as const }));
            return controller.signal;
        },

        async destroyAttempt(attemptId: string): Promise<void> {
            assertBoundedIdentity(attemptId, 'Connected-account attempt id');
            if (params.retainAttemptSecretsInMemory) {
                for (const fence of currentnessFences.values()) {
                    const target = fence.retainedAttemptSnapshot?.target;
                    if (target?.kind === 'attempt' && target.attemptId === attemptId) revokeCurrentnessFence(target);
                }
            }
            await params.destroyAttempt(attemptId);
        },

        dispose(): void {
            currentnessFences.clear();
        },
    };
    return Object.freeze(owner);
}
