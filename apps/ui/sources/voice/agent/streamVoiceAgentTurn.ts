import { encodeBase64 } from '@/encryption/base64';
import { storage } from '@/sync/domains/state/storage';
import { daemonSpeechStreamDiagnostics } from '@/voice/runtime/daemonInference/daemonSpeechStreamDiagnostics';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError, readRpcErrorCode, type RpcErrorCarrier } from '@/sync/runtime/rpcErrors';

import { createAbortRacer } from './voiceAgentAbort';
import { resolveVoiceTurnStreamReadConfig } from './resolveVoiceTurnStreamReadConfig';
import {
  attachVoiceAgentActionEffectId,
  type VoiceAgentHandle,
  type VoiceAgentSendTurnOptions,
  type VoiceAgentSpokenPicture,
  type VoiceAgentStartParams,
} from './types';
import { createVoiceTextTurnRejectedBeforeEffectError } from '@/voice/session/types';
import { readLocalConversationSettingsFromAccountSettings } from '@/voice/local/localVoiceSettings';
import { createLegacyVoiceOutputAdapter } from './legacyVoiceOutputAdapter';
import { sanitizeVoiceOutputEventForDisplay } from './sanitizeVoiceOutputEventForDisplay';
import {
    createVoiceAgentOutputTurnV1,
    ingestVoiceAgentOutputEventV1,
    type VoiceAgentOutputEffectV1,
} from '@happier-dev/protocol/voice/outputEvents';

type VoiceAgentTurnHandle = Pick<VoiceAgentHandle, 'client' | 'voiceAgentId' | 'rpcSessionId'>;

type TurnCancellation = { streamId: string; inFlight: Promise<void> | null };

/** Keep the preceding stream until its cancellation or terminal read reaches the computer. */
const turnCancellations = new WeakMap<VoiceAgentTurnHandle['client'], Map<string, TurnCancellation>>();

async function cancelUnfinishedTurn(handle: VoiceAgentTurnHandle, streamId: string): Promise<void> {
    const turn = { sessionId: handle.rpcSessionId, voiceAgentId: handle.voiceAgentId, streamId };
    try {
        await handle.client.cancelTurnStream(turn);
    } catch (error) {
        const code = readRpcErrorCode(error);
        if (code === 'execution_run_stream_not_found') return;
        if (code !== 'execution_run_not_allowed') throw error;
        // The turn finished before the cancel. Reading its end is what releases it on the computer.
        for (let cursor = 0, done = false; !done;) {
            ({ nextCursor: cursor, done } = await handle.client.readTurnStream({ ...turn, cursor, waitForEvents: true }));
        }
    }
}

function cancelTrackedTurn(
    handle: VoiceAgentTurnHandle,
    clientCancellations: Map<string, TurnCancellation>,
    runKey: string,
    cancellation: TurnCancellation,
): Promise<void> {
    return cancellation.inFlight ??= cancelUnfinishedTurn(handle, cancellation.streamId).then(
        () => {
            if (clientCancellations.get(runKey) === cancellation) clientCancellations.delete(runKey);
        },
        () => { cancellation.inFlight = null; },
    );
}

export async function streamVoiceAgentTurn(params: Readonly<{
    sessionId: string;
    handle: VoiceAgentTurnHandle;
    userText: string;
    displayUserText: string;
    resume?: boolean;
    preserveLegacyEffectIdentity?: false;
    picture?: VoiceAgentSpokenPicture;
    options?: VoiceAgentSendTurnOptions;
    onStreamStarted?: (streamId: string) => void | Promise<void>;
    onStreamFinished?: () => void | Promise<void>;
}>): Promise<Readonly<{ assistantText: string; actions: NonNullable<Awaited<ReturnType<VoiceAgentHandle['client']['sendTurn']>>['actions']> }>> {
    const abort = createAbortRacer(params.options?.signal);
    const voiceCfg = readLocalConversationSettingsFromAccountSettings(storage.getState().settings);
    const streamCfg = resolveVoiceTurnStreamReadConfig(voiceCfg);
    const speechSegmentTargetChars = voiceCfg.streaming.ttsChunkChars;

    const { client, rpcSessionId, voiceAgentId } = params.handle;
    const runKey = JSON.stringify([rpcSessionId, voiceAgentId]);
    let started: { streamId: string } | null = null;
    let terminalCancellationObserved = false;
    try {
        abort.throwIfAborted();
        const clientCancellations = turnCancellations.get(client);
        const predecessor = clientCancellations?.get(runKey);
        if (clientCancellations && predecessor) {
            if (predecessor.inFlight) await abort.race(predecessor.inFlight);
            if (clientCancellations.get(runKey) === predecessor) {
                // If cancellation still fails, the start below returns the computer's refusal.
                await abort.race(cancelTrackedTurn(params.handle, clientCancellations, runKey, predecessor));
            }
        }
        const picture = params.picture;
        const images = picture && !picture.source.signal.aborted && picture.source.isCurrent?.() !== false
            ? picture.images.map(({ kind, mimeType, bytes, annotation }) => ({
                kind, mimeType, base64: encodeBase64(bytes), ...(annotation ? { annotation } : {}),
            }))
            : undefined;
        started = await params.handle.client.startTurnStream({
            sessionId: params.handle.rpcSessionId,
            voiceAgentId: params.handle.voiceAgentId,
            userText: params.userText,
            displayUserText: params.displayUserText,
            speechSegmentTargetChars,
            ...(images?.length ? { images } : {}),
            signal: params.options?.signal,
            ...(params.resume === true ? { resume: true } : {}),
            ...(params.options?.userTranscript ? { userTranscript: params.options.userTranscript } : {}),
        });
        if (images?.length) picture?.source.didSendImage?.();
        if (daemonSpeechStreamDiagnostics.isLatencyObserved()) {
            daemonSpeechStreamDiagnostics.recordLatency({ phase: 'agent_stream_join', sessionId: params.sessionId, streamId: started.streamId });
        }
        await abort.race(Promise.resolve(params.options?.onUserTranscriptAccepted?.()));
        await abort.race(Promise.resolve(params.onStreamStarted?.(started.streamId)));
        abort.throwIfAborted();

        let cursor = 0;
        const outputAdapter = createLegacyVoiceOutputAdapter({ streamId: started.streamId, speechSegmentTargetChars });
        let mergedDeltaText = '';
        let doneAssistantText: string | null = null;
        let doneActions: NonNullable<Awaited<ReturnType<VoiceAgentHandle['client']['sendTurn']>>['actions']> = [];
        let outputTurn = createVoiceAgentOutputTurnV1(started.streamId);
        let preparedInstructionsPublished = false;

        while (true) {
            abort.throwIfAborted();
            const read = await abort.race(
                params.handle.client.readTurnStream({
                    sessionId: params.handle.rpcSessionId,
                    voiceAgentId: params.handle.voiceAgentId,
                    streamId: started.streamId,
                    cursor,
                    maxEvents: streamCfg.maxEvents,
                    waitForEvents: true,
                    signal: params.options?.signal,
                }),
            );

            abort.throwIfAborted();
            if (read.streamId !== started.streamId) throw new Error('invalid_rpc_response');
            if (!preparedInstructionsPublished && read.preparedInstructionsFor) {
                preparedInstructionsPublished = true;
                await abort.race(Promise.resolve(params.options?.onPreparedInstructionsFor?.(read.preparedInstructionsFor)));
            }

            const sourceCursorStart = cursor;
            cursor = read.nextCursor;

            for (const [eventIndex, event] of read.events.entries()) {
                const outputEvents = outputAdapter.ingest(sourceCursorStart + eventIndex, event);
                for (const rawOutputEvent of outputEvents) {
                    const ingested = ingestVoiceAgentOutputEventV1(outputTurn, rawOutputEvent);
                    outputTurn = ingested.state;
                    if (ingested.effects.length === 0) continue;
                    const outputEvent = sanitizeVoiceOutputEventForDisplay(rawOutputEvent);
                    const presentedEffects: readonly VoiceAgentOutputEffectV1[] = outputEvent.kind === 'display_status'
                        ? ingested.effects.map((effect) => effect.kind === 'display_status'
                            ? { ...effect, text: outputEvent.text }
                            : effect)
                        : ingested.effects;
                    await abort.race(Promise.resolve(params.options?.onOutputEvent?.({
                        event: outputEvent,
                        effects: presentedEffects,
                    })));
                    for (const effect of presentedEffects) {
                        if (effect.kind === 'speak') {
                            mergedDeltaText += effect.text;
                        } else if (effect.kind === 'execute_side_effect') {
                            const keepEffectId = event.t === 'voice_output' || params.preserveLegacyEffectIdentity !== false;
                            doneActions.push(keepEffectId ? attachVoiceAgentActionEffectId(effect.action, effect.effectId) : effect.action);
                        } else if (effect.kind === 'persist_final') {
                            doneAssistantText = effect.text;
                        } else if (effect.kind === 'cancel_turn') {
                            terminalCancellationObserved = true;
                            throw Object.assign(new Error('stream_cancelled'), {
                                rpcErrorCode: 'cancelled' as const,
                            });
                        }
                    }
                }
                if (event.t !== 'error') continue;
                if (event.t === 'error') {
                    throw Object.assign(new Error(event.error || 'stream_failed'), {
                        rpcErrorCode: event.errorCode,
                        runtimeIssueV1: event.runtimeIssueV1,
                        usageLimitRecovery: event.usageLimitRecovery,
                        usageLimitResetAtMs: event.usageLimitResetAtMs,
                    });
                }
            }

            if (read.done) {
                return { assistantText: (doneAssistantText ?? mergedDeltaText).trim(), actions: doneActions };
            }

        }
    } catch (error) {
        if (!started) {
            const carrier: RpcErrorCarrier = error && typeof error === 'object'
                ? error as RpcErrorCarrier
                : { message: typeof error === 'string' ? error : undefined };
            if (isRpcMethodNotAvailableError(carrier) || isRpcMethodNotFoundError(carrier)) {
                throw createVoiceTextTurnRejectedBeforeEffectError(
                    error,
                    'provider_unavailable_before_acceptance',
                );
            }
        }
        if (started && !terminalCancellationObserved) {
            let clientCancellations = turnCancellations.get(client);
            if (!clientCancellations) turnCancellations.set(client, clientCancellations = new Map());
            const cancellation = { streamId: started.streamId, inFlight: null };
            clientCancellations.set(runKey, cancellation);
            await abort.race(cancelTrackedTurn(params.handle, clientCancellations, runKey, cancellation)).catch(() => {});
        }
        throw error;
    } finally {
        if (started) {
            await Promise.resolve(params.onStreamFinished?.()).catch(() => {});
        }
        abort.dispose();
    }
}
