import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { TransferSessionStore } from '@happier-dev/transfers/node';

import { SOURCE_CONDITION, SOURCE_RUNTIME_COMMONJS_BANNER, SOURCE_RUNTIME_COMMONJS_DEFINE, SOURCE_RUNTIME_OUTPUT_OPTIONS } from '../../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { SERVER_ROUTED_FILE_TRANSFER_SIZE_LIMIT_ERROR } from '../policy/serverRoutedTransferPolicy';
import { resolveWorkspaceFileDownloadSource } from './resolveWorkspaceFileDownloadSource';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createEnvKeyScope } from '@/testkit/env/envScope';

const createdPaths = new Set<string>();
let downloadTempParent: string | undefined;

afterAll(() => {
    if (downloadTempParent) rmSync(downloadTempParent, { recursive: true, force: true });
});

function createWorkspace(): string {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-transfer-download-source-'));
    createdPaths.add(workspace);
    return workspace;
}

afterEach(() => {
    for (const path of createdPaths) {
        rmSync(path, { recursive: true, force: true });
    }
    createdPaths.clear();
});

describe('resolveWorkspaceFileDownloadSource', () => {
    it.each(['target file', 'target ZIP', 'local ZIP'] as const)('stages a %s with the legacy shared temp parent blocked', async (kind) => {
        const workspace = createWorkspace();
        const tempEnv = createEnvKeyScope(['TEMP', 'TMP', 'TMPDIR']);
        downloadTempParent ??= mkdtempSync(join(tmpdir(), 'happier-download-temp-parent-'));
        const legacyParent = join(downloadTempParent, 'happier');
        writeFileSync(legacyParent, 'owned by another service');
        mkdirSync(join(workspace, 'folder'));
        writeFileSync(join(workspace, 'folder', 'hello.txt'), 'hello');
        tempEnv.patch({ TEMP: downloadTempParent, TMP: downloadTempParent, TMPDIR: downloadTempParent });
        const target = { ...localWorkspaceSource, kind: 'target' as const, id: 'target:remote-download' };
        const asZip = kind !== 'target file';
        const store = new TransferSessionStore({ ttlMs: 30_000 });
        try {
            const result = await runWithWorkspaceSource(kind === 'local ZIP' ? localWorkspaceSource : target,
                () => resolveWorkspaceFileDownloadSource({
                    workingDirectory: workspace,
                    path: asZip ? 'folder' : 'folder/hello.txt',
                    asZip,
                }));
            if (!result.success) throw new Error(result.error);
            createdPaths.add(result.source.filePath);
            expect(result.source.deleteFileOnClose).toBe(true);
            const bytes = readFileSync(result.source.filePath);
            if (asZip) {
                expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
                expect(bytes.includes(Buffer.from('hello.txt'))).toBe(true);
            } else {
                expect(bytes.toString('utf8')).toBe('hello');
            }
            const session = await store.createDownloadSession({ ...result.source, chunkSizeBytes: 16 });
            await store.closeDownloadSession(session.downloadId);
            expect(existsSync(result.source.filePath)).toBe(false);
            expect(readFileSync(legacyParent, 'utf8')).toBe('owned by another service');
        } finally {
            tempEnv.restore();
            await store.dispose();
        }
    });

    it.each([
        { disk: 'accepts two bytes at a time', accepted: 2 },
        { disk: 'accepts nothing more', accepted: 0 },
    ])('never hands out a shortened copy when the disk $disk', async ({ accepted }) => {
        const workspace = createWorkspace();
        writeFileSync(join(workspace, 'report.txt'), 'whole report');
        const probe = await open(join(workspace, 'report.txt'), 'r');
        const files = Object.getPrototypeOf(probe) as FileHandle;
        await probe.close();
        const write = files.write as (this: FileHandle, buffer: Uint8Array, offset: number, length: number, position: number | null) => ReturnType<FileHandle['write']>;
        // The file system is the boundary: like a nearly full disk it may take part of a write without an error.
        const spy = vi.spyOn(files, 'write').mockImplementation(async function (this: FileHandle, ...args: unknown[]) {
            const [buffer, offset = 0, length, position = null] = args as [Uint8Array, number?, number?, (number | null)?];
            const size = Math.min(accepted, length ?? buffer.byteLength - offset);
            return size === 0 ? { bytesWritten: 0, buffer } : await write.call(this, buffer, offset, size, position);
        } as never);
        try {
            const staged = runWithWorkspaceSource({ ...localWorkspaceSource, kind: 'target' as const, id: 'target:short-write' },
                () => resolveWorkspaceFileDownloadSource({ workingDirectory: workspace, path: 'report.txt', asZip: false }));
            if (accepted === 0) {
                await expect(staged).rejects.toThrow();
                return;
            }
            const result = await staged;
            if (!result.success) throw new Error(result.error);
            createdPaths.add(result.source.filePath);
            expect(result.source.sizeBytes).toBe('whole report'.length);
            expect(readFileSync(result.source.filePath, 'utf8')).toBe('whole report');
        } finally {
            spy.mockRestore();
        }
    });

    it('keeps ZIP cold until demand and creates archives through the compiled split-ESM export', async () => {
        const source = fileURLToPath(new URL('../download/buildZipArchive.ts', import.meta.url));
        const workspace = createWorkspace();
        const outputDir = join(workspace, 'output');
        const result = await build({
            entryPoints: [source], bundle: true, platform: 'node', format: 'esm',
            splitting: true, target: 'node20', metafile: true,
            ...SOURCE_RUNTIME_OUTPUT_OPTIONS,
            conditions: [SOURCE_CONDITION], outdir: outputDir, logLevel: 'silent',
            banner: { js: SOURCE_RUNTIME_COMMONJS_BANNER },
            define: SOURCE_RUNTIME_COMMONJS_DEFINE,
        });
        const inputs = result.metafile.inputs;
        const entry = Object.keys(inputs).find(key => resolve(key) === source);
        expect(entry).toBeDefined();
        const coldInputs = new Set<string>();
        const pending = [entry!];
        for (const input of pending) {
            if (coldInputs.has(input)) continue;
            coldInputs.add(input);
            for (const dependency of inputs[input]?.imports ?? []) {
                if (!dependency.external && dependency.kind !== 'dynamic-import') pending.push(dependency.path);
            }
        }
        expect([...coldInputs].filter(key => /(?:^|\/)node_modules\/archiver\//.test(key))).toEqual([]);
        expect(Object.keys(inputs).some(key => /node_modules\/archiver\//.test(key))).toBe(true);
        const entryOutput = Object.entries(result.metafile.outputs)
            .find(([, output]) => output.exports.includes('buildZipArchive'));
        expect(entryOutput).toBeDefined();
        writeFileSync(join(outputDir, 'package.json'), '{"type":"module"}');
        const sourcePath = join(workspace, 'hello.txt');
        const zipPath = join(workspace, 'download.zip');
        writeFileSync(sourcePath, 'hello from the compiled ZIP owner\n');
        const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
            const { buildZipArchive } = await import(process.argv[1]);
            const input = { sourcePath: process.argv[2], zipPath: process.argv[3],
                excludedTopLevelDirs: [], maxEntryCount: 1, maxTotalBytes: 1024, maxOutputBytes: 1024 };
            await buildZipArchive(input);
            let rejected;
            try { await buildZipArchive({ ...input, zipPath: process.argv[4], maxOutputBytes: 1 }); }
            catch (error) { rejected = error.message; }
            console.log(JSON.stringify({ rejected }));
        `, pathToFileURL(resolve(entryOutput![0])).href, sourcePath, zipPath,
            join(workspace, 'too-small.zip')], { encoding: 'utf8' });
        expect(JSON.parse(stdout)).toEqual({ rejected: 'Zip exceeds output size limit' });
        const archive = readFileSync(zipPath);
        expect(archive.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
        expect(archive.includes(Buffer.from('hello.txt'))).toBe(true);
    });

    it('says in its code that a folder is too large for one archive', async () => {
        const root = createWorkspace();
        mkdirSync(join(root, 'project', '.git'), { recursive: true });
        for (const name of ['a.txt', 'b.txt', '.git/history']) writeFileSync(join(root, 'project', name), 'file');
        const { configuration } = await import('@/configuration');
        const limit = vi.spyOn(configuration, 'filesZipMaxEntryCount', 'get');
        try {
            const request = { workingDirectory: root, path: 'project', asZip: true };
            limit.mockReturnValue(1);
            await expect(resolveWorkspaceFileDownloadSource(request)).resolves.toMatchObject({ success: false, errorCode: 'download_too_large' });
            // What the archive leaves out doesn't count.
            limit.mockReturnValue(2);
            await expect(resolveWorkspaceFileDownloadSource(request)).resolves.toMatchObject({ success: true });
        } finally { limit.mockRestore(); }
    });

    it('confines a publication download despite a broader OS-user policy, including symlink escapes', async () => {
        const root = createWorkspace();
        mkdirSync(join(root, 'workspace'));
        writeFileSync(join(root, 'private.txt'), 'private');
        symlinkSync(join(root, 'private.txt'), join(root, 'workspace', 'escape.txt'));
        for (const path of ['../private.txt', 'escape.txt']) {
            const request = { workingDirectory: join(root, 'workspace'), path, asZip: false,
                confinedToWorkingDirectory: true };
            await expect(resolveWorkspaceFileDownloadSource(request)).resolves.toMatchObject({ success: false });
        }
    });
    it('never archives host files through an agent-planted link in a target workspace', async () => {
        // A target source over real paths: like the holder, readlink returns an outside target verbatim.
        const target = { ...localWorkspaceSource, kind: 'target' as const, id: 'target:planted-link' };
        const workspace = createWorkspace();
        const hostSecrets = createWorkspace();
        writeFileSync(join(hostSecrets, 'host-secret.txt'), 'HOST-SECRET');
        mkdirSync(join(workspace, 'project'));
        writeFileSync(join(workspace, 'project', 'kept.txt'), 'kept');
        symlinkSync(hostSecrets, join(workspace, 'leak'));
        symlinkSync(hostSecrets, join(workspace, 'project', 'leak'));
        const download = (path: string) => runWithWorkspaceSource(target, () => resolveWorkspaceFileDownloadSource({ workingDirectory: workspace,
            path, asZip: true, accessPolicy: { kind: 'restrictedRoots', roots: [workspace] } }));
        // A root link is skipped while staging, so there is nothing to archive.
        await expect(download('leak')).rejects.toMatchObject({ code: 'ENOENT' });
        const result = await download('project');
        if (!result.success) throw new Error(result.error);
        createdPaths.add(result.source.filePath);
        const archive = readFileSync(result.source.filePath);
        expect(archive.includes(Buffer.from('kept.txt'))).toBe(true);
        expect(archive.includes(Buffer.from('host-secret.txt'))).toBe(false);
    });

    it('allows sources outside the default directory by default', async () => {
        const workspace = createWorkspace();
        const externalRoot = createWorkspace();
        const externalPath = join(externalRoot, 'hello.txt');
        writeFileSync(externalPath, 'hello\n', 'utf8');

        const result = await resolveWorkspaceFileDownloadSource({
            workingDirectory: workspace,
            path: externalPath,
            asZip: false,
        });

        expect(result).toMatchObject({
            success: true,
            source: {
                filePath: externalPath,
                deleteFileOnClose: false,
                sizeBytes: 6,
                name: 'hello.txt',
            },
        });
    });

    it('returns a direct file source for non-zip downloads', async () => {
        const workspace = createWorkspace();
        writeFileSync(join(workspace, 'hello.txt'), 'hello\n', 'utf8');

        await expect(
            resolveWorkspaceFileDownloadSource({
                workingDirectory: workspace,
                path: 'hello.txt',
                asZip: false,
            }),
        ).resolves.toMatchObject({
            success: true,
            source: {
                deleteFileOnClose: false,
                sizeBytes: 6,
                name: 'hello.txt',
            },
        });
        const result = await resolveWorkspaceFileDownloadSource({
            workingDirectory: workspace,
            path: 'hello.txt',
            asZip: false,
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.source.filePath.endsWith('/hello.txt')).toBe(true);
            expect(result.source.filePath).toContain('happier-transfer-download-source-');
        }
    });

    it('permits an exact transient media file outside restricted roots without permitting its sibling', async () => {
        const workspace = createWorkspace();
        const providerDirectory = createWorkspace();
        const grantedPath = join(providerDirectory, 'provider-owned.png');
        const siblingPath = join(providerDirectory, 'sibling-secret.png');
        writeFileSync(grantedPath, 'media', 'utf8');
        writeFileSync(siblingPath, 'secret', 'utf8');
        const grantedRealPath = realpathSync(grantedPath);

        await expect(
            resolveWorkspaceFileDownloadSource({
                workingDirectory: workspace,
                path: grantedPath,
                asZip: false,
                accessPolicy: { kind: 'restrictedRoots', roots: [workspace] },
                additionalAllowedReadFiles: [{ path: grantedPath, realPath: grantedRealPath }],
            }),
        ).resolves.toMatchObject({
            success: true,
            source: { filePath: grantedPath },
        });
        await expect(
            resolveWorkspaceFileDownloadSource({
                workingDirectory: workspace,
                path: siblingPath,
                asZip: false,
                accessPolicy: { kind: 'restrictedRoots', roots: [workspace] },
                additionalAllowedReadFiles: [{ path: grantedPath, realPath: grantedRealPath }],
            }),
        ).resolves.toMatchObject({ success: false });
    });

    it('rejects directory downloads unless zip mode is requested', async () => {
        const workspace = createWorkspace();
        mkdirSync(join(workspace, 'folder'), { recursive: true });

        await expect(
            resolveWorkspaceFileDownloadSource({
                workingDirectory: workspace,
                path: 'folder',
                asZip: false,
            }),
        ).resolves.toEqual({
            success: false,
            error: 'Download is only supported for files',
        });
    });

    it('builds a temporary zip source for directory downloads', async () => {
        const workspace = createWorkspace();
        mkdirSync(join(workspace, 'folder'), { recursive: true });
        writeFileSync(join(workspace, 'folder', 'hello.txt'), 'hello\n', 'utf8');

        const result = await resolveWorkspaceFileDownloadSource({
            workingDirectory: workspace,
            path: 'folder',
            asZip: true,
        });

        expect(result.success).toBe(true);
        if (!result.success) {
            return;
        }

        expect(result.source.deleteFileOnClose).toBe(true);
        expect(result.source.name).toBe('folder.zip');
        expect(result.source.sizeBytes).toBeGreaterThan(0);
        expect(existsSync(result.source.filePath)).toBe(true);
        createdPaths.add(result.source.filePath);
    });

    it('fails closed when the selected session-routed size limit is exceeded', async () => {
        const workspace = createWorkspace();
        writeFileSync(join(workspace, 'hello.txt'), 'hello\n', 'utf8');

        await expect(
            resolveWorkspaceFileDownloadSource({
                workingDirectory: workspace,
                path: 'hello.txt',
                asZip: false,
                sessionRpcTransferMaxBytes: 4,
            }),
        ).resolves.toEqual({
            success: false,
            error: SERVER_ROUTED_FILE_TRANSFER_SIZE_LIMIT_ERROR,
            errorCode: 'download_too_large',
        });
    });
});
