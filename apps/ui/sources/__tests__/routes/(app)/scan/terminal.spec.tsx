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
const scannedTerminalKey = Buffer.alloc(32, 1).toString('base64url');
const pastedTerminalKey = Buffer.alloc(32, 2).toString('base64url');
const home = {
    v: 1,
    homeServerIdentityId: 'srv_terminal_scanner',
    canonicalServerUrl: 'https://terminal-scanner.example.test',
    revision: 1,
    endpoints: [{ kind: 'https', url: 'https://terminal-scanner.example.test' }],
} satisfies HomeConnectionDescriptorV1;
installScanRouteCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Platform: {
                OS: 'ios',
                select: (options: any) => options?.ios ?? options?.default ?? options?.web ?? options?.android,
            },
            AppState: {
                addEventListener: () => ({ remove: () => {} }),
            },
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: {
                back: routerBackSpy,
                replace: routerReplaceSpy,
                canGoBack: () => false,
            },
        }).module;
    },
});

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

// The scanner's connection warning reads the app's auth owner; load it after the module mocks above.
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { clearTerminalConnectPresentation } = await import('@/auth/terminal/terminalConnectContinuation');
const { adoptHomeProfile, getActiveServerId, removeServerProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { buildTerminalConnectDeepLink } = await import('@/utils/path/terminalConnectUrl');

function buildScannerLink(publicKeyB64Url: string, expired = false) {
    const createdAtMs = Date.now() - (expired ? 120_000 : 0);
    return buildTerminalConnectDeepLink({ publicKeyB64Url, serverUrl: home.canonicalServerUrl,
        homeConnectionDescriptor: home,
        pairing: { secretB64Url: Buffer.alloc(32, 3).toString('base64url'),
            createdAtMs, expiresAtMs: createdAtMs + 60_000 },
    });
}

function renderScanRoute(element: React.ReactElement, options?: Readonly<{ signedIn?: boolean }>) {
    return renderScreen(<InjectedAuthProvider credentials={null} authenticatedDisplay={options?.signedIn}>{element}</InjectedAuthProvider>);
}

describe('/scan/terminal', () => {
    let originalProfileId: string;
    let scannerProfileId: string;
    let terminalStatus: 'pending' | 'authorized';
    beforeEach(async () => {
        routerBackSpy.mockClear();
        routerReplaceSpy.mockClear();
        clearTerminalConnectPresentation();
        lastScannerProps = null;
        terminalStatus = 'pending';
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== home.canonicalServerUrl) return new Response(null, { status: 404 });
            if (url.pathname === '/v1/features') {
                return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: home.homeServerIdentityId } },
                }));
            }
            if (url.pathname === '/v1/auth/request/status' && init?.method === 'GET') {
                return Response.json({ status: terminalStatus, supportsV2: true });
            }
            return new Response(null, { status: 404 });
        });
        originalProfileId = getActiveServerId();
        const profile = await adoptHomeProfile({ descriptor: home, source: 'manual', descriptorAuthority: 'current_connection_observation' });
        scannerProfileId = profile.id;
        await setActiveServerId(scannerProfileId, { scope: 'device' });
    });
    afterEach(async () => {
        resetRuntimeFetch();
        clearTerminalConnectPresentation();
        await setActiveServerId(originalProfileId, { scope: 'device' });
        await removeServerProfile(scannerProfileId);
    });

    it('asks in the connect family sheet, whose close leaves through the safe fallback', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');

        const screen = await renderScanRoute(<Screen />, { signedIn: true });

        expect(screen.findByTestId('scan-terminal-wizard')).not.toBeNull();
        expect(lastScannerProps?.embedded).toBe(true);
        expect(lastScannerProps?.permissionRequiredMessage).toBe('modals.cameraPermissionsRequiredToConnectTerminal');

        await screen.pressByTestIdAsync('scan-terminal-wizard-close');

        expect(routerReplaceSpy).toHaveBeenCalledWith('/');
        expect(routerBackSpy).not.toHaveBeenCalled();
    });

    it('shows sign-in for a valid scanned terminal link in the scanner sheet', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');

        const screen = await renderScanRoute(<Screen />);

        expect(typeof lastScannerProps?.onScan).toBe('function');

        await act(async () => {
            await lastScannerProps.onScan(buildScannerLink(scannedTerminalKey));
        });

        expect(screen.findByTestId('terminal-connect-surface')).not.toBeNull();
        expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull();
        expect(screen.findByTestId('scan-terminal-wizard')).toBeNull();
    });

    it.each([
        ['an account URL', (): string => 'happier:///account?abc123', 'terminal.invalidConnectionLink'],
        ['an expired terminal URL', (): string => buildScannerLink(scannedTerminalKey, true), 'modals.authRequestExpired'],
    ] as const)('shows the specific in-place problem for %s and offers another scan', async (_label, link, problem) => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');

        const screen = await renderScanRoute(<Screen />);

        expect(typeof lastScannerProps?.onScan).toBe('function');

        await act(async () => {
            await lastScannerProps.onScan(link());
        });

        expect(screen.findByTestId('terminal-connect-surface')).not.toBeNull();
        expect(screen.getTextContent()).toContain(problem);
        expect(screen.findByTestId('terminal-connect-sign-in')).toBeNull();
        await screen.pressByTestIdAsync('terminal-connect-next');
        expect(screen.findByTestId('scan-terminal-wizard')).not.toBeNull();
    });

    it('shows Used in the same sheet when the pasted terminal link was consumed', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');
        terminalStatus = 'authorized';

        const screen = await renderScanRoute(<Screen />);
        await screen.pressByTestIdAsync('scan-terminal-enter-url');

        await act(async () => {
            screen.changeTextByTestId(
                'restore-pairing-link-input',
                `  ${buildScannerLink(pastedTerminalKey)}  `,
            );
        });
        await act(async () => {
            const submit = screen.findByTestId('restore-pairing-link-submit');
            if (!submit) throw new Error('Expected the terminal link form submit button');
            await submit.props.action();
        });

        expect(screen.findByTestId('terminal-connect-surface')).not.toBeNull();
        expect(screen.getTextContent()).toContain('terminal.linkUsed');
        expect(screen.findByTestId('terminal-connect-sign-in')).toBeNull();
    });
});
