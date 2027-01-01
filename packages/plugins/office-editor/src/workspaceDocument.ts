import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInvocationContext, WorktreeEnvironmentServiceV1 } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64, revisionFromWorkspaceStat } from '@happier-dev/plugin-sdk/protocol';

import type { OfficeEditorSource as OfficeSource, OfficeEditorWorkspaceSource as WorkspaceSource } from './documentSource.js';
import {
    ConnectedOfficeRecoveryStageSchema,
    type ConnectedOfficeRecovery, type ConnectedOfficeRecoveryReadInput, type ConnectedOfficeRecoveryReadResult,
    type ConnectedOfficeRecoveryDiscardInput, type ConnectedOfficeRecoveryDiscardResult,
} from './recoveryContract.js';

type Checkout = NonNullable<Awaited<ReturnType<NonNullable<WorktreeEnvironmentServiceV1['admitCheckout']>>>>;
type FileVersion = { bytes: Uint8Array; sha256: string };
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function workspace(source: OfficeSource): WorkspaceSource {
    if (source.kind !== 'workspaceFile') throw new PluginError({ code: 'office_source_unsupported' });
    return source;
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

async function readOpened(
    checkout: Checkout, path: string, expectedHash: string,
): Promise<FileVersion> {
    const version = await readFileVersion(checkout, path);
    if (version.sha256 !== expectedHash) throw new PluginError({ code: 'hash_mismatch' });
    return version;
}

function requireFileWriter(checkout: Checkout): NonNullable<Checkout['replaceFile']> {
    if (!checkout.replaceFile) throw new PluginError({ code: 'access_denied' });
    return checkout.replaceFile.bind(checkout);
}

async function requesterDirectory(context: PluginInvocationContext): Promise<string> {
    const requester = context.requesterAccount;
    if (!requester) throw new PluginError({ code: 'office_requester_required' });
    const base = await context.services.fs.getPluginDataDirectory({ relativePath: 'office', signal: context.signal });
    return join(base, sha256(new TextEncoder().encode(requester.accountId)));
}

async function stage(base: string): Promise<string> {
    await mkdir(base, { recursive: true, mode: 0o700 });
    return mkdtemp(join(base, 'staged-'));
}

async function discardStage(context: PluginInvocationContext, path: string): Promise<boolean> {
    try {
        await rm(path, { force: true, recursive: true });
        return true;
    } catch {
        context.services.logger.warn('Office could not clean up private staged files');
        return false;
    }
}

function sameOfficeFile(saved: OfficeSource, opened: OfficeSource): boolean {
    if (opened.kind === 'artifact') return saved.kind === 'artifact' && saved.artifactId === opened.artifactId;
    return opened.kind === 'workspaceFile' && saved.kind === 'workspaceFile' && saved.workspaceId === opened.workspaceId
        && saved.machineId === opened.machineId && saved.path === opened.path;
}

type ConnectedHead = ConnectedOfficeRecovery['opened'];
type ConnectedWriteResult = { ok: true; head: ConnectedHead } | { ok: false; reason: string; recovery?: { id: string } };

async function stageConnectedWrite(
    context: PluginInvocationContext, base: string, source: OfficeSource, opened: ConnectedHead, bytes: Uint8Array,
    replaceFile: () => Promise<ConnectedWriteResult>, review?: ConnectedOfficeRecovery['review'],
): Promise<ConnectedWriteResult> {
    const directory = await stage(base);
    let retained = false;
    try {
        await writeFile(join(directory, 'recovery.bin'), bytes, { mode: 0o600 });
        const result = await replaceFile();
        if (result.ok) return result;
        try {
            const id = randomUUID();
            await writeFile(join(directory, 'recovery.json'), JSON.stringify({ source, opened, review }), { mode: 0o600 });
            // Publish the prepared bytes and their binding together.
            await rename(directory, join(base, `staged-${id}`));
            retained = true;
            return { ...result, recovery: { id } };
        } catch {
            context.services.logger.warn('Office could not retain the refused edit');
            return result;
        }
    } finally {
        if (!retained) await discardStage(context, directory);
    }
}

function workspaceHead(sizeBytes: number, hash: string): ConnectedHead {
    return { revision: revisionFromWorkspaceStat(sizeBytes, hash), sha256: hash };
}

export async function admitWorkspaceOfficeDocument(
    context: PluginInvocationContext, source: WorkspaceSource, expectedHash: string, review?: ConnectedOfficeRecovery['review'],
) {
    const checkout = await admit(context, source, 'write');
    const replaceFile = requireFileWriter(checkout);
    const { path } = source;
    const version = await readOpened(checkout, path, expectedHash);
    const base = await requesterDirectory(context);
    const opened = { bytes: version.bytes, head: workspaceHead(version.bytes.byteLength, version.sha256) };
    let retainedDraft: string | undefined;
    return {
        opened,
        async write(bytes: Uint8Array, expected: ConnectedHead): Promise<ConnectedWriteResult> {
            if (sha256(bytes) === expected.sha256) {
                const current = await readFileVersion(checkout, path).catch(() => undefined);
                if (current?.sha256 === expected.sha256 && !context.signal.aborted) {
                    return { ok: true, head: expected };
                }
            }
            const outcome = await stageConnectedWrite(context, base, source, opened.head, bytes, async () => {
                try {
                    context.signal.throwIfAborted();
                    const result = await replaceFile({ path, bytes, expectedHash: expected.sha256, finishOnCancel: true });
                    return result.success ? { ok: true, head: workspaceHead(bytes.byteLength, result.hash) } : { ok: false, reason: result.errorCode };
                } catch (error) {
                    return { ok: false, reason: isPluginError(error) ? error.code : 'office_editor_write_unconfirmed' };
                }
            }, review);
            if (outcome.ok || outcome.recovery) {
                const previous = retainedDraft;
                retainedDraft = outcome.ok ? undefined : outcome.recovery?.id;
                if (previous) await discardStage(context, join(base, `staged-${previous}`));
            }
            return outcome;
        },
    };
}

async function connectedRecovery(
    context: PluginInvocationContext, source: OfficeSource, observed: ConnectedHead, id?: string,
) {
    if (context.surface !== 'ui' || context.agentCaller) throw new PluginError({ code: 'access_denied' });
    const base = await requesterDirectory(context);
    const ids = id ? [id] : (await readdir(base).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    })).flatMap(entry => {
        const match = /^staged-([0-9a-f-]{36})$/u.exec(entry);
        return match ? [match[1]!] : [];
    });
    let newest: { id: string; directory: string; time: number; opened: ConnectedHead; review?: ConnectedOfficeRecovery['review'] } | undefined;
    for (const candidate of ids) {
        context.signal.throwIfAborted();
        const directory = join(base, `staged-${candidate}`);
        const metadata = join(directory, 'recovery.json');
        try {
            const saved = ConnectedOfficeRecoveryStageSchema.parse(JSON.parse(await readFile(metadata, 'utf8')));
            if (!sameOfficeFile(saved.source, source)) continue;
            const time = (await stat(metadata)).mtimeMs;
            if (!newest || time > newest.time) newest = { id: candidate, directory, time, opened: saved.opened, review: saved.review };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
    if (!newest) return undefined;
    const file = workspace(source);
    const version = await readOpened(await admit(context, file, 'read'), file.path, observed.sha256);
    if (workspaceHead(version.bytes.byteLength, version.sha256).revision !== observed.revision) {
        throw new PluginError({ code: 'hash_mismatch' });
    }
    context.signal.throwIfAborted();
    return newest;
}

export async function readConnectedRecovery(
    input: ConnectedOfficeRecoveryReadInput, context: PluginInvocationContext,
): Promise<ConnectedOfficeRecoveryReadResult> {
    const observed = { revision: input.observedRevision, sha256: input.observedSha256 };
    const retained = await connectedRecovery(context, input.source, observed, input.recovery.id);
    if (!retained) return { kind: 'no_connected_recovery' };
    const bytes = await readFile(join(retained.directory, 'recovery.bin')).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
    });
    return bytes ? { kind: 'connected_recovery', recovery: { id: retained.id, opened: retained.opened, bytesBase64: encodeBase64(bytes, 'base64'), ...(retained.review ? { review: retained.review } : {}) } }
        : { kind: 'no_connected_recovery' };
}

export async function discardConnectedRecovery(
    input: ConnectedOfficeRecoveryDiscardInput, context: PluginInvocationContext,
): Promise<ConnectedOfficeRecoveryDiscardResult> {
    const observed = { revision: input.observedRevision, sha256: input.observedSha256 };
    const retained = await connectedRecovery(context, input.source, observed, input.discardRecovery.id);
    if (retained && !await discardStage(context, retained.directory)) {
        throw new PluginError({ code: 'office_recovery_cleanup_failed' });
    }
    return { kind: 'connected_recovery_discarded' };
}
