import { open, stat, type FileHandle } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';

import { emitJsonlFollowerMetric } from './followMetrics';
import type { JsonlFollowerDrainSource, JsonlFollowerMetrics, JsonlFollowerResetReason } from './followMetrics';
import { normalizeJsonlFollowPolicy, resolveJsonlFollowPollDelayMs } from './followPolicy';
import type { JsonlFollowPolicyV1, JsonlFollowPolicyInputV1 } from './followPolicy';

const JSONL_READ_CHUNK_BYTES = 64 * 1024;

type JsonlFileIdentity = Readonly<{
    dev: number | bigint;
    ino: number | bigint;
}>;

export type JsonlFollowerSourceSnapshot = Readonly<{
    path: string;
    fileIdentity: string | null;
    sizeBytes: number;
    contentBase64: string;
}>;

export type JsonlFollowerSource = Readonly<{
    baseline(): Promise<JsonlFollowerSourceSnapshot>;
    read(offset: number, fileIdentity: string | null): Promise<JsonlFollowerSourceSnapshot>;
}>;

export type JsonlFollowerOptions = Readonly<{
    filePath: string;
    pollIntervalMs: number;
    startAtEnd?: boolean;
    onLine: (line: string) => void | Promise<void>;
    onError?: (error: unknown) => void;
    metrics?: JsonlFollowerMetrics;
    pollPolicy?: JsonlFollowPolicyInputV1;
    getPollState?: () => Readonly<{ idle?: boolean }>;
    source?: JsonlFollowerSource;
    authorizeNativeOpen?: (file: FileHandle) => Promise<void>;
}>;

type JsonlFollowerDrainOutcome = Readonly<{
    bytesRead: number;
    rowsEmitted: number;
    hadError: boolean;
    hadReset: boolean;
    missingFile: boolean;
    hasBacklog: boolean;
}>;

export class JsonlFollower {
    private readonly filePath: string;
    private readonly pollPolicy: JsonlFollowPolicyV1;
    private readonly startAtEnd: boolean;
    private readonly onLine: (line: string) => void | Promise<void>;
    private readonly onError?: (error: unknown) => void;
    private readonly metrics?: JsonlFollowerMetrics;
    private readonly getPollState?: () => Readonly<{ idle?: boolean }>;
    private readonly source?: JsonlFollowerSource;
    private readonly authorizeNativeOpen?: JsonlFollowerOptions['authorizeNativeOpen'];

    private offsetBytes = 0;
    private buffer = '';
    private timer: NodeJS.Timeout | null = null;
    private startPromise: Promise<void> | null = null;
    private inFlight: Promise<JsonlFollowerDrainOutcome> | null = null;
    private drainQueued = false;
    private pollingActive = false;
    private watcherAvailable = false;
    private lastActivityAtMs: number | null = null;
    private stopped = false;
    private lineCallbackDepth = 0;
    private decoder = new StringDecoder('utf8');
    private fileIdentity: JsonlFileIdentity | null = null;
    private sourceFileIdentity: string | null = null;
    private discardPartialRow = false;

    constructor(opts: JsonlFollowerOptions) {
        this.filePath = opts.filePath;
        this.pollPolicy = normalizeJsonlFollowPolicy(opts.pollPolicy, opts.pollIntervalMs);
        this.startAtEnd = Boolean(opts.startAtEnd);
        this.onLine = opts.onLine;
        this.onError = opts.onError;
        this.metrics = opts.metrics;
        this.getPollState = opts.getPollState;
        this.source = opts.source;
        this.authorizeNativeOpen = opts.authorizeNativeOpen;
    }

    async start(): Promise<void> {
        if (this.startPromise) {
            await this.startPromise;
            return;
        }
        if (this.pollingActive) return;
        this.startPromise = (async () => {
            this.stopped = false;
            this.pollingActive = true;
            this.lastActivityAtMs = Date.now();
            if (this.source) {
                const baseline = await this.source.baseline();
                this.sourceFileIdentity = baseline.fileIdentity;
                if (this.startAtEnd) {
                    this.offsetBytes = baseline.sizeBytes;
                    this.discardPartialRow = baseline.sizeBytes > 0
                        && Buffer.from(baseline.contentBase64, 'base64')[0] !== 10;
                }
            } else if (this.startAtEnd) {
                try {
                    const s = await stat(this.filePath);
                    this.fileIdentity = { dev: s.dev, ino: s.ino };
                    this.offsetBytes = s.size;
                } catch (error) {
                    const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
                    if (code !== 'ENOENT') {
                        throw error;
                    }
                }
            }
            await this.drain();
        })().finally(() => {
            this.startPromise = null;
        });
        await this.startPromise;
        if (!this.stopped) {
            this.emitMetric({ type: 'started' });
        }
    }

    async stop(): Promise<void> {
        const wasStopped = this.stopped;
        this.stopped = true;
        this.pollingActive = false;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.drainQueued = false;
        if (this.inFlight) {
            if (this.lineCallbackDepth === 0) {
                await this.inFlight.catch(() => undefined);
                this.inFlight = null;
            }
        }
        if (!wasStopped) {
            this.emitMetric({ type: 'stopped' });
        }
    }

    async drainNow(source: JsonlFollowerDrainSource = 'manual'): Promise<void> {
        await this.drain(source);
    }

    async drainEndedFile(): Promise<boolean> {
        this.pollingActive = false;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const activeDrain = await this.inFlight;
        if (activeDrain?.hadError || activeDrain?.hadReset) return false;
        while (!this.stopped) {
            const outcome = await this.drainInner('manual');
            if (outcome.hadError || outcome.hadReset || outcome.missingFile) return false;
            if (!outcome.hasBacklog) {
                return !this.discardPartialRow && this.buffer.length === 0 && this.decoder.end() === '';
            }
            if (outcome.bytesRead === 0 && outcome.rowsEmitted === 0) return false;
        }
        return false;
    }

    setWatcherAvailable(available: boolean): void {
        if (this.stopped) return;
        this.watcherAvailable = available;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        // Attachment catch-up closes the read/register gap. Loss resumes the
        // existing follower recovery policy, not a second watcher retry owner.
        void this.drain('watcher');
    }

    private async drain(source: JsonlFollowerDrainSource = 'poll'): Promise<void> {
        if (this.stopped) return;
        this.emitMetric({ type: 'drain_requested', source });
        if (this.inFlight) {
            this.drainQueued = true;
            this.emitMetric({ type: 'drain_queued' });
            await this.inFlight.catch(() => undefined);
            return;
        }

        const work = this.drainLoop(source).finally(() => {
            this.inFlight = null;
        });
        this.inFlight = work;
        await work;
    }

    private async drainLoop(initialSource: JsonlFollowerDrainSource): Promise<JsonlFollowerDrainOutcome> {
        let source = initialSource;
        let aggregate: JsonlFollowerDrainOutcome = emptyDrainOutcome();
        do {
            this.drainQueued = false;
            const outcome = await this.drainInner(source);
            aggregate = mergeDrainOutcome(aggregate, outcome);
            if (outcome.hadError) {
                this.drainQueued = false;
            }
            source = 'queued';
        } while (this.drainQueued && !this.stopped);
        this.scheduleNextPoll(aggregate);
        return aggregate;
    }

    private async drainInner(source: JsonlFollowerDrainSource): Promise<JsonlFollowerDrainOutcome> {
        if (this.source) {
            return await this.drainSource(source);
        }
        let size = 0;
        let hadReset = false;
        try {
            const s = await stat(this.filePath);
            hadReset = this.handleFileIdentity(s);
            size = s.size;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
            if (code !== 'ENOENT') {
                this.onError?.(error);
                return { ...emptyDrainOutcome(), hadError: true };
            }
            // Path absence alone does not prove a transcript discontinuity. Preserve
            // the cursor/buffer until the path returns; identity/size then proves
            // whether continuity held or a replaced/truncated reset is required.
            return { ...emptyDrainOutcome(), missingFile: true };
        }

        if (size < this.offsetBytes) {
            this.resetReadState('truncated');
            hadReset = true;
        }

        const toRead = Math.min(size - this.offsetBytes, this.pollPolicy.maxDrainBytesPerTick);
        if (toRead <= 0) {
            const buffered = await this.emitBufferedCompleteLines();
            return {
                ...emptyDrainOutcome(),
                rowsEmitted: buffered.rowsEmitted,
                hadError: buffered.hadError,
                hadReset,
                hasBacklog: this.buffer.includes('\n'),
            };
        }

        this.emitMetric({ type: 'drain_started', source });
        let bytesReadTotal = 0;
        let rowsEmitted = 0;
        let hadError = false;
        try {
            const fh = await open(this.filePath, 'r');
            try {
                if (this.authorizeNativeOpen) await this.authorizeNativeOpen(fh);
                let position = this.offsetBytes;
                let remaining = toRead;
                const chunkBuffer = Buffer.allocUnsafe(Math.min(JSONL_READ_CHUNK_BYTES, remaining));

                while (remaining > 0) {
                    const bytesToRead = Math.min(chunkBuffer.byteLength, remaining);
                    const res = await fh.read(chunkBuffer, 0, bytesToRead, position);
                    if (res.bytesRead <= 0) break;
                    position += res.bytesRead;
                    remaining -= res.bytesRead;
                    bytesReadTotal += res.bytesRead;
                    this.emitMetric({ type: 'bytes_read', bytes: res.bytesRead });
                    this.buffer += this.decoder.write(chunkBuffer.subarray(0, res.bytesRead));
                }
                this.offsetBytes = position;
            } finally {
                await fh.close();
            }
        } catch (error) {
            this.onError?.(error);
            return { bytesRead: bytesReadTotal, rowsEmitted, hadError: true, hadReset, missingFile: false, hasBacklog: true };
        }

        const emitted = await this.emitBufferedCompleteLines();
        rowsEmitted += emitted.rowsEmitted;
        hadError = hadError || emitted.hadError;
        this.emitMetric({ type: 'drain_finished', bytesRead: bytesReadTotal, rowsEmitted });
        return { bytesRead: bytesReadTotal, rowsEmitted, hadError, hadReset, missingFile: false,
            hasBacklog: this.offsetBytes < size || this.buffer.includes('\n') };
    }

    private async drainSource(source: JsonlFollowerDrainSource): Promise<JsonlFollowerDrainOutcome> {
        let page: JsonlFollowerSourceSnapshot;
        try {
            page = await this.source!.read(this.offsetBytes, this.sourceFileIdentity);
        } catch (error) {
            this.onError?.(error);
            return { ...emptyDrainOutcome(), hadError: true };
        }
        if (page.fileIdentity === null) {
            return { ...emptyDrainOutcome(), missingFile: true };
        }
        if (this.sourceFileIdentity && page.fileIdentity !== this.sourceFileIdentity) {
            this.resetReadState('replaced');
            this.sourceFileIdentity = page.fileIdentity;
            this.drainQueued = true;
            return { ...emptyDrainOutcome(), hadReset: true, hasBacklog: page.sizeBytes > 0 };
        }
        this.sourceFileIdentity = page.fileIdentity;
        if (page.sizeBytes < this.offsetBytes) {
            this.resetReadState('truncated');
            this.drainQueued = true;
            return { ...emptyDrainOutcome(), hadReset: true, hasBacklog: page.sizeBytes > 0 };
        }

        const available = Buffer.from(page.contentBase64, 'base64');
        const bytes = available.subarray(0, Math.min(
            available.length,
            page.sizeBytes - this.offsetBytes,
            this.pollPolicy.maxDrainBytesPerTick,
        ));
        if (bytes.length === 0) {
            const buffered = await this.emitBufferedCompleteLines();
            return {
                ...emptyDrainOutcome(),
                rowsEmitted: buffered.rowsEmitted,
                hadError: buffered.hadError,
                hasBacklog: this.offsetBytes < page.sizeBytes || this.buffer.includes('\n'),
            };
        }

        this.emitMetric({ type: 'drain_started', source });
        this.offsetBytes += bytes.length;
        this.buffer += this.decoder.write(bytes);
        this.emitMetric({ type: 'bytes_read', bytes: bytes.length });
        const emitted = await this.emitBufferedCompleteLines();
        this.emitMetric({ type: 'drain_finished', bytesRead: bytes.length, rowsEmitted: emitted.rowsEmitted });
        return {
            bytesRead: bytes.length,
            rowsEmitted: emitted.rowsEmitted,
            hadError: emitted.hadError,
            hadReset: false,
            missingFile: false,
            hasBacklog: this.offsetBytes < page.sizeBytes || this.buffer.includes('\n'),
        };
    }

    private async emitBufferedCompleteLines(): Promise<Readonly<{ rowsEmitted: number; hadError: boolean }>> {
        let lineStart = 0;
        let newlineIndex = this.buffer.indexOf('\n', lineStart);
        if (newlineIndex === -1) {
            return { rowsEmitted: 0, hadError: false };
        }

        let rowsEmitted = 0;
        let hadError = false;
        while (newlineIndex !== -1) {
            if (this.stopped || rowsEmitted >= this.pollPolicy.maxDrainRowsPerTick) {
                break;
            }
            const nextStart = newlineIndex + 1;
            if (this.discardPartialRow) {
                this.discardPartialRow = false;
                lineStart = nextStart;
                newlineIndex = this.buffer.indexOf('\n', lineStart);
                continue;
            }
            const line = this.buffer.slice(lineStart, newlineIndex);
            try {
                this.lineCallbackDepth += 1;
                await this.onLine(line);
                rowsEmitted += 1;
                lineStart = nextStart;
                this.emitMetric({ type: 'row_emitted' });
            } catch (error) {
                this.onError?.(error);
                hadError = true;
                break;
            } finally {
                this.lineCallbackDepth -= 1;
            }
            newlineIndex = this.buffer.indexOf('\n', lineStart);
        }

        if (lineStart > 0) {
            this.buffer = this.buffer.slice(lineStart);
        }
        return { rowsEmitted, hadError };
    }

    private handleFileIdentity(statResult: Awaited<ReturnType<typeof stat>>): boolean {
        const nextIdentity = { dev: statResult.dev, ino: statResult.ino };
        if (this.fileIdentity && !isSameFileIdentity(this.fileIdentity, nextIdentity)) {
            this.resetReadState('replaced');
            this.fileIdentity = nextIdentity;
            return true;
        }
        this.fileIdentity = nextIdentity;
        return false;
    }

    private resetReadState(reason: JsonlFollowerResetReason): void {
        this.offsetBytes = 0;
        this.buffer = '';
        this.decoder = new StringDecoder('utf8');
        this.discardPartialRow = false;
        this.emitMetric({ type: 'file_reset', reason });
    }

    private emitMetric(event: Parameters<typeof emitJsonlFollowerMetric>[1]): void {
        emitJsonlFollowerMetric(this.metrics, event);
    }

    private scheduleNextPoll(outcome: JsonlFollowerDrainOutcome): void {
        if (!this.pollingActive || this.stopped) return;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const lastDrainHadActivity = outcome.bytesRead > 0 || outcome.rowsEmitted > 0 || outcome.hadReset;
        if (lastDrainHadActivity) {
            this.lastActivityAtMs = Date.now();
        }
        if (this.watcherAvailable && !outcome.hadError && !outcome.hasBacklog) return;
        const delayMs = resolveJsonlFollowPollDelayMs(this.pollPolicy, {
            nowMs: Date.now(),
            lastActivityAtMs: this.lastActivityAtMs,
            idle: this.getPollState?.().idle === true,
            missingFile: outcome.missingFile,
        });
        if (outcome.missingFile) {
            this.emitMetric({ type: 'missing_file_retry_scheduled', delayMs });
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            this.emitMetric({ type: 'poll_wakeup' });
            void this.drain('poll');
        }, delayMs);
    }
}

function isSameFileIdentity(left: JsonlFileIdentity, right: JsonlFileIdentity): boolean {
    return left.dev === right.dev && left.ino === right.ino;
}

function emptyDrainOutcome(): JsonlFollowerDrainOutcome {
    return {
        bytesRead: 0,
        rowsEmitted: 0,
        hadError: false,
        hadReset: false,
        missingFile: false,
        hasBacklog: false,
    };
}

function mergeDrainOutcome(
    left: JsonlFollowerDrainOutcome,
    right: JsonlFollowerDrainOutcome,
): JsonlFollowerDrainOutcome {
    return {
        bytesRead: left.bytesRead + right.bytesRead,
        rowsEmitted: left.rowsEmitted + right.rowsEmitted,
        hadError: left.hadError || right.hadError,
        hadReset: left.hadReset || right.hadReset,
        missingFile: left.missingFile || right.missingFile,
        hasBacklog: right.hasBacklog,
    };
}
