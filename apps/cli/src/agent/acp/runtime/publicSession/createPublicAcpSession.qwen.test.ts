import { join } from 'node:path';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { composeProviderBindingMaterialization } from '@/providers/spawn/compose';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createQwenAgentRuntime } from '../../../../../../../packages/plugins/qwen/src/agent/factory';
import { QWEN_PROVIDER_BINDING_ADAPTER } from '../../../../../../../packages/plugins/qwen/src/agent/providerBinding';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/qwen/src/manifest';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

describe('Qwen ACP Provider binding', () => {
  it.each(['selected-settings', 'missing-key'] as const)('opens against the measured Qwen peer (%s)', async mode => {
    await withTempDir('acp-qwen-provider-', async directory => {
      const sessionId = 'qwen-provider-fixture';
      const signal = new AbortController().signal;
      const endpoint = 'http://127.0.0.1:8000/v1';
      const key = 'fixture-selected-key';
      const transport = { id: 'fixture-runtime-key', protocols: ['openai-chat'], uses: ['runtime'],
        destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } } as const;
      const model = { id: 'qwen-custom', name: 'Selected model' };
      const materialization = QWEN_PROVIDER_BINDING_ADAPTER.materialize({
        v: 1, prepared: { v: 1, materialization: 'configFile' },
        binding: { v: 1, agentTargetKey: 'agent:happier.agent.qwen/qwen', contributionKey: null,
          selection: { connectionId: 'fixture-provider', model }, runtimeCredentialTransport: transport,
          endpoint: { endpointTemplateId: 'custom', normalizedUrl: endpoint, protocol: 'openai-chat', publicHeaders: {} },
          compatibilityFingerprint: 'pcf1:qwen-fixture' },
        credential: { kind: 'apiKey', transport, value: key },
      });
      const composed = await composeProviderBindingMaterialization({
        materializationBaseDir: join(directory, 'providers'), materialization,
      });
      const script = writeAcpTestAgentScript({ dir: directory, fileName: 'qwen.mjs', source: `
        import { readFileSync } from 'node:fs';
        import { createInterface } from 'node:readline';
        const authMethods = [{id:'openai',name:'Use OpenAI API key',description:'Requires setting the OPENAI_API_KEY environment variable',
          _meta:{type:'terminal',args:['--auth-type=openai']}}];
        for await (const line of createInterface({input:process.stdin})) {
          const {id,method} = JSON.parse(line);
          if (id === undefined) continue;
          let result = {};
          let error;
          if (method === 'initialize') result = {protocolVersion:1,agentCapabilities:{},authMethods};
          if (method === 'session/new') {
            const path = process.env.QWEN_CODE_SYSTEM_SETTINGS_PATH;
            const entry = path && JSON.parse(readFileSync(path,'utf8')).modelProviders.openai[0];
            const authType = process.argv[process.argv.indexOf('--auth-type') + 1];
            const modelId = process.argv[process.argv.indexOf('--model') + 1];
            if (authType !== 'openai' || modelId !== ${JSON.stringify(model.id)}) throw new Error('Wrong Qwen arguments');
            if (!entry || !process.env[entry.envKey]) {
              error = {code:-32000,message:entry
                ? "Authentication required: Authentication failed: Missing credentials for modelProviders model 'qwen-custom'. Current configured envKey: 'HAPPIER_QWEN_PROVIDER_API_KEY'. Set that environment variable, or update modelProviders.openai[].envKey."
                : "Authentication required: Authentication failed: Missing API key for openai auth. Current model: 'qwen-custom', baseUrl: '(default)'. Provide an API key via settings (security.auth.apiKey), or set the environment variable 'OPENAI_API_KEY'.",
                data:{authMethods}};
            } else {
              if (entry.id !== modelId || entry.baseUrl !== ${JSON.stringify(endpoint)} || process.env[entry.envKey] !== ${JSON.stringify(key)}) {
                throw new Error('Wrong Qwen binding');
              }
              result = {sessionId:'qwen-native-session'};
            }
          }
          process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...(error ? {error} : {result})})+'\\n');
        }
      ` });
      const publications = createNativeAgentSessionPublications({ agentId: 'qwen', session: null,
        signal, isCurrent: () => true, supportsInFlightSteer: false });
      const dependencies: PublicAcpComposerDependencies = {
        pluginId: PLUGIN_MANIFEST.id, agentId: 'qwen', signal, isCurrent: () => true,
        systemTools: { resolve: async () => ({ toolId: 'qwen-cli',
          launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
        interactions: { async request() { throw new Error('Unexpected interaction'); } },
        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
        models: publications.services.models, modes: publications.services.modes,
      };
      const agent = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.find(value => value.id === 'qwen'));
      const services = createUnavailablePluginServices();
      const fixture = createAcpSessionRuntimeContextFixture({
        agent, pluginId: PLUGIN_MANIFEST.id, sessionId, directory, signal, publications,
        services: { ...services, connectedAccounts: { ...services.connectedAccounts, async getBinding() { return null; } } },
        protocols: { acp: { open: (request, options) => createPublicAcpSession(request, options, dependencies),
          async openExecutionRunV1() { throw new Error('Unexpected Run'); } } },
      });
      try {
        const factory = await createQwenAgentRuntime({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
          agent: { id: 'qwen' }, signal });
        const values: Record<string, string> = {};
        const unset: string[] = [];
        for (const { name, value } of composed.providerEnvironmentOverlay) {
          if (value === null || mode === 'missing-key') unset.push(name);
          else values[name] = value;
        }
        const opening = factory.sessions!.open({ kind: 'create', sessionId, cwd: directory,
          providerBinding: { connectionId: 'fixture-provider', model,
            upstream: { protocol: 'openai-chat', normalizedUrl: endpoint, credential: 'apiKey' },
            materialization: composed.launchMaterialization },
          launchEnvironment: { values, unset } }, fixture.context);
        if (mode === 'selected-settings') {
          const session = await opening;
          await session.dispose();
        } else {
          const error = await opening.catch((failure: unknown) => failure);
          expect(error).toMatchObject({ diagnostic: { code: 'provider_endpoint_auth_required',
            details: { source: 'auth_error', failureCause: { phase: 'authentication',
              failureReason: 'authentication_required', providerErrorCode: -32000 } } } });
          expect(JSON.stringify(error)).not.toContain('HAPPIER_QWEN_PROVIDER_API_KEY');
        }
      } finally {
        composed.cleanup?.();
        await fixture.dispose();
      }
    });
  });
});
