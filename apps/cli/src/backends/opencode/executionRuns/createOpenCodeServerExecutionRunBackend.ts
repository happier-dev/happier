import { readSpawnConfigOptionOverrideValue, type AcpConfigOptionOverridesV1 } from '@happier-dev/protocol';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { ACPMessageData, ACPProvider, SessionEventMessage } from '@/api/session/sessionMessageTypes';
import type { Metadata, PermissionMode } from '@/api/types';
import type { AgentBackend, AgentMessage, AgentMessageHandler, SessionId, StartSessionResult } from '@/agent/core';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createOpenCodeServerRuntime } from '@/backends/opencode/server/runtime';
import { openCodeThinkingOptionId, readExplicitOpenCodeModelId } from '../modelOptions/openCodeThinkingModelOption';
import { parseSpecialCommand } from '@/cli/parsers/specialCommands';
import { createExecutionRunTimeoutError, isExecutionRunTimeoutError } from '@/agent/executionRuns/runtime/executionRunErrors';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import type { PermissionResult } from '@/agent/permissions/permissionResult';

type ToolMessageBody = Readonly<{
    type: 'tool-call' | 'tool-result';
    callId?: string;
    name?: string;
    input?: unknown;
    output?: unknown;
    isError?: boolean;
}>;

type PromptTurnState = {
    promise: Promise<void>;
    settled: boolean;
};

type OpenCodeRuntimeTurnLiveness = Readonly<{
    active: boolean;
    reason?: string;
    lastActivityAtMs?: number | null;
    diagnostics?: Readonly<Record<string, unknown>>;
}>;

type ExecutionRunSessionAdapter = Pick<ApiSessionClient,
    'sessionId'
    | 'ensureMetadataSnapshot'
    | 'getMetadataSnapshot'
    | 'getLastObservedMessageSeq'
    | 'keepAlive'
    | 'updateMetadata'
    | 'sendAgentMessage'
    | 'sendAgentMessageCommitted'
    | 'sendSessionEvent'
>;

function isOpenCodeProvider(provider: ACPProvider): boolean {
    return String(provider ?? '').trim().toLowerCase() === 'opencode';
}

function isToolMessageBody(body: unknown): body is ToolMessageBody {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    const type = (body as { type?: unknown }).type;
    return type === 'tool-call' || type === 'tool-result';
}

function readErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error ?? '');
}

function isOpenCodeTurnTimeoutError(error: unknown): boolean {
    return /^OpenCode turn timed out after \d+ms/u.test(readErrorMessage(error));
}

function readTimeoutMsFromError(error: unknown, fallback: number | null | undefined): number {
    if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
        return Math.floor(fallback);
    }
    const match = readErrorMessage(error).match(/after\s+(\d+)ms/u);
    const parsed = match ? Number.parseInt(match[1] ?? '', 10) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function normalizeDiagnostics(value: unknown): Readonly<Record<string, unknown>> | undefined {
    if (!value) return undefined;
    if (typeof value === 'string') {
        return value.trim() ? { runtimeDiagnostics: value } : undefined;
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
        return value as Readonly<Record<string, unknown>>;
    }
    return { runtimeDiagnostics: value };
}

export function createOpenCodeServerExecutionRunBackend(args: Readonly<{
    cwd: string;
    env?: NodeJS.ProcessEnv;
    modelId?: string;
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
    sendSessionEvent?: (event: SessionEventMessage) => void;
    permissionMode: PermissionMode;
    permissionHandler?: Readonly<{
        handleToolCall: (toolCallId: string, toolName: string, input: unknown) => Promise<PermissionResult>;
    }> | null;
}>): AgentBackend {
    const handlers = new Set<AgentMessageHandler>();
    const assistantTextByLocalId = new Map<string, string>();
    const toolNameByCallId = new Map<string, string>();
    let metadataSnapshot: Metadata = {
        path: args.cwd,
        host: 'localhost',
        homeDir: args.cwd,
        happyHomeDir: args.cwd,
        happyLibDir: args.cwd,
        happyToolsDir: args.cwd,
    };
    let sessionId: SessionId | null = null;
    let promptTurn: PromptTurnState | null = null;
    let lastObservedMessageSeq = 0;

    const emit = (message: AgentMessage): void => {
        for (const handler of handlers) {
            handler(message);
        }
    };

    const emitAssistantMessage = (localId: string | null | undefined, message: string): void => {
        if (!message) return;
        const assistantKey = readNonBlankOpaqueIdentifier(localId) ?? '__main__';
        const previousText = assistantTextByLocalId.get(assistantKey) ?? '';
        const nextFullText = message.startsWith(previousText) ? message : `${previousText}${message}`;
        if (nextFullText === previousText) return;
        assistantTextByLocalId.set(assistantKey, nextFullText);
        emit({ type: 'model-output', fullText: nextFullText });
        lastObservedMessageSeq += 1;
    };

    const emitToolMessage = (body: ToolMessageBody): void => {
        const callId = String(body.callId ?? '').trim();
        const toolName = typeof body.name === 'string' && body.name.trim() ? body.name : toolNameByCallId.get(callId) ?? 'OpenCodeTool';
        if (body.type === 'tool-call') {
            if (callId) {
                toolNameByCallId.set(callId, toolName);
            }
            emit({
                type: 'tool-call',
                toolName,
                args: body.input && typeof body.input === 'object' && !Array.isArray(body.input)
                    ? body.input as Record<string, unknown>
                    : {},
                callId,
            });
            lastObservedMessageSeq += 1;
            return;
        }

        emit({
            type: 'tool-result',
            toolName,
            result: body.output ?? null,
            callId,
            isError: body.isError === true,
        });
        lastObservedMessageSeq += 1;
    };

    const sessionAdapter: ExecutionRunSessionAdapter = {
        sessionId: 'opencode-server-execution-run',
        ensureMetadataSnapshot: async () => metadataSnapshot,
        getMetadataSnapshot: () => metadataSnapshot,
        getLastObservedMessageSeq: () => lastObservedMessageSeq,
        keepAlive: () => undefined,
        sendSessionEvent: (event) => args.sendSessionEvent?.(event),
        updateMetadata: async (updater: Parameters<ApiSessionClient['updateMetadata']>[0]) => {
            const next = await updater(metadataSnapshot);
            metadataSnapshot = next ?? metadataSnapshot;
        },
        sendAgentMessage: (_provider: Parameters<ApiSessionClient['sendAgentMessage']>[0], body: Parameters<ApiSessionClient['sendAgentMessage']>[1]) => {
            if (body.type === 'message') {
                emitAssistantMessage(null, String(body.message ?? ''));
                return;
            }
            if (isToolMessageBody(body)) {
                emitToolMessage(body);
            }
        },
        sendAgentMessageCommitted: async (
            _provider: Parameters<ApiSessionClient['sendAgentMessageCommitted']>[0],
            body: Parameters<ApiSessionClient['sendAgentMessageCommitted']>[1],
            opts: Parameters<ApiSessionClient['sendAgentMessageCommitted']>[2],
        ) => {
            if (body.type === 'message') {
                emitAssistantMessage(opts.localId, String(body.message ?? ''));
                return;
            }
            if (isToolMessageBody(body)) {
                emitToolMessage(body);
            }
        },
    };

    const runtime = createOpenCodeServerRuntime({
        directory: args.cwd,
        env: args.env,
        session: sessionAdapter as unknown as ApiSessionClient,
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        happierMcpAdmission: { kind: 'not_available_for_execution_run' },
        permissionHandler: (args.permissionHandler ?? null) as any,
        onThinkingChange: (thinking) => {
            emit({ type: 'status', status: thinking ? 'running' : 'idle' });
        },
        getPermissionMode: () => args.permissionMode,
    });

    const createPromptTurn = (promise: Promise<void>): PromptTurnState => {
        const turn: PromptTurnState = {
            promise,
            settled: false,
        };
        promise.then(
            () => {
                turn.settled = true;
            },
            () => {
                turn.settled = true;
            },
        );
        return turn;
    };

    const probeRuntimeTurnLiveness = async (): Promise<OpenCodeRuntimeTurnLiveness> => {
        const runtimeWithProbe = runtime as unknown as Readonly<{
            probeTurnLiveness?: () => Promise<Readonly<{
                active: boolean;
                reason?: string;
                lastActivityAtMs?: number | null;
                diagnostics?: unknown;
            }>>;
        }>;
        if (typeof runtimeWithProbe.probeTurnLiveness !== 'function') {
            return {
                active: false,
                reason: 'opencode_runtime_liveness_probe_unavailable',
            };
        }
        const liveness = await runtimeWithProbe.probeTurnLiveness();
        return {
            active: liveness.active,
            reason: liveness.reason,
            lastActivityAtMs: liveness.lastActivityAtMs,
            diagnostics: normalizeDiagnostics(liveness.diagnostics),
        };
    };

    const readTurnLiveness = async (): Promise<OpenCodeRuntimeTurnLiveness & Readonly<{
        promptInFlight: boolean;
        source: 'opencode-server-runtime';
        turnInFlight: boolean;
    }>> => {
        const runtimeLiveness = await probeRuntimeTurnLiveness();
        const turnInFlight = runtime.isTurnInFlight();
        const promptInFlight = promptTurn !== null && !promptTurn.settled;
        return {
            ...runtimeLiveness,
            active: runtimeLiveness.active === true,
            promptInFlight,
            source: 'opencode-server-runtime',
            turnInFlight,
        };
    };

    const modelId = readExplicitOpenCodeModelId(args.modelId);
    const reasoningEffort = readSpawnConfigOptionOverrideValue(args.sessionConfigOptionOverrides, openCodeThinkingOptionId);
    const variant = reasoningEffort == null ? undefined : String(reasoningEffort).trim() || undefined;

    const ensureStarted = async (resumeId?: SessionId): Promise<SessionId> => {
        if (sessionId && (!resumeId || resumeId === sessionId)) {
            return sessionId;
        }
        sessionId = null;
        await runtime.startOrLoad({
            ...(resumeId ? { resumeId } : {}),
            ...(modelId || variant ? { executionRunSelection: { modelId, variant } } : {}),
        });
        const startedSessionId = runtime.getSessionId();
        if (!startedSessionId) {
            throw new Error('OpenCode server execution run did not return a session id');
        }
        sessionId = startedSessionId as SessionId;
        return sessionId;
    };

    return {
        async startSession(initialPrompt?: string): Promise<StartSessionResult> {
            assistantTextByLocalId.clear();
            const startedSessionId = await ensureStarted();
            if (typeof initialPrompt === 'string' && initialPrompt.trim()) {
                await this.sendPrompt(startedSessionId, initialPrompt);
                await this.waitForResponseComplete?.();
            }
            return { sessionId: startedSessionId };
        },
        async loadSession(existingSessionId: SessionId): Promise<StartSessionResult> {
            assistantTextByLocalId.clear();
            const startedSessionId = await ensureStarted(existingSessionId);
            return { sessionId: startedSessionId };
        },
        async sendPrompt(requestedSessionId: SessionId, prompt: string): Promise<void> {
            const activeSessionId = await ensureStarted(requestedSessionId);
            if (activeSessionId !== requestedSessionId) {
                sessionId = activeSessionId;
            }
            assistantTextByLocalId.clear();
            toolNameByCallId.clear();
            runtime.beginTurn();
            let runtimePromptWork: Promise<void>;
            try {
                const special = parseSpecialCommand(prompt);
                runtimePromptWork = Promise.resolve(
                    special.type === 'compact'
                        ? runtime.compactContext(special.originalMessage ?? prompt.trim())
                        : runtime.sendPrompt(prompt),
                );
            } catch (error) {
                runtime.flushTurn();
                throw error;
            }
            const promptWork = runtimePromptWork.finally(() => {
                runtime.flushTurn();
            });
            promptTurn = createPromptTurn(promptWork);
            void promptWork.catch(() => undefined);
        },
        async cancel(_sessionId: SessionId): Promise<void> {
            await runtime.cancel();
        },
        async probeTurnLiveness(_sessionId: SessionId) {
            return readTurnLiveness();
        },
        onMessage(handler: AgentMessageHandler): void {
            handlers.add(handler);
        },
        offMessage(handler: AgentMessageHandler): void {
            handlers.delete(handler);
        },
        async waitForResponseComplete(timeoutMs?: number | null): Promise<void> {
            const activePromptTurn = promptTurn;
            if (!activePromptTurn) return;
            try {
                await activePromptTurn.promise;
            } catch (error) {
                if (isExecutionRunTimeoutError(error)) {
                    throw error;
                }
                if (!isOpenCodeTurnTimeoutError(error)) {
                    throw error;
                }
                const livenessProbe = await readTurnLiveness();
                const message = readErrorMessage(error);
                throw createExecutionRunTimeoutError({
                    timeoutMs: readTimeoutMsFromError(error, timeoutMs),
                    errorCode: 'provider_inactivity_timeout',
                    livenessProbe: {
                        ...livenessProbe,
                        diagnostics: {
                            ...(livenessProbe.diagnostics ?? {}),
                            runtimeError: message,
                        },
                    },
                });
            } finally {
                if (promptTurn === activePromptTurn) {
                    promptTurn = null;
                }
            }
        },
        async dispose(): Promise<void> {
            await runtime.reset();
            assistantTextByLocalId.clear();
            toolNameByCallId.clear();
            metadataSnapshot = {
                path: args.cwd,
                host: 'localhost',
                homeDir: args.cwd,
                happyHomeDir: args.cwd,
                happyLibDir: args.cwd,
                happyToolsDir: args.cwd,
            };
            promptTurn = null;
            sessionId = null;
        },
    };
}
