import { AsyncLocalStorage } from 'node:async_hooks';
import { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { z } from 'zod/mini';

import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HappierStructuredInputV1Schema } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionModesSnapshot, AgentSessionRuntime, AgentSessionRuntimeEvent, AgentSessionSendResult } from '@happier-dev/plugin-sdk/agents/runtime';

import { BrokerNdjsonProtocolError, BROKER_NDJSON_CONTENT_TYPE, readBrokerNdjson } from '@/app/deployments/privateBroker/privateBrokerNdjson';
import { BROKER_SESSIONS_PATH, privateBrokerCloudTranscriptSchema, privateBrokerSessionAcceptedSchema, privateBrokerSessionConfigurationRefusalSchema, privateBrokerSessionDiagnosticSchema, privateBrokerSessionEventSchema, privateBrokerSessionReadingSchema, privateBrokerSessionSendAcceptedSchema, privateBrokerStartRetryReadSchema, type privateBrokerSessionRequestSchema } from '@/app/deployments/privateBroker/privateBrokerSessionContract';
import { encodeBrokerBinaryHeader } from '@/app/deployments/privateBroker/privateBrokerBinaryBody';
import { openPrivateBrokerResponse, submitPrivateBrokerRequest, submitPrivateBrokerStreamBody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

import type { HomeCloudRequester } from './homeCloudRequester';

type SessionRequest = z.output<typeof privateBrokerSessionRequestSchema>;
export type ReadBrokerPictureBytes = (id: string, signal: AbortSignal) => Promise<Uint8Array | null>;
export const HOME_BROKER_REPLY_STREAM_LOST = 'broker_reply_stream_lost';

function unavailable(code = 'broker_operation_unavailable') {
    return { status: 'unavailable' as const, diagnostic: { code, severity: 'error' as const }, retryable: false };
}

/** Consume the Broker's response with the ordinary Home native Session subscribers. */
export async function openHomeBrokerCloudRuntime(params: Readonly<{
    sessionId: string;
    startOperationId: string;
    starting: boolean;
    signal: AbortSignal;
    readRequester(): Pick<HomeCloudRequester, 'brokerJob' | 'brokerSendAdmission'> | undefined;
    readPictureBytes?(): ReadBrokerPictureBytes | undefined;
    publishModeObservation?(snapshot: AgentSessionModesSnapshot): void;
}>): Promise<AgentSessionRuntime> {
    const { sessionId, startOperationId } = params;
    const target = { sessionId, startOperationId };
    const close = new AbortController();
    const signal = AbortSignal.any([params.signal, close.signal]);
    const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
    let mapInvocation = AsyncLocalStorage.snapshot();
    let sequence = 0;
    let activeRead: Promise<AgentSessionSendResult> | undefined;
    let takingUp: Promise<unknown> | undefined;
    let reading: z.output<typeof privateBrokerSessionReadingSchema>['reading'] | undefined;
    function publish(event: AgentSessionRuntimeEvent) {
        sequence = Math.max(sequence, event.sequence);
        mapInvocation(() => {
            for (const listener of listeners) listener(event);
        });
    }

    function pictureBody(request: SessionRequest, pictures: readonly string[], signal: AbortSignal) {
        const readPictureBytes = params.readPictureBytes?.();
        return NodeReadableStream.from((async function* () {
            yield* encodeBrokerBinaryHeader(request);
            for (const id of pictures) {
                const bytes = await readPictureBytes?.(id, signal);
                // End the body so the Broker settles its signed request with the missing-picture refusal.
                if (!bytes) return;
                yield bytes;
            }
        })());
    }

    async function stream(request: SessionRequest, pictures?: readonly string[], effectSignal?: AbortSignal): Promise<AgentSessionSendResult> {
        const ready = Promise.withResolvers<AgentSessionSendResult>();
        let admitted = false;
        let hasObservationStream = false;
        let firstInput: 'accepted' | 'settled' | undefined;
        let cause: 'connectionLost' | 'protocolError' = 'connectionLost';
        let refusalCode: string | undefined;
        let definitelyNotStarted = false;
        const readFailure = (error: unknown) => {
            if (error instanceof BrokerNdjsonProtocolError) cause = 'protocolError';
        };
        void read(request).catch(readFailure).then(async () => {
            if (request.kind !== 'start' || firstInput === 'settled' || refusalCode || signal.aborted || cause !== 'connectionLost') return;
            // A committed Start can outlive the stream that reported its first turn. Read the
            // exact signed operation and observe its existing turn through an ordinary attach.
            const recovered = await exchange({ kind: 'read', ...target, after: null, startRetry: { previousJob: request.job } },
                privateBrokerStartRetryReadSchema);
            if (!recovered.ok || recovered.result?.state !== 'started' || recovered.result.operationId !== startOperationId
                || recovered.result.turn?.turnId !== request.turnId) return;
            const { providerSessionId, turnId, agentTurnId } = recovered.result.turn;
            await read({ kind: 'attach', ...target }, () => {
                const stamp = () => ({ sessionId, sequence: sequence + 1, emittedAtMs: Date.now() });
                publish({ ...stamp(), kind: 'provider-session-id', providerSessionId });
                if (!firstInput) {
                    publish({ ...stamp(), kind: 'input-accepted', inputIds: [request.inputId], delivery: { kind: 'newTurn', turnId } });
                    firstInput = 'accepted';
                }
                takeUpCloudTurn({ turnId, agentTurnId });
                // A fresh Broker connection has its own sequence. Continue the
                // current Home stream after the recovered custody observations.
                const sequenceOffset = sequence;
                return (event: AgentSessionRuntimeEvent): AgentSessionRuntimeEvent => {
                    const continued = { ...event, sequence: sequenceOffset + event.sequence };
                    // Take-up normally reports a provider-origin turn. The durable
                    // Start ties this exact turn to the original host input.
                    return continued.kind === 'turn-start' && continued.turnId === turnId && continued.agentTurnId === agentTurnId
                        ? { ...continued, startedBy: 'host' } : continued;
                };
            });
        }).catch(readFailure).finally(() => {
            const diagnostic = refusalCode ? { code: refusalCode, severity: 'error' } as const
                : admitted && cause === 'connectionLost' ? { code: HOME_BROKER_REPLY_STREAM_LOST, severity: 'warning' } as const : undefined;
            ready.resolve(unavailable(refusalCode ?? 'broker_operation_outcome_uncertain'));
            if (request.kind === 'start' && !signal.aborted && !firstInput) {
                const inputObservation = {
                    sessionId, sequence: sequence + 1, emittedAtMs: Date.now(), inputIds: [request.inputId],
                } satisfies Pick<Extract<AgentSessionRuntimeEvent, { kind: 'input-rejected' }>, 'sessionId' | 'sequence' | 'emittedAtMs' | 'inputIds'>;
                if (definitelyNotStarted && diagnostic) {
                    // This signed Start is settled. A person's next press creates a new operation.
                    publish({ ...inputObservation, kind: 'input-rejected', diagnostic, retryable: false });
                } else {
                    publish({ ...inputObservation, kind: 'input-custody-unknown',
                        issue: { code: 'broker_operation_outcome_uncertain', severity: 'error' } });
                }
            }
            if (!signal.aborted && (hasObservationStream || request.kind === 'start')) publish({ kind: 'runtime-ended', sessionId, sequence: sequence + 1,
                emittedAtMs: Date.now(), cause, retryable: true, ...(diagnostic ? { diagnostic } : {}) });
        }).catch(() => undefined);
        return await ready.promise;

        async function read(open: SessionRequest, onAdmitted?: () => (event: AgentSessionRuntimeEvent) => AgentSessionRuntimeEvent) {
            let mapObservation: ReturnType<NonNullable<typeof onAdmitted>> | undefined;
            const body = open.kind === 'start' && pictures?.length ? pictureBody(open, pictures, effectSignal ?? signal) : undefined;
            const submitted = await openPrivateBrokerResponse(BROKER_SESSIONS_PATH, open, signal, undefined, undefined, body);
            if (!submitted.ok) {
                if (open.kind !== 'start' || submitted.body.errorCode !== 'broker_operation_outcome_uncertain') {
                    refusalCode = submitted.body.errorCode;
                }
                return;
            }
            const { response } = submitted;
            if (!response.ok) {
                const failure = ActionExecuteFailureSchema.safeParse(await response.json());
                if (failure.success) recordBrokerRefusal(failure.data);
                return;
            }
            if (!response.body || !response.headers.get('content-type')?.startsWith(BROKER_NDJSON_CONTENT_TYPE)) {
                cause = 'protocolError';
                if (request.kind !== 'start') refusalCode = 'broker_operation_unavailable';
                return;
            }
            hasObservationStream = true;
            for await (const value of readBrokerNdjson(response.body)) {
                const event = privateBrokerSessionEventSchema.safeParse(value);
                if (event.success && event.data.event.sessionId === sessionId) {
                    const observation = event.data.event;
                    if (request.kind === 'start' && ('inputIds' in observation) && observation.inputIds.includes(request.inputId)
                        && (observation.kind === 'input-rejected' || observation.kind === 'input-accepted' || observation.kind === 'input-custody-unknown')) {
                        firstInput = observation.kind === 'input-accepted' ? firstInput ?? 'accepted' : 'settled';
                    }
                    if (firstInput === 'accepted' && request.kind === 'start'
                        && observation.kind === 'turn-start' && observation.turnId === request.turnId) {
                        firstInput = 'settled';
                    }
                    publish(mapObservation?.(observation) ?? observation);
                    continue;
                }
                const readingAsked = privateBrokerSessionReadingSchema.safeParse(value);
                if (readingAsked.success) {
                    ({ reading } = readingAsked.data);
                    continue;
                }
                if (privateBrokerSessionAcceptedSchema.safeParse(value).success) {
                    admitted = true;
                    ready.resolve({ status: 'admitted' });
                    mapObservation = onAdmitted?.();
                    continue;
                }
                const refusal = ActionExecuteFailureSchema.safeParse(value);
                if (!refusal.success) throw new BrokerNdjsonProtocolError('Invalid Broker Session observation');
                recordBrokerRefusal(refusal.data);
                return;
            }
        }

        function recordBrokerRefusal(failure: z.output<typeof ActionExecuteFailureSchema>) {
            refusalCode = failure.errorCode;
            definitelyNotStarted = failure.effectAttempted === false;
        }
    }

    const exchange = <T extends z.ZodMiniType>(request: SessionRequest, resultSchema: T, effectSignal = signal) =>
        submitPrivateBrokerRequest(BROKER_SESSIONS_PATH, request, resultSchema, AbortSignal.any([signal, effectSignal]));
    function takeUpCloudTurn(turn: Parameters<NonNullable<AgentSessionRuntime['takeUpCloudTurn']>>[0]) {
        mapInvocation = AsyncLocalStorage.snapshot();
        takingUp = exchange({ kind: 'take-up', ...target, turn }, privateBrokerSessionAcceptedSchema).then(result => {
            if (!result.ok && !signal.aborted) publish({ kind: 'runtime-ended', sessionId, sequence: sequence + 1,
                emittedAtMs: Date.now(), cause: 'connectionLost', retryable: true, diagnostic: { code: result.errorCode, severity: 'error' } });
        });
    }

    if (!params.starting) {
        activeRead = stream({ kind: 'attach', ...target });
        const opened = await activeRead;
        if (opened.status !== 'admitted') throw new PluginError({ code: opened.diagnostic.code, effectAttempted: false });
    }
    const runtime: AgentSessionRuntime = {
        watch(listener) {
            listeners.add(listener);
            return { dispose() { listeners.delete(listener); } };
        },
        dispose() { close.abort(); },
        async updateConfiguration() {
            if (params.readRequester()?.brokerSendAdmission?.sessionSelection) return { status: 'deferred', changed: [] };
            return { status: 'unsupported', diagnostic: { code: 'unsupported_operation', severity: 'error' } };
        },
        async send(input, options) {
            if (input.delivery.kind !== 'newTurn' || input.inputIds.length !== 1) return unavailable('unsupported_operation');
            mapInvocation = AsyncLocalStorage.snapshot();
            const { turnId } = input.delivery;
            const requester = params.readRequester();
            const job = requester?.brokerJob;
            const structured = HappierStructuredInputV1Schema.safeParse(input.input.structuredInput);
            const pictures = structured.success ? structured.data.imageInputs?.map(image => image.id) : undefined;
            const effectSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
            if (job?.press.request.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) {
                activeRead ??= stream({ kind: 'start', job, turnId, inputId: input.inputIds[0] }, pictures, effectSignal);
                return await activeRead;
            }
            if (!requester?.brokerSendAdmission) return unavailable('broker_signer_unavailable');
            const { sessionSelection, ...admission } = requester.brokerSendAdmission;
            const request = {
                kind: 'send', ...target, admission, turnId, localId: input.inputIds[0], message: input.input.text,
                ...(sessionSelection ? { sessionSelection } : {}),
                ...(pictures?.length ? { homePictureUploadIds: pictures } : {}),
            } satisfies SessionRequest;
            const result = pictures?.length
                ? await submitPrivateBrokerStreamBody(BROKER_SESSIONS_PATH, pictureBody(request, pictures, effectSignal),
                    privateBrokerSessionSendAcceptedSchema, effectSignal, process.env)
                : await exchange(request, privateBrokerSessionSendAcceptedSchema, effectSignal);
            if (result.ok) {
                if (result.modeObservation) params.publishModeObservation?.(result.modeObservation);
                return { status: 'admitted' };
            }
            const refusal = privateBrokerSessionConfigurationRefusalSchema.safeParse(result.details);
            return result.effectAttempted === false && refusal.success
                ? { status: 'rejected', retryable: true, diagnostic: refusal.data.diagnostic }
                : unavailable(result.errorCode);
        },
        get cloudTranscriptReadingIntervalMs() { return reading?.intervalMs; },
        get cloudTranscriptReadingSpacingMs() { return reading?.spacingMs; },
        async readCloudTranscript({ after, retainedTurn, signal }) {
            const response = await exchange({ kind: 'read', ...target, after, retainedTurn }, privateBrokerCloudTranscriptSchema, signal);
            if (!response.ok) return unavailable(response.errorCode);
            const { result } = response;
            if (result.status !== 'replay') return result;
            const events = result.events.filter(event => event.kind === 'transcript-message-committed'
                || event.kind === 'tool-call' || event.kind === 'tool-result');
            const terminal = result.terminalTurn;
            const terminalTurn = terminal && (terminal.kind === 'turn-complete' || terminal.kind === 'turn-failed'
                || terminal.kind === 'turn-cancelled') ? terminal : undefined;
            if (events.length !== result.events.length || (terminal && !terminalTurn)
                || events.some(event => event.sessionId !== sessionId) || (terminalTurn && terminalTurn.sessionId !== sessionId)) {
                return unavailable('broker_operation_unavailable');
            }
            return { ...result, events, terminalTurn };
        },
        async cancel(input, options) {
            await takingUp;
            const result = await exchange({ kind: 'stop', ...target, turnId: input.turnId }, z.strictObject({
                ok: z.literal(true), result: z.discriminatedUnion('status', [
                    z.strictObject({ status: z.literal('requested'), turnId: z.string(), providerStopAccepted: z.optional(z.literal(true)) }),
                    z.strictObject({ status: z.enum(['notRunning', 'unavailable', 'unsupported']),
                        diagnostic: z.optional(privateBrokerSessionDiagnosticSchema) }),
                ]),
            }), options?.signal);
            return result.ok ? result.result : unavailable(result.errorCode);
        },
        takeUpCloudTurn,
    };
    return runtime;
}
