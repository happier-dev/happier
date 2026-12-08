import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { logger } from '@/ui/logger';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ensureInstalledFirstPartyComponent, FIRST_PARTY_INSTALL_HOME_ENV_KEY, MUTAGEN_ENGINE_PROTOCOL_EPOCH,
    MUTAGEN_ENGINE_VERSION, resolveFirstPartyInstallLayout, resolveMutagenEngineArtifactPaths,
    resolveMutagenEngineArtifactTarget } from '@happier-dev/cli-common/firstPartyRuntime';
import { resolveRemoteInstalledFirstPartyBinaryPath } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { resolveAuthoritativePackagedRuntimeCustody } from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';
import { resolveWorkspaceSyncNativeRuntime } from '@/workspaces/sync/workspaceSyncNativeRuntime';
import { resolveManagedWorkspaceEffectLaunch } from './workspaceEffectArgv';

it.skipIf(process.platform === 'win32').each(['prepared', 'cold', 'baked'] as const)(
    'resolves SCM custody and verifies the Copy once engine on a %s guest', async placement => {
        const scratch = await mkdtemp(join(tmpdir(), 'managed-workspace-effect-'));
        const home = join(scratch, 'home', 'happier-bootstrap.guest');
        const installHome = placement !== 'cold' ? join(scratch, 'opt', 'happier') : join(home, '.happier');
        onTestFinished(async () => {
            if (placement !== 'cold') await chmod(installHome, 0o755);
            await rm(scratch, { recursive: true, force: true });
        });
        const channel = 'publicdev';
        const binaryPath = resolveRemoteInstalledFirstPartyBinaryPath({
            componentId: 'happier-cli', channel, remoteHomeDir: installHome,
        });
        const layout = resolveFirstPartyInstallLayout({ componentId: 'happier-cli', channel,
            processEnv: { [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: installHome } });
        const versionRoot = join(layout.versionsDir, 'cut65');
        await mkdir(join(versionRoot, 'package-dist'), { recursive: true });
        await mkdir(home, { recursive: true });
        await symlink(versionRoot, layout.currentPath);
        // Observe the shell launch environment, then resolve real packaged custody.
        await writeFile(binaryPath, '#!/bin/sh\ntest "$1" = workspace-effect || exit 1\nenv\n', { mode: 0o755 });
        if (placement === 'prepared') await chmod(installHome, 0o555);
        const launch = resolveManagedWorkspaceEffectLaunch({
            root: join(home, 'workspace parent'), binaryPath, createParent: true,
        });
        const [shell, ...args] = launch.argv;
        const { stdout } = await promisify(execFile)(shell!, args, {
            env: { PATH: process.env.PATH, HOME: home, USER: 'happier-bootstrap' },
        });
        const processEnv = Object.fromEntries(stdout.trimEnd().split('\n').map(line => {
            const divider = line.indexOf('=');
            return [line.slice(0, divider), line.slice(divider + 1)];
        }));
        const entry = join(versionRoot, 'package-dist', 'index.mjs');
        expect(resolveAuthoritativePackagedRuntimeCustody({
            moduleUrl: pathToFileURL(entry).href, currentExecPath: await realpath(binaryPath),
            argv: [binaryPath, entry], processEnv,
        })).toMatchObject({ root: await realpath(versionRoot),
            packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cut65' } });

        // Substitute release payload bytes. The first-party installer still takes its
        // real mutation lock, promotes the payload and resolves the installed paths.
        const payloadRoot = join(scratch, 'engine-payload');
        const payload = resolveMutagenEngineArtifactPaths(payloadRoot, resolveMutagenEngineArtifactTarget());
        await mkdir(join(payloadRoot, 'bin'), { recursive: true });
        await writeFile(payload.managerPath, 'manager', { mode: 0o755 });
        await writeFile(payload.agentPath, 'agent', { mode: 0o755 });
        const stagedRoot = await realpath(payloadRoot);
        const priorInstallHome = process.env[FIRST_PARTY_INSTALL_HOME_ENV_KEY];
        const priorStateHome = process.env.HAPPIER_HOME_DIR;
        vi.stubEnv(FIRST_PARTY_INSTALL_HOME_ENV_KEY, processEnv[FIRST_PARTY_INSTALL_HOME_ENV_KEY]);
        vi.stubEnv('HAPPIER_HOME_DIR', join(home, '.happier'));
        const timing = vi.spyOn(logger, 'infoFile');
        const guestTiming = { managedId: 'sandbox', operationId: 'copy' };
        const verifiedRoots: string[] = [];
        const assertPayload: NonNullable<Parameters<typeof resolveWorkspaceSyncNativeRuntime>[0]['assertPayload']> = async ({ payloadRoot }) => {
            const paths = resolveMutagenEngineArtifactPaths(payloadRoot, resolveMutagenEngineArtifactTarget());
            expect(await readFile(paths.agentPath, 'utf8')).toBe('agent');
            verifiedRoots.push(await realpath(payloadRoot));
            return { engineVersion: MUTAGEN_ENGINE_VERSION, protocolEpoch: MUTAGEN_ENGINE_PROTOCOL_EPOCH };
        };
        try {
            const runtime = await resolveWorkspaceSyncNativeRuntime({
                ...{ guestTiming },
                releaseChannel: channel,
                ...(placement === 'baked' ? {} : { managedGuestHome: home }),
                ensureInstalled: input => ensureInstalledFirstPartyComponent(input, {
                    preparePayload: async ({ componentId, channel }) => ({
                        componentId, channel, payloadRoot, versionId: MUTAGEN_ENGINE_VERSION, source: null, cleanup: async () => {},
                    }),
                }),
                assertPayload,
            });
            // The builder installs into the baked CLI tree. Only the clone's worker
            // sets managedGuestHome, for the case where that tree has no engine.
            if (placement === 'baked') await chmod(installHome, 0o555);
            const guestEngine = resolveFirstPartyInstallLayout({ componentId: 'mutagen-engine', channel,
                processEnv: placement === 'baked' ? processEnv : { HAPPIER_HOME_DIR: join(home, '.happier') } });
            const selectedRoot = await realpath(join(guestEngine.versionsDir, MUTAGEN_ENGINE_VERSION));
            expect(await realpath(runtime.agentPath)).toBe(join(selectedRoot, 'bin', 'happier-mutagen-agent'));
            expect.soft(verifiedRoots.splice(0)).toEqual([stagedRoot, selectedRoot]);
            const controllerRing = 'stable';
            const fallbackDownload = vi.fn(async () => { throw new Error('An already verified engine needs no install'); });
            const winner = await resolveWorkspaceSyncNativeRuntime({
                releaseChannel: channel,
                ...(placement === 'baked' ? {} : { managedGuestHome: home }),
                // Force acquisition to observe the already installed winner in its own install home.
                resolveInstalled: () => ({ currentPath: join(scratch, 'missing-controller-install'), resolvedCurrentPath: null }),
                ensureInstalled: input => ensureInstalledFirstPartyComponent(input, { preparePayload: fallbackDownload }),
                assertPayload,
            });
            expect(winner).toEqual(runtime);
            expect.soft(verifiedRoots.splice(0)).toEqual([selectedRoot]);
            const installed = await resolveWorkspaceSyncNativeRuntime({
                releaseChannel: launch.releaseChannel ?? controllerRing,
                managedGuestHome: home,
                ...{ guestTiming },
                ...(placement === 'baked' ? {} : {
                    resolveInstalled: () => ({ currentPath: guestEngine.currentPath, resolvedCurrentPath: null }),
                }),
                assertPayload,
                ensureInstalled: fallbackDownload,
            });
            expect(fallbackDownload).not.toHaveBeenCalled();
            expect(await realpath(installed.agentPath)).toBe(await realpath(runtime.agentPath));
            expect(verifiedRoots).toEqual([selectedRoot]);
            expect(timing.mock.calls.flatMap(([label, fields]) =>
                label === '[Session launch] Phase timing' && (fields as { phase?: string })?.phase === 'guest_mutagen_validate' ? [fields] : [],
            )).toEqual([true, false].map(fallbackInstalled => ({
                phase: 'guest_mutagen_validate', ...guestTiming, status: 'completed', fallbackInstalled,
                startedAtMs: expect.any(Number), durationMs: expect.any(Number),
            })));
        } finally {
            timing.mockRestore();
            vi.stubEnv(FIRST_PARTY_INSTALL_HOME_ENV_KEY, priorInstallHome);
            vi.stubEnv('HAPPIER_HOME_DIR', priorStateHome);
        }
    // RED must allow the real installer's 600 lock retries (capped at 250 ms).
    }, 180_000,
);
