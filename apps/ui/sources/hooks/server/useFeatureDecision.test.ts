import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { act } from 'react-test-renderer';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createHomeGovernanceHarness, type HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { buildServerFeaturesResponse } from './serverFeaturesTestUtils';
import { renderHookAndCollectValues } from './serverFeatureHookHarness.testHelpers';
import { resetServerFeaturesClientForTests, getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getStorage } from '@/sync/domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import type { FeatureDecisionScopeParams } from './useFeatureDecision';

installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);


const homes = createHomeGovernanceHarness();
function answerFeatureProbe(serverId: string, answer: HomeDomainAnswer): void {
    homes.answer(serverId, '/v1/features', answer);
    homes.answer(serverId, '/v1/features/authenticated', answer);
}
beforeEach(async () => {
    await homes.reset();
    const { getStorage } = await import('@/sync/domains/state/storage');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    getStorage().setState({ settings: { ...settingsDefaults }, settingsScope: null });
    const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    await updateEffectiveHomeViewState(() => ({
        version: 1, groups: [], activeTargetKind: null, activeTargetId: null,
    }), { scope: 'device' });
});


beforeEach(() => {
    resetServerFeaturesClientForTests();
});

afterEach(() => {
    standardCleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('useFeatureDecision', () => {
    it('preserves selected Home scope when presenting Hosted Voice readiness', async () => {
        const activeHome = await homes.addHome({ serverUrl: 'https://voice-active.example', name: 'Active', accountId: 'voice-active' });
        const otherHome = await homes.addHome({ serverUrl: 'https://voice-selected.example', name: 'Selected', accountId: 'voice-selected', active: false });
        await homes.selectHomes([activeHome, otherHome]);
        getStorage().getState().applySettingsLocal({
            experiments: true,
            featureToggles: { voice: true, 'voice.happierVoice': true },
        });
        answerFeatureProbe(activeHome, { body: buildServerFeaturesResponse({ voiceEnabled: true }) });
        answerFeatureProbe(otherHome, { body: buildServerFeaturesResponse({ voiceEnabled: true, happierVoiceEnabled: false }) });
        await getServerFeaturesSnapshot({ serverId: activeHome, force: true });
        await getServerFeaturesSnapshot({ serverId: otherHome, force: true });

        const { useHappierVoiceReadiness } = await import('./useHappierVoiceSupport');
        const mixed = await renderHookAndCollectValues(useHappierVoiceReadiness);
        expect(mixed.at(-1)).toEqual({ supported: false });

        await homes.selectHomes([otherHome]);
        const selected = await renderHookAndCollectValues(useHappierVoiceReadiness);
        expect(selected.at(-1)).toEqual({ supported: false, unavailableCause: 'hosted_voice_unconfigured' });
    });

    it('fails closed for main selection when servers disagree (mixed scope support)', async () => {
        const serverAId = await homes.addHome({ serverUrl: 'https://a.example', name: 'A', accountId: 'account-a' });
        const serverBId = await homes.addHome({ serverUrl: 'https://b.example', name: 'B', accountId: 'account-b', active: false });
        await homes.selectHomes([serverAId, serverBId]);

        getStorage().getState().applySettingsLocal({
            experiments: true,
            featureToggles: { automations: true },
        });

        answerFeatureProbe(serverAId, { body: buildServerFeaturesResponse({ automationsEnabled: true }) });
        answerFeatureProbe(serverBId, { body: buildServerFeaturesResponse({ automationsEnabled: false }) });

        await getServerFeaturesSnapshot({ serverId: serverAId, force: true });
        await getServerFeaturesSnapshot({ serverId: serverBId, force: true });

        const { useFeatureDecision } = await import('./useFeatureDecision');
        const seen = await renderHookAndCollectValues(() => useFeatureDecision('automations'));

        expect(seen.at(-1)?.state).toBe('unsupported');
        expect(seen.at(-1)?.blockedBy).toBe('scope');
        expect(seen.at(-1)?.blockerCode).toBe('mixed_scope_support');
        expect(seen.at(-1)?.scope.scopeKind).toBe('main_selection');
    }, 30_000);

    it('returns enabled decision when the feature is available', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://features.test', name: 'Features', accountId: 'account-features' });
        answerFeatureProbe(serverId, { body: buildServerFeaturesResponse({ voiceEnabled: true }) });

        getStorage().getState().applySettingsLocal({ experiments: true, featureToggles: { voice: true } });

        await getServerFeaturesSnapshot({ serverId: getActiveServerSnapshot().serverId, force: true });

        const { useFeatureDecision } = await import('./useFeatureDecision');
        const seen = await renderHookAndCollectValues(() => useFeatureDecision('voice'));

        expect(seen.at(-1)?.state).toBe('enabled');
        expect(seen.at(-1)?.blockedBy).toBeNull();
    }, 30_000);

    it('keeps hook order stable when the scope changes between renders', async () => {
        const { useFeatureDecision } = await import('./useFeatureDecision');

        getStorage().getState().applySettingsLocal({
            experiments: true,
            featureToggles: { 'execution.runs': true },
        });

        const initialProps: Readonly<{ scope?: FeatureDecisionScopeParams }> = { scope: undefined };

        const hook = await renderHook(
            ({ scope }: Readonly<{ scope?: FeatureDecisionScopeParams }>) => useFeatureDecision('execution.runs', scope),
            {
                // Start at the default (main selection) scope, then change scopes across rerenders.
                // This would have crashed with the audit-reported conditional-hook implementation.
                initialProps,
            },
        );

        expect(hook.getCurrent()?.state).toBe('enabled');

        await expect(hook.rerender({ scope: { scopeKind: 'runtime' } })).resolves.toMatchObject({
            state: 'enabled',
        });

        await expect(hook.rerender({ scope: { scopeKind: 'spawn', serverId: 'test-spawn-server' } })).resolves.toMatchObject({
            state: 'enabled',
        });

        await expect(hook.rerender({ scope: { scopeKind: 'main_selection' } })).resolves.toMatchObject({
            state: 'enabled',
        });

        await expect(hook.rerender({ scope: { scopeKind: 'runtime' } })).resolves.toMatchObject({
            state: 'enabled',
        });
    });

    it('does not rerender local-only decisions for unrelated account settings', async () => {
        getStorage().getState().applySettingsLocal({
            experiments: true,
            featureToggles: { 'zen.navigation': true },
            analyticsOptOut: false,
        });

        const { useFeatureDecision } = await import('./useFeatureDecision');
        let renderCount = 0;
        const hook = await renderHook(() => {
            renderCount += 1;
            return useFeatureDecision('zen.navigation');
        });

        expect(hook.getCurrent()?.state).toBe('enabled');
        const rendersAfterMount = renderCount;

        await act(async () => {
            getStorage().getState().applySettingsLocal({ analyticsOptOut: true });
        });

        expect(renderCount).toBe(rendersAfterMount);

        await act(async () => {
            getStorage().getState().applySettingsLocal({
                featureToggles: { 'zen.navigation': false },
            });
        });

        expect(renderCount).toBeGreaterThan(rendersAfterMount);
        expect(hook.getCurrent()?.state).toBe('disabled');

        await hook.unmount();
    });

    it('returns unsupported when the features endpoint is missing', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://features.test', name: 'Features', accountId: 'account-features' });
        answerFeatureProbe(serverId, { body: {}, status: 404 });

        getStorage().getState().applySettingsLocal({ experiments: true, featureToggles: { voice: true } });

        await getServerFeaturesSnapshot({ serverId: getActiveServerSnapshot().serverId, force: true });

        const { useFeatureDecision } = await import('./useFeatureDecision');
        const seen = await renderHookAndCollectValues(() => useFeatureDecision('voice'));

        expect(seen.at(-1)?.state).toBe('unsupported');
        expect(seen.at(-1)?.blockerCode).toBe('endpoint_missing');
    }, 30_000);

    it('returns unknown when probing features fails', async () => {
        const serverId = await homes.addHome({ serverUrl: 'https://features.test', name: 'Features', accountId: 'account-features' });
        answerFeatureProbe(serverId, { dispatchThenFail: true });

        getStorage().getState().applySettingsLocal({ experiments: true, featureToggles: { voice: true } });

        await getServerFeaturesSnapshot({ serverId: getActiveServerSnapshot().serverId, force: true });

        const { useFeatureDecision } = await import('./useFeatureDecision');
        const seen = await renderHookAndCollectValues(() => useFeatureDecision('voice'));

        expect(seen.at(-1)?.state).toBe('unknown');
        expect(seen.at(-1)?.blockerCode).toBe('probe_failed');
    }, 30_000);
});
