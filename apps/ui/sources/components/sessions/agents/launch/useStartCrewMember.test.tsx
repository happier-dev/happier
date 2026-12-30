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

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

import { useStartCrewMember } from './useStartCrewMember';

const purpose = { consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, purpose: 'gemini' };
const withdrawn = { ok: false, errorCode: 'resource_unavailable', error: 'resource_unavailable', effectAttempted: false,
    details: { code: 'resource_unavailable', purpose, recovery: 'use_own_account_for_start' } };
const started = { ok: true, result: { type: 'success', disposition: 'created', sessionId: 'row-session',
    executionTarget: { serverId: 'home', machineId: 'machine' }, organizationPlacement: { sectionId: null, tagIds: [] },
    initialInput: { status: 'notRequested' } } };

type Machine = ReturnType<typeof createMachineFixture>;
function showMachine(machine: Partial<Machine>) {
    const shown = createMachineFixture({ id: 'machine', ...machine });
    publishMachineActivityForTest([shown]);
    const lead = (id: string) => createSessionFixture({ id, serverId: 'home', active: shown.active,
        metadata: { path: '/work', host: 'machine', machineId: 'machine' } });
    storage.setState({ sessions: { lead: lead('lead'), other: lead('other') },
        machines: { machine: shown }, machineListByServerId: { home: [shown] } });
}
/** Its host stopped; `wakeState` is null when "Start it for new messages" is off. */
const asleep = (wakeState: 'asleep' | null): Partial<Machine> => ({ active: false, activeAt: 1, presenceProtocolVersion: 1,
    managedInputRuntime: { nativeReady: false, wakeState, state: 'asleep', newSessionWake: { kind: 'available' } } });

const initialState = storage.getState();
beforeEach(() => { for (const seam of Object.values(seams)) seam.mockReset(); showMachine({ active: true, activeAt: Date.now() }); });
afterEach(() => storage.setState(initialState, true));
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

it('asks a start with a lost answer again on the account the person chose for it', async () => {
    seams.execute.mockResolvedValueOnce(withdrawn).mockRejectedValueOnce(new Error('connection lost')).mockResolvedValueOnce(started);
    seams.confirm.mockResolvedValueOnce(true);
    const hook = await renderHook(() => useStartCrewMember('lead', 'home'));
    hook.getCurrent()!('review');
    await vi.waitFor(() => expect(seams.alert).toHaveBeenCalledOnce());
    hook.getCurrent()!('review');
    await vi.waitFor(() => expect(seams.push).toHaveBeenCalledOnce());
    const [, lost, again] = seams.execute.mock.calls.map(call => call[1]);
    expect(again).toMatchObject({ creationKey: lost.creationKey, useOwnAccountForPurpose: purpose });
    expect(seams.confirm).toHaveBeenCalledOnce();
});

it('replays an uncertain Crew start only for the Session that requested it', async () => {
    seams.execute.mockResolvedValueOnce(withdrawn).mockRejectedValueOnce(new Error('connection lost'))
        .mockResolvedValueOnce(started).mockResolvedValueOnce(started);
    seams.confirm.mockResolvedValueOnce(true);
    const hook = await renderHook((sessionId: string) => useStartCrewMember(sessionId, 'home'), { initialProps: 'lead' });
    hook.getCurrent()!('review');
    await vi.waitFor(() => expect(seams.alert).toHaveBeenCalledOnce());

    await hook.rerender('other');
    hook.getCurrent()!('review');
    await vi.waitFor(() => expect(seams.push).toHaveBeenCalledTimes(1));
    await hook.rerender('lead');
    hook.getCurrent()!('review');
    await vi.waitFor(() => expect(seams.push).toHaveBeenCalledTimes(2));

    const [, lost, other, replay] = seams.execute.mock.calls.map(call => call[1]);
    expect(other).toMatchObject({ manager: { sessionId: 'other' } });
    expect(other).not.toHaveProperty('useOwnAccountForPurpose');
    expect(other.creationKey).not.toBe(lost.creationKey);
    expect(replay).toMatchObject({ manager: { sessionId: 'lead' }, creationKey: lost.creationKey, useOwnAccountForPurpose: purpose });
});

it('names the row when the person has no account of their own for it', async () => {
    seams.execute.mockResolvedValueOnce(withdrawn).mockResolvedValueOnce({ ok: false, errorCode: 'connected_services_default_unavailable',
        error: 'connected_services_default_unavailable', effectAttempted: false });
    seams.confirm.mockResolvedValueOnce(true);
    const onAccountMissing = vi.fn();
    const hook = await renderHook(() => useStartCrewMember('lead', 'home', onAccountMissing));
    hook.getCurrent()!('review');
    await vi.waitFor(() => expect(onAccountMissing).toHaveBeenCalledExactlyOnceWith('review', purpose));
    expect(seams.alert).not.toHaveBeenCalled();
});

it('starts nothing when the person keeps the saved account', async () => {
    seams.execute.mockResolvedValueOnce(withdrawn);
    seams.confirm.mockResolvedValueOnce(false);
    expect(await startRow()).toHaveLength(1);
    expect(seams.push).not.toHaveBeenCalled();
});

it.each([
    { computer: 'sleeps and may be woken', wakeState: 'asleep' as const, starts: true },
    { computer: 'sleeps and new messages may not wake it', wakeState: null, starts: false },
])('offers a row\'s Start only for a computer the start can reach: it $computer', async ({ wakeState, starts }) => {
    showMachine(asleep(wakeState));
    if (!starts) {
        const hook = await renderHook(() => useStartCrewMember('lead', 'home'));
        expect(hook.getCurrent()).toBeNull();
        return;
    }
    seams.execute.mockResolvedValueOnce(started);
    const [input] = await startRow();
    expect(input).toMatchObject({ crewRowId: 'review', manager: { sessionId: 'lead' } });
    expect(input).not.toHaveProperty('executionTarget');
    expect(input).not.toHaveProperty('directory');
});

it.each(['refused by its computer', 'refused as an Action'])('says first which setting is missing when a row is %s', async way => {
    const missing = { type: 'error', code: 'spawn_failed', retryable: false, providerError: { v: 1, code: 'provider_secret_missing',
        retryable: false, action: 'add_secret', sourceProfileId: 'preset', savedSecretReason: 'reference_missing',
        missingPresetSecret: { presetName: 'Payments', requirementName: 'PAYMENTS_TOKEN' } } };
    seams.execute.mockResolvedValueOnce(way === 'refused by its computer' ? { ok: true, result: missing }
        : { ok: false, errorCode: 'provider_secret_missing', error: 'provider_secret_missing', effectAttempted: false, details: missing });
    await startRow();
    const [title, reason, buttons] = seams.alert.mock.calls[0]!;
    expect(title).toBe(t('session.startFailure.title'));
    expect(reason).toBe(t('newSession.startPresetSecretMissing', { presetName: 'Payments', requirementName: 'PAYMENTS_TOKEN' }));
    // The request reference stands behind Technical details, not in the sentence.
    expect(buttons.map((button: { text: string }) => button.text)).toContain(t('approvals.technicalDetails'));
});
