import { join } from 'node:path';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { composeProviderBindingMaterialization } from '@/providers/spawn/compose';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createQwenAgentRuntime } from '../../../../../../../packages/plugins/qwen/src/agent/factory';
import { QWEN_PROVIDER_BINDING_ADAPTER } from '../../../../../../../packages/plugins/qwen/src/agent/providerBinding';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/qwen/src/manifest';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

describe('Qwen ACP Provider binding', () => {
  it.each(['selected-settings', 'missing-key', 'team-responses', 'team-responses-refused'] as const)('opens against the measured Qwen peer (%s)', async mode => {
    await withTempDir('acp-qwen-provider-', async directory => {
      const sessionId = 'qwen-provider-fixture';
      const signal = new AbortController().signal;
      const endpoint = 'http://127.0.0.1:8000/v1';
      const key = 'fixture-selected-key';
      const responses = mode === 'team-responses' || mode === 'team-responses-refused';
      const protocol = responses ? 'openai-responses' : 'openai-chat';
      const transport = { id: 'fixture-runtime-key', protocols: [protocol], uses: ['runtime'],
        destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } } as const;
      const model = { id: responses ? 'muse-spark-1.3-contributor' : 'qwen-custom', name: 'Selected model' };
      const materialization = QWEN_PROVIDER_BINDING_ADAPTER.materialize({
        v: 1, prepared: { v: 1, materialization: 'configFile' },
        binding: { v: 1, agentTargetKey: 'agent:happier.agent.qwen/qwen', contributionKey: null,
          selection: { connectionId: 'fixture-provider', model }, runtimeCredentialTransport: transport,
          endpoint: { endpointTemplateId: 'custom', normalizedUrl: endpoint, protocol, publicHeaders: {} },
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
        const selected = ${JSON.stringify(model.id)};
        const nativeId = selected + (${responses} ? '(openai-responses)' : '(openai)');
        const configOptions = [{id:'model',name:'Model',category:'model',type:'select',currentValue:nativeId,
          options:[{value:nativeId,name:selected}]}];
        for await (const line of createInterface({input:process.stdin})) {
          const {id,method,params} = JSON.parse(line);
          if (id === undefined) continue;
          let result = {};
          let error;
          if (method === 'initialize') result = {protocolVersion:1,agentCapabilities:{},authMethods};
          if (method === 'session/new') {
            const path = process.env.QWEN_CODE_SYSTEM_SETTINGS_PATH;
            const entry = path && JSON.parse(readFileSync(path,'utf8')).modelProviders.openai[0];
            const authType = process.argv[process.argv.indexOf('--auth-type') + 1];
            const modelId = process.argv[process.argv.indexOf('--model') + 1];
            if (authType !== 'openai' || modelId !== selected) throw new Error('Wrong Qwen arguments');
            if (!entry || !process.env[entry.envKey]) {
              error = {code:-32000,message:entry
                ? "Authentication required: Authentication failed: Missing credentials for modelProviders model 'qwen-custom'. Current configured envKey: 'HAPPIER_QWEN_PROVIDER_API_KEY'. Set that environment variable, or update modelProviders.openai[].envKey."
                : "Authentication required: Authentication failed: Missing API key for openai auth. Current model: 'qwen-custom', baseUrl: '(default)'. Provide an API key via settings (security.auth.apiKey), or set the environment variable 'OPENAI_API_KEY'.",
                data:{authMethods}};
            } else {
              if (entry.id !== modelId || entry.baseUrl !== ${JSON.stringify(endpoint)} || process.env[entry.envKey] !== ${JSON.stringify(key)}) {
                throw new Error('Wrong Qwen binding');
              }
              if (${responses} && entry.wireApi !== 'responses') throw new Error('Wrong Qwen wire API');
              result = {sessionId:'qwen-native-session', configOptions};
            }
          }
          if (method === 'session/set_config_option') {
            if (params.configId !== 'model') throw new Error('Wrong Qwen config option');
            // Qwen Code 0.29.4 advertises the Responses-specific selector and refuses the Chat selector.
            if (params.value !== nativeId || ${mode === 'team-responses-refused'}) {
              const authType = params.value === nativeId ? 'openai-responses' : 'openai';
              error = {code:-32602,message:"Invalid params: Model '" + selected + "' not found for authType '" + authType + "'"};
            } else {
              result = {configOptions};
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
          async openExecutionRunConversationV1() { throw new Error('Unexpected Run'); } } },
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
          ...(responses ? { configuration: { mode: { value: null, updatedAtMs: 1 },
            model: { value: model.id, updatedAtMs: 1, selectionSource: 'explicit' },
            permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {} } } : {}),
          providerBinding: { ...(responses ? { source: { kind: 'team_resource' as const,
            resourceId: 'fixture-team-resource', resourceRevision: 1 } } : { connectionId: 'fixture-provider' }), model,
            upstream: { protocol, normalizedUrl: endpoint, credential: 'apiKey' },
            materialization: composed.launchMaterialization },
          launchEnvironment: { values, unset } }, fixture.context);
        if (mode === 'selected-settings' || mode === 'team-responses') {
          const session = await opening;
          await session.dispose();
        } else if (mode === 'missing-key') {
          const error = await Promise.resolve(opening).catch((failure: unknown) => failure);
          expect(error).toMatchObject({ diagnostic: { code: 'provider_endpoint_auth_required',
            details: { source: 'auth_error', failureCause: { phase: 'authentication',
              failureReason: 'authentication_required', providerErrorCode: -32000 } } } });
          expect(JSON.stringify(error)).not.toContain('HAPPIER_QWEN_PROVIDER_API_KEY');
        } else {
          const error = await Promise.resolve(opening).catch((failure: unknown) => failure);
          expect(error).toMatchObject({ diagnostic: { code: 'acp_configuration_update_failed' } });
          expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error }).failureCause)
            .toMatchObject({ code: 'native_model_not_selectable', phase: 'turn_start',
              failureReason: 'model_selection_required', providerErrorCode: -32602 });
          expect(JSON.stringify(error)).not.toContain(model.id);
        }
      } finally {
        composed.cleanup?.();
        await fixture.dispose();
      }
    });
  });
});
