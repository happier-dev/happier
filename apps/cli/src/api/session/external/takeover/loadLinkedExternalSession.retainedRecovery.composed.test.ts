import { afterEach, expect, it, onTestFinished } from 'vitest';
import { ExternalSessionTranscriptPageRequestSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';

import { reloadConfiguration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveExternalSessionSourceKeyOwner } from '@/session/external/resolveExternalSessionSourceKeyOwner';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { pairReplacedRecoveryMachine, REPLACED_RECOVERY_MACHINE_ENV_KEYS } from '@/testkit/auth/replacedRecoverySessionRows';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

import {
  admitExternalSessionViewerLink,
  authenticateOwnedExternalSessionRecord,
  loadLinkedExternalSession,
  loadPersistedLinkedExternalSession,
  readExternalSessionViewerLinkCurrentness,
  readRetainedNativeExternalSession,
} from './loadLinkedExternalSession';

const env = createEnvKeyScope(REPLACED_RECOVERY_MACHINE_ENV_KEYS);
afterEach(() => { env.restore(); reloadConfiguration(); });

const homeId = 'srv_12345678901234567890123456789019';
const accountId = 'retained-external-session-owner';
const machineId = 'machine-external';
const remoteSessionId = '22222222-2222-4222-8222-222222222222';
const { source } = ExternalSessionTranscriptPageRequestSchema.parse({
  agentId: 'codex', machineId, remoteSessionId, direction: 'older',
  source: { kind: 'codexHome', home: 'user', homePath: '/fixture/.codex' },
});
const identity = { agentId: 'codex', machineId, remoteSessionId, source } as const;

it('reopens the exact retained native link after re-pairing with a replacement recovery key', async () => {
  await withTempDir('retained-external-reopen-', async dir => {
    const runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController, happyHomeDir: dir,
      runtimeOptions: {
        pluginIds: ['happier.agent.codex'],
        scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() },
      },
    });
    onTestFinished(async () => { await runtime.dispose(); });
    const sourceKeyOwner = await resolveExternalSessionSourceKeyOwner(identity.agentId, identity.source);
    expect(sourceKeyOwner?.sourceKey).toBeTypeOf('string');
    const paired = await pairReplacedRecoveryMachine({ dir, homeId, accountId, patchEnv: env.patch });
    onTestFinished(async () => { await paired.home.close(); });
    for (const writer of ['current', 'retained'] as const) {
      await paired.store({ id: writer, writer, metadata: {
        path: '/fixture/project', machineId, flavor: 'codex', codexSessionId: remoteSessionId,
        runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer' },
          nativeExternalTranscriptSource: { machineId, remoteSessionId, source } },
        externalSessionV1: { v: 1, ...identity, linkedAtMs: 42 },
      } });
      const row = paired.home.state.sessions.get(writer);
      if (!row) throw new Error('Expected the stored owner-encrypted Session');
      paired.home.state.sessions.set(writer, { ...row, currentStorageState: 'machine_only' });
    }
    const reopen = (sessionId: string) => readRetainedNativeExternalSession({
      credentials: paired.credentials, sessionId, expectedIdentity: identity, requireLinked: true,
    });
    await expect(reopen('current')).resolves.toMatchObject({ ok: true, session: { source } });
    expect(paired.home.state.historyReads).toBe(0);

    await expect(reopen('retained')).resolves.toMatchObject({ ok: true, session: { source } });
    expect(paired.home.state.historyReads).toBe(1);
    await expect(loadPersistedLinkedExternalSession({ credentials: paired.credentials, sessionId: 'retained', machineId }))
      .resolves.toMatchObject({ ok: true, session: { linkGeneration: '42', source } });
    await expect(authenticateOwnedExternalSessionRecord({ credentials: paired.credentials, sessionId: 'retained' }))
      .resolves.toMatchObject({ ok: true, rawSession: { id: 'retained' } });
    expect(paired.home.state.historyReads).toBe(3);

    const loaded = await loadLinkedExternalSession({
      credentials: paired.credentials, sessionId: 'retained', machineId,
    }, { resolveExternalSessionProviderOps: async () => null });
    expect(loaded).toMatchObject({ ok: true, session: { linkGeneration: '42', source } });
    if (!loaded.ok) throw new Error('Expected the admitted retained follow link');
    const admitted = admitExternalSessionViewerLink(loaded.session);
    expect(admitted).toMatchObject({ linkedAtMs: 42, identity });
    const sessionReadsBeforeRenewal = paired.home.state.exactSessionReads.length;
    const renew = () => readExternalSessionViewerLinkCurrentness({
      credentials: paired.credentials, sessionId: 'retained', admitted, expectedIdentity: identity,
    });
    const historyReadsBeforeRenewal = paired.home.state.historyReads;
    const renewed = await renew();
    expect(paired.home.state.exactSessionReads.slice(sessionReadsBeforeRenewal)).toEqual(['retained']);
    expect(renewed, `Retained renewal read ${paired.home.state.historyReads - historyReadsBeforeRenewal} signed histories`).toBe('current');
    expect(paired.home.state.historyReads).toBe(historyReadsBeforeRenewal + 1);
    paired.home.state.historyStatus = 503;
    await expect(renew()).resolves.toBe('unavailable');
    expect(paired.home.state.exactSessionReads.slice(sessionReadsBeforeRenewal)).toEqual(['retained', 'retained']);
    await expect(reopen('retained')).resolves.toEqual({
      ok: false, errorCode: 'agent_unavailable', error: 'session_load_unavailable',
    });
    expect(paired.home.state.historyReads).toBe(historyReadsBeforeRenewal + 3);
    paired.home.state.historyStatus = 200;

    paired.home.state.servedHome = 'srv_00000000000000000000000000000000';
    // The advertised Home cannot provide predecessor history for this retained Session.
    await expect(reopen('retained')).resolves.toEqual({ ok: false, errorCode: 'agent_unavailable', error: 'session_load_unavailable' });
    expect(paired.home.state.unexpected).toEqual([]);
  });
});
