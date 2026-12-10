import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { renderScreen } from '@/dev/testkit';
import {
    installScanRouteCommonModuleMocks,
} from './scanRouteTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const routerBackSpy = vi.fn();
const routerReplaceSpy = vi.fn();
const promptSpy = vi.fn(async (..._args: unknown[]) => null as string | null);
const alertAsyncSpy = vi.fn(async (..._args: unknown[]) => undefined);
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
const { clearPendingTerminalConnect, getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
const { adoptHomeProfile, getActiveServerId, removeServerProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { buildTerminalConnectDeepLink } = await import('@/utils/path/terminalConnectUrl');

function buildScannerLink(publicKeyB64Url: string) {
    const createdAtMs = Date.now();
    return buildTerminalConnectDeepLink({ publicKeyB64Url, serverUrl: home.canonicalServerUrl,
        homeConnectionDescriptor: home,
        pairing: { secretB64Url: Buffer.alloc(32, 3).toString('base64url'), createdAtMs, expiresAtMs: createdAtMs + 60_000 },
    });
}

function renderScanRoute(element: React.ReactElement) {
    return renderScreen(<InjectedAuthProvider credentials={null}>{element}</InjectedAuthProvider>);
}

describe('/scan/terminal', () => {
    let originalProfileId: string;
    let scannerProfileId: string;
    beforeEach(async () => {
        routerBackSpy.mockClear();
        routerReplaceSpy.mockClear();
        promptSpy.mockClear();
        alertAsyncSpy.mockClear();
        clearPendingTerminalConnect();
        lastScannerProps = null;
        originalProfileId = getActiveServerId();
        const profile = await adoptHomeProfile({ descriptor: home, source: 'manual', descriptorAuthority: 'current_connection_observation' });
        scannerProfileId = profile.id;
        await setActiveServerId(scannerProfileId, { scope: 'device' });
    });
    afterEach(async () => {
        clearPendingTerminalConnect();
        await setActiveServerId(originalProfileId, { scope: 'device' });
        await removeServerProfile(scannerProfileId);
    });

    it('renders the terminal scan wizard shell, whose Back leaves through the safe fallback', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');

        const screen = await renderScanRoute(<Screen />);

        expect(screen.findByTestId('scan-terminal-wizard')).not.toBeNull();
        expect(lastScannerProps?.embedded).toBe(true);
        expect(lastScannerProps?.permissionRequiredMessage).toBe('modals.cameraPermissionsRequiredToConnectTerminal');

        await screen.pressByTestIdAsync('scan-terminal-wizard-back');

        expect(routerReplaceSpy).toHaveBeenCalledWith('/');
        expect(routerBackSpy).not.toHaveBeenCalled();
    });

    it('keeps scanned terminal links in pending storage and opens approval', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');

        await renderScanRoute(<Screen />);

        expect(typeof lastScannerProps?.onScan).toBe('function');

        await act(async () => {
            await lastScannerProps.onScan(buildScannerLink(scannedTerminalKey));
        });

        expect(getPendingTerminalConnect()).toMatchObject({ publicKeyB64Url: scannedTerminalKey,
            serverUrl: home.canonicalServerUrl, serverIdentityId: home.homeServerIdentityId });
        expect(routerReplaceSpy.mock.calls).toEqual([['/terminal']]);
    });

    it('rejects scanned account URLs from the terminal scanner', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');

        await renderScanRoute(<Screen />);

        expect(typeof lastScannerProps?.onScan).toBe('function');

        await act(async () => {
            await lastScannerProps.onScan('happier:///account?abc123');
        });

        expect(alertAsyncSpy).toHaveBeenCalledTimes(1);
        expect(alertAsyncSpy).toHaveBeenCalledWith('common.error', 'modals.invalidAuthUrl', [{ text: 'common.ok' }]);
        expect(getPendingTerminalConnect()).toBeNull();
        expect(routerReplaceSpy).not.toHaveBeenCalled();
    });

    it('submits a pasted terminal link through the shared scan processor', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');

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

        expect(promptSpy).not.toHaveBeenCalled();
        expect(getPendingTerminalConnect()).toMatchObject({ publicKeyB64Url: pastedTerminalKey,
            serverUrl: home.canonicalServerUrl, serverIdentityId: home.homeServerIdentityId });
        expect(routerReplaceSpy.mock.calls).toEqual([['/terminal']]);
    });

    it('uses safe fallback navigation when cancelling without history', async () => {
        const { default: Screen } = await import('@/app/(app)/scan/terminal');

        await renderScanRoute(<Screen />);

        await act(async () => {
            await lastScannerProps.onCancel();
        });

        expect(routerReplaceSpy).toHaveBeenCalledWith('/');
        expect(routerBackSpy).not.toHaveBeenCalled();
    });
});
