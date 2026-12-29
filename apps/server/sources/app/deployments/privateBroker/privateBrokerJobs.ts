import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1,
    BrokerEntrySubmissionV1Schema, BrokerJobSuccessV1Schema, BrokerJobV1Schema, SignedBrokerWithdrawalV1Schema,
    hasValidBrokerPressTime,
    computeBrokerEntryDigestV1, computeBrokerSealedSecretDigestV1, createBrokerEntrySigningInputV1,
    createBrokerPressSigningInputV1, createBrokerWithdrawalSigningInputV1, readBrokerEntryHeaderV1,
    verifyBrokerOwnerSignatureV1, type BrokerEntryHeaderV1, type BrokerJobV1, type BrokerPressV1, type BrokerWithdrawalV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import { readHostedBrokerContributions, type HostedBrokerOperatorOptions } from '@/app/plugins/readHostedBrokerContributions';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { createOutboundFetch, type OutboundIdentityFetch, type ResolveAddresses } from '@/app/net/outboundIdentityFetch';

import { BROKER_SESSIONS_PATH } from './privateBrokerSessionContract';
import { createPrivateBrokerSessions } from './privateBrokerSessions';
import { readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { createBrokerEntryRenewal, type HostedBrokerCredentialLifecycle } from './privateBrokerEntryRenewal';
import { readBrokerOAuthEntry, registerBrokerOAuth, type HostedBrokerOAuth } from './privateBrokerOAuth';
import type { BrokerPinnedEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

import { registerPrivateBrokerOperatorAppFacts } from './privateBrokerOperatorAppFacts';
import { registerPrivateBrokerStream, type BrokerStreamDeclaration } from './privateBrokerStream';

type HostedCredential = Readonly<{ entryDigest: string; ref: BrokerEntryHeaderV1['ref']; grant: string; installation: JsonValue }>;
type Invocation = Readonly<{
    credentials: readonly HostedCredential[];
    operationId: string;
    requester: BrokerPressV1['requester'];
    http: ReturnType<typeof createFetchPluginHttpRuntime>;
    signal: AbortSignal;
}>;

export type BrokerHostedOperation = Readonly<{
    id: string;
    actionId: BrokerPressV1['actionId'];
    effect: 'read' | 'write';
    allowsSessionRequester?: boolean;
    authenticationModeIds: Readonly<Record<string, readonly string[]>>;
    prepare: (input: unknown) => ((params: Invocation) => Promise<unknown>) | undefined;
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

export type HostedBrokerContribution = Readonly<{
    pluginId: string;
    operations: readonly BrokerHostedOperation[];
    operatorApp?: Readonly<{ localId: string; stream?: BrokerStreamDeclaration }>;
    readCredentialLifecycle(service: string, authenticationModeId: string): HostedBrokerCredentialLifecycle | undefined;
    /** Service and mode inventory for validating the cold declaration of a bundled entry. */
    oauthAuthenticationModeIds?: Readonly<Record<string, readonly string[]>>;
    readOAuth?(service: string, authenticationModeId: string): HostedBrokerOAuth | undefined;
}>;
const signerUnavailable = () => brokerFailure('broker_signer_unavailable');
const withdrawn = () => brokerFailure('broker_credential_withdrawn');

type BrokerJobSettings = Readonly<{
    brokerId: string;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
    fetchProvider?: typeof fetch;
    resolveProviderAddresses?: ResolveAddresses;
    oauthCallbackUrl?: string;
    oauthAppCallbackUrl?: string;
    restoredAt?: number;
    proofLifetimeMs: number;
    hostedContributions: readonly HostedBrokerContribution[];
    runBuiltInPress?: (job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) => Promise<unknown> | undefined;
}> & BrokerEntryKeyring & HostedBrokerOperatorOptions;

/** Match a lifecycle request to the exact press recorded at consumption. */
export function readBrokerSignedPressDigest(job: BrokerJobV1): string | undefined {
    const { request, signature } = job.press;
    if (computeActionInputApprovalDigestV1(request.actionId, job.input) !== request.inputDigest) return undefined;
    return computeCanonicalDomainSeparatedDigest('happier:broker:signed-press:v1', [
        createBrokerPressSigningInputV1(request), signature,
    ]);
}

/** Admit an already parsed press before either the read or the effectful path opens an entry. */
export async function admitBrokerPress(input: Readonly<{
    job: BrokerJobV1;
    store: Pick<Awaited<ReturnType<typeof connectPrivateBrokerStore>>, 'readEntries'>;
    settings: Pick<BrokerJobSettings, 'brokerId' | 'proofLifetimeMs' | 'restoredAt'>;
    readOAuthMode?: ReadOAuthMode;
    allowWithdrawn?: boolean;
    verificationTime?: number;
    authenticatedHome: string | undefined;
    operation: Pick<BrokerHostedOperation, 'actionId' | 'allowsSessionRequester'>;
}>) {
    const { job, job: { press: { request, signature } }, store, settings, authenticatedHome, operation, readOAuthMode } = input;
    if (request.brokerId !== settings.brokerId || request.homeId !== authenticatedHome
        || request.actionId !== operation.actionId || (request.requester.sessionId !== null && !operation.allowsSessionRequester)) {
        return brokerUnavailable();
    }
    const digest = readBrokerSignedPressDigest(job);
    if (!digest) return brokerUnavailable();
    const digests = request.entries.map(pin => pin.entryDigest);
    const entries = await store.readEntries(digests).catch(() => undefined);
    if (!entries || entries.length !== digests.length) return brokerUnavailable();
    if (entries.some(({ scope }) => scope.homeId !== request.homeId || scope.brokerId !== request.brokerId)) return signerUnavailable();
    const ownerKey = entries[0]!.scope.ownerSigningPublicKey;
    const signingKey = entries.every(({ scope }) =>
        scope.accountId === request.requester.accountId && scope.ownerSigningPublicKey === ownerKey) ? ownerKey : undefined;
    if (!signingKey || !await verifyBrokerOwnerSignatureV1(signingKey, signature, createBrokerPressSigningInputV1(request))) {
        return signerUnavailable();
    }
    if (!hasValidBrokerPressTime(request, input.verificationTime ?? Date.now(), settings)) return brokerUnavailable();
    if (!input.allowWithdrawn && entries.some(entry => entry.withdrawn)) return withdrawn();
    if (readOAuthMode && entries.some(entry => !matchesCredentialMode(readOAuthMode, entry.scope, entry.oauth_completed === true))) {
        return brokerUnavailable();
    }
    return { ok: true as const, entries, digests, digest };
}

type ReadOAuthMode = (scope: Pick<BrokerEntryHeaderV1, 'ref' | 'authenticationModeId'>) => boolean;

function matchesCredentialMode(readOAuth: ReadOAuthMode, scope: Parameters<ReadOAuthMode>[0], hasCompletion: boolean) {
    return readOAuth(scope) === hasCompletion;
}

export function registerPrivateBrokerJobRoutes(
    app: FastifyInstance, store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>, settings: BrokerJobSettings,
) {
    const outbound = createOutboundFetch({
        policy: { address: { kind: 'publicOnly' }, allowedPorts: 'any', allowLoopbackHttp: false },
        streamBody: true,
        fetchAtBoundary: settings.fetchProvider,
        resolveAddresses: settings.resolveProviderAddresses,
    });
    app.addHook('onClose', () => outbound.close());
    const closing = new AbortController();
    app.addHook('preClose', done => { closing.abort(); done(); });
    const http = createFetchPluginHttpRuntime(outbound.fetch);
    const materialize = createBrokerEntryRenewal(store, settings, http);
    const { readAction, isOAuth: readOAuthMode, readOAuth, readStream, operatorAppFacts } =
        readHostedBrokerContributions(settings.hostedContributions, settings);
    registerPrivateBrokerOperatorAppFacts(app, operatorAppFacts);
    const entriesOfHomeChanged = registerPrivateBrokerStream(app, store.pool, { ...settings, http, readStream, shutdown: closing });
    const beginOAuth = settings.oauthCallbackUrl && settings.oauthAppCallbackUrl && registerBrokerOAuth(app, store, {
        callbackUrl: settings.oauthCallbackUrl, appCallbackUrl: settings.oauthAppCallbackUrl,
        key: settings.key, previousKeys: settings.previousKeys, http, readContribution: readOAuth,
    });
    const matchesHome = (input: Pick<BrokerPressV1, 'homeId' | 'brokerId'>, request: FastifyRequest) =>
        input.brokerId === settings.brokerId && input.homeId === settings.authenticatedHome(request);

    app.post(BROKER_ENTRIES_PATH_V1, async (request, reply) => {
        const parsed = BrokerEntrySubmissionV1Schema.safeParse(request.body);
        if (!parsed.success || !matchesHome(parsed.data.entry, request)) return reply.code(403).send(brokerUnavailable());
        const { entry, signature, sealedSecret, returnValue } = parsed.data;
        if (!await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, signature, createBrokerEntrySigningInputV1(entry))) {
            return reply.code(403).send(signerUnavailable());
        }
        if (!matchesCredentialMode(readOAuthMode, entry, Boolean(entry.completion))) {
            return reply.code(403).send(brokerUnavailable());
        }
        if (sealedSecret && (!readBrokerEntryWrappingKey(settings, sealedSecret.keyId)
            || computeBrokerSealedSecretDigestV1(sealedSecret) !== entry.sealedSecretDigest)) {
            return reply.code(403).send(brokerUnavailable());
        }
        const entryDigest = computeBrokerEntryDigestV1(entry);
        if (entry.completion) {
            reply.header('Cache-Control', 'no-store');
            const result = sealedSecret
                ? beginOAuth ? await beginOAuth(entry, sealedSecret, entryDigest, createRequestAbortSignal(reply)) : brokerUnavailable()
                : await readBrokerOAuthEntry(store, entryDigest, returnValue ? { scope: entry, returnValue } : undefined,
                    () => entriesOfHomeChanged(entry.homeId));
            return reply.code(result.ok ? 201 : 403).send(result);
        }
        if (!sealedSecret) return reply.code(403).send(brokerUnavailable());
        return await store.enrollEntry(readBrokerEntryHeaderV1(entry), sealedSecret, entryDigest)
            ? reply.code(201).send({ ok: true, entryDigest })
            : reply.code(403).send(brokerUnavailable());
    });

    app.post(BROKER_WITHDRAW_ENTRY_PATH_V1, async (request, reply) => {
        const parsed = SignedBrokerWithdrawalV1Schema.safeParse(request.body);
        if (!parsed.success || !matchesHome(parsed.data.request, request)) return reply.code(403).send(brokerUnavailable());
        const { request: withdrawal, signature } = parsed.data;
        const scope = await store.readWithdrawalScope(withdrawal.entryDigest);
        if (!scope || 'savedSecret' in scope.ref || !matchesWithdrawal(scope, withdrawal)) return reply.code(403).send(brokerUnavailable());
        if (!await verifyBrokerOwnerSignatureV1(scope.ownerSigningPublicKey, signature, createBrokerWithdrawalSigningInputV1(withdrawal))) {
            return reply.code(403).send(signerUnavailable());
        }
        if (!hasValidBrokerPressTime(withdrawal, Date.now(), settings)) return reply.code(403).send(brokerUnavailable());
        if (!await store.withdrawEntry(withdrawal)) return reply.code(409).send(withdrawn());
        await entriesOfHomeChanged(withdrawal.homeId);
        return { ok: true, entryDigest: withdrawal.entryDigest };
    });

    app.post(BROKER_SESSIONS_PATH, createPrivateBrokerSessions(store, settings, http, {
        admit: input => admitBrokerPress({ ...input, readOAuthMode }),
        readPressDigest: readBrokerSignedPressDigest,
        closing: closing.signal,
    }));
    app.post(BROKER_JOBS_PATH_V1, async (request, reply) => {
        const parsed = BrokerJobV1Schema.safeParse(request.body);
        if (!parsed.success) return reply.code(403).send(brokerUnavailable());
        const payload = parsed.data;
        const { input, press: { request: scope } } = payload;
        if (!matchesHome(scope, request)) return reply.code(403).send(brokerUnavailable());
        const builtIn = settings.runBuiltInPress?.(payload, request, reply, outbound.fetch);
        if (builtIn) return await builtIn;
        const selection = await readAction(scope.actionId);
        if (!selection) return reply.code(403).send(brokerUnavailable());
        const { operation, plugin } = selection;
        let run;
        try {
            run = operation.prepare(input);
        } catch {
            return reply.code(403).send(brokerUnavailable());
        }
        if (!run) return reply.code(403).send(brokerUnavailable());
        const admitted = await admitBrokerPress({
            job: payload, store, settings, authenticatedHome: settings.authenticatedHome(request), operation, readOAuthMode,
        });
        if (!admitted.ok) return reply.code(403).send(admitted);
        const { entries, digests, digest } = admitted;
        const { operationId, requester } = scope;
        if (entries.some(({ scope, envelope }) => !envelope || !('service' in scope.ref) || scope.ref.service.pluginId !== plugin.pluginId
            || !Object.hasOwn(operation.authenticationModeIds, scope.ref.service.localId)
            || !operation.authenticationModeIds[scope.ref.service.localId]?.includes(scope.authenticationModeId))) {
            return reply.code(403).send(brokerUnavailable());
        }
        const signal = createRequestAbortSignal(reply);
        const invoke = async (rows: readonly BrokerPinnedEntryRow[]) => {
            const credentials = [];
            try {
                for (const row of rows) {
                    const { ref, authenticationModeId } = row.scope;
                    if (!('service' in ref)) return brokerUnavailable();
                    const lifecycle = plugin.readCredentialLifecycle(ref.service.localId, authenticationModeId);
                    if (!lifecycle) return brokerUnavailable();
                    const grant = await materialize(row, lifecycle, operationId, signal);
                    if (!grant.ok) return grant;
                    credentials.push({ ...grant, entryDigest: row.pinned_digest, installation: row.installation ?? null });
                }
            } catch (error) {
                return isPluginError(error) && error.code !== 'outcome_unknown' ? brokerFailure(error.code) : brokerUnavailable();
            }
            if (signal.aborted) return brokerUnavailable();
            try {
                return { ok: true as const, result: await run({ credentials, requester, http, signal, operationId }) };
            } catch (error) {
                if (!isPluginError(error) || error.code === 'outcome_unknown') return brokerUncertain();
                return brokerFailure(error.code);
            }
        };
        if (operation.effect === 'read') {
            const result = await invoke(entries);
            const success = BrokerJobSuccessV1Schema.safeParse(result);
            if (success.success) return success.data;
            const refusal = ActionExecuteFailureSchema.safeParse(result);
            return reply.code(409).send(refusal.success ? refusal.data : brokerUncertain());
        }
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest, success: BrokerJobSuccessV1Schema, signal,
            consume: () => store.consumeEntries(digests, operationId, digest),
            readOutcome: () => store.readOutcome(operationId), preInvocationFailure: brokerUnavailable, run: invoke,
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    });

    return entriesOfHomeChanged;
}

function matchesWithdrawal(scope: BrokerEntryHeaderV1, input: BrokerWithdrawalV1): boolean {
    return scope.brokerId === input.brokerId && scope.homeId === input.homeId && scope.accountId === input.accountId
        && scope.entryId === input.entryId && scope.entryVersion === input.entryVersion;
}
