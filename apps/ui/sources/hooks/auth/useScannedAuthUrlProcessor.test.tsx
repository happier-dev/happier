import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { clearTerminalConnectPresentation, readTerminalConnectQuestion } from '@/auth/terminal/terminalConnectContinuation';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { buildHomeQrInviteDeepLink } from '@/auth/pairing/pairingUrl';
import type { HomeQrInviteV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { encodeBase64 } from '@/encryption/base64';
import { useScannedAuthUrlProcessor } from './useScannedAuthUrlProcessor';

const processorTestState = vi.hoisted(() => ({
    routerPush: vi.fn(),
    alertAsync: vi.fn(async () => undefined),
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: processorTestState.routerPush } }).module;
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alertAsync: processorTestState.alertAsync } }).module;
});

function renderProcessor(options: Parameters<typeof useScannedAuthUrlProcessor>[0]) {
    return renderHook(() => useScannedAuthUrlProcessor(options), {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
}

type InviteDirection = Pick<Extract<HomeQrInviteV2, { direction: 'trusted_home_displays' }>, 'direction'>
    | Pick<Extract<HomeQrInviteV2, { direction: 'requester_displays' }>, 'direction' | 'requesterKeyCommitmentBase64Url'>;

function buildHomeInviteLink(
    pairId: string,
    overrides: InviteDirection & Partial<Pick<HomeQrInviteV2, 'issuedAtMs' | 'expiresAtMs'>> = { direction: 'trusted_home_displays' },
): string {
    return buildHomeQrInviteDeepLink({
        invite: {
            v: 2,
            intent: 'home_device',
            pairId,
            home: {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                canonicalServerUrl: 'https://home-b.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home-b.test' }],
            },
            qrSecretBase64Url: encodeBase64(new Uint8Array(32).fill(10), 'base64url'),
            issuedAtMs: Date.now(),
            expiresAtMs: Date.now() + 60_000,
            ...overrides,
        },
    });
}

describe('useScannedAuthUrlProcessor', () => {
    afterEach(() => {
        standardCleanup();
        clearTerminalConnectPresentation();
    });

    it('opens Source setup review from account scanning', async () => {
        processorTestState.routerPush.mockClear();
        const path = '/projects/setup?source=source-a&target=srv_home_b';
        const account = await renderProcessor({ allowedUrlKind: 'account', homeQrEntryIntent: 'add_home' });
        let result = false;
        await act(async () => { result = await account.getCurrent().processAuthUrl(`https://app.test${path}`); });
        expect(result).toBe(true);
        expect(processorTestState.routerPush).toHaveBeenCalledWith(path);
    });
    it('routes V2 Home input to the restore owner carrying the scanner-owned add-home intent', async () => {
        processorTestState.routerPush.mockClear();
        const rawLink = buildHomeInviteLink('pair-generic-account-scan');
        const hook = await renderProcessor({
            allowedUrlKind: 'account',
            homeQrEntryIntent: 'add_home',
        });

        let result = false;
        await act(async () => {
            result = await hook.getCurrent().processAuthUrl(rawLink);
        });

        expect(result).toBe(true);
        const routed = String(processorTestState.routerPush.mock.calls[0]?.[0] ?? '');
        expect(routed).toMatch(/^\/restore\?pairingHandoff=[A-Za-z0-9_-]+&entryIntent=add_home$/u);
        expect(routed).not.toContain(encodeURIComponent(rawLink));
        expect(routed).not.toContain('pairingLink=');
    });

    it.each([
        ['live', {}, /^\/restore\?pairingHandoff=[A-Za-z0-9_-]+&entryIntent=add_home$/u],
        ['expired', { issuedAtMs: 1_000, expiresAtMs: 2_000 }, /^\/restore\?pairingExpired=requester_displays&entryIntent=add_home$/u],
    ] as const)('gives the scanner’s place to a new device’s question for a %s code', async (_label, times, route) => {
        processorTestState.routerPush.mockClear();
        const navigateToApproval = vi.fn();
        const hook = await renderProcessor({ allowedUrlKind: 'account', homeQrEntryIntent: 'add_home', navigateToApproval });
        await act(async () => {
            await hook.getCurrent().processAuthUrl(buildHomeInviteLink('pair-new-device', {
                direction: 'requester_displays',
                requesterKeyCommitmentBase64Url: encodeBase64(new Uint8Array(32).fill(11), 'base64url'),
                ...times,
            }));
        });
        expect(navigateToApproval).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(route));
        expect(processorTestState.routerPush).not.toHaveBeenCalled();
    });

    it('routes a pasted Team join link to its join destination', async () => {
        processorTestState.routerPush.mockClear();
        processorTestState.alertAsync.mockClear();
        const link = 'https://app.example.test/join/tj_abc123?target=hx1.carrier&targetBinding=bind-1';
        const account = await renderProcessor({
            allowedUrlKind: 'account',
            homeQrEntryIntent: 'add_home',
        });
        let result = false;
        await act(async () => {
            result = await account.getCurrent().processAuthUrl(link);
        });
        expect(result).toBe(true);
        expect(processorTestState.routerPush).toHaveBeenCalledWith('/join/tj_abc123?target=hx1.carrier&targetBinding=bind-1');
    });

    it('routes the same V2 Home input with enter_home when the entry point owns that intent', async () => {
        processorTestState.routerPush.mockClear();
        const rawLink = buildHomeInviteLink('pair-welcome-scan');
        const hook = await renderProcessor({
            allowedUrlKind: 'account',
            homeQrEntryIntent: 'enter_home',
        });

        await act(async () => {
            await hook.getCurrent().processAuthUrl(rawLink);
        });

        const routed = String(processorTestState.routerPush.mock.calls[0]?.[0] ?? '');
        expect(routed).toMatch(/^\/restore\?pairingHandoff=[A-Za-z0-9_-]+&entryIntent=enter_home$/u);
        expect(routed).not.toContain(encodeURIComponent(rawLink));
    });

    it.each([
        ['a Home invite', (): string => buildHomeInviteLink('pair-terminal-scan')],
        ['a Source setup link', (): string => 'https://app.test/projects/setup?source=source-a&target=srv_home_b'],
        ['a Team join link', (): string => 'https://app.example.test/join/tj_abc123?target=hx1.carrier&targetBinding=bind-1'],
    ] as const)('presents the typed invalid terminal outcome for %s', async (_label, link) => {
        const presented = vi.fn();
        const hook = await renderProcessor({
            allowedUrlKind: 'terminal',
            onPresentation: presented,
        });

        await act(async () => {
            await hook.getCurrent().processAuthUrl(link());
        });

        expect(presented).toHaveBeenCalledOnce();
        expect(readTerminalConnectQuestion(null)?.presentation).toEqual({ kind: 'invalid' });
    });

    it('recognizes the immutable released V1 invite with guidance and zero enrollment effects', async () => {
        // Exact output from cli-v0.2.1 commit b1d15a8a9c241737d1ca9b167459901e6259173a.
        const releasedV1Link =
            'happier-dev:///pair?v=1&pairId=pid123&secret=sec_abc&server=https%3A%2F%2Fstack.example.test%2Fpath%3Fx%3D1';
        processorTestState.routerPush.mockClear();
        processorTestState.alertAsync.mockClear();
        const hook = await renderProcessor({
            allowedUrlKind: 'account',
            homeQrEntryIntent: 'add_home',
        });

        let result = false;
        await act(async () => {
            result = await hook.getCurrent().processAuthUrl(releasedV1Link);
        });

        expect(result).toBe(true);
        expect(processorTestState.alertAsync).toHaveBeenCalledWith(
            'Update required',
            'This QR was created by an older version of Happier. Update Happier on the other device and create a new QR.',
            [
                expect.objectContaining({ text: 'Scan a new QR' }),
                expect.objectContaining({ text: 'Cancel', style: 'cancel' }),
            ],
        );
        expect(processorTestState.routerPush).not.toHaveBeenCalled();
        expect(JSON.stringify(processorTestState.alertAsync.mock.calls)).not.toContain('sec_abc');
    });

    it('recognizes a legacy account QR only to show Home QR guidance, without routing or connecting', async () => {
        processorTestState.routerPush.mockClear();
        processorTestState.alertAsync.mockClear();
        const hook = await renderProcessor({
            allowedUrlKind: 'account',
            homeQrEntryIntent: 'add_home',
        });

        let result = true;
        await act(async () => {
            result = await hook.getCurrent().processAuthUrl('happier-dev:///account?abc123');
        });

        expect(result).toBe(false);
        expect(processorTestState.alertAsync).toHaveBeenCalledWith(
            'Restore account',
            expect.stringContaining('older account QR'),
            [expect.objectContaining({ text: 'OK' })],
        );
        expect(processorTestState.routerPush).not.toHaveBeenCalled();
    });
});
