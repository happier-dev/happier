import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';

const modal = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert: modal.alert } }).module;
});

// Measuring a group's picture is an OS image boundary absent from the host renderer.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock, createMeasuredImageMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Image: createMeasuredImageMock({ width: 1280, height: 800 }) });
});
const navigation = vi.hoisted(() => ({ navigateToSession: vi.fn(async () => undefined) }));
vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => navigation.navigateToSession }));
// The daemon's live stream is the network boundary: the page only reads its picture and its events.
const stream = vi.hoisted(() => ({ byGroup: new Map<string, { enabled?: boolean; interactionEnabled?: boolean; onBrowserEvent?: (event: unknown) => void }>() }));
vi.mock('@/components/browser/streamed/useBrowserStreamedSurfaceRuntime', () => ({
    useBrowserStreamedSurfaceRuntime: (input: { browserSessionId: string }) => {
        stream.byGroup.set(input.browserSessionId, input);
        return { machineName: null, playerState: { lastFrameUrl: `data:image/png;base64,${input.browserSessionId}` } };
    },
}));
afterEach(() => { stream.byGroup.clear(); navigation.navigateToSession.mockClear(); modal.alert.mockClear(); });

const { BrowserTabGroupsPage } = await import('./BrowserTabGroupsPage');

const auth = { browserSessionId: 'session_auth', groupId: 1, sessionId: 'session_auth', title: 'happier · Auth refactor', tabCount: 3, color: 'blue' };
const billing = { browserSessionId: 'session_billing', groupId: 2, sessionId: 'session_billing', title: 'happier · Billing QA', tabCount: 2 };

async function renderPage(answers: unknown[], installResult: unknown = { ok: true, result: { status: 'installed', writtenPaths: [] } }) {
    const executeAction = vi.fn(async (actionId: string) => actionId === 'browser.bridge.status'
        ? { ok: true, result: answers.length > 1 ? answers.shift() : answers[0] } : installResult);
    const screen = await renderScreen(<BrowserTabGroupsPage sessionId="session_auth" serverId="home_1" machineId="machine_1"
        machineName="MacBook Pro" executeAction={executeAction} />);
    await flushHookEffects({ cycles: 3, turns: 3 });
    return { screen, executeAction, reads: () => executeAction.mock.calls.filter(([id]) => id === 'browser.bridge.status').length };
}

const connected = (groups: readonly unknown[]) => ({ status: 'connected', supportsCdpAutomation: true, attachedTabCount: groups.length, groups });

describe('BrowserTabGroupsPage', () => {
    it.each([
        { browserName: 'Firefox', supportsCdpAutomation: false },
        { browserName: 'Chromium', supportsCdpAutomation: false },
        { browserName: 'Firefox', supportsCdpAutomation: true },
    ])('BR1 watcher admission follows capture-only availability for $browserName ($supportsCdpAutomation)', async ({ browserName, supportsCdpAutomation }) => {
        const { screen } = await renderPage([{ ...connected([]), browserName, supportsCdpAutomation }]);
        try {
            expect(screen.getTextContent()).toContain(browserName);
            expect(screen.findByTestId('browser-tab-groups-capture-only') !== null).toBe(!supportsCdpAutomation);
            expect(screen.findByTestId('browser-tab-groups-empty') !== null).toBe(supportsCdpAutomation);
            expect(stream.byGroup.has('session_auth')).toBe(supportsCdpAutomation);
            expect(screen.findByTestId('browser-tab-groups-connect')).toBeNull();
            expect(screen.findByTestId('browser-tab-groups-unavailable')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each([
        { code: 'permission_denied', result: { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } },
        { code: 'install_failed', result: { ok: true, result: { status: 'unavailable', code: 'install_failed' } } },
    ])('presents the typed $code installation result from the actual Connect control', async ({ code, result }) => {
        const { screen } = await renderPage([{ status: 'not_installed', attachedTabCount: 0 }], result);
        try {
            await screen.pressByTestIdAsync('browser-tab-groups-connect');
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(modal.alert).toHaveBeenCalled();
            const details = modal.alert.mock.calls[0]?.[2]?.find((button: { quiet?: boolean }) => button.quiet);
            expect(details).toBeDefined();
            details.onPress();
            expect(modal.alert.mock.calls.at(-1)?.[1]).toContain(code);
        } finally { await screen.unmount(); }
    });

    it('shows every tab group of the Machine with its live page and opens the one pressed', async () => {
        const { screen } = await renderPage([connected([{ ...auth, lastStep: { kind: 'click', target: 'Sign in', at: Date.now() } }, billing])]);
        expect(screen.getTextContent()).toContain('Auth refactor 3 tabs · Clicking “Sign in”');
        expect(screen.getTextContent()).not.toContain('happier · ');
        expect(screen.findByTestId('browser-tab-group-picture:session_auth')).not.toBeNull();
        expect(stream.byGroup.get('session_billing')).toMatchObject({ interactionEnabled: false });
        await screen.pressByTestIdAsync('browser-tab-group:session_billing');
        expect(navigation.navigateToSession).toHaveBeenCalledWith('session_billing', { serverId: 'home_1' });
        await screen.unmount();
    });

    it('re-reads the groups when a page event says they moved, and keeps the last ones when Chrome goes away', async () => {
        const { screen, reads } = await renderPage([connected([auth]), { status: 'disconnected', attachedTabCount: 0 }]);
        expect(reads()).toBe(1);
        await act(async () => { stream.byGroup.get('session_auth')?.onBrowserEvent?.({ kind: 'viewOpened', eventId: 'e', occurredAt: 1,
            browserSessionId: 'session_auth', viewId: 'tab', platform: 'web', target: { kind: 'externalUrl', targetId: 't', url: 'https://app.test/' },
            adapterKind: 'userBrowserExtension', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
                adapterKind: 'userBrowserExtension', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }) }); });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(reads()).toBe(2);
        expect(screen.findByTestId('browser-tab-groups-offline')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Auth refactor 3 tabs · last seen');
        expect(screen.findByTestId('browser-tab-group-picture:session_auth')).not.toBeNull();
        await screen.unmount();
    });

    it('does not carry the previous Machine’s groups across a Session handoff', async () => {
        let resolveSecondMachine!: (value: unknown) => void;
        const secondMachine = { promise: new Promise<unknown>(resolve => { resolveSecondMachine = resolve; }), resolve: (value: unknown) => resolveSecondMachine(value) };
        const disconnected = { status: 'disconnected', attachedTabCount: 0 };
        const executeAction = vi.fn(async (_actionId: string, input: unknown) => ({
            ok: true,
            result: typeof input === 'object' && input !== null && 'machineId' in input && input.machineId === 'machine_1'
                ? connected([auth])
                : await secondMachine.promise,
        }));
        const page = (serverId: string, machineId: string) => <BrowserTabGroupsPage sessionId="session_auth"
            serverId={serverId} machineId={machineId} machineName={machineId} executeAction={executeAction} />;
        const screen = await renderScreen(page('home_1', 'machine_1'));
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(screen.findByTestId('browser-tab-group:session_auth')).not.toBeNull();

            await screen.update(page('home_2', 'machine_2'));
            expect(screen.findByTestId('browser-tab-group:session_auth')).toBeNull();
            expect(screen.findByTestId('browser-tab-groups-loading')).not.toBeNull();

            await act(async () => { secondMachine.resolve(disconnected); });
            expect(screen.findByTestId('browser-tab-group:session_auth')).toBeNull();
            expect(screen.findByTestId('browser-tab-groups-unavailable')).not.toBeNull();
        } finally {
            await screen.unmount();
            secondMachine.resolve(disconnected);
        }
    });

    it('watches this Session\'s browser while Chrome has no group, so the first one appears on its own', async () => {
        const { screen } = await renderPage([connected([])]);
        expect(screen.findByTestId('browser-tab-groups-empty')).not.toBeNull();
        expect(stream.byGroup.has('session_auth')).toBe(true);
        await screen.unmount();
    });

    it('says the one thing that needs the person: a tab the agent had to skip, or Chrome to connect', async () => {
        const skipped = await renderPage([connected([{ ...auth, skippedTabs: [{ tabId: 4, title: 'Settings', reason: 'browser_page' }] }])]);
        expect(skipped.screen.findByTestId('browser-tab-groups-skipped')).not.toBeNull();
        expect(skipped.screen.getTextContent()).toContain('1 tab skipped');
        await skipped.screen.unmount();
        const away = await renderPage([{ status: 'not_installed', attachedTabCount: 0 }]);
        await away.screen.pressByTestIdAsync('browser-tab-groups-connect');
        expect(away.executeAction).toHaveBeenCalledWith('browser.bridge.installHost', { machineId: 'machine_1' }, expect.anything());
        await away.screen.unmount();
    });
});
