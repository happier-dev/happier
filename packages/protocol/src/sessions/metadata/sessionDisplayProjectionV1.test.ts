import { describe, expect, it } from 'vitest';

import { buildSessionStopHoldV1 } from './sessionExplicitStopV1.js';
import { createSessionOwnerMetadataV1, SessionOwnerMetadataV1Schema, SessionSharedMetadataV1Schema } from './sessionMetadataSchemasV1.js';
import {
  projectSessionDisplayV1,
  SessionDisplayProjectionV1Schema,
  SessionSharedDisplayV1Schema,
  validateSessionDisplayProjectionV1,
} from './sessionDisplayProjectionV1.js';
import { readSessionAuthoredDisplayV1, writeSessionAgentStatusV1 } from './sessionDisplaySchemasV1.js';

describe('Session semantic display', () => {
  it.each([
    ['voice_conversation', true, 'voice_custody'],
    ['voice_carrier', true, 'voice_custody'],
    ['voice_conversation_retired', true, 'voice_custody'],
    ['other-hidden-service', true, undefined],
    ['voice_conversation', false, undefined],
  ])('projects exact Voice custody for key %s hidden %s', (key, hidden, kind) => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
      system: { systemSessionV1: { v: 1, key, hidden } } });
    const display = projectSessionDisplayV1({ sharedMetadata: { v: 1 }, ownerMetadata });
    expect(display.owner).toHaveProperty('hiddenSystemSession', hidden);
    expect(Reflect.get(display.owner!, 'systemSessionKind')).toBe(kind);
    expect(display.shared).not.toHaveProperty('systemSessionKind');
    expect(display.owner).not.toHaveProperty('systemSessionV1');
  });

  it('keeps only the time of a person’s Stop in the owner display', () => {
    const hold = buildSessionStopHoldV1({ rawSession: { id: 'helper' }, executionAuthority: 'present_user',
      stopIntent: 'explicit_stop', requestId: 'private-stop', requestedAtMs: 42 });
    if (hold.kind !== 'hold') throw new Error('Expected the person’s Stop to hold');
    const display = (metadata: Parameters<typeof createSessionOwnerMetadataV1>[0]['metadata']) => {
      const owner = createSessionOwnerMetadataV1({ metadata });
      if (!owner.ok) throw new Error('Expected valid owner metadata');
      return projectSessionDisplayV1({ sharedMetadata: { v: 1 }, ownerMetadata: owner.ownerMetadata });
    };
    expect(display({ sessionExplicitStopV1: hold.stop })).toEqual({ shared: { v: 1 }, owner: { v: 1, personExplicitStopAtMs: 42 } });
    expect(display({ sessionExplicitStopV1: { ...hold.stop, managerSessionId: 'lead' } })).toEqual({ shared: { v: 1 }, owner: { v: 1 } });
    expect(display({})).toEqual({ shared: { v: 1 }, owner: { v: 1 } });
  });

  it('projects the same admitted tuple into disjoint shared and compact owner facts', () => {
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1,
      summary: { text: 'Shared title', updatedAt: 1 }, agentPresentation: { agentId: 'codex' }, bot: { kind: 'bot' },
      publicAgentState: { completedRequests: { privateRequest: { tool: 'Bash', createdAt: 1, completedAt: 2, status: 'approved' } } },
    });
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
      workspace: { name: 'Private title', path: '/private/repo', host: 'private-host', machineId: 'machine',
        homeDir: '/private', projectId: 'project', workspaceId: 'workspace', branch: 'feature' },
      runtime: { lifecycleState: 'stopped', tools: ['private tool'],
        terminal: { mode: 'tmux', tmux: { target: 'private-target' },
          controlServiceabilityV1: { v: 1, state: 'recoverable_unservable', observedAt: 10, reason: 'stopped' } },
        sessionUsageLimitRecoveryV1: { v: 1, status: 'waiting', issueFingerprint: 'issue', armedAtMs: 2,
          resetAtMs: 20, nextCheckAtMs: 20, attemptCount: 1, maxAttempts: 3, lastProbeError: null,
          selectedAuth: { kind: 'profile', serviceId: 'anthropic', profileId: 'private-profile' } } },
      work: { statusReason: 'Preparing release', sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 2,
        primaryItemId: 'task', items: [
          { id: 'goal', kind: 'goal', origin: 'happier', title: 'Goal', status: 'active', updatedAt: 2 },
          { id: 'task', kind: 'task', origin: 'vendor', title: 'Current task', status: 'blocked', statusReason: 'blocked',
            summary: 'Private detail', updatedAt: 2, providerData: { private: true } },
          { id: 'history', kind: 'task', origin: 'vendor', title: 'Private completed history', status: 'complete', updatedAt: 1 },
        ] } },
      history: { replaySeedV1: { v: 1, seedText: 'Private replay seed', sourceSessionId: 'source', sourceCutoffSeqInclusive: 1, createdAtMs: 1 } },
      system: { systemSessionV1: { v: 1, key: 'private-key', hidden: true } },
    });
    const projected = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
    expect(projected.shared).toEqual({ v: 1, summaryText: 'Shared title', agentPresentation: { agentId: 'codex' }, bot: { kind: 'bot' } });
    expect(projected.owner).toEqual({ v: 1, name: 'Private title', path: '/private/repo', host: 'private-host', machineId: 'machine',
      homeDir: '/private', projectId: 'project', workspaceId: 'workspace', branch: 'feature', lifecycleState: 'stopped',
      terminalControlServiceabilityV1: { v: 1, state: 'recoverable_unservable', observedAt: 10, reason: 'stopped' },
      sessionUsageLimitRecoveryV1: { v: 1, status: 'waiting', issueFingerprint: 'issue', armedAtMs: 2, resetAtMs: 20,
        nextCheckAtMs: 20, attemptCount: 1, maxAttempts: 3, lastProbeError: null, authSelectionKind: 'profile' },
      workDisplay: { v: 1, primaryItem: { id: 'task', kind: 'task', title: 'Current task', status: 'blocked', statusReason: 'blocked' }, hasActiveGoal: true,
        currentGoalTitle: 'Goal', taskProgress: { done: 1, total: 2 } },
      work: { statusReason: 'Preparing release' }, hiddenSystemSession: true,
    });
    const wire = JSON.stringify(projected);
    for (const privateDetail of ['privateRequest', 'private-profile', 'Private detail', 'Private completed history', 'Private replay seed', 'private-target', 'private tool', 'private-key']) {
      expect(wire).not.toContain(privateDetail);
    }
    expect(projectSessionDisplayV1({ sharedMetadata })).toEqual({ shared: projected.shared });
    expect(SessionSharedDisplayV1Schema.safeParse({ ...projected.shared, path: '/private' }).success).toBe(false);
    const mixedShared = { ...sharedMetadata, path: '/private' };
    expect(() => projectSessionDisplayV1({ sharedMetadata: mixedShared })).toThrow();
  });

  it('shows the newer of what the person and the Agent said last', () => {
    const agentSays = (at: number, value: string | null) => writeSessionAgentStatusV1({ requests: {} }, { fieldId: 'display.statusReason', value }, at);
    const note = { statusReason: 'By hand', statusReasonSetAt: 20 };
    expect(agentSays(10, 'Older')).toMatchObject({ requests: {} });
    expect(readSessionAuthoredDisplayV1(undefined, agentSays(10, 'Waiting'))).toEqual({ statusReason: 'Waiting', statusReasonSetAt: 10 });
    expect(readSessionAuthoredDisplayV1(note, agentSays(10, 'Older'))).toEqual(note);
    expect(readSessionAuthoredDisplayV1(note, agentSays(30, 'Newer'))).toEqual({ statusReason: 'Newer', statusReasonSetAt: 30 });
    expect(readSessionAuthoredDisplayV1(note, agentSays(30, null))).toEqual({ statusReasonSetAt: 30 });
    // The person cleared after the Agent wrote.
    expect(readSessionAuthoredDisplayV1({ statusReasonSetAt: 20 }, agentSays(10, 'Older'))).toEqual({ statusReasonSetAt: 20 });

    // Each value has its own time: a newer note leaves the count alone.
    const counted = writeSessionAgentStatusV1(agentSays(10, 'Older'), { fieldId: 'display.statusProgress', value: { done: 1, total: 3 } }, 12);
    expect(readSessionAuthoredDisplayV1(note, counted)).toEqual({ ...note, statusProgress: { done: 1, total: 3 }, statusProgressSetAt: 12 });
    const moved = { statusProgress: { done: 2, total: 3 }, statusProgressSetAt: 15 };
    expect(readSessionAuthoredDisplayV1(moved, counted)).toMatchObject(moved);
    const cleared = writeSessionAgentStatusV1(counted, { fieldId: 'display.statusProgress', value: 'clear' }, 40);
    expect(readSessionAuthoredDisplayV1({ ...note, ...moved }, cleared)).toEqual({ statusReasonSetAt: 40, statusProgressSetAt: 40 });

    // A damaged entry of the Agent never hides the person's own.
    expect(readSessionAuthoredDisplayV1(note, { sessionAgentStatusV1: { statusReason: 'x' } })).toEqual(note);
    expect(readSessionAuthoredDisplayV1(undefined, { requests: {} })).toBeUndefined();
  });

  it('keeps the time of a clear in the row, where the note itself is gone', () => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, work: { statusReasonSetAt: 20, statusProgressSetAt: 21 } });
    expect(projectSessionDisplayV1({ sharedMetadata: { v: 1 }, ownerMetadata }).owner?.work).toEqual({ statusReasonSetAt: 20, statusProgressSetAt: 21 });
  });

  it('validates independent content modes and current outer linkage without changing leaf payloads', () => {
    const shared = { t: 'plain', v: { v: 1, audience: 'shared', purpose: 'session_shared_display', display: { v: 1, summaryText: 'Shared title' } } };
    const owner = { t: 'plain', v: { v: 1, audience: 'owner', purpose: 'session_owner_display', display: { v: 1, name: 'Private title' } } };
    const projection = SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 2, metadataLayoutVersion: 1, shared, owner });
    const context = { sessionMode: 'plain' as const, accountMode: 'plain' as const, metadataVersion: 2, metadataLayoutVersion: 1 };
    expect(validateSessionDisplayProjectionV1({ ...context, projection })).toEqual({ ok: true, projection });
    expect(validateSessionDisplayProjectionV1({ ...context, accountMode: 'e2ee', projection })).toEqual({ ok: false, reason: 'account_mode_mismatch' });
    expect(validateSessionDisplayProjectionV1({ ...context, sessionMode: 'e2ee', projection })).toEqual({ ok: false, reason: 'session_mode_mismatch' });
    expect(SessionDisplayProjectionV1Schema.safeParse({ ...projection, shared: { ...shared, v: { ...shared.v, sessionId: 'unsupported-intermediate' } } }).success).toBe(false);
    expect(SessionDisplayProjectionV1Schema.safeParse({ ...projection, owner: { ...owner, v: { ...owner.v, sessionId: 'unsupported-intermediate' } } }).success).toBe(false);
    expect(validateSessionDisplayProjectionV1({ ...context, metadataVersion: 3, projection })).toEqual({ ok: false, reason: 'stale_source' });
    const next = { ...projection, sourceMetadataVersion: 3 };
    expect(validateSessionDisplayProjectionV1({ ...context, metadataVersion: 3, projection: next })).toEqual({ ok: true, projection: next });
    expect(next.owner).toBe(projection.owner);
  });

  it('retains external identity without copying source configuration or link authority', () => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
      workspace: { sessionWorkspaceLocationV1: { v: 1, machineId: 'machine', agentPath: '/agent', machinePath: '/machine', privateExtension: 'private location configuration' } },
      nativeSession: { externalSessionV1: {
        v: 1, agentId: 'opencode', machineId: 'machine', remoteSessionId: 'remote', linkedAtMs: 10,
        source: { kind: 'opencodeServer', contractVersion: 1, baseUrl: 'http://private-host:4096' },
        linkData: { sourcePath: '/private/transcript.jsonl' },
        followPolicyV1: { v: 1, policy: 'background_follow' },
      } },
    });
    const { owner } = projectSessionDisplayV1({ sharedMetadata: { v: 1 }, ownerMetadata });
    expect(owner?.externalSessionV1).toMatchObject({ v: 1, agentId: 'opencode', machineId: 'machine', remoteSessionId: 'remote', linkedAtMs: 10 });
    expect(owner?.externalSessionV1?.source).toEqual({ kind: 'opencodeServer' });
    expect(owner?.sessionWorkspaceLocationV1).toEqual({ v: 1, machineId: 'machine', agentPath: '/agent', machinePath: '/machine' });
    expect(JSON.stringify(owner)).not.toContain('private-host');
    expect(JSON.stringify(owner)).not.toContain('private location configuration');
    expect(owner?.externalSessionV1).not.toHaveProperty('linkData');
    expect(owner?.externalSessionV1).not.toHaveProperty('followPolicyV1');
  });
});
