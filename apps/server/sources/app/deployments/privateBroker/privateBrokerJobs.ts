import { BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import { runBrokerAutomaticMachineRepair } from './privateBrokerMachineRepair';
import type { QualifiedConnectedAccountCredentialPayloadV1 } from '@happier-dev/protocol';
import type { BrokerPersonalSessionCredentialRequest } from './privateBrokerPersonalSessionCredential';
import { randomBytes, randomUUID } from 'node:crypto';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { registerPrivateWebhookBroker } from './privateWebhookBroker';
import type { createPrivateDeploymentPress } from './privateDeploymentJobs';
import { BrokerHostedPushJobV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { BrokerSocialMediaSource } from '@happier-dev/plugins-social/scheduled-posts';
import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1,
    BrokerApiKeyHostedJobV1Schema, BrokerEntryEnrollmentV1Schema, BrokerJobSuccessV1Schema, BrokerEntryWithdrawalV1Schema, BrokerScopeEndV1Schema,
    createBrokerEntryPinSigningInputV1, readBrokerOwnerV1, readBrokerScopedEntryHeaderV1, sameBrokerOwnerV1,
    BROKER_WITHDRAWAL_ANSWER_KIND_V1, BROKER_WITHDRAWAL_REPLACEMENT_KIND_V1,
    computeSignedBrokerWithdrawalDigestV1, createBrokerWithdrawalSealContextV1,
    computeBrokerEntryDigestV1, computeBrokerSealedSecretDigestV1, createBrokerEntrySigningInputV1,
    createBrokerPressSealContextV1, createBrokerPressSigningInputV1, createBrokerWithdrawalSigningInputV1, readBrokerEntryHeaderV1,
    hasValidBrokerPressTime, verifyBrokerOwnerSignatureV1, type BrokerEntryHeaderV1, type BrokerJobV1, type BrokerPressV1, type BrokerWithdrawalV1, type BrokerSealedSecretV1, type BrokerScopedOwnerV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_BUILD_LOG_READ_PATH_V1, BrokerBuildLogReadV1Schema,
    BROKER_PERSON_JOB_ANSWER_KIND_V1, BrokerDataViewDeliverySchedulePressJobV1Schema,
    BrokerDataViewDeliverySchedulePressResultV1Schema,
    BrokerJobSubmissionV1Schema, type BrokerRentalEventJobV1, type BrokerScheduledJobV1, type BrokerPermissionRefV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import {
    BROKER_MACHINE_CREDENTIAL_PERMISSION_DENIED, BrokerMachineCredentialJobV1Schema,
    BrokerMachineCredentialSuccessV1Schema, createBrokerMachineCredentialAnswerSigningInputV1, createBrokerMachineCredentialSealContextV1,
} from '@happier-dev/protocol/broker/brokerMachineCredentialV1';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { BrokerSignInRequestV1Schema, createBrokerOAuthActivationSigningInputV1, sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { brokerDigestSchemaV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_LOGS_READ_ACTION_ID_V1, isDeploymentHostedEffectActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import {
    BROKER_DATA_VIEW_READING_QUERY_PARAM_V1, BrokerDataViewDeliveryInputV1Schema, BrokerDataViewDeliveryRuntimeV1Schema,
    projectBrokerDataViewReadingV1,
} from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { WorkflowCheckReadingV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { isJsonObject, type JsonObject, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import { TeamCredentialBrokerShareValueInputV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { z } from 'zod/mini';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import { readHostedBrokerContributions, type HostedBrokerOperatorOptions } from '@/app/plugins/readHostedBrokerContributions';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { createOutboundFetch, type OutboundIdentityFetch, type ResolveAddresses } from '@/app/net/outboundIdentityFetch';

import { registerPrivateBrokerOperatorAppFacts } from './privateBrokerOperatorAppFacts';
import { registerPrivateBrokerStream, type BrokerStreamDeclaration } from './privateBrokerStream';
import { BROKER_BINARY_CONTENT_TYPE } from './privateBrokerBinaryBody';
import { readPrivateBrokerShareValue } from './privateBrokerShareValue';
import { registerPrivateBrokerSocialMedia } from './privateBrokerSocialMedia';
import { openPrivateBrokerDataViewDeliveryOperand, runPrivateBrokerDataViewDelivery } from './privateBrokerDataViewDelivery';
import { createPrivateBrokerJobProgress } from './privateBrokerJobProgress';
import { BROKER_SESSIONS_PATH, privateBrokerApiKeyHintInputSchema, readPrivateBrokerApiKeyHostedAction } from './privateBrokerSessionContract';
import { createPrivateBrokerSessions } from './privateBrokerSessions';
import { answerBrokerSignerChange } from './privateBrokerSignerChange';
import { admitPrivateBrokerApiKeyPermission, admitPrivateBrokerDataViewDeliverySchedulePress, admitPrivateBrokerMachinePermission, admitPrivateBrokerPersonPermission, admitPrivateBrokerScopedPermission, admitPrivateBrokerScheduledJob, admitPrivateBrokerSchedulePress, readPrivateBrokerApiKeyPressDetails, registerPrivateBrokerPermissionRoutes } from './privateBrokerPermissions';
import { brokerEntrySecret, openBrokerEntrySecret, openBrokerStoredEntrySecret, readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { createBrokerEntryRenewal, type HostedBrokerCredentialLifecycle } from './privateBrokerEntryRenewal';
import { readBrokerOAuthEntry, registerBrokerOAuth, type HostedBrokerOAuth, type HostedBrokerSignIn } from './privateBrokerOAuth';
import { signBrokerReceipt } from './privateBrokerReceiptSigning';
import { BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1, isHomeManagedBrokerRentalEntry } from './privateBrokerRentalWire';
import type { BrokerEntryRow, BrokerPinnedEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

import { PrivateBrokerStandingReadSchema, type PrivateBrokerStandingRead } from './privateBrokerStandingRead';
import {
    registerBrokerProviderRegistrationChanges, registerProviderResource, type BrokerProviderRegistration,
} from './privateBrokerProviderRegistration';

type HostedCredential = Readonly<{ entryDigest: string; owner: ReturnType<typeof readBrokerOwnerV1>; ref: BrokerEntryHeaderV1['ref']; scope: BrokerPinnedEntryRow['scope']; grant: string; installation: JsonValue }>;
type Invocation = Readonly<{
    credentials: readonly HostedCredential[];
    operationId: string;
    signedDigest: string;
    openSealedInput<T extends z.ZodMiniType>(
        envelope: BrokerSealedSecretV1, context: Uint8Array, schema: T,
    ): Promise<z.output<T> | null>;
    openScopedCredential(reference: BrokerPermissionRefV1 & Readonly<{
        owner: BrokerScopedOwnerV1; entryDigest: string;
    }>): Promise<HostedCredential>;
    publishProgress(result: JsonValue, entryDigest?: string): Promise<void>;
    readRetainedResult(operationId: string): Promise<unknown>;
    manualResults?: readonly unknown[];
    matchRetainedEntryPins?(priorPins: readonly string[]): Promise<ReadonlyMap<string, string>>;
    media?: readonly BrokerSocialMediaSource[];
    requester: BrokerPressV1['requester'];
    press?: Readonly<{ homeId: string; signingPublicKey: string }>;
    http: ReturnType<typeof createFetchPluginHttpRuntime>;
    signal: AbortSignal;
}>;

type PreparedHostedInvocation = ((params: Invocation) => Promise<unknown>) & Readonly<{
    releaseUnsentSignedPress?: true;
}>;

type StandingReadInvocation = Pick<Invocation, 'credentials' | 'openScopedCredential' | 'readRetainedResult' | 'http' | 'signal'>;

export type BrokerHostedOperation = Readonly<{
    id: string;
    actionId: BrokerPressV1['actionId'];
    effect: 'read' | 'write';
    allowsSessionRequester?: boolean;
    supportsRepeatingSchedule?: boolean;
    scheduledRuntimeSchema?: Readonly<{
        safeParse(input: unknown): { success: true; data: JsonValue } | { success: false };
    }>;
    allowsScopedOwner?: boolean;
    /** The provider can recover from a lost result for this exact signed press. */
    resumeUnsettled?: true;
    isDefinitelyUnsent?: (code: string) => boolean;
    authenticationModeIds: Readonly<Record<string, readonly string[]>>;
    prepare: (input: unknown) => PreparedHostedInvocation | undefined;
    prepareStandingRead?: (input: unknown) => ((params: StandingReadInvocation) => Promise<unknown>) | undefined;
    repositoryWebhook?: import('@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1').HostedRepositoryWebhookDeclarationV1;
    personSetupOnly?: true;
    /** A dedicated setup action grants lifecycle access to exactly the resource returned by its provider. */
    registration?: BrokerProviderRegistration<HostedCredential, Invocation['http']>;
}>;

export function defineBrokerHostedOperation<Input>(operation: Omit<BrokerHostedOperation, 'prepare'> & Readonly<{
    inputSchema: { safeParse: (input: unknown) => { success: true; data: Input } | { success: false } };
    run: (params: Invocation & { input: Input }) => Promise<unknown>;
}>): BrokerHostedOperation {
    const { inputSchema, run, ...declaration } = operation;
    return {
        ...declaration,
        prepare(value) {
            const parsed = inputSchema.safeParse(value);
            if (parsed.success) return params => run({ ...params, input: parsed.data });
        },
    };
}

export function defineBrokerHostedStandingRead<Input>(operation: Pick<BrokerHostedOperation, 'id' | 'actionId' | 'authenticationModeIds'> & Readonly<{
    inputSchema: { safeParse: (input: unknown) => { success: true; data: Input } | { success: false } };
    run: (params: StandingReadInvocation & { input: Input }) => Promise<unknown>;
}>): BrokerHostedOperation {
    const { inputSchema, run, ...declaration } = operation;
    return {
        ...declaration, effect: 'read', allowsScopedOwner: true,
        prepare: () => undefined,
        prepareStandingRead(value) {
            const parsed = inputSchema.safeParse(value);
            if (parsed.success) return params => run({ ...params, input: parsed.data });
        },
    };
}

export type HostedBrokerContribution = Readonly<{
    pluginId: string;
    operations: readonly BrokerHostedOperation[];
    operatorApp?: Readonly<{ localId: string; stream?: BrokerStreamDeclaration }>;
    readCredentialLifecycle?(service: string, authenticationModeId: string): HostedBrokerCredentialLifecycle | undefined;
    connectedAccounts?: import('./privateBrokerPersonalSessionCredential').HostedBrokerConnectedAccounts;
    /** Service and mode inventory for validating the cold declaration of a bundled entry. */
    oauthAuthenticationModeIds?: Readonly<Record<string, readonly string[]>>;
    readOAuth?(service: string, authenticationModeId: string): HostedBrokerOAuth | undefined;
    signIn?: readonly HostedBrokerSignIn[];
}>;
const brokerAnswerKeyBytes = z.pipe(z.string(), z.transform(value => decodeCanonicalBase64UrlFixedLength(value, 32)));
const signerUnavailable = () => brokerFailure('broker_signer_unavailable');
const withdrawn = () => brokerFailure('broker_credential_withdrawn');
const scopedReplacementStatus = (code: string) => code === 'broker_signer_unavailable' ? 403 : 409;

export type MaterializeBrokerPersonalSessionCredential = (
    input: BrokerPersonalSessionCredentialRequest & { row: BrokerEntryRow },
    signal: AbortSignal,
) => Promise<{ ok: true; grant: QualifiedConnectedAccountCredentialPayloadV1 } | ReturnType<typeof brokerFailure>>;

type BrokerJobSettings = Readonly<{
    brokerId: string;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
    fetchProvider?: typeof fetch;
    resolveProviderAddresses?: ResolveAddresses;
    oauthCallbackUrl?: string;
    oauthAppCallbackUrl?: string;
    restoredAt?: number;
    proofLifetimeMs: number;
    rentalOperatorSigningPublicKey?: string;
    growthMediaEnv?: NodeJS.ProcessEnv;
    analyticsEnv?: NodeJS.ProcessEnv;
    analyticsHomeId?: string;
    databaseEnv?: NodeJS.ProcessEnv;
    hostedContributions: readonly HostedBrokerContribution[];
    webhook?: Pick<ReturnType<typeof createPrivateDeploymentPress>, 'dispatchWebhook' | 'runHostedPush' | 'supportsWebhookEvent' | 'drainWebhookEffects' | 'personPress' | 'readBuildLogs'>;
    slackWebhook?: Readonly<{ opaqueRouteId: string; signingSecret: string }>;
    runBuiltInPress?: (job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch'],
        readCredential: MaterializeBrokerPersonalSessionCredential) => Promise<unknown> | undefined;
    runBuiltInRentalEvent?: (job: BrokerRentalEventJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch'],
        readCredential: MaterializeBrokerPersonalSessionCredential) => Promise<unknown>;
    runBuiltInScheduled?: (job: BrokerScheduledJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch'],
        readCredential: MaterializeBrokerPersonalSessionCredential) => Promise<unknown> | undefined;
}> & BrokerEntryKeyring & HostedBrokerOperatorOptions;

/** Match a lifecycle request to the exact press recorded at consumption. */
export function readBrokerSignedPressDigest(job: BrokerJobV1, signedInput?: Uint8Array): string | undefined {
    const { request, signature } = job.press;
    if (computeActionInputApprovalDigestV1(request.actionId, job.input) !== request.inputDigest) return undefined;
    return computeBrokerPressSignatureDigest(signedInput ?? createBrokerPressSigningInputV1(request, job.sealedInput), signature);
}

export function computeBrokerPressSignatureDigest(signingInput: Uint8Array, signature: string): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:signed-press:v1', [signingInput, signature]);
}

/** Admit an already parsed press before either the read or the effectful path opens an entry. */
export async function admitBrokerPress(input: Readonly<{
    job: BrokerJobV1;
    store: { readEntries(digests: readonly string[]): Promise<BrokerPinnedEntryRow[]> };
    settings: Pick<BrokerJobSettings, 'brokerId' | 'proofLifetimeMs' | 'restoredAt'>;
    readOAuthMode?: ReadOAuthMode;
    admittedPermission?: Readonly<{ ownerAccountId: string; signingInput: Uint8Array }>;
    authenticatedHome: string | undefined;
    operation: Pick<BrokerHostedOperation, 'actionId' | 'allowsSessionRequester' | 'allowsScopedOwner'>;
    resolveSigningKey?: (entries: readonly BrokerEntryRow[]) => string | undefined;
    allowWithdrawn?: boolean;
    proofLifetimeMs?: number;
    verificationTime?: number;
}>) {
    const { job, job: { press: { request, signature } }, store, settings, authenticatedHome, operation, readOAuthMode } = input;
    if (request.brokerId !== settings.brokerId || request.homeId !== authenticatedHome
        || request.actionId !== operation.actionId || (request.requester.sessionId !== null && !operation.allowsSessionRequester)) {
        return brokerUnavailable();
    }
    const permission = input.admittedPermission;
    const digest = readBrokerSignedPressDigest(job, permission?.signingInput);
    if (!digest) return brokerUnavailable();
    const digests = request.entries.map(pin => pin.entryDigest);
    const entries = await store.readEntries(digests).catch(() => undefined);
    if (!entries || entries.length !== digests.length) return brokerUnavailable();
    if (permission && 'answerKey' in permission && entries.some(({ scope }) => 'savedSecret' in scope.ref)
        && (entries.length !== 1 || (request.actionId !== DEPLOYMENT_LOGS_READ_ACTION_ID_V1
            && !isDeploymentHostedEffectActionIdV1(request.actionId)))) return brokerUnavailable();
    if (entries.some(({ scope }) => scope.homeId !== request.homeId || scope.brokerId !== request.brokerId)) return signerUnavailable();
    const first = entries[0]!;
    if (entries.some(entry => entry.withdrawn && !entry.scope.ownerSigningPublicKey)) return withdrawn();
    const owner = readBrokerOwnerV1(first.scope);
    const resolvedKey = input.resolveSigningKey?.(entries);
    if (input.resolveSigningKey ? !resolvedKey : !entries.every(({ scope }) => sameBrokerOwnerV1(owner, readBrokerOwnerV1(scope)))
        || (owner.kind === 'account' ? owner.accountId !== (permission?.ownerAccountId ?? request.requester.accountId) : Boolean(permission) || !operation.allowsScopedOwner)) {
        return signerUnavailable();
    }
    if (permission && entries.some(({ scope }) => scope.ownerSigningPublicKey !== first.scope.ownerSigningPublicKey)) {
        return signerUnavailable();
    }
    let signingPublicKey: string | undefined;
    if (!permission) {
        const signed = createBrokerPressSigningInputV1(request, job.sealedInput);
        signingPublicKey = await verifyBrokerEntryPressSignature(entries, signature, signed, resolvedKey);
        if (!signingPublicKey) return signerUnavailable();
        if (!hasValidBrokerPressTime(request, input.verificationTime ?? Date.now(), {
            ...settings, proofLifetimeMs: input.proofLifetimeMs ?? settings.proofLifetimeMs,
        })) return brokerUnavailable();
    }
    if (!input.allowWithdrawn && entries.some(entry => entry.withdrawn)) return withdrawn();
    if (readOAuthMode && entries.some(entry => !matchesCredentialMode(readOAuthMode, entry.scope, entry.oauth_completed === true))) {
        return brokerUnavailable();
    }
    return { ok: true as const, entries, digests, digest, signingPublicKey };
}

type BrokerEntrySigningKeys = Pick<BrokerEntryRow, 'scope' | 'active_scope_keys'>;

export function readEntrySigningKeys(entry: BrokerEntrySigningKeys): readonly string[] {
    return entry.scope.owner ? (entry.active_scope_keys ?? []) : [entry.scope.ownerSigningPublicKey];
}

export async function verifyBrokerEntryPressSignature(entries: readonly BrokerEntrySigningKeys[], signature: string,
    message: Uint8Array, resolvedKey?: string,
): Promise<string | undefined> {
    const first = entries[0];
    if (!first) return;
    for (const key of resolvedKey ? [resolvedKey] : readEntrySigningKeys(first)) {
        if ((resolvedKey || entries.every(entry => readEntrySigningKeys(entry).includes(key)))
            && await verifyBrokerOwnerSignatureV1(key, signature, message)) return key;
    }
}

type ReadOAuthMode = (scope: Pick<BrokerEntryHeaderV1, 'ref' | 'authenticationModeId'>) => boolean;

function matchesCredentialMode(readOAuth: ReadOAuthMode, scope: Parameters<ReadOAuthMode>[0], hasCompletion: boolean) {
    return readOAuth(scope) === hasCompletion;
}

export const brokerProviderNetworkPolicy = { address: { kind: 'publicOnly' }, allowedPorts: 'any', allowLoopbackHttp: false } as const;

export function registerPrivateBrokerJobRoutes(
    app: FastifyInstance, store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>, settings: BrokerJobSettings,
) {
    const outbound = createOutboundFetch({
        policy: brokerProviderNetworkPolicy,
        streamBody: true,
        fetchAtBoundary: settings.fetchProvider,
        resolveAddresses: settings.resolveProviderAddresses,
    });
    type JobSuccess = z.output<typeof BrokerJobSuccessV1Schema>;
    type ConsumedSettlement = ReturnType<
        typeof runConsumedPrivateBrokerOperation<readonly BrokerPinnedEntryRow[], JobSuccess>
    >;
    type ProjectSettlement = (result: Awaited<ConsumedSettlement>) => Awaited<ConsumedSettlement>;
    const activeConsumedJobs = new Map<string, ConsumedSettlement>();
    const closing = new AbortController();
    app.addHook('preClose', done => { closing.abort(); done(); });
    app.addHook('onClose', () => outbound.close());
    const contributions = readHostedBrokerContributions(settings.hostedContributions, settings);
    const { readRepositoryWebhookProjector } = contributions;
    if (settings.webhook) {
        const run = settings.webhook.dispatchWebhook;
        const webhook = settings.webhook;
        app.addHook('preClose', async () => { await webhook.drainWebhookEffects(); });
        registerPrivateWebhookBroker(app, store, {
            ...settings, readRepositoryWebhookProjector, dispatchEvent: (reference, permission, event, evidence, receivedAt) =>
                run(reference, permission, event, evidence, receivedAt, closing.signal, outbound.fetch),
        });
    }
    const http = createFetchPluginHttpRuntime(outbound.fetch);
    const materialize = createBrokerEntryRenewal(store, settings, http);
    const { supportsWrite, readAction, isOAuth: readOAuthMode, readOAuth, readSignIn, readStream, readCredentialLifecycle, readPersonalSessionCredential, operatorAppFacts } =
        contributions;
    const readCredential: MaterializeBrokerPersonalSessionCredential = async (input, signal) => {
        const lifecycle = await readPersonalSessionCredential(input);
        if (typeof lifecycle === 'string') return brokerFailure(lifecycle);
        return lifecycle ? materialize(input.row, lifecycle, input.requester.requestId, signal, { exactEntry: true }) : brokerUnavailable();
    };
    registerPrivateBrokerOperatorAppFacts(app, operatorAppFacts);
    const entriesOfHomeChanged = registerPrivateBrokerStream(app, store.pool, { ...settings, http, readStream, shutdown: closing });
    const oauth = settings.oauthCallbackUrl && settings.oauthAppCallbackUrl && registerBrokerOAuth(app, store, {
        callbackUrl: settings.oauthCallbackUrl, appCallbackUrl: settings.oauthAppCallbackUrl,
        key: settings.key, previousKeys: settings.previousKeys, http, readContribution: readOAuth, readSignIn, readRetainedResult,
        matchesCredentialMode: (scope, completed) => matchesCredentialMode(readOAuthMode, scope, completed),
    });
    const matchesHome = (input: Pick<BrokerPressV1, 'homeId' | 'brokerId'>, request: FastifyRequest) =>
        input.brokerId === settings.brokerId && input.homeId === settings.authenticatedHome(request);

    const removeProviderRegistrations = registerBrokerProviderRegistrationChanges(app, store, {
        authenticatedHome: settings.authenticatedHome,
        signal: closing.signal,
        async openChange({ actionId, pluginId, target, providerId }, row, reference, signal, allowRefresh) {
            const selection = await readAction(actionId);
            const registration = selection?.operation.registration;
            if (!selection || !registration || selection.plugin.pluginId !== pluginId || !supportsCredential(selection, row)) {
                return brokerUnavailable();
            }
            const credential = await openCredential(selection.plugin, row, reference, signal, { exactEntry: true, allowRefresh });
            if (!credential.ok) return credential;
            const input = { target, providerId, credential, http, signal };
            const renew = registration.renew;
            return { ok: true, remove: () => registration.remove(input), ...(renew ? { renew: () => renew(input) } : {}) };
        },
    });

    app.post(BROKER_ENTRIES_PATH_V1, async (request, reply) => {
        const kind = request.body && typeof request.body === 'object' && 'kind' in request.body ? request.body.kind : undefined;
        if (kind === 'signIn.start' || kind === 'signIn.read') {
            reply.header('Cache-Control', 'no-store');
            const input = BrokerSignInRequestV1Schema.safeParse(request.body);
            if (!oauth || !input.success || !matchesHome(input.data, request)) return reply.code(403).send(brokerUnavailable());
            if (input.data.kind === 'signIn.start') {
                const result = await oauth.startSignIn(input.data, createRequestAbortSignal(reply));
                return reply.code(result.ok ? 201 : 403).send(result);
            }
            const result = await oauth.readSignIn(input.data);
            return reply.code(result.ok ? 200 : 409).send(result);
        }
        const parsed = BrokerEntryEnrollmentV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(403).send(brokerUnavailable());
        if ('read' in parsed.data) {
            reply.header('Cache-Control', 'no-store');
            if (!matchesHome(parsed.data.read, request)) return reply.code(403).send(brokerUnavailable());
            const entry = await store.readScopedEntry(parsed.data.read);
            if (!entry) return reply.code(409).send(withdrawn());
            return { ok: true, entryDigest: entry.entryDigest,
                ...(parsed.data.includeSigner ? { signingPublicKey: entry.signingPublicKey } : {}) };
        }
        if ('signerChange' in parsed.data || 'permissionConfirmation' in parsed.data || 'permissionList' in parsed.data) {
            reply.header('Cache-Control', 'no-store');
            const answer = await answerBrokerSignerChange(store, settings, settings.authenticatedHome(request), parsed.data);
            return reply.code(answer.ok ? 200 : 403).send(answer);
        }
        if ('pin' in parsed.data) {
            const { pin, signature } = parsed.data;
            if (!matchesHome(pin, request)
                || !await verifyBrokerOwnerSignatureV1(pin.signingPublicKey, signature, createBrokerEntryPinSigningInputV1(pin))
                || !await store.pinScopedEntryKey(pin, signature)) return reply.code(403).send(signerUnavailable());
            return reply.code(201).send({ ok: true, entryDigest: pin.entryDigest });
        }
        const { entry, signature, sealedSecret } = parsed.data;
        if (!matchesHome(entry, request)) return reply.code(403).send(brokerUnavailable());
        if (!('owner' in entry) && isHomeManagedBrokerRentalEntry(entry)) return reply.code(403).send(brokerUnavailable());
        const completion = 'completion' in entry ? entry.completion : undefined;
        const returnValue = 'returnValue' in parsed.data ? parsed.data.returnValue : undefined;
        if (!await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, signature, createBrokerEntrySigningInputV1(entry))) {
            return reply.code(403).send(signerUnavailable());
        }
        if (!matchesCredentialMode(readOAuthMode, entry, Boolean(completion))) {
            return reply.code(403).send(brokerUnavailable());
        }
        if (sealedSecret && (!readBrokerEntryWrappingKey(settings, sealedSecret.keyId)
            || computeBrokerSealedSecretDigestV1(sealedSecret) !== entry.sealedSecretDigest)) {
            return reply.code(403).send(brokerUnavailable());
        }
        const entryDigest = computeBrokerEntryDigestV1(entry);
        if (completion) {
            reply.header('Cache-Control', 'no-store');
            if ('owner' in entry && !sealedSecret) {
                const activationSignature = 'activationSignature' in parsed.data ? parsed.data.activationSignature : undefined;
                if (!returnValue || !activationSignature || !entry.completion
                    || !await verifyBrokerOwnerSignatureV1(entry.completion.activationSigningPublicKey, activationSignature,
                        createBrokerOAuthActivationSigningInputV1({ entryDigest, returnValue }))) {
                    return reply.code(403).send(signerUnavailable());
                }
            }
            const result = sealedSecret
                ? oauth ? await oauth.beginEnrollment(entry, signature, sealedSecret, entryDigest, createRequestAbortSignal(reply)) : brokerUnavailable()
                : await readBrokerOAuthEntry(store, entryDigest, returnValue ? { scope: entry, returnValue } : undefined,
                    () => entriesOfHomeChanged(entry.homeId));
            return reply.code(result.ok ? 201 : 403).send(result);
        }
        if ('owner' in entry) {
            if (!sealedSecret) return reply.code(403).send(brokerUnavailable());
            const header = readBrokerScopedEntryHeaderV1(entry);
            if (header.replaces) {
                const admitted = await store.checkScopedReplacement(header);
                if (!admitted.ok) return reply.code(scopedReplacementStatus(admitted.code)).send(brokerFailure(admitted.code));
                const credential = await openBrokerStoredEntrySecret(settings, header, sealedSecret, brokerEntrySecret);
                if (!credential) return reply.code(403).send(brokerUnavailable());
                const lifecycle = await readCredentialLifecycle(header);
                if (!lifecycle) return reply.code(403).send(brokerUnavailable());
                try {
                    const signal = createRequestAbortSignal(reply);
                    await lifecycle.validateReplacement?.({ ...credential, settings: header.settings,
                        destination: header.destination, http, signal });
                    if (signal.aborted) return reply.code(403).send(brokerUnavailable());
                } catch (error) {
                    return reply.code(403).send(isPluginError(error) ? brokerFailure(error.code) : brokerUnavailable());
                }
                const stored = await store.replaceScopedEntry(header, sealedSecret, entryDigest, signature);
                if (!stored.ok) return reply.code(scopedReplacementStatus(stored.code)).send(brokerFailure(stored.code));
                await entriesOfHomeChanged(header.homeId);
            } else if (await store.enrollEntry(header, sealedSecret, entryDigest, signature) !== true) {
                return reply.code(403).send(brokerUnavailable());
            }
            return reply.code(201).send({ ok: true, entryDigest });
        }
        if (!sealedSecret) return reply.code(403).send(brokerUnavailable());
        const header = readBrokerEntryHeaderV1(entry);
        const incumbent = header.replaces && await store.readAccountEntryScope(header.replaces);
        if (incumbent && isHomeManagedBrokerRentalEntry(incumbent)) return reply.code(403).send(brokerUnavailable());
        const outcome = await store.enrollEntry(header, sealedSecret, entryDigest);
        if (outcome === true) return reply.code(201).send({ ok: true, entryDigest });
        if (outcome) return reply.header('Cache-Control', 'no-store').code(409).send({ ...withdrawn(), details: outcome });
        const heldUnderAnotherKey = incumbent && incumbent.homeId === header.homeId && incumbent.accountId === header.accountId
            && incumbent.ownerSigningPublicKey !== header.ownerSigningPublicKey;
        return reply.code(403).send(heldUnderAnotherKey ? signerUnavailable() : brokerUnavailable());
    });

    app.post(BROKER_WITHDRAW_ENTRY_PATH_V1, (request, reply) => withdrawEntry(request, reply, false));
    app.post(BROKER_RENTAL_PROVIDER_WITHDRAW_PATH_V1, (request, reply) => withdrawEntry(request, reply, true));

    async function withdrawEntry(request: FastifyRequest, reply: FastifyReply, homeManagedProvider: boolean) {
        const parsed = BrokerEntryWithdrawalV1Schema.safeParse(request.body);
        if (!parsed.success) {
            const ended = BrokerScopeEndV1Schema.safeParse(request.body);
            if (!ended.success) return reply.code(403).send(brokerUnavailable());
            const scope = { ...ended.data, brokerId: ended.data.brokerId ?? settings.brokerId };
            if (!matchesHome(scope, request)) return reply.code(403).send(brokerUnavailable());
            await store.endScopedEntries(scope);
            await entriesOfHomeChanged(scope.homeId);
            return { ok: true, ended: true };
        }
        if ('owner' in parsed.data) {
            const withdrawal = parsed.data;
            if (!matchesHome(withdrawal, request)) return reply.code(403).send(brokerUnavailable());
            if (!await store.withdrawScopedEntry(withdrawal)) return reply.code(409).send(withdrawn());
            await entriesOfHomeChanged(withdrawal.homeId);
            return { ok: true, entryDigest: withdrawal.entryDigest };
        }
        if (!matchesHome(parsed.data.request, request)) return reply.code(403).send(brokerUnavailable());
        const { request: withdrawal, signature } = parsed.data;
        const { answerKey, entryDigest } = withdrawal;
        if (!answerKey) return reply.code(403).send(brokerFailure('client_update_required'));
        const scope = await store.readAccountEntryScope(entryDigest);
        if (!scope || !matchesWithdrawal(scope, withdrawal)
            || (withdrawal.replacementEntryDigest && !withdrawal.savedSecret)
            || isHomeManagedBrokerRentalEntry(scope) !== homeManagedProvider) {
            return reply.code(403).send(brokerUnavailable());
        }
        if (!await verifyBrokerOwnerSignatureV1(scope.ownerSigningPublicKey, signature, createBrokerWithdrawalSigningInputV1(withdrawal))) {
            return reply.code(403).send(signerUnavailable());
        }
        // The authenticated Home may finish an already admitted Saved Secret approval after the press window.
        const now = Date.now();
        const verificationTime = withdrawal.savedSecret ? Math.min(now, withdrawal.expiresAt - 1) : now;
        if (!hasValidBrokerPressTime(withdrawal, verificationTime, settings)) return reply.code(403).send(brokerUnavailable());
        const wrappingKey = readBrokerEntryWrappingKey(settings, answerKey.keyId);
        if (!wrappingKey) return reply.code(403).send(brokerUnavailable());
        const encodedKey = await openBrokerEntrySecret(wrappingKey, createBrokerWithdrawalSealContextV1(withdrawal, answerKey.keyId),
            answerKey, brokerDigestSchemaV1);
        const key = encodedKey && decodeCanonicalBase64UrlFixedLength(encodedKey, 32);
        if (!key) return reply.code(403).send(brokerUnavailable());
        try {
            const digest = computeSignedBrokerWithdrawalDigestV1(parsed.data);
            const outcome = await store.withdrawEntry(withdrawal, removeProviderRegistrations);
            if (!outcome) return reply.code(409).send(withdrawn());
            reply.header('Cache-Control', 'no-store');
            if (outcome.status === 'replaced') {
                const sealedAnswer = sealBrokerAnswerV1(key, digest, BROKER_WITHDRAWAL_REPLACEMENT_KIND_V1,
                    outcome.replacement, randomBytes);
                return reply.code(409).send({ ...withdrawn(), details: { sealedAnswer } });
            }
            if (outcome.status === 'withdrawn') await entriesOfHomeChanged(withdrawal.homeId);
            const removalUnconfirmed = 'removalUnconfirmed' in outcome ? outcome.removalUnconfirmed : [];
            const answer = { entryDigest, ...(removalUnconfirmed.length ? { removalUnconfirmed } : {}) };
            // Concurrent provider calls can add a warning before a replay. Use the existing fixed nonce only for the fixed acknowledgement.
            const nonce = removalUnconfirmed.length ? randomBytes
                : (length: number) => deriveKey(key, 'Happier Broker Withdrawal Receipt Nonce v1', [digest]).subarray(0, length);
            const sealedAnswer = sealBrokerAnswerV1(key, digest, BROKER_WITHDRAWAL_ANSWER_KIND_V1, answer, nonce);
            return { ok: true, entryDigest, sealedAnswer };
        } finally {
            key.fill(0);
        }
    }

    app.register(async route => {
        route.addContentTypeParser(BROKER_BINARY_CONTENT_TYPE, (_request, payload, done) => done(null, payload));
        route.post(BROKER_SESSIONS_PATH, createPrivateBrokerSessions(store, settings, http, materialize, {
            admit: input => admitBrokerPress({ ...input, readOAuthMode }),
            readPressDigest: readBrokerSignedPressDigest,
            closing: closing.signal,
        }));
    });
    registerPrivateBrokerPermissionRoutes(app, store, {
        ...settings, supportsScopedAction: async actionId => (await readAction(actionId))?.operation.allowsScopedOwner === true
            || Boolean(oauth && await readSignIn(actionId)),
        supportsEvent: settings.webhook?.supportsWebhookEvent,
        readRepositoryWebhookProjector,
        async supportsAction(actionId, kind) {
            if (actionId === HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1) return true;
            if (actionId === MANAGED_ACQUIRE_ACTION_ID_V1) return settings.runBuiltInScheduled !== undefined;
            if (kind === 'once' && supportsWrite(actionId)) return true;
            const selection = await readAction(actionId);
            return selection?.operation.supportsRepeatingSchedule === true;
        },
    });

    app.post(BROKER_BUILD_LOG_READ_PATH_V1, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const read = BrokerBuildLogReadV1Schema.safeParse(request.body);
        if (!read.success || !settings.webhook) return reply.code(403).send(signerUnavailable());
        return settings.webhook.readBuildLogs(read.data, request, reply, outbound.fetch);
    });

    app.post(BROKER_JOBS_PATH_V1, async (request, reply) => {
        if (request.body && typeof request.body === 'object' && 'apiKeyHint' in request.body) {
            const hint = privateBrokerApiKeyHintInputSchema.safeParse(request.body.apiKeyHint);
            if (!hint.success || settings.authenticatedHome(request) !== hint.data.homeId) {
                return reply.code(403).send(brokerUnavailable());
            }
            const operand = readPrivateBrokerApiKeyHostedAction(hint.data.actionId, hint.data.input);
            const selection = operand && await readAction(operand.actionId);
            if (!selection) return reply.send({ ok: true, hosted: false });
            const details = await readPrivateBrokerApiKeyPressDetails(store, settings, hint.data,
                row => supportsCredential(selection, row) && matchesCredentialMode(readOAuthMode, row.scope, row.oauth_completed === true));
            return reply.header('Cache-Control', 'no-store').send({ ok: true, hosted: true, details });
        }
        const hostedPush = BrokerHostedPushJobV1Schema.safeParse(request.body);
        if (hostedPush.success && settings.webhook) {
            return settings.webhook.runHostedPush(hostedPush.data, request, reply, outbound.fetch, closing.signal);
        }
        const dataViewSchedulePress = BrokerDataViewDeliverySchedulePressJobV1Schema.safeParse(request.body);
        if (dataViewSchedulePress.success) return executeDataViewDeliverySchedulePress(dataViewSchedulePress.data, request, reply);
        if (request.body && typeof request.body === 'object' && 'delivery' in request.body) {
            const machineCredential = BrokerMachineCredentialJobV1Schema.safeParse(request.body);
            if (!machineCredential.success) return reply.code(403).send(brokerUnavailable());
            const job = machineCredential.data;
            const { delivery } = job;
            if (!matchesHome(delivery, request)) return reply.code(403).send(brokerUnavailable());
            reply.header('Cache-Control', 'no-store');
            const authority = await admitPrivateBrokerMachinePermission(store, job, settings);
            if (!authority) return reply.code(403).send(brokerFailure(BROKER_MACHINE_CREDENTIAL_PERMISSION_DENIED));
            if (!authority.ok) return reply.code(403).send(authority);
            const { binding, placement, permissionResourceId, requester: { accountId, sessionId } } = authority;
            const { entryDigest, operationId, refusedAccessTokenFingerprint } = delivery;
            const context = createBrokerMachineCredentialSealContextV1(delivery, binding.installationId);
            const digest = computeCanonicalDomainSeparatedDigest('happier:broker:machine-credential-operation:v1', [context]);
            const signal = closing.signal;
            return shareConsumed(reply, operationId, digest, () => runConsumedPrivateBrokerOperation({
                store, operationId, digest, signal, success: BrokerMachineCredentialSuccessV1Schema,
                consume: () => store.consumeJobEntries([entryDigest], operationId, digest, { permissionResourceId, exactEntry: placement === 'own' }),
                readOutcome: () => store.readOutcome(operationId), preInvocationFailure: brokerUnavailable,
                async run([row]) {
                    if (!row) return brokerUnavailable();
                    const signingSeed = await authority.openDeliverySigningSeed();
                    if (!signingSeed) return brokerFailure(BROKER_MACHINE_CREDENTIAL_PERMISSION_DENIED);
                    try {
                        const grant = await readCredential({
                            row, placement, requester: { accountId, requestId: operationId, authority: 'account_automation', ...(sessionId ? { sessionId } : {}) },
                            ...(refusedAccessTokenFingerprint ? { refusedAccessTokenFingerprint } : {}),
                        }, signal);
                        if (!grant.ok) return grant;
                        const plaintext = Buffer.from(JSON.stringify(grant.grant));
                        try {
                            const envelope = sealXWingBoxV1({
                                plaintext, recipientPublicKey: Buffer.from(binding.installationXWingPk, 'base64url'),
                                purpose: 'team-credential', context, kem: await loadXWingDraft11(), randomBytes,
                            });
                            const sealedCredential = Buffer.from(envelope).toString('base64url');
                            const deliverySignature = await signBrokerReceipt(
                                createBrokerMachineCredentialAnswerSigningInputV1(context, sealedCredential), signingSeed,
                            );
                            return { ok: true, result: { sealedCredential, deliverySignature } };
                        } finally {
                            plaintext.fill(0);
                        }
                    } finally {
                        signingSeed.fill(0);
                    }
                },
            }));
        }
        const standingRead = PrivateBrokerStandingReadSchema.safeParse(request.body);
        if (!standingRead.success) return executeJob(request, reply, request.body);
        return executeStandingRead(request, reply, standingRead.data);
    });
    registerPrivateBrokerSocialMedia(app, settings.growthMediaEnv ?? process.env, executeJob);

    type HostedSelection = NonNullable<Awaited<ReturnType<typeof readAction>>>;

    function supportsCredential({ operation, plugin }: HostedSelection, { scope, envelope }: BrokerPinnedEntryRow) {
        return Boolean(envelope) && 'service' in scope.ref && scope.ref.service.pluginId === plugin.pluginId
            && Object.hasOwn(operation.authenticationModeIds, scope.ref.service.localId)
            && operation.authenticationModeIds[scope.ref.service.localId]?.includes(scope.authenticationModeId) === true;
    }

    async function openCredential(plugin: HostedSelection['plugin'], row: BrokerPinnedEntryRow, operationId: string, signal: AbortSignal,
        options?: { exactEntry?: boolean; allowRefresh?: boolean }) {
        const { ref, authenticationModeId } = row.scope;
        if (!('service' in ref)) return brokerUnavailable();
        const lifecycle = plugin.readCredentialLifecycle?.(ref.service.localId, authenticationModeId);
        if (!lifecycle) return brokerUnavailable();
        const grant = await materialize(row, lifecycle, operationId, signal, options);
        if (!grant.ok) return grant;
        return { ...grant, scope: row.scope, owner: readBrokerOwnerV1(row.scope), entryDigest: row.pinned_digest, installation: row.installation ?? null };
    }

    function scopedCredentialOpener(selection: HostedSelection, scope: Pick<BrokerPressV1, 'homeId' | 'brokerId'>,
        operationId: string, signal: AbortSignal): Invocation['openScopedCredential'] {
        return async reference => {
            const admitted = await admitPrivateBrokerScopedPermission(store, {
                ...reference, homeId: scope.homeId, brokerId: scope.brokerId, actionId: selection.operation.actionId,
            });
            if (!admitted.ok) throw new PluginError({ code: admitted.errorCode });
            if (!supportsCredential(selection, admitted.entry)) throw new PluginError({ code: 'broker_operation_unavailable' });
            const credential = await openCredential(selection.plugin, admitted.entry, operationId, signal);
            if (!credential.ok) throw new PluginError({ code: credential.errorCode });
            return credential;
        };
    }

    async function readRetainedResult(operationId: string): Promise<unknown> {
        const previous = await createPrivateBrokerJobProgress(store, operationId).readOutcome();
        return BrokerJobSuccessV1Schema.safeParse(previous?.result).data?.result;
    }

    async function executeStandingRead(request: FastifyRequest, reply: FastifyReply, { scopedRead, input }: PrivateBrokerStandingRead) {
        if (!matchesHome(scopedRead, request)) return reply.code(403).send(brokerUnavailable());
        const selection = await readAction(scopedRead.actionId);
        if (!selection?.operation.prepareStandingRead) return reply.code(403).send(brokerUnavailable());
        const signal = createRequestAbortSignal(reply);
        const openScopedCredential = scopedCredentialOpener(selection, scopedRead, randomUUID(), signal);
        try {
            const run = selection.operation.prepareStandingRead(input);
            if (!run) return reply.code(403).send(brokerUnavailable());
            const credential = await openScopedCredential(scopedRead);
            const result = await run({ credentials: [credential], signal, http, openScopedCredential, readRetainedResult });
            const success = BrokerJobSuccessV1Schema.safeParse({ ok: true, result });
            if (success.success) return success.data;
            return reply.code(409).send(brokerUncertain());
        } catch (error) {
            if (isPluginError(error) && error.code !== 'outcome_unknown') return reply.code(409).send(brokerFailure(error.code));
            return reply.code(409).send(brokerUncertain());
        }
    }

    function sendConsumedSettlement(reply: FastifyReply, settlement: Awaited<ConsumedSettlement>, project?: ProjectSettlement) {
        const result = project ? project(settlement) : settlement;
        if (result.ok) return reply.code(200).send(result);
        const credentialRefused = result.errorCode === 'broker_credential_withdrawn' || result.errorCode === 'broker_credential_replaced';
        return reply.code(credentialRefused ? 403 : 409).send(result);
    }

    async function replayConsumed(reply: FastifyReply, { operationId, digest }: { operationId: string; digest: string },
        refusal: ReturnType<typeof brokerFailure>, project?: ProjectSettlement) {
        const running = activeConsumedJobs.get(JSON.stringify([operationId, digest]));
        if (running) return sendConsumedSettlement(reply, await running, project);
        const retained = await createPrivateBrokerJobProgress(store, operationId).readOutcome().catch(() => false as const);
        if (retained === false) return reply.code(409).send(brokerUncertain());
        if (retained?.digest !== digest) return reply.code(403).send(refusal);
        const success = BrokerJobSuccessV1Schema.safeParse(retained.result);
        if (success.success) return sendConsumedSettlement(reply, success.data, project);
        const failure = ActionExecuteFailureSchema.safeParse(retained.result);
        return sendConsumedSettlement(reply, failure.success ? failure.data : brokerUncertain(), project);
    }

    async function shareConsumed(reply: FastifyReply, operationId: string, digest: string,
        execute: () => ConsumedSettlement, project?: ProjectSettlement) {
        const key = JSON.stringify([operationId, digest]);
        let running = activeConsumedJobs.get(key);
        if (!running) {
            // A live replay follows the original settlement. A restarted Broker
            // has only the durable receipt and reports the last recorded progress.
            running = execute().finally(() => { activeConsumedJobs.delete(key); });
            activeConsumedJobs.set(key, running);
        }
        return sendConsumedSettlement(reply, await running, project);
    }

    function projectDataViewSettlementForHome(request: FastifyRequest): ProjectSettlement | undefined {
        const query = request.query;
        const mode = query && typeof query === 'object' && BROKER_DATA_VIEW_READING_QUERY_PARAM_V1 in query
            ? query[BROKER_DATA_VIEW_READING_QUERY_PARAM_V1] : undefined;
        // The signed grant sets disclosure. An encrypted Home also redacts receipts from a former plain grant.
        if (mode !== 'e2ee') return undefined;
        return settlement => {
            function projectReading(value: unknown): JsonObject {
                const parsed = WorkflowCheckReadingV1Schema.safeParse(value);
                return parsed.success ? { reading: projectBrokerDataViewReadingV1(parsed.data, 'e2ee') } : {};
            }
            if (settlement.ok) {
                const result = settlement.result;
                if (!isJsonObject(result)) return settlement;
                if (result.kind === 'read' && 'projection' in result) return brokerFailure('data_view_rearm_required');
                if (result.decision === undefined && !('reading' in result)) return settlement;
                const { reading, facts: _facts, metricCurve: _metricCurve, runProjection: _runProjection, ...other } = result;
                return { ...settlement, result: { ...other, ...projectReading(reading) } };
            }
            const original = settlement.details;
            if (!original || typeof original !== 'object' || !('reading' in original)) return settlement;
            const { reading, ...details } = original;
            const nextDetails = { ...details, ...projectReading(reading) };
            const { details: _details, ...failure } = settlement;
            return Object.keys(nextDetails).length > 0 ? { ...failure, details: nextDetails } : failure;
        };
    }

    async function executeDataViewDelivery(job: BrokerScheduledJobV1, request: FastifyRequest, reply: FastifyReply) {
        const project = projectDataViewSettlementForHome(request);
        const input = BrokerDataViewDeliveryInputV1Schema.safeParse(job.input);
        const runtime = BrokerDataViewDeliveryRuntimeV1Schema.safeParse(job.runtime === undefined ? {} : job.runtime);
        if (!input.success || !runtime.success) return reply.code(403).send(brokerUnavailable());
        const authority = await admitPrivateBrokerScheduledJob(store, job, settings, {
            allowsSessionRequester: true,
        });
        if (!authority.ok) {
            if ('replay' in authority && authority.replay) return replayConsumed(reply, authority.replay, brokerFailure(authority.errorCode), project);
            return reply.code(403).send(authority);
        }
        const { operationId, digest, operandId, digests, permissionResourceId, permissionRevision, requester, subject, readGrantOperationId } = authority;
        const operand = await openPrivateBrokerDataViewDeliveryOperand(settings,
            { homeId: job.occurrence.homeId, permissionId: operandId }, input.data.sealedOperand);
        const { previousObservation } = runtime.data;
        if (!operand || (operand.source.kind === 'analytics_view' && !authority.privateAnalytics)) {
            return reply.code(403).send(brokerUnavailable());
        }
        const progress = createPrivateBrokerJobProgress(store, operationId);
        const signal = closing.signal;
        return shareConsumed(reply, operationId, digest, () => runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal, success: BrokerJobSuccessV1Schema,
            consume: async () => {
                if (digests.length) return store.consumeJobEntries(digests, operationId, digest, { permissionResourceId });
                const consumed = await store.consume({ operationId, resourceId: permissionResourceId, resourceRevision: permissionRevision }, digest);
                return consumed ? [] : undefined;
            },
            readOutcome: progress.readOutcome, preInvocationFailure: brokerUnavailable, settle: progress.settle,
            run: entries => runPrivateBrokerDataViewDelivery({
                operand, permissionId: operandId, previousObservation, entries, settings, requester, operationId,
                scheduleScope: { homeId: job.occurrence.homeId, automationId: subject.automationId, triggerId: subject.triggerId },
                readingOperation: { kind: 'scheduled', operationId: operand.answerKey ? readGrantOperationId() : operationId },
                scheduledFor: job.occurrence.scheduledFor, http, signal,
            }),
        }), project);
    }

    async function executeDataViewDeliverySchedulePress(
        job: z.output<typeof BrokerDataViewDeliverySchedulePressJobV1Schema>, request: FastifyRequest, reply: FastifyReply,
    ) {
        const { homeId } = job.press.request;
        if (!matchesHome(job.press.request, request)) return reply.code(403).send(brokerUnavailable());
        const authority = await admitPrivateBrokerDataViewDeliverySchedulePress(store, job, settings);
        if (!authority.ok) return reply.code(403).send(authority);
        const { operationId, digest, operandId, permissionResourceId, permissionRevision, requester, subject, scheduledFor } = authority;
        const operand = await openPrivateBrokerDataViewDeliveryOperand(settings, { homeId, permissionId: operandId }, job.input.sealedOperand);
        if (!operand) return reply.code(403).send(brokerUnavailable());
        const progress = createPrivateBrokerJobProgress(store, operationId);
        return shareConsumed(reply, operationId, digest, () => runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal: closing.signal, success: BrokerJobSuccessV1Schema,
            consume: async () => {
                const consumed = await store.consume({ operationId, resourceId: permissionResourceId, resourceRevision: permissionRevision }, digest);
                return consumed ? [] : undefined;
            },
            readOutcome: progress.readOutcome, preInvocationFailure: brokerUnavailable, settle: progress.settle,
            run: async () => {
                const outcome = await runPrivateBrokerDataViewDelivery({
                    operand, permissionId: operandId, entries: [], settings, requester, operationId,
                    scheduleScope: { homeId, automationId: subject.automationId, triggerId: subject.triggerId },
                    scheduledFor, readingOperation: { kind: 'manual', operationId }, http, signal: closing.signal,
                });
                if (!outcome.ok) return outcome;
                if (!('reading' in outcome.result)) return brokerUnavailable();
                const { reading, sealedReading } = outcome.result;
                const parsed = BrokerDataViewDeliverySchedulePressResultV1Schema.safeParse({
                    reading, ...(sealedReading ? { sealedReading } : {}),
                });
                return parsed.success ? { ok: true, result: parsed.data } : brokerUnavailable();
            },
        }), projectDataViewSettlementForHome(request));
    }

    function openInstalledAnswerKey(request: BrokerPressV1, sealedInput: BrokerSealedSecretV1) {
        const wrapping = readBrokerEntryWrappingKey(settings, sealedInput.keyId);
        return wrapping && openBrokerEntrySecret(wrapping,
            createBrokerPressSealContextV1(request, wrapping.keyId), sealedInput, brokerAnswerKeyBytes);
    }

    function sealPersonResult(answerKey: Uint8Array, operationId: string, result: unknown) {
        return { sealedAnswer: sealBrokerAnswerV1(answerKey, operationId, BROKER_PERSON_JOB_ANSWER_KIND_V1, result, randomBytes) };
    }

    async function executeShareValue(job: BrokerJobV1, sealedInput: BrokerSealedSecretV1, request: FastifyRequest, reply: FastifyReply) {
        const input = TeamCredentialBrokerShareValueInputV1Schema.safeParse(job.input);
        const { request: press } = job.press;
        if (!input.success || press.entries.length !== 1 || job.rentalRouting) return reply.code(403).send(brokerUnavailable());

        const admitted = await admitBrokerPress({
            job, store: { readEntries: digests => store.readEntries(digests, { exactEntry: true }) },
            settings, authenticatedHome: settings.authenticatedHome(request),
            operation: { actionId: TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1 },
        });
        if (!admitted.ok) return reply.code(403).send(admitted);

        const answerKey = await openInstalledAnswerKey(press, sealedInput);
        if (!answerKey) return reply.code(403).send(brokerUnavailable());
        try {
            const result = await readPrivateBrokerShareValue(store, settings, press, admitted.entries[0]!, input.data);
            if (!result.ok) return reply.code(403).send(result);
            // No standing permission can be withdrawn for a value-only recipient, so that press counts once.
            if (input.data.recipients.some(recipient => recipient.valueOnly)) {
                const consumed = await store.consumeJobEntries(admitted.digests, press.operationId, admitted.digest, { exactEntry: true });
                if (!Array.isArray(consumed)) return reply.code(403).send(consumed ? brokerFailure(consumed.errorCode) : brokerUnavailable());
            }
            return reply.header('Cache-Control', 'no-store').send({
                ok: true, result: sealPersonResult(answerKey, press.operationId, result.result),
            });
        } finally {
            answerKey.fill(0);
        }
    }

    async function executeJob(request: FastifyRequest, reply: FastifyReply, body: unknown,
        loadMedia?: () => Promise<readonly BrokerSocialMediaSource[] | ReturnType<typeof brokerFailure>>,
    ) {
        const apiKeyJob = BrokerApiKeyHostedJobV1Schema.safeParse(body);
        const parsed = apiKeyJob.success ? apiKeyJob : BrokerJobSubmissionV1Schema.safeParse(body);
        if (!parsed.success) return reply.code(403).send(brokerUnavailable());
        const submission = parsed.data;
        if ('signature' in submission) {
            if (loadMedia || !matchesHome(submission.occurrence, request) || !settings.runBuiltInRentalEvent) {
                return reply.code(403).send(brokerUnavailable());
            }
            return settings.runBuiltInRentalEvent(submission, request, reply, outbound.fetch, readCredential);
        }
        const payload = submission;
        const scheduled = 'occurrence' in payload;
        const delegated = 'permission' in payload;
        const apiKey = 'apiKeyPress' in payload;
        const delegatedCredential = delegated || apiKey;
        const ownerSealedInput = !scheduled && !delegated && !apiKey ? payload.sealedInput : undefined;
        const scope = scheduled ? payload.occurrence : apiKey ? payload.apiKeyPress.request : payload.press.request;
        if (!matchesHome(scope, request) || ((delegatedCredential || ownerSealedInput) && loadMedia)) return reply.code(403).send(brokerUnavailable());
        // Deployment variables use the existing built-in handler for their sealed operand.
        const installedSealedInput = scope.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 ? undefined : ownerSealedInput;
        if (scope.actionId === TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1) {
            if (scheduled || delegated || apiKey || !installedSealedInput) return reply.code(403).send(brokerUnavailable());
            return executeShareValue(payload, installedSealedInput, request, reply);
        }
        if (scheduled && scope.actionId === BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1) {
            if (loadMedia) return reply.code(403).send(brokerUnavailable());
            const result = await runBrokerAutomaticMachineRepair(store, settings, payload, closing.signal);
            return reply.code(result.ok ? 200 : 409).send(result);
        }
        if (delegated && isDeploymentHostedEffectActionIdV1(scope.actionId)) {
            return settings.webhook?.personPress(payload, request, reply, outbound.fetch)
                ?? reply.code(403).send(brokerUnavailable());
        }
        if (scheduled && scope.actionId === HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1) {
            return loadMedia ? reply.code(403).send(brokerUnavailable()) : executeDataViewDelivery(payload, request, reply);
        }
        if (!loadMedia && !delegatedCredential && !installedSealedInput && (!scheduled || payload.runtime === undefined)) {
            const builtIn = scheduled ? settings.runBuiltInScheduled?.(payload, request, reply, outbound.fetch, readCredential)
                : settings.runBuiltInPress?.(payload, request, reply, outbound.fetch, readCredential);
            if (builtIn) return await builtIn;
        }
        if (ownerSealedInput && !installedSealedInput) return reply.code(403).send(brokerUnavailable());
        const operand = apiKey ? readPrivateBrokerApiKeyHostedAction(scope.actionId, payload.input) : undefined;
        if (apiKey && !operand) return reply.code(403).send(brokerUnavailable());
        const selection = await readAction(operand?.actionId ?? scope.actionId);
        if (!selection) return reply.code(403).send(brokerUnavailable());
        const { operation, plugin } = selection;
        const admittedPerson = delegated ? await admitPrivateBrokerPersonPermission(store, payload, settings) : undefined;
        if (admittedPerson && !admittedPerson.ok) return reply.code(403).send(admittedPerson);
        const person = admittedPerson;
        const admittedKey = apiKey
            ? await admitPrivateBrokerApiKeyPermission(store, payload.apiKeyPress, settings, settings.authenticatedHome(request))
            : undefined;
        if (admittedKey && !admittedKey.ok) return reply.code(403).send(admittedKey);
        const admittedPermission = person ?? admittedKey;
        const input = 'input' in payload ? payload.input : person?.input;
        let installedAnswerKey: Uint8Array | undefined;
        try {
            return await executeHostedJob(selection);
        } finally {
            person?.answerKey.fill(0);
            installedAnswerKey?.fill(0);
        }

        async function executeHostedJob(selection: HostedSelection) {
            if (input === undefined) return reply.code(403).send(brokerUnavailable());
            let run;
            try {
                let operationInput = operand ? operand.input : input;
                if (scheduled) {
                    if (operation.scheduledRuntimeSchema) {
                        const runtime = operation.scheduledRuntimeSchema.safeParse(payload.runtime === undefined ? {} : payload.runtime);
                        if (!runtime.success || !isJsonObject(input) || !isJsonObject(runtime.data)
                            || Object.keys(runtime.data).some(key => Object.hasOwn(input, key))) {
                            return reply.code(403).send(brokerUnavailable());
                        }
                        operationInput = { ...input, ...runtime.data };
                    } else if (payload.runtime !== undefined) {
                        return reply.code(403).send(brokerUnavailable());
                    }
                }
                run = operation.prepare(operationInput);
            } catch {
                return reply.code(403).send(brokerUnavailable());
            }
            if (!run) return reply.code(403).send(brokerUnavailable());
            const registration = operation.registration !== undefined;
            if (operation.personSetupOnly && (scheduled || delegatedCredential)) return reply.code(403).send(brokerUnavailable());
            if (registration && (scheduled || delegated || apiKey || installedSealedInput || loadMedia || operation.effect !== 'write'
                || payload.press.request.entries.length !== 1 || payload.press.request.schedulePermission
                || payload.press.request.requester.sessionId !== null)) return reply.code(403).send(brokerUnavailable());
            let manualSchedule: Awaited<ReturnType<typeof admitPrivateBrokerSchedulePress>>;
            let authority;
            if (scheduled) {
                if (operation.effect === 'read' && !operation.supportsRepeatingSchedule) return reply.code(403).send(brokerUnavailable());
                authority = await admitPrivateBrokerScheduledJob(store, payload, settings, operation);
                if (!authority.ok) {
                    if ('replay' in authority && authority.replay) return replayConsumed(reply, authority.replay, brokerFailure(authority.errorCode));
                    return reply.code(403).send(authority);
                }
            } else {
                const admitted = await admitBrokerPress({
                    job: apiKey ? { press: payload.apiKeyPress, input } : delegated ? { press: payload.press, input } : payload,
                    store: registration ? { readEntries: digests => store.readEntries(digests, { exactEntry: true }) } : store,
                    settings, authenticatedHome: settings.authenticatedHome(request), readOAuthMode,
                    operation: apiKey ? { actionId: scope.actionId } : operation,
                    admittedPermission,
                    // A replay of this exact signed setup must see its stored settlement even after withdrawal.
                    // Consumption still rejects opening a withdrawn credential for a new operation.
                    allowWithdrawn: registration,
                });
                if (!admitted.ok) return reply.code(403).send(admitted);
                const { request: job } = apiKey ? payload.apiKeyPress : payload.press;
                if (installedSealedInput) {
                    const key = await openInstalledAnswerKey(job, installedSealedInput);
                    if (!key) return reply.code(403).send(brokerUnavailable());
                    installedAnswerKey = key;
                }
                if (job.schedulePermission) {
                    if (person) return reply.code(403).send(brokerUnavailable());
                    manualSchedule = await admitPrivateBrokerSchedulePress(store, job);
                    if (!manualSchedule) return reply.code(403).send(brokerUnavailable());
                }
                authority = {
                    ...admitted, operationId: job.operationId, requester: job.requester, permissionResourceId: admittedPermission?.permissionResourceId,
                    press: admitted.signingPublicKey ? { homeId: job.homeId, signingPublicKey: admitted.signingPublicKey } : undefined,
                    manualOperationIds: manualSchedule?.manualOperationIds ?? [],
                };
            }
            const { entries, digests, operationId, digest, requester, permissionResourceId, manualOperationIds } = authority;
            const validCredential = (row: BrokerPinnedEntryRow) => supportsCredential(selection, row)
                && (!apiKey || row.scope.destination === null)
                && (!scheduled || matchesCredentialMode(readOAuthMode, row.scope, row.oauth_completed === true));
            if (registration) {
                const [entry] = entries;
                if (!entry?.scope.accountId) return reply.code(403).send(brokerUnavailable());
                const refusal = entry.credential_failure ?? (entry.withdrawn ? 'broker_credential_withdrawn' : undefined);
                if (refusal) return replayConsumed(reply, { operationId, digest }, brokerFailure(refusal));
            }
            if (!scheduled && !entries.every(validCredential)) return reply.code(403).send(brokerUnavailable());
            const media = await loadMedia?.();
            if (media && 'errorCode' in media) return reply.code(403).send(media);
            // An admitted schedule is owned by the Broker through settlement.
            const operationSignal = permissionResourceId ? closing.signal : createRequestAbortSignal(reply);
            let invocationStarted = false;
            const progress = createPrivateBrokerJobProgress(store, operationId, manualSchedule?.resourceId);
            const answerKey = person?.answerKey ?? installedAnswerKey;
            const readRetainedResult = async (previousOperationId: string) => {
                if (answerKey || delegatedCredential || previousOperationId === operationId) return undefined;
                const previous = await createPrivateBrokerJobProgress(store, previousOperationId).readOutcome();
                return BrokerJobSuccessV1Schema.safeParse(previous?.result).data?.result;
            };
            const openScopedCredential = scopedCredentialOpener(selection, scope, operationId, operationSignal);
            const projectResult = (result: unknown) => answerKey
                ? sealPersonResult(answerKey, operationId, result)
                : result;
            const invoke = async (rows: readonly BrokerPinnedEntryRow[]) => {
                if (scheduled && !rows.every(validCredential)) return brokerUnavailable();
                const credentials: HostedCredential[] = [];
                try {
                    for (const row of rows) {
                        const credential = await openCredential(plugin, row, operationId, operationSignal,
                            registration ? { exactEntry: true } : undefined);
                        if (!credential.ok) return credential;
                        credentials.push(credential);
                    }
                } catch (error) {
                    return isPluginError(error) && error.code !== 'outcome_unknown' ? brokerFailure(error.code) : brokerUnavailable();
                }
                if (operationSignal.aborted) return brokerUnavailable();
                const execute = async () => {
                    try {
                        invocationStarted = true;
                        const result = await run({
                            credentials, requester, http, signal: operationSignal, operationId, signedDigest: digest, media,
                            async openSealedInput(envelope, context, schema) {
                                const key = readBrokerEntryWrappingKey(settings, envelope.keyId);
                                return key ? await openBrokerEntrySecret(key, context, envelope, schema) : null;
                            },
                            openScopedCredential: delegatedCredential ? async () => { throw new PluginError({ code: 'broker_operation_unavailable' }); }
                                : openScopedCredential,
                            ...('press' in authority && authority.press ? { press: authority.press } : {}),
                            publishProgress: answerKey
                                ? result => operation.effect === 'read' ? Promise.resolve()
                                    : progress.publish(sealPersonResult(answerKey, operationId, result))
                                : progress.publish,
                            readRetainedResult,
                            manualResults: await Promise.all(manualOperationIds.map(readRetainedResult)),
                            async matchRetainedEntryPins(priorPins) {
                                // Resolve both sets together using the Broker's same-profile replacement links.
                                const currentPins = new Set(rows.map(row => row.pinned_digest));
                                const resolved = await store.readEntries([...currentPins, ...priorPins]);
                                const currentByEntry = new Map(resolved.filter(row => currentPins.has(row.pinned_digest))
                                    .map(row => [row.entry_digest, row.pinned_digest]));
                                const matches = new Map<string, string>();
                                for (const row of resolved) {
                                    const currentPin = currentByEntry.get(row.entry_digest);
                                    if (currentPin && !currentPins.has(row.pinned_digest)) matches.set(row.pinned_digest, currentPin);
                                }
                                return matches;
                            },
                        });
                        return { ok: true as const, result: projectResult(result) };
                    } catch (error) {
                        if (!isPluginError(error) || error.code === 'outcome_unknown') return progress.last() ?? brokerUncertain();
                        return brokerFailure(error.code);
                    }
                };
                if (!registration) return execute();
                return registerProviderResource(store, { operationId, row: rows[0]!, pluginId: plugin.pluginId, actionId: operation.actionId }, execute);
            };
            if (operation.effect === 'read' && !scheduled) {
                const result = await invoke(entries);
                const success = BrokerJobSuccessV1Schema.safeParse(result);
                if (success.success) return success.data;
                const refusal = ActionExecuteFailureSchema.safeParse(result);
                return reply.code(409).send(refusal.success ? refusal.data : brokerUncertain());
            }
            const resumeUnsettled = !registration && !delegatedCredential && !scheduled && operation.resumeUnsettled;
            const canReleaseUnsent = permissionResourceId || (!manualSchedule && run.releaseUnsentSignedPress);
            const execute = () => runConsumedPrivateBrokerOperation<readonly BrokerPinnedEntryRow[], JobSuccess>({
                store, operationId, digest, success: BrokerJobSuccessV1Schema, signal: operationSignal,
                consume: () => store.consumeJobEntries(digests, operationId, digest, { permissionResourceId, exactEntry: registration }),
                readOutcome: progress.readOutcome, preInvocationFailure: brokerUnavailable, run: invoke,
                ...(resumeUnsettled ? { resumeUnsettled: () => entries } : {}),
                settle: result => {
                    if (!result.ok && ((permissionResourceId && !invocationStarted)
                        || (canReleaseUnsent && result.errorCode && operation.isDefinitelyUnsent?.(result.errorCode)))) {
                        return progress.releaseUnsent(digest);
                    }
                    return progress.settle(result);
                },
            });
            if (!permissionResourceId && !resumeUnsettled) {
                const result = await execute();
                return reply.code(result.ok ? 200 : 409).send(result);
            }
            return shareConsumed(reply, operationId, digest, execute);
        }
    }

    return entriesOfHomeChanged;
}

function matchesWithdrawal(scope: BrokerEntryHeaderV1, input: BrokerWithdrawalV1): boolean {
    return scope.brokerId === input.brokerId && scope.homeId === input.homeId && sameBrokerOwnerV1(readBrokerOwnerV1(scope), { kind: 'account', accountId: input.accountId })
        && scope.entryId === input.entryId && scope.entryVersion === input.entryVersion
        && ('savedSecret' in scope.ref
            ? scope.ref.savedSecret === input.savedSecret?.savedSecret && scope.ref.revision === input.savedSecret.revision
            : !input.savedSecret);
}
