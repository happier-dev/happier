import { describe, expect, it } from 'vitest';
import Ajv from 'ajv';
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { getVoiceActionFunctionTool } from '@happier-dev/protocol/voice/actions';
import { resolveSessionNativeToolDescriptors } from '@/agent/tools/happierTools/resolveSessionNativeToolBridge';
import { listVoiceActionBlockSpecs, listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionsSettingsV1Schema, createActionExecutor } from '@happier-dev/protocol';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { registerHappierMcpBuiltInTools } from './registerHappierMcpBuiltInTools';

// Match the named title tool in the registration fixture independently of the product default.
const accountSettings = {
  codingPromptBehaviorV1: { v: 1, sessionTitleUpdates: 'initial', responseOptions: 'agent' },
};

describe('Happier advertisement cost', () => {
  it('keeps demoted Actions reachable through search, describe and execute, including explicit Account exposure', async () => {
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      // Home session listing is the system boundary; admission and dispatch stay real.
      sessionList: async () => ({ sessions: [] }),
    });
    const bridge = createActionToolExecutorBridge({
      surface: 'agent', executor, resolveSessionListAccess: () => 'current_session',
    });
    const server = new McpServer({ name: 'catalog-discovery', version: '1' });
    registerHappierMcpBuiltInTools(server, { surface: 'agent', sessionId: 'cost-session',
      actionsSettings: null, pluginToolCatalog: [], deps: {
        executeActionByToolName: bridge.executeActionByToolName,
        changeTitle: async () => ({ success: true }),
      } });
    const client = new Client({ name: 'catalog-discovery', version: '1' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(st);
      await client.connect(ct);
      const directNames = (await client.listTools()).tools.map(tool => tool.name);
      expect(directNames).not.toContain('session_list');
      expect(directNames).not.toContain('session_message_send');
      const call = async (name: string, args: Record<string, unknown>) => {
        const response = await client.callTool({ name, arguments: args });
        expect(response.isError, JSON.stringify(response)).toBe(false);
        const content = response.content as Array<{ type: string; text?: string }>;
        return JSON.parse(content.find(item => item.type === 'text')!.text!);
      };
      const search = await call('action_spec_search', { query: 'session_list' });
      expect(search.actionSpecs.some((spec: { id: string }) => spec.id === 'session.list')).toBe(true);
      const described = await call('action_spec_get', { id: 'session.list' });
      expect(described.actionSpec.outputSchema).toBeDefined();
      expect(await call('action_execute', { actionId: 'session.list', input: {} })).toEqual({ sessions: [] });
      const sendSearch = await call('action_spec_search', { query: 'session_message_send' });
      expect(sendSearch.actionSpecs).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'session.message.send' }),
      ]));
      const sendSpec = await call('action_spec_get', { id: 'session.message.send' });
      expect(sendSpec.actionSpec.inputSchema).toBeDefined();
      const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'session.list': { toolExposureModes: { agent: 'direct' } },
        'session.message.send': { toolExposureModes: { agent: 'direct' } },
      } });
      const inventory = createHappierToolInventory({ surface: 'agent', actionsSettings: settings, pluginToolCatalog: [] });
      expect(inventory.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['session_list', 'session_message_send']));
    } finally { await client.close(); await server.close(); }
  });

  it.each([
    { surface: 'agent', advertisesLaunch: true },
    { surface: 'mcp', advertisesLaunch: false },
  ] as const)('projects the message tool for $surface when listed directly', async ({ surface, advertisesLaunch }) => {
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'session.message.send': { toolExposureModes: { agent: 'direct' } },
    } });
    const server = new McpServer({ name: 'message-schema', version: '1' });
    registerHappierMcpBuiltInTools(server, {
      surface, sessionId: 'message-session', actionsSettings, pluginToolCatalog: [],
      deps: {
        changeTitle: async () => { throw new Error('Advertisement must not execute tools'); },
        executeActionByToolName: async () => { throw new Error('Advertisement must not execute tools'); },
      },
    });
    const client = new Client({ name: 'message-schema', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const message = (await client.listTools()).tools.find(tool => tool.name === 'session_message_send');
      expect(message).toBeDefined();
      expect(JSON.stringify(message?.inputSchema).includes('"sessionSubagentLaunch"')).toBe(advertisesLaunch);
    } finally { await client.close(); await server.close(); }
  });

  // The outside MCP fixture measures 21,040 bytes with 16 direct tools.
  it.each([
    // Plan offers stay direct so Agents can show their plan in the Session.
    { surface: 'agent', count: 7, maxBytes: 6_600 },
    { surface: 'mcp', count: 16, maxBytes: 23_000 },
  ] as const)('keeps $surface advertisements sectioned at catalog scale', async ({ surface, count, maxBytes }) => {
    const server = new McpServer({ name: 'advertisement-cost', version: '1' });
    registerHappierMcpBuiltInTools(server, {
      surface, sessionId: 'cost-session', actionsSettings: null, pluginToolCatalog: [],
      deps: {
        changeTitle: async () => { throw new Error('Advertisement must not execute tools'); },
        executeActionByToolName: async () => { throw new Error('Advertisement must not execute tools'); },
      },
    });
    const client = new Client({ name: 'advertisement-cost', version: '1' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(st);
      await client.connect(ct);
      const result = await client.listTools();
      const bytes = Buffer.byteLength(JSON.stringify(result.tools));
      console.log(JSON.stringify({ surface, actions: listActionSpecs().length, count: result.tools.length, bytes }));
      console.log(JSON.stringify({ surface, tools: result.tools.map(tool => ({ name: tool.name,
        fields: Object.fromEntries(Object.entries(tool).filter(([, value]) => value !== undefined).map(([key, value]) => [key, Buffer.byteLength(JSON.stringify(value))])),
      })) }));
      // Measured after lossless inline-subtree sharing; a regression contract,
      // never a runtime payload limit or truncation rule.
      expect(bytes).toBeLessThanOrEqual(maxBytes);
      const ajv = new Ajv({ strict: false, validateFormats: false });
      for (const tool of result.tools) {
        // Every retained reference must compile on the real tools/list wire.
        expect(() => ajv.compile(tool.inputSchema), tool.name).not.toThrow();
        expect(tool.outputSchema, tool.name).toBeUndefined();
      }
      if (surface === 'agent') {
        const native = resolveSessionNativeToolDescriptors({ accountSettings, sessionId: 'cost-session',
          memoryRecallGuidanceEnabled: false, sessionMemoryEnabled: true, isServerFeatureEnabled: () => true });
        expect(result.tools.map(tool => tool.name)).toEqual(native.map(tool => tool.name));
        const plan = result.tools.find(tool => tool.name === 'session_plan_offer');
        expect(plan?.inputSchema.properties).toMatchObject({
          mode: { enum: ['wait', 'continue'] },
          plan: { properties: {
            summary: { type: 'string' },
            sections: { items: { properties: { title: { type: 'string' }, items: { type: 'array' } } } },
            tasks: { items: { properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              agent: { anyOf: expect.arrayContaining([{ type: 'string', const: 'lead' }, { type: 'string', const: 'at_start' }]) },
              blockedBy: { type: 'array', items: { type: 'string' } },
            } } },
          } },
        });
        for (const agentId of ['pi', 'claude'] as const) {
          const nativePlan = resolveSessionNativeToolDescriptors({ accountSettings, sessionId: 'cost-session',
            agentId, memoryRecallGuidanceEnabled: false, sessionMemoryEnabled: true, isServerFeatureEnabled: () => true })
            .find(tool => tool.name === 'session_plan_offer');
          expect(nativePlan?.description, agentId).toBe(plan?.description);
          expect(nativePlan?.inputSchema, agentId).toEqual({ ...plan?.inputSchema, $schema: 'https://json-schema.org/draft/2020-12/schema' });
        }
      } else {
        expect(result.tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
          'approval_request_list', 'approval_request_decide', 'session_list', 'session_activity_get', 'session_message_send',
          'session_status_get', 'session_transcript_get', 'session_wait_idle', 'machines_list', 'projects_list',
        ]));
      }
      expect(listVoiceActionBlockSpecs().length).toBeGreaterThanOrEqual(471);
      expect(result.tools).toHaveLength(count);
      // Named schema sections belong to on-demand Action discovery, not each fresh advertisement.
      for (const tool of result.tools) {
        expect(JSON.stringify(tool.inputSchema).includes('"definitions":')).toBe(false);
        expect((JSON.stringify(tool.outputSchema) ?? '').includes('"definitions":')).toBe(false);
      }
    } finally { await client.close(); await server.close(); }
  });
  it.each([
    { family: 'native Session tools (including Pi)', count: 7, beforeBytes: 10_372, descriptors: () =>
      resolveSessionNativeToolDescriptors({ accountSettings, sessionId: 'cost-session', agentId: 'pi',
        memoryRecallGuidanceEnabled: false, sessionMemoryEnabled: true, isServerFeatureEnabled: () => true }) },
    { family: 'Claude native Session tools (suppresses forbidden session_tasks_set)', count: 6, beforeBytes: 9_742, descriptors: () =>
      resolveSessionNativeToolDescriptors({ accountSettings, sessionId: 'cost-session', agentId: 'claude',
        memoryRecallGuidanceEnabled: false, sessionMemoryEnabled: true, isServerFeatureEnabled: () => true }) },
    { family: 'Codex native Voice function', count: 1, beforeBytes: 789_347, descriptors: () => [getVoiceActionFunctionTool()] },
  ])('keeps $family independent of full catalog grammar', ({ family, count, beforeBytes, descriptors }) => {
    const tools = descriptors();
    const bytes = Buffer.byteLength(JSON.stringify(tools));
    console.log(JSON.stringify({ family, count: tools.length, bytes }));
    expect(listVoiceActionBlockSpecs().length).toBeGreaterThanOrEqual(471);
    expect(tools).toHaveLength(count);
    expect(bytes).toBeLessThan(beforeBytes);
    for (const tool of tools) expect(JSON.stringify(tool.inputSchema).includes('"definitions":')).toBe(false);
  });

});
