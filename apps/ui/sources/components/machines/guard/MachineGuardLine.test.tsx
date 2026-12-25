import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineGuardViewFixture } from '@/sync/domains/machines/guard/guardViewFixtures';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';

installDisconnectedServerSocketBoundary();
const network = vi.hoisted(() => ({ rpc: vi.fn() }));
// Replace the Machine transport only; the watched Guard store and line run for real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: network.rpc }));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { machineGuardStore } = await import('@/sync/domains/machines/guard/machineGuardStore');
const { storage } = await import('@/sync/domains/state/storageStore');
const { MachineGuardLine } = await import('./MachineGuardLine');
const { describeGuardActivityRow } = await import('./activity/guardActivityPresentation');
const { describeMemoryGuardRow, resolveMemoryGuardRowState } = await import('./guardPresentation');
const before = storage.getState();
beforeEach(async () => { await home.reset(); machineGuardStore.reset(); network.rpc.mockReset(); });
afterEach(async () => { standardCleanup(); machineGuardStore.reset(); storage.setState(before); await home.reset(); });

async function mountLine() {
    const serverId = await home.addHome({ name: 'Guard line', serverUrl: 'https://guard-line.test',
        serverIdentityId: 'srv_guard_line', accountId: 'owner', currentAccount: true });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({
        id: 'machine', activeAt: Date.now(), storageMode: 'plain', isShared: false,
        metadata: { host: 'Guard machine', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { memoryGuard: { enabled: true } } }) },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
    })]);
    const replies: Array<ReturnType<typeof createDeferred<unknown>>> = [];
    network.rpc.mockImplementation(async ({ method }: { method: string }) => {
        if (method !== RPC_METHODS.DAEMON_GUARD_WATCH) throw new Error(`unexpected ${method}`);
        const reply = createDeferred<unknown>(); replies.push(reply); return reply.promise;
    });
    const screen = await renderScreen(<MachineGuardLine serverId={serverId} machineId="machine" onOpenGuard={() => {}} />);
    return { screen, replies };
}

it('reads operational rules and details from the shared Guard watch, keeping an unanswered view unknown', async () => {
    const { screen, replies } = await mountLine();
    expect(screen.getTextContent()).not.toContain(t('machineGuard.lineOn'));
    expect(screen.findByTestId('machine-processes-guard-open')).not.toBeNull();
    await act(async () => { await vi.waitFor(() => expect(replies).toHaveLength(1)); });
    const base = createMachineGuardViewFixture();
    const view = createMachineGuardViewFixture({ policy: { ...base.policy, memoryGuard: { ...base.policy.memoryGuard, enabled: true } } });
    await act(async () => { replies[0]!.resolve({ changed: true, since: 1, view }); });
    const expected = describeMemoryGuardRow(resolveMemoryGuardRowState(view.policy, view.state, Date.now()), view.policy, t('machine.thisMachineInSentence'));
    await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(expected)); });
    // Guard is the subject: the line says it is on before what the memory rule does.
    expect(screen.getTextContent()).toContain(`${t('machineGuard.lineOn')} ${expected}`);
    await act(async () => { await vi.waitFor(() => expect(replies).toHaveLength(2)); });
    const receipt = { v: 1, id: 'stop', at: Date.now(), kind: 'closed_browser', rule: 'memory_guard', outcome: 'done',
        freedBytes: 2 * 1024 ** 3, attribution: { kind: 'unknown' } } as const;
    await act(async () => { replies[1]!.resolve({ changed: true, since: 2, view: { ...view, recentActivity: [receipt] } }); });
    const described = describeGuardActivityRow(receipt);
    await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(described.title)); });
    expect(screen.getTextContent()).toContain(described.figure);
    await screen.unmount();
});

it('speaks of the machine whose page this is as "this machine" in German', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    try {
        const { screen, replies } = await mountLine();
        await act(async () => { await vi.waitFor(() => expect(replies).toHaveLength(1)); });
        const base = createMachineGuardViewFixture();
        const view = createMachineGuardViewFixture({ state: { ...base.state, capabilities: { ...base.state.capabilities,
            memoryPressure: { status: 'unavailable', reason: 'no_pressure_signal' } } } });
        await act(async () => { replies[0]!.resolve({ changed: true, since: 1, view }); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('Dieser Rechner meldet keinen Speicherdruck')); });
        await screen.unmount();
    } finally { setPreferredLanguageFromSettings('en'); }
});

it('says "Guard is off." with Guard as the subject, never a bare "Off."', async () => {
    const { screen, replies } = await mountLine();
    await act(async () => { await vi.waitFor(() => expect(replies).toHaveLength(1)); });
    const base = createMachineGuardViewFixture();
    // Guard is off only when every rule is off (isMachineGuardOn).
    const view = createMachineGuardViewFixture({ policy: { ...base.policy,
        memoryGuard: { ...base.policy.memoryGuard, enabled: false }, idleSessions: { ...base.policy.idleSessions, enabled: false },
        idleTerminals: { ...base.policy.idleTerminals, enabled: false }, leftBehind: { ...base.policy.leftBehind, mode: 'off' } } });
    await act(async () => { replies[0]!.resolve({ changed: true, since: 1, view }); });
    await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineGuard.lineOff'))); });
    expect(screen.getTextContent()).toContain(`${t('machineGuard.lineOff')} ${t('machineGuard.lineOffDetail')}`);
    expect(screen.getTextContent()).not.toContain(t('machineGuard.memory.off'));
    await screen.unmount();
});

it('says "Guard is on." from the one Guard owner while only its memory step is off, and names the memory step', async () => {
    // Overview and Settings read isMachineGuardOn (any rule on); the Processes line must agree with them (R4-7).
    const { isMachineGuardOn } = await import('@/sync/domains/machines/guard/useMachineGuardView');
    const { screen, replies } = await mountLine();
    await act(async () => { await vi.waitFor(() => expect(replies).toHaveLength(1)); });
    const base = createMachineGuardViewFixture();
    const view = createMachineGuardViewFixture({ policy: { ...base.policy,
        memoryGuard: { ...base.policy.memoryGuard, enabled: false }, idleSessions: { ...base.policy.idleSessions, enabled: true } } });
    expect(isMachineGuardOn(view.policy)).toBe(true);
    await act(async () => { replies[0]!.resolve({ changed: true, since: 1, view }); });
    await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineGuard.lineOffDetail'))); });
    expect(screen.getTextContent()).toContain(`${t('machineGuard.lineOn')} ${t('machineGuard.lineOffDetail')}`);
    expect(screen.getTextContent()).not.toContain(t('machineGuard.lineOff'));
    await screen.unmount();
});
