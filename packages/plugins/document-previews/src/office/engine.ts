import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInvocationContext, WorktreeEnvironmentServiceV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { OfficeAddress, OfficePlace, OfficeSource } from './address.js';
import { acquireBetterOffice } from './betterOffice.js';
import {
    OfficeChangeSchema,
    type OfficeChange, type OfficeEditInput, type OfficeEditResult, type OfficeInspectInput, type OfficeInspectResult,
} from './contracts.js';
import { compareXlsx, editXlsx, inspectXlsx, rejectMacros, rejectPassword } from './xlsx.js';

type WorkspaceSource = Extract<OfficeSource, { kind: 'workspaceFile' }>;
type Checkout = NonNullable<Awaited<ReturnType<NonNullable<WorktreeEnvironmentServiceV1['admitCheckout']>>>>;
type FileVersion = { bytes: Uint8Array; sha256: string };
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function workspace(source: OfficeSource): WorkspaceSource {
    if (source.kind !== 'workspaceFile') throw new PluginError({ code: 'office_source_unsupported' });
    return source;
}

function xlsxPlace(place: OfficePlace): Extract<OfficePlace, { format: 'xlsx' }> {
    if (place.format !== 'xlsx') throw new PluginError({ code: 'office_format_unsupported' });
    return place;
}

async function admit(context: PluginInvocationContext, source: WorkspaceSource, access: 'read' | 'write'): Promise<Checkout> {
    const checkout = await context.services.worktreeEnvironment?.admitCheckout?.({
        workspaceId: source.workspaceId, machineId: source.machineId, access,
    });
    if (!checkout) throw new PluginError({ code: 'office_checkout_unavailable' });
    return checkout;
}

async function readFileVersion(checkout: Checkout, path: string): Promise<FileVersion> {
    const [bytes] = await checkout.readFiles([path]);
    if (!bytes) throw new PluginError({ code: 'expected_file_missing' });
    return { bytes, sha256: sha256(bytes) };
}

async function readOpened(checkout: Checkout, address: OfficeAddress, path: string): Promise<FileVersion> {
    const version = await readFileVersion(checkout, path);
    if (version.sha256 !== address.sha256) throw new PluginError({ code: 'hash_mismatch' });
    return version;
}

async function replace(
    checkout: Checkout, path: string, bytes: Uint8Array, expectedHash: string,
    onRefusal?: () => Promise<void>,
): Promise<void> {
    if (!checkout.replaceFile) throw new PluginError({ code: 'access_denied' });
    const result = await checkout.replaceFile({ path, bytes, expectedHash });
    if (!result.success) {
        await onRefusal?.();
        throw new PluginError({ code: result.errorCode });
    }
}

async function requesterDirectory(context: PluginInvocationContext): Promise<string> {
    const requester = context.requesterAccount;
    if (!requester) throw new PluginError({ code: 'office_requester_required' });
    const base = await context.services.fs.getPluginDataDirectory({ relativePath: 'office', signal: context.signal });
    return join(base, sha256(new TextEncoder().encode(requester.accountId)));
}

async function stage(context: PluginInvocationContext, base: string): Promise<string> {
    context.signal.throwIfAborted();
    await mkdir(base, { recursive: true, mode: 0o700 });
    return mkdtemp(join(base, 'staged-'));
}

async function discardStage(context: PluginInvocationContext, path: string): Promise<void> {
    try {
        await rm(path, { force: true, recursive: true });
    } catch {
        context.services.logger.warn('Office could not clean up private staged files');
    }
}

async function readChange(path: string): Promise<OfficeChange> {
    const metadata = await readFile(join(path, 'change.json'), 'utf8').catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new PluginError({ code: 'office_change_not_found' });
        throw error;
    });
    return OfficeChangeSchema.parse(JSON.parse(metadata));
}

function reviewState(change: OfficeChange, hash: string): 'prepared' | 'original' | 'changed' {
    if (hash === change.after.sha256) return 'prepared';
    return hash === change.before.sha256 ? 'original' : 'changed';
}

function sameWorkspaceFile(saved: OfficeSource, opened: WorkspaceSource): boolean {
    return saved.kind === 'workspaceFile' && saved.workspaceId === opened.workspaceId
        && saved.machineId === opened.machineId && saved.path === opened.path;
}

async function findWorkspaceReview(
    base: string, source: WorkspaceSource, changeId: string | undefined,
    observedSha256: string | undefined, signal: AbortSignal,
): Promise<OfficeChange | undefined> {
    if (changeId) {
        const saved = await readChange(join(base, changeId));
        return sameWorkspaceFile(saved.source, source) ? saved : undefined;
    }

    const entries = await readdir(base, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    let newest: { change: OfficeChange; time: number; prepared: boolean } | undefined;
    for (const entry of entries) {
        signal.throwIfAborted();
        if (!entry.isDirectory() || entry.name.startsWith('staged-')) continue;
        const directory = join(base, entry.name);
        try {
            const change = await readChange(directory);
            if (!sameWorkspaceFile(change.source, source)) continue;
            // Prefer a change that produced the edition currently on the screen. Otherwise
            // use the most recently prepared review for this file, including a lost reply.
            const prepared = change.after.sha256 === observedSha256;
            if (newest?.prepared && !prepared) continue;
            const time = (await stat(join(directory, 'change.json'))).mtimeMs;
            if (!newest || (prepared && !newest.prepared) || time > newest.time) {
                newest = { change, time, prepared };
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT'
                || error instanceof PluginError && error.code === 'office_change_not_found') continue;
            throw error;
        }
    }
    return newest?.change;
}

export async function inspectOffice(input: OfficeInspectInput, context: PluginInvocationContext): Promise<OfficeInspectResult> {
    if (!('address' in input)) {
        let change: OfficeChange | undefined;
        try {
            const base = await requesterDirectory(context);
            if ('source' in input) {
                const source = workspace(input.source);
                await admit(context, source, 'read');
                change = await findWorkspaceReview(base, source, input.changeId, input.observedSha256, context.signal);
                if (!change) return { kind: 'no_review' };
                // The digest describes the bytes on screen. Every write still uses guarded replacement.
                return input.observedSha256
                    ? { kind: 'review', state: reviewState(change, input.observedSha256), change }
                    : { kind: 'review', state: 'could_not_check', code: 'office_content_unavailable', change };
            }
            const saved = await readChange(join(base, input.changeId));
            const source = workspace(saved.source);
            const checkout = await admit(context, source, 'read');
            change = saved;
            const current = await readFileVersion(checkout, source.path);
            return { kind: 'review', state: reviewState(change, current.sha256), change };
        } catch (error) {
            context.signal.throwIfAborted();
            if (error instanceof PluginError && error.code === 'office_change_not_found') {
                return { kind: 'no_review' };
            }
            if (change && error instanceof PluginError && error.code === 'expected_file_missing') {
                return { kind: 'review', state: 'changed', change };
            }
            return { kind: 'review', state: 'could_not_check', code: error instanceof PluginError ? error.code : 'office_review_unavailable',
                ...(change ? { change } : {}) };
        }
    }

    const { address } = input;
    const source = workspace(address.source);
    const place = xlsxPlace(address.place);
    const checkout = await admit(context, source, 'read');
    const opened = await readOpened(checkout, address, source.path);
    rejectPassword(opened.bytes);
    const directory = await stage(context, await requesterDirectory(context));
    try {
        const path = join(directory, 'before.xlsx');
        await writeFile(path, opened.bytes, { mode: 0o600 });
        const run = await acquireBetterOffice(context);
        const inspected = await inspectXlsx(run, path, place.sheet, place.range, opened.bytes, context.signal);
        return { kind: 'inspected', address, ...inspected };
    } finally {
        await discardStage(context, directory);
    }
}

export async function editOffice(input: OfficeEditInput, context: PluginInvocationContext): Promise<OfficeEditResult> {
    const base = await requesterDirectory(context);
    if (!('address' in input)) {
        const directory = join(base, input.changeId);
        const change = await readChange(directory);
        const kind = input.operation.kind;
        if (kind === 'keep') {
            await rm(directory, { recursive: true });
            return { kind: 'kept' };
        }
        const source = workspace(change.source);
        const checkout = await admit(context, source, 'write');
        const undo = kind === 'undo';
        const bytes = await readFile(join(directory, undo ? 'before.xlsx' : 'after.xlsx'));
        await replace(checkout, source.path, bytes, undo ? change.after.sha256 : change.before.sha256);
        if (undo) await discardStage(context, directory);
        return { kind: undo ? 'undone' : 'edited', change };
    }

    const { address, operations } = input;
    const source = workspace(address.source);
    xlsxPlace(address.place);
    const checkout = await admit(context, source, 'write');
    const opened = await readOpened(checkout, address, source.path);
    rejectPassword(opened.bytes);
    await rejectMacros(opened.bytes, context.signal);

    const changeId = input.changeId ?? randomUUID();
    const directory = await stage(context, base);
    const review = join(base, changeId);
    let retained = false;
    try {
        const beforePath = join(directory, 'before.xlsx');
        const afterPath = join(directory, 'after.xlsx');
        await writeFile(beforePath, opened.bytes, { mode: 0o600 });
        const run = await acquireBetterOffice(context);
        await editXlsx(run, beforePath, afterPath, operations);
        const bytes = await readFile(afterPath);
        const comparison = await compareXlsx(run, beforePath, afterPath, opened.bytes, bytes, operations, context.signal);
        const change: OfficeChange = {
            changeId, source, before: { sha256: opened.sha256 }, after: { sha256: sha256(bytes) },
            ...comparison, notices: [],
        };
        await writeFile(join(directory, 'change.json'), JSON.stringify(change), { mode: 0o600 });
        // The review must already be readable if the replacement reply is lost on either side of publication.
        try {
            await rename(directory, review);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'EEXIST' || code === 'ENOTEMPTY') throw new PluginError({ code: 'office_change_exists' });
            throw error;
        }
        retained = true;
        await replace(checkout, source.path, bytes, address.sha256, () => discardStage(context, review));
        return { kind: 'edited', change };
    } finally {
        if (!retained) await discardStage(context, directory);
    }
}
