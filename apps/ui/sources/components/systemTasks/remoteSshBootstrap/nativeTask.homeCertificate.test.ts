import { afterEach, describe, expect, it, vi } from 'vitest';

import type { NativeSshModule } from '@happier-dev/ssh-native';
import { createNativeSshHomePayload, readNativeSshPayloadProcessResult } from './nativeSshHomePayload.testkit';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

const homeUrl = 'https://relay.example.test';
const endpoint = vi.hoisted(() => ({ open: false }));

// The phone's certificate store and its local connection.
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: {
    async prepareBinding(origin: string) {
        return origin === 'https://relay.example.test' ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
    },
    async startEndpoint() { endpoint.open = true; return { handle: '1', port: 49_151, capability: 'local-header' }; },
    async stopEndpoint() { endpoint.open = false; },
    async isEndpointListening() { return endpoint.open; },
} }));

import { runNativeRemoteSshBootstrapTask } from './nativeTask';

afterEach(() => { resetRuntimeFetch(); });

describe('installing a computer over SSH from a phone', () => {
    it('reads the Home’s command-line archive with this phone’s certificate', async () => {
        const payload = createNativeSshHomePayload(homeUrl);
        // A gateway that answers nobody without a client certificate.
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (!endpoint.open || url.origin !== 'http://127.0.0.1:49151'
                || new Headers(init?.headers).get('x-happier-home-client-certificate-admission') !== 'local-header') {
                return new Response('No required SSL certificate was sent', { status: 400 });
            }
            const response = await payload.fetch(new URL(url.pathname, homeUrl));
            const bytes = new Uint8Array(await response.arrayBuffer());
            // The archive arrives after its headers, as it does over a real connection.
            return new Response(new ReadableStream({ async pull(controller) {
                await new Promise(resolve => setTimeout(resolve, 0));
                if (!endpoint.open) { controller.error(new Error('connection closed')); return; }
                controller.enqueue(bytes);
                controller.close();
            } }, { highWaterMark: 0 }), { headers: response.headers });
        });
        const nativeModule = {
            getAvailability: () => ({ available: true, platform: 'ios', engine: 'russh', moduleVersion: '0.0.0',
                supportsLoopbackTunnel: true, supportsPersistentHostKeyStorage: false } as const),
            exec: vi.fn(async () => ({ exitCode: 127, stdout: '', stderr: 'happier: command not found' })),
            cancelRequest: vi.fn(async () => undefined),
        } satisfies NativeSshModule;
        const commandRunner = {
            runJsonCommand: async ({ command }: { command: string }) => command.includes('auth status')
                ? { ok: true, data: { authenticated: true, credentialState: 'valid', machineRegistered: true,
                    machineRegistrationState: 'server-confirmed', machineId: 'machine-fresh' } }
                : { ok: true, data: {} },
            runTextCommand: async ({ command }: { command: string }) => command.includes('uname -s')
                ? { status: 0, stdout: JSON.stringify({ platform: 'linux', arch: 'x86_64' }), stderr: '' }
                : readNativeSshPayloadProcessResult(command) ?? { status: 0, stdout: '', stderr: '' },
        };

        await expect(runNativeRemoteSshBootstrapTask({
            taskId: 'task-a', nativeModule, commandRunner,
            spec: { protocolVersion: 1, kind: 'remote.ssh.bootstrapMachine.v1', params: {
                remoteHostId: 'host-a',
                ssh: { target: 'dev@10.0.0.5', port: 2222, auth: 'password', password: 'secret' },
                relay: { relayUrl: homeUrl, webappUrl: homeUrl },
                channel: 'stable', serviceMode: 'none', knownHostsMode: 'app',
            } },
        })).resolves.toEqual({ machineId: 'machine-fresh' });
        await vi.waitFor(() => expect(endpoint.open).toBe(false));
    });
});
