import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';

const useFeatureDecisionSpy = vi.hoisted(() => vi.fn());
const usePreferredServerIdForSessionSpy = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/server/useFeatureDecision', () => ({
    useFeatureDecision: (...args: unknown[]) => useFeatureDecisionSpy(...args),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession', () => ({
    usePreferredServerIdForSession: (sessionId: string) => usePreferredServerIdForSessionSpy(sessionId),
}));

vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => 'desktop',
}));

vi.mock('@/sync/domains/state/storage', () => ({
    useLocalSetting: () => 'sidebar',
}));

function decision(overrides: Record<string, unknown>) {
    return {
        featureId: 'terminal.embeddedPty',
        state: 'enabled',
        blockedBy: null,
        blockerCode: 'none',
        diagnostics: [],
        evaluatedAt: 0,
        scope: { scopeKind: 'spawn' },
        ...overrides,
    };
}

describe('useSessionTerminalAvailability', () => {
    afterEach(() => {
        standardCleanup();
    });

    beforeEach(() => {
        useFeatureDecisionSpy.mockReset();
        usePreferredServerIdForSessionSpy.mockReset();
        useFeatureDecisionSpy.mockReturnValue(decision({ state: 'enabled' }));
        usePreferredServerIdForSessionSpy.mockReturnValue('server-session');
    });

    it('scopes embedded terminal availability to the viewed session server', async () => {
        const { useSessionTerminalAvailability } = await import('./useSessionTerminalAvailability');

        const hook = await renderHook(() => useSessionTerminalAvailability({ sessionId: 'session-1' }));

        expect(usePreferredServerIdForSessionSpy).toHaveBeenCalledWith('session-1');
        expect(useFeatureDecisionSpy).toHaveBeenCalledWith('terminal.embeddedPty', {
            scopeKind: 'spawn',
            serverId: 'server-session',
        });
        expect(hook.getCurrent().sidebarTabAvailable).toBe(true);
        expect(hook.getCurrent().terminalEnabled).toBe(true);
        expect(hook.getCurrent().terminalDisabledReason).toBeNull();
    });

    it('classifies a user-toggled feature as a local reason', async () => {
        useFeatureDecisionSpy.mockReturnValue(decision({ state: 'disabled', blockedBy: 'local_policy', blockerCode: 'flag_disabled' }));
        const { useSessionTerminalAvailability } = await import('./useSessionTerminalAvailability');

        const hook = await renderHook(() => useSessionTerminalAvailability({ sessionId: 'session-1' }));

        expect(hook.getCurrent().terminalEnabled).toBe(false);
        expect(hook.getCurrent().terminalDisabledReason).toBe('local');
        expect(hook.getCurrent().sidebarTabAvailable).toBe(false);
    });

    it('classifies an operator-disabled feature as a server reason', async () => {
        useFeatureDecisionSpy.mockReturnValue(decision({ state: 'disabled', blockedBy: 'server', blockerCode: 'feature_disabled' }));
        const { useSessionTerminalAvailability } = await import('./useSessionTerminalAvailability');

        const hook = await renderHook(() => useSessionTerminalAvailability({ sessionId: 'session-1' }));

        expect(hook.getCurrent().terminalEnabled).toBe(false);
        expect(hook.getCurrent().terminalDisabledReason).toBe('server');
    });

    it('classifies an unsupported/unreported server as unavailable, not operator-fixable', async () => {
        useFeatureDecisionSpy.mockReturnValue(decision({ state: 'unsupported', blockedBy: 'server', blockerCode: 'endpoint_missing' }));
        const { useSessionTerminalAvailability } = await import('./useSessionTerminalAvailability');

        const hook = await renderHook(() => useSessionTerminalAvailability({ sessionId: 'session-1' }));

        expect(hook.getCurrent().terminalEnabled).toBe(false);
        expect(hook.getCurrent().terminalDisabledReason).toBe('unavailable');
    });
});
