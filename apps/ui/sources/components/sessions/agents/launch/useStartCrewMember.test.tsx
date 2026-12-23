import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';

const seams = vi.hoisted(() => ({ execute: vi.fn(), push: vi.fn(), confirm: vi.fn(), alert: vi.fn() }));
const scope = { serverId: 'home', accountId: 'member' };

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({ useRouter: () => ({ push: seams.push }) }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: seams.confirm, alert: seams.alert },
}).module);
// The Home and the Session's Machine are the boundaries; the start itself stays real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => seams.execute,
}));
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBinding: () => ({ binding: { scope, isCurrent: () => true }, resolution: { kind: 'ready' } }),
}));
vi.mock('@/components/sessions/model/useSessionMachineTarget', () => ({
    useSessionMachineTarget: () => ({ machineId: 'machine', basePath: '/work' }),
}));

import { useStartCrewMember } from './useStartCrewMember';

const purpose = { consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, purpose: 'gemini' };
const withdrawn = { ok: false, errorCode: 'resource_unavailable', error: 'resource_unavailable', effectAttempted: false,
    details: { code: 'resource_unavailable', purpose, recovery: 'use_own_account_for_start' } };
const started = { ok: true, result: { type: 'success', disposition: 'created', sessionId: 'row-session',
    executionTarget: { serverId: 'home', machineId: 'machine' }, organizationPlacement: { sectionId: null, tagIds: [] },
    initialInput: { status: 'notRequested' } } };

beforeEach(() => { for (const seam of Object.values(seams)) seam.mockReset(); });
afterEach(standardCleanup);

async function startRow() {
    const hook = await renderHook(() => useStartCrewMember('lead', 'home'));
    hook.getCurrent()!('review');
    await vi.waitFor(() => expect(seams.push.mock.calls.length + seams.alert.mock.calls.length + seams.confirm.mock.calls.length).toBeGreaterThan(0));
    await flushHookEffects();
    return seams.execute.mock.calls.map(call => call[1]);
}

it('starts a Crew row on the person\'s own account after its Team account was withdrawn', async () => {
    seams.execute.mockResolvedValueOnce(withdrawn).mockResolvedValueOnce(started);
    seams.confirm.mockResolvedValueOnce(true);
    const [first, second] = await startRow();
    expect(first).toMatchObject({ crewRowId: 'review' });
    expect(first).not.toHaveProperty('useOwnAccountForPurpose');
    expect(second).toMatchObject({ crewRowId: 'review', useOwnAccountForPurpose: purpose });
    // Another account is another start, never a replay of the refused one.
    expect(second.creationKey).not.toBe(first.creationKey);
    await vi.waitFor(() => expect(seams.push).toHaveBeenCalledOnce());
});

it('starts nothing when the person keeps the saved account', async () => {
    seams.execute.mockResolvedValueOnce(withdrawn);
    seams.confirm.mockResolvedValueOnce(false);
    expect(await startRow()).toHaveLength(1);
    expect(seams.push).not.toHaveBeenCalled();
});
