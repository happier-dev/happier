import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createManualSystemTaskRunner } from '@/dev/testkit/harness/manualSystemTaskRunner';
import { renderScreen } from '@/dev/testkit';
import type { SystemTasksBridge } from '@/components/systemTasks/types';
import { t } from '@/text';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { DirectHomePathPane } from './DirectHomePathPane';

const network = vi.hoisted(() => ({ fetch: vi.fn() }));
const os = vi.hoisted(() => ({ bridge: null as SystemTasksBridge | null }));
installTokenStorageWebPlatformMocks();
// Only the desktop OS bridge is simulated. The task runner, progress subscription and retry owner are real.
vi.mock('@/components/systemTasks/createTauriSystemTaskBridge', () => ({
    createTauriSystemTaskBridge: () => os.bridge,
}));

describe('Direct Home address outcome', () => {
    const manual = createManualSystemTaskRunner('tauri');

    beforeEach(() => {
        manual.bridge.start.mockClear();
        os.bridge = manual.bridge;
        setRuntimeFetch(network.fetch);
    });

    afterEach(() => {
        network.fetch.mockReset();
        os.bridge = null;
        vi.unstubAllGlobals();
    });

    // Each failed probe first inspects Tailscale without installing or signing in; only a confirmed
    // missing sign-in offers setup. Answer each task once the real runner subscribes to it.
    const answer = async (taskNumber: number, error?: { code: string; message: string }) => {
        await vi.waitFor(() => expect(manual.bridge.start.mock.results[taskNumber - 1]?.value).toBeDefined());
        const taskId = await manual.bridge.start.mock.results[taskNumber - 1]!.value;
        await vi.waitFor(() => expect(manual.bridge.subscribe).toHaveBeenCalledWith(taskId, expect.anything()));
        await act(async () => manual.emitResult(taskId, error
            ? { protocolVersion: 1, taskId, ok: false, error }
            : { protocolVersion: 1, taskId, ok: true, data: {} }));
    };
    const signInRequired = { code: 'tailscale_login_required', message: 'Sign in to Tailscale' };

    function stubDesktopShell() {
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string) => {
            if (command === 'desktop_secure_storage_read') return null;
            throw new Error(`Unexpected desktop command: ${command}`);
        } });
        vi.stubGlobal('location', { protocol: 'https:' });
    }

    it('offers Tailscale repair on desktop, retries after the real task runner succeeds, and shows task failure inline', async () => {
        stubDesktopShell();
        network.fetch.mockImplementation(async () => new Response('{}', { status: 404 }));
        const screen = await renderScreen(
            <DirectHomePathPane
                initialAddress="https://home.tailnet.ts.net"
                onHomeConnected={() => {}}
                onLeave={() => {}}
            />,
        );

        const setupPolicies = () => manual.bridge.start.mock.calls.map(([spec]) => spec.params);

        await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
        // Connect settles only after the inspection answers, so it is pressed without awaiting it.
        const connecting = screen.pressByTestIdAsync('already-use-happier.home-connect');
        await answer(1, signInRequired);
        await connecting;
        await vi.waitFor(() => expect(screen.findByTestId('server-settings-add-remediation-action-prepare_tailscale')).not.toBeNull());
        await screen.pressByTestIdAsync('server-settings-add-remediation-action-prepare_tailscale');
        await answer(2);
        await vi.waitFor(() => expect(network.fetch.mock.calls.filter(([url]) => String(url).endsWith('/health'))).toHaveLength(2));
        await answer(3, signInRequired);

        await vi.waitFor(() => expect(screen.findByTestId('server-settings-add-remediation-action-prepare_tailscale')).not.toBeNull());
        await screen.pressByTestIdAsync('server-settings-add-remediation-action-prepare_tailscale');
        await answer(4, { code: 'TEST_FAILURE', message: 'Tailscale sign-in was declined' });
        expect(setupPolicies()).toEqual([
            expect.objectContaining({ installPolicy: 'skip', loginPolicy: 'skip' }),
            expect.objectContaining({ installPolicy: 'installIfMissing', loginPolicy: 'interactive' }),
            expect.objectContaining({ installPolicy: 'skip', loginPolicy: 'skip' }),
            expect.objectContaining({ installPolicy: 'installIfMissing', loginPolicy: 'interactive' }),
        ]);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Tailscale sign-in was declined'));
        await screen.unmount();
    });

    it.each([false, true])('does not retry the old Home when Tailscale finishes after an address edit (replacement connecting: %s)', async (connectReplacement) => {
        stubDesktopShell();
        network.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (String(url).startsWith('https://other.example.test/')) {
                return new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
                });
            }
            return new Response('{}', { status: 404 });
        });
        const screen = await renderScreen(
            <DirectHomePathPane
                initialAddress="https://home.tailnet.ts.net"
                onHomeConnected={() => {}}
                onLeave={() => {}}
            />,
        );

        await vi.waitFor(() => expect(screen.findHostByTestId('already-use-happier.home-connect')?.props.accessibilityState?.disabled).toBe(false));
        // Connect settles only after the inspection answers, so it is pressed without awaiting it.
        const connecting = screen.pressByTestIdAsync('already-use-happier.home-connect');
        await answer(1, signInRequired);
        await connecting;
        await vi.waitFor(() => expect(screen.findByTestId('server-settings-add-remediation-action-prepare_tailscale')).not.toBeNull());
        await screen.pressByTestIdAsync('server-settings-add-remediation-action-prepare_tailscale');
        const replacement = 'https://other.example.test';
        try {
            await act(async () => screen.changeTextByTestId('already-use-happier.home-address', replacement));
            if (connectReplacement) {
                void screen.pressByTestIdAsync('already-use-happier.home-connect');
                await vi.waitFor(() => expect(network.fetch).toHaveBeenCalledWith(
                    `${replacement}/health`, expect.anything(),
                ));
            }

            await answer(2);
            const healthUrls = network.fetch.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith('/health'));
            expect(healthUrls).toEqual([
                'https://home.tailnet.ts.net/health',
                ...(connectReplacement ? [`${replacement}/health`] : []),
            ]);
        } finally {
            await screen.unmount();
        }
    });

    it('explains browser mixed content instead of treating the Home as unreachable', async () => {
        vi.stubGlobal('location', { protocol: 'https:' });
        const onHomeConnected = vi.fn();
        const screen = await renderScreen(
            <DirectHomePathPane
                initialAddress="http://localhost:4610"
                onHomeConnected={onHomeConnected}
                onLeave={() => {}}
            />,
        );

        await screen.pressByTestIdAsync('already-use-happier.home-connect');
        await vi.waitFor(() => {
            expect(screen.findByTestId('already-use-happier.home-address-error')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('homeAdd.mixedContent'));
        });
        expect(onHomeConnected).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('keeps an equivalent address and supersedes Connect when the destination changes', async () => {
        let signal: AbortSignal | null | undefined;
        let finishFeatures!: (response: Response) => void;
        const pendingFeatures = new Promise<Response>(resolve => { finishFeatures = resolve; });
        network.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (String(url).endsWith('/health')) return new Response('{}', { status: 200 });
            if (String(url).endsWith('/v1/features')) {
                signal = init?.signal;
                return pendingFeatures;
            }
            throw new Error(`Unexpected request: ${String(url)}`);
        });
        const onHomeConnected = vi.fn();
        const screen = await renderScreen(<DirectHomePathPane
            initialAddress="https://changing-home.example.test"
            onHomeConnected={onHomeConnected}
            onLeave={() => {}}
        />);
        try {
            await screen.pressByTestIdAsync('already-use-happier.home-connect');
            await vi.waitFor(() => expect(signal?.aborted).toBe(false));

            await act(async () => screen.changeTextByTestId(
                'already-use-happier.home-address', 'https://changing-home.example.test:443/',
            ));
            expect(signal?.aborted).toBe(false);

            await act(async () => screen.changeTextByTestId(
                'already-use-happier.home-address', 'https://changing-home.example.test:8443/path',
            ));
            expect(signal?.aborted).toBe(true);
        } finally {
            finishFeatures(new Response(null, { status: 404 }));
            await screen.unmount();
        }
        expect(onHomeConnected).not.toHaveBeenCalled();
    });

    it('connects a Directory-capable Home with disabled sign-in delegation', async () => {
        vi.stubGlobal('location', { protocol: 'https:' });
        const base = createRootLayoutFeaturesResponse();
        const features = createRootLayoutFeaturesResponse({
            signInService: { v: 1, mode: 'disabled' },
            accountServicePresentation: { v: 1, displayName: 'Example Accounts' },
            capabilities: {
                server: { canonicalServerUrl: 'https://accounts.example.test' },
                serverIdentity: { serverIdentityId: 'srv_accounts' },
                accountDirectory: {
                    version: 1,
                    homeDirectory: true,
                    homeEnrollment: true,
                    homeLoginAssertion: {
                        keyId: 'a'.repeat(64),
                        publicKeyBase64Url: 'A'.repeat(2603),
                    },
                },
                auth: {
                    ...base.capabilities.auth,
                    methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }],
                    keyChallenge: { v2: true },
                },
            },
        });
        network.fetch.mockImplementation(async (url: RequestInfo | URL) => {
            const path = String(url);
            if (path.endsWith('/health')) return new Response('{}', { status: 200 });
            if (path.endsWith('/v1/features')) return new Response(JSON.stringify(features), { status: 200, headers: { 'content-type': 'application/json' } });
            if (path.endsWith('/v1/auth/entry')) return new Response('{}', { status: 404 });
            throw new Error(`Unexpected request: ${path}`);
        });
        const onHomeConnected = vi.fn();
        const screen = await renderScreen(
            <DirectHomePathPane
                initialAddress="https://accounts.example.test"
                onHomeConnected={onHomeConnected}
                onLeave={() => {}}
            />,
        );

        await screen.pressByTestIdAsync('already-use-happier.home-connect');
        await vi.waitFor(() => expect(onHomeConnected).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: 'https://accounts.example.test' }), expect.any(String)));
        await screen.unmount();
    });
});
