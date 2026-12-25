import { describe, expect, it } from 'vitest';
import { renderHook } from '@/dev/testkit';
import { openHomeProvidedComputer } from '@/dev/testkit/fixtures/homeProvidedComputerFixture';
import { isManagedHomeOwnedControlV1, ManagedMachineFullV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { useMachineRecovery } from './useMachineRecovery';

const machine = ManagedMachineFullV1Schema.parse({ id: 'managed', homeId: 'home', custodianAccountId: 'owner',
    launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Guest', choices: {} },
    allocation: 'bound', creationState: 'active', resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: {} },
    desired: 'start', desiredWhen: 'now', intentRevision: 7, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });

// Protocol's installed host adapters are the process boundary. Keep selection,
// schemas, Action policy and dispatch real beneath the hook.
function host() {
    const effects: string[] = [];
    const executor = createActionExecutor({
        managedMachineAction: async ({ actionId, input }) => {
            effects.push(actionId);
            expect(input).toMatchObject({ homeId: 'home', managedId: 'managed', expectedIntentRevision: 7 });
            return { managedId: 'managed' };
        },
    } as ActionExecutorDeps);
    return { effects, execute: (actionId: Parameters<typeof executor.execute>[0], input: unknown) => executor.execute(actionId, input,
        { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId } }) };
}

describe('Machine recovery hook', () => {
    it.each([
        { kind: 'retryInstallation', managed: machine, online: false, guestPayloadStale: false },
        { kind: 'update', managed: { ...machine, enrolledMachineId: 'guest' }, online: true, guestPayloadStale: true },
        { kind: 'restartDaemon', managed: { ...machine, enrolledMachineId: 'guest', observation: {
            observedAt: 1, availability: 'present' as const, power: 'running' as const, storage: 'retained' as const } }, online: false, guestPayloadStale: false },
    ])('selects and dispatches $kind through the Home installer Action', async ({ kind, ...facts }) => {
        const boundary = host();
        const hook = await renderHook(() => useMachineRecovery({ ...facts, execute: boundary.execute }));
        const recovery = hook.getCurrent();
        expect(recovery.kind).toBe(kind);
        if (recovery.kind === 'unavailable') throw new Error(recovery.reason);
        expect(recovery.actionId).toBe('machines.managed.bootstrap.retry');
        expect(await recovery.run()).toMatchObject({ ok: true });
        expect(boundary.effects).toEqual(['machines.managed.bootstrap.retry']);
        await hook.unmount();
    });

    it('restarts Happier on a computer the Home runs through the Home, which this device never prepared', async () => {
        const computer = await openHomeProvidedComputer();
        const sent: unknown[] = [];
        const executor = createActionExecutor({ managedMachineAction: async request => {
            sent.push({ actionId: request.actionId, input: request.input });
            return { kind: 'accepted', managedId: computer.id, intentRevision: 2 };
        } } as ActionExecutorDeps);
        const hook = await renderHook(() => useMachineRecovery({ managed: computer, online: false,
            execute: (actionId, input) => executor.execute(actionId, input, { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId } }) }));
        const recovery = hook.getCurrent();
        if (recovery.kind !== 'restartDaemon') throw new Error(JSON.stringify(recovery));
        expect(await recovery.run()).toMatchObject({ ok: true });
        expect(sent).toMatchObject([{ actionId: 'machines.managed.power.set', input: { homeId: 'home', managedId: 'cloud', intent: 'start', when: 'now' } }]);
        expect(isManagedHomeOwnedControlV1(computer as ManagedMachineV1, recovery.actionId, recovery.input)).toBe(true);
        await hook.unmount();
    });

    it('offers no Restart on a computer paid through the Broker, which only turns it on and off', async () => {
        const { homePower: _home, ...computer } = await openHomeProvidedComputer();
        const managed = { ...computer, homeStop: true, resource: machine.resource } as typeof machine;
        const hook = await renderHook(() => useMachineRecovery({ managed, online: false, execute: host().execute }));
        expect(hook.getCurrent()).toEqual({ kind: 'unavailable', reason: 'recoveryUnavailable' });
        await hook.unmount();
    });

    it('offers no restart of Happier on a computer of an encrypted Account: the Home may turn it on and off, not work inside it', async () => {
        const computer = await openHomeProvidedComputer();
        const managed = { ...computer, preset: { ...computer.preset!, contentEncryptionMode: 'e2ee' as const } };
        const hook = await renderHook(() => useMachineRecovery({ managed, online: false, execute: host().execute }));
        expect(hook.getCurrent()).toEqual({ kind: 'unavailable', reason: 'recoveryUnavailable' });
        await hook.unmount();
    });

    it.each([
        { managed: null, online: false, reason: 'notManaged' },
        { managed: { ...machine, enrolledMachineId: 'guest' }, online: true, reason: 'recoveryUnavailable' },
        { managed: { ...machine, enrolledMachineId: 'guest' }, online: null, reason: 'recoveryUnavailable' },
        { managed: { ...machine, desired: 'delete' as const }, online: false, reason: 'recoveryUnavailable' },
        { managed: { ...machine, enrolledMachineId: 'guest', desired: 'stop' as const, submittedNativeEffect: { intentRevision: 7, requestId: 'stop', intent: 'stop' as const },
            observation: { observedAt: 1, availability: 'present' as const, power: 'running' as const } },
            online: false, reason: 'recoveryUnavailable' },
        { managed: { ...machine, enrolledMachineId: 'guest', observation: { observedAt: 1,
            availability: 'present' as const, power: 'stopped' as const } }, online: false, reason: 'recoveryUnavailable' },
    ])('refuses $reason without dispatch', async ({ reason, ...facts }) => {
        const boundary = host();
        const hook = await renderHook(() => useMachineRecovery({ ...facts, execute: boundary.execute }));
        expect(hook.getCurrent()).toEqual({ kind: 'unavailable', reason });
        expect(boundary.effects).toEqual([]);
        await hook.unmount();
    });
});
