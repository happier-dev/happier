import { existsSync } from 'node:fs';
import { chmod, lstat, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    promoteVersionedPayload,
    resolveInstalledFirstPartyComponentPaths,
} from './index.js';

async function createPayload(rootDir: string, versionId: string, contents: string): Promise<string> {
    const payloadRoot = join(rootDir, `payload-${versionId}`);
    await mkdir(join(payloadRoot, 'package-dist'), { recursive: true });
    await mkdir(join(payloadRoot, 'tools', 'unpacked'), { recursive: true });
    await writeFile(join(payloadRoot, 'happier'), contents, 'utf8');
    await writeFile(join(payloadRoot, 'package-dist', 'index.mjs'), `export default ${JSON.stringify(versionId)};\n`, 'utf8');
    const managedRuntimePath = join(payloadRoot, 'tools', 'unpacked', 'happier-cliproxyapi-managed');
    await writeFile(managedRuntimePath, `managed-runtime-${versionId}\n`, 'utf8');
    await chmod(managedRuntimePath, 0o755);
    await writeFile(join(payloadRoot, 'tools', 'unpacked', 'CLIProxyAPI-LICENSE'), 'CLIProxyAPI license\n', 'utf8');
    await writeFile(
        join(payloadRoot, 'tools', 'unpacked', 'CLIProxyAPI-THIRD-PARTY-NOTICES'),
        `CLIProxyAPI third-party notices ${versionId}\n`,
        'utf8',
    );
    return payloadRoot;
}

describe('promoteVersionedPayload', () => {
    it.skipIf(process.platform === 'win32').each([true, false])('promotes an installed read-only payload and publishes its release marker (existing: %s)', async (existingMarker) => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-promote-readonly-marker-'));
        const previousUmask = process.umask(0o077);
        try {
            const stagedPayloadPath = await createPayload(homeDir, '1.0.0', 'first-version');
            const marker = join(stagedPayloadPath, 'public-release-ring.id');
            if (existingMarker) await writeFile(marker, 'preview\n', { mode: 0o444 });
            await chmod(join(stagedPayloadPath, 'happier'), 0o555);

            const promotion = await promoteVersionedPayload({
                componentId: 'happier-cli', channel: 'stable',
                processEnv: { ...process.env, HAPPIER_HOME_DIR: homeDir },
                versionId: '1.0.0', stagedPayloadPath,
                stagedPayloadAlreadyFiltered: true,
            });

            expect(await readFile(join(promotion.versionPath, 'public-release-ring.id'), 'utf8')).toBe('stable\n');
            const paths = resolveInstalledFirstPartyComponentPaths({
                componentId: 'happier-cli', processEnv: { ...process.env, HAPPIER_HOME_DIR: homeDir },
            });
            expect(await readFile(paths.binaryPath, 'utf8')).toBe('first-version');
            expect((await stat(join(promotion.versionPath, 'public-release-ring.id'))).mode & 0o777).toBe(0o644);
        } finally {
            process.umask(previousUmask);
            await rm(homeDir, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === 'win32')('publishes private-mode runtime code for a separate native execution user without granting writes', async () => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-promote-member-readable-'));
        try {
            const stagedPayloadPath = await createPayload(homeDir, '1.0.0', 'first-version');
            const scripts = join(stagedPayloadPath, 'scripts');
            await mkdir(scripts, { mode: 0o700 });
            await chmod(stagedPayloadPath, 0o700);
            await writeFile(join(scripts, 'process_tree.cjs'), 'module.exports = {};\n', { mode: 0o600 });
            await writeFile(join(scripts, 'launch'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
            const privateFileOutsidePayload = join(homeDir, 'private-owner-data');
            await writeFile(privateFileOutsidePayload, 'not runtime code', { mode: 0o600 });
            await symlink(privateFileOutsidePayload, join(scripts, 'external-link'));

            const promotion = await promoteVersionedPayload({
                componentId: 'happier-cli', processEnv: { ...process.env, HAPPIER_HOME_DIR: homeDir },
                versionId: '1.0.0', stagedPayloadPath,
            });

            expect((await stat(promotion.versionPath)).mode & 0o777).toBe(0o755);
            expect((await stat(join(promotion.versionPath, 'scripts'))).mode & 0o777).toBe(0o755);
            expect((await stat(join(promotion.versionPath, 'scripts', 'process_tree.cjs'))).mode & 0o777).toBe(0o644);
            expect((await stat(join(promotion.versionPath, 'scripts', 'launch'))).mode & 0o777).toBe(0o755);
            expect((await stat(privateFileOutsidePayload)).mode & 0o777).toBe(0o600);
        } finally {
            await rm(homeDir, { recursive: true, force: true });
        }
    });

    it.each([
        { staged: 'first-version', outcome: 'accepts the same release' },
        { staged: 'other-version', outcome: 'refuses different bytes' },
    ])('$outcome over a version the released 0.2 updater installed', async ({ staged }) => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-promote-after-released-updater-'));
        try {
            const request = { componentId: 'happier-cli', channel: 'stable', versionId: '1.0.0',
                processEnv: { ...process.env, HAPPIER_HOME_DIR: homeDir } } as const;
            const { versionPath } = await promoteVersionedPayload({
                ...request, stagedPayloadPath: await createPayload(homeDir, '1.0.0', 'first-version'),
            });
            // stack-v0.2.29 writes no ring marker and keeps the extracted modes.
            await rm(join(versionPath, 'public-release-ring.id'));
            await chmod(join(versionPath, 'tools', 'unpacked', 'happier-cliproxyapi-managed'), 0o700);

            const again = promoteVersionedPayload({
                ...request, stagedPayloadPath: await createPayload(homeDir, '1.0.0', staged),
            });
            if (staged === 'first-version') {
                await expect(again).resolves.toMatchObject({ currentVersionId: '1.0.0' });
                expect(await readFile(join(versionPath, 'public-release-ring.id'), 'utf8')).toBe('stable\n');
            } else {
                await expect(again).rejects.toMatchObject({ code: 'FIRST_PARTY_VERSION_ID_CONFLICT' });
            }
            expect(await readFile(join(versionPath, 'happier'), 'utf8')).toBe('first-version');
        } finally {
            await rm(homeDir, { recursive: true, force: true });
        }
    });

    it('ignores AppleDouble metadata files in the staged payload', async () => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-promote-versioned-payload-appledouble-'));
        const env = { ...process.env, HAPPIER_HOME_DIR: homeDir };

        try {
            const stagedPayloadPath = await createPayload(homeDir, '1.0.0', 'first-version');
            await writeFile(join(stagedPayloadPath, '._happier'), 'appledouble', 'utf8');
            await mkdir(join(stagedPayloadPath, 'package-dist', 'nested'), { recursive: true });
            await writeFile(join(stagedPayloadPath, 'package-dist', 'nested', '._index.mjs'), 'appledouble', 'utf8');

            const promotion = await promoteVersionedPayload({
                componentId: 'happier-cli',
                processEnv: env,
                versionId: '1.0.0',
                stagedPayloadPath,
            });

            expect(promotion.currentVersionId).toBe('1.0.0');

            const paths = resolveInstalledFirstPartyComponentPaths({
                componentId: 'happier-cli',
                processEnv: env,
            });
            expect(existsSync(join(paths.currentPath, '._happier'))).toBe(false);
            expect(existsSync(join(paths.currentPath, 'package-dist', 'nested', '._index.mjs'))).toBe(false);
            expect(await readFile(paths.binaryPath, 'utf8')).toBe('first-version');
        } finally {
            await rm(homeDir, { recursive: true, force: true });
        }
    });

    it('moves the staged payload into the versioned install tree on posix platforms', async () => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-promote-versioned-payload-move-'));
        const env = { ...process.env, HAPPIER_HOME_DIR: homeDir };

        try {
            const stagedPayloadPath = await createPayload(homeDir, '1.0.1', 'moved-version');

            const promotion = await promoteVersionedPayload({
                componentId: 'happier-cli',
                processEnv: env,
                versionId: '1.0.1',
                stagedPayloadPath,
            });

            expect(promotion.versionPath).not.toBe(stagedPayloadPath);
            await expect(stat(stagedPayloadPath)).rejects.toMatchObject({ code: 'ENOENT' });

            const paths = resolveInstalledFirstPartyComponentPaths({
                componentId: 'happier-cli',
                processEnv: env,
            });
            expect(await readFile(paths.binaryPath, 'utf8')).toBe('moved-version');
            expect((await lstat(paths.currentPath)).isSymbolicLink()).toBe(true);
        } finally {
            await rm(homeDir, { recursive: true, force: true });
        }
    });

    it('keeps the managed wrapper executable and exact release metadata in current and previous payloads', async () => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-promote-versioned-payload-managed-runtime-'));
        const env = { ...process.env, HAPPIER_HOME_DIR: homeDir };

        try {
            await promoteVersionedPayload({
                componentId: 'happier-cli',
                processEnv: env,
                versionId: '1.0.0',
                stagedPayloadPath: await createPayload(homeDir, '1.0.0', 'first-version'),
            });
            await promoteVersionedPayload({
                componentId: 'happier-cli',
                processEnv: env,
                versionId: '2.0.0',
                stagedPayloadPath: await createPayload(homeDir, '2.0.0', 'second-version'),
            });

            const paths = resolveInstalledFirstPartyComponentPaths({
                componentId: 'happier-cli',
                processEnv: env,
            });
            const currentWrapper = join(paths.currentPath, 'tools', 'unpacked', 'happier-cliproxyapi-managed');
            const previousWrapper = join(paths.previousPath, 'tools', 'unpacked', 'happier-cliproxyapi-managed');
            expect(await readFile(currentWrapper, 'utf8')).toBe('managed-runtime-2.0.0\n');
            expect(await readFile(previousWrapper, 'utf8')).toBe('managed-runtime-1.0.0\n');
            if (process.platform !== 'win32') {
                expect((await stat(currentWrapper)).mode & 0o777).toBe(0o755);
                expect((await stat(previousWrapper)).mode & 0o777).toBe(0o755);
            }
            await expect(readFile(join(paths.currentPath, 'tools', 'unpacked', 'CLIProxyAPI-LICENSE'), 'utf8'))
                .resolves.toBe('CLIProxyAPI license\n');
            await expect(readFile(join(paths.currentPath, 'tools', 'unpacked', 'CLIProxyAPI-THIRD-PARTY-NOTICES'), 'utf8'))
                .resolves.toBe('CLIProxyAPI third-party notices 2.0.0\n');
            await expect(readFile(join(paths.previousPath, 'tools', 'unpacked', 'CLIProxyAPI-THIRD-PARTY-NOTICES'), 'utf8'))
                .resolves.toBe('CLIProxyAPI third-party notices 1.0.0\n');

        } finally {
            await rm(homeDir, { recursive: true, force: true });
        }
    });
});
