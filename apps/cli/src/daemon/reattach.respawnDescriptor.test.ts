import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { hashProcessCommand } from './sessionRegistry';
import type { TrackedSession } from './types';
import type { Credentials, StoredCredentials } from '@/persistence';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';

import { adoptSessionsFromMarkers as adoptObservedSessionsFromMarkers, isOwnedLiveDaemonSessionProcessCommand } from './reattach';
import {
  buildSessionRunnerRespawnDescriptorV1FromSpawnOptions,
  SessionRunnerRespawnDescriptorV1Schema,
  type SessionRunnerRespawnDescriptorV1,
  writeSessionRunnerRespawnDescriptorForPersistence,
} from './processSupervision/sessionRunnerRespawnDescriptor';
import { usesBrokeredTeamModel } from './processSupervision/sparedHeldAgents';
import { resolveRespawnSessionOptionsWithRuntimeSnapshot } from './sessions/runtimeSnapshot/respawn';
import { readOrCreateDeviceLocalSecretStorage } from './deviceLocalSecretStorage';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

type AdoptionInput = Parameters<typeof adoptObservedSessionsFromMarkers>[0];

// These tests provide OS process observations as boundary fixtures. Production
// reattach supplies the map from readProcessIdentityByPid, independently of discovery.
function adoptSessionsFromMarkers(params: Omit<AdoptionInput, 'processIdentityByPid'> & Partial<Pick<AdoptionInput, 'processIdentityByPid'>>) {
  return adoptObservedSessionsFromMarkers({
    ...params,
    processIdentityByPid: params.processIdentityByPid ?? new Map(params.happyProcesses.map((proc) => [proc.pid, {
      pid: proc.pid, command: proc.command,
    }])),
  });
}

describe('adoptSessionsFromMarkers respawn descriptor', () => {
  it('recovers requester attribution only with the exact adopted process, keeping old markers unattributed', async () => {
    const pid = 116;
    const command = 'happier codex --started-by daemon --existing-session requester-session';
    const attribution = { serverId: 'home', accountId: 'alice', machineId: 'machine', installationId: 'installation' };
    const marker = { trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: 'requester-session', happyHomeDir: '/tmp/happy-home',
      createdAt: 1, updatedAt: 1, startedBy: 'daemon' as const, cwd: '/repo',
      processStartTimeMs: 1000, processCommandHash: hashProcessCommand(command), requesterWorkAttributionV1: attribution };
    const sessions = new Map<SessionTrackingKey, TrackedSession>();
    const input = { markers: [marker], happyProcesses: [{ pid, command, type: 'daemon-spawned-session' }],
      processIdentityByPid: new Map([[pid, { pid, command, processStartTimeMs: 1001 }]]), trackedSessionsByKey: sessions };
    expect((await adoptSessionsFromMarkers(input)).adopted).toBe(0);
    input.processIdentityByPid.set(pid, { pid, command, processStartTimeMs: 1000 });
    expect((await adoptSessionsFromMarkers(input)).adopted).toBe(1);
    expect(sessions.get(legacyPidSessionTrackingKey(pid))).toMatchObject({ requesterWorkAttributionV1: attribution });
    sessions.clear();
    const { requesterWorkAttributionV1: _attribution, ...oldMarker } = marker;
    expect((await adoptSessionsFromMarkers({ ...input, markers: [oldMarker] })).adopted).toBe(1);
    expect(sessions.get(legacyPidSessionTrackingKey(pid))).not.toHaveProperty('requesterWorkAttributionV1');
  });
  it('retains canonical reader hashes when discovery has a longer command', async () => {
    const pid = 116;
    const command = 'happier codex --started-by daemon ' + 'x'.repeat(1100);
    const observedCommand = command.slice(0, 1000);
    const marker = { trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: 'canonical-reader-session', happyHomeDir: '/tmp/happy-home',
      createdAt: 1, updatedAt: 1, startedBy: 'daemon' as const,
      processStartTimeMs: 1000, processCommandHash: hashProcessCommand(observedCommand), processCommand: observedCommand };
    const sessions = new Map<SessionTrackingKey, TrackedSession>();
    expect((await adoptSessionsFromMarkers({ markers: [marker], happyProcesses: [{ pid, command, type: 'daemon-spawned-session' }],
      processIdentityByPid: new Map([[pid, { pid, command: observedCommand, processStartTimeMs: 1000 }]]),
      trackedSessionsByKey: sessions })).adopted).toBe(1);
    expect(sessions.get(legacyPidSessionTrackingKey(pid))?.processCommandHash).toBe(hashProcessCommand(observedCommand));
  });
  it('adopts the proven authority marker before a stripped marker for the same session', async () => {
    const sessionId = 'sess-full-authority';
    const command = `happier codex --happy-starting-mode remote --started-by daemon --existing-session ${sessionId}`;
    const thin = {
      trackingKey: legacyPidSessionTrackingKey(117), pid: 117,
      happySessionId: sessionId,
      happyHomeDir: '/tmp/happy-home',
      createdAt: 1,
      updatedAt: 2,
      startedBy: 'daemon' as const,
      processCommandHash: hashProcessCommand(command),
      processCommand: command,
    };
    const full = {
      ...thin,
      trackingKey: legacyPidSessionTrackingKey(118),
      pid: 118,
      updatedAt: 1,
      processCommandHash: undefined,
      processStartTimeMs: 1_000,
      cwd: '/workspace',
      respawn: {
        version: 1 as const,
        directory: '/workspace',
        backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
      },
      agentRuntimeDaemonServiceAuthorityFilePath: '/tmp/runner-authority.json',
    };
    const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>();
    const result = await adoptSessionsFromMarkers({
      markers: [thin, full],
      happyProcesses: [thin, full].map((marker) => ({
        pid: marker.pid,
        command,
        type: 'daemon-spawned-session',
      } as never)),
      processIdentityByPid: new Map([[thin.pid, { pid: thin.pid, command }], [full.pid, {
        pid: full.pid,
        processStartTimeMs: 1_000,
        command,
      }]]),
      trackedSessionsByKey,
    });

    expect(result.adopted).toBe(1);
    expect([...trackedSessionsByKey.keys()]).toEqual([full.trackingKey]);
    expect(trackedSessionsByKey.get(legacyPidSessionTrackingKey(full.pid))).toMatchObject({
      agentRuntimeDaemonServiceAuthorityFilePath: full.agentRuntimeDaemonServiceAuthorityFilePath,
      spawnOptions: { backendTarget: { backendId: 'codex' } },
    });
  });

  it('checks a predecessor Linux marker fingerprint before adopting the same PID and command', async () => {
    const command = 'happier claude --started-by daemon --existing-session predecessor-session';
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(119), pid: 119,
      happySessionId: 'predecessor-session',
      happyHomeDir: '/tmp/happy-home',
      createdAt: 1,
      updatedAt: 1,
      startedBy: 'daemon' as const,
      processCommandHash: hashProcessCommand(command),
      processInstanceFingerprint: 'linux-proc:19',
      processCommand: command,
    };
    const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>();
    const input = {
      markers: [marker],
      happyProcesses: [{ pid: marker.pid, command, type: 'daemon-spawned-session' } as never],
      processIdentityByPid: new Map([[marker.pid, { pid: marker.pid, processStartTimeMs: 190, command }]]),
      trackedSessionsByKey,
    };

    const mismatch = await adoptSessionsFromMarkers({
      ...input,
      readProcessInstanceFingerprintFn: () => 'linux-proc:20',
    });
    expect(mismatch.adopted).toBe(0);
    expect(trackedSessionsByKey.size).toBe(0);

    const match = await adoptSessionsFromMarkers({
      ...input,
      readProcessInstanceFingerprintFn: () => 'linux-proc:19',
    });
    expect(match.adopted).toBe(1);
    expect(trackedSessionsByKey.get(legacyPidSessionTrackingKey(marker.pid))?.processStartTimeMs).toBe(190);
  });

  it('does not persist fresh grants or Team context in a runner respawn descriptor', () => {
    const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      directory: '/workspace',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      initialAccess: { grants: [{ subject: { kind: 'team', teamId: 'team-1' }, accessLevel: 'edit', canApprovePermissions: false }] },
      primaryTeamId: 'team-1',
    });
    expect(descriptor).not.toBeNull();
    expect(descriptor).not.toHaveProperty('initialAccess');
    expect(descriptor).not.toHaveProperty('primaryTeamId');
  });

  it('adopts the same process generation when the observed command drifts', async () => {
    const markerCommand = 'happier plugins list --json';
    const runningCommand = 'happier claude --resume sess-existing';
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(118), pid: 118,
      happySessionId: 'sess-process-generation',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'terminal' as const,
      processCommandHash: hashProcessCommand(markerCommand),
      processStartTimeMs: 1_000,
      processCommand: markerCommand,
    };
    const map = new Map<SessionTrackingKey, TrackedSession>();

    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: marker.pid, command: runningCommand, type: 'user-session' } as never],
      processIdentityByPid: new Map([[
        marker.pid,
        { pid: marker.pid, processStartTimeMs: 1_000, command: runningCommand },
      ]]),
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(marker.pid))).toMatchObject({
      processStartTimeMs: 1_000,
      processCommandHash: hashProcessCommand(runningCommand),
    });
  });

  it('adopts a start-witness marker even when its command hash is absent', async () => {
    const pid = 120;
    const command = 'happier claude --resume sess-start-witness';
    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [{
        trackingKey: legacyPidSessionTrackingKey(pid), pid,
        happySessionId: 'sess-start-witness',
        happyHomeDir: '/tmp/happy-home',
        createdAt: 1,
        updatedAt: 1,
        startedBy: 'terminal',
        processStartTimeMs: 1_000,
      }],
      happyProcesses: [{ pid, command, type: 'user-session' } as never],
      processIdentityByPid: new Map([[pid, { pid, processStartTimeMs: 1_000, command }]]),
      trackedSessionsByKey: map,
    });
    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(pid))?.processStartTimeMs).toBe(1_000);
  });

  it('does not represent a surviving Agent-runtime marker as usable or its interrupted turn as active', async () => {
    const command = 'happier grok --happy-starting-mode remote --started-by daemon';
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(119), pid: 119,
      happySessionId: 'sess-agent-runtime-restart',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(command),
      processCommand: command,
      activeTurnId: 'native-turn-1',
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'backend' as const, backendId: 'grok', sourceKind: 'built_in' as const },
      },
    };
    const map = new Map<SessionTrackingKey, TrackedSession>();

    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker as never],
      happyProcesses: [{
        pid: marker.pid,
        command,
        type: 'daemon-spawned-session',
      } as never],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(marker.pid))).toMatchObject({
      happySessionId: marker.happySessionId,
      reattachedFromDiskMarker: true,
      reattachedInterruptedTurnId: 'native-turn-1',
    });
    expect(map.get(legacyPidSessionTrackingKey(marker.pid))).not.toHaveProperty('activeTurnId');
  });

  it('does not treat an invalid respawn descriptor as cli-update hash-drift ownership proof', async () => {
    const markerCommand = 'happier codex --happy-starting-mode remote --started-by daemon';
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(120), pid: 120,
      happySessionId: 'sess-invalid-respawn',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(markerCommand),
      processCommand: markerCommand,
      respawn: {
        version: 999,
        directory: '/tmp/workspace',
      },
    };
    const map = new Map<SessionTrackingKey, TrackedSession>();

    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker as never],
      happyProcesses: [{ pid: marker.pid, command: 'node', type: 'daemon-spawned-session' } as never],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(0);
    expect(map.has(legacyPidSessionTrackingKey(marker.pid))).toBe(false);
  });

  it('restores exact Provider continuity from the current descriptor during cli-update takeover', async () => {
    const markerCommand = 'happier codex --happy-starting-mode remote --started-by daemon';
    const providerBindingMetadataV1 = {
      v: 1 as const,
      connectionId: 'pc_gateway' as const,
      contributionKey: 'plugin.gateway/gateway',
      connectionRevision: 2,
      model: { id: 'vendor/model', name: 'Provider model' },
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      adapterBindingKey: 'gateway',
      compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'security-v1',
      displaySnapshot: {
        providerName: 'Gateway',
        connectionName: 'Work',
        connectionRole: 'named' as const,
        connectionDisplayNameMode: 'custom' as const,
      },
    };
    const modelSelection = {
      v: 1 as const,
      updatedAt: 9,
      ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: providerBindingMetadataV1.connectionId,
        modelId: 'vendor/model',
      },
    };
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(121), pid: 121,
      happySessionId: 'sess-provider-respawn',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(markerCommand),
      processCommand: markerCommand,
      respawn: {
        version: 2,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
        modelSelection,
        providerBindingMetadataV1,
      },
    };
    const map = new Map<SessionTrackingKey, TrackedSession>();

    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker as never],
      happyProcesses: [{ pid: marker.pid, command: 'node', type: 'daemon-spawned-session' } as never],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(marker.pid))?.spawnOptions).toMatchObject({
      modelSelection,
      providerBindingMetadataV1,
    });
  });

  it.each(['plain', 'encrypted'] as const)('reattaches a native pooled runner with its applied broker route in %s mode', async (accountMode) => {
    const credentials: StoredCredentials = {
      token: 'home',
      encryption: accountMode === 'plain' ? null : {
        type: 'dataKey',
        publicKey: new Uint8Array(32).fill(5),
        machineKey: new Uint8Array(32).fill(9),
      },
    };
    const pid = 123;
    const trackingKey = legacyPidSessionTrackingKey(pid);
    const sessionId = 'sess-pooled-native';
    const command = `happier codex --started-by daemon --existing-session ${sessionId}`;
    const modelSelection = { v: 1, updatedAt: 1, ref: {
      agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'native-model',
    } } as const;
    const launch: SpawnSessionOptions = {
      directory: '/tmp/workspace',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection,
    };
    const { agentTargetKey, modelId } = modelSelection.ref;
    const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
      ...launch,
      teamCredentialBindings: [{
        v: 1, slot: { kind: 'provider_model' }, resourceId: 'pool-loan', teamId: 'team',
        expectedResourceRevision: 2, deliveryMode: 'brokered', providerModelSelection: { agentTargetKey, modelId },
      }],
    });
    if (!respawn) throw new Error('Expected a native respawn descriptor');
    const marker = {
      trackingKey, pid, happySessionId: sessionId, happyHomeDir: '/tmp/happy-home',
      createdAt: 1, updatedAt: 2, startedBy: 'daemon' as const, processCommandHash: hashProcessCommand(command),
      respawn: SessionRunnerRespawnDescriptorV1Schema.parse(JSON.parse(
        JSON.stringify(writeSessionRunnerRespawnDescriptorForPersistence(respawn)),
      )),
    };
    const sessions = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker], happyProcesses: [{ pid, command, type: 'daemon-spawned-session' }],
      trackedSessionsByKey: sessions, credentials,
    });

    expect(adopted).toBe(1);
    const tracked = sessions.get(trackingKey);
    if (!tracked?.spawnOptions) throw new Error('Expected the adopted launch options');
    expect(tracked.spawnOptions.modelSelection).toEqual(modelSelection);
    expect(usesBrokeredTeamModel(tracked)).toBe(true);

    const ownSelection = { v: 2, updatedAt: 2, ref: { source: 'native', agentTargetKey, modelId } } as const;
    const own = await resolveRespawnSessionOptionsWithRuntimeSnapshot({
      sessionId, vendorResumeId: 'codex-thread', spawnOptions: tracked.spawnOptions,
      defaultOptions: { directory: launch.directory, existingSessionId: sessionId },
      readPersistedSessionMetadata: async () => ({ modelSelectionIntentV2: ownSelection }),
    });
    expect(own.modelSelection).toEqual(ownSelection);
    expect(usesBrokeredTeamModel({ spawnOptions: own })).toBe(false);
  });

  it('hydrates spawnOptions when marker includes respawn descriptor with sealed env continuity', async () => {
    const credentials: Credentials = {
      token: 't',
      encryption: {
        type: 'dataKey',
        publicKey: new Uint8Array(32).fill(5),
        machineKey: new Uint8Array(32).fill(9),
      },
    };
    const command = `${process.execPath} -e "setInterval(()=>{}, 1000)"`;
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(123), pid: 123,
      happySessionId: 'sess-123',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(command),
      processCommand: command,
      metadata: { path: '/tmp/workspace', hostPid: 123 },
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        resume: 'vendor-sess-123',
        vendorResumeId: 'stale-runtime-learned-id',
        environmentVariables: {
          CLAUDE_CONFIG_DIR: '/tmp/claude-config',
          CODEX_HOME: '/tmp/codex-home',
        },
        sealedEnvironmentVariables: {
          format: 'account_scoped_v1',
          ciphertext: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'session_respawn_environment',
            material: resolveCliAccountScopedCryptoMaterial(credentials),
            payload: {
              CLAUDE_CONFIG_DIR: '/tmp/claude-config',
              CODEX_HOME: '/tmp/codex-home',
              OPENAI_API_KEY: 'sk-secret',
            },
            randomBytes: (length) => new Uint8Array(length).fill(4),
          }),
        },
        terminal: { mode: 'plain' },
        transcriptStorage: 'direct',
      } as any,
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: 123, command, type: 'daemon-spawned-session' } as any],
      trackedSessionsByKey: map,
      credentials,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(123))?.reattachedFromDiskMarker).toBe(true);
    expect(map.get(legacyPidSessionTrackingKey(123))?.happySessionMetadataFromLocalWebhook).toEqual(marker.metadata);
    expect(map.get(legacyPidSessionTrackingKey(123))?.spawnOptions).toMatchObject({
      directory: '/tmp/workspace',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      resume: 'vendor-sess-123',
      environmentVariables: {
        CLAUDE_CONFIG_DIR: '/tmp/claude-config',
        CODEX_HOME: '/tmp/codex-home',
        OPENAI_API_KEY: 'sk-secret',
      },
      terminal: { mode: 'plain' },
      transcriptStorage: 'direct',
    });
    expect(map.get(legacyPidSessionTrackingKey(123))?.vendorResumeId).toBe('vendor-sess-123');
  });

  it('restores device-local respawn secrets for token-only daemon adoption', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-device-local-reattach-'));
    try {
      const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({
        path: join(tempDir, 'device-local-secret-key.json'),
        randomBytes: (length) => new Uint8Array(length).fill(17),
      });
      const command = `${process.execPath} -e "setInterval(()=>{}, 1000)"`;
      const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
        directory: '/tmp/workspace',
        backendTarget: {
          kind: 'backend',
          backendId: 'codex',
          sourceKind: 'built_in',
        },
        environmentVariables: {
          OPENAI_API_KEY: 'sk-device-local',
        },
      }, {
        deviceLocalSecretStorage,
        randomBytes: (length) => new Uint8Array(length).fill(19),
      });
      expect(respawn?.sealedEnvironmentVariables?.format).toBe('device_local_v1');

      const marker = {
        trackingKey: legacyPidSessionTrackingKey(124), pid: 124,
        happySessionId: 'sess-device-local',
        happyHomeDir: tempDir,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        startedBy: 'daemon' as const,
        cwd: '/tmp/workspace',
        processCommandHash: hashProcessCommand(command),
        processCommand: command,
        respawn,
      };
      const map = new Map<SessionTrackingKey, TrackedSession>();

      const { adopted } = await adoptSessionsFromMarkers({
        markers: [marker as never],
        happyProcesses: [{
          pid: marker.pid,
          command,
          type: 'daemon-spawned-session',
        } as never],
        trackedSessionsByKey: map,
        deviceLocalSecretStorage,
      });

      expect(adopted).toBe(1);
      expect(map.get(legacyPidSessionTrackingKey(marker.pid))?.spawnOptions?.environmentVariables).toEqual({
        OPENAI_API_KEY: 'sk-device-local',
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['same Provider connection and a different model', {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: 'pc_gateway',
      modelId: 'provider/model-next',
    }],
    ['a different Provider connection', {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: 'pc_other',
      modelId: 'other/model',
    }],
    ['native selection', {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: null,
      modelId: 'native-newer',
    }],
  ] as const)(
    'adopts the retained Provider process without applying a newer %s next-launch intent',
    async (_caseName, pendingSelection) => {
    const markerCommand = 'happier codex --happy-starting-mode remote --started-by daemon';
    const providerBindingMetadataV1 = {
      v: 1 as const,
      connectionId: 'pc_gateway' as const,
      contributionKey: 'plugin.gateway/gateway',
      connectionRevision: 2,
      model: { id: 'provider/model', name: 'Provider model' },
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      adapterBindingKey: 'gateway',
      compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'security-v1',
      displaySnapshot: {
        providerName: 'Gateway',
        connectionName: 'Work',
        connectionRole: 'named' as const,
        connectionDisplayNameMode: 'custom' as const,
      },
    };
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(122), pid: 122,
      happySessionId: 'sess-provider-downgrade',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(markerCommand),
      processCommand: markerCommand,
      metadata: {
        providerBindingV1: providerBindingMetadataV1,
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 10,
          selection: pendingSelection,
        },
      },
      respawn: {
        version: 2,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
        modelSelection: {
          v: 1 as const,
          updatedAt: 9,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: providerBindingMetadataV1.connectionId,
            modelId: 'provider/model',
          },
        },
        providerBindingMetadataV1,
      },
    };
    const map = new Map<SessionTrackingKey, TrackedSession>();

    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker as never],
      happyProcesses: [{ pid: marker.pid, command: markerCommand, type: 'daemon-spawned-session' } as never],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(marker.pid))?.spawnOptions?.modelSelection?.ref).toEqual({
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: 'pc_gateway',
      modelId: 'provider/model',
    });
    expect(map.get(legacyPidSessionTrackingKey(marker.pid))?.spawnOptions?.providerBindingMetadataV1?.connectionId)
      .toBe('pc_gateway');
    expect(map.get(legacyPidSessionTrackingKey(marker.pid))?.spawnOptions?.providerBindingMetadataV1?.model?.id)
      .toBe('provider/model');
  });

  it('refuses complete-marker adoption when persisted Provider binding metadata is malformed', async () => {
    const markerCommand = 'happier codex --happy-starting-mode remote --started-by daemon';
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(124), pid: 124,
      happySessionId: 'sess-provider-malformed-binding',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(markerCommand),
      processCommand: markerCommand,
      metadata: {
        providerBindingV1: { v: 1, connectionId: 'pc_gateway' },
        modelSelectionIntentV1: {
          v: 1,
          updatedAt: 10,
          selection: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: 'pc_gateway',
            modelId: 'provider/model',
          },
        },
      },
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
      },
    };
    const map = new Map<SessionTrackingKey, TrackedSession>();

    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker as never],
      happyProcesses: [{ pid: marker.pid, command: markerCommand, type: 'daemon-spawned-session' } as never],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(0);
    expect(map.has(legacyPidSessionTrackingKey(marker.pid))).toBe(false);
  });

  it('keeps reattach non-fatal when respawn restore fails', async () => {
    const command = `${process.execPath} -e "setInterval(()=>{}, 1000)"`;
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(222), pid: 222,
      happySessionId: 'sess-222',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(command),
      processCommand: command,
      metadata: { path: '/tmp/workspace', hostPid: 222 },
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        sealedEnvironmentVariables: {
          format: 'account_scoped_v1',
          ciphertext: 'not-decryptable',
        },
      } as any,
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    await expect(adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: 222, command, type: 'daemon-spawned-session' } as any],
      trackedSessionsByKey: map,
    })).resolves.toMatchObject({ adopted: 1 });

    expect(map.get(legacyPidSessionTrackingKey(222))).toMatchObject({
      reattachedFromDiskMarker: true,
      pid: 222,
      happySessionId: 'sess-222',
      spawnOptions: {
        directory: '/tmp/workspace',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      },
    });
    expect(map.get(legacyPidSessionTrackingKey(222))?.spawnOptions).not.toHaveProperty('environmentVariables');
  });

  it('does not set spawnOptions when marker does not include respawn descriptor', async () => {
    const command = `${process.execPath} -e "setInterval(()=>{}, 1000)"`;
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(234), pid: 234,
      happySessionId: 'sess-234',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'terminal' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(command),
      processCommand: command,
      metadata: { path: '/tmp/workspace', hostPid: 234 },
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: 234, command, type: 'daemon-spawned-session' } as any],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(234))?.spawnOptions).toBeUndefined();
  });

  it('rehydrates legacy respawn descriptors onto runtimeDescriptorV1 for daemon restarts', async () => {
    const command = `${process.execPath} -e "setInterval(()=>{}, 1000)"`;
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(345), pid: 345,
      happySessionId: 'sess-345',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(command),
      processCommand: command,
      metadata: { path: '/tmp/workspace', hostPid: 345 },
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        experimentalCodexAcp: true,
      } as any,
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: 345, command, type: 'daemon-spawned-session' } as any],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(345))?.spawnOptions).toMatchObject({
      directory: '/tmp/workspace',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    });
    expect(map.get(legacyPidSessionTrackingKey(345))?.spawnOptions).not.toHaveProperty('codexBackendMode');
    expect(map.get(legacyPidSessionTrackingKey(345))?.spawnOptions).not.toHaveProperty('experimentalCodexAcp');
  });

  it('adopts daemon-started markers when command hash drifts but both commands are owned live daemon session commands', async () => {
    const runtimeEntrypoint = resolve(process.cwd(), 'dist', 'index.mjs');
    const markerCommand = `${process.execPath} ${runtimeEntrypoint} claude --happy-starting-mode remote --started-by daemon`;
    const runningCommand = `${process.execPath} ${runtimeEntrypoint} claude --happy-starting-mode remote --started-by daemon --existing-session sess-567`;
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(567), pid: 567,
      happySessionId: 'sess-567',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(markerCommand),
      processCommand: markerCommand,
      metadata: { path: '/tmp/workspace', hostPid: 567 },
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: 567, command: runningCommand, type: 'daemon-spawned-session' } as any],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(567))?.happySessionId).toBe('sess-567');
    expect(map.get(legacyPidSessionTrackingKey(567))?.reattachedFromDiskMarker).toBe(true);
  });

  it('adopts daemon-started markers with respawn descriptors when the live command hash drifts and runtime command identity is degraded', async () => {
    const runtimeEntrypoint = resolve(process.cwd(), '.project', 'tmp', 'cli-dist-snapshot', 'src', 'index.ts');
    const markerCommand = `${process.execPath} ${runtimeEntrypoint} claude --happy-starting-mode remote --started-by daemon`;
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(678), pid: 678,
      happySessionId: 'sess-678',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(markerCommand),
      processCommand: markerCommand,
      metadata: { path: '/tmp/workspace', hostPid: 678 },
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      } as any,
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: 678, command: 'node', type: 'daemon-spawned-session' } as any],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(678))?.happySessionId).toBe('sess-678');
    expect(map.get(legacyPidSessionTrackingKey(678))?.reattachedFromDiskMarker).toBe(true);
  });

  it('adopts daemon-started respawn markers during cli-update takeover when marker command is non-owned and live command identity is degraded', async () => {
    const markerCommand = 'happier claude --happy-starting-mode remote --started-by daemon';
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(679), pid: 679,
      happySessionId: 'sess-679',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(markerCommand),
      processCommand: markerCommand,
      metadata: { path: '/tmp/workspace', hostPid: 679 },
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      } as any,
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: 679, command: 'node', type: 'daemon-spawned-session' } as any],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(679))?.happySessionId).toBe('sess-679');
    expect(map.get(legacyPidSessionTrackingKey(679))?.reattachedFromDiskMarker).toBe(true);
  });

  it('backfills vendor resume identity from live argv when a legacy descriptor lacks it', async () => {
    const command = `${process.execPath} -e "setInterval(()=>{}, 1000)" --resume vendor-argv-782 --happy-starting-mode remote --started-by daemon`;
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(782), pid: 782,
      happySessionId: 'sess-782',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(command),
      processCommand: command,
      metadata: { path: '/tmp/workspace', hostPid: 782 },
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      } satisfies SessionRunnerRespawnDescriptorV1,
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker],
      happyProcesses: [{ pid: 782, command, type: 'daemon-spawned-session' } as any],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(782))?.vendorResumeId).toBe('vendor-argv-782');
  });

  it('restores vendor identity from the predecessor V1 descriptor when spawn argv has no resume', async () => {
    // Provenance: current dirty ../remote-dev descriptor/reattach contract at
    // HEAD 490a27a7435b414f9c70e82b1774f416d180f6bd, inspected 2026-07-13.
    const command = `${process.execPath} -e "setInterval(()=>{}, 1000)" --happy-starting-mode remote --started-by daemon`;
    const marker = {
      trackingKey: legacyPidSessionTrackingKey(783), pid: 783,
      happySessionId: 'sess-783',
      happyHomeDir: '/tmp/happy-home',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedBy: 'daemon' as const,
      cwd: '/tmp/workspace',
      processCommandHash: hashProcessCommand(command),
      processCommand: command,
      metadata: { path: '/tmp/workspace', hostPid: 783 },
      respawn: {
        version: 1,
        directory: '/tmp/workspace',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        vendorResumeId: 'remote-runtime-learned-783',
      },
    };

    const map = new Map<SessionTrackingKey, TrackedSession>();
    const { adopted } = await adoptSessionsFromMarkers({
      markers: [marker as never],
      happyProcesses: [{ pid: 783, command, type: 'daemon-spawned-session' } as never],
      trackedSessionsByKey: map,
    });

    expect(adopted).toBe(1);
    expect(map.get(legacyPidSessionTrackingKey(783))?.vendorResumeId).toBe('remote-runtime-learned-783');
    expect(map.get(legacyPidSessionTrackingKey(783))?.spawnOptions?.resume).toBeUndefined();
  });
});

describe('live daemon Session process ownership', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('roots a CLI checkout that lives under a src directory at its own package, not the parent folder', () => {
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', '/home/alice/src/happier/apps/cli/src/index.ts');
    expect(isOwnedLiveDaemonSessionProcessCommand('node /home/alice/src/happier/apps/cli/src/index.ts claude')).toBe(true);
    expect(isOwnedLiveDaemonSessionProcessCommand('node /home/alice/other-tool/index.js')).toBe(false);
  });
});
