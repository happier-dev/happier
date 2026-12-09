import { describe, expect, it, vi } from 'vitest';
import {
  SessionAwarenessProjectionV1Schema,
  type SessionAwarenessProjectionV1,
} from '@happier-dev/protocol/sessions/awareness/projectionV1';
import {
  SessionActivityCompatibilityResultV1Schema,
  projectSessionActivityCompatibilityV1,
} from '@happier-dev/protocol/sessions/awareness/action';
import { redactVoiceToolResultValue } from './redactVoiceToolResult';
import { redactVoicePathLikeData, redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';

function makeAwareness(overrides: Partial<SessionAwarenessProjectionV1> = {}): SessionAwarenessProjectionV1 {
  return {
    v: 1,
    sessionId: 'sess-1',
    lifecycle: 'active',
    runtime: 'waiting',
    freshness: 'live',
    operational: {
      primary: 'permission_required',
      reasons: ['permission_required', 'action_required', 'working'],
    },
    encryption: 'ready',
    availability: 'complete',
    ...overrides,
  };
}

describe('W39-U4 voice tool-result & path redaction cost contract and privacy equivalence', () => {
  it('preserves 100% of privacy redaction on awareness projections, UI/CLI compatibility digests, and nested path payloads', () => {
    const awareness = makeAwareness({
      title: 'Secret feature branch',
      workspace: {
        machineId: 'mach-1',
        projectName: 'acme',
        path: '/Users/alice/private/repo',
        worktreeName: 'wt-secret',
      },
    });
    const uiDigest = projectSessionActivityCompatibilityV1({
      awareness,
      facts: {
        presence: 'online',
        active: true,
        thinking: false,
        updatedAt: 1_700_000_000_000,
        permissionRequestIds: ['perm-1', 'perm-2'],
      },
    });
    const cliDigest = {
      ok: true as const,
      sessionId: 'sess-2',
      active: true,
      updatedAt: 1_700_000_000_000,
      pendingCount: 3,
      pendingPermissionRequestCount: 2,
      pendingUserActionRequestCount: 1,
    };

    const payload = {
      awareness,
      uiDigest,
      cliDigest,
      meta: {
        title: 'Must be stripped',
        label: 'Must be stripped',
        name: 'Must be stripped',
        summary: 'Must be stripped',
        currentWork: 'Must be stripped',
        locationLabel: 'plain-alias-no-slash',
        cwd: 'plain-workspace-no-slash',
        repo_path: '/home/bob/secret/code',
        winPath: 'C:\\Users\\bob\\secret.txt',
        uncPath: '\\\\fileserver\\private\\doc.txt',
        relPath: 'apps/ui/sources/secret.ts',
        dotRel: './secrets/key.pem',
        homeRel: '~/private/notes.md',
        requestId: 'req-secret',
        permissionRequestIds: ['perm-secret'],
        uiConnectedService: { secretToken: 'tok-123' },
        safeStatus: 'ready',
      },
    };

    const redacted = redactVoiceToolResultValue(payload, {
      shareFilePaths: false,
      shareSessionSummary: false,
      sharePermissionRequests: false,
    }) as Record<string, any>;

    // Awareness operational reasons must strip permission_required + action_required and re-select primary
    expect(redacted.awareness.operational).toEqual({
      primary: 'working',
      reasons: ['working'],
    });
    expect(redacted.awareness.title).toBeUndefined();
    expect(redacted.awareness.workspace.path).toBe('<path_redacted>');

    // UI compatibility digest must clear permissionRequired/actionRequired/blocked and strip permissionRequestIds
    expect(redacted.uiDigest.permissionRequired).toBe(false);
    expect(redacted.uiDigest.actionRequired).toBe(false);
    expect(redacted.uiDigest.blocked).toBe(false);
    expect(redacted.uiDigest.permissionRequestIds).toBeUndefined();

    // CLI compatibility digest must strip pendingPermissionRequestCount & pendingUserActionRequestCount
    expect(redacted.cliDigest.pendingPermissionRequestCount).toBeUndefined();
    expect(redacted.cliDigest.pendingUserActionRequestCount).toBeUndefined();
    expect(redacted.cliDigest.pendingCount).toBe(3);

    // Gated keys and path-like strings (with and without slashes) must be stripped/redacted
    expect(redacted.meta.title).toBeUndefined();
    expect(redacted.meta.label).toBeUndefined();
    expect(redacted.meta.name).toBeUndefined();
    expect(redacted.meta.summary).toBeUndefined();
    expect(redacted.meta.currentWork).toBeUndefined();
    expect(redacted.meta.locationLabel).toBeUndefined();
    expect(redacted.meta.requestId).toBeUndefined();
    expect(redacted.meta.permissionRequestIds).toBeUndefined();
    expect(redacted.meta.uiConnectedService).toBeUndefined();
    expect(redacted.meta.cwd).toBe('<path_redacted>');
    expect(redacted.meta.repo_path).toBe('<path_redacted>');
    expect(redacted.meta.winPath).toBe('<path_redacted>');
    expect(redacted.meta.uncPath).toBe('<path_redacted>');
    expect(redacted.meta.relPath).toBe('<path_redacted>');
    expect(redacted.meta.dotRel).toBe('<path_redacted>');
    expect(redacted.meta.homeRel).toBe('<path_redacted>');
    expect(redacted.meta.safeStatus).toBe('ready');

    // Non-slash strings stay unchanged in redactVoicePathLikeString; path-bearing keys still redact
    expect(redactVoicePathLikeString('plain status text')).toBe('plain status text');
    expect(redactVoicePathLikeString('see /tmp/leak.log now')).toBe('see <path_redacted> now');
    expect(redactVoicePathLikeData({ workspace: 'my-secret-alias', note: 'hello' })).toEqual({
      workspace: '<path_redacted>',
      note: 'hello',
    });
  });

  it('prefilters non-matching object nodes before running Zod schemas on 500 session rows', () => {
    const payload = {
      ok: true,
      sessions: Array.from({ length: 500 }, (_, i) => ({
        id: `session-${i}`,
        status: 'active',
        presence: 'online',
        updatedAt: 1_700_000_000_000 + i,
        serverId: 'home-1',
        serverName: 'Primary',
        metadata: {
          agent: 'claude',
          model: 'claude-sonnet-4-6',
          mode: 'default',
          branch: 'main',
          notes: 'Working on task without paths',
        },
      })),
    };

    const awarenessSpy = vi.spyOn(SessionAwarenessProjectionV1Schema, 'safeParse');
    const compatSpy = vi.spyOn(SessionActivityCompatibilityResultV1Schema, 'safeParse');
    try {
      const startOff = performance.now();
      const redactedOff = redactVoiceToolResultValue(payload, {
        shareFilePaths: false,
        shareSessionSummary: false,
        sharePermissionRequests: false,
      }) as { sessions: unknown[] };
      const elapsedOffMs = performance.now() - startOff;

      const awarenessCalls = awarenessSpy.mock.calls.length;
      const compatCalls = compatSpy.mock.calls.length;

      const startOn = performance.now();
      redactVoiceToolResultValue(payload, {
        shareFilePaths: false,
        shareSessionSummary: false,
        sharePermissionRequests: true,
      });
      const elapsedOnMs = performance.now() - startOn;

      console.info(JSON.stringify({
        w39u4VoiceBench: true,
        rows: 500,
        elapsedOffMs: Number(elapsedOffMs.toFixed(3)),
        elapsedOnMs: Number(elapsedOnMs.toFixed(3)),
        awarenessCalls,
        compatCalls,
      }));

      expect(redactedOff.sessions).toHaveLength(500);
      // Zero Zod safeParse invocations on 1,001 non-awareness/non-activity-digest object nodes
      expect(awarenessCalls).toBe(0);
      expect(compatCalls).toBe(0);
    } finally {
      awarenessSpy.mockRestore();
      compatSpy.mockRestore();
    }
  });
});
