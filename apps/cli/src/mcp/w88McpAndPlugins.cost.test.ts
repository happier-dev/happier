import { describe, expect, it, vi } from 'vitest';
import * as jsonSchemaValidation from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { SessionMcpSelectionV1Schema } from '@happier-dev/protocol/mcp/servers/sessionSelectionV1';
import { SessionSkillSelectionV1Schema } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { McpServer } from "@modelcontextprotocol/server";
import { prepareHostedMcpToolHandlers, registerPreparedHostedMcpHandlers } from './hosted/handlers';
import { resolveSessionCapabilitiesForDirectory } from './servers/resolveSessionCapabilitiesForDirectory';

describe('W88 P6 MCP hosted schemas, capability selection & plugin authoring/runtime cost contracts', () => {
  it('W8: prepareHostedMcpToolHandlers defers AJV compilePluginJsonSchema until a tool is actually called', async () => {
    const compileSpy = vi.spyOn(jsonSchemaValidation, 'compilePluginJsonSchema');
    try {
      const tools = Array.from({ length: 30 }, (_, i) => ({
        name: `ext.w88-plugin.tool_${i}`,
        description: `Tool ${i}`,
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value'],
        },
        outputSchema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
        },
        handler: async () => ({ content: [{ type: 'text' as const, text: 'ok' }], structuredContent: { ok: true } }),
      }));
      const prepared = prepareHostedMcpToolHandlers({
        pluginId: 'w88-plugin',
        spec: { id: 'srv', name: 'Srv', transport: { kind: 'hosted' }, hosted: { tools } } as any,
      });
      // Startup registration must compile 0 AJV schemas!
      expect(compileSpy).toHaveBeenCalledTimes(0);

      const registeredHandlers = new Map<string, (args: unknown, extra: unknown) => Promise<any>>();
      const fakeServer = {
        server: {},
        registerTool: (name: string, _meta: unknown, fn: any) => {
          registeredHandlers.set(name, fn);
        },
      } as unknown as McpServer;
      registerPreparedHostedMcpHandlers({
        server: fakeServer,
        prepared,
        signal: new AbortController().signal,
      });
      expect(compileSpy).toHaveBeenCalledTimes(0);

      // First call to tool 0 compiles only tool 0's input + output schemas (2 compiles)
      const okRes = await registeredHandlers.get('ext.w88-plugin.tool_0')!({ value: 'hi' }, { mcpReq: { signal: new AbortController().signal } });
      expect(okRes.isError).toBeUndefined();
      expect(compileSpy).toHaveBeenCalledTimes(2);

      // Second call to tool 0 hits memoized validators (0 additional compiles)
      const badRes = await registeredHandlers.get('ext.w88-plugin.tool_0')!({ value: 123 }, { mcpReq: { signal: new AbortController().signal } });
      expect(badRes.isError).toBe(true);
      expect(compileSpy).toHaveBeenCalledTimes(2);
    } finally {
      compileSpy.mockRestore();
    }
  });

  it('W9: resolveSessionCapabilitiesForDirectory avoids O(N^2) Array.includes and redundant default selection parses when no project rules exist', async () => {
    const servers = Array.from({ length: 300 }, (_, i) => ({
      id: `srv-${i}`,
      name: `srv-${i}`,
      title: `Server ${i}`,
      transport: 'stdio' as const,
      stdio: { command: 'echo', args: [] },
      env: {},
      createdAt: 1,
      updatedAt: 1,
    }));
    const excluded = servers.map((s) => s.id);
    const settings: any = {
      v: 1,
      strictMode: false,
      servers,
      bindings: [
        { id: 'b-1', serverId: 'srv-0', enabled: true, target: { t: 'project', projectKey: 'proj-1' }, createdAt: 1, updatedAt: 1 },
      ],
    };

    const includesSpy = vi.spyOn(Array.prototype, 'includes');
    try {
      await resolveSessionCapabilitiesForDirectory({
        settings,
        machineId: 'mach-1',
        directory: '/tmp',
        selection: {
          mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: excluded },
        },
        sessionProject: {
          readAssociation: async () => ({ kind: 'unassociated' }),
        } as any,
      });
      // Previously 300 * 300 = 90,000 Array.includes calls inside needsProjectAssociation
      expect(includesSpy.mock.calls.length).toBeLessThan(1_000);
    } finally {
      includesSpy.mockRestore();
    }

    // With 0 project bindings and omitted selection, needsProjectAssociation skips redundant Zod parses
    const mcpParseSpy = vi.spyOn(SessionMcpSelectionV1Schema, 'parse');
    const skillParseSpy = vi.spyOn(SessionSkillSelectionV1Schema, 'parse');
    try {
      await resolveSessionCapabilitiesForDirectory({
        settings: { ...settings, bindings: [] },
        machineId: 'mach-1',
        directory: '/tmp',
        sessionProject: {
          readAssociation: async () => ({ kind: 'unassociated' }),
        } as any,
      });
      // With 0 project bindings, needsProjectAssociation skips its own extra parse (only protocol resolveSessionCapabilitiesV1 parses once)
      expect(mcpParseSpy.mock.calls.length).toBeLessThanOrEqual(2);
      expect(skillParseSpy.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      mcpParseSpy.mockRestore();
      skillParseSpy.mockRestore();
    }
  });

});
