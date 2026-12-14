import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { logger } from '@/ui/logger';
import type { ScmExecResult } from './commandDiagnostics';

type StageResult = Readonly<{ exitCode: number; stderr?: string; signal?: string; workingDirectoryMissing?: true }>;
type Stage = Readonly<{
    stdin: Writable;
    stdout: Readable;
    wait: Promise<StageResult>;
    stop(): Promise<unknown>;
    release?(): void;
}>;

/** The producer's stdout is connected directly to the consumer's stdin through the child streams. */
export async function runScmCommandPipeline(input: Readonly<{
    signal?: AbortSignal;
    timeoutMs?: number;
    maxOutputBytes: number;
    start(stage: 'producer' | 'consumer', output: (channel: 'stdout' | 'stderr', chunk: Uint8Array) => void,
        signal: AbortSignal): Stage | Promise<Stage>;
}>): Promise<ScmExecResult> {
    const stop = new AbortController();
    const children: { stage: Stage; stopping?: Promise<unknown> }[] = [];
    const outcomes: Promise<StageResult>[] = [];
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let remaining = input.maxOutputBytes;
    let timedOut = false;
    let outputLimitExceeded = false;
    let failed: StageResult | undefined;
    let streamError: unknown;
    const stopChildren = () => Promise.all(children.map(child =>
        child.stopping ??= Promise.resolve().then(() => child.stage.stop()).catch(() => {
            logger.warnLocalFile('[SCM] Pipeline process cleanup failed');
        })));
    const cancel = () => { stop.abort(); void stopChildren(); };
    const collect = (channel: 'stdout' | 'stderr', data: Uint8Array) => {
        if (stop.signal.aborted) return;
        const bytes = Buffer.from(data.buffer, data.byteOffset, Math.min(data.byteLength, remaining));
        (channel === 'stdout' ? stdout : stderr).push(bytes);
        remaining -= bytes.length;
        if (data.byteLength > bytes.length) {
            outputLimitExceeded = true;
            stderr.push(Buffer.from(`\nSCM command output limit exceeded (${input.maxOutputBytes} bytes)`));
            cancel();
        }
    };
    const start = async (stage: 'producer' | 'consumer') => {
        const child = await input.start(stage, collect, stop.signal);
        children.push({ stage: child });
        outcomes.push(child.wait.then(result => {
            if (result.exitCode !== 0 && !stop.signal.aborted) {
                failed = result;
                cancel();
            } else if (streamError && result.exitCode > 0) {
                // EOF or EPIPE can arrive before the child reports its own failure.
                failed ??= result;
            }
            return result;
        }));
        return child;
    };

    input.signal?.addEventListener('abort', cancel, { once: true });
    const timer = input.timeoutMs === undefined ? undefined : setTimeout(() => { timedOut = true; cancel(); }, input.timeoutMs);
    try {
        if (input.signal?.aborted) cancel();
        try {
            if (!stop.signal.aborted) {
                const consumer = await start('consumer');
                if (!stop.signal.aborted) {
                    const producer = await start('producer');
                    if (!stop.signal.aborted) {
                        await pipeline(producer.stdout, consumer.stdin, { signal: stop.signal }).catch(error => {
                            if (stop.signal.aborted) return;
                            streamError = error;
                            cancel();
                        });
                    }
                }
            }
        } catch (error) {
            if (!stop.signal.aborted) throw error;
        }
        if (stop.signal.aborted) await stopChildren();
        await Promise.all(outcomes);
        const aborted = input.signal?.aborted === true;
        const success = !failed && !streamError && !timedOut && !aborted && !outputLimitExceeded;
        return {
            success, stdout: success ? Buffer.concat(stdout).toString('utf8') : '',
            stderr: [Buffer.concat(stderr).toString('utf8'), failed?.stderr,
                streamError && !failed ? 'SCM pipeline stream failed' : '', aborted ? 'SCM command was aborted' : '']
                .filter(Boolean).join('\n'),
            exitCode: success ? 0 : failed?.exitCode ?? -1,
            timedOut, aborted, outputLimitExceeded,
            ...(failed?.signal ? { signal: failed.signal } : {}),
            ...(failed?.workingDirectoryMissing ? { workingDirectoryMissing: true as const } : {}),
        };
    } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', cancel);
        await stopChildren();
        await Promise.allSettled(outcomes);
        const releases = await Promise.allSettled(children.map(async child => child.stage.release?.()));
        if (releases.some(result => result.status === 'rejected')) logger.warnLocalFile('[SCM] Pipeline stream cleanup failed');
    }
}
