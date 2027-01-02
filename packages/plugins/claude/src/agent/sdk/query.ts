import { projectProviderSessionFailureCause, projectSessionRuntimeFailureCause } from '@happier-dev/plugin-sdk/sessions';
import { randomUUID } from 'node:crypto';
import { STEER_REQUIRES_OWN_TURN } from '@happier-dev/plugin-sdk/agents/runtime';
import { createClaudePromptSettlementTracker, type ClaudeSdkPromptTransportOutcome } from './promptSettlement.js';
export type { ClaudeSdkPromptTransportOutcome } from './promptSettlement.js';
import { readSessionHookSidechainAgentId } from '../hooks/sidechain.js';
import { readClaudeSignInFailure } from '../auth/services/runtime/failure.js';
import { buildClaudeSdkSessionHooks, CLAUDE_SDK_SESSION_HOOK_CALLBACK_ID } from '../hooks/settings.js';

import { isPluginError, isRecord, PluginError, projectPluginFailureText, redactBugReportSensitiveText, trimBugReportTextToMaxBytes, type LoggerService } from '@happier-dev/plugin-sdk';
import { createClaudeManagedMcpPolicyConflictError, createClaudeMcpConfigUnavailableError } from '../mcp/managedPolicy.js';

import type {
    CanCallToolCallback,
    McpElicitationCallback,
    GetOAuthTokenCallback,
    PermissionResult,
    QueryOptions,
    QueryPrompt,
    SDKMessage,
    SDKUserMessage,
} from './types.js';
import { materializeClaudeMcpConfigArgsForSpawn } from '../mcp/materializeConfigArgs.js';
import { buildClaudeSettingSourcesArgs, resolveClaudeLaunchSettingsOverlayArgs } from '../runtime/launchSettings.js';
import { buildClaudePluginDirArgs } from '../runtime/pluginDirArgs.js';
import { materializeClaudeStartupInstructions } from '../runtime/startupInstructions.js';
import { isClaudePrimaryNativeActivity } from '../runtime/nativeActivity.js';
import {
    readClaudeSpeedCapabilities,
    readClaudeSpeedObservation,
    type ClaudeSpeed,
    type ClaudeSpeedCapabilities,
} from '../runtime/speed.js';

type ReadSavedPrompts = (uuids: ReadonlySet<string>) => Promise<readonly string[] | null>;

type ClaudeSdkSpeedObservation = NonNullable<ReturnType<typeof readClaudeSpeedObservation>>;
type ClaudeSdkSpeedControls = Readonly<{
    readSelection(): Readonly<{ modelId: string; speed: ClaudeSpeed }>;
    onInitialize(supportedModels: ClaudeSpeedCapabilities): void;
    onObservation(observation: ClaudeSdkSpeedObservation): void;
}>;

type ClaudeSdkQueryConfig = Readonly<{
    prompt: QueryPrompt;
    options?: QueryOptions;
    speed?: ClaudeSdkSpeedControls;
    readSavedPrompts?: ReadSavedPrompts;
    hasCompetingSignInWork?: () => boolean;
    onInitialized?: (response: unknown) => void;
    onMessageReceived?: (message: SDKMessage) => void;
    onProcessExited?: (result: ClaudeSdkExecResult) => void;
    onObservationLost?: (reason: 'query_disposed' | 'dispose_failed') => void;
}>;

export type ClaudeSdkExecResult = Readonly<{
    providerStopped?: true;
    exitCode: number | null;
    signal: string | null;
    stdout: string;
    stderr: string;
}>;

export type ClaudeSdkJsonStreamWriteOutcome =
    | Readonly<{ kind: 'written' }>
    | Readonly<{ kind: 'rejected_before_write'; error: Error }>
    | Readonly<{ kind: 'write_may_have_occurred'; error: Error }>;

export type ClaudeSdkJsonStreamClient = Readonly<{
    readonly closed: Promise<void>;
    /** The host's `heldAgentTurn` for an adopting launch (see `PluginJsonStreamClient`). */
    readonly heldAgentTurn?: Promise<'none' | 'idle' | 'turn' | 'unknown'>;
    subscribe(listener: (record: unknown) => void | Promise<void>): () => void;
    writeRecord(
        record: unknown,
        options?: { signal?: AbortSignal },
    ): Promise<ClaudeSdkJsonStreamWriteOutcome>;
}>;

export type ClaudeSdkExecClientHandle = Readonly<{
    readonly client: ClaudeSdkJsonStreamClient;
    readonly process: Readonly<{
        exit: Promise<ClaudeSdkExecResult>;
        writeStdin(input: string | Uint8Array): Promise<void>;
        kill(): void;
        dispose(): Promise<void>;
    }>;
    readonly status: 'running' | 'exited' | 'disposed';
    onExit(listener: (result: ClaudeSdkExecResult) => void): () => void;
    dispose(reason?: Readonly<{ code?: string; message?: string }>): Promise<void>;
}>;

export type ClaudeSdkJsonStreamClientSpec = Readonly<{
    launch: Readonly<{
        kind: 'agent-cli';
        agentId: 'claude';
        args?: readonly string[];
        requiredFiles?: readonly string[];
        cwd?: string;
        env?: Readonly<Record<string, string>>;
    }>;
    transport: Readonly<{
        kind: 'stdio';
        framing: Readonly<{ kind: 'strict-lf-json' }>;
    }>;
    protocol: Readonly<{ kind: 'json-stream' }>;
}>;

export type ClaudeSdkQueryContext = Readonly<{
    logger?: Pick<LoggerService, 'debug'>;
    reportArtifactCleanupFailure?: (message: string) => void;
    spawnClient(
        spec: ClaudeSdkJsonStreamClientSpec,
        options?: { signal?: AbortSignal },
    ): Promise<ClaudeSdkExecClientHandle>;
}>;

type ControlRequestRecord = Readonly<{
    type: 'control_request';
    request_id: string;
    request: Readonly<{
        subtype: string;
        tool_name?: string;
        input?: unknown;
        callback_id?: string;
        tool_use_id?: string;
        requires_user_interaction?: boolean;
        suppress_always_allow_rule?: boolean;
        decision_reason?: string;
        decision_reason_type?: string;
        decision_reason_hook_event?: string;
        permission_suggestions?: unknown;
    }>;
}>;

type ControlCancelRecord = Readonly<{
    type: 'control_cancel_request';
    request_id: string;
}>;

type ControlResponseRecord = Readonly<{
    type: 'control_response';
    response: Readonly<{
        subtype: 'success' | 'error';
        request_id: string;
        response?: unknown;
        error?: string;
    }>;
}>;
type OutboundControlRequest = Readonly<{
    subtype: string;
    [key: string]: unknown;
}>;

export type ClaudeSdkContextUsageResponse = Readonly<{
    totalTokens: number;
    maxTokens: number;
    model: string;
    isAutoCompactEnabled: boolean;
    categories: readonly Readonly<{
        name: string;
        tokens: number;
        color: string;
        isDeferred?: boolean;
    }>[];
    [key: string]: unknown;
}>;

function isControlRequestRecord(value: unknown): value is ControlRequestRecord {
    return isRecord(value)
        && value.type === 'control_request'
        && typeof value.request_id === 'string'
        && isRecord(value.request);
}

function isControlCancelRecord(value: unknown): value is ControlCancelRecord {
    return isRecord(value)
        && value.type === 'control_cancel_request'
        && typeof value.request_id === 'string';
}

function isControlResponseRecord(value: unknown): value is ControlResponseRecord {
    if (!isRecord(value) || value.type !== 'control_response' || !isRecord(value.response)) return false;
    return (value.response.subtype === 'success' || value.response.subtype === 'error')
        && typeof value.response.request_id === 'string';
}

function isSdkMessage(value: unknown): value is SDKMessage {
    return isRecord(value) && typeof value.type === 'string';
}

function normalizeToolInput(input: unknown): Record<string, unknown> {
    return isRecord(input) ? input : {};
}

function buildClaudeArgs(prompt: QueryPrompt, options: QueryOptions = {}): string[] {
    const args = ['--output-format', 'stream-json', '--verbose', ...buildClaudeSettingSourcesArgs(options.settingSources)];
    if (options.outputFormat) args.push('--json-schema', JSON.stringify(options.outputFormat.schema));
    if (typeof options.systemPrompt === 'string') {
        args.push('--system-prompt', options.systemPrompt);
    } else if (options.customSystemPrompt) {
        args.push('--system-prompt', options.customSystemPrompt);
    }
    if (typeof options.systemPrompt === 'object' && options.systemPrompt.append) {
        args.push('--append-system-prompt', options.systemPrompt.append);
    }
    if (options.appendSystemPrompt && !options.appendSystemPromptFile) args.push('--append-system-prompt', options.appendSystemPrompt);
    if (options.maxTurns) args.push('--max-turns', String(options.maxTurns));
    if (options.model) args.push('--model', options.model);
    if (options.effort) args.push('--effort', options.effort);
    if (options.onSessionHook) args.push('--include-hook-events');
    if (options.canCallTool) {
        if (typeof prompt === 'string') {
            throw new Error('canCallTool callback requires stream-json input.');
        }
    }
    // A host callback owns approval; advanced native options cannot route around it.
    const permissionPromptToolName = options.canCallTool ? 'stdio' : options.permissionPromptToolName;
    if (permissionPromptToolName) {
        args.push('--permission-prompt-tool', permissionPromptToolName);
    }
    if (options.continue) args.push('--continue');
    if (options.resume) args.push('--resume', options.resume);
    if (options.strictMcpConfig) args.push('--strict-mcp-config');
    if (options.allowDangerouslySkipPermissions === true) args.push('--allow-dangerously-skip-permissions');
    if (options.permissionMode && options.permissionMode !== 'default') {
        args.push('--permission-mode', options.permissionMode);
    }
    // Claude Code keeps only the FIRST --settings overlay, so emit at most one:
    // an explicit settings file wins over the inline JSON overlay.
    const inlineSettings = (() => {
        if (!options.sandbox) return options.settingsJson;
        if (!options.settingsJson) return JSON.stringify({ sandbox: options.sandbox });
        try {
            const parsed = JSON.parse(options.settingsJson) as unknown;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return options.settingsJson;
            return JSON.stringify({
                ...(parsed as Readonly<Record<string, unknown>>),
                sandbox: options.sandbox,
            });
        } catch {
            return options.settingsJson;
        }
    })();
    if (options.settingsPath) {
        args.push('--settings', options.settingsPath);
    } else if (inlineSettings) {
        args.push('--settings', inlineSettings);
    }
    if (options.fallbackModel) {
        if (options.model && options.fallbackModel === options.model) {
            throw new Error('Fallback model cannot be the same as the main model.');
        }
        args.push('--fallback-model', options.fallbackModel);
    }
    args.push(...buildClaudePluginDirArgs({ pluginDirs: options.plugins?.map(plugin => plugin.path), skills: options.skills }));
    // Attach each variadic value so option-looking data cannot become native authority flags.
    for (const beta of options.betas ?? []) args.push(`--betas=${beta}`);
    if (options.maxBudgetUsd !== undefined) args.push('--max-budget-usd', String(options.maxBudgetUsd));
    for (const directory of options.additionalDirectories ?? []) args.push(`--add-dir=${directory}`);
    if (Array.isArray(options.tools)) args.push('--tools', options.tools.join(','));
    if (options.debug === true) args.push('--debug');
    if (options.debugFile) args.push('--debug-file', options.debugFile);
    args.push(...(options.extraArgs ?? []));
    const pluginArgs = buildClaudePluginDirArgs({ args });
    const skillOverrides = Object.fromEntries((options.skills?.nativeDisables ?? []).map(item => [item.name, 'off' as const]));
    const toolPolicyArgs = [...resolveClaudeLaunchSettingsOverlayArgs({
        args: pluginArgs,
        interactionKind: 'noninteractive_sdk', permissionMode: options.permissionMode ?? null, launchSettings: {},
        nativeUsageLimitWaiting: options.nativeUsageLimitWaiting,
        skillOverrides,
        launchEnv: options.env,
        cwd: options.cwd,
        allowedTools: options.allowedTools,
        unlistedTools: options.unlistedTools,
    })];
    if (typeof prompt === 'string') {
        toolPolicyArgs.push('--print', prompt.trim());
    } else {
        toolPolicyArgs.push('--input-format', 'stream-json', '--replay-user-messages');
    }
    return toolPolicyArgs;
}

const STDERR_PREVIEW_MAX_LENGTH = 800;
const AUTH_ENV_KEY_PATTERN = [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_OAUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
    'CLAUDE_CODE_OAUTH_SCOPES',
    'CLAUDE_CODE_SETUP_TOKEN',
].join('|');
const AUTH_ENV_ASSIGNMENT_PATTERN = new RegExp(
    `(["']?\\b(?:${AUTH_ENV_KEY_PATTERN})\\b["']?\\s*[:=]\\s*)(["']?)([^\\s"',;}]+)\\2`,
    'giu',
);

const CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH_ENV_KEY = 'CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH';

type OAuthTokenRefreshResult = Readonly<{
    accessToken: string | null;
}>;

function formatExitStatus(result: ClaudeSdkExecResult): string {
    if (result.signal) return `signal=${result.signal}`;
    if (result.exitCode !== null) return `exitCode=${result.exitCode}`;
    return 'exitCode=null';
}

function redactStderr(stderr: string): string {
    return redactBugReportSensitiveText(stderr.trim())
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]')
        .replace(AUTH_ENV_ASSIGNMENT_PATTERN, '$1$2[redacted]$2')
        .replace(/\bsk-ant-[A-Za-z0-9._~+/=-]+/giu, 'sk-ant-[redacted]');
}

function sanitizeStderrPreview(stderr: string): string {
    const redacted = redactStderr(stderr);
    return redacted.length > STDERR_PREVIEW_MAX_LENGTH
        ? `${redacted.slice(0, STDERR_PREVIEW_MAX_LENGTH)}...`
        : redacted;
}

export const CLAUDE_RESUME_STATE_MISSING_CODE = 'AGENT_RESUME_PROVIDER_STATE_MISSING';

export function isClaudeResumeStateMissing(error: unknown): error is PluginError {
    return isPluginError(error) && error.code === CLAUDE_RESUME_STATE_MISSING_CODE;
}

export function createClaudeSdkNoResultError(
    result: ClaudeSdkExecResult | null | undefined,
    initializing = false,
): Error {
    if (result?.stderr.includes('You cannot use --strict-mcp-config when an enterprise MCP config is present')
        || result?.stderr.includes('You cannot dynamically configure MCP servers when an enterprise MCP config is present')) {
        // Managed policy can retain its own servers and exceptions, so it cannot replace
        // the caller's strict server selection. Keep the restriction and report the conflict.
        return createClaudeManagedMcpPolicyConflictError();
    }
    if (result?.stderr.includes('MCP config file not found:')) {
        return createClaudeMcpConfigUnavailableError();
    }
    const status = result ? ` (${formatExitStatus(result)})` : '';
    if (initializing && result) {
        const tail = trimBugReportTextToMaxBytes(redactStderr(result.stderr), STDERR_PREVIEW_MAX_LENGTH).trim();
        const error = new Error(`Claude Agent SDK process exited during initialization${status}`);
        const cause = {
            code: 'agent_startup_transport_failed',
            phase: 'client_start',
            failureReason: 'unclassified_provider_error',
            providerErrorCode: result.exitCode ?? result.signal ?? undefined,
            providerErrorMessage: projectPluginFailureText(tail ? new Error(tail) : error),
        } as const;
        return Object.assign(error, {
            failureCause: projectProviderSessionFailureCause({ failureCause: cause }, cause.phase, { authenticationEvidence: tail }) ?? cause,
        });
    }
    const stderr = result ? sanitizeStderrPreview(result.stderr) : '';
    const detail = stderr.length > 0 ? `: ${stderr}` : '';
    const error = new Error(`Claude Agent SDK process exited before emitting a result${status}${detail}`);
    // Claude's last line, for the person: warnings come before it. An exit without words keeps the plain line.
    const lastLine = result && redactStderr(result.stderr).split(/[\r\n]+/u).at(-1)?.trim();
    return lastLine ? Object.assign(error, { failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error',
        providerErrorMessage: projectPluginFailureText(new Error(lastLine)) } as const }) : error;
}

const MISSING_CONVERSATION = /^No conversation found with session ID:/mu;

function isMissingConversationResult(message: SDKMessage): boolean {
    return message.type === 'result' && message.is_error === true && Array.isArray(message.errors)
        && message.errors.some(error => typeof error === 'string' && MISSING_CONVERSATION.test(error));
}

function formatProcessExitFailure(result: ClaudeSdkExecResult, initializing: boolean, resuming: boolean): Error | null {
    if (resuming && result.exitCode === 1 && !result.signal
        && MISSING_CONVERSATION.test(result.stderr)) {
        return new PluginError({ code: CLAUDE_RESUME_STATE_MISSING_CODE, retryable: false,
            message: 'Claude could not find the native conversation to resume.' });
    }
    if (result.exitCode === 0 && !result.signal) {
        return null;
    }
    return createClaudeSdkNoResultError(result, initializing);
}

function isClosedControlWrite(error: unknown, acceptInputOnlyClosure = false): boolean {
    if (!(error instanceof Error)) return false;
    const code = 'code' in error ? error.code : undefined;
    return code === 'PLUGIN_EXEC_CLIENT_EXITED' || (acceptInputOnlyClosure && code === 'EPIPE')
        || (code === 'PLUGIN_EXEC_CLIENT_DISPOSED' && (
            (isPluginError(error) && isRecord(error.details) && error.details.jsonStreamCloseReason === 'eof')
            || isClosedControlWrite(error.cause, acceptInputOnlyClosure)
        ))
        || (code === 'PLUGIN_EXEC_CLIENT_WRITE_FAILED' && isClosedControlWrite(error.cause, acceptInputOnlyClosure));
}

class AsyncMessageQueue implements AsyncIterableIterator<SDKMessage> {
    private readonly queue: SDKMessage[] = [];
    private done = false;
    private waiter: ((value: IteratorResult<SDKMessage>) => void) | null = null;
    private rejecter: ((error: Error) => void) | null = null;
    private errorValue: Error | null = null;

    [Symbol.asyncIterator](): AsyncIterableIterator<SDKMessage> {
        return this;
    }

    next(): Promise<IteratorResult<SDKMessage>> {
        if (this.queue.length > 0) {
            return Promise.resolve({ done: false, value: this.queue.shift()! });
        }
        if (this.errorValue) {
            return Promise.reject(this.errorValue);
        }
        if (this.done) {
            return Promise.resolve({ done: true, value: undefined });
        }
        return new Promise((resolve, reject) => {
            this.waiter = resolve;
            this.rejecter = reject;
        });
    }

    enqueue(message: SDKMessage): void {
        if (this.waiter) {
            const waiter = this.waiter;
            this.waiter = null;
            this.rejecter = null;
            waiter({ done: false, value: message });
            return;
        }
        this.queue.push(message);
    }

    finish(): void {
        this.done = true;
        if (this.waiter) {
            const waiter = this.waiter;
            this.waiter = null;
            this.rejecter = null;
            waiter({ done: true, value: undefined });
        }
    }

    fail(error: Error): void {
        this.errorValue = error;
        if (this.rejecter) {
            const rejecter = this.rejecter;
            this.waiter = null;
            this.rejecter = null;
            rejecter(error);
        }
    }
}

export class ClaudeSdkQuery implements AsyncIterableIterator<SDKMessage> {
    private readonly messages = new AsyncMessageQueue();
    private readonly controlControllers = new Map<string, AbortController>();
    private readonly pendingHookSkills = new Set<string>();
    private processLocalSkillHooks = false;
    private readonly commandsChangedWaiters = new Set<Readonly<{ resolve(): void; reject(error: Error): void }>>();
    private readonly pendingControlResponses = new Map<string, Readonly<{
        resolve(value: unknown): void;
        reject(error: Error): void;
    }>>();
    private controlRequestSequence = 0;
    private handlePromise: Promise<ClaudeSdkExecClientHandle>;
    private handle: ClaudeSdkExecClientHandle | null = null;
    private exitResult: ClaudeSdkExecResult | null = null;
    private unsubscribe: (() => void) | null = null;
    private readonly promptSettlement = createClaudePromptSettlementTracker();
    private promptSubmissionClosed: Error | Promise<void> | null = null;
    private promptTransportAttempted = false;
    private promptTransportSettled = false;
    private speedCapabilities: ClaudeSpeedCapabilities = new Set();
    private fastModeRequested = false;
    private fastModeControlId: string | null = null;
    private readonly sessionCredential: {
        apiKeySource: 'pending' | 'ANTHROPIC_API_KEY' | 'apiKeyHelper' | 'none' | 'other' | null;
        tokenSource: 'ANTHROPIC_AUTH_TOKEN' | null;
    } = { apiKeySource: 'pending', tokenSource: null };
    private removePromptTransportAbortListener: (() => void) | null = null;
    private cleanupSpawnArtifacts: (() => Promise<void>) | null = null;
    private resolvePromptTransportOutcome!: (outcome: ClaudeSdkPromptTransportOutcome) => void;
    readonly promptTransportOutcome: Promise<ClaudeSdkPromptTransportOutcome>;

    constructor(
        private readonly ctx: ClaudeSdkQueryContext,
        private readonly config: ClaudeSdkQueryConfig,
    ) {
        this.promptTransportOutcome = new Promise((resolve) => {
            this.resolvePromptTransportOutcome = resolve;
        });
        this.observePromptTransportAbort(this.config.options?.abort);
        this.handlePromise = this.start();
        this.handlePromise.catch((error: unknown) => {
            const failure = error instanceof Error ? error : new Error(String(error));
            this.closePromptSubmissions(failure);
            this.messages.fail(failure);
        });
    }

    [Symbol.asyncIterator](): AsyncIterableIterator<SDKMessage> {
        return this;
    }

    next(): Promise<IteratorResult<SDKMessage>> {
        return this.messages.next();
    }

    async awaitInitialization(): Promise<void> {
        await this.handlePromise;
    }

    readSessionCredentialSource() {
        const { apiKeySource, tokenSource } = this.sessionCredential;
        if (apiKeySource === 'none' && tokenSource) return tokenSource;
        return apiKeySource === 'pending' ? null : apiKeySource;
    }

    hasUnacknowledgedPrompt(): boolean {
        return this.promptSettlement.hasUnacknowledgedSubmission();
    }

    settleForegroundResult(message: SDKMessage) {
        return this.promptSettlement.settleForegroundResult(message);
    }

    /** What this query's launch attached to (`none` unless the host adopted a held Agent for it). */
    async readHeldAgentTurn(): Promise<'none' | 'idle' | 'turn' | 'unknown'> {
        try {
            const handle = await this.handlePromise;
            return await (handle.client.heldAgentTurn ?? 'none');
        } catch {
            return 'none';
        }
    }

    readExitResult(): ClaudeSdkExecResult | null {
        return this.exitResult;
    }

    hasProcessLocalSkillHooks(): boolean {
        return this.processLocalSkillHooks;
    }

    async return(): Promise<IteratorResult<SDKMessage>> {
        await this.dispose();
        return { done: true, value: undefined };
    }

    async throw(error: Error): Promise<IteratorResult<SDKMessage>> {
        this.messages.fail(error);
        await this.dispose();
        throw error;
    }

    /** Without `cancel_queued` Claude goes on by itself with a message it had taken but not yet read. */
    async interrupt(): Promise<void> {
        const handle = this.handle ?? await this.handlePromise;
        await this.writeRecordOrThrow(handle.client, {
            type: 'control_request',
            request: { subtype: 'interrupt', cancel_queued: true },
        });
    }

    async sendUserMessage(
        text: SDKUserMessage['message']['content'],
        uuid?: string,
        options?: Readonly<{
            newTurn?: Readonly<{ isCurrent: () => boolean }>;
            shouldBackgroundTasks?: () => boolean;
        }>,
    ): Promise<ClaudeSdkPromptTransportOutcome> {
        let handle: ClaudeSdkExecClientHandle;
        try {
            handle = await this.handlePromise;
        } catch (error) {
            return {
                kind: 'rejected_before_effect',
                error: error instanceof Error ? error : new Error(String(error)),
            };
        }
        return await this.submitUserPrompt(handle, {
            type: 'user',
            ...(uuid ? { uuid } : {}),
            message: { role: 'user', content: text },
        }, {
            newTurn: options?.newTurn,
            onWritten: () => {
                if (this.promptSubmissionClosed || !options?.shouldBackgroundTasks?.()) return;
                // Claude only acknowledges the user message after reading it. Release
                // the tool boundary as soon as the user record is on the transport.
                void this.requestControl({ subtype: 'background_tasks' }, handle, this.config.options?.abort)
                    .catch(() => this.ctx.logger?.debug('Claude could not background running tasks for Steer now'));
            },
        });
    }

    /** Claude's stdout acknowledgment, rather than a successful write, establishes custody. */
    private async submitUserPrompt(
        handle: ClaudeSdkExecClientHandle,
        message: SDKMessage,
        callbacks: {
            newTurn?: Readonly<{ isCurrent?: () => boolean }>;
            onOutcome?: (outcome: ClaudeSdkPromptTransportOutcome) => void;
            onAttempt?: () => void;
            onWritten?: () => void;
        },
    ): Promise<ClaudeSdkPromptTransportOutcome> {
        const publishOutcome = (outcome: ClaudeSdkPromptTransportOutcome): ClaudeSdkPromptTransportOutcome => {
            callbacks.onOutcome?.(outcome);
            return outcome;
        };
        const signal = this.config.options?.abort;
        if (callbacks.newTurn && message.type === 'user' && !this.promptSubmissionClosed
            && !signal?.aborted && callbacks.newTurn.isCurrent?.() !== false) {
            const write = this.requestFastMode(handle, signal);
            if (write) await write;
        }
        if (callbacks.newTurn?.isCurrent?.() === false) {
            return publishOutcome({
                kind: 'rejected_before_effect', code: 'input_stopped_before_read', retryable: false,
                error: new Error('Claude was stopped before it read this message.'),
            });
        }
        if (this.promptSubmissionClosed instanceof Promise) {
            return publishOutcome({
                kind: 'rejected_before_effect',
                code: STEER_REQUIRES_OWN_TURN,
                error: new Error('Claude SDK query is being retired.'),
            });
        }
        if (this.promptSubmissionClosed || signal?.aborted || message.type !== 'user') {
            return publishOutcome({
                kind: 'rejected_before_effect',
                error: this.promptSubmissionClosed ?? new Error(signal?.aborted
                    ? 'Claude SDK prompt was aborted before submission.'
                    : 'Claude SDK prompt input must be a user record.'),
            });
        }
        const uuid = typeof message.uuid === 'string' && message.uuid.length > 0 ? message.uuid : randomUUID();
        if (this.promptSettlement.hasPendingAcknowledgement(uuid)) {
            return publishOutcome({ kind: 'rejected_before_effect', error: new Error('Claude SDK prompt UUID is already awaiting acknowledgment.') });
        }
        const acknowledged = new Promise<ClaudeSdkPromptTransportOutcome>(resolve => {
            this.promptSettlement.registerSubmission(uuid, outcome => { resolve(publishOutcome(outcome)); });
        });
        const failWrite = (error: unknown): void => {
            this.promptSettlement.settleSubmission(uuid, {
                kind: 'effect_may_have_occurred',
                error: error instanceof Error ? error : new Error(String(error)),
            });
        };
        try {
            callbacks.onAttempt?.();
            void handle.client.writeRecord({ ...message, uuid }, { signal }).then(outcome => {
                if (outcome.kind === 'written') {
                    callbacks.onWritten?.();
                    return;
                }
                this.promptSettlement.settleSubmission(uuid, {
                    kind: outcome.kind === 'rejected_before_write'
                        ? 'rejected_before_effect'
                        : 'effect_may_have_occurred',
                    error: outcome.error,
                });
            }, failWrite);
        } catch (error) {
            failWrite(error);
        }
        return await acknowledged;
    }

    private wantsFastMode(): boolean {
        const selection = this.config.speed?.readSelection();
        return selection?.speed === 'fast' && this.speedCapabilities.has(selection.modelId);
    }

    /** A process with a previous opt-in must never take a new Standard turn. */
    requiresStandardProcess(): boolean {
        return this.fastModeRequested && !this.wantsFastMode();
    }

    private requestFastMode(handle: ClaudeSdkExecClientHandle, signal: AbortSignal | undefined): Promise<void> | undefined {
        if (this.fastModeRequested || !this.wantsFastMode()) return;
        this.fastModeRequested = true;
        // Order the writes on the existing wire. A speed-control reply does not own prompt custody.
        return this.requestControl({ subtype: 'apply_flag_settings', settings: { fastMode: true } }, handle, signal, 'speed')
            .then(() => undefined, () => {
                if (!signal?.aborted) this.config.speed?.onObservation({ speed: 'standard' });
            });
    }

    /** Retire prompt transport while the process may still report background work. */
    closePromptSubmissions(error: Error, receiptStreamDrained = false): void {
        this.promptSubmissionClosed ??= error;
        this.promptSettlement.settlePending(error, receiptStreamDrained);
        this.settlePromptTransport({
            kind: this.promptTransportAttempted && !isClaudeResumeStateMissing(error)
                ? 'effect_may_have_occurred' : 'rejected_before_effect',
            error,
        });
        this.removePromptTransportAbortListener?.();
        this.removePromptTransportAbortListener = null;
    }

    async getContextUsage(): Promise<ClaudeSdkContextUsageResponse> {
        const response = await this.requestControl({ subtype: 'get_context_usage' });
        if (!isRecord(response)) {
            throw new Error('Claude SDK get_context_usage returned an invalid response.');
        }
        return response as ClaudeSdkContextUsageResponse;
    }

    async rewindFiles(userMessageId: string, signal?: AbortSignal): Promise<Readonly<{ canRewind: boolean; skippedLinks?: number }>> {
        const response = await this.requestControl({
            subtype: 'rewind_files', user_message_id: userMessageId, dry_run: false,
        }, undefined, signal);
        if (!isRecord(response) || typeof response.canRewind !== 'boolean'
            || (response.skippedLinks !== undefined && (typeof response.skippedLinks !== 'number'
                || !Number.isSafeInteger(response.skippedLinks) || response.skippedLinks < 0))) {
            throw new Error('Claude SDK rewind_files returned an invalid response.');
        }
        return {
            canRewind: response.canRewind,
            ...(response.skippedLinks === undefined ? {} : { skippedLinks: response.skippedLinks }),
        };
    }

    async setPermissionMode(mode: NonNullable<QueryOptions['permissionMode']>): Promise<void> {
        await this.requestControl({ subtype: 'set_permission_mode', mode });
    }

    async applyFlagSettings(settings: Readonly<{ model?: string | null; effortLevel?: string | null }>, signal?: AbortSignal): Promise<void> {
        await this.requestControl({ subtype: 'apply_flag_settings', settings }, undefined, signal);
    }

    async stopTask(taskId: string, signal?: AbortSignal): Promise<void> {
        await this.requestControl({ subtype: 'stop_task', task_id: taskId }, undefined, signal);
    }

    async reloadSkills(options?: Readonly<{ signal?: AbortSignal }>): Promise<void> {
        options?.signal?.throwIfAborted();
        let waiter!: Readonly<{ resolve(): void; reject(error: Error): void }>;
        const changed = new Promise<void>((resolve, reject) => { waiter = { resolve, reject }; });
        this.commandsChangedWaiters.add(waiter);
        const abort = () => waiter.reject(options?.signal?.reason instanceof Error
            ? options.signal.reason : new Error('Claude skills reload was cancelled.'));
        options?.signal?.addEventListener('abort', abort, { once: true });
        try {
            await Promise.all([this.requestControl({ subtype: 'reload_skills' }), changed]);
        } finally {
            options?.signal?.removeEventListener('abort', abort);
            this.commandsChangedWaiters.delete(waiter);
        }
    }

    dispose(reason?: 'provider-refusal', readSaved?: ReadSavedPrompts): Promise<void> {
        if (this.promptSubmissionClosed instanceof Promise) return this.promptSubmissionClosed;
        const error = new Error('Claude SDK query disposed before prompt acknowledgment.');
        if (reason === 'provider-refusal' && this.promptSubmissionClosed === null) {
            // Seal writes immediately. Keep receiving receipts until the existing host disposal finishes.
            this.promptSubmissionClosed = Promise.resolve().then(() => this.disposeQuery(error, true, readSaved));
            return this.promptSubmissionClosed;
        }
        return this.disposeQuery(error, false);
    }

    private unsubscribeFromRecords(): void {
        if (!this.unsubscribe) return;
        this.unsubscribe();
        this.unsubscribe = null;
        this.config.onObservationLost?.('query_disposed');
    }

    private async disposeQuery(error: Error, drainPromptReceipts: boolean, readSaved?: ReadSavedPrompts): Promise<void> {
        if (!drainPromptReceipts) {
            this.closePromptSubmissions(error);
            this.unsubscribeFromRecords();
        }
        for (const controller of this.controlControllers.values()) {
            controller.abort();
        }
        this.controlControllers.clear();
        this.rejectPendingControlResponses(new Error('Claude SDK query disposed before control response.'));
        const handle = await this.handlePromise.catch(() => this.handle);
        let receiptStreamDrained = false;
        try {
            await handle?.dispose({ code: 'CLAUDE_SDK_QUERY_DISPOSED' });
            if (drainPromptReceipts && handle) {
                // Both promises must have settled at the cutoff owned by host disposal.
                const exit = await Promise.race([handle.process.exit, null]).catch(() => null);
                const stream = await Promise.race([handle.client.closed, false]).catch(() => false);
                receiptStreamDrained = exit?.providerStopped === true && stream === undefined
                    && !this.config.options?.abort?.aborted;
            }
        } catch (failure) {
            this.config.onObservationLost?.('dispose_failed');
            throw failure;
        } finally {
            if (drainPromptReceipts) {
                if (readSaved) {
                    await this.promptSettlement.acceptSavedPrompts(readSaved).catch(() => {
                        this.ctx.logger?.debug('Claude saved prompt evidence unavailable after provider refusal');
                    });
                }
                this.closePromptSubmissions(error, receiptStreamDrained);
                this.unsubscribeFromRecords();
            }
            await this.cleanupSpawnArtifacts?.().catch(() => undefined);
        }
        this.messages.finish();
    }

    private async start(): Promise<ClaudeSdkExecClientHandle> {
        const recordPhase = (phase: string, startedAt: number): void => {
            this.ctx.logger?.debug('Claude startup phase', { phase, elapsedMs: Math.round(performance.now() - startedAt) });
        };
        const materializationStartedAt = performance.now();
        const options = this.config.options ?? {};
        const env = options.getOAuthToken || options.enableFileCheckpointing
            ? {
                ...(options.env ?? {}),
                ...(options.getOAuthToken ? { [CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH_ENV_KEY]: '1' } : {}),
                ...(options.enableFileCheckpointing ? { CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: 'true' } : {}),
            }
            : options.env;
        const materializedMcpConfig = materializeClaudeMcpConfigArgsForSpawn(
            buildClaudeArgs(this.config.prompt, options),
            this.ctx.reportArtifactCleanupFailure,
            ['--mcp-config', '--settings'],
        );
        let startup: ReturnType<typeof materializeClaudeStartupInstructions> | undefined;
        try {
            if (options.appendSystemPromptFile && options.appendSystemPrompt) {
                startup = materializeClaudeStartupInstructions(options.appendSystemPrompt);
            }
        } catch (error) {
            try { await materializedMcpConfig.cleanup(); } catch (cleanupError) {
                throw Object.assign(new AggregateError([error, cleanupError], 'Claude startup preparation failed with incomplete cleanup', { cause: error }), {
          failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'agent.launch'),
        });
            }
            throw error;
        }
        const cleanup = async () => {
            await Promise.all([materializedMcpConfig.cleanup(), startup?.cleanup()]);
        };
        this.cleanupSpawnArtifacts = cleanup;
        recordPhase('config_env_materialization', materializationStartedAt);
        const clientStartedAt = performance.now();
        let handle: ClaudeSdkExecClientHandle;
        try {
            handle = await this.ctx.spawnClient({
                launch: {
                    kind: 'agent-cli',
                    agentId: 'claude',
                    args: [...materializedMcpConfig.args, ...(startup?.args ?? [])],
                    requiredFiles: [...materializedMcpConfig.requiredFiles, ...(startup?.requiredFiles ?? [])],
                    cwd: options.cwd,
                    env,
                },
                transport: {
                    kind: 'stdio',
                    framing: { kind: 'strict-lf-json' },
                },
                protocol: { kind: 'json-stream' },
            }, { signal: options.abort });
        } catch (error) {
            try { await cleanup(); } catch (cleanupError) {
                throw Object.assign(new AggregateError([error, cleanupError], 'Claude startup failed with incomplete cleanup', { cause: error }), {
          failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'agent.launch'),
        });
            }
            throw error;
        }
        recordPhase('sdk_client_ready', clientStartedAt);
        this.handle = handle;
        this.unsubscribe = handle.client.subscribe((record) => {
            // Keep reading native cancellation while a control callback waits.
            void this.handleRecord(record).catch((error: unknown) => {
                if (!this.unsubscribe) return;
                const failure = error instanceof Error ? error : new Error(String(error));
                this.closePromptSubmissions(failure);
                this.rejectPendingControlResponses(failure);
                this.messages.fail(failure);
            });
        });
        let initializing = Boolean(options.onSessionHook);
        handle.process.exit.then(
            async (result) => {
                // Observable before cleanup settles: a retained idle query is never reused once its process exited.
                this.exitResult = result;
                const competingSignInWorkAtExit = this.config.hasCompetingSignInWork?.() ?? false;
                const startupFailure = initializing;
                // The transport can acknowledge before the Agent initializes its Session.
                const clientStartup = startupFailure || this.sessionCredential.apiKeySource === 'pending';
                await cleanup().catch(() => undefined);
                const failure = formatProcessExitFailure(result, clientStartup, Boolean(options.resume));
                if (failure && result.providerStopped && result.exitCode === 1 && !options.abort?.aborted
                    && this.promptSubmissionClosed === null && !isClaudeResumeStateMissing(failure)) {
                    const lastLine = redactStderr(result.stderr).split(/[\r\n]+/u).at(-1)?.trim();
                    const refusal = readClaudeSignInFailure({ type: 'result', is_error: true, result: lastLine });
                    if (refusal?.failureCause.httpStatus === 401) {
                        Object.assign(failure, { failureCause: refusal.failureCause });
                        // Read the native receipts before settling the still-unacknowledged input.
                        const drained = await handle.client.closed.then(() => true, () => false);
                        const readSaved = this.config.readSavedPrompts;
                        const savedEvidenceAvailable = readSaved && await this.promptSettlement.acceptSavedPrompts(readSaved)
                            .catch(() => false);
                        if (drained && savedEvidenceAvailable && this.promptSubmissionClosed === null
                            && !competingSignInWorkAtExit && !this.config.hasCompetingSignInWork?.()) {
                            this.promptSettlement.rejectRefusedForeground(failure);
                        }
                    }
                }
                if (!(this.promptSubmissionClosed instanceof Promise)) {
                    this.closePromptSubmissions(failure ?? createClaudeSdkNoResultError(result));
                }
                this.rejectPendingControlResponses(
                    (startupFailure ? failure ?? createClaudeSdkNoResultError(result, true)
                        : isClaudeResumeStateMissing(failure) ? failure : null) ?? new Error('Claude SDK process exited before control response.'),
                );
                this.config.onProcessExited?.(result);
                if (failure) {
                    this.messages.fail(failure);
                    return;
                }
                this.messages.finish();
            },
            async (error) => {
                await cleanup().catch(() => undefined);
                const failure = error instanceof Error ? error : new Error(String(error));
                this.closePromptSubmissions(failure);
                this.rejectPendingControlResponses(failure);
                this.messages.fail(failure);
            },
        );
        if (options.onSessionHook) {
            const initializeStartedAt = performance.now();
            const response = await this.requestControl({ subtype: 'initialize', hooks: buildClaudeSdkSessionHooks() }, handle, options.abort);
            // The later system/init reports only the API key source, even when Claude is using a bearer token.
            if (isRecord(response) && isRecord(response.account) && response.account.tokenSource === 'ANTHROPIC_AUTH_TOKEN') {
                this.sessionCredential.tokenSource = response.account.tokenSource;
            }
            this.config.onInitialized?.(response);
            const speed = this.config.speed;
            if (speed) {
                this.speedCapabilities = readClaudeSpeedCapabilities(response);
                speed.onInitialize(this.speedCapabilities);
            }
            initializing = false;
            recordPhase('sdk_initialize_reply', initializeStartedAt);
        }
        void this.pumpPrompt(handle, this.config.prompt, options.abort);
        return handle;
    }

    private async pumpPrompt(
        handle: ClaudeSdkExecClientHandle,
        prompt: QueryPrompt,
        signal: AbortSignal | undefined,
    ): Promise<void> {
        if (typeof prompt === 'string') {
            this.settlePromptTransport({
                kind: 'rejected_before_effect',
                error: new Error('Claude SDK exact prompt transport is unavailable for string input.'),
            });
            return;
        }
        let attemptedMessage: SDKMessage | null = null;
        try {
            for await (const message of prompt) {
                if (signal?.aborted) {
                    this.settlePromptTransport({
                        kind: 'rejected_before_effect',
                        error: signal.reason instanceof Error
                            ? signal.reason
                            : new Error('Claude SDK prompt transport was aborted before write.'),
                    });
                    return;
                }
                const outcome = await this.submitUserPrompt(handle, message, {
                    newTurn: {},
                    onAttempt: () => {
                        attemptedMessage = message;
                        this.promptTransportAttempted = true;
                    },
                    onOutcome: outcome => this.settlePromptTransport(outcome),
                });
                if (outcome.kind !== 'accepted') {
                    this.messages.fail(outcome.error);
                    return;
                }
                attemptedMessage = null;
            }
            if (!this.promptTransportAttempted) {
                this.settlePromptTransport({
                    kind: 'rejected_before_effect',
                    error: new Error('Claude SDK prompt stream completed before yielding a prompt record.'),
                });
            }
        } catch (error) {
            const failure = error instanceof Error ? error : new Error(String(error));
            if (attemptedMessage) {
                this.settlePromptTransport({
                    kind: 'effect_may_have_occurred',
                    error: failure,
                });
            } else {
                this.settlePromptTransport({
                    kind: 'rejected_before_effect',
                    error: failure,
                });
            }
            this.messages.fail(failure);
        }
    }

    private settlePromptTransport(outcome: ClaudeSdkPromptTransportOutcome): void {
        if (this.promptTransportSettled) return;
        this.promptTransportSettled = true;
        this.resolvePromptTransportOutcome(outcome);
    }

    private observePromptTransportAbort(signal: AbortSignal | undefined): void {
        if (!signal) return;
        const settleAbortedTransport = (): void => {
            const error = signal.reason instanceof Error
                ? signal.reason
                : new Error('Claude SDK prompt transport was aborted.');
            this.closePromptSubmissions(error);
        };
        if (signal.aborted) {
            settleAbortedTransport();
            return;
        }
        signal.addEventListener('abort', settleAbortedTransport, { once: true });
        this.removePromptTransportAbortListener = () => {
            signal.removeEventListener('abort', settleAbortedTransport);
        };
    }

    private async handleRecord(record: unknown): Promise<void> {
        if (isControlResponseRecord(record)) {
            if (record.response.request_id === this.fastModeControlId) {
                this.fastModeControlId = null;
                if (record.response.subtype === 'error') {
                    this.config.speed?.onObservation({
                        speed: 'standard',
                        ...(record.response.error ? { reason: record.response.error } : {}),
                    });
                }
                return;
            }
            const pending = this.pendingControlResponses.get(record.response.request_id);
            if (!pending) return;
            this.pendingControlResponses.delete(record.response.request_id);
            if (record.response.subtype === 'error') {
                pending.reject(new Error(record.response.error ?? 'Claude SDK control request failed.'));
            } else {
                pending.resolve(record.response.response);
            }
            return;
        }
        if (isControlRequestRecord(record)) {
            await this.handleControlRequest(record);
            return;
        }
        if (isControlCancelRecord(record)) {
            const controller = this.controlControllers.get(record.request_id);
            controller?.abort();
            this.controlControllers.delete(record.request_id);
            return;
        }
        if (!isSdkMessage(record)) return;
        this.observeHookSkillResult(record);
        const firstSessionInit = this.sessionCredential.apiKeySource === 'pending' && record.type === 'system' && record.subtype === 'init';
        if (firstSessionInit) {
            const source = record.apiKeySource;
            this.sessionCredential.apiKeySource = source === 'ANTHROPIC_API_KEY' || source === 'apiKeyHelper' || source === 'none' ? source
                : typeof source === 'string' ? 'other' : null;
        }
        // Claude exits right after this result; the exit reports the missing conversation with its own code.
        if (this.config.options?.resume && this.sessionCredential.apiKeySource === 'pending' && isMissingConversationResult(record)) return;
        this.promptSettlement.observeMessage(record, this.promptSubmissionClosed instanceof Promise);
        const speedControls = this.config.speed;
        if (speedControls && this.fastModeRequested && record.type === 'result' && isClaudePrimaryNativeActivity(record)) {
            const origin = isRecord(record.origin) ? record.origin.kind : undefined;
            if (record.isSynthetic !== true && origin !== 'task-notification' && origin !== 'peer') {
                const speed = readClaudeSpeedObservation(record);
                if (speed) speedControls.onObservation(speed);
            }
        }
        // Preserve protocol observations; runtime projection owns visibility and distinguishes
        // stdout acknowledgments from ordered native transcript facts.
        if (record.type === 'system' && record.subtype === 'commands_changed') {
            for (const waiter of this.commandsChangedWaiters) waiter.resolve();
        }
        this.config.onMessageReceived?.(record);
        this.messages.enqueue(record);
    }

    private async requestControl(
        request: OutboundControlRequest,
        startedHandle?: ClaudeSdkExecClientHandle,
        signal?: AbortSignal,
        writeOnly?: 'speed',
    ): Promise<unknown> {
        signal?.throwIfAborted();
        const handle = startedHandle ?? await this.handlePromise;
        signal?.throwIfAborted();
        this.controlRequestSequence += 1;
        const requestId = `claude-sdk-control-${this.controlRequestSequence}`;
        const record = { type: 'control_request', request_id: requestId, request };
        if (writeOnly === 'speed') {
            this.fastModeControlId = requestId;
            try {
                await this.writeRecordOrThrow(handle.client, record, { signal });
            } catch (error) {
                this.fastModeControlId = null;
                throw error;
            }
            return;
        }
        const response = new Promise<unknown>((resolve, reject) => {
            this.pendingControlResponses.set(requestId, { resolve, reject });
        });
        const abort = () => this.pendingControlResponses.get(requestId)?.reject(signal?.reason);
        signal?.addEventListener('abort', abort, { once: true });
        try {
            const written = this.writeRecordOrThrow(handle.client, record, { signal }).catch((error: unknown) => {
                // A closed child pipe can reject the write before stderr and the exit status
                // arrive. Initialization already waits on the child exit through its response.
                if (request.subtype !== 'initialize' || !isClosedControlWrite(error, true)) throw error;
            });
            const [, result] = await Promise.all([written, response]);
            return result;
        } finally {
            signal?.removeEventListener('abort', abort);
            this.pendingControlResponses.delete(requestId);
        }
    }

    private rejectPendingControlResponses(error: Error): void {
        for (const pending of this.pendingControlResponses.values()) {
            pending.reject(error);
        }
        this.pendingControlResponses.clear();
        for (const waiter of this.commandsChangedWaiters) waiter.reject(error);
        this.commandsChangedWaiters.clear();
    }

    private async writeRecordOrThrow(
        client: ClaudeSdkJsonStreamClient,
        record: unknown,
        options?: { signal?: AbortSignal },
    ): Promise<void> {
        const outcome = await client.writeRecord(record, options);
        if (outcome.kind !== 'written') {
            throw outcome.error;
        }
    }

    private observeHookSkillResult(record: SDKMessage): void {
        if (this.pendingHookSkills.size === 0 || record.type !== 'user' || record.isReplay === true
            || !isRecord(record.message) || !Array.isArray(record.message.content)) return;
        for (const item of record.message.content) {
            if (!isRecord(item) || item.type !== 'tool_result' || typeof item.tool_use_id !== 'string'
                || !this.pendingHookSkills.delete(item.tool_use_id)) continue;
            if (item.is_error !== true && isRecord(record.tool_use_result) && record.tool_use_result.success === true) {
                this.processLocalSkillHooks = true;
                this.pendingHookSkills.clear();
                return;
            }
        }
    }

    private async handleControlRequest(record: ControlRequestRecord): Promise<void> {
        const handle = this.handle;
        if (!handle) return;
        const controller = new AbortController();
        this.controlControllers.set(record.request_id, controller);
        try {
            let publicationFailure: Error | undefined;
            let response: ControlResponseRecord['response'];
            try {
                if (record.request.subtype === 'hook_callback'
                    && record.request.callback_id === CLAUDE_SDK_SESSION_HOOK_CALLBACK_ID && isRecord(record.request.input)
                    && record.request.input.hook_event_name === 'UserPromptSubmit') {
                    try {
                        await this.config.options?.beforePromptGeneration?.({ signal: controller.signal });
                    } catch (error) {
                        publicationFailure = error instanceof Error ? error : new Error('Accepted Turn publication failed');
                    }
                }
                response = {
                    subtype: 'success',
                    request_id: record.request_id,
                    // A hook error is non-blocking in Claude. Refuse generation explicitly
                    // when the accepted Turn could not be published.
                    response: publicationFailure
                        ? { continue: false, stopReason: 'Happier could not publish the accepted Turn.' }
                        : await this.processControlRequest(record, controller.signal),
                };
            } catch (error) {
                response = {
                    subtype: 'error',
                    request_id: record.request_id,
                    // Keep private observation errors out of native hook output and transcripts.
                    error: record.request.subtype === 'hook_callback'
                        ? 'Claude SDK session hook observation failed.'
                        : error instanceof Error ? error.message : String(error),
                };
            }
            // Native cancellation has abandoned this callback; it expects no late reply.
            if (!this.unsubscribe) return;
            if (controller.signal.aborted && record.request.subtype === 'hook_callback') return;
            const request = record.request;
            // Claude 2.1.358 identifies a hook-bearing Skill before executing it.
            // Keep the process only once the matching Skill result confirms it launched.
            if (!this.processLocalSkillHooks && !controller.signal.aborted && request.subtype === 'can_use_tool'
                && request.tool_name === 'Skill' && typeof request.tool_use_id === 'string'
                && request.suppress_always_allow_rule === true && request.decision_reason_type === 'other'
                && request.decision_reason === 'This skill has hooks that can run commands for the rest of the session.'
                && isRecord(response.response) && response.response.behavior === 'allow') {
                this.pendingHookSkills.add(request.tool_use_id);
            }
            try {
                await this.writeRecordOrThrow(handle.client, { type: 'control_response', response });
            } catch (error) {
                // Exit or stdout EOF hands settlement to the child exit handler. A broken
                // stdin alone can occur while Claude is still alive and waiting for input.
                if (handle.status === 'exited' || isClosedControlWrite(error)) return;
                throw error;
            }
            if (publicationFailure) throw publicationFailure;
        } finally {
            this.controlControllers.delete(record.request_id);
        }
    }

    private async processControlRequest(
        record: ControlRequestRecord,
        signal: AbortSignal,
    ): Promise<PermissionResult | OAuthTokenRefreshResult | Awaited<ReturnType<McpElicitationCallback>> | Readonly<Record<string, never>>> {
        if (record.request.subtype === 'hook_callback') {
            const onSessionHook = this.config.options?.onSessionHook;
            if (!onSessionHook || record.request.callback_id !== CLAUDE_SDK_SESSION_HOOK_CALLBACK_ID || !isRecord(record.request.input)) {
                throw new Error('Unknown Claude SDK session hook callback.');
            }
            await onSessionHook({
                ...record.request.input,
                ...(typeof record.request.tool_use_id === 'string' ? { tool_use_id: record.request.tool_use_id } : {}),
            }, { signal });
            return {};
        }
        if (record.request.subtype === 'oauth_token_refresh') {
            const getOAuthToken: GetOAuthTokenCallback | undefined = this.config.options?.getOAuthToken;
            if (!getOAuthToken) {
                throw new Error('getOAuthToken callback is not provided.');
            }
            return { accessToken: await getOAuthToken({ signal }) };
        }
        if (record.request.subtype === 'can_use_tool') {
            const canCallTool: CanCallToolCallback | undefined = this.config.options?.canCallTool;
            if (!canCallTool) {
                throw new Error('canCallTool callback is not provided.');
            }
            const toolName = typeof record.request.tool_name === 'string' ? record.request.tool_name : '';
            const agentId = readSessionHookSidechainAgentId(record.request);
            const onPermissionAbort = this.config.options?.onPermissionAbort;
            const toolUseId = typeof record.request.tool_use_id === 'string' ? record.request.tool_use_id : undefined;
            const reasonType = record.request.decision_reason_type;
            const decisionReason = typeof record.request.decision_reason === 'string' ? record.request.decision_reason.trim() : '';
            const requiresUser = record.request.requires_user_interaction === true;
            // Claude uses safetyCheck for several safeguards. A hook's reason text cannot classify the request.
            const removalSafetyCheck = reasonType === 'safetyCheck' && !requiresUser && toolName === 'Bash'
                && /^(?:Dangerous rm(?:dir)? operation\b|This command could not be (?:fully )?checked for dangerous rm operations\b|Checking this command took too long, and it may remove files\b)/.test(decisionReason);
            const restrictEditGrant = reasonType === 'workingDir' || reasonType === 'safetyCheck';
            const requireExplicitApproval = requiresUser
                || record.request.suppress_always_allow_rule === true
                || reasonType === 'rule' || reasonType === 'safetyCheck'
                || (reasonType === 'hook' && record.request.decision_reason_hook_event === 'PreToolUse');
            return canCallTool(toolName, normalizeToolInput(record.request.input), {
                requestId: record.request_id,
                signal,
                ...(onPermissionAbort ? { onPermissionAbort: () => onPermissionAbort(agentId) } : {}),
                ...(toolUseId ? { toolUseId } : {}),
                ...(agentId ? { agentId } : {}),
                ...(requireExplicitApproval ? { requireExplicitApproval: true } : {}),
                ...(decisionReason ? { decisionReason } : {}),
                ...(removalSafetyCheck ? { removalSafetyCheck: true } : {}),
                ...(restrictEditGrant ? { allowSessionEditGrant: false } : {}),
                ...(Array.isArray(record.request.permission_suggestions)
                    ? { permissionSuggestions: record.request.permission_suggestions } : {}),
            });
        }
        if (record.request.subtype === 'elicitation') {
            // Claude's own SDK also declines a question nobody here can show.
            return await this.config.options?.onMcpElicitation?.(record.request, { requestId: record.request_id, signal })
                ?? { action: 'decline' };
        }
        throw new Error(`Unsupported control request subtype: ${record.request.subtype}`);
    }
}

export function query(
    ctx: Readonly<{ agentRuntime: Readonly<{ exec: ClaudeSdkQueryContext }> }>,
    config: ClaudeSdkQueryConfig,
): ClaudeSdkQuery {
    return queryWithContext(ctx.agentRuntime.exec, config);
}

export function queryWithContext(
    ctx: ClaudeSdkQueryContext,
    config: Parameters<typeof query>[1],
): ClaudeSdkQuery {
    return new ClaudeSdkQuery(ctx, config);
}
