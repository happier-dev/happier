import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import { createServer, type Server } from 'node:http';
import { vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '../fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '../fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '../fixtures/accountToken';
import { createDesktopSecureStorageBoundary } from '../mocks/desktopSecureStorage';
import { loadSyncSingletonForTests } from './syncSingletonLoader';

/**
 * Alice's saved plain-HTTP Home, and a second real HTTP server that takes its address over.
 * Load it before the owners under test, and after the suite's react-native mock.
 */
export const HOME = 'srv_alice_home';
export const STRANGER = 'srv_another_machine';
export const ANSWERS = ['the Home', 'another machine'] as const;
export type Answers = typeof ANSWERS[number];

export const credentials = { token: createAccountTokenForTests('alice', { currentAccount: true }) };

export type Machine = Readonly<{ port: number; received: string[]; signedPaths: () => string[];
    /** Every path asked for, socket upgrades included: a socket sends its sign-in only after the upgrade. */
    requestedPaths: () => string[];
    forgetRequests: () => void; close: () => Promise<void> }>;

/** One machine on the network. It keeps everything it is sent, socket handshakes included. */
export async function startMachine(identity: string, port = 0, answers: Readonly<Record<string, unknown>> = {}): Promise<Machine> {
    const received: string[] = [];
    const paths: string[] = [];
    const record = (request: { url?: string; rawHeaders: string[] }, body: string) => {
        paths.push(new URL(request.url ?? '/', 'http://machine').pathname);
        received.push(JSON.stringify([request.url, request.rawHeaders, body]));
    };
    const server: Server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
            record(request, Buffer.concat(chunks).toString('utf8'));
            const path = new URL(request.url ?? '/', 'http://machine').pathname;
            const body = answers[path] ?? (path.startsWith('/v1/features')
                ? createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: identity } } })
                : path.startsWith('/v1/account/encryption') ? createPlainAccountEncryptionCurrentnessFixture()
                    : path === '/v1/auth/email/prelogin' ? { v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } } : { ok: true });
            response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        });
    });
    server.on('upgrade', (request, socket) => { record(request, ''); socket.destroy(); });
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback address');
    return {
        port: address.port,
        received,
        // Paths only: a failure must never print the sign-in.
        signedPaths: () => paths.filter((_path, index) => received[index]!.includes(credentials.token)
            || /"authorization"/i.test(received[index]!)),
        requestedPaths: () => [...paths],
        forgetRequests: () => { paths.length = 0; received.length = 0; },
        close: async () => {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

export async function createAddressTakeoverHarness() {
    await loadSyncSingletonForTests();
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const serverRuntime = await import('@/sync/domains/server/serverRuntime');
    const { adoptHomeProfile, resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    const { resetRuntimeFetch, runtimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const machines: Machine[] = [];

    /**
     * Control: an ordinary request through the App's HTTP client must arrive at this machine. "Received nothing"
     * means nothing if the client never reaches it.
     */
    const assertReached = async (machine: Machine) => {
        await (await runtimeFetch(`http://127.0.0.1:${machine.port}/harness-control`)).text();
        if (!machine.requestedPaths().includes('/harness-control')) throw new Error('Harness control failed: the App client did not reach the test server');
        machine.forgetRequests();
    };

    /** Another machine gets this address. Settles once the App's own HTTP client reaches it there. */
    const takeOver = async (home: Machine): Promise<Machine> => {
        await home.close();
        const stranger = await startMachine(STRANGER, home.port);
        machines.push(stranger);
        // The client may first find its kept connection to the old machine closed.
        await assertReached(stranger).catch(() => assertReached(stranger));
        return stranger;
    };

    return {
        prepare: () => {
            // The desktop secure store keeps the sign-in; without this, that host also sends HTTP over its
            // native bridge and nothing reaches the servers below.
            vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
            setRuntimeFetch((input, init) => fetch(input, init));
        },
        async dispose(options?: Parameters<typeof resetServerProfilesRuntimeForTests>[0]) {
            await resetServerReachabilitySupervisors();
            resetServerFeaturesClientForTests();
            resetServerProfilesRuntimeForTests(options);
            await Promise.all(machines.splice(0).map((machine) => machine.close()));
            resetRuntimeFetch();
            vi.unstubAllGlobals();
        },
        /** Alice saved her Home and signed in; `answers` is the machine that has its address today. */
        async saveHome(answers: Answers, options: Readonly<{ focused?: true; sharedAddress?: true; homeAnswers?: Readonly<Record<string, unknown>> }> = {}) {
            const home = await startMachine(HOME, 0, options.homeAnswers);
            machines.push(home);
            await assertReached(home);
            const address = `http://127.0.0.1:${home.port}`;
            await adoptHomeProfile({ source: 'url',
                descriptor: { serverUrl: address, canonicalServerUrl: address, homeServerIdentityId: HOME } });
            await TokenStorage.setCredentialsForServerUrl(address, { serverId: HOME }, credentials);
            if (options.sharedAddress) {
                // She also saved the machine that took the address over, and reaches it there.
                const canonicalServerUrl = 'https://another-machine.example.test';
                await adoptHomeProfile({ source: 'url',
                    descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: STRANGER },
                    addressSelection: { serverIdentityId: STRANGER, enteredUrl: address, canonicalServerUrl, useCanonical: false } });
            }
            if (options.focused) await serverRuntime.setActiveServer({ serverId: HOME });
            else await serverRuntime.upsertAndActivateServer({ serverUrl: 'https://focused-home.example.test' });
            if (answers === 'the Home') return { address, machine: home };
            return { address, machine: await takeOver(home) };
        },
        takeOver,
    };
}
