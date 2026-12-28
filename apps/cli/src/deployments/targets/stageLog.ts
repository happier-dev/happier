import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createHash } from 'node:crypto';
import { realpathSync, writeSync } from 'node:fs';
import { lstat, mkdir, readdir, realpath, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DeploymentReceiptDetailV1, DeploymentStageLogV1 } from '@happier-dev/deployments/contracts/v1';
import type { ManagedServiceNativeLogCursorV1, ManagedServiceNativeLogResultV1 } from '@happier-dev/protocol';
import { createProtectedLocalStateFileExclusive, ensureProtectedLocalStateDirectory,
    openProtectedLocalStateFile } from '@/utils/fs/protectedLocalState';
import { MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES } from '@/plugins/runtime/invocation/services/managedServiceNativeLogBudget';
import { createManagedServiceNativeLogs } from '@/plugins/runtime/invocation/services/managedServiceNativeLogs';
import { resolveDeploymentSourcePathForHost, resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from './ownServer/paths';
import { logger } from '@/ui/logger';

export const DEPLOYMENT_STAGE_LOG_RELATIVE_PATH = '.happier/deploy.log' as const;
export type DeploymentStageLogProvenance = DeploymentStageLogV1;
export type DeploymentStageLogWriter = Readonly<{
    provenance: DeploymentStageLogProvenance;
    hasOutput: boolean;
    beginStep(input: Readonly<{ stepId: string }>): Promise<void>;
    appendRedacted(stream: 'stdout' | 'stderr', chunk: Uint8Array): void;
    assertWritten(): void;
    close(): Promise<void>;
}>;
type Placement = Readonly<{ deploymentRoot: string; environmentInstanceId: string; deploymentId: string }>;
type StageLogChange = Readonly<{ provenance: DeploymentStageLogProvenance; appended: false }>
    | Readonly<{ stepId?: string; appended: true; position: number }>;
// Subscription cleanup only: no retained bytes or second receipt/log authority.
const observers = new Map<string, Set<(change: StageLogChange) => void>>();
function publish(path: string, change: StageLogChange): void {
    for (const listener of observers.get(path) ?? []) listener(change);
}
const unavailable = (): never => { throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_log_unavailable', error: 'Deployment stage log custody is unavailable' }); };

export function resolveDeploymentStageLogPathForHost(input: Placement): string {
    return join(resolveDeploymentSourcePathForHost(input), '.happier', 'deploy.log');
}

function stageLogObserverPath(input: Placement): string {
    // Resolve the root before attaching so step boundaries emitted during the read still reach its listener.
    return resolveDeploymentStageLogPathForHost({ ...input, deploymentRoot: realpathSync(input.deploymentRoot) });
}

/** The configured root and each owned descendant are real private directories. */
async function stageParent(input: Placement, create: boolean): Promise<string> {
    resolveDeploymentSourcePathForHost(input);
    await ensureProtectedLocalStateDirectory(input.deploymentRoot, { authority: create ? 'owned' : 'admitted', createIfMissing: create });
    let path = await realpath(input.deploymentRoot);
    for (const segment of [input.environmentInstanceId, 'releases']) {
        path = join(path, segment);
        await ensureProtectedLocalStateDirectory(path, { authority: create ? 'owned' : 'admitted', createIfMissing: create });
    }
    return path;
}
async function stageDirectory(input: Placement, create: boolean): Promise<string> {
    let path = await stageParent(input, create);
    for (const segment of [input.deploymentId, '.happier']) {
        path = join(path, segment);
        await ensureProtectedLocalStateDirectory(path, { authority: create ? 'owned' : 'admitted', createIfMissing: create });
    }
    return path;
}

const missing = (error: unknown) => error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';

async function retainedStageParent(input: Placement, create: boolean): Promise<string> {
    const path = join(dirname(await stageParent(input, false)), 'stage-logs');
    await ensureProtectedLocalStateDirectory(path, { createIfMissing: create });
    return path;
}

/** Only first-deploy cleanup moves a log. Existing and active release logs keep their original location. */
export async function resolveRetainedDeploymentStageLogRootForHost(input: Placement): Promise<string> {
    try { return dirname(await stageDirectory(input, false)); }
    catch (error) { if (!missing(error)) throw error; }
    const root = join(await retainedStageParent(input, false), input.deploymentId);
    for (const path of [root, join(root, '.happier')]) {
        await ensureProtectedLocalStateDirectory(path, { createIfMissing: false });
    }
    return root;
}

/** Preserve the same closed log and cursor after its source owner has rolled back the candidate files. */
export async function retainDeploymentStageLogAfterCandidateRemoval(input: Placement): Promise<void> {
    const directory = await stageDirectory(input, false);
    const release = dirname(directory);
    const releaseEntries = await readdir(release);
    const logEntries = await readdir(directory);
    if (releaseEntries.length !== 1 || releaseEntries[0] !== '.happier'
        || logEntries.length !== 1 || logEntries[0] !== 'deploy.log') return unavailable();
    const log = await openProtectedLocalStateFile(join(directory, 'deploy.log'), 'r');
    await log.close();
    const retained = join(await retainedStageParent(input, true), input.deploymentId);
    const occupied = await lstat(retained).catch((error: unknown) => {
        if (!missing(error)) throw error;
        return undefined;
    });
    if (occupied) return unavailable();
    await rename(release, retained);
}

/** Only already-sanitized supervisor chunks enter this operation-owned file. */
export async function openDeploymentStageLog(input: Placement & Readonly<{
    machineId: string; installationId: string; expected?: DeploymentStageLogProvenance;
    onProvenance?(value: DeploymentStageLogProvenance): Promise<void>;
}>): Promise<DeploymentStageLogWriter> {
    let directory: string;
    if (input.expected) directory = await stageDirectory(input, false);
    else {
        const parent = await stageParent(input, true);
        const release = join(parent, input.deploymentId);
        // A new receipt owns only an absent destination.
        // Exclusive mkdir must refuse before chmod or insertion into a foreign root.
        try { await mkdir(release, { mode: 0o700 }); }
        catch (error) {
            if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') return unavailable();
            throw error;
        }
        await ensureProtectedLocalStateDirectory(release, { authority: 'owned', createIfMissing: false });
        directory = join(release, '.happier');
        await ensureProtectedLocalStateDirectory(directory, { authority: 'owned' });
    }
    const path = join(directory, 'deploy.log');
    // Reopening a retained placement never recreates missing output.
    if (!input.expected) await createProtectedLocalStateFileExclusive(path, new Uint8Array());
    const handle = await openProtectedLocalStateFile(path, 'a');
    const closeHandle = async () => {
        try { await handle.close(); }
        catch (error) {
            logger.warnLocalFile('[Deployment] Stage log close failed',
                projectActionFailureCauseV1(error, 'deployment.logs.close', { allowUnknownErrorCode: false }));
        }
    };
    try {
        if (input.expected && (input.expected.machineId !== input.machineId || input.expected.installationId !== input.installationId
            || input.expected.relativePath !== DEPLOYMENT_STAGE_LOG_RELATIVE_PATH)) return unavailable();
        const provenance: DeploymentStageLogProvenance = { machineId: input.machineId, installationId: input.installationId,
            relativePath: DEPLOYMENT_STAGE_LOG_RELATIVE_PATH };
        const steps = input.expected?.steps?.map(step => ({ ...step, range: { ...step.range } })) ?? [];
        let position = (await handle.stat()).size;
        let activeStep = steps.at(-1)?.range.end === null ? steps.at(-1) : undefined;
        let closed = false;
        let failure: unknown;
        const snapshot = (): DeploymentStageLogProvenance => ({
            ...provenance,
            ...(steps.length ? { steps: steps.map(step => ({ ...step, range: { ...step.range } })) } : {}),
        });
        return { get provenance() { return snapshot(); },
            get hasOutput() { return position > 0; },
            async beginStep({ stepId }) {
                if (closed || failure !== undefined) return unavailable();
                if (activeStep?.ref === stepId) return;
                if (activeStep) activeStep.range.end = position;
                activeStep = { ref: stepId, range: { start: position, end: null } };
                steps.push(activeStep);
                // Publish the closed predecessor and admitted open range BEFORE next-phase bytes.
                await input.onProvenance?.(snapshot());
                publish(path, { provenance: snapshot(), appended: false });
            },
            appendRedacted(_stream: 'stdout' | 'stderr', chunk: Uint8Array) {
                if (closed || failure !== undefined || chunk.byteLength === 0) return;
                try {
                    let offset = 0;
                    while (offset < chunk.byteLength) offset += writeSync(handle.fd, chunk, offset);
                    position += chunk.byteLength;
                    if (observers.has(path)) publish(path, { stepId: activeStep?.ref, appended: true, position });
                } catch (error) {
                    failure = error;
                    logger.warnLocalFile('[Deployment] Stage log write failed',
                        projectActionFailureCauseV1(error, 'deployment.logs.write', { allowUnknownErrorCode: false }));
                }
            },
            assertWritten() { if (closed || failure !== undefined) return unavailable(); },
            async close() {
                if (closed) return;
                closed = true;
                // Write failures are reported at the write and checked at required logging phases.
                await closeHandle();
            },
        };
    } catch (error) { await closeHandle(); throw error; }
}

export type DeploymentStageLogReceipt = Readonly<{ deployment: Pick<DeploymentReceiptDetailV1['deployment'], 'id' | 'environmentId' | 'acceptedExecution'>; content: Readonly<{
    buildMachineId?: string; machines?: readonly string[]; ownServer?: Readonly<{ stageLogs?: readonly DeploymentStageLogProvenance[] }>;
    platform?: Readonly<{ stageLogs?: readonly DeploymentStageLogProvenance[] }>;
}> }>;
export type DeploymentStageLogReadOptions = Readonly<{
    ref?: string; tail?: true; cursor?: ManagedServiceNativeLogCursorV1; signal?: AbortSignal;
    expectedSourceRevision?: string;
    observation?: Readonly<{ signal: AbortSignal; invalidate?(digest: string): void;
        emit?(value: ManagedServiceNativeLogResultV1, delivery?: 'pages'): void | Promise<void>;
        accept(value: Readonly<{ dispose(): Promise<void> }>): void }>;
}>;
type LogHost = Readonly<{ deploymentRoot: string; serverId: string; machineId: string; installationId: string }>;

/** The native watch substrate retains cleanup; this sink remains the only byte/range reader. */
export async function readDeploymentStageLogs(host: LogHost, receipt: DeploymentStageLogReceipt,
    options: DeploymentStageLogReadOptions = {}): Promise<ManagedServiceNativeLogResultV1> {
    const observation = options.observation;
    if (!observation) return readStageLogPage(host, receipt, options);
    let currentReceipt = receipt;
    let baseline: string | undefined;
    let sourceRevision: string | undefined;
    let latestPosition: number | undefined;
    let dirty = false;
    let draining = false;
    let active = false;
    let catchUp = () => {};
    const digestOf = (key: string): string => `sha256:${createHash('sha256').update(key).digest('hex')}`;
    const inMemoryNextOffset = (position: number): number | null => {
        if (options.ref === undefined) return position;
        const provenance = (currentReceipt.content.platform?.stageLogs ?? currentReceipt.content.ownServer?.stageLogs)?.find(
            log => log.machineId === host.machineId && log.installationId === host.installationId
                && log.relativePath === DEPLOYMENT_STAGE_LOG_RELATIVE_PATH,
        );
        const selected = provenance?.steps?.filter(step => step.ref === options.ref);
        if (!selected || selected.length === 0) return null;
        let total = 0;
        for (const step of selected) {
            const end = step.range.end ?? position;
            if (end < step.range.start || end > position) return null;
            total += end - step.range.start;
        }
        return total;
    };
    const signal = AbortSignal.any([observation.signal, ...(options.signal ? [options.signal] : [])]);
    const placement = { deploymentRoot: host.deploymentRoot,
        environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost(host.serverId, receipt.deployment.environmentId),
        deploymentId: receipt.deployment.id };
    let path: string;
    try { path = stageLogObserverPath(placement); }
    catch { return readStageLogPage(host, receipt, options); }
    const logs = createManagedServiceNativeLogs({ signal, maxBytes: MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES,
        isCurrent: () => !signal.aborted, redactedValues: () => [], async invoke(request) {
            if (request.kind === 'read') return readStageLogPage(host, currentReceipt, options);
            const invalidate = (key: string) => {
                if (key === baseline || signal.aborted) return;
                baseline = key;
                // Invalidation-only watch: never push raw Stage Log bytes on the host watch so every
                // fresh read re-enters the Home-admitted `deployments.logs` Action.
                observation.invalidate?.(digestOf(key));
            };
            const drain = async () => {
                if (!active || draining || signal.aborted) return;
                draining = true;
                try {
                    while (dirty && !signal.aborted) {
                        dirty = false;
                        if (sourceRevision !== undefined && latestPosition !== undefined) {
                            const nextOffset = inMemoryNextOffset(latestPosition);
                            if (nextOffset !== null) {
                                invalidate(JSON.stringify({ sourceRevision, token: String(nextOffset) }));
                                continue;
                            }
                        }
                        const raw = await readStageLogPage(host, currentReceipt, {
                            ...options, cursor: undefined, tail: true, observation: undefined, signal,
                        });
                        if (signal.aborted) return;
                        if (raw.kind === 'page') sourceRevision = raw.page.sourceRevision;
                        const key = raw.kind === 'page' ? JSON.stringify(raw.page.nextCursor) : JSON.stringify(raw);
                        invalidate(key);
                    }
                } finally { draining = false; }
            };
            const listener = (change: StageLogChange) => {
                if (!change.appended) {
                    const provenance = options.ref === undefined ? change.provenance : { ...change.provenance,
                        steps: change.provenance.steps?.filter(step => step.ref === options.ref) };
                    currentReceipt = { ...receipt, content: { ...receipt.content, ...(receipt.content.platform
                        ? { platform: { stageLogs: [provenance] } } : { ownServer: { stageLogs: [provenance] } }) } };
                    return;
                }
                if (options.ref !== undefined && options.ref !== change.stepId) return;
                latestPosition = change.position;
                dirty = true;
                catchUp();
            };
            catchUp = () => { void drain().catch(() => {
                if (!signal.aborted) invalidate(JSON.stringify({ kind: 'unavailable', reason: 'unavailable' }));
            }); };
            const listeners = observers.get(path) ?? new Set<(change: StageLogChange) => void>();
            listeners.add(listener); observers.set(path, listeners);
            return { async dispose() {
                listeners.delete(listener);
                if (listeners.size === 0 && observers.get(path) === listeners) observers.delete(path);
            } };
        } });
    const watch = await logs.watch({ signal, emit: () => {} });
    try {
        // Subscribe BEFORE the first page. An append during admission is reconciled from this same sink.
        const value = await readStageLogPage(host, currentReceipt, options);
        if (value.kind !== 'page') { await watch.dispose(); return value; }
        sourceRevision = value.page.sourceRevision;
        baseline = JSON.stringify(value.page.nextCursor);
        active = true;
        observation.accept(watch);
        if (dirty) {
            // The already-registered producer edge drives catch-up, never a timer.
            catchUp();
        }
        return value;
    } catch (error) { await watch.dispose(); throw error; }
}

/** The admitted receipt selects the producer; no caller path or byte budget reaches this reader. */
async function readStageLogPage(host: Readonly<{
    deploymentRoot: string; serverId: string; machineId: string; installationId: string;
}>, receipt: DeploymentStageLogReceipt, options?: DeploymentStageLogReadOptions): Promise<ManagedServiceNativeLogResultV1> {
    options?.signal?.throwIfAborted();
    const provenance = (receipt.content.platform?.stageLogs ?? receipt.content.ownServer?.stageLogs)?.find(log => log.machineId === host.machineId
        && log.installationId === host.installationId && log.relativePath === DEPLOYMENT_STAGE_LOG_RELATIVE_PATH);
    const controller = receipt.deployment.acceptedExecution?.controller;
    if (!provenance || (receipt.content.platform ? controller?.machineId !== host.machineId || controller.installationId !== host.installationId
        : receipt.content.buildMachineId !== host.machineId && !receipt.content.machines?.includes(host.machineId))) {
        return { kind: 'unavailable', reason: 'admission_unavailable' };
    }
    let selected = options?.ref === undefined ? undefined : provenance.steps?.filter(step => step.ref === options.ref);
    if (selected?.length === 0 || options?.ref !== undefined && selected === undefined)
        return { kind: 'unavailable', reason: 'admission_unavailable' };
    const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost(host.serverId, receipt.deployment.environmentId);
    const placement = { deploymentRoot: host.deploymentRoot, environmentInstanceId,
        deploymentId: receipt.deployment.id };
    // A phase can close while this page awaits filesystem IO. Its writer publishes
    // that exact boundary before any next-phase bytes, so an admitted open range
    // never absorbs a later step. This temporary listener retains no log bytes.
    const changed = (change: StageLogChange) => {
        if (!change.appended)
            selected = change.provenance.steps?.filter(step => step.ref === options?.ref);
    };
    let subscription: { path: string; listeners: Set<(change: StageLogChange) => void> } | undefined;
    try {
        if (options?.ref !== undefined) {
            const path = stageLogObserverPath(placement);
            const listeners = observers.get(path) ?? new Set<(change: StageLogChange) => void>();
            listeners.add(changed);
            observers.set(path, listeners);
            subscription = { path, listeners };
        }
        const root = await resolveRetainedDeploymentStageLogRootForHost(placement);
        const handle = await openProtectedLocalStateFile(join(root, DEPLOYMENT_STAGE_LOG_RELATIVE_PATH), 'r');
        try {
            const stat = await handle.stat({ bigint: true });
            const sourceRevision = createHash('sha256').update(JSON.stringify([environmentInstanceId,
                receipt.deployment.id, host.machineId, host.installationId,
                String(stat.dev), String(stat.ino), String(stat.birthtimeNs), ...(options?.ref === undefined ? [] : [options.ref])])).digest('hex');
            if (options?.expectedSourceRevision !== undefined && options.expectedSourceRevision !== sourceRevision)
                return { kind: 'source-changed', sourceRevision };
            if (options?.cursor && options.cursor.sourceRevision !== sourceRevision) return { kind: 'source-changed', sourceRevision };
            const ranges = selected?.map(step => ({ start: step.range.start, end: step.range.end ?? Number(stat.size) }))
                ?? [{ start: 0, end: Number(stat.size) }];
            if (ranges.some(range => range.end < range.start || BigInt(range.end) > stat.size))
                return { kind: 'unavailable', reason: 'unavailable' };
            const size = ranges.reduce((total, range) => total + range.end - range.start, 0);
            const token = options?.cursor?.token ?? String(options?.tail ? Math.max(0, size - MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES) : 0);
            if (!/^(?:0|[1-9]\d*)$/u.test(token)) return { kind: 'source-changed', sourceRevision };
            const offset = Number(token);
            if (!Number.isSafeInteger(offset) || offset > size) return { kind: 'source-changed', sourceRevision };
            const bytes = Buffer.allocUnsafe(MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES);
            options?.signal?.throwIfAborted();
            let bytesRead = 0;
            let skipped = 0;
            for (const range of ranges) {
                const length = range.end - range.start;
                const within = Math.max(0, offset - skipped);
                skipped += length;
                if (within >= length) continue;
                const read = await handle.read(bytes, bytesRead, Math.min(bytes.length - bytesRead, length - within), range.start + within);
                bytesRead += read.bytesRead;
                if (bytesRead === bytes.length) break;
            }
            options?.signal?.throwIfAborted();
            let start = 0;
            if (options?.tail && !options.cursor) while (start < bytesRead && (bytes[start]! & 0xc0) === 0x80) start++;
            const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
            const text = decoder.decode(bytes.subarray(start, bytesRead), { stream: true });
            let consumed = bytesRead;
            // A flush emits one replacement only when the decoder retained an incomplete suffix.
            if (decoder.decode() !== '') {
                while ((bytes[--consumed]! & 0xc0) === 0x80) { /* walk back to its leading byte */ }
            }
            const nextOffset = offset + consumed;
            return { kind: 'page', page: { sourceRevision, text,
                nextCursor: { sourceRevision, token: String(nextOffset) }, truncated: nextOffset < size || !!options?.tail && offset > 0 } };
        } finally { await handle.close(); }
    } catch (error) {
        options?.signal?.throwIfAborted();
        logger.warnLocalFile('[Deployment] Stage log read failed',
            projectActionFailureCauseV1(error, 'deployment.logs.read', { allowUnknownErrorCode: false }));
        return { kind: 'unavailable', reason: 'unavailable' };
    } finally {
        if (subscription) {
            const { path, listeners } = subscription;
            listeners.delete(changed);
            if (listeners.size === 0 && observers.get(path) === listeners) observers.delete(path);
        }
    }
}
