import { describe, expect, it } from 'vitest';
import { MachineProcessesScopedDetailV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { resolveSessionResourcesBodyState, resourcesMessageStartsSession } from './SessionResourcesView';

const facts = { kind: 'detail', sessionId: 's1', platform: 'darwin', evidenceModel: 'tree_and_marker' } as const;
const empty = MachineProcessesScopedDetailV1Schema.parse({ ...facts, state: 'empty' });
const linkedOnly = MachineProcessesScopedDetailV1Schema.parse({ ...facts, state: 'live', observedAtMs: 1, total: { state: 'empty' },
  associatedOwners: [{ rowId: 'terminal:t1', owner: { kind: 'terminal', terminalId: 't1', sessionId: 's1' }, state: 'running',
    members: [], total: { state: 'empty' } }] });

describe('resourcesMessageStartsSession', () => {
  const ended = (metadata: Record<string, unknown>) => createSessionFixture({ access: createSessionAccessFixture('owner'), active: false,
    metadata: { machineId: 'machine', path: '/project', host: 'host', homeDir: '/home', ...metadata } });
  it('is true only for an ended Session that a message can resume', () => {
    expect(resourcesMessageStartsSession(ended({ flavor: 'codex', codexSessionId: 'conversation' }), 'home', 'online_only')).toBe(true);
    expect(resourcesMessageStartsSession(ended({}), 'home', 'online_only')).toBe(false);
    expect(resourcesMessageStartsSession(ended({ flavor: 'codex', codexSessionId: 'conversation' }), 'home', 'manual')).toBe(false);
  });
});

// The daemon's answered empty is a fact (lab r3 `tab-empty`), never the loading state a read on its way draws.
describe('resolveSessionResourcesBodyState', () => {
  it('draws an answered empty as empty, apart from loading', () => {
    expect(resolveSessionResourcesBodyState(empty, 'live', undefined)).toBe('empty');
    expect(resolveSessionResourcesBodyState(null, 'live', undefined)).toBe('loading');
  });
  it('keeps linked work in view when the Session itself runs nothing', () => {
    expect(resolveSessionResourcesBodyState(linkedOnly, 'live', undefined)).toBe('answer');
  });
  it('does not claim nothing is running once the Machine stopped answering', () => {
    expect(resolveSessionResourcesBodyState(empty, 'stale', undefined)).toBe('unavailable');
    expect(resolveSessionResourcesBodyState(empty, 'reconnecting', undefined)).toBe('empty');
  });
  it('shows the cause, never loading, when the first read cannot run', () => {
    expect(resolveSessionResourcesBodyState(null, 'stale', undefined)).toBe('unavailable');
  });
  it('lets a refusal or an offline Machine with nothing held say its cause', () => {
    expect(resolveSessionResourcesBodyState(empty, 'refused', undefined)).toBe('unavailable');
    expect(resolveSessionResourcesBodyState(null, 'offline', undefined)).toBe('unavailable');
  });
});
