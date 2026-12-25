import { describe, expect, it } from 'vitest';
import type { AgentSessionModelsSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';
import { OPENCODE_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../../packages/plugins/opencode/src/agent/providerBinding/adapter.js';
import { createOpenCodeServerRuntimeAssembly } from '../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.js';
import { createContextFixture } from '../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit.js';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';

describe('OpenCode Provider native model readback', () => {
  it.each(['v1', 'v2'] as const)('publishes native evidence rather than configured dispatch on %s create and resume', async dialect => {
    const prepared = OPENCODE_PROVIDER_BINDING_ADAPTER_V1.prepare({ v: 1,
      agentTargetKey: 'backend:opencode:built_in', connectionId: 'pc_native_readback' });
    const materialized = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({ v: 1, prepared,
      binding: { v: 1, agentTargetKey: 'backend:opencode:built_in',
        selection: { connectionId: 'pc_native_readback', model: { id: 'vendor/configured-x', name: 'Configured X' } },
        contributionKey: 'happier.provider.openrouter/openrouter',
        endpoint: { endpointTemplateId: 'chat', protocol: 'openai-chat', normalizedUrl: 'https://gateway.example.test/v1', publicHeaders: {} },
        runtimeCredentialTransport: null, compatibilityFingerprint: 'pcf1:native-readback' }, credential: { kind: 'none' } });
    if (materialized.kind !== 'spawnEnv') throw new Error('Expected native config in the environment');
    for (const kind of ['create', 'resume'] as const) {
      let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
      const turns: Array<{ userId: string; answer?: { providerID: string; modelID: string } }> = [];
      let inventoryReads = 0;
      const snapshots: AgentSessionModelsSnapshot[] = [];
      const publications = createNativeAgentSessionPublications({ agentId: 'opencode', session: null,
        signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: false });
      const subscription = publications.modelsSource.subscribe(snapshot => snapshots.push(snapshot));
      const emit = () => {
        if (!stream) throw new Error('Native stream unavailable');
        stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(dialect === 'v2'
          ? { type: 'session.execution.succeeded', data: { sessionID: 'oc-readback' } }
          : { type: 'session.idle', properties: { sessionID: 'oc-readback' } })}\n\n`));
      };
      const ctx = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49217', managedServerRequest: async input => {
        const path = input.pathAndQuery.split('?')[0]!;
        if (path.endsWith('/event')) return { ok: true, status: 200, headers: { 'content-type': 'text/event-stream' },
          body: new ReadableStream<Uint8Array>({ start(controller) { stream = controller;
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(dialect === 'v2'
              ? { type: 'server.connected', data: {} } : { type: 'server.connected', properties: {} })}\n\n`));
            input.signal?.addEventListener('abort', () => controller.close(), { once: true }); } }) };
        const body = input.body ? JSON.parse(new TextDecoder().decode(input.body)) : {};
        const isPrompt = input.method === 'POST' && (path.endsWith('/prompt') || path.endsWith('/message'));
        const userId: string = body.id ?? body.messageID ?? `native-user-${turns.length + 1}`;
        if (isPrompt) turns.push({ userId });
        if (path === '/provider' || path === '/api/provider' || path === '/api/model') inventoryReads++;
        const messages = turns.flatMap(({ userId, answer }, index) => {
          const id = `assistant-readback-${index}`;
          const at = 1_792_886_400_000 + index * 10_000;
          if (dialect === 'v2') return [
            { id: userId, type: 'user', text: 'Read native model', time: { created: new Date(at).toISOString() } },
            ...(answer ? [{ id, type: 'assistant', model: { providerID: answer.providerID, id: answer.modelID },
              content: [{ type: 'text', text: 'Native answer' }], finish: 'stop',
              time: { created: new Date(at + 1000).toISOString(), completed: new Date(at + 1500).toISOString() } }] : [])];
          return [{ info: { id: userId, role: 'user', sessionID: 'oc-readback', time: { created: at } }, parts: [{ type: 'text', text: 'Read native model' }] },
            ...(answer ? [{ info: { id, role: 'assistant', sessionID: 'oc-readback', parentID: userId, ...answer,
              finish: 'stop', time: { created: at + 1000, completed: at + 1500 } }, parts: [{ type: 'text', text: 'Native answer' }] }] : [])];
        });
        const data = path.endsWith('/message') && input.method === 'GET' ? messages
          : path === '/session' || path === '/api/session' || path.endsWith('/oc-readback') ? { id: 'oc-readback', agent: 'build' }
            : path.endsWith('/agent') ? [{ id: 'build', name: 'build', mode: 'primary' }]
              : path.endsWith('/config') ? { model: `${prepared.adapterBindingKey}/vendor/configured-x` }
                : isPrompt ? { id: userId } : [];
        return { ok: true, status: 200, headers: { 'content-type': 'application/json' },
          body: new Response(JSON.stringify(dialect === 'v2' ? { data } : data)).body };
      } });
      const assembly = await createOpenCodeServerRuntimeAssembly({ ctx, directory: '/repo', happierSessionId: 'happy-readback', endpoint: { mode: 'managed-spawn' },
        env: Object.fromEntries(materialized.env.flatMap(({ name, value }) => value === null ? [] : [[name, value]])),
        models: publications.services.models,
        request: { kind, sessionId: 'happy-readback', cwd: '/repo', ...(kind === 'resume' ? { providerSessionId: 'oc-readback' } : {}),
          configuration: { model: { value: null, updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: null, updatedAtMs: 0 },
            options: { opencodeCliGeneration: { value: dialect, updatedAtMs: 1 } } },
          providerBinding: { connectionId: 'pc_native_readback', model: { id: 'vendor/configured-x', name: 'Configured X' },
            upstream: { protocol: 'openai-chat', normalizedUrl: 'https://gateway.example.test/v1', credential: 'none' },
            materialization: { v: 1, kind: 'spawnEnv' } } } });
      try {
        expect(snapshots.at(-1)?.currentModelId).toBeNull();
        await expect(assembly.runtime.send({ inputIds: ['readback-input'], input: { text: 'Read native model' }, delivery: { kind: 'newTurn', turnId: 'readback-turn' } })).resolves.toEqual({ status: 'admitted' });
        expect(snapshots.at(-1)?.currentModelId).toBeNull();
        turns.at(-1)!.answer = { providerID: 'actual-provider', modelID: 'native-y' };
        emit();
        await expect.poll(() => snapshots.at(-1)?.currentModelId).toBe('actual-provider/native-y');
        // The Session claims no list of its own: the Account's list stays as it is.
        expect(snapshots.at(-1)).toMatchObject({ models: [], observedAt: 0 });
        if (!('updateConfiguration' in assembly.runtime) || !assembly.runtime.updateConfiguration) throw new Error('Session configuration unavailable');
        await assembly.runtime.updateConfiguration({ model: { value: 'vendor/configured-x', updatedAtMs: 2 }, mode: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: null, updatedAtMs: 0 }, options: {} });
        expect(snapshots.at(-1)?.currentModelId).toBe('actual-provider/native-y');
        // Only the turn that runs says which model answers it; the turns before it are history.
        const answerWith = async (turn: string, model: { providerID: string; modelID: string }, shown: string) => {
          await expect.poll(() => assembly.runtime.send({ inputIds: [`${turn}-input`], input: { text: 'Read native model' },
            delivery: { kind: 'newTurn', turnId: `${turn}-turn` } })).toEqual({ status: 'admitted' });
          turns.at(-1)!.answer = model;
          emit();
          await expect.poll(() => snapshots.at(-1)?.currentModelId).toBe(shown);
        };
        await answerWith('unrelated', { providerID: 'unrelated-private-provider', modelID: 'vendor/configured-x' },
          'unrelated-private-provider/vendor/configured-x');
        await answerWith('selected', { providerID: prepared.adapterBindingKey!, modelID: 'vendor/configured-x' }, 'vendor/configured-x');
        expect(inventoryReads).toBe(0);
      } finally { await assembly.dispose(); subscription.dispose(); publications.dispose(); }
    }
  });
});
