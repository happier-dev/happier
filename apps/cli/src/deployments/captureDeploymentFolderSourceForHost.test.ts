import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { projectDeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';

import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture, type AdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { currentWorkspaceSource, replaceUnboundWorkspaceSource } from '@/workspaces/source/workspaceSource';

import { captureDeploymentFolderSourceForHost } from './captureDeploymentFolderSourceForHost';

async function reviewFolder(rootPath: string) {
    const workspace = { id: 'workspace', serverId: 'home', machineId: 'machine', createdAtMs: 0, rootPath };
    const { captured, sourceIntent } = await captureDeploymentFolderSourceForHost({
        workspace, selection: { kind: 'folder', workspaceId: workspace.id },
    });
    try {
        return { sourceIntent, paths: captured.workspaceExportArtifacts.manifest.entries.map(entry => entry.relativePath) };
    } finally {
        await captured.dispose();
    }
}

describe('folder deployment review from the Machine filesystem', () => {
    let runtime: AdmittedPluginRuntimeFixture | undefined;
    beforeAll(async () => {
        runtime = await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.scm.backend.git'] },
        });
    });
    afterAll(async () => { await runtime?.dispose(); });

    it.each(['plain', 'git'])('reviews exactly what gets staged from a %s folder', async kind => {
        const root = await mkdtemp(join(tmpdir(), 'deploy-folder-'));
        try {
            await mkdir(join(root, 'node_modules'));
            await writeFile(join(root, 'node_modules', 'fixture.txt'), 'dependency');
            await writeFile(join(root, 'index.html'), 'home');
            await writeFile(join(root, '.env'), 'private');
            if (kind === 'git') execFileSync('git', ['init', '--quiet'], { cwd: root });
            const { sourceIntent, paths } = await reviewFolder(root);
            expect({
                paths,
                review: projectDeploymentReviewRevisionV1(sourceIntent),
            }).toMatchObject({
                paths: ['index.html'],
                review: {
                    fileCount: 1,
                    totalBytes: 4,
                    includedPaths: ['index.html'],
                    excludedPaths: ['.env', 'node_modules'],
                    exclusionReasons: [
                        { path: '.env', reason: 'env' },
                        { path: 'node_modules', reason: 'nodeModules' },
                    ],
                },
            });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === 'win32')('reviews a Git checkout with a linked ignore file and an empty directory', async () => {
        const root = await mkdtemp(join(tmpdir(), 'deploy-folder-linked-ignore-'));
        try {
            execFileSync('git', ['init', '--quiet'], { cwd: root });
            await mkdir(join(root, 'empty'));
            await writeFile(join(root, 'compose.yaml'), 'services: {}\n');
            await writeFile(join(root, '.git', 'linked-rules'), 'compose.yaml\n');
            await symlink(join('.git', 'linked-rules'), join(root, '.gitignore'));
            const { sourceIntent, paths } = await reviewFolder(root);
            expect(paths).toContain('compose.yaml');
            expect(projectDeploymentReviewRevisionV1(sourceIntent).includedPaths).toContain('compose.yaml');
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('uses portable nested paths and honours CRLF ignore files', async () => {
        const root = await mkdtemp(join(tmpdir(), 'deploy-folder-'));
        try {
            await mkdir(join(root, 'src'));
            await writeFile(join(root, '.gitignore'), 'src/ignored.txt\r\n');
            await writeFile(join(root, 'src', 'ignored.txt'), 'ignored');
            await writeFile(join(root, 'src', 'keep.txt'), 'kept');
            await writeFile(join(root, '.ENV.local'), 'local secret');
            const { sourceIntent, paths } = await reviewFolder(root);
            expect(sourceIntent).toMatchObject({ fileCount: 2, excludedPaths: ['.ENV.local', 'src/ignored.txt'] });
            expect(paths).toContain('src/keep.txt');
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === 'win32').each(['plain', 'git'])('explains excluded pipes and sockets in a %s folder without staging them', async kind => {
        const root = await mkdtemp(join(tmpdir(), 'deploy-folder-'));
        const socket = createServer();
        try {
            await writeFile(join(root, 'compose.yaml'), 'services: {}');
            // The tracked ignored file distinguishes Git selection from the fallback.
            if (kind === 'git') {
                execFileSync('git', ['init', '--quiet'], { cwd: root });
                await writeFile(join(root, '.gitignore'), 'compose.yaml\n');
                execFileSync('git', ['add', '-f', 'compose.yaml'], { cwd: root });
            }
            await mkdir(join(root, 'non-ordinary'));
            execFileSync('mkfifo', [join(root, 'non-ordinary', 'build.pipe')]);
            await new Promise<void>((resolve, reject) => {
                socket.once('error', reject);
                socket.listen(join(root, 'build.sock'), resolve);
            });
            const { sourceIntent, paths } = await reviewFolder(root);
            const retained = kind === 'git' ? ['.gitignore', 'compose.yaml'] : ['compose.yaml'];
            expect(paths).toEqual(retained);
            expect(projectDeploymentReviewRevisionV1(sourceIntent)).toMatchObject({
                fileCount: retained.length,
                excludedPaths: ['build.sock', 'non-ordinary/build.pipe'],
                unsupportedFilePaths: ['build.sock', 'non-ordinary/build.pipe'],
            });
        } finally {
            try {
                if (socket.listening) await new Promise<void>(resolve => socket.close(() => resolve()));
            } finally {
                await rm(root, { recursive: true, force: true });
            }
        }
    });

    it('skips descending into gitignored directories like node_modules during SCM special-file walk', async () => {
        const root = await mkdtemp(join(tmpdir(), 'deploy-folder-ignored-'));
        try {
            execFileSync('git', ['init', '--quiet'], { cwd: root });
            await writeFile(join(root, '.gitignore'), 'node_modules/\n');
            await writeFile(join(root, 'compose.yaml'), 'services: {}\n');
            for (let i = 0; i < 30; i += 1) {
                const sub = join(root, 'node_modules', `pkg-${i}`, 'dist');
                await mkdir(sub, { recursive: true });
                await writeFile(join(sub, 'index.js'), 'module.exports = {};\n');
            }
            const source = currentWorkspaceSource();
            let nodeModulesReaddirCalls = 0;
            const restore = replaceUnboundWorkspaceSource({
                ...source,
                readdir: async (directory) => {
                    if (directory.includes('node_modules')) nodeModulesReaddirCalls += 1;
                    return await source.readdir(directory);
                },
            });
            try {
                const { paths } = await reviewFolder(root);
                expect(paths).toContain('compose.yaml');
                expect(nodeModulesReaddirCalls).toBe(0);
            } finally {
                restore();
            }
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
