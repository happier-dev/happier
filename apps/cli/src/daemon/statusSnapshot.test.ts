import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredCredentials } from '@/persistence';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';

const {
    readCredentialsMock,
    readStoredCredentialsMock,
    readDaemonStateMock,
    resolveDaemonServiceInstallationSnapshotFromEnvMock,
} = vi.hoisted(() => ({
    readCredentialsMock: vi.fn(async () => null),
    readStoredCredentialsMock: vi.fn(
        async (): Promise<StoredCredentials | null> => null,
    ),
    readDaemonStateMock: vi.fn(async (): Promise<Readonly<{
        pid: number;
        httpPort: number;
        startupSource: string;
        serviceLabel: string;
        // Optional on the persisted record, and the readiness fact is what separates a working
        // daemon from a live one that cannot serve a single machine RPC.
        controlToken?: string;
        lastHeartbeatAt?: number;
        machineControlReady?: boolean;
        homeRoute?: { carrier: 'standard' | 'iroh' | null; certificateReason?: string };
    }>> => ({
        pid: process.pid,
        httpPort: 53288,
        startupSource: 'background-service',
        serviceLabel: 'com.happier.cli.daemon.default',
    })),
    resolveDaemonServiceInstallationSnapshotFromEnvMock: vi.fn(async () => ({
        platform: 'darwin' as const,
        installed: false,
        installedPath: '/tmp/com.happier.cli.daemon.default.plist',
        label: 'com.happier.cli.daemon.default',
    })),
}));

vi.mock('@/configuration', async (importOriginal) => {
    const { configuration } = await importOriginal<typeof import('@/configuration')>();
    return { configuration: {
        serversDir: configuration.serversDir,
        settingsFile: configuration.settingsFile,
        readHomeClientCertificateForUrl: () => undefined,
        organizationPolicy: configuration.organizationPolicy,
        activeServerId: 'cloud',
        serverUrl: 'http://127.0.0.1:53288',
        apiServerUrl: 'http://127.0.0.1:53288',
        publicServerUrl: 'https://gateway.example.test/a',
        webappUrl: 'http://127.0.0.1:19364',
    } };
});

vi.mock('@/persistence', async importOriginal => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readCredentials: () => readCredentialsMock(),
    readStoredCredentials: () => readStoredCredentialsMock(),
    readDaemonState: () => readDaemonStateMock(),
}));

vi.mock('@/daemon/service/cli', () => ({
    resolveDaemonServiceInstallationSnapshotFromEnv: () =>
        resolveDaemonServiceInstallationSnapshotFromEnvMock(),
}));

describe('readDaemonStatusSnapshot', () => {
    it('includes the public Home path in the status key', async () => {
        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');
        expect((await readDaemonStatusSnapshot()).server.comparableKey).toBe('https://gateway.example.test/a');
    });

    it('reports the daemon route and its published certificate reason without probing a Home', async () => {
        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');
        for (const homeRoute of [
            { carrier: 'iroh', certificateReason: 'missing' },
            { carrier: null, certificateReason: 'expired' },
            { carrier: 'standard' },
        ] as const) {
            readDaemonStateMock.mockResolvedValueOnce({
                pid: process.pid, httpPort: 0, startupSource: 'background-service',
                serviceLabel: 'com.happier.cli.daemon.default', homeRoute,
            });
            expect((await readDaemonStatusSnapshot()).daemon.homeRoute).toEqual(homeRoute);
        }
    });

    afterEach(async () => {
        readCredentialsMock.mockClear();
        readStoredCredentialsMock.mockClear();
        readDaemonStateMock.mockClear();
        resolveDaemonServiceInstallationSnapshotFromEnvMock.mockClear();
        await updateMachineRegistration(() => ({}));
        readStoredCredentialsMock.mockReset();
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it('reports token-only credentials as authenticated', async () => {
        const payload = Buffer.from(JSON.stringify({ sub: 'account-token-only' })).toString('base64url');
        readStoredCredentialsMock.mockResolvedValueOnce({
            token: `header.${payload}.signature`,
            encryption: null,
        });
        await updateMachineRegistration(() => ({ machineId: 'machine-confirmed', confirmedByServer: true }));
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'acct_status', username: 'alice' }), { status: 200 })));

        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');

        const snapshot = await readDaemonStatusSnapshot();

        expect(snapshot.auth).toMatchObject({
            accountLabel: 'alice',
            authenticated: true,
            credentialState: 'valid',
            machineRegistrationState: 'server-confirmed',
            machineRegistered: true,
            accountId: 'account-token-only',
        });
        expect(readStoredCredentialsMock).toHaveBeenCalledOnce();
        expect(readCredentialsMock).not.toHaveBeenCalled();
    });

    it('preserves unknown validation and local-only machine identity without declaring either ready', async () => {
        readStoredCredentialsMock.mockResolvedValueOnce({ token: 'fixture-status', encryption: null });
        await updateMachineRegistration(() => ({ machineId: 'machine-local', confirmedByServer: false }));
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('connection refused'); }));

        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');
        const snapshot = await readDaemonStatusSnapshot();

        expect(snapshot.auth).toMatchObject({
            authenticated: false,
            credentialState: 'unknown',
            machineId: 'machine-local',
            machineRegistrationState: 'local-only',
            machineRegistered: false,
            needsAuth: true,
        });
    });

    it.each(['unreachable', 'rejected', 'missing'] as const)('reports a confirmed Machine with %s sign-in accurately', async (state) => {
        await updateMachineRegistration(() => ({ machineId: 'machine-confirmed', confirmedByServer: true }));
        if (state !== 'missing') readStoredCredentialsMock.mockResolvedValueOnce({ token: 'fixture-status', encryption: null });
        const fetch = vi.fn(async () => {
            if (state === 'unreachable') throw new TypeError('connection refused');
            return new Response('{}', { status: 401 });
        });
        vi.stubGlobal('fetch', fetch);
        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');
        const snapshot = await readDaemonStatusSnapshot();
        expect(snapshot.auth).toMatchObject({
            authenticated: false,
            credentialState: state === 'unreachable' ? 'unknown' : state === 'rejected' ? 'invalid' : 'missing',
            machineRegistrationState: 'server-confirmed', machineRegistered: true,
            needsAuth: state !== 'unreachable',
        });
        expect(fetch).toHaveBeenCalledTimes(state === 'missing' ? 0 : 1);
    });

    it('treats a matching running background-service owner as installed even when the filesystem probe lags', async () => {
        readDaemonStateMock.mockResolvedValueOnce({
            pid: process.pid,
            httpPort: 53288,
            startupSource: 'background-service',
            serviceLabel: 'com.happier.cli.daemon.default',
            controlToken: 'current-control-token',
        });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }))));
        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');

        const snapshot = await readDaemonStatusSnapshot();

        expect(snapshot.daemon.serviceManaged).toBe(true);
        expect(snapshot.daemon.serviceLabel).toBe('com.happier.cli.daemon.default');
        expect(snapshot.service).toEqual({
            installed: true,
            autostart: null,
            running: true,
        });
    });

    it('reports process presence when the signal probe returns EPERM', async () => {
        const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: NodeJS.Signals | number) => {
            if (pid === process.pid && signal === 0) {
                throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
            }
            return true;
        }) as typeof process.kill);

        try {
            const { readDaemonStatusSnapshot } = await import('./statusSnapshot');

            const snapshot = await readDaemonStatusSnapshot();

            expect(snapshot.daemon.running).toBe(true);
            expect(snapshot.service).toMatchObject({ installed: false, running: false });
        } finally {
            killSpy.mockRestore();
        }
    });

    // `daemon.running` answers "does the process exist"; `daemon.healthy` answers "does the
    // service work". Splitting them is the whole point: a daemon whose machine-control RPC
    // registration never completed is a live process that cannot serve a single RPC, and a
    // PID probe is structurally incapable of saying so.
    it('reports a live daemon that never completed machine-control registration as unhealthy', async () => {
        readDaemonStateMock.mockResolvedValueOnce({
            pid: process.pid,
            httpPort: 53288,
            startupSource: 'background-service',
            serviceLabel: 'com.happier.cli.daemon.default',
            lastHeartbeatAt: Date.now(),
            machineControlReady: false,
        });

        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');

        const snapshot = await readDaemonStatusSnapshot();

        // The process is genuinely there — reporting it absent would send repair/start paths
        // after a daemon that already holds the lifecycle lock.
        expect(snapshot.daemon.running).toBe(true);
        expect(snapshot.daemon.healthy).toBe(false);
    });

    it('withholds readiness from a predecessor publication whose PID has been reused', async () => {
        readDaemonStateMock.mockResolvedValueOnce({
            pid: process.pid,
            httpPort: 53288,
            startupSource: 'background-service',
            serviceLabel: 'com.happier.cli.daemon.default',
            controlToken: 'predecessor-control-token',
            machineControlReady: true,
        });
        // The PID is live, but its predecessor's authenticated control endpoint is gone.
        vi.stubGlobal('fetch', vi.fn(async () => {
            throw new TypeError('connection refused', { cause: { code: 'ECONNREFUSED' } });
        }));

        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');

        const snapshot = await readDaemonStatusSnapshot();

        expect(snapshot.daemon.running).toBe(true);
        expect(snapshot.daemon.healthy).toBeNull();
        expect(snapshot.service).toMatchObject({ installed: false, running: false });
    });

    it('checks authenticated daemon health while the platform service probe is pending', async () => {
        readDaemonStateMock.mockResolvedValueOnce({
            pid: process.pid,
            httpPort: 53288,
            startupSource: 'background-service',
            serviceLabel: 'com.happier.cli.daemon.default',
            controlToken: 'current-control-token',
            lastHeartbeatAt: Date.now(),
            machineControlReady: true,
        });
        const service = Promise.withResolvers<Awaited<ReturnType<typeof resolveDaemonServiceInstallationSnapshotFromEnvMock>>>();
        resolveDaemonServiceInstallationSnapshotFromEnvMock.mockImplementationOnce(() => service.promise);
        const ping = vi.fn(async () => Response.json({ status: 'ok' }));
        vi.stubGlobal('fetch', ping);

        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');
        const status = readDaemonStatusSnapshot();
        try {
            await vi.waitFor(() => expect(resolveDaemonServiceInstallationSnapshotFromEnvMock).toHaveBeenCalledOnce());
            await vi.waitFor(() => expect(ping).toHaveBeenCalledOnce());
        } finally {
            service.resolve({ platform: 'darwin', installed: false,
                installedPath: '/tmp/com.happier.cli.daemon.default.plist', label: 'com.happier.cli.daemon.default' });
            await status;
        }
        expect((await status).daemon).toMatchObject({ running: true, healthy: true });
    }, 120_000);

    it.each([
        { control: 'answers', running: true, healthy: true },
        { control: 'refuses the token', running: false, healthy: false },
        { control: 'times out', running: false, healthy: null },
        { control: 'is gone', running: false, healthy: false },
    ])('reports a daemon whose PID is hidden from this process by its own control ($control)', async ({ control, running, healthy }) => {
        const hiddenPid = 987_654_321;
        readDaemonStateMock.mockResolvedValueOnce({ pid: hiddenPid, httpPort: 53288, startupSource: 'background-service',
            serviceLabel: 'com.happier.cli.daemon.default', controlToken: 'current-control-token', machineControlReady: true });
        const kill = process.kill.bind(process);
        const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
            if (pid === hiddenPid) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
            return kill(pid, signal);
        });
        vi.stubGlobal('fetch', vi.fn(async () => {
            if (control === 'times out') throw new DOMException('timed out', 'TimeoutError');
            if (control === 'is gone') throw new TypeError('connection refused', { cause: { code: 'ECONNREFUSED' } });
            return Response.json({ status: 'ok' }, { status: control === 'answers' ? 200 : 401 });
        }));
        try {
            const { readDaemonStatusSnapshot } = await import('./statusSnapshot');
            const snapshot = await readDaemonStatusSnapshot();
            expect(snapshot.daemon).toMatchObject({ running, healthy });
            expect(snapshot.service).toMatchObject({ installed: running, running });
        } finally {
            killSpy.mockRestore();
        }
    });

    // The inconclusive case must stay inconclusive. Two lanes in this program found the
    // opposite anti-pattern — an unknown observation acted on as a definite negative — so a
    // daemon that has published no readiness fact reports unknown, never `false`.
    it('reports unknown, not unhealthy, when the daemon published no readiness fact', async () => {
        readDaemonStateMock.mockResolvedValueOnce({
            pid: process.pid,
            httpPort: 53288,
            startupSource: 'background-service',
            serviceLabel: 'com.happier.cli.daemon.default',
        });

        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');

        const snapshot = await readDaemonStatusSnapshot();

        expect(snapshot.daemon.running).toBe(true);
        expect(snapshot.daemon.healthy).toBeNull();
    });

    it('keeps service.installed false when the running service label does not match the expected installation', async () => {
        readDaemonStateMock.mockResolvedValueOnce({
            pid: process.pid,
            httpPort: 53288,
            startupSource: 'background-service',
            serviceLabel: 'com.happier.cli.daemon.other',
        });

        const { readDaemonStatusSnapshot } = await import('./statusSnapshot');

        const snapshot = await readDaemonStatusSnapshot();

        expect(snapshot.daemon.serviceManaged).toBe(true);
        expect(snapshot.daemon.serviceLabel).toBe('com.happier.cli.daemon.other');
        expect(snapshot.service).toEqual({
            installed: false,
            autostart: null,
            running: false,
        });
    });
});
