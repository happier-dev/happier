import { stripVTControlCharacters } from 'node:util';

import { PluginError } from '@happier-dev/plugin-sdk';
import { buildAgentProviderLimitDiagnostic } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService, PluginExecSpawnRequest, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';

export type KiloCloudReceipt = Readonly<{ cloudAgentSessionId: string; messageId: string }>;
export type KiloCloudFrame = Readonly<{ streamEventType: string; data?: unknown }>;
type KiloCloudStatus = 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';

// Kilo 7.8.40 and 7.11.3 render these vendor-authored diagnostics to stderr. Keep the
// fixed messages and numeric HTTP statuses without exposing arbitrary stderr.
const diagnosticCodes = {
    'Kilo credentials are required; run `kilo auth login`': 'credentials_missing',
    'Kilo credentials could not be read': 'credentials_unavailable',
    'Sign in to Kilo to use hosted sessions': 'credentials_missing',
    'Kilo hosted session authentication is temporarily unavailable; try again': 'credentials_unavailable',
    'Kilo refused hosted session access; check your account and organization permissions': 'agent_forbidden',
    'Authorize the selected organization to use hosted sessions': 'invalid_organization',
    'Kilo organization ID must be a valid UUID': 'invalid_organization',
    'Kilo credentials or organization were rejected by the model catalog': 'catalog_unauthorized',
    'Unable to reach the Kilo model catalog': 'catalog_unavailable',
    'The Kilo model catalog is unavailable': 'catalog_unavailable',
    'The Kilo model catalog is unavailable; try again': 'catalog_unavailable',
    'The Kilo model catalog returned an invalid response': 'catalog_invalid_response',
    'The Kilo model catalog has no available default model': 'model_unavailable',
    'Kilo Cloud denied the control token request': 'control_token_unauthorized',
    'Kilo control token could not be issued': 'control_token_unavailable',
    'Kilo Cloud token issuance is temporarily unavailable': 'control_token_unavailable',
    'Kilo control token response is invalid': 'control_token_invalid_response',
    'Kilo control token has already expired': 'control_token_invalid_response',
    'Cloud Agent rejected authentication': 'agent_unauthorized',
    'Cloud Agent requires additional balance': 'insufficient_balance',
    'Cloud Agent is temporarily unavailable': 'agent_unavailable',
    'Cloud Agent start outcome is unknown; do not retry automatically': 'start_outcome_unknown',
    'Cloud Agent start was admitted but output could not be written; do not retry automatically': 'start_outcome_unknown',
} as const;

const taskReadRefusals = {
    'Cloud Agent denied the request': { code: 'agent_forbidden', httpStatus: 403 },
    'Cloud Agent session or message was not found': { code: 'agent_not_found', httpStatus: 404 },
} as const;

export function readKiloCloudCliDiagnostic(line: string, operation?: 'lookup') {
    // Kilo 7.11 adds the HTTP status and the response text; only the status is kept.
    const message = stripVTControlCharacters(line).trim().replace(/^Error: /, '').replace(/( \(HTTP [45]\d{2}\)): .*$/, '$1');
    const sentence = message.replace(/ \(HTTP [45]\d{2}\)$/, '');
    if (Object.hasOwn(taskReadRefusals, sentence)) {
        const { code, httpStatus } = taskReadRefusals[sentence as keyof typeof taskReadRefusals];
        return {
            code, message,
            ...(operation === 'lookup' && (message === sentence || message === `${sentence} (HTTP ${httpStatus})`)
                ? { details: { httpStatus } } : {}),
        };
    }
    if (Object.hasOwn(diagnosticCodes, sentence)) {
        const code = diagnosticCodes[sentence as keyof typeof diagnosticCodes];
        const serverStatus = operation === 'lookup' && code === 'agent_unavailable'
            ? / \(HTTP (5\d{2})\)$/.exec(message)?.[1]
            : undefined;
        return {
            code, message,
            ...(code === 'insufficient_balance' ? {
                details: buildAgentProviderLimitDiagnostic({ limitCategory: 'plan_invalid', message }).details,
            } : {}),
            ...(serverStatus ? { details: { httpStatus: Number(serverStatus) } } : {}),
        };
    }
    if (/^Cloud Agent rejected the request (?:with status [45]\d{2}|\(HTTP [45]\d{2}\))$/.test(message)) {
        return { code: 'agent_request_rejected' as const, message };
    }
    if (/^Kilo control token issuer returned an unexpected HTTP status: [1-5]\d{2}$/.test(message)) {
        return { code: 'control_token_invalid_response' as const, message };
    }
    if (message.startsWith('Cloud Agent model is unavailable: ')) {
        return { code: 'model_unavailable' as const, message: 'Cloud Agent model is unavailable' };
    }
    if (message.startsWith('Cloud Agent mode is unavailable: ')) {
        return { code: 'mode_unavailable' as const, message: 'Cloud Agent mode is unavailable' };
    }
    return undefined;
}

type KiloCloudCliDiagnostic = NonNullable<ReturnType<typeof readKiloCloudCliDiagnostic>>;

function readStderrDiagnostic(lines: readonly string[], operation?: 'lookup') {
    return lines.map(line => readKiloCloudCliDiagnostic(line, operation)).find(value => value !== undefined);
}

export function isKiloCloudSignInRefusal(code: string): boolean {
    return code === 'credentials_missing' || code === 'agent_unauthorized';
}

export function isKiloCloudPreSubmitRefusal(diagnostic: KiloCloudCliDiagnostic): boolean {
    return /^(credentials_|catalog_|control_token_)/.test(diagnostic.code)
        || ['invalid_organization', 'agent_unauthorized', 'insufficient_balance', 'agent_forbidden',
            'agent_not_found', 'model_unavailable', 'mode_unavailable'].includes(diagnostic.code);
}

const resultExitCodes: Readonly<Record<KiloCloudStatus, number>> = {
    queued: 2, running: 2, completed: 0, failed: 3, interrupted: 4,
};

function readRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function readJson(text: string) {
    try {
        return readRecord(JSON.parse(text));
    } catch {
        return null;
    }
}

export function readKiloCloudTaskId(value: unknown): string | null {
    return typeof value === 'string' && /^(?:agent|workspace)_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
        ? value : null;
}

function readReceipt(record: Record<string, unknown> | null): KiloCloudReceipt | null {
    const cloudAgentSessionId = readKiloCloudTaskId(record?.cloudAgentSessionId);
    const messageId = record?.messageId;
    return cloudAgentSessionId && typeof messageId === 'string' && /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(messageId)
        ? { cloudAgentSessionId, messageId } : null;
}

function readStatus(value: unknown): KiloCloudStatus | null {
    return typeof value === 'string' && Object.hasOwn(resultExitCodes, value)
        ? value as KiloCloudStatus
        : null;
}

function readFailure(value: unknown) {
    const { retryable, stage, code, subtype, attempts, message } = readRecord(value) ?? {};
    if (typeof retryable !== 'boolean') return null;
    return {
        retryable,
        ...(typeof stage === 'string' ? { stage } : {}),
        ...(typeof code === 'string' ? { code } : {}),
        ...(typeof subtype === 'string' ? { subtype } : {}),
        ...(typeof attempts === 'number' ? { attempts } : {}),
        ...(typeof message === 'string' ? { message } : {}),
    };
}

function exitCode({ observed, requestedBy }: PluginProcessResult['termination']): number | null {
    return requestedBy.kind === 'none' && observed.kind === 'exit' ? observed.exitCode : null;
}

function readOutput(output: PluginProcessResult) {
    return output.stdoutTruncated ? null : readJson(new TextDecoder().decode(output.stdout));
}

/** Kilo 7.8.40 native Cloud command transport. The caller supplies its admitted Exec launch. */
export function createKiloCloudCli(
    exec: Pick<ExecService, 'spawn' | 'run'>,
    launch: Omit<PluginExecSpawnRequest, 'args' | 'stdin'>,
    options?: Parameters<ExecService['spawn']>[1],
) {
    const run = (args: readonly string[], prompt?: string) => exec.run({
        ...launch,
        args: ['--pure', 'cloud', ...args],
        ...(prompt === undefined ? {} : { stdin: new TextEncoder().encode(prompt) }),
    }, options);

    async function lookup(operation: 'status' | 'result', receipt: KiloCloudReceipt) {
        const output = await run([operation, '--session-id', receipt.cloudAgentSessionId, '--message-id', receipt.messageId]);
        const code = exitCode(output.termination);
        if (code === 1 && !output.stderrTruncated) {
            const diagnostic = readStderrDiagnostic(new TextDecoder().decode(output.stderr).split('\n'), 'lookup');
            if (diagnostic && (isKiloCloudSignInRefusal(diagnostic.code)
                || ('details' in diagnostic && readRecord(diagnostic.details)?.httpStatus !== undefined))) {
                throw new PluginError(diagnostic);
            }
        }
        const record = readOutput(output);
        const status = readStatus(record?.status);
        const identity = readReceipt(record);
        if (!status || identity?.cloudAgentSessionId !== receipt.cloudAgentSessionId
            || identity.messageId !== receipt.messageId
            || code !== (operation === 'status' ? 0 : resultExitCodes[status])) {
            return null;
        }
        const assistant = readRecord(record?.assistant);
        const failure = status === 'failed' || status === 'interrupted' ? readFailure(record?.failure) : null;
        return {
            ...identity,
            status,
            ...(typeof record?.createdAt === 'number' ? { createdAt: record.createdAt } : {}),
            ...(typeof record?.terminalAt === 'number' ? { terminalAt: record.terminalAt } : {}),
            ...(failure ? { failure } : {}),
            ...(operation === 'result' && status === 'completed'
                && typeof assistant?.messageId === 'string' && typeof assistant.text === 'string'
                ? { assistant: { messageId: assistant.messageId, text: assistant.text } }
                : {}),
        };
    }

    return {
        async start(
            input: Readonly<{
                repo: string; repoType: 'github' | 'gitlab' | 'git'; branch: string; prompt: string; model?: string; mode?: string;
            }>,
            observer: Readonly<{ onReceipt(receipt: KiloCloudReceipt, kiloSessionId?: string): void; onFrame(frame: KiloCloudFrame): void }>,
        ): Promise<Readonly<{
            receipt: KiloCloudReceipt | null;
            observation: 'ended' | 'lost';
            diagnostic?: KiloCloudCliDiagnostic;
            cleanupFailed?: true;
        }>> {
            const child = await exec.spawn({
                ...launch,
                args: ['--pure', 'cloud', 'start', '--repo', input.repo, '--repo-type', input.repoType, '--branch', input.branch,
                    ...(input.model ? ['--model', input.model] : []), ...(input.mode ? ['--mode', input.mode] : []),
                    '--prompt-stdin', '--stream'],
                stdin: new TextEncoder().encode(input.prompt),
            }, options);
            let receipt: KiloCloudReceipt | null = null;
            let completeFrame = false;
            const decoder = new TextDecoder();
            const stderrDecoder = new TextDecoder();
            let pending = '';
            let pendingStderr = '';
            let diagnostic: KiloCloudCliDiagnostic | undefined;
            const consume = (text: string) => {
                const lines = (pending + text).split('\n');
                pending = lines.pop() ?? '';
                for (const line of lines) {
                    const record = readJson(line);
                    if (!record) continue;
                    if (!receipt) {
                        receipt = readReceipt(record);
                        if (receipt) observer.onReceipt(receipt, typeof record.kiloSessionId === 'string' ? record.kiloSessionId : undefined);
                    }
                    if (receipt && typeof record.streamEventType === 'string') {
                        completeFrame ||= record.streamEventType === 'complete';
                        observer.onFrame({ streamEventType: record.streamEventType, data: record.data });
                    }
                }
            };
            const consumeStderr = (text: string) => {
                if (diagnostic) return;
                const lines = (pendingStderr + text).split('\n');
                pendingStderr = lines.pop() ?? '';
                diagnostic = readStderrDiagnostic(lines);
            };
            const subscription = child.onOutput(chunk => {
                if (chunk.stream === 'stdout') consume(decoder.decode(chunk.data, { stream: true }));
                else consumeStderr(stderrDecoder.decode(chunk.data, { stream: true }));
            });
            let observation: 'ended' | 'lost';
            let cleanupFailed = false;
            try {
                const drained: Promise<{ termination: PluginProcessResult['termination']; stderr?: Uint8Array }> = child.wait();
                const { termination, stderr } = await Promise.race([
                    drained,
                    child.waitForExit().then(exit => exitCode(exit) === 0 ? drained : { termination: exit, stderr: undefined }),
                ]);
                consume(decoder.decode() + '\n');
                consumeStderr(stderrDecoder.decode() + '\n');
                if (!diagnostic && stderr) consumeStderr(new TextDecoder().decode(stderr) + '\n');
                // A zero CLI exit can follow a stream diagnostic. Only the vendor
                // completion frame proves the feed reached its natural boundary.
                observation = completeFrame && exitCode(termination) === 0 ? 'ended' : 'lost';
            } finally {
                subscription.dispose();
                await child.dispose().catch(() => { cleanupFailed = true; });
            }
            return { receipt, observation, ...(diagnostic ? { diagnostic } : {}), ...(cleanupFailed ? { cleanupFailed: true } : {}) };
        },
        async send(cloudAgentSessionId: string, prompt: string) {
            const output = await run(['send', '--session-id', cloudAgentSessionId, '--prompt-stdin'], prompt);
            const record = readOutput(output);
            const receipt = readReceipt(record);
            if (exitCode(output.termination) === 0 && record?.status === 'started'
                && receipt?.cloudAgentSessionId === cloudAgentSessionId) return { receipt };
            const diagnostic = readStderrDiagnostic(new TextDecoder().decode(output.stderr).split('\n'));
            return { receipt: null, diagnostic };
        },
        status: (receipt: KiloCloudReceipt) => lookup('status', receipt),
        result: (receipt: KiloCloudReceipt) => lookup('result', receipt),
    };
}
