import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storageStore';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { useSessionViewedLifecycle, type UseSessionViewedLifecycleInput } from './useSessionViewedLifecycle';

const api = vi.hoisted(() => ({ applySessionOrganizationBatch: vi.fn() }));
// HTTP is the system boundary; viewing, scope resolution, and optimistic state remain real.
vi.mock('@/sync/api/session/sessionOrganizationApi', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionOrganizationApi')>(),
    applySessionOrganizationBatch: api.applySessionOrganizationBatch,
}));

const followRules = vi.hoisted((): { current: Record<string, unknown> } => ({ current: {} }));
// The App-wide provider reads these rules over HTTP; only its published value matters here.
vi.mock('@/activity/source/activityPersonalSessionMembership', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/activity/source/activityPersonalSessionMembership')>(),
    useActivityFollowRulesByServerId: () => followRules.current,
}));

afterEach(() => { followRules.current = {}; standardCleanup(); vi.restoreAllMocks(); });
describe('session viewed reminder lifecycle', () => {
    it('clears the due reminder on attended opening or return without a read cursor', async () => {
        const { Platform } = await import('react-native');
        const os = Platform.OS;
        Reflect.set(Platform, 'OS', 'web');
        stubBrowserEventWindowForTests('https://reminder-lifecycle.example/');
        let focused = false;
        vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => focused });
        onTestFinished(() => { Reflect.set(Platform, 'OS', os); vi.unstubAllGlobals(); });
        const profile = await upsertServerProfile({ serverUrl: 'https://reminder-lifecycle.example' });
        await setServerProfileIdentityForUrl(profile.serverUrl, 'srv_lifecycle');
        const address = { serverId: 'srv_lifecycle', sessionId: 'reminded-session' };
        const key = buildSessionOrganizationSessionKey(address.serverId, address.sessionId);
        const store = getStorage();
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: 'token', secret: 'secret' });
        const recordId = store.getState().setSessionAttentionStandingOptimistic(address.serverId, address.sessionId, {
            sessionId: address.sessionId, standing: true, remindAt: 1, updatedAt: 1,
        });
        store.getState().commitSessionOrganizationOptimistic(recordId);
        api.applySessionOrganizationBatch.mockResolvedValue({ results: [{ sessionId: address.sessionId, ok: true,
            result: { standing: { sessionId: address.sessionId, standing: true, updatedAt: 2 } } }] });
        const initialProps: UseSessionViewedLifecycleInput = { address, surfaceFocused: false, visibleReadSeq: null };
        const hook = await renderHook((input: UseSessionViewedLifecycleInput) => useSessionViewedLifecycle(input), { initialProps });
        expect(store.getState().sessionOrganizationAttentionStandingsBySessionKey[key]?.remindAt).toBe(1);
        await hook.rerender({ address, surfaceFocused: true, visibleReadSeq: null });
        expect(store.getState().sessionOrganizationAttentionStandingsBySessionKey[key]?.remindAt).toBe(1);
        expect(api.applySessionOrganizationBatch).not.toHaveBeenCalled();
        await act(async () => {
            focused = true;
            window.dispatchEvent(new Event('focus'));
        });
        await vi.waitFor(() => expect(store.getState().sessionOrganizationAttentionStandingsBySessionKey[key])
            .toEqual({ sessionId: address.sessionId, standing: true, updatedAt: 2 }));
        await hook.unmount();
        expect(api.applySessionOrganizationBatch).toHaveBeenCalledTimes(1);
        expect(api.applySessionOrganizationBatch).toHaveBeenCalledWith(expect.objectContaining({
            request: { sessionIds: [address.sessionId], op: { kind: 'attentionStanding', request: { remindAt: null } } },
        }));
        store.getState().clearSessionOrganizationForServer(address.serverId);
    });

    it('marks an answer viewed that arrives while the Session is open and has no position on the Home', async () => {
        await loadSyncSingletonForTests();
        const { sync } = await import('@/sync/sync');
        const { holdManualUnreadForActivation, getCurrentSessionViewingActivationId } = await import('@/sync/domains/session/readState/sessionManualUnreadHold');
        const viewed = vi.spyOn(sync, 'markSessionViewed').mockResolvedValue(true);
        const address = { serverId: 'srv_lifecycle', sessionId: 'outside-session' };
        const at = (unseenProgress: string | null, surfaceFocused = true): UseSessionViewedLifecycleInput =>
            ({ address, surfaceFocused, visibleReadSeq: 0, unseenProgress });
        const hook = await renderHook((input: UseSessionViewedLifecycleInput) => useSessionViewedLifecycle(input), { initialProps: at(null) });
        await vi.waitFor(() => expect(viewed).toHaveBeenCalledTimes(1));
        await hook.rerender(at('answer-1'));
        await vi.waitFor(() => expect(viewed).toHaveBeenCalledTimes(2));
        await hook.rerender(at(null));
        holdManualUnreadForActivation({ sessionId: address.sessionId, sessionSeq: 0,
            activationId: getCurrentSessionViewingActivationId(address.sessionId) });
        await hook.rerender(at('answer-1'));
        await new Promise(resolve => setTimeout(resolve, 400));
        expect(viewed).toHaveBeenCalledTimes(2);
        await hook.unmount();
    });

    it('keeps a Session marked unread when the Follow rules change, and marks it once when they load late', async () => {
        await loadSyncSingletonForTests();
        const { sync } = await import('@/sync/sync');
        const { holdManualUnreadForActivation, getCurrentSessionViewingActivationId } = await import('@/sync/domains/session/readState/sessionManualUnreadHold');
        const viewed = vi.spyOn(sync, 'markSessionViewed').mockResolvedValue(true);
        const address = { serverId: 'srv_lifecycle', sessionId: 'rule-session' };
        const input: UseSessionViewedLifecycleInput = { address, surfaceFocused: true, visibleReadSeq: 3 };
        const publish = () => { followRules.current = { [address.serverId]: { status: 'ready', serverId: address.serverId, accountId: 'account-a', rules: [] } }; };
        const hook = await renderHook((props: UseSessionViewedLifecycleInput) => useSessionViewedLifecycle(props), { initialProps: input });
        await vi.waitFor(() => expect(viewed).toHaveBeenCalledTimes(1));

        publish();
        await hook.rerender({ ...input });
        await vi.waitFor(() => expect(viewed).toHaveBeenCalledTimes(2));
        expect(viewed).toHaveBeenLastCalledWith(address, { sessionSeq: 3, personalFollowRulesByServerId: followRules.current });

        holdManualUnreadForActivation({ sessionId: address.sessionId, sessionSeq: 3,
            activationId: getCurrentSessionViewingActivationId(address.sessionId) });
        publish();
        await hook.rerender({ ...input });
        await new Promise(resolve => setTimeout(resolve, 400));
        expect(viewed).toHaveBeenCalledTimes(2);
        await hook.unmount();
    });
});
