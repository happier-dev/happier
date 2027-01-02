import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginInvocationContext, PluginServices } from '@happier-dev/plugin-sdk';
import { commitGuardedFileReplace } from '../../../../apps/cli/src/rpc/handlers/fileSystem/commitGuardedFileReplace';
import { bindAdmittedDocument } from '../src/admittedDocument';
import { admitWorkspaceOfficeDocument, readConnectedRecovery } from '../src/workspaceDocument';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function openWorkspaceEditor(
    original: Uint8Array,
    onTestFinished: (cleanup: () => Promise<void>) => void,
    afterCommit?: () => void,
) {
    const directory = await mkdtemp(join(tmpdir(), 'happier-editor-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const source = { kind: 'workspaceFile' as const, workspaceId: 'ws', machineId: 'machine', path: 'Draft.docx' };
    const path = join(directory, source.path);
    await writeFile(path, original);
    const signal = new AbortController();
    let replacements = 0;
    const services = {
        logger: { warn() {} },
        fs: { async getPluginDataDirectory() { return join(directory, 'office'); } },
        worktreeEnvironment: { async admitCheckout() { return {
            async readFiles(paths: string[]) { return Promise.all(paths.map(file => readFile(join(directory, file)))); },
            async replaceFile(params: { path: string; expectedHash: string; bytes: Uint8Array }) {
                const result = await commitGuardedFileReplace({
                    destPath: join(directory, params.path), expectation: params.expectedHash,
                    source: { kind: 'bytes', bytes: params.bytes },
                });
                if (result.success) {
                    replacements++;
                    afterCommit?.();
                }
                return result;
            },
        }; } },
    } as unknown as PluginServices;
    const context = {
        requesterAccount: { accountId: 'requester' }, surface: 'ui', signal: signal.signal, services,
    } as PluginInvocationContext;
    async function open(bytes: Uint8Array) {
        const writer = await admitWorkspaceOfficeDocument(context, source, digest(bytes));
        return bindAdmittedDocument({
            openedBytes: writer.opened.bytes, openedHead: writer.opened.head, write: writer.write,
            signal: signal.signal, isRequesterCurrent: () => !signal.signal.aborted,
        });
    }
    return {
        document: await open(original), open, path, signal,
        async observe() {
            const info = await stat(path, { bigint: true });
            return { bytes: await readFile(path), inode: info.ino, mtime: info.mtimeNs, replacements };
        },
        recover(current: Uint8Array, id: string) {
            const sha256 = digest(current);
            return readConnectedRecovery({
                source, observedSha256: sha256, observedRevision: `workspace-file:${current.byteLength}:${sha256}`,
                recovery: { id },
            }, context);
        },
    };
}
