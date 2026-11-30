import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { FIRST_PARTY_INSTALL_HOME_ENV_KEY, resolveFirstPartyInstallLayout } from '@happier-dev/cli-common/firstPartyRuntime';
import { resolveRemoteInstalledFirstPartyBinaryPath } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { resolveAuthoritativePackagedRuntimeCustody } from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';
import { buildManagedWorkspaceEffectArgv } from './workspaceEffectArgv';

it.skipIf(process.platform === 'win32').each(['prepared', 'cold'] as const)(
    'resolves bundled SCM custody for the Copy once worker on a %s guest', async placement => {
        const scratch = await mkdtemp(join(tmpdir(), 'managed-workspace-effect-'));
        onTestFinished(() => rm(scratch, { recursive: true, force: true }));
        const home = join(scratch, 'home', 'happier-bootstrap.guest');
        const installHome = placement === 'prepared' ? join(scratch, 'opt', 'happier') : join(home, '.happier');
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
        const [shell, ...args] = buildManagedWorkspaceEffectArgv({
            root: join(home, 'workspace parent'), binaryPath, createParent: true,
        });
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
    },
);
