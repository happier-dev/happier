import { z } from 'zod/mini';
import type { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { AGENT_MODELS_LIST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AgentsModelsListInputSchema } from '@happier-dev/protocol/actions/specs/agentCatalog';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { buildQualifiedPluginContributionKey, PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { projectPresentSessionSpawnFirstInputCreationTagV1, SessionSpawnNewHomeActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { PluginError } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime';
import type { AgentSessionSelectionV1 } from '@happier-dev/protocol/runtime';
import type { AgentSessionOpenRequest, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { activateHomeCloudAgent } from '@/app/session/cloud/homeCloudAgentCatalog';
import { buildHomeCloudLaunchMetadata, readHomeCloudLaunchToolPolicy } from '@/app/session/cloud/createHomeCloudSessionBirth';
import { readHomeCloudStartSelection } from '@/app/session/cloud/prepareAdmittedHomeCloudRuntime';
import { readCloudModelInventory, requireHomeCloudModelProbe } from '@/app/session/cloud/readHomeCloudAgentModels';
import { projectHomeCloudRuntimeConfiguration } from '@/app/session/cloud/projectHomeCloudOpenConfiguration';

import type { BrokerCloudStartScope, BrokerEntryRow, BrokerPinnedEntryRow } from './privateBrokerStore';
import { BROKER_BINARY_CONTENT_TYPE, readBrokerBinaryBody } from './privateBrokerBinaryBody';
import { readPrivateBrokerSessionPictures } from './readPrivateBrokerSessionPictures';
import { openBrokerNdjson } from './privateBrokerNdjson';
import type { createBrokerEntryRenewal } from './privateBrokerEntryRenewal';
import { createPrivateBrokerCloudSend } from './privateBrokerCloudSend';
import { bindPrivateBrokerCloudInvocation, openPrivateBrokerCloudRuntime, reportBrokerCloudCleanupFailure } from './openPrivateBrokerCloudRuntime';
import {
    privateBrokerSessionDiagnosticSchema, privateBrokerSessionEventSchema, privateBrokerSessionReadingSchema,
    privateBrokerSessionRequestSchema, privateBrokerSessionSendAcceptedSchema, privateBrokerStartRetryAdmissionSchema,
    privateBrokerStartedTurnSchema, type privateBrokerSessionAcceptedSchema,
} from './privateBrokerSessionContract';
import { admitPrivateBrokerApiKeyPermission, readPrivateBrokerApiKeyPressDetails } from './privateBrokerPermissions';
import type { admitBrokerPress, readBrokerSignedPressDigest, registerPrivateBrokerJobRoutes } from './privateBrokerJobs';
import { brokerFailure, brokerUnavailable, brokerUncertain, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

const startRecord = z.strictObject({
    ok: z.literal(true),
    result: z.strictObject({
        kind: z.literal('cloud-session'),
        homeId: z.string(), sessionId: z.string(), accountId: z.string(), entryDigest: z.string(),
        identity: z.custom<PluginContributionIdentityV1>(value => PluginContributionIdentityV1Schema.safeParse(value).success),
        descriptor: RuntimeDescriptorV1Schema,
        providerSessionId: z.string(), configuration: AgentSessionConfigurationSnapshotV1Schema,
        firstTurn: z.optional(z.omit(privateBrokerStartedTurnSchema, { providerSessionId: true })),
    }),
});
type StartRecord = z.output<typeof startRecord>['result'];
type ConnectionConfiguration = NonNullable<AgentSessionOpenRequest['configuration']>;
type Opened = Awaited<ReturnType<typeof openPrivateBrokerCloudRuntime>>;
type JobSettings = Parameters<typeof registerPrivateBrokerJobRoutes>[2];
type BrokerStore = Parameters<typeof registerPrivateBrokerJobRoutes>[1];
type SessionEvent = z.output<typeof privateBrokerSessionEventSchema>;
type SessionRequest = z.output<typeof privateBrokerSessionRequestSchema>;

const retryAdmitted = (job: BrokerJobV1) => ({ kind: 'cloud-session-start-admitted', job } as const);
const sessionAdmitted = { ok: true, result: 'admitted' } satisfies z.output<typeof privateBrokerSessionAcceptedSchema>;

function readStartInput(job: BrokerJobV1) {
    const { entries, operationId, requester: { sessionId } } = job.press.request;
    const original = SessionSpawnNewHomeActionInputV2Schema.safeParse(job.input);
    if (!original.success || !sessionId || entries.length !== 1) return undefined;
    const { brokerRetryOf: retry, initialInput, homePictureUploadIds: pictureIds } = original.data;
    const prompt = initialInput?.text;
    if (!prompt && !pictureIds?.length) return undefined;
    if (retry && (retry.sessionId !== sessionId || retry.operationId === operationId || !z.uuid().safeParse(retry.operationId).success)) return undefined;
    const selection = readHomeCloudStartSelection(original.data);
    if (!selection) return undefined;
    const { agentTarget, connectedServices, configuration } = original.data;
    const { allowedTools, unlistedTools } = readHomeCloudLaunchToolPolicy(original.data);
    const launchDigest = computeCanonicalDomainSeparatedDigest('happier:broker:cloud-start-launch:v1', [
        createCanonicalJsonSigningInput({
            agentTarget,
            connectedServices: connectedServices?.bindingsByServiceId ?? {},
            providerEnvironment: configuration?.providerEnvironment ?? {},
            providerSessionResume: configuration?.providerSessionResume ?? {},
            allowedTools: allowedTools ?? [],
            unlistedTools: unlistedTools ?? null,
        }),
    ]);
    return { original: original.data, sessionId, entryDigest: entries[0]!.entryDigest, launchDigest, retry, selection, prompt, pictureIds };
}

function startRefused(result: ReturnType<typeof brokerFailure>) {
    return { ...result, effectAttempted: false };
}

function failure(error: unknown, starting = false) {
    if (!isPluginError(error) || error.code === 'outcome_unknown') return brokerUncertain();
    const result = brokerFailure(error.code);
    return starting && 'effectAttempted' in error.data && error.data.effectAttempted === false ? startRefused(result) : result;
}

export function createPrivateBrokerSessions(
    store: BrokerStore, settings: JobSettings, http: Parameters<typeof createBrokerEntryRenewal>[2],
    materialize: ReturnType<typeof createBrokerEntryRenewal>,
    { admit, readPressDigest, closing }: { admit: typeof admitBrokerPress; readPressDigest: typeof readBrokerSignedPressDigest; closing: AbortSignal },
) {
    type Connection = Pick<StartRecord, 'homeId' | 'sessionId'> & {
        opened: Opened;
        configuration: ConnectionConfiguration;
        signal: AbortSignal;
        close(): void;
        readProviderSessionId(): string | undefined;
    };
    const open = new Map<string, Connection>();
    type StartHandler = { consumedDigest?: string; done: Promise<void> };
    const handlers = new Map<string, StartHandler>();

    const cloudSend = createPrivateBrokerCloudSend(store, press, readPressDigest, readStartRecord);

    async function readStartRecord(operationId: string, sessionId: string, homeId: string) {
        const outcome = await store.readOutcome(operationId);
        const parsed = startRecord.safeParse(outcome?.result);
        if (!parsed.success) return undefined;
        const record = parsed.data.result;
        return record.sessionId === sessionId && record.homeId === homeId ? record : undefined;
    }

    async function readStart(operationId: string, sessionId: string, homeId: string) {
        const record = await readStartRecord(operationId, sessionId, homeId);
        if (!record) return brokerUnavailable();
        const [row] = await store.readEntries([record.entryDigest]);
        if (!row) return brokerUnavailable();
        if (row.withdrawn) return brokerFailure('broker_credential_withdrawn');
        return { ok: true as const, record, row };
    }

    async function openConnection(
        operationId: string, stream: ReturnType<typeof openBrokerNdjson>,
        record: Omit<StartRecord, 'providerSessionId' | 'configuration'> & {
            providerSessionId?: string;
            configuration: ConnectionConfiguration;
        },
        row: Parameters<typeof openPrivateBrokerCloudRuntime>[0]['row'],
        suppliedAgent?: Parameters<typeof openPrivateBrokerCloudRuntime>[0]['agent'],
        writeEvent: (event: SessionEvent) => void = stream.write,
    ) {
        const agent = suppliedAgent ?? await activateHomeCloudAgent(record.identity, stream.signal, reportBrokerCloudCleanupFailure);
        if (!agent) throw new Error('Cloud Session is unavailable on the Broker');
        const { ref } = row.scope;
        if (!('service' in ref)) {
            await agent.dispose().catch(reportBrokerCloudCleanupFailure);
            throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
        }
        const options = { sessionId: record.sessionId, cwd: '', sessionDirectoryKind: 'managed' as const,
            configuration: record.configuration, runtimeDescriptorV1: record.descriptor,
            connectedAccounts: [{ purpose: agent.cloudPurpose.purpose, account: ref }] };
        const request = record.providerSessionId
            ? { ...options, kind: 'resume' as const, providerSessionId: record.providerSessionId }
            : { ...options, kind: 'create' as const };
        const opened = await openPrivateBrokerCloudRuntime({
            agent, request, signal: stream.signal, accountId: record.accountId, operationId, row, materialize,
            http: {
                ...http,
                async requestStream(input, options) {
                    const response = await http.requestStream(input, options);
                    return { ...response, chunks: stream.pace(response.chunks, options?.signal ?? stream.signal) };
                },
            },
        });
        if (stream.signal.aborted) {
            await opened.close();
            stream.signal.throwIfAborted();
        }
        let providerSessionId = record.providerSessionId;
        open.get(operationId)?.close();
        const connection: Connection = {
            homeId: record.homeId, sessionId: record.sessionId, opened, signal: stream.signal, close: stream.abort,
            readProviderSessionId: () => providerSessionId, configuration: record.configuration,
        };
        open.set(operationId, connection);
        const { cloudTranscriptReadingIntervalMs: intervalMs, cloudTranscriptReadingSpacingMs: spacingMs } = opened.runtime;
        if (intervalMs !== undefined) stream.write({ reading: { intervalMs, spacingMs } } satisfies z.output<typeof privateBrokerSessionReadingSchema>);
        const subscription = opened.runtime.watch(event => {
            if (event.kind === 'provider-session-id') providerSessionId = event.providerSessionId;
            try {
                const parsed = privateBrokerSessionEventSchema.safeParse({ event: opened.protect(event) });
                if (parsed.success) writeEvent(parsed.data);
                else stream.abort();
            } catch {
                stream.abort();
            }
        });
        stream.signal.addEventListener('abort', () => {
            if (open.get(operationId) === connection) open.delete(operationId);
            subscription.dispose();
            void opened.close().catch(reportBrokerCloudCleanupFailure);
        }, { once: true });
        return connection;
    }

    async function send(
        { opened, signal, configuration }: Connection, operationId: string,
        prompt: string, inputId: string, turnId: string,
        pictures: Extract<Awaited<ReturnType<typeof readPrivateBrokerSessionPictures>>, { ok: true }>,
        row?: BrokerEntryRow,
        sessionSelection?: AgentSessionSelectionV1,
        starting = false,
    ) {
        const outcome = Promise.withResolvers<z.output<typeof privateBrokerSessionSendAcceptedSchema> | ReturnType<typeof brokerFailure>>();
        const input: AgentSessionSendRequest = { inputIds: [inputId], input: {
            text: prompt, ...(pictures.structuredInput ? { structuredInput: pictures.structuredInput } : {}),
        }, delivery: { kind: 'newTurn', turnId } };
        const subscribe = opened.runtime.watch(event => {
            if (!('inputIds' in event) || !event.inputIds.includes(inputId)) return;
            if (event.kind === 'input-accepted') queueMicrotask(() => {
                // The runtime can publish the accepted mode with the input custody event.
                const accepted = { ok: true, result: 'admitted' } as const;
                try {
                    const modeObservation = sessionSelection ? opened.protect(opened.modesSource.read()) : undefined;
                    const observation = privateBrokerSessionSendAcceptedSchema.safeParse({ ...accepted, modeObservation });
                    outcome.resolve(observation.success ? observation.data : accepted);
                } catch {
                    outcome.resolve(accepted);
                }
            });
            if (event.kind === 'input-rejected') {
                const rejected = brokerFailure(event.diagnostic.code);
                outcome.resolve(starting ? startRefused(rejected) : rejected);
            }
            if (starting && event.kind === 'input-custody-unknown') outcome.resolve(brokerUncertain());
        });
        const lost = () => outcome.resolve(brokerUncertain());
        signal.addEventListener('abort', lost, { once: true });
        void opened.run(async () => {
            if (sessionSelection) {
                const update = await opened.runtime.updateConfiguration?.({ ...configuration, ...sessionSelection }, { signal });
                if (!update || 'diagnostic' in update) {
                    const diagnostic = privateBrokerSessionDiagnosticSchema.parse(opened.protect(
                        update?.diagnostic ?? { code: 'unsupported_operation', severity: 'error' },
                    ));
                    return { ...brokerFailure(diagnostic.code), effectAttempted: false, details: { diagnostic } };
                }
            }
            const result = await opened.runtime.send(input, { signal });
            if (result.status === 'admitted') return brokerUncertain();
            const rejected = brokerFailure(result.diagnostic.code);
            return starting ? startRefused(rejected) : rejected;
        }, signal, operationId, row, pictures.readVerifiedImage).then(outcome.resolve, error => outcome.resolve(failure(error, starting)));
        try { return await outcome.promise; }
        finally {
            signal.removeEventListener('abort', lost);
            subscribe.dispose();
        }
    }

    async function stop({ opened, signal }: Connection, turnId: string) {
        const result = await opened.run(() => opened.runtime.cancel?.({ turnId, reason: 'user' }, { signal }));
        return { ok: true, result: result ?? { status: 'unsupported' } };
    }

    async function press(
        job: BrokerJobV1, actionId: typeof SESSION_SPAWN_NEW_ACTION_ID_V1 | typeof SESSION_MESSAGE_SEND_ACTION_ID_V1,
        homeId: string, verificationTime?: number,
    ) {
        return await admit({ job, store, settings, authenticatedHome: homeId, verificationTime, operation: { actionId, allowsSessionRequester: true } });
    }

    async function verifyExpiredStart(job: BrokerJobV1, previousOperationId: string, scope: BrokerCloudStartScope) {
        const { operationId, issuedAt, expiresAt, requester } = job.press.request;
        if (operationId !== previousOperationId || expiresAt > Date.now() || requester.accountId !== scope.accountId) return undefined;
        const previous = readStartInput(job);
        if (!previous || previous.sessionId !== scope.sessionId || previous.entryDigest !== scope.entryDigest
            || previous.launchDigest !== scope.launchDigest) return undefined;
        const creationTag = previous.retry ? undefined : projectPresentSessionSpawnFirstInputCreationTagV1(job.input, '');
        const localId = previous.retry?.localId ?? (creationTag ? buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: creationTag }) : undefined);
        if (localId !== scope.localId) return undefined;
        const verified = await press(job, SESSION_SPAWN_NEW_ACTION_ID_V1, scope.homeId, issuedAt);
        return verified.ok ? { digest: verified.digest, result: startRefused(brokerUnavailable()) } : undefined;
    }

    async function admitStartRetry({ job, previousJob }: Extract<SessionRequest, { kind: 'admit-start-retry' }>, homeId: string) {
        const { operationId, requester: { accountId } } = job.press.request;
        const start = readStartInput(job);
        if (!start?.retry || job.press.request.homeId !== homeId || job.press.request.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) {
            return brokerUnavailable();
        }
        const digest = readPressDigest(job);
        if (!digest) return brokerUnavailable();
        const { sessionId, entryDigest, launchDigest, retry } = start;
        const scope = { homeId, accountId, sessionId, entryDigest, launchDigest, localId: retry.localId };

        const previous = await store.readOutcome(operationId);
        if (previous) return previous.digest === digest && previous.cloud_start?.retryOf === retry.operationId ? sessionAdmitted : brokerUnavailable();

        const admitted = await press(job, SESSION_SPAWN_NEW_ACTION_ID_V1, homeId);
        if (!admitted.ok) return admitted;
        const expiredPrevious = previousJob && await verifyExpiredStart(previousJob, retry.operationId, scope);
        const consumed = await store.consumeCloudStartRetry({
            scope, operationId, digest, initialResult: retryAdmitted(job), previousOperationId: retry.operationId, expiredPrevious,
        });
        if (consumed === 'admitted') return sessionAdmitted;
        if (consumed === 'uncertain') return brokerUncertain();
        // Another request may have reserved this exact signed Retry while admission was in flight.
        const replay = await store.readOutcome(operationId);
        return replay?.digest === digest && replay.cloud_start?.retryOf === retry.operationId ? sessionAdmitted : brokerUnavailable();
    }

    async function readStartRetry(previousJob: BrokerJobV1, operationId: string, sessionId: string, homeId: string) {
        const { operationId: signedOperationId, homeId: signedHomeId, requester, actionId } = previousJob.press.request;
        if (signedOperationId !== operationId || signedHomeId !== homeId || requester.sessionId !== sessionId
            || actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) return brokerUnavailable();
        const digest = readPressDigest(previousJob);
        if (!digest) return brokerUnavailable();
        const running = handlers.get(operationId);
        if (running?.consumedDigest === digest) await running.done;
        const previous = await store.readOutcome(operationId);
        if (!previous) return { ok: true, result: null } as const;
        const scope = previous.cloud_start;
        if (previous.digest !== digest || scope?.homeId !== homeId || scope.sessionId !== sessionId
            || scope.accountId !== requester.accountId) return brokerUnavailable();
        function started(operationId: string, record: StartRecord) {
            return { state: 'started', operationId, ...(record.firstTurn
                ? { turn: { ...record.firstTurn, providerSessionId: record.providerSessionId } } : {}) } as const;
        }
        if (!scope.retriedBy) {
            const settled = startRecord.safeParse(previous.result);
            if (settled.success) return { ok: true, result: started(operationId, settled.data.result) } as const;
            // Home can have adopted this Retry just before it stopped, leaving it unclaimed.
            const current = scope.retryOf && privateBrokerStartRetryAdmissionSchema.safeParse(previous.result);
            return { ok: true, result: current && current.success
                ? { state: 'admitted', operationId, job: current.data.job } : null } as const;
        }
        // Only consumeCloudStartRetry writes this link, in the same transaction as the scoped replacement.
        const replacement = await store.readOutcome(scope.retriedBy);
        if (!replacement || replacement.cloud_start?.retryOf !== operationId) return brokerUnavailable();
        const admitted = privateBrokerStartRetryAdmissionSchema.safeParse(replacement.result);
        if (admitted.success) return { ok: true, result: {
            state: 'admitted', operationId: scope.retriedBy, job: admitted.data.job,
        } } as const;
        const failure = ActionExecuteFailureSchema.safeParse(replacement.result);
        if (failure.success && failure.data.effectAttempted === false) {
            return { ok: true, result: { state: 'refused', operationId: scope.retriedBy, failure: failure.data } } as const;
        }
        const settled = startRecord.safeParse(replacement.result);
        return { ok: true, result: settled.success
            ? started(scope.retriedBy, settled.data.result) : { state: 'uncertain', operationId: scope.retriedBy } } as const;
    }

    return async function handle(request: FastifyRequest, reply: FastifyReply) {
        const homeId = settings.authenticatedHome(request);
        const refuse = (result: ReturnType<typeof brokerFailure> = brokerUnavailable()) => reply.code(403).send(result);
        if (!homeId) {
            refuse();
            return reply;
        }
        const body = request.headers['content-type'] === BROKER_BINARY_CONTENT_TYPE
            ? readBrokerBinaryBody(request.body as Readable, createRequestAbortSignal(reply))
            : undefined;
        const parsed = privateBrokerSessionRequestSchema.safeParse(body
            ? await body.readHeader(request.server.initialConfig.bodyLimit!).catch(() => null)
            : request.body);
        if (!parsed.success || body && parsed.data.kind !== 'start' && parsed.data.kind !== 'send') {
            refuse();
            return reply;
        }
        const input = parsed.data;
        if (input.kind === 'models-api-key-hint') {
            const hint = input.apiKeyHint;
            const original = AgentsModelsListInputSchema.safeParse(hint.input);
            const selection = original.success ? original.data.homeCloud : undefined;
            if (hint.homeId !== homeId || hint.actionId !== AGENT_MODELS_LIST_ACTION_ID_V1 || !selection) {
                refuse();
                return reply;
            }
            const signal = createRequestAbortSignal(reply);
            const agent = await activateHomeCloudAgent(selection.agentTarget.identity, signal, reportBrokerCloudCleanupFailure);
            if (!agent) {
                refuse();
                return reply;
            }
            try {
                requireHomeCloudModelProbe(agent);
                const { account } = agent.resolveCredentialBinding(selection.connectedServices);
                const details = await readPrivateBrokerApiKeyPressDetails(store, settings, hint,
                    row => 'service' in row.scope.ref && sameQualifiedConnectedAccountRef(account, row.scope.ref));
                reply.header('Cache-Control', 'no-store').send({ ok: true, hosted: true, details });
            } catch (error) {
                refuse(failure(error));
            } finally {
                await agent.dispose().catch(reportBrokerCloudCleanupFailure);
            }
            return reply;
        }
        if (input.kind === 'models') {
            const apiKeyPress = 'apiKeyPress' in input ? input.apiKeyPress : undefined;
            const admittedPermission = apiKeyPress ? await admitPrivateBrokerApiKeyPermission(store, apiKeyPress, settings, homeId) : undefined;
            if (admittedPermission && !admittedPermission.ok) {
                refuse(admittedPermission);
                return reply;
            }
            const job: BrokerJobV1 = 'apiKeyPress' in input ? {
                press: { request: input.apiKeyPress.request, signature: input.apiKeyPress.signature }, input: input.input,
            } : input.job;
            const admitted = await admit({ job, store, settings, authenticatedHome: homeId, admittedPermission,
                operation: { actionId: AGENT_MODELS_LIST_ACTION_ID_V1 } });
            if (!admitted.ok) {
                refuse(admitted);
                return reply;
            }
            const original = AgentsModelsListInputSchema.safeParse(job.input);
            const selection = original.success ? original.data.homeCloud : undefined;
            const [row] = admitted.entries;
            if (!selection || !original.success || admitted.entries.length !== 1 || !row || row.scope.destination !== null) {
                refuse();
                return reply;
            }
            const signal = createRequestAbortSignal(reply);
            const identity = selection.agentTarget.identity;
            const agent = await activateHomeCloudAgent(identity, signal, reportBrokerCloudCleanupFailure);
            if (!agent) {
                refuse();
                return reply;
            }
            try {
                const probe = requireHomeCloudModelProbe(agent);
                const { account } = agent.resolveCredentialBinding(selection.connectedServices);
                if (!('service' in row.scope.ref) || !sameQualifiedConnectedAccountRef(account, row.scope.ref)) {
                    refuse();
                    return reply;
                }
                const { operationId, requester: { accountId } } = job.press.request;
                const invocation = bindPrivateBrokerCloudInvocation({ agent, row, signal, http, materialize, operationId, accountId });
                const result = await invocation.run(() => readCloudModelInventory(
                    probe, invocation.services, buildQualifiedPluginContributionKey(identity), signal, original.data.limit,
                ));
                reply.send({ ok: true, result });
            } catch (error) {
                refuse(failure(error));
            } finally {
                await agent.dispose().catch(reportBrokerCloudCleanupFailure);
            }
            return reply;
        }
        if (input.kind === 'read' && input.startRetry) {
            const result = await readStartRetry(input.startRetry.previousJob, input.startOperationId, input.sessionId, homeId);
            if (result.ok) reply.header('cache-control', 'no-store').send(result);
            else refuse(result);
            return reply;
        }
        if (input.kind === 'admit-start-retry') {
            const result = await admitStartRetry(input, homeId);
            if (result.ok) reply.send(result);
            else refuse(result);
            return reply;
        }
        if (input.kind === 'start') {
            const { job } = input;
            const { request: proof } = job.press;
            const start = readStartInput(job);
            if (!start) {
                refuse();
                return reply;
            }
            const { original, sessionId, entryDigest, launchDigest, retry, selection, prompt, pictureIds } = start;
            const { operationId, requester: { accountId } } = proof;
            const scope = { homeId, accountId, sessionId, entryDigest, launchDigest, localId: input.inputId };

            const admitted = retry ? undefined : await press(job, SESSION_SPAWN_NEW_ACTION_ID_V1, homeId);
            if (admitted && !admitted.ok) {
                refuse(admitted);
                return reply;
            }
            const digest = admitted?.digest ?? readPressDigest(job);
            if (!digest || retry && (retry.localId !== input.inputId || proof.homeId !== homeId || proof.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1)) {
                refuse();
                return reply;
            }
            const running = handlers.get(operationId);
            if (running) await running.done;
            const stream = openBrokerNdjson(reply, closing);
            if (stream.signal.aborted) return reply;
            let connectedHere = false;
            let rejectedEvent: SessionEvent | undefined;
            const task = runConsumedPrivateBrokerOperation({
                store, operationId, digest, signal: stream.signal, success: startRecord,
                preInvocationFailure: brokerUnavailable,
                async consume() {
                    if (!retry) return await store.consumeEntries([entryDigest], operationId, digest, { cloudStart: scope });
                    return await store.claimAdmittedOperation(operationId, digest, retryAdmitted(job));
                },
                readOutcome: () => store.readOutcome(operationId),
                async run(consumed) {
                    handler.consumedDigest = digest;
                    let entry: BrokerPinnedEntryRow;
                    if ('resource_id' in consumed) {
                        const [current] = await store.readEntries([entryDigest]);
                        if (!current || current.withdrawn || current.resource_id !== consumed.resource_id) {
                            return startRefused(brokerFailure('broker_credential_withdrawn'));
                        }
                        entry = current;
                    } else {
                        entry = consumed[0]!;
                    }
                    const pictures = await readPrivateBrokerSessionPictures(pictureIds, body, selection.identity);
                    if (!pictures.ok) return startRefused(pictures);
                    const agent = await activateHomeCloudAgent(selection.identity, stream.signal, reportBrokerCloudCleanupFailure);
                    if (!agent) return startRefused(brokerUnavailable());
                    const descriptor = agent.resolveCloudSource(selection.selection.launch)?.descriptor;
                    let binding;
                    try { binding = agent.resolveCredentialBinding(selection.connectedServices); }
                    catch (error) {
                        await agent.dispose().catch(reportBrokerCloudCleanupFailure);
                        return startRefused(failure(error));
                    }
                    if (!descriptor || entry.scope.destination !== null || !('service' in entry.scope.ref) || !sameQualifiedConnectedAccountRef(binding.account, entry.scope.ref)) {
                        await agent.dispose().catch(reportBrokerCloudCleanupFailure);
                        return startRefused(brokerUnavailable());
                    }
                    const { modelRef: _modelRef, ...configuration } = projectHomeCloudRuntimeConfiguration(
                        buildHomeCloudLaunchMetadata(original, descriptor), selection.identity, agent.capabilities.cloudModels === true,
                    );
                    const record = { kind: 'cloud-session' as const, homeId, sessionId, accountId: proof.requester.accountId,
                        entryDigest: entry.pinned_digest, descriptor, identity: selection.identity, configuration };
                    const providerSessionId = selection.selection.launch.kind === 'resume' ? selection.selection.launch.providerSessionId : undefined;
                    let firstTurn: StartRecord['firstTurn'];
                    const connection = await openConnection(operationId, stream, { ...record, providerSessionId }, entry, agent, event => {
                        const observation = event.event;
                        if (observation.kind === 'turn-start' && observation.turnId === input.turnId && observation.agentTurnId) {
                            firstTurn = { turnId: observation.turnId, agentTurnId: observation.agentTurnId };
                        }
                        // Publish the first-input rejection after settling the operation that enables a Retry.
                        if (rejectedEvent) return;
                        if (event.event.kind === 'input-rejected' && event.event.inputIds.includes(input.inputId)) rejectedEvent = event;
                        else stream.write(event);
                    }).catch(error => failure(error, true));
                    if ('ok' in connection) return connection;
                    connectedHere = true;
                    const accepted = await send(connection, operationId, prompt ?? '', input.inputId, input.turnId, pictures, undefined, undefined, true);
                    if (!accepted.ok) return accepted;
                    const retainedId = connection.readProviderSessionId();
                    if (!retainedId) return brokerUncertain();
                    return { ok: true, result: { ...record, providerSessionId: retainedId, ...(firstTurn ? { firstTurn } : {}) } };
                },
            }).then(async outcome => {
                if (outcome.ok && !open.has(operationId)) {
                    const retained = await readStart(operationId, sessionId, homeId);
                    if (!retained.ok) {
                        stream.write(retained);
                        stream.finish();
                        return;
                    }
                    await openConnection(operationId, stream, retained.record, retained.row);
                    connectedHere = true;
                }
                if (rejectedEvent) stream.write(rejectedEvent);
                stream.write(outcome.ok ? sessionAdmitted : outcome);
                if (!outcome.ok || !connectedHere) stream.finish();
            }).catch(error => { stream.write(failure(error)); stream.finish(); }).finally(() => {
                if (handlers.get(operationId) === handler) handlers.delete(operationId);
            });
            const handler: StartHandler = { done: task };
            handlers.set(operationId, handler);
            return reply;
        }
        const { startOperationId, sessionId } = input;
        if (input.kind === 'stop') {
            // The owned runtime can receive Stop before its Start receipt is written.
            const connection = open.get(startOperationId);
            if (connection) {
                if (connection.homeId !== homeId || connection.sessionId !== sessionId) refuse();
                else reply.send(await stop(connection, input.turnId));
                return reply;
            }
        }
        await handlers.get(startOperationId)?.done;
        if (input.kind === 'admit-send') {
            const result = await cloudSend.admit(input, homeId);
            if (result.ok) reply.send(result);
            else refuse(result);
            return reply;
        }
        if (input.kind === 'send') {
            const connection = open.get(startOperationId);
            reply.send(await cloudSend.dispatch(input, homeId, connection && {
                signal: connection.signal,
                async send(operationId, message, localId, turnId) {
                    const retained = await readStart(startOperationId, sessionId, homeId).catch(brokerUnavailable);
                    if (!retained.ok) return retained;
                    const pictures = await readPrivateBrokerSessionPictures(input.homePictureUploadIds, body, retained.record.identity);
                    if (!pictures.ok) return pictures;
                    return await send(connection, operationId, message, localId, turnId, pictures, retained.row, input.sessionSelection);
                },
            }));
            return reply;
        }
        const retained = await readStart(startOperationId, sessionId, homeId);
        if (!retained.ok) {
            refuse(retained);
            return reply;
        }
        if (input.kind === 'attach') {
            const stream = openBrokerNdjson(reply, closing);
            if (stream.signal.aborted) return reply;
            void openConnection(startOperationId, stream, retained.record, retained.row).then(
                () => stream.write({ ok: true, result: 'admitted' }),
                error => { stream.write(failure(error)); stream.finish(); },
            );
            return reply;
        }
        const connection = open.get(startOperationId);
        if (!connection) {
            refuse();
            return reply;
        }
        if (input.kind === 'take-up') {
            const { opened, signal } = connection!;
            if (!opened.runtime.takeUpCloudTurn) {
                refuse(brokerFailure('unsupported_operation'));
                return reply;
            }
            const runtime = opened.runtime;
            const ended = Promise.withResolvers<void>();
            const retired = () => ended.resolve();
            const subscription = runtime.watch(event => {
                if (event.kind === 'runtime-ended' || ('turnId' in event && event.turnId === input.turn.turnId
                    && (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'))) retired();
            });
            signal.addEventListener('abort', retired, { once: true });
            try {
                await opened.run(async () => {
                    runtime.takeUpCloudTurn!(input.turn);
                    reply.send({ ok: true, result: 'admitted' });
                    if (!signal.aborted) await ended.promise;
                });
            } catch (error) {
                if (!reply.sent) refuse(failure(error));
            } finally {
                subscription.dispose();
                signal.removeEventListener('abort', retired);
            }
        } else if (input.kind === 'stop') {
            reply.send(await stop(connection, input.turnId));
        } else if (input.kind === 'read') {
            const { opened, signal } = connection!;
            const result = await opened.run(async () => opened.protect(await opened.runtime.readCloudTranscript?.({
                after: input.after, retainedTurn: input.retainedTurn, signal,
            })));
            reply.send({ ok: true, result: result ?? { status: 'unsupported', diagnostic: { code: 'unsupported_operation' } } });
        }
        return reply;
    };
}
