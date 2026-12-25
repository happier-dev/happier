import { describe, expect, it } from 'vitest';

import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol';

import { buildTrackedSessionFromMarker, readTrackedSessionMaterializedStateObservationBinding } from './trackedSessionFromMarker';
import type { DaemonSessionMarker } from '../sessionRegistry';
import type { TrackedSession } from '../types';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

describe('buildTrackedSessionFromMarker', () => {
  it.each([false, true])('restores the non-secret invocation context for an exact daemon runner marker (retained selection: %s)', retainedSelection => {
    const secretReferenceOverlay = { v: 1 as const, bindings: { TOKEN: { ref: 'original-secret' } } };
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(123), pid: 123,
      happySessionId: 'session-1',
      happyHomeDir: '/tmp/happier',
      createdAt: 1,
      updatedAt: 1,
      startedBy: 'daemon',
      cwd: '/tmp/project',
      agentRuntimeDaemonServiceAuthorityFilePath: '/tmp/happier/authority.json',
    } satisfies DaemonSessionMarker;

    expect(buildTrackedSessionFromMarker({
      marker,
      startedByFallback: 'reattached',
      reattachedFromDiskMarker: true,
      ...(retainedSelection ? { spawnOptions: { directory: '/tmp/project', profileId: 'original-profile',
        secretReferenceOverlay, environmentVariables: { TOKEN: 'not-retained' } } } : {}),
    }).runnerAgentInvocationContext).toEqual({
      cwd: '/tmp/project',
      ...(retainedSelection ? { profileId: 'original-profile', secretReferenceOverlay } : {}),
      environment: {},
      providerBindingActive: false,
    });
  });

  it.each([undefined, 'lead-preset'])('keeps a running Session on the Preset of its Crew row (lead\'s Preset: %s)', profileId => {
    const sessionCreationCorrespondenceV1 = buildSessionCreationCorrespondence({
      identity: { sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'member' }) },
      recipe: { execution: { machineId: 'machine', directory: { kind: 'path', path: '/tmp/project' } }, organization: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, ...(profileId ? { profileId } : {}),
        admittedPresetSecretBindingsV1: { presetId: 'row-preset', requirements: [], bindings: {} } } });
    expect(buildTrackedSessionFromMarker({
      marker: { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, happySessionId: 'member', happyHomeDir: '/tmp/happier', createdAt: 1, updatedAt: 1,
        startedBy: 'daemon', cwd: '/tmp/project', agentRuntimeDaemonServiceAuthorityFilePath: '/tmp/happier/authority.json',
        metadata: { sessionCreationCorrespondenceV1 } },
      startedByFallback: 'reattached', reattachedFromDiskMarker: true, spawnOptions: { directory: '/tmp/project', ...(profileId ? { profileId } : {}) },
    }).runnerAgentInvocationContext?.profileId).toBe('row-preset');
  });

  it('keeps the saved key picked for this start instead of its Preset\'s own', () => {
    const picked = { ref: 'picked-secret' };
    const sessionCreationCorrespondenceV1 = buildSessionCreationCorrespondence({
      identity: { sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'picked' }) },
      recipe: { execution: { machineId: 'machine', directory: { kind: 'path', path: '/tmp/project' } }, organization: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, profileId: 'preset',
        admittedPresetSecretBindingsV1: { requirements: [{ name: 'TOKEN', required: true }, { name: 'OTHER', required: false }],
          bindings: { TOKEN: picked, OTHER: { ref: 'preset-secret' } }, exactNames: ['TOKEN'] } } });
    expect(buildTrackedSessionFromMarker({
      marker: { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, happySessionId: 'picked', happyHomeDir: '/tmp/happier', createdAt: 1, updatedAt: 1,
        startedBy: 'terminal', cwd: '/tmp/project', agentRuntimeDaemonServiceAuthorityFilePath: '/tmp/happier/authority.json',
        metadata: { sessionCreationCorrespondenceV1 } },
      startedByFallback: 'reattached', reattachedFromDiskMarker: true, spawnOptions: { directory: '/tmp/project', profileId: 'preset' },
    }).runnerAgentInvocationContext).toMatchObject({ profileId: 'preset', secretReferenceOverlay: { v: 1, bindings: { TOKEN: picked } } });
  });

  it('reads captured observation custody only from one exact, unretired tracked Session', () => {
    const binding: NonNullable<TrackedSession['materializedStateObservationBinding']> = {
      agentId: 'fixture-agent', pluginId: 'fixture-plugin',
      sourceCustody: { kind: 'development', registeredRootId: 'fixture-root' },
      nativeHomeRoot: '/private/native-home',
      entries: [{ entryPath: 'projects', sourceEntryRoot: '/native/projects', materializedEntryPath: '/private/native-home/projects' }],
    };
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', pid: 123, happySessionId: 'session-1', materializedStateObservationBinding: binding };
    expect(readTrackedSessionMaterializedStateObservationBinding([tracked], 'session-1')).toBe(binding);
    expect(readTrackedSessionMaterializedStateObservationBinding([tracked], '')).toBeNull();
    expect(readTrackedSessionMaterializedStateObservationBinding([tracked], 'other-session')).toBeNull();
    expect(readTrackedSessionMaterializedStateObservationBinding([tracked, { ...tracked, trackingKey: legacyPidSessionTrackingKey(456), pid: 456 }], 'session-1')).toBeNull();
    expect(readTrackedSessionMaterializedStateObservationBinding([{ ...tracked, materializedStateObservationBinding: undefined }], 'session-1')).toBeNull();
    tracked.reportMarkerCustody = { pending: Promise.resolve(), retiring: true };
    expect(readTrackedSessionMaterializedStateObservationBinding([tracked], 'session-1')).toBeNull();
  });
});
