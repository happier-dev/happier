import { chmod, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';

import { accessKeysRoutes } from '@/app/api/routes/accessKeys/accessKeysRoutes';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerAuthPingRoute } from '@/app/api/routes/auth/registerAuthPingRoute';
import { registerKeyChallengeAuthRoute } from '@/app/api/routes/auth/registerKeyChallengeAuthRoute';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { startSocket } from '@/app/api/socket';
import type { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerPluginAvailabilityRoutes } from '@/app/plugins/availability/routes';

import { decodeStoredCredentials } from '../../../../cli/src/persistence';
import { readDaemonDiagnostics, startTestDaemon, type StartedDaemon } from '../../../../../packages/tests/src/testkit/daemon/daemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, waitForFakeClaudeUserText } from '../../../../../packages/tests/src/testkit/fakeClaude';
import { collectDescendantPidsAsync } from '../../../../../packages/tests/src/testkit/process/processTree';

const workspace = fileURLToPath(new URL('../../../../../', import.meta.url));

// The guest leaves immutable directories in its temporary skill store.
async function makeGuestSkillDirectoriesWritable(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    await Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => {
        const child = join(directory, entry.name);
        await chmod(child, 0o700);
        await makeGuestSkillDirectoriesWritable(child);
    }));
}

export async function connectJourneyApp(params: { url: string; homeId: string; token: string; recoverySecret?: Uint8Array }) {
    const { installVitestRnShim } = await import('../../../../ui/sources/dev/vitestRnShim');
    installVitestRnShim();
    const [
        { loadSyncSingletonForTests }, { installWebLockManagerMock }, { TokenStorage },
        { setActiveServer, upsertServerProfileOnly }, { setServerProfileIdentityForUrl, resolveServerProfileScopeIdForIdentifier },
        { restoreConnectionToActiveServer, disconnectActiveServerConnection }, { stopAllEndpointSupervisorsForTests },
    ] = await Promise.all([
        import('../../../../ui/sources/dev/testkit/harness/syncSingletonLoader'),
        import('../../../../ui/sources/auth/storage/tokenStorage.web.testHelpers'),
        import('../../../../ui/sources/auth/storage/tokenStorage'),
        import('../../../../ui/sources/sync/domains/server/serverRuntime'),
        import('../../../../ui/sources/sync/domains/server/serverProfiles'),
        import('../../../../ui/sources/sync/runtime/orchestration/connectionManager'),
        import('../../../../ui/sources/sync/runtime/connectivity/endpointSupervisorPool'),
    ]);
    const [{ PLUGIN_MANIFEST: claude }, { projectBundledPluginUiDeclaration }, { installBundledPluginUiDeclarationsForTests }] = await Promise.all([
        import('../../../../../packages/plugins/claude/src/manifest'),
        import('../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs'),
        import('../../../../ui/sources/dev/testkit/mocks/bundledPluginUiAssets'),
    ]);
    const declaration = await projectBundledPluginUiDeclaration({
        packageName: '@happier-dev/plugins-claude', packageVersion: claude.version, manifest: claude, artifactGraphs: [],
    });
    const restorePackagedDeclarations = installBundledPluginUiDeclarationsForTests([declaration]);
    const browserLocks = installWebLockManagerMock();
    const { dispose: disposeSyncBridge } = await loadSyncSingletonForTests();
    const credentials = {
        token: params.token,
        ...(params.recoverySecret ? { secret: Buffer.from(params.recoverySecret).toString('base64url') } : {}),
    };
    let credentialRollback: Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>>;
    let closed = false;
    async function close() {
        if (closed) return;
        closed = true;
        try {
            await disconnectActiveServerConnection();
            await stopAllEndpointSupervisorsForTests();
            await credentialRollback?.rollback();
        } finally {
            browserLocks.restore();
            disposeSyncBridge();
            restorePackagedDeclarations();
        }
    }
    try {
        await upsertServerProfileOnly({ serverUrl: params.url });
        const profile = await setServerProfileIdentityForUrl(params.url, params.homeId);
        if (!profile) throw new Error('The App could not establish the journey Home identity');
        const serverId = resolveServerProfileScopeIdForIdentifier(profile.id);
        credentialRollback = await TokenStorage.setCredentialsForServerUrlWithRollback(params.url, { serverId }, credentials);
        if (!credentialRollback) throw new Error('The App could not store its journey Account credential');
        await setActiveServer({ serverId: profile.id });
        await restoreConnectionToActiveServer(credentials);
        return { serverId, close };
    } catch (error) {
        await close();
        throw error;
    }
}

export async function createHomeComputeJourneyRuntime(storageRoot: string, caCertificatePath: string) {
    const defaults = getCACertificates('default');
    const certificate = await readFile(caCertificatePath, 'utf8');
    const vendor = await createIsolatedFakeClaudeControlShim({
        testDir: join(storageRoot, 'vendor'), captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text',
    });
    let stopOwnedGuest: (() => Promise<void>) | undefined;
    let guestHome: string | undefined;
    let ownedGuest: StartedDaemon | undefined;
    let closeSocket: (() => Promise<void>) | undefined;
    let closed = false;

    function register(app: ReturnType<typeof createAuthenticatedTestApp>): void {
        closeSocket = startSocket(app);
        accountRoutes(app);
        registerAuthPingRoute(app);
        registerKeyChallengeAuthRoute(app);
        accessKeysRoutes(app);
        artifactsRoutes(app);
        changesRoutes(app);
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        sessionRoutes(app);
        sessionPendingRoutes(app);
        registerExternalActionRoutes(app);
        registerPluginAvailabilityRoutes(app);
    }

    async function startDaemon(home: string) {
        guestHome = home;
        const guest = await startTestDaemon({
            happyHomeDir: home,
            testDir: join(storageRoot, 'daemon'),
            env: {
                NODE_ENV: 'development',
                PATH: process.env.PATH,
                // Like a real login: inside the test runner's jobs slice a Session starts only through the user's own systemd.
                XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
                DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
                HOME: home,
                HAPPIER_HOME_DIR: home,
                HAPPIER_CLAUDE_PATH: vendor.executablePath,
                NODE_EXTRA_CA_CERTS: caCertificatePath,
                TSX_TSCONFIG_PATH: join(workspace, 'apps/cli/tsconfig.runtime.json'),
            },
            cliLaunchSpec: { command: process.execPath, cwd: workspace, args: [
                '--conditions=happier-source', '--import', join(workspace, 'packages/cli-common/registerSourceRuntime.mjs'),
                join(workspace, 'apps/cli/src/index.ts'),
            ] },
            requireMachineControlReady: true,
        });
        ownedGuest = guest;
        const guestPid = guest.proc.child.pid;
        if (!guestPid) throw new Error('The guest daemon started without a process');
        const pid: number = guestPid;
        async function signalOwnedTree(signal: 'SIGSTOP' | 'SIGCONT') {
            if (guest.proc.child.exitCode !== null || guest.proc.child.signalCode !== null) return;
            const descendants = await collectDescendantPidsAsync(pid);
            for (const ownedPid of [pid, ...descendants]) {
                try { process.kill(ownedPid, signal); }
                catch (error) {
                    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error;
                }
            }
        }
        let paused = false;
        async function resume() {
            if (!paused) return;
            await signalOwnedTree('SIGCONT');
            paused = false;
        }
        let stopping: Promise<void> | undefined;
        async function stop() {
            stopping ??= (async () => {
                await resume();
                await guest.stop();
                if (stopOwnedGuest === stop) stopOwnedGuest = undefined;
            })();
            await stopping;
        }
        stopOwnedGuest = stop;
        return {
            async pause() {
                await signalOwnedTree('SIGSTOP');
                paused = true;
            },
            resume, stop,
        };
    }

    setDefaultCACertificates([...defaults, certificate]);
    return {
        register, startDaemon,
        async answerFor(text: string) {
            return fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(vendor.logPath, prompt => prompt.includes(text)));
        },
        async daemonDiagnostics() {
            return ownedGuest ? readDaemonDiagnostics(ownedGuest) : null;
        },
        async credentials(homeId: string) {
            if (!guestHome) throw new Error('The provider has no guest home');
            const credentials = decodeStoredCredentials(JSON.parse(await readFile(join(guestHome, 'servers', homeId, 'access.key'), 'utf8')));
            if (!credentials) throw new Error('The guest did not persist its Restricted credential');
            return credentials;
        },
        async setupMarker() {
            if (!guestHome) throw new Error('The provider has no guest home');
            return readFile(join(guestHome, 'home-compute-creation-setup'), 'utf8');
        },
        async close(app?: ReturnType<typeof createAuthenticatedTestApp>) {
            if (closed) return;
            closed = true;
            try {
                await stopOwnedGuest?.();
            } finally {
                try {
                    if (guestHome) await makeGuestSkillDirectoriesWritable(join(guestHome, 'skills'));
                } finally {
                    try {
                        app?.server.closeAllConnections();
                        await closeSocket?.();
                    } finally {
                        setDefaultCACertificates(defaults);
                    }
                }
            }
        },
    };
}
