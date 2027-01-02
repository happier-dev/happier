import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInvocationContext, WorktreeEnvironmentServiceV1 } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64, revisionFromWorkspaceStat } from '@happier-dev/plugin-sdk/protocol';

import type { DocumentHead, SaveResult } from './admittedDocument.js';
import { assertArtifactRecoveryHead, requireRequesterOwnedMachine } from './artifactDocument.js';
import { bindConnectedDraftWriter, discardStage, requesterDirectory, sameOfficeFile } from './connectedDrafts.js';
import type { OfficeEditorSource as OfficeSource, OfficeEditorWorkspaceSource as WorkspaceSource } from './documentSource.js';
import {
    ConnectedOfficeRecoveryStageSchema,
    type ConnectedOfficeRecovery, type ConnectedOfficeRecoveryReadInput, type ConnectedOfficeRecoveryReadResult,
    type ConnectedOfficeRecoveryDiscardInput, type ConnectedOfficeRecoveryDiscardResult,
} from './recoveryContract.js';

type Checkout = NonNullable<Awaited<ReturnType<NonNullable<WorktreeEnvironmentServiceV1['admitCheckout']>>>>;
type FileVersion = { bytes: Uint8Array; sha256: string };
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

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

function workspaceHead(sizeBytes: number, hash: string): DocumentHead {
    return { revision: revisionFromWorkspaceStat(sizeBytes, hash), sha256: hash };
}

export async function admitWorkspaceOfficeDocument(
    context: PluginInvocationContext, source: WorkspaceSource, expectedHash: string, review?: ConnectedOfficeRecovery['review'],
) {
    const checkout = await admit(context, source, 'write');
    const replaceFile = requireFileWriter(checkout);
    const { path } = source;
    const version = await readOpened(checkout, path, expectedHash);
    const opened = { bytes: version.bytes, head: workspaceHead(version.bytes.byteLength, version.sha256) };
    const saveDraft = await bindConnectedDraftWriter(context, source, opened.head, review);
    return {
        opened,
        async write(bytes: Uint8Array, expected: DocumentHead): Promise<SaveResult> {
            if (sha256(bytes) === expected.sha256) {
                const current = await readFileVersion(checkout, path).catch(() => undefined);
                if (current?.sha256 === expected.sha256 && !context.signal.aborted) {
                    return { ok: true, head: expected };
                }
            }
            return saveDraft(bytes, async () => {
                try {
                    context.signal.throwIfAborted();
                    const result = await replaceFile({ path, bytes, expectedHash: expected.sha256, finishOnCancel: true });
                    return result.success ? { ok: true, head: workspaceHead(bytes.byteLength, result.hash) } : { ok: false, reason: result.errorCode };
                } catch (error) {
                    return { ok: false, reason: isPluginError(error) ? error.code : 'office_editor_write_unconfirmed' };
                }
            });
        },
    };
}

async function connectedRecovery(
    context: PluginInvocationContext, source: OfficeSource, observed: DocumentHead, id?: string,
) {
    if (context.surface !== 'ui' || context.agentCaller) throw new PluginError({ code: 'access_denied' });
    if (source.kind === 'artifact') requireRequesterOwnedMachine(context);
    const base = await requesterDirectory(context);
    const ids = id ? [id] : (await readdir(base).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    })).flatMap(entry => {
        const match = /^staged-([0-9a-f-]{36})$/u.exec(entry);
        return match ? [match[1]!] : [];
    });
    let newest: { id: string; directory: string; time: number; opened: DocumentHead; review?: ConnectedOfficeRecovery['review'] } | undefined;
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
    if (source.kind === 'artifact') {
        await assertArtifactRecoveryHead(context, source, observed);
    } else {
        const version = await readOpened(await admit(context, source, 'read'), source.path, observed.sha256);
        if (workspaceHead(version.bytes.byteLength, version.sha256).revision !== observed.revision) {
            throw new PluginError({ code: 'hash_mismatch' });
        }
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
