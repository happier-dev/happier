import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/grok/src/manifest';
import { createGrokAgentRuntime } from '../../../../../../../packages/plugins/grok/src/agent/runtime/factory';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionRuntimeModelsPublisher } from '@/agent/runtime/controls/sessionRuntimeModelsPublisher';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';
import { createManagedSessionHookControl } from '@/session/actions/externalSessions/pluginSessionHookManagementHost';

it.each([
  { version: null, supportsModes: false, modes: [] },
  { version: '2.0.15', supportsModes: false, modes: [] },
  { version: '2.0.15', supportsModes: true, modes: ['default', 'plan', 'ask'] },
])('uses the Grok peer’s workflow contract ($version, set mode: $supportsModes)', async ({ version, supportsModes, modes }) => {
  await withTempDir('grok-session-workflow-', async directory => {
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'grok-workflow.mjs', source: `
      import { createInterface } from 'node:readline';
      let activeMode = 'default';
      const send = (message) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\\n');
      for await (const line of createInterface({ input: process.stdin })) {
        const {id, method, params} = JSON.parse(line);
        if (id === undefined) continue;
        let result = {};
        if (method === 'initialize') result = {protocolVersion:1, agentCapabilities:{}, authMethods:[{id:'cached_token',name:'Subscription'}],
          _meta:{grokShell:true, agentVersion:${JSON.stringify(version)}}};
        if (method === 'session/new') result = {sessionId:'native-grok-workflow'};
        if (method === 'session/set_mode') {
          if (!${JSON.stringify(supportsModes)} || params.sessionId !== 'native-grok-workflow'
              || !['default','plan','ask'].includes(params.modeId)) {
            send({id,error:{code:-32601,message:'Mode not supported'}});
            continue;
          }
          activeMode = params.modeId;
        }
        if (method === 'session/prompt') {
          send({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',
            content:{type:'text',text:activeMode}}}});
          result = {stopReason:'end_turn'};
        }
        send({id,result});
      }
    ` });
    const signal = new AbortController().signal;
    const sessionId = 'grok-workflow-session';
    const publications = createNativeAgentSessionPublications({ agentId: 'grok', session: null,
      signal, isCurrent: () => true, supportsInFlightSteer: false });
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: PLUGIN_MANIFEST.id, agentId: 'grok', signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'grok-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: publications.services.models, modes: publications.services.modes,
    };
    const agent = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.find(value => value.id === 'grok'));
    const context = createAcpSessionRuntimeContextFixture({ agent, pluginId: PLUGIN_MANIFEST.id, sessionId, directory, signal, publications,
      protocols: { acp: { open: (request, options) => createPublicAcpSession(request, options, dependencies),
        async openExecutionRunConversationV1() { throw new Error('Unexpected finite request'); } } } });
    const configuration = { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 1 }, options: {} };
    try {
      const factory = await createGrokAgentRuntime({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'grok' }, signal });
      const session = await factory.sessions!.open({ kind: 'create', sessionId, cwd: directory, configuration,
        launchEnvironment: { values: { GROK_CONNECTED_ACCOUNT_MODE: 'subscription' }, unset: [] } }, context.context);
      const events: AgentSessionRuntimeEvent[] = [];
      const subscription = session.watch(event => events.push(event));
      const observePrompt = async (id: string, expectedMode: string) => {
        events.length = 0;
        await session.send({ inputIds: [id], input: { text: 'Observe native mode' }, delivery: { kind: 'newTurn', turnId: id } });
        await expect.poll(() => events.find(event => event.kind === 'turn-complete')).toBeDefined();
        expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', text: expectedMode }));
      };
      try {
        if (!session.updateConfiguration) throw new Error('Grok Session configuration is unavailable');
        expect(publications.modesSource.read().modes?.map(mode => mode.id) ?? []).toEqual(modes);
        const plan = { ...configuration, mode: { value: 'plan', updatedAtMs: 2 } };
        if (!supportsModes) {
          await expect(session.updateConfiguration(plan)).resolves.toMatchObject({ status: 'rejected' });
          await observePrompt('build-without-catalog', 'default');
          return;
        }
        await expect(session.updateConfiguration(plan)).resolves.toMatchObject({ status: 'applied' });
        await observePrompt('in-plan', 'plan');
        const ask = { ...plan, mode: { value: 'ask', updatedAtMs: 3 } };
        await expect(session.updateConfiguration(ask)).resolves.toMatchObject({ status: 'applied' });
        await observePrompt('in-ask', 'ask');
        await expect(session.updateConfiguration({ ...ask, mode: { value: null, updatedAtMs: 4 } }))
          .resolves.toMatchObject({ status: 'applied' });
        await observePrompt('back-in-build', 'default');
      } finally { subscription.dispose(); await session.dispose(); }
    } finally { await context.dispose(); }
  });
});

it.each(['direct', 'wrapped-empty'] as const)('manages the opened Grok Session hooks over vendor ACP (%s response)', async (shape) => {
  await withTempDir('grok-session-hooks-', async directory => {
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'grok-hooks.mjs', source: `
      import { createInterface } from 'node:readline';
      let disabled = false;
      for await (const line of createInterface({ input: process.stdin })) {
        const {id, method, params} = JSON.parse(line);
        if (id === undefined) continue;
        let result = {};
        if (method === 'initialize') result = {protocolVersion:1, agentCapabilities:{}, authMethods:[{id:'cached_token',name:'Subscription'}]};
        if (method === 'session/new') result = {sessionId:'native-hook-session'};
        if (method.startsWith('_x.ai/hooks/') && params.sessionId !== 'native-hook-session') throw new Error('Wrong native Session');
        if (method === '_x.ai/hooks/list') result = ${shape === 'wrapped-empty'} ? {result:{projectTrusted:true, hooks:[]}} : {projectTrusted:true, hooks:[{
          name:'global/check:pre_tool_use[0].hooks[0]', sourceDir:'/fixture/hooks', event:'pre_tool_use', disabled,
          command:'/fixture/private-command', pinned:false,
        }]};
        if (method === '_x.ai/hooks/action') {
          if (params.action.hook_name !== 'global/check:pre_tool_use[0].hooks[0]' || params.action.type !== 'disable') throw new Error('Wrong vendor action');
          disabled = true;
          result = {status:'success', message:'disabled', requiresReload:false, requiresRestart:false};
        }
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');
      }
    ` });
    const signal = new AbortController().signal;
    const publications = createNativeAgentSessionPublications({ agentId: 'grok', session: null,
      signal, isCurrent: () => true, supportsInFlightSteer: false });
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: PLUGIN_MANIFEST.id, agentId: 'grok', signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'grok-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: publications.services.models, modes: publications.services.modes,
    };
    const agent = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.find(value => value.id === 'grok'));
    const sessionId = 'grok-hook-session';
    const context = createAcpSessionRuntimeContextFixture({ agent, pluginId: PLUGIN_MANIFEST.id,
      sessionId, directory, signal, publications,
      protocols: { acp: { open: (request, options) => createPublicAcpSession(request, options, dependencies),
        async openExecutionRunConversationV1() { throw new Error('Unexpected finite request'); } } } });
    try {
      const factory = await createGrokAgentRuntime({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'grok' }, signal });
      const session = await factory.sessions!.open({ kind: 'create', sessionId, cwd: directory,
        launchEnvironment: { values: { GROK_CONNECTED_ACCOUNT_MODE: 'subscription' }, unset: [] } }, context.context);
      try {
        expect(session.managedSessionHooks).toBeDefined();
        const control = createManagedSessionHookControl({ sessionId, operations: session.managedSessionHooks! });
        const hookId = 'global/check:pre_tool_use[0].hooks[0]';
        const initial = await control({ operation: 'list' });
        if (shape === 'wrapped-empty') {
          expect(initial).toMatchObject({ ok: true, sessionId, hooks: [] });
          return;
        }
        expect(initial).toMatchObject({ ok: true, sessionId, hooks: [{ id: hookId, enabled: true, scope: 'user' }] });
        expect(JSON.stringify(initial)).not.toContain('/fixture/private-command');
        await expect(control({ operation: 'set_enabled', hookId, enabled: false }))
          .resolves.toMatchObject({ ok: true, sessionId, hookId, enabled: false, restartRequired: false });
        await expect(control({ operation: 'list' })).resolves.toMatchObject({ ok: true, hooks: [{ id: hookId, enabled: false }] });
      } finally { await session.dispose(); }
    } finally { publications.dispose(); await context.dispose(); }
  });
});

it.each([
  { mode: 'subscription', configChoices: false, catalogPresent: true },
  { mode: 'api-key', configChoices: false, catalogPresent: true },
  { mode: 'provider-binding', configChoices: false, catalogPresent: false },
  { mode: 'subscription', configChoices: true, catalogPresent: true },
  { mode: 'subscription', configChoices: false, catalogPresent: false },
] as const)('authenticates $mode while preserving native prompts and model controls (config choices: $configChoices, catalog present: $catalogPresent)', async ({ mode, configChoices, catalogPresent }) => {
  await withTempDir('grok-default-model-', async directory => {
    const capture = join(directory, 'requests.json');
    // Only the native process is fake. The Grok factory, shared ACP model
    // update/acknowledgement, prompt delivery and publications remain real.
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'grok.mjs', source: `
      import { createInterface } from 'node:readline';
      import { writeFileSync } from 'node:fs';
      let currentModelId = 'native-default'; const requests = [];
      const configOptions = () => [{id:'model',category:'model',name:'Model',type:'select',currentValue:currentModelId,
        options:[{group:'native',name:'Native',options:[{value:'native-default',name:'Native default'},{value:'native-next',name:'Native next'}]}]}];
      for await (const line of createInterface({ input:process.stdin })) {
        const r = JSON.parse(line); if (r.id === undefined) continue;
        requests.push({ method:r.method, params:r.params, currentModelId });
        writeFileSync(${JSON.stringify(capture)}, JSON.stringify(requests));
        let result = {};
        if (r.method === 'initialize') result = { protocolVersion:1, agentCapabilities:{},
          authMethods:${JSON.stringify(mode === 'provider-binding' ? [{id:'xai.api_key',name:'API key'}] : [{id:'cached_token',name:'Subscription'},{id:'xai.api_key',name:'API key'}])},
          _meta:{defaultAuthMethodId:'xai.api_key'} };
        if (r.method === 'authenticate' && ${mode === 'provider-binding'} && process.env.XAI_API_KEY !== 'selected-fixture-key') throw new Error('Selected Provider key missing');
        if (r.method === 'session/new') result = { sessionId:'native-grok',
          ...(${catalogPresent} ? {models:{ currentModelId,
            availableModels:[{modelId:'native-default',name:'Native default'},{modelId:'native-next',name:'Native next'}] }} : {}),
          ...(${configChoices} ? {configOptions:configOptions()} : {}) };
        if (r.method === 'session/set_model') {
          currentModelId = r.params.modelId; result = { _meta:{model:{Ok:currentModelId}} };
        }
        if (r.method === 'session/set_config_option') {
          currentModelId = r.params.value; result = {configOptions:configOptions()};
        }
        if (r.method === 'session/prompt') {
          if (${mode === 'provider-binding'}) {
            // Grok 1.0.77 logs denied auxiliary Chat requests before the selected model ends the prompt.
            process.stderr.write('2026-12-06T22:09:33Z ERROR chat/completions API error status=403 Forbidden error_message=invalid_request_error: Owned local model refusal body_preview={"error":{"code":"model_not_allowed"}} model_id=grok-4.6\\n');
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          result = {stopReason:'end_turn'};
        }
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');
      }
    ` });
    const signal = new AbortController().signal;
    const publications = createNativeAgentSessionPublications({ agentId:'grok', session:null,
      signal, isCurrent:() => true, supportsInFlightSteer:false });
    const dependencies: PublicAcpComposerDependencies = {
      pluginId:PLUGIN_MANIFEST.id, agentId:'grok', signal, isCurrent:() => true,
      systemTools:{ resolve:async () => ({toolId:'grok-cli',launch:{kind:'binary',executablePath:process.execPath,args:[script]}}) },
      ...(mode === 'provider-binding' ? { resolveHostLaunch: async () => ({ command:process.execPath, args:[script],
        env:{XAI_API_KEY:'selected-fixture-key'}, unsetEnv:[], timeouts:{} }) } : {}),
      interactions:{async request() {throw new Error('Unexpected interaction');}},
      media:{async registerSourceRoot() {throw new Error('Unexpected media');}},
      models:publications.services.models, modes:publications.services.modes,
    };
    const agent = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.find(value => value.id === 'grok'));
    const context = createAcpSessionRuntimeContextFixture({ agent, pluginId:PLUGIN_MANIFEST.id,
      sessionId:'grok-model-session', directory, signal, publications,
      protocols:{acp:{open:(request,options) => createPublicAcpSession(request,options,dependencies),
        async openExecutionRunConversationV1() {throw new Error('Unexpected finite request');}}} });
    let metadata = createTestMetadata({ sessionModelsV1: { v: 1, agentId: 'grok', updatedAt: 1,
      currentModelId: 'native-default', availableModels: [{id:'old-global',name:'Previous global catalog'}] } });
    const publisher = catalogPresent || mode === 'provider-binding' ? null : createSessionRuntimeModelsPublisher({
      agentId: 'grok', source: publications.modelsSource,
      session: { getMetadataSnapshot: () => metadata,
        updateMetadataAsCurrentPublisher: updater => { metadata = updater(metadata); },
        on() {}, off() {}, },
    });
    const factory = await createGrokAgentRuntime({plugin:{id:PLUGIN_MANIFEST.id,version:PLUGIN_MANIFEST.version},agent:{id:'grok'},signal});
    try {
      if (!factory.sessions) throw new Error('Grok sessions unavailable');
      const session = await factory.sessions.open({kind:'create',sessionId:'grok-model-session',cwd:directory,
        ...(mode === 'provider-binding' ? { providerBinding:{ connectionId:'selected-provider',
          upstream:{protocol:'openai-chat',normalizedUrl:'https://provider.example/v1',credential:'apiKey'},
          model:{id:'native-default',name:'Native default'},materialization:{v:1,kind:'spawnEnv'} } }
          : { launchEnvironment:{values:{GROK_CONNECTED_ACCOUNT_MODE:mode},unset:[]} })},context.context);
      const events: AgentSessionRuntimeEvent[] = [];
      const watch = session.watch(event => events.push(event));
      try {
        if (catalogPresent) expect(publications.modelsSource.read().currentModelId).toBe('native-default');
        if (mode !== 'provider-binding') expect.soft(publications.modelsSource.read().models).toEqual([]);
        if (publisher) {
          await publisher.flush();
          expect(metadata.sessionModelsV1).toMatchObject({ currentModelId: 'native-default', availableModels: [] });
        }
        await session.send({inputIds:['first'],input:{text:'Use the native default'},delivery:{kind:'newTurn',turnId:'first'}});
        await expect.poll(() => events.find(event => (event.kind === 'turn-complete' || event.kind === 'turn-failed')
          && event.turnId === 'first')).toMatchObject({ kind: 'turn-complete' });
        if (!catalogPresent) {
          const requests = JSON.parse(await readFile(capture,'utf8')) as Array<{method:string;params:{methodId?:string};currentModelId:string}>;
          expect(requests.filter(request => request.method === 'authenticate').map(request => request.params.methodId))
            .toEqual([mode === 'subscription' ? 'cached_token' : 'xai.api_key']);
          expect(requests.filter(request => request.method === 'session/prompt').map(request => request.currentModelId)).toEqual(['native-default']);
          return;
        }
        const updated = await session.updateConfiguration?.({model:{value:'native-next',updatedAtMs:1,selectionSource:'explicit'},
          mode:{value:null,updatedAtMs:0},permissionIntent:{value:null,updatedAtMs:0},options:{}});
        expect(updated).toMatchObject({status:'applied'});
        await session.send({inputIds:['next'],input:{text:'Use the changed model'},delivery:{kind:'newTurn',turnId:'next'}});
        await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'next')).toBe(true);
        const requests = JSON.parse(await readFile(capture,'utf8')) as Array<{method:string;params:{methodId?:string};currentModelId:string}>;
        expect(requests.filter(request => request.method === 'authenticate').map(request => request.params.methodId))
          .toEqual([mode === 'subscription' ? 'cached_token' : 'xai.api_key']);
        expect(requests.filter(request => request.method === 'session/prompt').map(request => request.currentModelId))
          .toEqual(['native-default','native-next']);
        expect(publications.modelsSource.read().currentModelId).toBe('native-next');
        expect(publications.modelsSource.read().models).toEqual([]);
        if (configChoices) {
          const options = events.filter(event => event.kind === 'config-options').at(-1);
          expect(options).toMatchObject({configOptions:[{id:'model',currentValue:'native-next',options:[],groups:[]}]});
        }
      } finally {watch.dispose(); await session.dispose();}
    } finally {publisher?.dispose(); publications.dispose(); await context.dispose();}
  });
});
