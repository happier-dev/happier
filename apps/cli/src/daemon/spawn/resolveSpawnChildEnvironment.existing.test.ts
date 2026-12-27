import { describe, expect, it } from 'vitest';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';

describe('existing native state launch admission', () => {
  it('refuses an existing-state handoff launch without admitted Session metadata', async () => {
    const result = await resolveSpawnChildEnvironment({
      options: { directory: '/repo', resume: 'native-session', handoffStateTransfer: 'existing' },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, processEnv: {},
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    expect(result).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED });
  });
});

describe('connected-account selection at Session launch', () => {
  const bindings = (profileId: string): ConnectedServiceBindingsV2 => ({
    v: 2,
    bindingsByServiceId: {
      'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId },
    },
  });

  it.each([200, undefined])('preserves the admitted selection and its timestamp (%s)', async (updatedAt) => {
    const connectedServices = bindings('selected');
    const result = await resolveSpawnChildEnvironment({
      options: { directory: '/repo', connectedServices,
        ...(updatedAt !== undefined ? { existingSessionId: 'session-1', connectedServicesUpdatedAt: updatedAt } : {}) },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, processEnv: {},
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    if (!result.ok) throw new Error(result.errorMessage);
    const launchControlMetadata = captureSessionLaunchControlMetadata({ processEnvironment: result.extraEnvForChild });
    const { metadata } = createSessionMetadata({
      flavor: 'claude', machineId: 'machine-1', directory: '/repo', launchControlMetadata,
    });
    if (updatedAt === undefined) {
      expect(metadata.connectedServices).toEqual(connectedServices);
      expect(metadata.connectedServicesUpdatedAt).toBeUndefined();
      return;
    }
    const merged = mergeSessionMetadataForStartup({
      current: { ...metadata, connectedServices: bindings('previous'), connectedServicesUpdatedAt: 100 },
      next: metadata, nowMs: 300, mode: 'attach',
    });
    expect(merged).toMatchObject({ connectedServices, connectedServicesUpdatedAt: updatedAt });
  });
});
