import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import {
    installScanRouteCommonModuleMocks,
} from './scanRouteTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const routerBackSpy = vi.fn();
const routerReplaceSpy = vi.fn();
const routerPushSpy = vi.fn();
const promptSpy = vi.fn(async (..._args: unknown[]) => null as string | null);
const alertAsyncSpy = vi.fn(async (..._args: unknown[]) => undefined);

let lastScannerProps: any = null;
vi.mock('@/components/qr/QrCodeScannerView', () => ({
    QrCodeScannerView: (props: any) => {
        lastScannerProps = props;
        // The real view renders `footer` in the granted, denied and unavailable
        // branches alike; rendering it here keeps the camera-denial paste path
        // reachable from these route tests.
        return React.createElement('QrCodeScannerView', props, props.footer);
    },
}));

installScanRouteCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: {
                back: routerBackSpy,
                replace: routerReplaceSpy,
                push: routerPushSpy,
                canGoBack: () => false,
            },
        }).module;
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                prompt: (...args: unknown[]) => promptSpy(...args),
                alertAsync: (...args: unknown[]) => alertAsyncSpy(...args),
            },
        }).module;
    },
});

// The scanner's connection warning reads the app's auth owner; load it after the module mocks above.
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { clearTerminalConnectPresentation, takeTerminalConnectRouteHandoff, terminalConnectResumeHref } = await import('@/auth/terminal/terminalConnectContinuation');
const { buildTerminalConnectDeepLink } = await import('@/utils/path/terminalConnectUrl');
function renderScanRoute(element: React.ReactElement, options?: Readonly<{ signedIn?: boolean }>) {
    return renderScreen(<InjectedAuthProvider credentials={null} authenticatedDisplay={options?.signedIn}>{element}</InjectedAuthProvider>);
}

describe('/scan/account', () => {
    beforeEach(() => {
        routerBackSpy.mockClear();
        routerReplaceSpy.mockClear();
        routerPushSpy.mockClear();
        promptSpy.mockClear();
        alertAsyncSpy.mockClear();
        lastScannerProps = null;
    });
    afterEach(() => {
        resetRuntimeFetch();
        clearTerminalConnectPresentation();
    });

    it('asks in the connect family sheet, whose close leaves through the safe fallback', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/account');

        const screen = await renderScanRoute(<Screen />, { signedIn: true });

        expect(screen.findByTestId('scan-account-wizard')).not.toBeNull();
        expect(lastScannerProps?.embedded).toBe(true);
        expect(lastScannerProps?.permissionRequiredMessage).toBe('modals.cameraPermissionsRequiredToScanQr');

        await screen.pressByTestIdAsync('scan-account-wizard-close');

        expect(routerReplaceSpy).toHaveBeenCalledWith('/');
        expect(routerBackSpy).not.toHaveBeenCalled();
    });

    it('answers a scanned legacy account link with the approval guidance and its show-QR recovery', async () => {
        alertAsyncSpy.mockImplementationOnce(async (...args: unknown[]) => {
            const buttons = args[2] as Array<{ text?: string; onPress?: () => void }>;
            buttons.find((button) => button.text === 'connect.showQrInstead')?.onPress?.();
        });
        const { default: Screen } = await import('@/app/(app)/scan/account');

        await renderScanRoute(<Screen />);

        await act(async () => {
            await lastScannerProps.onScan('happier:///account?abc123');
        });

        expect(alertAsyncSpy).toHaveBeenCalledWith(
            'connect.restoreAccount',
            'connect.legacyAccountQrUnavailable',
            expect.arrayContaining([expect.objectContaining({ text: 'connect.showQrInstead' })]),
        );
        expect(routerReplaceSpy).toHaveBeenCalledWith('/settings/add-phone');
    });

    it.each(['scan', 'paste'] as const)('opens terminal approval without approving on %s', async (entry) => {
        const home = {
            v: 1,
            homeServerIdentityId: 'srv_account_scanner_terminal',
            canonicalServerUrl: 'https://account-scanner-terminal.example.test',
            revision: 1,
            endpoints: [{ kind: 'https', url: 'https://account-scanner-terminal.example.test' }],
        } satisfies HomeConnectionDescriptorV1;
        const publicKeyB64Url = Buffer.alloc(32, 1).toString('base64url');
        const createdAtMs = Date.now();
        const link = buildTerminalConnectDeepLink({
            publicKeyB64Url,
            homeConnectionDescriptor: home,
            serverUrl: home.canonicalServerUrl,
            pairing: {
                secretB64Url: Buffer.alloc(32, 2).toString('base64url'),
                createdAtMs,
                expiresAtMs: createdAtMs + 60_000,
            },
        });
        const requests: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            const method = init?.method ?? 'GET';
            requests.push(`${method} ${url.pathname}`);
            if (url.origin !== home.canonicalServerUrl) return new Response(null, { status: 404 });
            if (url.pathname === '/v1/features' && method === 'GET') {
                return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: home.homeServerIdentityId } },
                }));
            }
            if (url.pathname === '/v1/auth/request/status' && method === 'GET') {
                return Response.json({ status: 'pending', supportsV2: true });
            }
            return new Response(null, { status: 404 });
        });
        const { default: Screen } = await import('@/app/(app)/scan/account');
        const screen = await renderScanRoute(<Screen />, { signedIn: true });

        if (entry === 'scan') {
            await act(async () => { await lastScannerProps.onScan(link); });
        } else {
            await screen.pressByTestIdAsync('scan-account-enter-url');
            await act(async () => { screen.changeTextByTestId('restore-pairing-link-input', link); });
            await act(async () => { await screen.findByTestId('restore-pairing-link-submit')!.props.action(); });
        }

        expect(routerReplaceSpy).toHaveBeenCalledExactlyOnceWith(terminalConnectResumeHref());
        expect(takeTerminalConnectRouteHandoff()?.presentation).toMatchObject({
            kind: 'ready', request: { publicKeyB64Url },
        });
        expect(requests.filter(request => request === 'GET /v1/auth/request/status')).toHaveLength(1);
        expect(requests.filter(request => request.startsWith('POST '))).toHaveLength(0);
        expect(alertAsyncSpy).not.toHaveBeenCalled();
    });

    it('reports an invalid paste only inline', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/account');
        const screen = await renderScanRoute(<Screen />, { signedIn: true });
        await screen.pressByTestIdAsync('scan-account-enter-url');
        await act(async () => {
            screen.changeTextByTestId('restore-pairing-link-input', 'not-a-pairing-link');
        });
        await act(async () => { await screen.findByTestId('restore-pairing-link-submit')!.props.action(); });

        expect(screen.findAllHostsByTestId('restore-pairing-link-error')).toHaveLength(1);
        expect(alertAsyncSpy).not.toHaveBeenCalled();
    });

    it('reports an invalid scan once in an alert', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/account');
        const screen = await renderScanRoute(<Screen />, { signedIn: true });
        await act(async () => { await lastScannerProps.onScan('not-a-pairing-link'); });

        expect(alertAsyncSpy).toHaveBeenCalledExactlyOnceWith('connect.pairingInvalidTitle', 'modals.invalidAuthUrl', [{ text: 'common.ok' }]);
        expect(screen.findByTestId('restore-pairing-link-error')).toBeNull();
    });

    it('routes a pasted V2 Home invite as an authenticated add-for-later enrollment', async () => {
        const { buildHomeQrInviteDeepLink } = await import('@/auth/pairing/pairingUrl');
        const { encodeBase64 } = await import('@/encryption/base64');
        const inviteLink = buildHomeQrInviteDeepLink({
            invite: {
                v: 2,
                intent: 'home_device',
                direction: 'trusted_home_displays',
                pairId: 'pair-pasted-link',
                home: {
                    v: 1,
                    homeServerIdentityId: 'srv_home_b',
                    canonicalServerUrl: 'https://home-b.test',
                    revision: 1,
                    endpoints: [{ kind: 'https', url: 'https://home-b.test' }],
                },
                qrSecretBase64Url: encodeBase64(new Uint8Array(32).fill(11), 'base64url'),
                issuedAtMs: Date.now(),
                expiresAtMs: Date.now() + 60_000,
            },
        });
        const { default: Screen } = await import('@/app/(app)/scan/account');

        const screen = await renderScanRoute(<Screen />);
        await screen.pressByTestIdAsync('scan-account-enter-url');

        await act(async () => {
            screen.changeTextByTestId('restore-pairing-link-input', inviteLink);
        });
        await act(async () => {
            const submit = screen.findByTestId('restore-pairing-link-submit');
            if (!submit) throw new Error('Expected the account link form submit button');
            await submit.props.action();
        });

        const route = String(routerPushSpy.mock.calls[0]?.[0] ?? '');
        expect(route).toMatch(/^\/restore\?pairingHandoff=[A-Za-z0-9_-]+&entryIntent=add_home$/u);
        expect(route).not.toContain(encodeURIComponent(inviteLink));
    });

    it.each(['scan', 'paste'] as const)('gives its place to a new device’s question when its code arrives by %s', async (entry) => {
        const { buildHomeQrInviteDeepLink } = await import('@/auth/pairing/pairingUrl');
        const { encodeBase64 } = await import('@/encryption/base64');
        const inviteLink = buildHomeQrInviteDeepLink({
            invite: {
                v: 2,
                intent: 'home_device',
                direction: 'requester_displays',
                pairId: 'pair-requester-code',
                requesterKeyCommitmentBase64Url: encodeBase64(new Uint8Array(32).fill(8), 'base64url'),
                home: {
                    v: 1,
                    homeServerIdentityId: 'srv_home_b',
                    canonicalServerUrl: 'https://home-b.test',
                    revision: 1,
                    endpoints: [{ kind: 'https', url: 'https://home-b.test' }],
                },
                qrSecretBase64Url: encodeBase64(new Uint8Array(32).fill(12), 'base64url'),
                issuedAtMs: Date.now(),
                expiresAtMs: Date.now() + 60_000,
            },
        });
        const { default: Screen } = await import('@/app/(app)/scan/account');
        const screen = await renderScanRoute(<Screen />, { signedIn: true });

        if (entry === 'scan') {
            await act(async () => { await lastScannerProps.onScan(inviteLink); });
        } else {
            await screen.pressByTestIdAsync('scan-account-enter-url');
            await act(async () => { screen.changeTextByTestId('restore-pairing-link-input', inviteLink); });
            await act(async () => { await screen.findByTestId('restore-pairing-link-submit')!.props.action(); });
        }

        // Replaced, so answering the question closes to where the person was instead of a stopped camera.
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(String(routerReplaceSpy.mock.calls[0]?.[0] ?? '')).toMatch(/^\/restore\?pairingHandoff=[A-Za-z0-9_-]+&entryIntent=add_home$/u);
    });

    it('returns to the camera from the pairing link form without leaving the route', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/account');

        const screen = await renderScanRoute(<Screen />, { signedIn: true });
        await screen.pressByTestIdAsync('scan-account-enter-url');
        // Pasting asks its own family question; the form under it draws no second heading.
        expect(screen.findByTestId('scan-account-wizard-title')?.props.children).toBe('connect.pasteDeviceLinkTitle');
        expect(screen.getTextContent()).not.toContain('connect.enterUrlManually');
        await screen.pressByTestIdAsync('restore-pairing-link-back');
        expect(screen.findByTestId('scan-account-wizard-title')?.props.children).toBe('connect.linkNewDeviceTitle');

        expect(screen.findAllByTestId('pairing-link-entry-form')).toHaveLength(0);
        expect(screen.findAllByType('QrCodeScannerView' as never).length).toBeGreaterThan(0);
        expect(routerBackSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).not.toHaveBeenCalled();
    });
});
