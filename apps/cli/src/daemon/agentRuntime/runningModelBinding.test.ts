import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { expect, it, vi } from 'vitest';

import { ProviderRuntimeBindingBasisV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { ConnectedAccountProviderSessionAdmissionV1Schema } from '@/providers/lifecycle/connectedAccountProviderSessionAdmission';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '../types';

const connectionId = ProviderConnectionIdSchema.parse('pc_local');

const binding = (modelId: string): SessionProviderBindingMetadataV1 => ({
  v: 1, connectionId, contributionKey: 'plugin.local/local', connectionRevision: 1,
  model: { id: modelId, name: modelId }, protocol: 'openai-chat', materialization: 'engineConfig',
  adapterBindingKey: 'local', compatibilityFingerprint: 'compatibility-v1', bindingSecurityFingerprint: 'security-v1',
  displaySnapshot: { providerName: 'Local', connectionName: 'Local', connectionRole: 'named', connectionDisplayNameMode: 'custom' },
});

it('restarts a daemon on the model the runner runs, whichever order replacements close in', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-running-model-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  vi.resetModules();
  try {
    const { recordRunningModelBinding } = await import('./runningModelBinding');
    const { resolveSessionRuntimeSnapshot } = await import('../sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot');
    const { readSessionMarker, writeSessionMarker } = await import('../sessionRegistry');
    const { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions, buildSpawnSessionOptionsFromRespawnDescriptorV1 } =
      await import('../processSupervision/sessionRunnerRespawnDescriptor');
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const purpose = { consumer: { pluginId: 'acme.provider', localId: 'gateway' }, purpose: 'upstream' };
    const account = { service: { pluginId: 'acme.provider', localId: 'accounts' }, accountId: 'selected-account' };
    const admission = ConnectedAccountProviderSessionAdmissionV1Schema.parse({
      v: 1,
      binding: { purpose, target: { kind: 'account', account } },
      selection: { source: 'connected_account', purpose, endpointTemplateId: 'api', agentTargetKey, modelId: 'own-model' },
      accountAtAdmission: account,
      model: { id: 'own-model', name: 'Own model' },
      protocol: 'openai-chat',
      credentialTransport: {
        id: 'bearer', protocols: ['openai-chat'], uses: ['runtime'],
        destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
      },
      compatibilityFingerprint: 'compatibility-v1',
    });
    const launch: NonNullable<TrackedSession['spawnOptions']> = {
      directory: home, backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' },
      modelSelection: { v: 2, updatedAt: 1, ref: admission.selection },
      connectedAccountProviderAdmissionV1: admission,
    };
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(4242), pid: 4242,
      startedBy: 'daemon', happySessionId: 'session-1', spawnOptions: launch };
    const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(launch)!;
    await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: 4242, happySessionId: 'session-1', startedBy: 'daemon',
      processStartTimeMs: 10, respawn });
    const initial = (await readSessionMarker(tracked.trackingKey))!.respawn;
    expect(initial?.connectedAccountProviderAdmissionV1).toEqual(admission);
    const reattachedModel = async () => {
      const options = buildSpawnSessionOptionsFromRespawnDescriptorV1((await readSessionMarker(tracked.trackingKey))!.respawn!);
      expect(options?.connectedAccountProviderAdmissionV1).toBeUndefined();
      return [options?.modelSelection?.ref.modelId, options?.providerBindingMetadataV1?.model?.id];
    };
    const record = (modelId: string) => recordRunningModelBinding(tracked,
      { agentTargetKey, providerConnectionId: connectionId, modelId }, binding(modelId));

    const closeFirst = await record('first');
    expect(await reattachedModel()).toEqual(['first', 'first']);
    // A next model that fails to open closes before the running one.
    const closeFailed = await record('failed');
    await closeFailed();
    expect(await reattachedModel()).toEqual(['first', 'first']);
    // A next model that opens is recorded before the replaced one closes.
    const closeSecond = await record('second');
    await closeFirst();
    expect(await reattachedModel()).toEqual(['second', 'second']);
    // Picked while 'second' was still opening: a restart takes this newer choice, not the running model.
    const restarted = resolveSessionRuntimeSnapshot({ incomingOptions: tracked.spawnOptions!,
      trackedSpawnOptions: tracked.spawnOptions,
      persistedMetadata: { modelOverrideV1: { v: 1, modelId: 'picked-last', updatedAt: 2 } } });
    expect(restarted.snapshot.modelSelection?.value?.modelId).toBe('picked-last');
    await closeSecond();
    expect((await readSessionMarker(tracked.trackingKey))!.respawn).toEqual(initial);
    expect(tracked.spawnOptions).toEqual(launch);
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(home, { recursive: true, force: true });
  }
});

it('starts again on the model the Agent opened on, not on the one it was launched with', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-opened-model-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  vi.resetModules();
  try {
    const { keepOpenedModel, recordRunningModelBinding, startedOnManagedModel } = await import('./runningModelBinding');
    const { readSessionMarker, writeSessionMarker } = await import('../sessionRegistry');
    const { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions, buildSpawnSessionOptionsFromRespawnDescriptorV1 } =
      await import('../processSupervision/sessionRunnerRespawnDescriptor');
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const provider = (modelId: string) => ({ agentTargetKey, providerConnectionId: connectionId, modelId });
    const shared = { source: 'team_resource' as const, teamId: 'team', resourceId: 'shared', expectedResourceRevision: 3,
      deliveryMode: 'direct' as const, agentTargetKey, modelId: 'shared-model' };
    const onProvider = { modelSelection: { v: 1 as const, updatedAt: 1, ref: provider('first') }, providerBindingMetadataV1: binding('first') };
    const start = async (model: Partial<NonNullable<TrackedSession['spawnOptions']>>) => {
      const spawnOptions = { directory: home, backendTarget: { kind: 'backend' as const, backendId: 'opencode', sourceKind: 'built_in' as const }, ...model };
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(4242), pid: 4242, startedBy: 'daemon', happySessionId: 'session-1', spawnOptions };
      await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: 4242, happySessionId: 'session-1', startedBy: 'daemon', processStartTimeMs: 10,
        respawn: buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions)! });
      const next = async () => {
        const options = buildSpawnSessionOptionsFromRespawnDescriptorV1((await readSessionMarker(tracked.trackingKey))!.respawn!);
        return [options?.modelSelection?.ref, options?.providerBindingMetadataV1?.model?.id];
      };
      return { tracked, next };
    };

    // Away from the person's own Provider, to the Agent's own model or to a shared one.
    const native = await start(onProvider);
    await keepOpenedModel(native.tracked, { own: { providerConnectionId: null, modelId: 'native' } });
    expect(await native.next()).toEqual([{ agentTargetKey, providerConnectionId: null, modelId: 'native' }, undefined]);
    const toShared = await start(onProvider);
    await keepOpenedModel(toShared.tracked, { shared });
    expect(await toShared.next()).toEqual([shared, undefined]);

    // A connected account's model takes the shared one's place as well.
    const purpose = { consumer: { pluginId: 'acme.provider', localId: 'gateway' }, purpose: 'upstream' };
    const account = { source: 'connected_account' as const, purpose, endpointTemplateId: 'api', agentTargetKey, modelId: 'account-model' };
    const toAccount = await start({ modelSelection: { v: 2, updatedAt: 1, ref: shared } });
    const closeAccount = await recordRunningModelBinding(toAccount.tracked, account);
    await keepOpenedModel(toAccount.tracked, { connectedAccount: { purpose, modelId: 'account-model' } });
    await closeAccount();
    expect(await toAccount.next()).toEqual([account, undefined]);
    // Only a start on this computer's gateway needs a full start to leave its model.
    expect(startedOnManagedModel(toAccount.tracked)).toBe(false);
    expect(startedOnManagedModel((await start(onProvider)).tracked)).toBe(false);
    expect(startedOnManagedModel((await start({ modelSelection: { v: 2, updatedAt: 1, ref: account } })).tracked)).toBe(true);
    const runtimeBindingBasis = ProviderRuntimeBindingBasisV1Schema.parse({ v: 1, agentTargetKey, connectionId, contributionKey: 'acme.provider/gateway',
      deployment: { kind: 'managedLocal', implementationIdentity: purpose.consumer, purposeBindings: { v: 1, bindings: [] },
        managedRuntime: { kind: 'managed', dependencies: [], endpointTemplateIds: ['api'], connectedAccounts: [], requestAuthUses: [] } },
      endpoint: { endpointTemplateId: 'api', protocol: 'openai-chat', publicHeaders: {} }, runtimeCredentialTransport: null,
      prepared: { v: 1, materialization: 'spawnEnv' }, adapterVersion: 1,
      credentialAuthorization: { connectionSecurityFingerprint: 'connection', grantFingerprint: 'grant' },
      agentSupport: { acceptsProtocols: ['openai-chat'], required: { streaming: true }, credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
        authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] }, materialization: 'spawnEnv', applyPolicy: 'restart_session', supportsFreeformModelIds: true } });
    expect(startedOnManagedModel((await start({ ...onProvider, providerBindingMetadataV1: { ...binding('first'), runtimeBindingBasis } })).tracked)).toBe(true);

    // From a shared model to the person's own Provider: closing the runner doesn't bring the shared one back.
    const fromShared = await start({ modelSelection: { v: 2, updatedAt: 1, ref: shared },
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, teamId: 'team', resourceId: 'shared', expectedResourceRevision: 3,
        deliveryMode: 'direct', providerModelSelection: { agentTargetKey, modelId: 'shared-model' } }] });
    const closeOwn = await recordRunningModelBinding(fromShared.tracked, provider('own'), binding('own'));
    await keepOpenedModel(fromShared.tracked, { own: { providerConnectionId: connectionId, modelId: 'own' } });
    const closeFailed = await recordRunningModelBinding(fromShared.tracked, provider('failed'), binding('failed'));
    await closeFailed();
    expect(await fromShared.next()).toEqual([provider('own'), 'own']);
    await closeOwn();
    expect(await fromShared.next()).toEqual([provider('own'), 'own']);
    expect(fromShared.tracked.spawnOptions?.teamCredentialBindings).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(home, { recursive: true, force: true });
  }
});
