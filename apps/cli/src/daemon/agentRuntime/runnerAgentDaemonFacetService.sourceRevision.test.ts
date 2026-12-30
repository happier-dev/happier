import { expect, it } from 'vitest';
import { accountSettingsParse, ingestPluginManifestV2 } from '@happier-dev/protocol';
import { createExternalSessionHostOperationOwner } from '@/session/external/hostOperationOwner';
import { createExternalSessionFollowTargetHostOperation } from '@/session/external/followTargetHostOperation';
import { setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { resolveContributedAgentRoutingId } from '@/plugins/projection/registry/agentRoutingIdentity';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-claude/manifest';
import { createRunnerAgentDaemonFacetService } from './runnerAgentDaemonFacetService';
import {
  RunnerAgentDaemonFacetOperationV1Schema,
  RunnerAgentDaemonFacetResultV1Schema,
  type RunnerAgentDaemonFacetOperationV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonFacetProtocol';

it.each(['externalSession', 'providerSession'] as const)(
  'opens %s follow under the retained installed Agent routing identity',
  async kind => {
    const localAgentId = 'claude';
    const pluginId = 'example.installed-claude';
    const identity = { pluginId, localId: localAgentId };
    const agentId = resolveContributedAgentRoutingId({ ...identity, provenance: 'external' });
    const binding = createAgentSessionRunnerFactoryBinding({
      v: 1, pluginId, pluginVersion: PLUGIN_MANIFEST.version, agentId, localAgentId,
      sourceCustody: { kind: 'managed', immutableGenerationId: 'generation', installSource: 'localPath' },
      locator: { module: './agent/factory.js', export: 'createAgentRuntime', runtimeApiVersion: 1 },
      normalizedModulePath: 'agent/factory.js', loadMode: 'immutable-js',
    });
    const manifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!manifest.ok) throw new Error('Manifest unavailable');
    const definition = manifest.manifest.contributes.agents?.find(agent => agent.id === localAgentId);
    if (!definition) throw new Error('Agent unavailable');
    const agent = { id: agentId, identity, richDefinition: { provenance: 'external' as const, definition } };

    setActiveAccountSettingsSnapshot({
      source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'source-test',
    });
    const owner = createExternalSessionHostOperationOwner();
    const target = createExternalSessionFollowTargetHostOperation({
      machineId: 'machine',
      dependencies: {
        readAccount: async () => ({ connectedServicesV2: [] }),
        readConfiguredSettings: async () => new Map(),
        readActiveServerId: () => null,
      },
    });
    await owner.install({
      followTargetOperation: target,
      followOperation: {
        execute: async ({ providerOps, source, ref }) => {
          if (!providerOps?.pageTranscript) throw new Error('Missing runner provider');
          const page = await providerOps.pageTranscript({
            source, remoteSessionId: ref.remoteSessionId, direction: 'older', maxBytes: 4096, maxItems: 1,
          });
          return { status: 'following', startingCursor: page.tailCursor, subscription: { dispose() {} } };
        },
      },
    });
    const service = createRunnerAgentDaemonFacetService({
      machineId: 'machine', externalSessionHostOperationOwner: owner,
      authorizeCurrent: async () => true, authorizeActiveTurn: async () => true,
      resolveRetainedExternalSessionAgentContribution: async () => agent,
      snapshotVoiceAuthority: async () => ({ agentSourceCustody: binding.sourceCustody, providers: [] }),
      waitVoiceAuthorityRetired: async () => {},
    });
    const runner = { pid: 42, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64), snapshotIdentity: 'snapshot' };
    const dispatch = async (operation: RunnerAgentDaemonFacetOperationV1) => RunnerAgentDaemonFacetResultV1Schema.parse(
      await service.dispatch({ sessionId: 'session', runner, retainedAgent: binding,
        operation: RunnerAgentDaemonFacetOperationV1Schema.parse(operation) }),
    );
    const providerSessionId = 'native-session';
    const open = (requestedAgentId: string, followId: string) => dispatch({
      kind: 'external_session.follow.open', requestId: followId, followId, projection: 'terminal', initialReplay: true,
      target: kind === 'providerSession' ? { kind, agentId: requestedAgentId, providerSessionId } : {
        kind, ref: { agentId: requestedAgentId, remoteSessionId: providerSessionId, sourceId: 'claude-source' },
        source: { kind: 'claudeConfig' },
      },
    });
    try {
      const wrongAgent = resolveContributedAgentRoutingId({
        pluginId: 'example.other-claude', localId: localAgentId, provenance: 'external',
      });
      await expect(open(wrongAgent, 'other')).resolves.toMatchObject({
        kind: 'external_session.follow.open',
        result: { status: 'unavailable', code: 'plugin_external_follow_identity_mismatch' },
      });
      let result = await open(agentId, 'follow');
      while (result.kind === 'external_session.follow.provider_request') {
        const request = result.request;
        if ('remoteSessionId' in request) expect(request.remoteSessionId).toBe(providerSessionId);
        const response = request.kind === 'validateSource'
          ? { kind: request.kind, value: { ok: true as const, source: request.source } }
          : request.kind === 'resolveLinkIdentity'
            ? { kind: request.kind, value: { source: request.source, remoteSessionId: request.remoteSessionId, externalSessionMetadata: { linkData: {} } } }
            : request.kind === 'pageTranscript'
              ? { kind: request.kind, value: { items: [], nextCursor: null, tailCursor: 'native-tail', hasMore: false, truncated: false } }
              : null;
        if (!response) throw new Error('Unexpected provider request');
        result = await dispatch({
          kind: 'external_session.follow.next', requestId: 'next', followId: 'follow',
          providerResponse: { providerRequestId: result.providerRequestId, status: 'success', result: response },
        });
      }
      expect(result.kind).toBe('external_session.follow.open');
      if (result.kind !== 'external_session.follow.open') throw new Error('Expected the follow open result');
      expect(result.result, JSON.stringify(result.result)).toMatchObject({
        status: 'following', startingCursor: 'native-tail',
      });
    } finally {
      await service.dispose();
      await owner.retire();
      resetActiveAccountSettingsSnapshotForTests();
    }
  },
);
