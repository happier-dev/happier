import type { ExecService, PluginExecSpawnRequest, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';

type KiloCloudReceipt = Readonly<{ cloudAgentSessionId: string; messageId: string }>;
type KiloCloudFrame = Readonly<{ streamEventType: string; data?: unknown }>;
type KiloCloudStatus = 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';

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

function readReceipt(record: Record<string, unknown> | null): KiloCloudReceipt | null {
    const { cloudAgentSessionId, messageId } = record ?? {};
    if (typeof cloudAgentSessionId !== 'string'
        || !/^(?:agent|workspace)_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(cloudAgentSessionId)
        || typeof messageId !== 'string' || !/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(messageId)) {
        return null;
    }
    return { cloudAgentSessionId, messageId };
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
        args: ['cloud', ...args],
        ...(prompt === undefined ? {} : { stdin: new TextEncoder().encode(prompt) }),
    }, options);

    async function lookup(operation: 'status' | 'result', receipt: KiloCloudReceipt) {
        const output = await run([operation, '--session-id', receipt.cloudAgentSessionId, '--message-id', receipt.messageId]);
        const record = readOutput(output);
        const status = readStatus(record?.status);
        const identity = readReceipt(record);
        if (!status || identity?.cloudAgentSessionId !== receipt.cloudAgentSessionId
            || identity.messageId !== receipt.messageId
            || exitCode(output.termination) !== (operation === 'status' ? 0 : resultExitCodes[status])) {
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
            input: Readonly<{ repo: string; repoType: 'github' | 'gitlab' | 'git'; branch: string; prompt: string }>,
            observer: Readonly<{ onReceipt(receipt: KiloCloudReceipt): void; onFrame(frame: KiloCloudFrame): void }>,
        ): Promise<Readonly<{ receipt: KiloCloudReceipt | null; observation: 'ended' | 'lost'; cleanupFailed?: true }>> {
            const child = await exec.spawn({
                ...launch,
                args: ['cloud', 'start', '--repo', input.repo, '--repo-type', input.repoType, '--branch', input.branch,
                    '--prompt-stdin', '--stream'],
                stdin: new TextEncoder().encode(input.prompt),
            }, options);
            let receipt: KiloCloudReceipt | null = null;
            let completeFrame = false;
            const decoder = new TextDecoder();
            let pending = '';
            const consume = (text: string) => {
                const lines = (pending + text).split('\n');
                pending = lines.pop() ?? '';
                for (const line of lines) {
                    const record = readJson(line);
                    if (!record) continue;
                    if (!receipt) {
                        receipt = readReceipt(record);
                        if (receipt) observer.onReceipt(receipt);
                    }
                    if (receipt && typeof record.streamEventType === 'string') {
                        completeFrame ||= record.streamEventType === 'complete';
                        observer.onFrame({ streamEventType: record.streamEventType, data: record.data });
                    }
                }
            };
            const subscription = child.onOutput(chunk => {
                if (chunk.stream === 'stdout') consume(decoder.decode(chunk.data, { stream: true }));
            });
            let observation: 'ended' | 'lost';
            let cleanupFailed = false;
            try {
                const drained = child.wait().then(result => result.termination);
                const termination = await Promise.race([
                    drained,
                    child.waitForExit().then(exit => exitCode(exit) === 0 ? drained : exit),
                ]);
                consume(decoder.decode() + '\n');
                // A zero CLI exit can follow a stream diagnostic. Only the vendor
                // completion frame proves the feed reached its natural boundary.
                observation = completeFrame && exitCode(termination) === 0 ? 'ended' : 'lost';
            } finally {
                subscription.dispose();
                await child.dispose().catch(() => { cleanupFailed = true; });
            }
            return { receipt, observation, ...(cleanupFailed ? { cleanupFailed: true } : {}) };
        },
        async send(cloudAgentSessionId: string, prompt: string) {
            const output = await run(['send', '--session-id', cloudAgentSessionId, '--prompt-stdin'], prompt);
            const record = readOutput(output);
            const receipt = readReceipt(record);
            return exitCode(output.termination) === 0 && record?.status === 'started'
                && receipt?.cloudAgentSessionId === cloudAgentSessionId ? receipt : null;
        },
        status: (receipt: KiloCloudReceipt) => lookup('status', receipt),
        result: (receipt: KiloCloudReceipt) => lookup('result', receipt),
    };
}
