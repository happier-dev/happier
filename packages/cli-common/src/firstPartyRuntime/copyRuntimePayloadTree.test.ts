import { existsSync } from 'node:fs';
import { lstat, mkdtemp, mkdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, copyFile, cp, open, rename } from 'node:fs/promises';

import { replaceRuntimePayloadTree } from './copyRuntimePayloadTree';
import { publishRuntimePayloadPermissions } from './runtimePayloadPermissions';

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, chmod: vi.fn(actual.chmod), copyFile: vi.fn(actual.copyFile), cp: vi.fn(actual.cp),
        lstat: vi.fn(actual.lstat), open: vi.fn(actual.open), rename: vi.fn(actual.rename) };
});

describe('replaceRuntimePayloadTree', () => {
    beforeEach(() => vi.clearAllMocks());

    it('publishes a fresh prefiltered stage with one rename, no copy or file reads, and only necessary mode changes', async () => {
        if (process.platform === 'win32') return;
        const workspace = await mkdtemp(join(tmpdir(), 'happier-publish-runtime-tree-'));
        const sourcePath = join(workspace, 'private-extraction');
        const destinationPath = join(workspace, 'versions', 'local-digest');
        const supportFileCount = 40;
        const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
        try {
            await mkdir(sourcePath);
            await chmod(sourcePath, 0o755);
            for (let i = 0; i < supportFileCount; i++) {
                const path = join(sourcePath, `support-${i}`);
                await writeFile(path, 'support');
                await chmod(path, 0o644);
            }
            const binary = join(sourcePath, 'happier');
            await writeFile(binary, 'executable');
            await chmod(binary, 0o700);
            vi.clearAllMocks();
            let pending = 0;
            let peakPending = 0;
            vi.mocked(lstat).mockImplementation(async (path, options) => {
                if (!String(path).startsWith(join(sourcePath, 'support-'))) return await actual.lstat(path, options);
                pending += 1;
                peakPending = Math.max(peakPending, pending);
                // A slow metadata request must not serialize the remaining siblings.
                try {
                    await new Promise<void>(resolve => setImmediate(resolve));
                    return await actual.lstat(path, options);
                } finally {
                    pending -= 1;
                }
            });
            await replaceRuntimePayloadTree({ sourcePath, destinationPath, consumeSourcePath: true,
                sourcePathAlreadyFiltered: true, existingDestinationPolicy: 'require-identical',
                onTempReady: publishRuntimePayloadPermissions });
            expect(rename).toHaveBeenCalledExactlyOnceWith(sourcePath, destinationPath);
            expect(chmod).toHaveBeenCalledExactlyOnceWith(binary, 0o755);
            expect(cp).not.toHaveBeenCalled();
            expect(copyFile).not.toHaveBeenCalled();
            expect(open).not.toHaveBeenCalled();
            expect(peakPending).toBeGreaterThan(1);
            expect(peakPending).toBeLessThan(supportFileCount);
            await expect(lstat(join(destinationPath, 'happier'))).resolves.toMatchObject({ mode: 0o100755 });
            await expect(readFile(join(destinationPath, 'support-11'), 'utf8')).resolves.toBe('support');
            expect(existsSync(sourcePath)).toBe(false);
        } finally {
            vi.mocked(lstat).mockImplementation(actual.lstat);
            await rm(workspace, { recursive: true, force: true });
        }
    });

    it('skips AppleDouble files and nested node_modules/.bin shims', async () => {
        const workspace = await mkdtemp(join(tmpdir(), 'happier-copy-runtime-payload-tree-'));
        const sourcePath = join(workspace, 'source');
        const destinationPath = join(workspace, 'dest');

        await mkdir(join(sourcePath, 'package-dist'), { recursive: true });
        await mkdir(join(sourcePath, 'node_modules', 'example', 'node_modules', '.bin'), { recursive: true });
        await writeFile(join(sourcePath, 'happier.exe'), 'runtime-binary', 'utf8');
        await writeFile(join(sourcePath, 'package-dist', 'index.mjs'), 'export default \"ok\";\n', 'utf8');
        await writeFile(join(sourcePath, '._happier.exe'), 'appledouble', 'utf8');
        await writeFile(join(sourcePath, 'node_modules', 'example', 'node_modules', '.bin', 'yaml'), 'shim', 'utf8');

        try {
            await replaceRuntimePayloadTree({
                sourcePath,
                destinationPath,
            });

            expect(await readFile(join(destinationPath, 'happier.exe'), 'utf8')).toBe('runtime-binary');
            expect(await readFile(join(destinationPath, 'package-dist', 'index.mjs'), 'utf8')).toContain('ok');
            expect(existsSync(join(destinationPath, '._happier.exe'))).toBe(false);
            expect(existsSync(join(destinationPath, 'node_modules', 'example', 'node_modules', '.bin', 'yaml'))).toBe(false);
        }
        finally {
            await rm(workspace, { recursive: true, force: true });
        }
    });

    it('preserves symlinked payload entries instead of copying their target contents', async () => {
        const workspace = await mkdtemp(join(tmpdir(), 'happier-copy-runtime-payload-tree-symlink-'));
        const sourcePath = join(workspace, 'source');
        const destinationPath = join(workspace, 'dest');
        const externalTargetPath = join(workspace, 'external-runtime-sidecar.js');
        const symlinkPath = join(sourcePath, 'generated', 'runtime-sidecar.js');

        await mkdir(join(sourcePath, 'generated'), { recursive: true });
        await writeFile(externalTargetPath, 'export const outside = true;\n', 'utf8');
        await symlink(externalTargetPath, symlinkPath);

        try {
            await replaceRuntimePayloadTree({
                sourcePath,
                destinationPath,
            });

            const installedPath = join(destinationPath, 'generated', 'runtime-sidecar.js');
            await expect(lstat(installedPath)).resolves.toSatisfy((stats) => stats.isSymbolicLink());
            await expect(readlink(installedPath)).resolves.toBe(externalTargetPath);
        }
        finally {
            await rm(workspace, { recursive: true, force: true });
        }
    });
});
