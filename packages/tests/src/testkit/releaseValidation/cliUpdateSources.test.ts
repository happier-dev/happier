import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const cliLaunchSpecMock = vi.hoisted(() => ({
    resolveCliTestLaunchSpec: vi.fn(
        async (
            _params: { testDir: string; env: NodeJS.ProcessEnv },
            _options: { snapshotDir: string; skipDistIntegrityCheck?: boolean; skipSourceFreshnessCheck?: boolean },
        ) => ({
            command: process.execPath,
            args: ['--preserve-symlinks', '/prepared/dist/index.mjs'],
        }),
    ),
}));

vi.mock('../process/cliLaunchSpec', () => cliLaunchSpecMock);

import {
    prepareCliUpdateSourceSnapshot,
    resolveCliUpdatePublishedReleasePlan,
    resolveCliUpdateSourcePairFromEnv,
    resolveCliUpdateValidationLaunchEnv,
} from './cliUpdateSources';

describe('cli update release-validation sources', () => {
    beforeEach(() => {
        cliLaunchSpecMock.resolveCliTestLaunchSpec.mockClear();
    });

    it.each(['package-dist', 'dist'])('extracts and launches a local pack with a %s entrypoint', async (entryDir) => {
        const testDir = await mkdtemp(join(tmpdir(), 'happier-cli-update-pack-'));
        try {
            const packageDir = join(testDir, 'package');
            await mkdir(join(packageDir, entryDir), { recursive: true });
            await writeFile(join(packageDir, 'package.json'), '{}');
            await writeFile(join(packageDir, entryDir, 'index.mjs'), 'console.log("local pack");');
            const tarballPath = join(testDir, 'cli.tgz');
            execFileSync('tar', ['-czf', tarballPath, '-C', testDir, 'package']);

            const snapshotDir = await prepareCliUpdateSourceSnapshot({
                testDir,
                role: 'to',
                source: { kind: 'local-pack', ref: tarballPath },
                env: process.env,
            });
            const { resolveCliTestLaunchSpec } =
                await vi.importActual<typeof import('../process/cliLaunchSpec')>('../process/cliLaunchSpec');
            const launch = await resolveCliTestLaunchSpec(
                { testDir, env: process.env },
                { snapshotDir, preparedDistSnapshotOnly: true },
            );
            expect(execFileSync(launch.command, launch.args, { encoding: 'utf8' }).trim()).toBe('local pack');
        } finally {
            await rm(testDir, { recursive: true, force: true });
        }
    });

    it('defaults direct test runs to local-build snapshots for both update sides', () => {
        expect(resolveCliUpdateSourcePairFromEnv({})).toEqual({
            from: { kind: 'local-build', ref: 'HEAD' },
            to: { kind: 'local-build', ref: 'HEAD' },
        });
    });

    it('requires complete from/to source env when release-validation passes explicit sources', () => {
        expect(() =>
            resolveCliUpdateSourcePairFromEnv({
                HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_FROM_SOURCE_KIND: 'published-channel',
                HAPPIER_RELEASE_VALIDATION_CLI_UPDATE_FROM_SOURCE_REF: 'preview',
            }),
        ).toThrow(/complete cli-update source env/i);
    });

    it('resolves published channels and immutable tags to signed GitHub release assets', () => {
        expect(resolveCliUpdatePublishedReleasePlan({ kind: 'published-channel', ref: 'dev' }, 'linux', 'x64')).toEqual({
            tag: 'cli-dev',
            releaseChannel: 'publicdev',
            version: null,
            installRootName: 'cli-dev',
            archivePattern: 'happier-v*-linux-x64.tar.gz',
            checksumsPattern: 'checksums-happier-v*.txt',
            signaturePattern: 'checksums-happier-v*.txt.minisig*',
        });
        expect(resolveCliUpdatePublishedReleasePlan({ kind: 'published-tag', ref: 'cli-preview' }, 'darwin', 'arm64')).toEqual({
            tag: 'cli-preview',
            releaseChannel: 'preview',
            version: null,
            installRootName: 'cli-preview',
            archivePattern: 'happier-v*-darwin-arm64.tar.gz',
            checksumsPattern: 'checksums-happier-v*.txt',
            signaturePattern: 'checksums-happier-v*.txt.minisig*',
        });
        expect(resolveCliUpdatePublishedReleasePlan({ kind: 'published-tag', ref: 'cli-v1.2.3-preview.4' }, 'win32', 'x64')).toEqual({
            tag: 'cli-v1.2.3-preview.4',
            releaseChannel: 'preview',
            version: '1.2.3-preview.4',
            installRootName: 'cli-preview',
            archivePattern: 'happier-v1.2.3-preview.4-windows-x64.tar.gz',
            checksumsPattern: 'checksums-happier-v1.2.3-preview.4.txt',
            signaturePattern: 'checksums-happier-v1.2.3-preview.4.txt.minisig*',
        });
    });

    it('uses dist/package launch mode rather than source-entrypoint mode for update validation', () => {
        expect(
            resolveCliUpdateValidationLaunchEnv({
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
                HAPPY_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: 'true',
                HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
                UNRELATED: 'kept',
            }),
        ).toEqual({
            HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
            UNRELATED: 'kept',
        });
    });

    it('materializes local-build sources as prepared dist snapshots for later artifact-only validation', async () => {
        await expect(
            prepareCliUpdateSourceSnapshot({
                testDir: '/tmp/happier-cli-update-test',
                role: 'to',
                source: { kind: 'local-build', ref: 'HEAD' },
                env: {
                    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
                },
            }),
        ).resolves.toBe('/tmp/happier-cli-update-test/cli-update-to');

        expect(cliLaunchSpecMock.resolveCliTestLaunchSpec).toHaveBeenCalledTimes(1);
        expect(cliLaunchSpecMock.resolveCliTestLaunchSpec).toHaveBeenCalledWith(
            {
                testDir: '/tmp/happier-cli-update-test',
                env: expect.objectContaining({
                    HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: 'symlink',
                }),
            },
            expect.objectContaining({
                snapshotDir: '/tmp/happier-cli-update-test/cli-update-to',
                skipDistIntegrityCheck: true,
                skipSourceFreshnessCheck: true,
            }),
        );
        expect(cliLaunchSpecMock.resolveCliTestLaunchSpec.mock.calls[0]?.[0].env).not.toHaveProperty(
            'HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT',
        );
    });
});
