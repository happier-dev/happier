import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import {
    resolveAuthoritativePackagedRuntimeCustody,
    resolveAuthoritativePackagedRuntimeProjectRoot,
    resolvePackagedRuntimeEntrypoint,
} from './resolvePackagedRuntimeEntrypoint';
import {
    FirstPartyVersionRootIdentityError,
    resolveFirstPartyInstallLayout,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { resolveRuntimeRootFromEntrypointPath } from './resolveRuntimeEntrypointArgv';

const {
  readDefaultManagedReleaseChannelSyncMock,
  resolveInstalledFirstPartyComponentPathsMock,
} = vi.hoisted(() => ({
  readDefaultManagedReleaseChannelSyncMock: vi.fn<() => PublicReleaseRingId>(() => 'publicdev'),
  resolveInstalledFirstPartyComponentPathsMock: vi.fn((_params: { channel?: string } = {}) => ({
    installRoot: '/Users/test/.happier/cli-dev',
    currentPath: '/Users/test/.happier/cli-dev/current',
    previousPath: '/Users/test/.happier/cli-dev/previous',
    versionsDir: '/Users/test/.happier/cli-dev/versions',
    binaryPath: '/Users/test/.happier/cli-dev/current/happier',
    nodeEntrypointPath: '/Users/test/.happier/cli-dev/current/package-dist/index.mjs',
    shimPaths: ['/Users/test/.happier/bin/hdev'],
    // No version marker is present in the mock environment — the resolver
    // falls back to the junction path, so the `resolved*` paths shadow the
    // non-resolved ones. (See `resolveJunctionFreeCurrentPath` for the
    // platform-specific reason these fields exist.)
    resolvedCurrentPath: '/Users/test/.happier/cli-dev/current',
    resolvedBinaryPath: '/Users/test/.happier/cli-dev/current/happier',
    resolvedNodeEntrypointPath: '/Users/test/.happier/cli-dev/current/package-dist/index.mjs',
  })),
}));

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return {
        ...actual,
        existsSync: vi.fn(() => false),
        readFileSync: vi.fn(actual.readFileSync),
    };
});

vi.mock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>();
    return {
        ...actual,
        readDefaultManagedReleaseChannelSync: readDefaultManagedReleaseChannelSyncMock,
        resolveInstalledFirstPartyComponentPaths: resolveInstalledFirstPartyComponentPathsMock,
    };
});

vi.mock('@happier-dev/cli-common/firstPartyRuntime/resolveInstalledComponentPaths', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime/resolveInstalledComponentPaths')>();
    return {
        ...actual,
        resolveInstalledFirstPartyComponentPaths: resolveInstalledFirstPartyComponentPathsMock,
    };
});

vi.mock('@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel')>();
    return {
        ...actual,
        readDefaultManagedReleaseChannelSync: readDefaultManagedReleaseChannelSyncMock,
    };
});

vi.mock('@/projectPath', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/projectPath')>();
    return {
        ...actual,
        projectPath: () => '/repo',
    };
});

describe('resolvePackagedRuntimeEntrypoint', () => {
    const originalExecPath = process.execPath;
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const originalArgv = [...process.argv];
    afterEach(async () => {
        const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs');
        vi.mocked(readFileSync).mockReset().mockImplementation(actualFs.readFileSync);
        Object.defineProperty(process, 'platform', originalPlatformDescriptor);
        vi.mocked(existsSync).mockReset();
        vi.mocked(existsSync).mockReturnValue(false);
        readDefaultManagedReleaseChannelSyncMock.mockReset();
        readDefaultManagedReleaseChannelSyncMock.mockReturnValue('publicdev');
        resolveInstalledFirstPartyComponentPathsMock.mockReset();
        resolveInstalledFirstPartyComponentPathsMock.mockReturnValue({
            installRoot: '/Users/test/.happier/cli-dev',
            currentPath: '/Users/test/.happier/cli-dev/current',
            previousPath: '/Users/test/.happier/cli-dev/previous',
            versionsDir: '/Users/test/.happier/cli-dev/versions',
            binaryPath: '/Users/test/.happier/cli-dev/current/happier',
            nodeEntrypointPath: '/Users/test/.happier/cli-dev/current/package-dist/index.mjs',
            shimPaths: ['/Users/test/.happier/bin/hdev'],
            resolvedCurrentPath: '/Users/test/.happier/cli-dev/current',
            resolvedBinaryPath: '/Users/test/.happier/cli-dev/current/happier',
            resolvedNodeEntrypointPath: '/Users/test/.happier/cli-dev/current/package-dist/index.mjs',
        });
        Object.defineProperty(process, 'execPath', {
            value: originalExecPath,
            configurable: true,
        });
        process.argv = [...originalArgv];
    });

    it('turns a packaged current pointer into the exact immutable version-root identity', async () => {
        const homeDir = mkdtempSync(join(tmpdir(), 'happier-packaged-version-root-'));
        const processEnv = { ...process.env, HAPPIER_HOME_DIR: homeDir };
        const layout = resolveFirstPartyInstallLayout({
            componentId: 'happier-cli',
            channel: 'publicdev',
            processEnv,
        });
        try {
            mkdirSync(join(layout.versionsDir, 'version-a', 'package-dist'), { recursive: true });
            writeFileSync(join(layout.installRoot, 'current.version'), 'version-a\n', 'utf8');

            expect(resolveAuthoritativePackagedRuntimeCustody({
                moduleUrl: pathToFileURL(join(layout.currentPath, 'package-dist', 'chunk.js')).href,
                currentExecPath: '/usr/local/bin/node',
                argv: ['/usr/local/bin/node', join(layout.currentPath, 'package-dist', 'index.mjs')],
                processEnv,
            })).toEqual({
                root: realpathSync(join(layout.versionsDir, 'version-a')),
                packagedRuntime: {
                    kind: 'cli_version_root',
                    versionRootId: 'version-a',
                },
                provenance: 'packaged-module',
            });

            mkdirSync(join(layout.versionsDir, 'version-b'), { recursive: true });
            writeFileSync(join(layout.installRoot, 'current.version'), 'version-b\n', 'utf8');
            expect(resolveAuthoritativePackagedRuntimeCustody({
                moduleUrl: pathToFileURL(join(layout.currentPath, 'package-dist', 'chunk.js')).href,
                currentExecPath: '/usr/local/bin/node',
                argv: ['/usr/local/bin/node', join(layout.currentPath, 'package-dist', 'index.mjs')],
                processEnv,
            })?.packagedRuntime).toEqual({
                kind: 'cli_version_root',
                versionRootId: 'version-b',
            });
        } finally {
            rmSync(homeDir, { recursive: true, force: true });
        }
    });

    it('accepts an exact versions child and rejects packaged roots outside the managed layout', () => {
        const homeDir = mkdtempSync(join(tmpdir(), 'happier-packaged-direct-version-root-'));
        const processEnv = { ...process.env, HAPPIER_HOME_DIR: homeDir };
        const layout = resolveFirstPartyInstallLayout({
            componentId: 'happier-cli',
            channel: 'stable',
            processEnv,
        });
        const versionRoot = join(layout.versionsDir, 'version-a');
        try {
            mkdirSync(join(versionRoot, 'package-dist'), { recursive: true });
            expect(resolveAuthoritativePackagedRuntimeCustody({
                moduleUrl: pathToFileURL(join(versionRoot, 'package-dist', 'chunk.js')).href,
                currentExecPath: '/usr/local/bin/node',
                argv: ['/usr/local/bin/node', join(versionRoot, 'package-dist', 'index.mjs')],
                processEnv,
            })).toMatchObject({
                root: realpathSync(versionRoot),
                packagedRuntime: {
                    kind: 'cli_version_root',
                    versionRootId: 'version-a',
                },
            });

            expect(() => resolveAuthoritativePackagedRuntimeCustody({
                moduleUrl: 'file:///outside/runtime/package-dist/chunk.js',
                currentExecPath: '/usr/local/bin/node',
                argv: ['/usr/local/bin/node', '/outside/runtime/package-dist/index.mjs'],
                processEnv,
            })).toThrow(FirstPartyVersionRootIdentityError);
        } finally {
            rmSync(homeDir, { recursive: true, force: true });
        }
    });

    it.each([
        ['its exact version', (layout: ReturnType<typeof resolveFirstPartyInstallLayout>) => join(layout.versionsDir, 'version-a')],
        ['the current pointer', (layout: ReturnType<typeof resolveFirstPartyInstallLayout>) => layout.currentPath],
    ])('recognizes a server-wide install from %s when the terminal does not name its home', (_label, launchRoot) => {
        const scratchDir = mkdtempSync(join(tmpdir(), 'happier-packaged-server-wide-'));
        const layout = resolveFirstPartyInstallLayout({ componentId: 'happier-cli', channel: 'publicdev',
            processEnv: { HAPPIER_FIRST_PARTY_INSTALL_HOME: join(scratchDir, 'opt', 'happier') } });
        const versionRoot = join(layout.versionsDir, 'version-a');
        try {
            mkdirSync(join(versionRoot, 'package-dist'), { recursive: true });
            writeFileSync(join(layout.installRoot, 'current.version'), 'version-a\n', 'utf8');
            const root = launchRoot(layout);
            expect(resolveAuthoritativePackagedRuntimeCustody({
                moduleUrl: pathToFileURL(join(root, 'package-dist', 'chunk.js')).href,
                currentExecPath: join(root, 'happier'),
                argv: [join(root, 'happier'), join(root, 'package-dist', 'index.mjs')],
                processEnv: { HAPPIER_HOME_DIR: join(scratchDir, 'home', '.happier') },
            })).toMatchObject({
                root: realpathSync(versionRoot),
                packagedRuntime: { kind: 'cli_version_root', versionRootId: 'version-a' },
            });
        } finally {
            rmSync(scratchDir, { recursive: true, force: true });
        }
    });

    it('accepts a physical package-dist module under an aliased managed home', () => {
        const scratchDir = mkdtempSync(join(tmpdir(), 'happier-packaged-aliased-home-'));
        const homeDir = join(scratchDir, 'home-alias');
        try {
            mkdirSync(join(scratchDir, 'home'));
            symlinkSync(realpathSync(join(scratchDir, 'home')), homeDir, process.platform === 'win32' ? 'junction' : 'dir');
            const processEnv = { ...process.env, HAPPIER_HOME_DIR: homeDir };
            const layout = resolveFirstPartyInstallLayout({ componentId: 'happier-cli', channel: 'publicdev', processEnv });
            const versionRoot = join(layout.versionsDir, 'version-a');
            mkdirSync(join(versionRoot, 'package-dist'), { recursive: true });
            const physicalRoot = realpathSync(versionRoot);

            expect(resolveAuthoritativePackagedRuntimeCustody({
                moduleUrl: pathToFileURL(join(physicalRoot, 'package-dist', 'chunk.js')).href,
                currentExecPath: process.execPath,
                argv: [process.execPath, join(versionRoot, 'package-dist', 'index.mjs')],
                processEnv,
            })).toEqual({
                root: physicalRoot,
                packagedRuntime: { kind: 'cli_version_root', versionRootId: 'version-a' },
                provenance: 'packaged-module',
            });
        } finally {
            rmSync(scratchDir, { recursive: true, force: true });
        }
    });

    it('keeps source layouts out of packaged version-root custody', () => {
        expect(resolveAuthoritativePackagedRuntimeCustody({
            moduleUrl: 'file:///repo/apps/cli/src/packagedRuntime/runtimeOwner.ts',
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', '/usr/local/bin/vitest'],
            processEnv: { HAPPIER_STACK_CLI_ROOT_DIR: '/repo/apps/cli' },
        })).toBeNull();
    });

    it('keeps producer snapshot and physical daemon artifact custody on the same immutable identity', () => {
        const stackRoot = mkdtempSync(join(tmpdir(), 'happier-producer-custody-'));
        const artifactId = '1dfbd5fd4809f0fe';
        const artifactDir = join(stackRoot, 'artifacts', 'daemon', artifactId);
        const payloadRoot = join(artifactDir, 'payload');
        const snapshotRoot = join(stackRoot, 'runtime', 'builds', 'ac31bc97e9707511');
        try {
            mkdirSync(join(payloadRoot, 'package-dist'), { recursive: true });
            mkdirSync(snapshotRoot, { recursive: true });
            writeFileSync(join(artifactDir, 'manifest.json'), JSON.stringify({
                version: 1,
                component: 'daemon',
                artifactFingerprint: artifactId,
                sourceFingerprint: '03f801f4867bd6df',
                payloadDir: 'payload',
                entrypoint: 'happier',
            }));
            const snapshotCliRoot = join(snapshotRoot, 'cli');
            symlinkSync(payloadRoot, snapshotCliRoot, process.platform === 'win32' ? 'junction' : 'dir');
            for (const runtimeRoot of [snapshotCliRoot, payloadRoot]) {
                for (const native of [false, true]) {
                    expect(resolveAuthoritativePackagedRuntimeCustody({
                        moduleUrl: native ? 'file:///$bunfs/root/happier' : pathToFileURL(join(runtimeRoot, 'package-dist', 'chunk.js')).href,
                        currentExecPath: native ? join(runtimeRoot, 'happier') : process.execPath,
                        argv: native ? [join(runtimeRoot, 'happier'), '/$bunfs/root/happier'] : [process.execPath, join(runtimeRoot, 'package-dist', 'index.mjs')],
                        processEnv: { HAPPIER_HOME_DIR: join(stackRoot, 'consumer-home') },
                    })).toMatchObject({
                        root: realpathSync(payloadRoot),
                        packagedRuntime: { kind: 'pinned_runner_snapshot', snapshotId: artifactId },
                    });
                }
            }
            // A directory name alone must not grant a different artifact's custody.
            writeFileSync(join(artifactDir, 'manifest.json'), JSON.stringify({
                version: 1, component: 'daemon', artifactFingerprint: 'another-artifact', payloadDir: 'payload',
            }));
            expect(() => resolveAuthoritativePackagedRuntimeCustody({
                moduleUrl: pathToFileURL(join(payloadRoot, 'package-dist', 'chunk.js')).href,
                argv: [process.execPath, join(payloadRoot, 'package-dist', 'index.mjs')],
            })).toThrow(FirstPartyVersionRootIdentityError);
        } finally {
            rmSync(stackRoot, { recursive: true, force: true });
        }
    });

    it.each([
        'file:///repo/apps/cli/src/packagedRuntime/runtimeOwner.ts',
        'file:///repo/apps/cli/dist/packagedRuntime/runtimeOwner.js',
    ])('classifies a direct source %s module before any managed-installed fallback', (moduleUrl) => {
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return path === '/repo/apps/cli/src'
                || path === '/Users/test/.happier/cli-dev/current/package-dist/index.mjs';
        });

        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl,
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', '/usr/local/bin/vitest'],
        })).toEqual({
            root: '/repo/apps/cli',
            provenance: 'source-module',
        });
    });

    it('classifies a dist module without a source owner as packaged authority', () => {
        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl: 'file:///runtime/node_modules/@happier-dev/cli/dist/runtimeOwner.js',
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', '/runtime/node_modules/@happier-dev/cli/bin/happier.mjs'],
        })).toEqual({
            root: '/runtime/node_modules/@happier-dev/cli',
            provenance: 'packaged-module',
        });
    });

    // The stack PM renames `dist` to `.dist.hstack-backup` while a rebuild is in
    // flight and the bin importer boots that layout as a supported runtime tree.
    // A toolchain module loaded from it must still classify its checkout — the
    // plugin-authoring prepublication materialization fails closed otherwise.
    it('classifies a .dist.hstack-backup module as its source checkout authority', () => {
        vi.mocked(existsSync).mockImplementation((pathLike) => String(pathLike) === '/repo/apps/cli/src');

        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl: 'file:///repo/apps/cli/.dist.hstack-backup/packagedRuntime/runtimeOwner.js',
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', '/repo/apps/cli/bin/happier.mjs'],
        })).toEqual({
            root: '/repo/apps/cli',
            provenance: 'source-module',
        });
    });

    it('classifies a .dist.hstack-backup module without a source owner as packaged authority', () => {
        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl: 'file:///runtime/current/.dist.hstack-backup/chunk.js',
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', '/runtime/current/bin/happier.mjs'],
        })).toEqual({
            root: '/runtime/current',
            provenance: 'packaged-module',
        });
    });

    it('resolves a launched index.mjs entrypoint from .dist.hstack-backup to its runtime root', () => {
        expect(resolveRuntimeRootFromEntrypointPath('/runtime/current/cli/.dist.hstack-backup/index.mjs')).toBe(
            '/runtime/current/cli',
        );
    });

    it.each([
        ['direct', '.runner-snapshots'],
        ['legacy-dist', join('dist', '.runner-snapshots')],
    ])('maps a %s source runner snapshot to its exact backing project root', (_label, snapshotDir) => {
        const sourceRoot = mkdtempSync(join(tmpdir(), 'happier-runtime-source-snapshot-'));
        mkdirSync(join(sourceRoot, 'src'), { recursive: true });
        writeFileSync(join(sourceRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/cli' }), 'utf8');
        const snapshotRoot = join(sourceRoot, snapshotDir, '0123456789abcdef');
        try {
            expect(resolveAuthoritativePackagedRuntimeProjectRoot({
                moduleUrl: pathToFileURL(join(snapshotRoot, 'chunk.js')).href,
                currentExecPath: '/usr/local/bin/node',
                argv: ['/usr/local/bin/node', join(snapshotRoot, 'index.mjs')],
                processEnv: { HAPPIER_STACK_CLI_ROOT_DIR: sourceRoot },
            })).toEqual({
                root: sourceRoot,
                provenance: 'source-snapshot',
            });
        } finally {
            rmSync(sourceRoot, { recursive: true, force: true });
        }
    });

    it('uses the exact executing runner snapshot as bundled first-party custody', () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-runtime-repo-stack-snapshot-'));
        const cliRoot = join(repoRoot, 'apps', 'cli');
        mkdirSync(join(cliRoot, 'src'), { recursive: true });
        writeFileSync(join(cliRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/cli' }), 'utf8');
        const snapshotId = '0123456789abcdef-runtime-workspace-package-dist-v6';
        const snapshotRoot = join(cliRoot, '.runner-snapshots', snapshotId);
        try {
            mkdirSync(join(snapshotRoot, 'package-dist'), { recursive: true });
            expect(resolveAuthoritativePackagedRuntimeCustody({
                moduleUrl: pathToFileURL(join(snapshotRoot, 'package-dist', 'chunk.js')).href,
                currentExecPath: '/usr/local/bin/node',
                argv: ['/usr/local/bin/node', join(snapshotRoot, 'package-dist', 'index.mjs')],
                processEnv: {
                    HAPPIER_STACK_CLI_ROOT_DIR: repoRoot,
                    HAPPIER_STACK_REPO_DIR: repoRoot,
                },
            })).toEqual({
                root: realpathSync(snapshotRoot),
                packagedRuntime: {
                    kind: 'pinned_runner_snapshot',
                    snapshotId,
                },
                provenance: 'packaged-snapshot',
            });
        } finally {
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('does not classify an env-matched snapshot as source without the CLI source owner', () => {
        const runtimeRoot = mkdtempSync(join(tmpdir(), 'happier-runtime-packaged-snapshot-'));
        const snapshotRoot = join(runtimeRoot, '.runner-snapshots', '0123456789abcdef');
        try {
            expect(resolveAuthoritativePackagedRuntimeProjectRoot({
                moduleUrl: pathToFileURL(join(snapshotRoot, 'chunk.js')).href,
                currentExecPath: '/usr/local/bin/node',
                argv: ['/usr/local/bin/node', join(snapshotRoot, 'index.mjs')],
                processEnv: { HAPPIER_STACK_CLI_ROOT_DIR: runtimeRoot },
            })).toEqual({
                root: snapshotRoot,
                provenance: 'packaged-snapshot',
            });
        } finally {
            rmSync(runtimeRoot, { recursive: true, force: true });
        }
    });

    it('does not classify a snapshot as source merely because its backing root contains src', () => {
        vi.mocked(existsSync).mockImplementation((pathLike) => String(pathLike) === '/runtime/current/src');

        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl: 'file:///runtime/current/.runner-snapshots/0123456789abcdef/chunk.js',
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', '/runtime/current/.runner-snapshots/0123456789abcdef/index.mjs'],
            processEnv: {},
        })).toEqual({
            root: '/runtime/current/.runner-snapshots/0123456789abcdef',
            provenance: 'packaged-snapshot',
        });
    });

    it('identifies an npm install by the build it carries, and says when npm replaced a running one', () => {
        const prefix = mkdtempSync(join(tmpdir(), 'happier-npm-install-'));
        const packageRoot = join(prefix, 'lib', 'node_modules', '@happier-dev', 'cli');
        const params = {
            moduleUrl: pathToFileURL(join(packageRoot, 'package-dist', 'chunk.js')).href,
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', join(packageRoot, 'package-dist', 'index.mjs')],
            processEnv: { HAPPIER_HOME_DIR: join(prefix, 'home') },
        };
        try {
            mkdirSync(join(packageRoot, 'package-dist'), { recursive: true });
            expect(() => resolveAuthoritativePackagedRuntimeCustody(params)).toThrow(FirstPartyVersionRootIdentityError);
            writeFileSync(join(packageRoot, 'package-dist', '.build-manifest.json'), JSON.stringify({ fingerprint: 'a0f6b624c2d62dcb' }));
            expect(resolveAuthoritativePackagedRuntimeCustody(params)).toEqual({
                root: realpathSync(packageRoot),
                packagedRuntime: { kind: 'cli_version_root', versionRootId: 'a0f6b624c2d62dcb' },
                provenance: 'packaged-module',
            });
            expect(() => resolveAuthoritativePackagedRuntimeCustody({ ...params, retainedVersionRootId: '0123456789abcdef' }))
                .toThrow(expect.objectContaining({ code: 'FIRST_PARTY_VERSION_ROOT_UNAVAILABLE' }));
        } finally {
            rmSync(prefix, { recursive: true, force: true });
        }
    });

    it('classifies an exact package-dist module as packaged authority', () => {
        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl: 'file:///runtime/current/package-dist/chunk.js',
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', '/runtime/current/package-dist/index.mjs'],
        })).toEqual({
            root: '/runtime/current',
            provenance: 'packaged-module',
        });
    });

    it.each(['dist', 'package-dist'])('gives a CLI started from the %s of a checkout the source role', (tree) => {
        vi.mocked(existsSync).mockImplementation((pathLike) => String(pathLike) === '/repo/apps/cli/src');
        const params = {
            moduleUrl: `file:///repo/apps/cli/${tree}/chunk.js`,
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', `/repo/apps/cli/${tree}/index.mjs`],
            processEnv: {},
        };
        expect(resolveAuthoritativePackagedRuntimeProjectRoot(params)).toEqual({ root: '/repo/apps/cli', provenance: 'source-module' });
        expect(resolveAuthoritativePackagedRuntimeCustody(params)).toBeNull();
    });

    it('keeps package-dist authoritative when an install ancestor is named src', () => {
        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl: 'file:///workspace/src/npm/node_modules/@happier-dev/cli/package-dist/chunk.js',
            currentExecPath: '/usr/local/bin/node',
            argv: [
                '/usr/local/bin/node',
                '/workspace/src/npm/node_modules/@happier-dev/cli/package-dist/index.mjs',
            ],
        })).toEqual({
            root: '/workspace/src/npm/node_modules/@happier-dev/cli',
            provenance: 'packaged-module',
        });
    });

    it('keeps the exact launched payload authoritative instead of accepting another installed channel', () => {
        vi.mocked(existsSync).mockImplementation((pathLike) => (
            String(pathLike) === '/Users/test/.happier/cli-dev/current/package-dist/index.mjs'
        ));

        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl: 'file:///$bunfs/root/chunk.js',
            currentExecPath: '/usr/local/bin/node',
            argv: ['/usr/local/bin/node', '/runtime/active/package-dist/index.mjs'],
        })).toEqual({
            root: '/runtime/active',
            provenance: 'packaged-launch',
        });
    });

    it('returns no authority for an embedded-only launch instead of sweeping installed channels', () => {
        vi.mocked(existsSync).mockImplementation((pathLike) => (
            String(pathLike) === '/Users/test/.happier/cli-dev/current/package-dist/index.mjs'
        ));

        expect(resolveAuthoritativePackagedRuntimeProjectRoot({
            moduleUrl: 'file:///$bunfs/root/chunk.js',
            currentExecPath: '/$bunfs/root/happier',
            argv: ['/$bunfs/root/happier'],
        })).toBeNull();
    });

    it('prefers package-dist next to a self-contained cli executable when available', () => {
        Object.defineProperty(process, 'execPath', {
            value: '/runtime/current/cli/happier',
            configurable: true,
        });
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return path === '/runtime/current/cli/package-dist/backends/codex/happyMcpStdioBridge.mjs';
        });

        expect(resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs')).toBe(
            '/runtime/current/cli/package-dist/backends/codex/happyMcpStdioBridge.mjs',
        );
    });

    it('prefers the runtime snapshot root derived from any packaged argv entrypoint', () => {
        Object.defineProperty(process, 'execPath', {
            value: 'C:\\Program Files\\Bun\\bun.exe',
            configurable: true,
        });
        process.argv = [
            'bun',
            'B:/~BUN/root/happier.exe',
            'C:\\Users\\test\\happier-v0.2.10-windows-x64\\package-dist\\index.mjs',
            'claude',
            '--happy-starting-mode',
            'remote',
            '--started-by',
            'daemon',
        ];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike).replaceAll('\\', '/');
            return path === 'C:/Users/test/happier-v0.2.10-windows-x64/package-dist/backends/codex/happyMcpStdioBridge.mjs';
        });

        expect(
            resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs').replaceAll('\\', '/'),
        ).toBe('C:/Users/test/happier-v0.2.10-windows-x64/package-dist/backends/codex/happyMcpStdioBridge.mjs');
    });

    it('prefers the current argv[1] runtime snapshot over managed-installed payloads when both exist', () => {
        Object.defineProperty(process, 'execPath', {
            value: '/usr/local/bin/node',
            configurable: true,
        });
        process.argv = ['/usr/local/bin/node', '/runtime/current/cli/package-dist/index.mjs'];
        readDefaultManagedReleaseChannelSyncMock.mockReturnValue('stable');
        resolveInstalledFirstPartyComponentPathsMock.mockImplementation((params: { channel?: string } = {}) => {
            if (params.channel === 'stable') {
                return {
                    installRoot: '/Users/test/.happier/cli',
                    currentPath: '/Users/test/.happier/cli/current',
                    previousPath: '/Users/test/.happier/cli/previous',
                    versionsDir: '/Users/test/.happier/cli/versions',
                    binaryPath: '/Users/test/.happier/cli/current/happier',
                    nodeEntrypointPath: '/Users/test/.happier/cli/current/package-dist/index.mjs',
                    shimPaths: ['/Users/test/.happier/bin/happier'],
                    resolvedCurrentPath: '/Users/test/.happier/cli/versions/0.2.6',
                    resolvedBinaryPath: '/Users/test/.happier/cli/versions/0.2.6/happier',
                    resolvedNodeEntrypointPath: '/Users/test/.happier/cli/versions/0.2.6/package-dist/index.mjs',
                };
            }
            return {
                installRoot: '/Users/test/.happier/cli-preview',
                currentPath: '/Users/test/.happier/cli-preview/current',
                previousPath: '/Users/test/.happier/cli-preview/previous',
                versionsDir: '/Users/test/.happier/cli-preview/versions',
                binaryPath: '/Users/test/.happier/cli-preview/current/happier',
                nodeEntrypointPath: '/Users/test/.happier/cli-preview/current/package-dist/index.mjs',
                shimPaths: ['/Users/test/.happier/bin/hprev'],
                resolvedCurrentPath: '/Users/test/.happier/cli-preview/versions/0.2.6-preview.9',
                resolvedBinaryPath: '/Users/test/.happier/cli-preview/versions/0.2.6-preview.9/happier',
                resolvedNodeEntrypointPath: '/Users/test/.happier/cli-preview/versions/0.2.6-preview.9/package-dist/index.mjs',
            };
        });
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return (
                path === '/runtime/current/cli/package-dist/backends/codex/happyMcpStdioBridge.mjs'
                || path === '/Users/test/.happier/cli/versions/0.2.6/package-dist/index.mjs'
                || path === '/Users/test/.happier/cli/versions/0.2.6/package-dist/backends/codex/happyMcpStdioBridge.mjs'
            );
        });

        expect(resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs')).toBe(
            '/runtime/current/cli/package-dist/backends/codex/happyMcpStdioBridge.mjs',
        );
    });

    it('prefers the managed installed cli payload root over a checkout root when running from a bundled binary', () => {
        Object.defineProperty(process, 'execPath', {
            value: '/$bunfs/root/happier',
            configurable: true,
        });
        process.argv = ['/$bunfs/root/happier'];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return (
                path === '/Users/test/.happier/cli-dev/current/package-dist/index.mjs'
                || path === '/Users/test/.happier/cli-dev/current/package-dist/backends/codex/happyMcpStdioBridge.mjs'
                || path === '/repo/package-dist/backends/codex/happyMcpStdioBridge.mjs'
            );
        });

        expect(resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs')).toBe(
            '/Users/test/.happier/cli-dev/current/package-dist/backends/codex/happyMcpStdioBridge.mjs',
        );
    });

    it('prefers the installed cli payload root when launched from the stable bin shim path', () => {
        Object.defineProperty(process, 'execPath', {
            value: '/Users/test/.happier/bin/happier.exe',
            configurable: true,
        });
        process.argv = ['/Users/test/.happier/bin/happier.exe'];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return path === '/Users/test/.happier/cli/current/package-dist/backends/codex/happyMcpStdioBridge.mjs';
        });

        expect(resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs')).toBe(
            '/Users/test/.happier/cli/current/package-dist/backends/codex/happyMcpStdioBridge.mjs',
        );
    });

    it('prefers the installed preview cli payload root when launched from the hprev shim path', () => {
        Object.defineProperty(process, 'execPath', {
            value: '/Users/test/.happier/bin/hprev',
            configurable: true,
        });
        process.argv = ['/Users/test/.happier/bin/hprev'];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return path === '/Users/test/.happier/cli-preview/current/package-dist/backends/codex/happyMcpStdioBridge.mjs';
        });

        expect(resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs')).toBe(
            '/Users/test/.happier/cli-preview/current/package-dist/backends/codex/happyMcpStdioBridge.mjs',
        );
    });

    it('accepts legacy preview shim names when resolving managed runtime roots', () => {
        Object.defineProperty(process, 'execPath', {
            value: '/Users/test/.happier/bin/happier-preview.exe',
            configurable: true,
        });
        process.argv = ['/Users/test/.happier/bin/happier-preview.exe'];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return path === '/Users/test/.happier/cli-preview/current/package-dist/backends/codex/happyMcpStdioBridge.mjs';
        });

        expect(resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs')).toBe(
            '/Users/test/.happier/cli-preview/current/package-dist/backends/codex/happyMcpStdioBridge.mjs',
        );
    });

    it('prefers the installed publicdev cli payload root when launched from the hdev shim path', () => {
        Object.defineProperty(process, 'execPath', {
            value: '/Users/test/.happier/bin/hdev.exe',
            configurable: true,
        });
        process.argv = ['/Users/test/.happier/bin/hdev.exe'];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return path === '/Users/test/.happier/cli-dev/current/package-dist/backends/codex/happyMcpStdioBridge.mjs';
        });

        expect(resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs')).toBe(
            '/Users/test/.happier/cli-dev/current/package-dist/backends/codex/happyMcpStdioBridge.mjs',
        );
    });

    it('uses the launched managed shim channel before the default managed channel', () => {
        // Windows drive paths use the Windows environment and filesystem boundaries.
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
        vi.mocked(readFileSync).mockReturnValue('0.2.5-dev.102.1');
        readDefaultManagedReleaseChannelSyncMock.mockReturnValue('stable');
        resolveInstalledFirstPartyComponentPathsMock.mockImplementation((params: { channel?: string } = {}) => {
            if (params.channel === 'publicdev') {
                return {
                    installRoot: 'C:/Users/test/.happier/cli-dev',
                    currentPath: 'C:/Users/test/.happier/cli-dev/current',
                    previousPath: 'C:/Users/test/.happier/cli-dev/previous',
                    versionsDir: 'C:/Users/test/.happier/cli-dev/versions',
                    binaryPath: 'C:/Users/test/.happier/cli-dev/current/happier.exe',
                    nodeEntrypointPath: 'C:/Users/test/.happier/cli-dev/current/package-dist/index.mjs',
                    shimPaths: ['C:/Users/test/.happier/bin/hdev.exe'],
                    resolvedCurrentPath: 'C:/Users/test/.happier/cli-dev/versions/0.2.5-dev.102.1',
                    resolvedBinaryPath: 'C:/Users/test/.happier/cli-dev/versions/0.2.5-dev.102.1/happier.exe',
                    resolvedNodeEntrypointPath: 'C:/Users/test/.happier/cli-dev/versions/0.2.5-dev.102.1/package-dist/index.mjs',
                };
            }
            return {
                installRoot: 'C:/Users/test/.happier/cli',
                currentPath: 'C:/Users/test/.happier/cli/current',
                previousPath: 'C:/Users/test/.happier/cli/previous',
                versionsDir: 'C:/Users/test/.happier/cli/versions',
                binaryPath: 'C:/Users/test/.happier/cli/current/happier.exe',
                nodeEntrypointPath: 'C:/Users/test/.happier/cli/current/package-dist/index.mjs',
                shimPaths: ['C:/Users/test/.happier/bin/happier.exe'],
                resolvedCurrentPath: 'C:/Users/test/.happier/cli/versions/0.2.1',
                resolvedBinaryPath: 'C:/Users/test/.happier/cli/versions/0.2.1/happier.exe',
                resolvedNodeEntrypointPath: 'C:/Users/test/.happier/cli/versions/0.2.1/package-dist/index.mjs',
            };
        });
        Object.defineProperty(process, 'execPath', {
            value: 'C:\\Users\\test\\.happier\\bin\\hdev.exe',
            configurable: true,
        });
        process.argv = ['C:\\Users\\test\\.happier\\bin\\hdev.exe'];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike).replaceAll('\\', '/');
            return path === 'C:/Users/test/.happier/cli-dev/versions/0.2.5-dev.102.1/package-dist/backends/codex/happyMcpStdioBridge.mjs'
                || path === 'C:/Users/test/.happier/cli-dev/versions/0.2.5-dev.102.1/package-dist/index.mjs';
        });

        expect(
            resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs').replaceAll('\\', '/'),
        ).toBe('C:/Users/test/.happier/cli-dev/versions/0.2.5-dev.102.1/package-dist/backends/codex/happyMcpStdioBridge.mjs');
    });

    it('handles Windows-style stable shim and package-dist paths', () => {
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
        Object.defineProperty(process, 'execPath', {
            value: 'C:\\Users\\test\\.happier\\bin\\happier.exe',
            configurable: true,
        });
        process.argv = [
            'C:\\Users\\test\\.happier\\bin\\happier.exe',
            'C:\\Users\\test\\.happier\\cli\\current\\package-dist\\index.mjs',
        ];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike).replaceAll('\\', '/');
            return path === 'C:/Users/test/.happier/cli/current/package-dist/backends/codex/happyMcpStdioBridge.mjs';
        });

        expect(
            resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs').replaceAll('\\', '/'),
        ).toBe('C:/Users/test/.happier/cli/current/package-dist/backends/codex/happyMcpStdioBridge.mjs');
    });

    it('ignores embedded bun bundle paths and falls back to the real argv binary path', async () => {
        vi.doMock('@/projectPath', () => ({
            projectPath: () => '/$bunfs',
        }));
        vi.resetModules();

        const { resolvePackagedRuntimeEntrypoint: resolveFromEmbeddedBundle } = await import('./resolvePackagedRuntimeEntrypoint');
        Object.defineProperty(process, 'execPath', {
            value: '/$bunfs/root/happier',
            configurable: true,
        });
        process.argv = ['/runtime/current/cli/happier'];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike);
            return path === '/runtime/current/cli/package-dist/backends/codex/happyMcpStdioBridge.mjs';
        });

        expect(resolveFromEmbeddedBundle('backends/codex/happyMcpStdioBridge.mjs')).toBe(
            '/runtime/current/cli/package-dist/backends/codex/happyMcpStdioBridge.mjs',
        );

        vi.doUnmock('@/projectPath');
        vi.resetModules();
    });

    it('falls back to any installed managed channel root when default-channel payload is unavailable under embedded bun launch', () => {
        readDefaultManagedReleaseChannelSyncMock.mockReturnValue('stable');
        resolveInstalledFirstPartyComponentPathsMock.mockImplementation((params: { channel?: string } = {}) => {
            if (params.channel === 'stable') {
                return {
                    installRoot: 'C:/Users/test/.happier/cli',
                    currentPath: 'C:/Users/test/.happier/cli/current',
                    previousPath: 'C:/Users/test/.happier/cli/previous',
                    versionsDir: 'C:/Users/test/.happier/cli/versions',
                    binaryPath: 'C:/Users/test/.happier/cli/current/happier.exe',
                    nodeEntrypointPath: 'C:/Users/test/.happier/cli/current/package-dist/index.mjs',
                    shimPaths: ['C:/Users/test/.happier/bin/happier.exe'],
                    resolvedCurrentPath: 'C:/Users/test/.happier/cli/versions/0.2.6',
                    resolvedBinaryPath: 'C:/Users/test/.happier/cli/versions/0.2.6/happier.exe',
                    resolvedNodeEntrypointPath: 'C:/Users/test/.happier/cli/versions/0.2.6/package-dist/index.mjs',
                };
            }
            if (params.channel === 'preview') {
                return {
                    installRoot: 'C:/Users/test/.happier/cli-preview',
                    currentPath: 'C:/Users/test/.happier/cli-preview/current',
                    previousPath: 'C:/Users/test/.happier/cli-preview/previous',
                    versionsDir: 'C:/Users/test/.happier/cli-preview/versions',
                    binaryPath: 'C:/Users/test/.happier/cli-preview/current/happier.exe',
                    nodeEntrypointPath: 'C:/Users/test/.happier/cli-preview/current/package-dist/index.mjs',
                    shimPaths: ['C:/Users/test/.happier/bin/hprev.exe'],
                    resolvedCurrentPath: 'C:/Users/test/.happier/cli-preview/versions/0.2.6-preview.9',
                    resolvedBinaryPath: 'C:/Users/test/.happier/cli-preview/versions/0.2.6-preview.9/happier.exe',
                    resolvedNodeEntrypointPath: 'C:/Users/test/.happier/cli-preview/versions/0.2.6-preview.9/package-dist/index.mjs',
                };
            }
            return {
                installRoot: 'C:/Users/test/.happier/cli-dev',
                currentPath: 'C:/Users/test/.happier/cli-dev/current',
                previousPath: 'C:/Users/test/.happier/cli-dev/previous',
                versionsDir: 'C:/Users/test/.happier/cli-dev/versions',
                binaryPath: 'C:/Users/test/.happier/cli-dev/current/happier.exe',
                nodeEntrypointPath: 'C:/Users/test/.happier/cli-dev/current/package-dist/index.mjs',
                shimPaths: ['C:/Users/test/.happier/bin/hdev.exe'],
                resolvedCurrentPath: 'C:/Users/test/.happier/cli-dev/versions/0.2.6-dev.1',
                resolvedBinaryPath: 'C:/Users/test/.happier/cli-dev/versions/0.2.6-dev.1/happier.exe',
                resolvedNodeEntrypointPath: 'C:/Users/test/.happier/cli-dev/versions/0.2.6-dev.1/package-dist/index.mjs',
            };
        });
        Object.defineProperty(process, 'execPath', {
            value: 'C:\\Program Files\\Bun\\bun.exe',
            configurable: true,
        });
        process.argv = ['bun', 'B:/~BUN/root/happier.exe', 'daemon', 'start'];
        vi.mocked(existsSync).mockImplementation((pathLike) => {
            const path = String(pathLike).replaceAll('\\', '/');
            return path === 'C:/Users/test/.happier/cli-preview/versions/0.2.6-preview.9/package-dist/backends/codex/happyMcpStdioBridge.mjs'
                || path === 'C:/Users/test/.happier/cli-preview/versions/0.2.6-preview.9/package-dist/index.mjs';
        });

        expect(
            resolvePackagedRuntimeEntrypoint('backends/codex/happyMcpStdioBridge.mjs').replaceAll('\\', '/'),
        ).toBe('C:/Users/test/.happier/cli-preview/versions/0.2.6-preview.9/package-dist/backends/codex/happyMcpStdioBridge.mjs');
    });
});
