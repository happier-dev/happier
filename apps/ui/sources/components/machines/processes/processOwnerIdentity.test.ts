import { describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { t } from '@/text';
import type { OwnerRowV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import { processRow } from '@/dev/testkit/fixtures/processesAnswerFixture';
import { describeEndedOwner, describeOwnerFallbackTitle, describeProcessIdentity, describeProcessListIdentity, useProcessOwnerStatus, useProcessOwnerTitles } from './processOwnerIdentity';

function terminalOwner(members: OwnerRowV1['members']): OwnerRowV1 {
  return {
    rowId: 'terminal:t1',
    state: 'running',
    owner: { kind: 'terminal', terminalId: 't1' },
    totals: { memoryBytes: 0, cpuPercent: 0, processCount: members.length },
    members,
  };
}

describe('describeOwnerFallbackTitle', () => {
  it('names a native container by its admitted Compose service, not a fabricated requester', () => {
    expect(describeOwnerFallbackTitle({ ...terminalOwner([]), owner: { kind: 'container', serverId: 'home', machineId: 'machine',
      serviceId: 'production/web', containerId: 'a'.repeat(64), composeProject: 'production', composeService: 'web', environmentId: 'environment' } }))
      .toBe('Service · web');
  });
  it('names a terminal by its shell, and a terminal whose shell is not reported plainly', () => {
    expect(describeOwnerFallbackTitle(terminalOwner([processRow('shell', 'terminal:t1', { name: 'zsh' })])))
      .toBe('Terminal · zsh');
    // No dangling separator ("Terminal · ") when the census carries no root process name.
    expect(describeOwnerFallbackTitle(terminalOwner([]))).toBe('Terminal');
  });
  it('says whose a guest\'s terminal is, also when the Home no longer names the person', () => {
    const guest = (displayName: string) => ({ ...terminalOwner([processRow('shell', 'terminal:t1', { name: 'zsh' })]), requester: { accountId: 'guest', displayName } });
    expect(describeOwnerFallbackTitle(guest('Bea'))).toBe('Terminal · zsh · Bea');
    expect(describeOwnerFallbackTitle(guest(''))).toBe('Terminal · zsh · another person');
  });
});

describe('describeProcessIdentity', () => {
  const row = { role: 'type_checker' as const, name: 'tsgo' };
  it('leaves the program out where the row prints its command beside it, and keeps it where that names another', () => {
    expect(describeProcessIdentity(row)).toBe('tsgo');
    expect(describeProcessIdentity(row, 'tsgo --watch')).toBeNull();
    expect(describeProcessIdentity(row, '/usr/local/bin/tsgo --watch')).toBeNull();
    expect(describeProcessIdentity(row, 'C:\\tools\\tsgo --watch')).toBeNull();
    expect(describeProcessIdentity(row, 'node build.js')).toBe('tsgo');
  });
});

describe('describeProcessListIdentity', () => {
  // Session Resources' list has no command line of its own (lab r3 `tab-live`): the title is what a person recognises,
  // and the line under it says what it is, never repeating a word of the title.
  it('titles a runner by its command and says its role underneath', () => {
    expect(describeProcessListIdentity(processRow('p:1', 'o', { name: 'vitest', role: 'test_runner',
      command: 'vitest run payments --reporter=dot' }))).toEqual({ title: 'vitest run payments --reporter=dot', identity: 'Test runner' });
    expect(describeProcessListIdentity(processRow('p:2', 'o', { name: 'node', command: 'node scripts/seed.js' })))
      .toEqual({ title: 'node scripts/seed.js', identity: null });
  });
  it.each([
    ['/home/mira/.local/share/tools/bin/node scripts/seed.js', 'node scripts/seed.js'],
    ['"C:\\Tools\\node.exe" scripts\\seed.js', '"node.exe" scripts\\seed.js'],
    ['node /srv/app/scripts/seed.js', 'node /srv/app/scripts/seed.js'],
  ])('leaves out the folder a program is installed in: %s', (command, title) => {
    expect(describeProcessListIdentity(processRow('p:7', 'o', { name: 'node', command })).title).toBe(title);
  });
  // What a runtime starts from an installed package is that program to the person who ran it (lab r3 `tab-live`).
  it.each([
    ['test_runner', 'node /home/mira/shop/node_modules/vitest/vitest.mjs run payments', 'vitest run payments'],
    ['type_checker', '/usr/bin/node /home/mira/shop/node_modules/.bin/../typescript/bin/tsc --noEmit --watch', 'tsc --noEmit --watch'],
    ['type_checker', '"C:\\Tools\\node.exe" C:\\shop\\node_modules\\typescript\\bin\\tsc --noEmit', 'tsc --noEmit'],
    [undefined, 'node /home/mira/shop/node_modules/@acme/worker/dist/index.js --once', 'worker/dist/index.js --once'],
    ['test_runner', 'node /srv/app/scripts/test.js', 'node /srv/app/scripts/test.js'],
  ] as const)('names an installed program by itself, not by its folder (%s): %s', (role, command, title) => {
    expect(describeProcessListIdentity(processRow('p:8', 'o', { name: 'node', command, ...(role ? { role } : {}) })).title).toBe(title);
  });
  it('keeps a catalog name as the title with only its role underneath', () => {
    expect(describeProcessListIdentity(processRow('p:3', 'o', { name: 'vite', role: 'dev_server', displayName: 'Vite' })))
      .toEqual({ title: 'Vite', identity: 'Dev server' });
    expect(describeProcessListIdentity(processRow('p:4', 'o', { name: 'typescript-language-server', role: 'language_server',
      command: 'typescript-language-server --stdio' }))).toEqual({ title: 'typescript-language-server', identity: 'Language server' });
  });
  it('tells two node processes apart by their titles', () => {
    const seed = describeProcessListIdentity(processRow('p:5', 'o', { name: 'node', command: 'node scripts/seed.js' }));
    const index = describeProcessListIdentity(processRow('p:6', 'o', { name: 'node', command: 'node scripts/build-index.js' }));
    expect(seed.title).not.toBe(index.title);
  });
});

describe('describeEndedOwner', () => {
  it('names a left-behind owner by what it was, not always as a session', () => {
    expect(describeEndedOwner({ kind: 'session', sessionId: 's1' })).toBe('A session that ended');
    expect(describeEndedOwner({ kind: 'terminal', terminalId: 't1' })).toBe('A terminal that closed');
    expect(describeEndedOwner({ kind: 'service', serviceId: 'web' })).toBe('A service that stopped');
    expect(describeEndedOwner({ kind: 'run', runId: 'r1' })).toBe('A run that ended');
    expect(describeEndedOwner({ kind: 'browser_sidecar' })).toBe('A browser sidecar that closed');
    expect(describeEndedOwner({ kind: 'workspace_sync' })).toBe('A workspace sync that stopped');
    expect(describeEndedOwner({ kind: 'happier' })).toBe('A Happier helper that stopped');
  });
});

describe('useProcessOwnerStatus', () => {
  it.each([['a question', 'AskUserQuestion', 'user_action'], ['a permission', 'Bash', 'permission']] as const)('says a session waiting with %s needs you, in one word', async (_name, tool, kind) => {
    const previous = storage.getState();
    const serverId = 'process-status-home';
    const now = Date.now();
    const session = createSessionFixture({ id: 'waiting', serverId, active: true, presence: 'online', activeAt: now,
      agentState: { controlledByUser: false, requests: { ask: { tool, kind, arguments: {}, createdAt: now } }, completedRequests: null } });
    storage.setState({ sessions: { [session.id]: session } });
    const hook = await renderHook(() => useProcessOwnerStatus({ kind: 'session', sessionId: session.id }, serverId));
    try {
      expect(hook.getCurrent()).toMatchObject({ text: t('inbox.needsYou'), needsYou: true });
      expect(hook.getCurrent()?.color).toBeTruthy();
    } finally {
      await hook.unmount();
      storage.setState(previous, true);
    }
  });
});

describe('process owner recording privacy', () => {
  it('conceals an incidental Session title while keeping its owner row and restores it after sharing', async () => {
    const previous = storage.getState();
    const serverId = 'process-privacy-home';
    const row = createSessionListRenderableSessionFixture({ id: 'private-process', metadata: {
      name: 'Private process project', path: '/private-process', host: 'host', machineId: 'machine',
    } });
    storage.setState({ sessionListRowsByServerId: { [serverId]: { [row.id]: row } } });
    storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } });
    storage.getState().setSessionTagAssignmentsOptimistic(serverId, row.id, ['private']);
    const owners: OwnerRowV1[] = [{ ...terminalOwner([]), rowId: 'session:private-process',
      owner: { kind: 'session', sessionId: row.id } }];
    const hook = await renderHook(() => useProcessOwnerTitles(owners, serverId));
    try {
      expect(hook.getCurrent().get(owners[0]!.rowId)).toBe('Private process project');
      await act(async () => { setScreenSharingPrivacyActive(true); });
      expect(hook.getCurrent().get(owners[0]!.rowId)).toBe(t('machineProcesses.owners.session'));
      await act(async () => { setScreenSharingPrivacyActive(false); });
      expect(hook.getCurrent().get(owners[0]!.rowId)).toBe('Private process project');
    } finally {
      setScreenSharingPrivacyActive(false);
      await hook.unmount();
      storage.setState(previous, true);
    }
  });
});
