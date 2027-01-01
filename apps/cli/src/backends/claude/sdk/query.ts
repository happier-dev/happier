/**
 * Main query implementation for Claude Code SDK
 * Handles spawning Claude process and managing message streams
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { Stream } from './stream'
import {
    type QueryOptions,
    type QueryPrompt,
    type SDKMessage,
    type ControlResponseHandler,
    type SDKControlRequest,
    type ControlRequest,
    type SDKControlResponse,
    type CanCallToolCallback,
    type CanUseToolControlRequest,
    type CanUseToolControlResponse,
    type ControlCancelRequest,
    type PermissionResult,
    AbortError,
    ClaudeNativeProviderExitUnverifiedError
} from './types'
import { getDefaultClaudeCodePath, getCleanEnv, logDebug, streamToStdin } from './utils'
import type { Writable } from 'node:stream'
import { logger } from '@/ui/logger'
import { createManagedChildProcess } from '@/subprocess/supervision/managedChildProcess'
import { resolveJavaScriptRuntimeExecutable } from '@/runtime/js/resolveJavaScriptRuntimeExecutable'
import { buildMissingJavaScriptRuntimeMessage } from '@/runtime/js/buildMissingJavaScriptRuntimeMessage'
import { prepareClaudeSubprocessEnv } from '@/backends/claude/spawn/buildClaudeSubprocessEnv'
import { applyEnvVarOverrides, buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv'
import { resolveClaudeLaunchSettingsOverlayArg } from '@/backends/claude/utils/resolveClaudeLaunchSettingsOverlay'
import { spawnBackgroundSync, resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process'
import { resolveExistingManagedJavaScriptRuntimeCommand } from '@happier-dev/cli-common/providers'
import { killProcessTree } from '@/agent/runtime/process/killProcessTree'
import { logClaudeRuntimeAuthEnvDiagnostic } from '@/backends/claude/spawn/logClaudeRuntimeAuthEnvDiagnostic'
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers'
import { resolveCliRuntimeAssetPath } from '@/runtime/assets/resolveCliRuntimeAssetPath'
import { isNativeProcessExited, isProviderInLauncher } from '../../../../scripts/native_process_exit.cjs'

/**
 * Query class manages Claude Code process interaction
 */
export class Query implements AsyncIterableIterator<SDKMessage> {
    private pendingControlResponses = new Map<string, ControlResponseHandler>()
    private cancelControllers = new Map<string, AbortController>()
    private sdkMessages: AsyncIterableIterator<SDKMessage>
    private inputStream = new Stream<SDKMessage>()
    private canCallTool?: CanCallToolCallback
    /**
     * Optional callback fired for every non-control message as soon as it's read from stdout.
     * This is invoked before enqueuing into the iterator stream so callers can forward messages
     * even when the AsyncIterable consumer is blocked.
     */
    onMessageReceived?: (message: SDKMessage) => void

    constructor(
        private childStdin: Writable | null,
        private childStdout: NodeJS.ReadableStream,
        private processExitPromise: Promise<void>,
        canCallTool?: CanCallToolCallback,
        onMessageReceived?: (message: SDKMessage) => void,
        private disposeProcess?: () => Promise<void>,
    ) {
        this.canCallTool = canCallTool
        this.onMessageReceived = onMessageReceived
        this.readMessages()
        this.sdkMessages = this.readSdkMessages()
    }

    /**
     * Set an error on the stream
     */
    setError(error: Error): void {
        this.inputStream.error(error)
    }

    /**
     * AsyncIterableIterator implementation
     */
    next(...args: [] | [undefined]): Promise<IteratorResult<SDKMessage>> {
        return this.sdkMessages.next(...args)
    }

    async return(value?: unknown): Promise<IteratorResult<SDKMessage>> {
        await this.disposeProcess?.()
        if (this.sdkMessages.return) {
            return this.sdkMessages.return(value)
        }
        return Promise.resolve({ done: true, value: undefined })
    }

    throw(e: any): Promise<IteratorResult<SDKMessage>> {
        if (this.sdkMessages.throw) {
            return this.sdkMessages.throw(e)
        }
        return Promise.reject(e)
    }

    [Symbol.asyncIterator](): AsyncIterableIterator<SDKMessage> {
        return this
    }

    /**
     * Read messages from Claude process stdout
     */
    private async readMessages(): Promise<void> {
        const rl = createInterface({ input: this.childStdout })

        try {
            for await (const line of rl) {
                if (line.trim()) {
                    try {
                        const message = JSON.parse(line) as SDKMessage | SDKControlResponse

                        if (message.type === 'control_response') {
                            const controlResponse = message as SDKControlResponse
                            const handler = this.pendingControlResponses.get(controlResponse.response.request_id)
                            if (handler) {
                                handler(controlResponse.response)
                            }
                            continue
                        } else if (message.type === 'control_request') {
                            await this.handleControlRequest(message as unknown as CanUseToolControlRequest)
                            continue
                        } else if (message.type === 'control_cancel_request') {
                            this.handleControlCancelRequest(message as unknown as ControlCancelRequest)
                            continue
                        }

                        try {
                            this.onMessageReceived?.(message)
                        } catch (e) {
                            logDebug(`onMessageReceived callback error: ${e}`)
                        }
                        this.inputStream.enqueue(message)
                    } catch (e) {
                        const trimmed = line.trim()
                        if (!trimmed) continue

                        const lower = trimmed.toLowerCase()
                        if (lower.includes('not logged in') || lower.includes('/login')) {
                            throw new Error(
                                `Claude Code is not logged in on this machine. Run "claude auth login" and then restart the session.\n\nClaude output: ${trimmed}`,
                            )
                        }

                        throw new Error(
                            `Claude Code emitted non-JSON output in stream-json mode. This usually means the CLI is not configured correctly for headless use.\n\nClaude output: ${trimmed}`,
                        )
                    }
                }
            }
            await this.processExitPromise
        } catch (error) {
            this.inputStream.error(error as Error)
        } finally {
            this.inputStream.done()
            this.cleanupControllers()
            rl.close()
        }
    }

    /**
     * Async generator for SDK messages
     */
    private async *readSdkMessages(): AsyncIterableIterator<SDKMessage> {
        for await (const message of this.inputStream) {
            yield message
        }
    }

    /**
     * Send interrupt request to Claude
     */
    async interrupt(): Promise<void> {
        if (!this.childStdin) {
            throw new Error('Interrupt requires --input-format stream-json')
        }

        await this.request({
            subtype: 'interrupt'
        }, this.childStdin)
    }

    /**
     * Send control request to Claude process
     */
    private request(request: ControlRequest, childStdin: Writable): Promise<SDKControlResponse['response']> {
        const requestId = Math.random().toString(36).substring(2, 15)
        const sdkRequest: SDKControlRequest = {
            request_id: requestId,
            type: 'control_request',
            request
        }

        return new Promise((resolve, reject) => {
            this.pendingControlResponses.set(requestId, (response) => {
                if (response.subtype === 'success') {
                    resolve(response)
                } else {
                    reject(new Error(response.error))
                }
            })

            childStdin.write(JSON.stringify(sdkRequest) + '\n')
        })
    }

    /**
     * Handle incoming control requests for tool permissions
     * Replicates the exact logic from the SDK's handleControlRequest method
     */
    private async handleControlRequest(request: CanUseToolControlRequest): Promise<void> {
        if (!this.childStdin) {
            logDebug('Cannot handle control request - no stdin available')
            return
        }

        const controller = new AbortController()
        this.cancelControllers.set(request.request_id, controller)

        try {
            const response = await this.processControlRequest(request, controller.signal)
            const controlResponse: CanUseToolControlResponse = {
                type: 'control_response',
                response: {
                    subtype: 'success',
                    request_id: request.request_id,
                    response
                }
            }
            this.childStdin.write(JSON.stringify(controlResponse) + '\n')
        } catch (error) {
            const controlErrorResponse: CanUseToolControlResponse = {
                type: 'control_response',
                response: {
                    subtype: 'error',
                    request_id: request.request_id,
                    error: error instanceof Error ? error.message : String(error)
                }
            }
            this.childStdin.write(JSON.stringify(controlErrorResponse) + '\n')
        } finally {
            this.cancelControllers.delete(request.request_id)
        }
    }

    /**
     * Handle control cancel requests
     * Replicates the exact logic from the SDK's handleControlCancelRequest method
     */
    private handleControlCancelRequest(request: ControlCancelRequest): void {
        const controller = this.cancelControllers.get(request.request_id)
        if (controller) {
            controller.abort()
            this.cancelControllers.delete(request.request_id)
        }
    }

    /**
     * Process control requests based on subtype
     * Replicates the exact logic from the SDK's processControlRequest method
     */
    private async processControlRequest(request: CanUseToolControlRequest, signal: AbortSignal): Promise<PermissionResult> {
        if (request.request.subtype === 'can_use_tool') {
            if (!this.canCallTool) {
                throw new Error('canCallTool callback is not provided.')
            }
            const toolUseId = readNonBlankOpaqueIdentifier(request.request.tool_use_id)
            if (!toolUseId) {
                throw new Error('Cannot apply a permission decision without a canonical tool-use ID')
            }
            const agentId = readNonBlankOpaqueIdentifier(request.request.agent_id ?? request.request.agentId)
            const { permission_suggestions, blocked_path, decision_reason } = request.request
            const requestedByHook = request.request.decision_reason_type === 'hook'
            const requireExplicitApproval = request.request.requires_user_interaction === true
                || request.request.suppress_always_allow_rule === true
                || request.request.decision_reason_type === 'rule'
                || (requestedByHook
                    && request.request.decision_reason_hook_event === 'PreToolUse')
            return this.canCallTool(request.request.tool_name, request.request.input, {
                signal,
                toolUseId,
                ...(agentId ? { agentId } : {}),
                ...(Array.isArray(permission_suggestions) ? { suggestions: permission_suggestions } : {}),
                ...(typeof blocked_path === 'string' ? { blockedPath: blocked_path } : {}),
                ...(typeof decision_reason === 'string' ? { decisionReason: decision_reason } : {}),
                ...(requireExplicitApproval ? { requireExplicitApproval: true } : {}),
                ...(requestedByHook ? { requestedByHook: true } : {}),
            })
        }
        
        throw new Error('Unsupported control request subtype: ' + request.request.subtype)
    }

    /**
     * Cleanup method to abort all pending control requests
     */
    private cleanupControllers(): void {
        for (const [requestId, controller] of this.cancelControllers.entries()) {
            controller.abort()
            this.cancelControllers.delete(requestId)
        }
    }
}

/**
 * Main query function to interact with Claude Code
 */
export function query(config: {
    prompt: QueryPrompt
    options?: QueryOptions
    onMessageReceived?: (message: SDKMessage) => void
    /** Fires after actual child exit and private IPC drainage, never a spawn/transport error. */
    onProcessExited?: (evidence: Readonly<{
        signal: NodeJS.Signals | null
        processTreeStopped: boolean
        nativeExited: boolean
    }>) => void | Promise<void>
}): Query {
	    const {
	        prompt,
	        options: {
	            appendSystemPrompt,
	            customSystemPrompt,
	            cwd,
	            executable = resolveJavaScriptRuntimeExecutable({
                isBunRuntime: typeof process.versions.bun === 'string',
              }),
	            executableArgs = [],
	            maxTurns,
	            pathToClaudeCodeExecutable = getDefaultClaudeCodePath(),
	            permissionMode = 'default',
	            forcePermissionMode = false,
	            continue: continueConversation,
	            resume,
	            model,
	            fallbackModel,
	            strictMcpConfig,
	            includeHookEvents,
	            canCallTool,
	            settingsPath,
	            settingsOverlayPath,
	            extraArgs,
	            env,
	            unsetEnv,
	            stderr,
	        } = {}
	    } = config

    const envOverlay = env ?? {}
    const isCommandOnly = pathToClaudeCodeExecutable === 'claude'
    const baseEnv = isCommandOnly ? getCleanEnv() : process.env
    const spawnEnv = prepareClaudeSubprocessEnv({ baseEnv, envOverlay, unsetEnv })

    // Build command arguments
    const args = ['--output-format', 'stream-json', '--verbose']

    if (customSystemPrompt) args.push('--system-prompt', customSystemPrompt)
    if (appendSystemPrompt) args.push('--append-system-prompt', appendSystemPrompt)
    if (maxTurns) args.push('--max-turns', maxTurns.toString())
    if (model) args.push('--model', model)
    if (canCallTool) {
        if (typeof prompt === 'string') {
            throw new Error('canCallTool callback requires --input-format stream-json. Please set prompt as an AsyncIterable.')
        }
        args.push('--permission-prompt-tool', 'stdio')
    }
	    if (continueConversation) args.push('--continue')
	    if (resume) args.push('--resume', resume)
	    if (strictMcpConfig) args.push('--strict-mcp-config')
	    if (includeHookEvents) args.push('--include-hook-events')
	    // Omit `--permission-mode default` so the Claude CLI honors the user's
	    // `permissions.defaultMode` from `.claude/settings.json` (user/project/local).
	    // Any non-'default' mode still wins, overriding settings.json as before.
	    if (permissionMode && (forcePermissionMode || permissionMode !== 'default')) {
	        args.push('--permission-mode', permissionMode)
	    }

	    if (fallbackModel) {
        if (model && fallbackModel === model) {
            throw new Error('Fallback model cannot be the same as the main model. Please specify a different model for fallbackModel option.')
        }
        args.push('--fallback-model', fallbackModel)
	    }

	    if (Array.isArray(extraArgs) && extraArgs.length > 0) {
	        // Forward raw args before the prompt/positional payload is appended.
	        args.push(...extraArgs);
	    }

        const settingsOverlay = resolveClaudeLaunchSettingsOverlayArg({
            args,
            settingsPath,
            overlayPath: settingsOverlayPath,
            launchSettings: {},
            cwd: cwd,
            env: applyEnvVarOverrides(buildEffectiveProcessEnv(baseEnv, envOverlay, unsetEnv), spawnEnv),
        })
	    if (settingsOverlay) args.push('--settings', settingsOverlay)

	    // Handle prompt input
	    if (typeof prompt === 'string') {
	        args.push('--print', prompt.trim())
	    } else {
        args.push('--input-format', 'stream-json')
    }

    // Determine how to spawn Claude Code
    // - If it's a .js/.cjs file → spawn the resolved JS runtime with [path, ...args]
    // - If it's just 'claude' command → resolve + wrap on Windows (PATHEXT .cmd/.bat)
    // - If it's a full path to binary → spawn(path, args)
    const isJsFile = pathToClaudeCodeExecutable.endsWith('.js') || pathToClaudeCodeExecutable.endsWith('.cjs')
    const isFirstPartyWrapper = pathToClaudeCodeExecutable === resolveCliRuntimeAssetPath('scripts', 'claude_remote_launcher.cjs')
    const isBunRuntime = typeof process.versions.bun === 'string'
    const resolvedExecutable =
      executable === 'node'
        ? isBunRuntime
          ? resolveExistingManagedJavaScriptRuntimeCommand(process.env)
          : resolveJavaScriptRuntimeExecutable({ isBunRuntime })
        : executable

    // Validate executable path (skip for command-only mode)
    if (!isCommandOnly && !existsSync(pathToClaudeCodeExecutable)) {
        throw new ReferenceError(`Claude Code executable not found at ${pathToClaudeCodeExecutable}. Is options.pathToClaudeCodeExecutable set?`)
    }

    // Fail closed if no JavaScript runtime is available (binary-safe runtime contract)
    if (isJsFile && !resolvedExecutable) {
        throw new ReferenceError(buildMissingJavaScriptRuntimeMessage('Claude Code'))
    }

    const spawnCommand = isJsFile ? resolvedExecutable! : pathToClaudeCodeExecutable
    const spawnArgs = isJsFile
        ? [...executableArgs, pathToClaudeCodeExecutable, ...args]
        : args

    // Spawn Claude Code process
    // Use clean env for global claude to avoid local node_modules/.bin taking precedence
    logClaudeRuntimeAuthEnvDiagnostic({
        logPrefix: 'claudeSdkQuery',
        sessionId: null,
        startFrom: resume ?? null,
        runnerEnv: process.env,
        childEnv: spawnEnv,
    });
    logDebug(`Spawning Claude Code process: ${spawnCommand} ${spawnArgs.join(' ')} (using ${isCommandOnly ? 'clean' : 'normal'} env)`)

    const invocation = resolveWindowsCommandInvocation({
        command: spawnCommand,
        args: spawnArgs,
        env: spawnEnv,
    });

    const child = spawn(invocation.command, invocation.args, {
        cwd,
        stdio: isFirstPartyWrapper ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'],
        signal: config.options?.abort,
        env: spawnEnv,
        windowsHide: true,
        detached: process.platform !== 'win32',
        ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    }) as ChildProcessWithoutNullStreams
    const managedChild = createManagedChildProcess(child)
    let nativeExited = false
    let providerInLauncher = false
    child.on('message', (message: unknown) => {
        if (isNativeProcessExited(message)) nativeExited = true
        if (isFirstPartyWrapper && isProviderInLauncher(message)) providerInLauncher = true
    })
    const processChannelClosedPromise = isFirstPartyWrapper && child.connected
        ? new Promise<void>((resolve) => { child.once('disconnect', resolve) })
        : Promise.resolve()

    // Handle stdin
    let childStdin: Writable | null = null
    if (typeof prompt === 'string') {
        child.stdin.end()
    } else {
        childStdin = child.stdin
    }

    // Always drain stderr to avoid deadlocks when Claude (or wrappers) are chatty.
    // Only print when DEBUG is enabled to keep normal output clean.
    child.stderr.on('data', (data) => {
        try {
            stderr?.(data.toString())
        } catch {
            // ignore
        }
        if (process.env.DEBUG) {
            console.error('Claude Code stderr:', data.toString())
        }
    })

    // Setup cleanup
    let cleanupStarted = false
    let cleanupPromise: ReturnType<typeof killProcessTree> | null = null
    const cleanup = (): ReturnType<typeof killProcessTree> => {
        if (cleanupPromise) return cleanupPromise
        if (cleanupStarted) return Promise.resolve({ rootObservedAlive: false })
        cleanupStarted = true
        cleanupPromise = killProcessTree(child, { graceMs: 250 })
        return cleanupPromise
    }
    const cleanupInBackground = (): void => {
        void cleanup().catch((error) => {
            logger.infoFile('[claude-sdk-query] Owned provider cleanup failed', error)
        })
    }
    const cleanupOnExit = () => {
        if (cleanupStarted) return
        cleanupStarted = true

        if (!child.pid) return

        if (process.platform === 'win32') {
            try {
                const result = spawnBackgroundSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' })
                if (!result.error && result.status === 0) return
            } catch {
                // ignore and fall back to a direct child signal
            }

            try {
                child.kill('SIGTERM')
            } catch {
                // ignore
            }
            return
        }

        try {
            process.kill(-child.pid, 'SIGTERM')
        } catch {
            try {
                child.kill('SIGTERM')
            } catch {
                // ignore
            }
        }
    }

    config.options?.abort?.addEventListener('abort', cleanupInBackground)
    const cleanupOnSigterm = () => cleanupInBackground()
    const cleanupOnSigint = () => cleanupInBackground()
    process.on('SIGTERM', cleanupOnSigterm)
    process.on('SIGINT', cleanupOnSigint)
    process.on('exit', cleanupOnExit)

    let processExitObservationError: Error | null = null
    const processClosedPromise = new Promise<void>((resolve) => {
        child.once('close', resolve)
    })
    // A native descendant can keep inherited pipes open after its wrapper exits. Observe
    // ownership at exit, independently of stream drainage, so unverified death can fail closed.
    const processExitObservationPromise = managedChild.waitForTermination().then(async (event) => {
        if (event.type === 'spawn_error') return
        await processChannelClosedPromise
        // An actual exit of a launcher that imported the provider is the provider's physical exit.
        if (event.type === 'exited' || event.type === 'signaled') nativeExited ||= providerInLauncher
        const processTreeStopped = cleanupPromise
            ? await cleanupPromise.then((result) => result.rootObservedAlive, () => false)
            : false
        // Proven normal/tree exits still drain buffered messages before retiring activity.
        // Only an unverified abrupt exit must surface before inherited pipes close.
        if ((event.type === 'exited' && !isFirstPartyWrapper) || nativeExited || processTreeStopped) await processClosedPromise
        try {
            await config.onProcessExited?.({ signal: event.type === 'signaled' ? event.signal : null, processTreeStopped, nativeExited })
        } catch (error) {
            processExitObservationError = error instanceof Error ? error : new Error(String(error))
            if (!(error instanceof ClaudeNativeProviderExitUnverifiedError)) {
                logger.debug('[claude-sdk-query] Provider process-exit observation failed', error)
            }
            query.setError(processExitObservationError)
        }
    })

    // Handle process exit
    const processExitPromise = managedChild.waitForTermination().then(async (event) => {
        await processExitObservationPromise
        if (processExitObservationError) return
        await processClosedPromise
        if (config.options?.abort?.aborted) {
            query.setError(new AbortError('Claude Code process aborted by user'))
            return
        }

        if (event.type === 'exited') {
            if (event.code !== 0) {
                query.setError(new Error(`Claude Code process exited with code ${event.code}`))
            }
            return
        }

        if (event.type === 'signaled') {
            query.setError(new Error(`Claude Code process terminated with signal ${event.signal}`))
            return
        }

        if (event.type === 'spawn_error') {
            query.setError(new Error(`Failed to spawn Claude Code process: ${event.errorMessage}`))
            return
        }
    })

    // Create query instance
    const query = new Query(childStdin, child.stdout, processExitPromise, canCallTool, config.onMessageReceived, async () => {
        try {
            await cleanup()
        } catch (error) {
            if (processExitObservationError) {
                throw new AggregateError([processExitObservationError, error], 'Claude process exit was unverified and cleanup failed', { cause: processExitObservationError })
            }
            throw error
        }
        await processExitObservationPromise
        if (processExitObservationError) throw processExitObservationError
        await processClosedPromise
    })

    // Keep the stdin pump inside the Query failure lifecycle. A rejected transport must surface
    // through the returned AsyncIterable instead of becoming an unobserved fire-and-forget task.
    if (typeof prompt !== 'string') {
        void streamToStdin(
            prompt,
            child.stdin,
            config.options?.abort,
        ).catch((error: unknown) => {
            query.setError(error instanceof Error ? error : new Error(String(error)))
            cleanupInBackground()
        })
    }

    // Handle process errors
    child.on('error', (error) => {
        if (config.options?.abort?.aborted) {
            query.setError(new AbortError('Claude Code process aborted by user'))
        } else {
            query.setError(new Error(`Failed to spawn Claude Code process: ${error.message}`))
        }
    })

    // Cleanup on exit
    processExitPromise.finally(() => {
        cleanupInBackground()
        config.options?.abort?.removeEventListener('abort', cleanupInBackground)
        process.off('SIGTERM', cleanupOnSigterm)
        process.off('SIGINT', cleanupOnSigint)
        process.off('exit', cleanupOnExit)
    })

    return query
}
