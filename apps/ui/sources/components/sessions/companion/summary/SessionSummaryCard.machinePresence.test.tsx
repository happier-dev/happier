import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it } from 'vitest';
import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { recordMachineRequestSucceeded, recordMachineRequestFailed, clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { projectUiSessionAwareness } = await import('@/sync/domains/session/awareness/sessionAwareness');
const { projectSessionSummaryCard } = await import('./sessionSummaryProjection');
const { storage } = await import('@/sync/domains/state/storage');
const { SessionSummaryCard } = await import('./SessionSummaryCard');
const { t } = await import('@/text');
const { getMachineSentenceName } = await import('@/utils/sessions/machineDisplayNames');
afterEach(async () => { clearMachineRequestReachabilityForTest(); standardCleanup(); await home.reset(); });

it('keeps Session freshness separate from machine reachability and reacts to the canonical request verdict', async () => {
    const serverId = await home.addHome({ name: 'Home A', serverUrl: 'https://summary-presence.test', accountId: 'account-a' });
    const machine = createMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now() });
    const base = createSessionFixture();
    const session = createSessionFixture({ id: 'session-a', serverId, active: false, activeAt: 1, presence: 1,
        metadata: { ...base.metadata!, machineId: machine.id, path: '/repo', host: 'Build computer' } });
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
    storage.getState().applySessions([session]);
    const model = projectSessionSummaryCard({ awareness: projectUiSessionAwareness(session, Date.now()),
        agentLabel: null, activity: null, openApprovalCount: 0, scm: null, usage: null });
    expect(model.stale).toBe(true);
    expect(model.status?.state).toBe('disconnected');
    const render = () => <SessionSummaryCard model={model} session={session} serverId={serverId}
        density="compact" machineName="Build computer" />;
    const screen = await renderScreen(render());
    expect(screen.getTextContent()).not.toContain(t('sessionCompanion.freshness.machineOffline', { machine: 'Build computer' }));
    expect(screen.getTextContent()).toContain(t('sessionCompanion.freshness.sessionDisconnected'));
    await act(async () => { recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: machine.id }); });
    expect(screen.getTextContent()).toContain(t('sessionCompanion.freshness.machineOffline', { machine: 'Build computer' }));
    await act(async () => { recordMachineRequestSucceeded({ serverId, accountId: 'account-a', machineId: machine.id }); });
    expect(screen.getTextContent()).not.toContain(t('sessionCompanion.freshness.machineOffline', { machine: 'Build computer' }));
    expect(screen.getTextContent()).toContain(t('sessionCompanion.freshness.sessionDisconnected'));
});

it('says nothing about freshness for a reachable, connected Session that is only behind on its reports', async () => {
    const serverId = await home.addHome({ name: 'Home A', serverUrl: 'https://summary-online.test', accountId: 'account-a' });
    const machine = createMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now() });
    const base = createSessionFixture();
    const session = createSessionFixture({ id: 'session-a', serverId, active: true, activeAt: Date.now(), presence: 'online',
        metadata: { ...base.metadata!, machineId: machine.id, path: '/repo', host: 'Build computer' } });
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
    storage.getState().applySessions([session]);
    const model = projectSessionSummaryCard({ awareness: { ...projectUiSessionAwareness(session, Date.now()), freshness: 'stale' },
        agentLabel: null, activity: null, openApprovalCount: 0, scm: null, usage: null });
    expect(model.stale).toBe(true);
    expect(['disconnected', 'recoverable_unservable']).not.toContain(model.status?.state);
    const screen = await renderScreen(<SessionSummaryCard model={model} session={session} serverId={serverId}
        density="compact" machineName="Build computer" />);
    expect(screen.getTextContent()).not.toContain(t('sessionCompanion.freshness.waitingForUpdates'));
    expect(screen.getTextContent()).not.toContain(t('common.retry'));
    // The moment the Machine is away, the same Session says so once, with its Retry.
    await act(async () => { recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: machine.id }); });
    expect(screen.getTextContent()).toContain(t('sessionCompanion.freshness.machineOffline', { machine: 'Build computer' }));
    expect(screen.getTextContent()).toContain(t('common.retry'));
});

it('says that a sleeping Machine sleeps and offers the way to start it', async () => {
    const serverId = await home.addHome({ name: 'Home A', serverUrl: 'https://summary-asleep.test', accountId: 'account-a' });
    const machine = createMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
        managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } });
    const base = createSessionFixture();
    const session = createSessionFixture({ id: 'session-a', serverId, active: false, activeAt: 1, presence: 1,
        metadata: { ...base.metadata!, machineId: machine.id, path: '/repo', host: 'Build computer' } });
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
    storage.getState().applySessions([session]);
    const model = projectSessionSummaryCard({ awareness: projectUiSessionAwareness(session, Date.now()),
        agentLabel: null, activity: null, openApprovalCount: 0, scm: null, usage: null });
    const screen = await renderScreen(<SessionSummaryCard model={model} session={session} serverId={serverId}
        density="compact" machineName="Build computer" />);
    await act(async () => { recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: machine.id }); });
    expect(screen.getTextContent()).toContain(t('managedPower.asleep'));
    expect(screen.getTextContent()).not.toContain(t('sessionCompanion.freshness.machineOffline', { machine: 'Build computer' }));
    // Nothing here says this person may start it, so the way on is the computer's page.
    expect(screen.getTextContent()).toContain(t('runs.openMachine'));
    expect(screen.getTextContent()).not.toContain(t('common.retry'));
    // While it starts, that sentence names it already.
    await act(async () => { storage.getState().applyMachines([{ ...machine, managedInputRuntime: { nativeReady: false, wakeState: null, state: 'starting' } }],
        false, { sourceServerId: serverId }); });
    const starting = t('managedWake.starting', { machine: getMachineSentenceName(machine) });
    expect(screen.getTextContent()).toContain(starting);
    expect(screen.getTextContent()).not.toContain(` · ${starting}`);
});
