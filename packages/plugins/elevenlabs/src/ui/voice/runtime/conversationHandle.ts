import { Platform } from 'react-native';

import {
  decodeVoiceToolJsonArguments,
  projectVoiceRealtimeToolResultOutput,
  VoiceRealtimeToolCallV1Schema,
  VoiceRealtimeToolResultV1Schema,
  type VoiceRealtimeJsonValue,
  type VoiceRealtimeToolCall,
  type VoiceRealtimeToolResult,
} from '@happier-dev/plugin-sdk/voice/client';
import type {
  Callbacks,
  Conversation as ElevenLabsConversation,
  Mode,
  PartialOptions,
  Status,
} from '@elevenlabs/client';

import { installElevenLabsNativeSessionStrategy } from './nativeSessionStrategy.js';

type MessagePayload = Parameters<NonNullable<Callbacks['onMessage']>>[0];
type AgentResponseCorrectionPayload =
    Parameters<NonNullable<Callbacks['onAgentResponseCorrection']>>[0];

export type ElevenLabsConversationHandleEvent =
    | Readonly<{ type: 'connect' }>
    | Readonly<{ type: 'disconnect'; reason?: string; details?: Parameters<NonNullable<Callbacks['onDisconnect']>>[0] }>
    | Readonly<{ type: 'message'; data: MessagePayload }>
    | Readonly<{ type: 'agent_response_correction'; data: AgentResponseCorrectionPayload }>
    | Readonly<{ type: 'error'; error: Parameters<NonNullable<Callbacks['onError']>>[0]; context?: unknown }>
    | Readonly<{ type: 'status'; data: { status: Status } }>
    | Readonly<{ type: 'mode'; data: { mode: Mode } }>
    | Readonly<{ type: 'interruption' }>
    | Readonly<{ type: 'debug'; message: Parameters<NonNullable<Callbacks['onDebug']>>[0] }>
    | Readonly<{ type: 'tool_call'; call: VoiceRealtimeToolCall }>;

export type ElevenLabsConversationHandle = Readonly<{
    startSession: (config: unknown) => Promise<string | null>;
    endSession: () => Promise<void>;
    getId: () => string | null;
    setMicMuted: (muted: boolean) => void;
    setOutputVolume: (volume: number) => void;
    sendUserMessage: (message: string) => void;
    sendContextualUpdate: (update: string) => void;
    settleToolResult: (result: VoiceRealtimeToolResult) => void;
    subscribe: (listener: (event: ElevenLabsConversationHandleEvent) => void) => () => void;
    dispose: () => void;
}>;

function readRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    return value as Record<string, unknown>;
}

function readConversationId(conversation: ElevenLabsConversation): string | null {
    const conversationId = conversation.getId();
    return typeof conversationId === 'string'
        && conversationId.length > 0
        && conversationId.trim() === conversationId
        ? conversationId
        : null;
}

async function endConversationQuietly(conversation: ElevenLabsConversation): Promise<void> {
    try {
        await conversation.endSession();
    } catch {
        // best-effort cleanup
    }
}

function normalizeOutputVolume(volume: number): number {
    return Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0));
}

function audioConversation(conversation: ElevenLabsConversation | null) {
    return conversation?.type === 'text' ? null : conversation;
}

export function createElevenLabsConversationHandle(params: Readonly<{
    loadConversationSdk: () => Promise<Pick<typeof import('@elevenlabs/client'), 'Conversation'>>;
    tools: readonly Readonly<{
        name: string;
    }>[];
}>): ElevenLabsConversationHandle {
    let activeConversation: ElevenLabsConversation | null = null;
    let latestStartSequence = 0;
    let nextToolCallOrder = 0;
    let disposed = false;
    let outputVolume = 1;
    let micMuted: boolean | null = null;
    const listeners = new Set<(event: ElevenLabsConversationHandleEvent) => void>();
    let callsByParameters = new WeakMap<object, VoiceRealtimeToolCall>();
    const pending = new Map<string, Array<Readonly<{
        call: VoiceRealtimeToolCall;
        resolve: (output: VoiceRealtimeJsonValue) => void;
        reject: (error: Error) => void;
    }>>>();
    const cancelPending = (): void => {
        callsByParameters = new WeakMap();
        for (const waiters of pending.values()) {
            for (const waiter of waiters) waiter.reject(new Error('tool_cancelled'));
        }
        pending.clear();
    };

    const emit = (event: ElevenLabsConversationHandleEvent): void => {
        for (const listener of [...listeners]) {
            try {
                listener(event);
            } catch {
                // One observer cannot break the provider SDK callback fan-out.
            }
        }
    };

    const buildClientTools = (startSequence: number): PartialOptions['clientTools'] => Object.freeze(Object.fromEntries(params.tools.map((tool) => [
        tool.name,
        async (parameters: object) => {
            if (!isCurrentStartSequence(startSequence)) throw new Error('tool_cancelled');
            const call = callsByParameters.get(parameters)!;
            callsByParameters.delete(parameters);
            // SDK 1.18.0 preserves this object from onIncomingEvent to its
            // synchronous callback. No effect executor or result cache lives
            // here: each delivery awaits the canonical host barrier result.
            return await new Promise<VoiceRealtimeJsonValue>((resolve, reject) => {
                const waiters = pending.get(call.callId) ?? [];
                waiters.push({ call, resolve, reject });
                pending.set(call.callId, waiters);
                emit({ type: 'tool_call', call });
            });
        },
    ]))) as PartialOptions['clientTools'];

    const isCurrentStartSequence = (startSequence: number): boolean =>
        !disposed && startSequence === latestStartSequence;

    const buildCallbackOptions = (startSequence: number): Partial<Callbacks> => ({
        onIncomingEvent: (event) => {
            if (!isCurrentStartSequence(startSequence)) return;
            const envelope = readRecord(event);
            if (envelope.type !== 'client_tool_call') return;
            const tool = readRecord(envelope.client_tool_call);
            const parameters = tool.parameters;
            if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return;
            // Keep the provider call id for effect deduplication. The existing
            // order field identifies each SDK delivery so an out-of-order
            // conflict result settles its own callback, not the admitted one.
            const parsed = VoiceRealtimeToolCallV1Schema.safeParse({
                v: 1, responseId: tool.tool_call_id, callId: tool.tool_call_id,
                toolName: tool.tool_name, order: nextToolCallOrder, arguments: decodeVoiceToolJsonArguments(parameters),
            });
            if (parsed.success && parsed.data.toolName === tool.tool_name) {
                nextToolCallOrder += 1;
                callsByParameters.set(parameters, parsed.data);
            }
        },
        onConnect: () => {
            if (!isCurrentStartSequence(startSequence)) return;
            emit({ type: 'connect' });
        },
        onDisconnect: (details) => {
            if (!isCurrentStartSequence(startSequence)) return;
            latestStartSequence += 1;
            cancelPending();
            activeConversation = null;
            emit({ type: 'disconnect', ...(details ? { details } : {}) });
        },
        onMessage: (data) => {
            if (!isCurrentStartSequence(startSequence)) return;
            emit({ type: 'message', data });
        },
        // A corrected agent turn is its own SDK callback, not a replayed
        // `onMessage`, so subscribing to `onMessage` alone silently drops every
        // correction the provider publishes.
        onAgentResponseCorrection: (data) => {
            if (!isCurrentStartSequence(startSequence)) return;
            emit({ type: 'agent_response_correction', data });
        },
        onError: (error, context: unknown) => {
            if (!isCurrentStartSequence(startSequence)) return;
            emit({ type: 'error', error, ...(context === undefined ? {} : { context }) });
        },
        onStatusChange: (data) => {
            if (!isCurrentStartSequence(startSequence)) return;
            emit({ type: 'status', data });
        },
        onModeChange: (data) => {
            if (!isCurrentStartSequence(startSequence)) return;
            emit({ type: 'mode', data });
        },
        // The mode alone turns to listening the same way after a reply that was heard and one that was cut off.
        onInterruption: () => {
            if (!isCurrentStartSequence(startSequence)) return;
            emit({ type: 'interruption' });
        },
        onDebug: (message) => {
            if (!isCurrentStartSequence(startSequence)) return;
            emit({ type: 'debug', message });
        },
    });

    return {
        async startSession(config: unknown): Promise<string | null> {
            if (disposed) return null;
            const startSequence = latestStartSequence + 1;
            latestStartSequence = startSequence;
            nextToolCallOrder = 0;
            cancelPending();

            const previousConversation = activeConversation;
            activeConversation = null;
            if (previousConversation) {
                await endConversationQuietly(previousConversation);
            }

            if (Platform.OS !== 'web') {
                // The host owns native WebRTC/audio admission. Install only the
                // provider's media strategy, without evaluating it on the web.
                const dependencies = await import('@elevenlabs/client/internal');
                if (!isCurrentStartSequence(startSequence)) return null;
                installElevenLabsNativeSessionStrategy(dependencies);
            }
            const { Conversation } = await params.loadConversationSdk();
            if (!isCurrentStartSequence(startSequence)) return null;
            const conversation = await Conversation.startSession({
                ...readRecord(config),
                ...buildCallbackOptions(startSequence),
                clientTools: buildClientTools(startSequence),
            } as PartialOptions);

            if (!isCurrentStartSequence(startSequence)) {
                await endConversationQuietly(conversation);
                return null;
            }

            const conversationId = readConversationId(conversation);
            if (!conversationId) {
                await endConversationQuietly(conversation);
                return null;
            }

            try {
                const audio = audioConversation(conversation);
                // A focus change can precede the SDK session resolving. Retain
                // it above and apply it before exposing this conversation as
                // active, so a late provider output cannot briefly play.
                if (outputVolume !== 1) audio?.setVolume({ volume: outputVolume });
                // Mute has the same late-start custody requirement. The host
                // can suspend input while the SDK is still negotiating; apply
                // the latest desired value before publishing the handle.
                if (micMuted !== null) audio?.setMicMuted(micMuted);
            } catch (error) {
                await endConversationQuietly(conversation);
                throw error;
            }

            activeConversation = conversation;
            return conversationId;
        },
        async endSession(): Promise<void> {
            latestStartSequence += 1;
            cancelPending();
            const conversation = activeConversation;
            activeConversation = null;
            if (!conversation) return;
            await endConversationQuietly(conversation);
        },
        getId(): string | null {
            return activeConversation ? readConversationId(activeConversation) : null;
        },
        setMicMuted(muted: boolean): void {
            micMuted = muted;
            audioConversation(activeConversation)?.setMicMuted(muted);
        },
        setOutputVolume(volume: number): void {
            outputVolume = normalizeOutputVolume(volume);
            audioConversation(activeConversation)?.setVolume({ volume: outputVolume });
        },
        sendUserMessage(message: string): void {
            activeConversation?.sendUserMessage(message);
        },
        sendContextualUpdate(update: string): void {
            activeConversation?.sendContextualUpdate(update);
        },
        settleToolResult(rawResult): void {
            const result = VoiceRealtimeToolResultV1Schema.parse(rawResult);
            const waiters = pending.get(result.callId);
            const index = waiters?.findIndex(({ call }) => call.responseId === result.responseId
                && call.toolName === result.toolName && call.order === result.order) ?? -1;
            const waiter = waiters?.[index];
            if (!waiters || !waiter) {
                throw new Error('elevenlabs_tool_result_custody_unavailable');
            }
            waiters.splice(index, 1);
            if (!waiters.length) pending.delete(result.callId);
            // The canonical schema above requires defined output on success;
            // its refinement preserves JSON null but cannot narrow this type.
            if (result.status === 'success') waiter.resolve(result.output!);
            else waiter.reject(new Error(result.errorDetails === undefined
                ? result.errorCode
                : JSON.stringify(projectVoiceRealtimeToolResultOutput(result))));
        },
        subscribe(listener): () => void {
            if (disposed) return () => {};
            listeners.add(listener);
            let subscribed = true;
            return () => {
                if (!subscribed) return;
                subscribed = false;
                listeners.delete(listener);
            };
        },
        dispose(): void {
            if (disposed) return;
            latestStartSequence += 1;
            cancelPending();
            disposed = true;
            emit({ type: 'disconnect', reason: 'handle_disposed' });
            listeners.clear();
            const conversation = activeConversation;
            activeConversation = null;
            if (conversation) {
                void endConversationQuietly(conversation);
            }
        },
    };
}
