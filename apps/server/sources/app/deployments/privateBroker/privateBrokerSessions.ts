import { z } from 'zod/mini';
import type { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { AGENT_MODELS_LIST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AgentsModelsListInputSchema } from '@happier-dev/protocol/actions/specs/agentCatalog';
import { type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { buildQualifiedPluginContributionKey, PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { SessionSpawnNewHomeActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { PluginError } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime';
import type { AgentSessionSelectionV1 } from '@happier-dev/protocol/runtime';
import type { AgentSessionOpenRequest, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { activateHomeCloudAgent } from '@/app/session/cloud/homeCloudAgentCatalog';
import { buildHomeCloudLaunchMetadata } from '@/app/session/cloud/createHomeCloudSessionBirth';
import { readHomeCloudStartSelection } from '@/app/session/cloud/prepareAdmittedHomeCloudRuntime';
import { readCloudModelInventory, requireHomeCloudModelProbe } from '@/app/session/cloud/readHomeCloudAgentModels';
import { projectHomeCloudRuntimeConfiguration } from '@/app/session/cloud/projectHomeCloudOpenConfiguration';

import type { BrokerEntryRow } from './privateBrokerStore';
import { BROKER_BINARY_CONTENT_TYPE, readBrokerBinaryBody } from './privateBrokerBinaryBody';
import { readPrivateBrokerSessionPictures } from './readPrivateBrokerSessionPictures';
import { openBrokerNdjson } from './privateBrokerNdjson';
import type { createBrokerEntryRenewal } from './privateBrokerEntryRenewal';
import { createPrivateBrokerCloudSend } from './privateBrokerCloudSend';
import { bindPrivateBrokerCloudInvocation, openPrivateBrokerCloudRuntime, reportBrokerCloudCleanupFailure } from './openPrivateBrokerCloudRuntime';
import { privateBrokerSessionDiagnosticSchema, privateBrokerSessionEventSchema, privateBrokerSessionReadingSchema, privateBrokerSessionRequestSchema, privateBrokerSessionSendAcceptedSchema } from './privateBrokerSessionContract';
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
    }),
});
type StartRecord = z.output<typeof startRecord>['result'];
type Opened = Awaited<ReturnType<typeof openPrivateBrokerCloudRuntime>>;
type JobSettings = Parameters<typeof registerPrivateBrokerJobRoutes>[2];
type BrokerStore = Parameters<typeof registerPrivateBrokerJobRoutes>[1];

function failure(error: unknown) {
    return isPluginError(error) && error.code !== 'outcome_unknown' ? brokerFailure(error.code) : brokerUncertain();
}

export function createPrivateBrokerSessions(
    store: BrokerStore, settings: JobSettings, http: Parameters<typeof createBrokerEntryRenewal>[2],
    materialize: ReturnType<typeof createBrokerEntryRenewal>,
    { admit, readPressDigest, closing }: { admit: typeof admitBrokerPress; readPressDigest: typeof readBrokerSignedPressDigest; closing: AbortSignal },
) {
    type Connection = Pick<StartRecord, 'homeId' | 'sessionId'> & {
        opened: Opened;
        configuration: NonNullable<AgentSessionOpenRequest['configuration']>;
        signal: AbortSignal;
        close(): void;
        readProviderSessionId(): string | undefined;
    };
    const open = new Map<string, Connection>();
    const handlers = new Map<string, Promise<void>>();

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
            configuration: AgentSessionOpenRequest['configuration'];
        },
        row: Parameters<typeof openPrivateBrokerCloudRuntime>[0]['row'],
        suppliedAgent?: Parameters<typeof openPrivateBrokerCloudRuntime>[0]['agent'],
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
                if (parsed.success) stream.write(parsed.data);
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
            if (event.kind === 'input-rejected') outcome.resolve(brokerFailure(event.diagnostic.code));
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
            return result.status === 'admitted' ? brokerUncertain() : brokerFailure(result.diagnostic.code);
        }, signal, operationId, row, pictures.readVerifiedImage).then(outcome.resolve, error => outcome.resolve(failure(error)));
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

    async function press(job: BrokerJobV1, actionId: typeof SESSION_SPAWN_NEW_ACTION_ID_V1 | typeof SESSION_MESSAGE_SEND_ACTION_ID_V1, homeId: string) {
        return await admit({ job, store, settings, authenticatedHome: homeId, operation: { actionId, allowsSessionRequester: true } });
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
        if (input.kind === 'models') {
            const { job } = input;
            const admitted = await admit({ job, store, settings, authenticatedHome: homeId,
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
        if (input.kind === 'start') {
            const job = input.job;
            const { request: proof } = job.press;
            const admitted = await press(job, SESSION_SPAWN_NEW_ACTION_ID_V1, homeId);
            if (!admitted.ok) {
                refuse(admitted);
                return reply;
            }
            const original = SessionSpawnNewHomeActionInputV2Schema.safeParse(job.input);
            const sessionId = proof.requester.sessionId;
            const prompt = original.success ? original.data.initialInput?.text : undefined;
            const pictureIds = original.success ? original.data.homePictureUploadIds : undefined;
            if (!original.success || !sessionId || (!prompt && !pictureIds?.length) || admitted.entries.length !== 1) {
                refuse();
                return reply;
            }
            const selection = readHomeCloudStartSelection(original.data);
            if (!selection) {
                refuse();
                return reply;
            }
            const { operationId } = proof;
            await handlers.get(operationId);
            const stream = openBrokerNdjson(reply, closing);
            if (stream.signal.aborted) return reply;
            const row = admitted.entries[0]!;
            let connectedHere = false;
            const task = runConsumedPrivateBrokerOperation({
                store, operationId, digest: admitted.digest, signal: stream.signal, success: startRecord,
                preInvocationFailure: brokerUnavailable,
                consume: () => store.consumeEntries(admitted.digests, operationId, admitted.digest),
                readOutcome: () => store.readOutcome(operationId),
                async run(rows) {
                    const pictures = await readPrivateBrokerSessionPictures(pictureIds, body, selection.identity);
                    if (!pictures.ok) return pictures;
                    const agent = await activateHomeCloudAgent(selection.identity, stream.signal, reportBrokerCloudCleanupFailure);
                    if (!agent) return brokerUnavailable();
                    const descriptor = agent.resolveCloudSource(selection.selection.launch)?.descriptor;
                    const entry = rows[0]!;
                    let binding;
                    try { binding = agent.resolveCredentialBinding(selection.connectedServices); }
                    catch (error) {
                        await agent.dispose().catch(reportBrokerCloudCleanupFailure);
                        return failure(error);
                    }
                    if (!descriptor || entry.scope.destination !== null || !('service' in entry.scope.ref) || !sameQualifiedConnectedAccountRef(binding.account, entry.scope.ref)) {
                        await agent.dispose().catch(reportBrokerCloudCleanupFailure);
                        return brokerUnavailable();
                    }
                    const { modelRef: _modelRef, ...configuration } = projectHomeCloudRuntimeConfiguration(
                        buildHomeCloudLaunchMetadata(original.data, descriptor), selection.identity, agent.capabilities.cloudModels === true,
                    );
                    const record = { kind: 'cloud-session' as const, homeId, sessionId, accountId: proof.requester.accountId,
                        entryDigest: entry.pinned_digest, descriptor, identity: selection.identity, configuration };
                    const providerSessionId = selection.selection.launch.kind === 'resume' ? selection.selection.launch.providerSessionId : undefined;
                    const connection = await openConnection(operationId, stream, { ...record, providerSessionId }, entry, agent);
                    connectedHere = true;
                    const accepted = await send(connection, operationId, prompt ?? '', input.inputId, input.turnId, pictures);
                    if (!accepted.ok) return accepted;
                    const retainedId = connection.readProviderSessionId();
                    if (!retainedId) return brokerUncertain();
                    return { ok: true, result: { ...record, providerSessionId: retainedId } };
                },
            }).then(async outcome => {
                if (outcome.ok && !open.has(operationId)) {
                    await openConnection(operationId, stream, outcome.result, row);
                    connectedHere = true;
                }
                stream.write(outcome.ok ? { ok: true, result: 'admitted' } : outcome);
                if (!outcome.ok || !connectedHere) stream.finish();
            }).catch(error => { stream.write(failure(error)); stream.finish(); }).finally(() => {
                if (handlers.get(operationId) === task) handlers.delete(operationId);
            });
            handlers.set(operationId, task);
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
        await handlers.get(startOperationId);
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
