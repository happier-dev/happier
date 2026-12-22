import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import type { JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';

import { compactToolJsonSchema } from './server/compactToolJsonSchema';
import * as projectSchemaModule from './server/projectMcpToolInputJsonSchema';
import { prepareHostedMcpToolHandlers } from './hosted/handlers';
import { createRemoteMcpOutputRedaction } from './bridges/connectRemoteMcpClient';
import { projectMcpToolNames } from './runtime/projectMcpToolNames';
import { printRelayFamilyHelp } from '@/cli/commands/relay/help';

const here = dirname(fileURLToPath(import.meta.url));
const cliSrcRoot = resolve(here, '..');

describe('W42-E CLI & MCP hill-climb cost contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.HAPPIER_BUILD_FEATURES_ALLOW;
    delete process.env.HAPPIER_BUILD_FEATURES_DENY;
  });

  it('keeps relay help on the lightweight catalog and renders the same policy-filtered providers for both help commands', async () => {
    const source = readFileSync(resolve(cliSrcRoot, 'cli/commands/relay/help.ts'), 'utf8');
    expect(source).not.toMatch(/^\s*import\s+.*from\s+['"]\.\/accessHelp['"]/m);
    expect(source).not.toMatch(/^\s*import\s+.*from\s+['"]@happier-dev\/cli-common\/relayAccess['"]/m);
    expect(source).not.toMatch(/^\s*import\s+.*from\s+['"]@\/features\/featureDecisionService['"]/m);
    const renderer = readFileSync(resolve(cliSrcRoot, 'cli/commands/relay/accessHelp.ts'), 'utf8');
    expect(renderer).not.toMatch(/^\s*import\s+.*from\s+['"]@happier-dev\/cli-common\/relayAccess['"]/m);
    expect(renderer).not.toMatch(/^\s*import\s+.*from\s+['"]@\/features\/featureDecisionService['"]/m);

    const cases = [
      { deny: '', providers: 'localOnly, lan, tailscaleServe, tailscaleFunnel, cloudflareNamed' },
      { deny: 'setup.relayAccess.allowTailscale', providers: 'localOnly, lan, cloudflareNamed' },
      { deny: 'setup.relayAccess.allowCloudflareTunnel', providers: 'localOnly, lan, tailscaleServe, tailscaleFunnel' },
      { deny: 'setup.relayAccess.allowTailscale,setup.relayAccess.allowCloudflareTunnel', providers: 'localOnly, lan' },
    ];

    for (const envCase of cases) {
      delete process.env.HAPPIER_BUILD_FEATURES_ALLOW;
      process.env.HAPPIER_BUILD_FEATURES_DENY = envCase.deny;
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      await printRelayFamilyHelp(['relay', 'access', '--help']);
      const accessPage = logSpy.mock.calls[0]?.[0];
      expect(accessPage).toContain(`Providers: ${envCase.providers}\n`);
      logSpy.mockClear();
      await printRelayFamilyHelp(['relay', '--help']);
      expect(logSpy.mock.calls.map(args => args[0])).toContain(accessPage);
      logSpy.mockRestore();
    }
  });

  it('eliminates JSON.stringify and JSON.parse on non-compactable schemas in compactToolJsonSchema', () => {
    const nonCompactable: JsonSchemaObject = {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [
          `field_${i}`,
          { type: 'object', description: `Unique field ${i}`, properties: { [`v_${i}`]: { type: 'string' } } },
        ]),
      ),
    };
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const parseSpy = vi.spyOn(JSON, 'parse');

    const result = compactToolJsonSchema(nonCompactable);
    expect(result).toBe(nonCompactable);
    expect(stringifySpy).toHaveBeenCalledTimes(0);
    expect(parseSpy).toHaveBeenCalledTimes(0);

    stringifySpy.mockClear();
    parseSpy.mockClear();
    const repeatedSub = {
      type: 'object',
      description: 'Reusable filter predicate with multiple fields and constraints',
      additionalProperties: false,
      properties: {
        field: { type: 'string', minLength: 1 },
        operator: { type: 'string', enum: ['eq', 'neq', 'contains'] },
      },
      required: ['field', 'operator'],
    };
    const compactable: JsonSchemaObject = {
      type: 'object',
      properties: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f_${i}`, structuredClone(repeatedSub)])),
    };
    const compacted = compactToolJsonSchema(compactable);
    expect(compacted.$defs).toBeDefined();
    expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(1);
    expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('memoizes frozen input schemas in projectMcpToolInputJsonSchema without stale-caching mutated unfrozen schemas', () => {
    const frozenInput: JsonSchemaObject = Object.freeze({
      type: 'object',
      properties: Object.freeze({
        query: Object.freeze({ type: 'string', description: 'Search query' }),
        limit: Object.freeze({ type: 'integer' }),
      }),
      required: Object.freeze(['query']),
    });
    const first = projectSchemaModule.projectMcpToolInputJsonSchema(frozenInput);
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    for (let i = 0; i < 10; i += 1) {
      const next = projectSchemaModule.projectMcpToolInputJsonSchema(frozenInput);
      expect(next).toEqual(first);
    }
    expect(stringifySpy).toHaveBeenCalledTimes(0);

    // Unfrozen mutable object must still reflect mutations.
    const mutable: Record<string, unknown> = {
      type: 'object',
      properties: { a: { type: 'string' } },
    };
    const m1 = projectSchemaModule.projectMcpToolInputJsonSchema(mutable);
    (mutable.properties as Record<string, unknown>).b = { type: 'number' };
    const m2 = projectSchemaModule.projectMcpToolInputJsonSchema(mutable);
    expect(Object.keys((m1.properties as Record<string, unknown>) ?? {})).toEqual(['a']);
    expect(Object.keys((m2.properties as Record<string, unknown>) ?? {})).toEqual(['a', 'b']);
  });

  it('memoizes hosted MCP tool input schema projection across repeated JSON-Schema conversions', () => {
    const spy = vi.spyOn(projectSchemaModule, 'projectMcpToolInputJsonSchema');
    const prepared = prepareHostedMcpToolHandlers({
      pluginId: 'happier.test',
      spec: {
        id: 'srv',
        name: 'srv',
        transport: { kind: 'hosted' },
        hosted: {
          tools: [{
            name: 'happier.echo',
            description: 'Echo input',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
            },
            handler: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
          }],
        },
      },
    });
    const schema = prepared.tools[0]!.meta.inputSchema;
    if (!(schema instanceof z.core.$ZodType)) throw new Error('Expected a projected Zod schema');
    const first = z.toJSONSchema(schema);
    for (let i = 0; i < 5; i += 1) {
      expect(z.toJSONSchema(schema)).toEqual(first);
    }
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('uses copy-on-write in remote MCP output redaction with zero object clones on clean payloads and keeps heavy imports lazy', () => {
    const redaction = createRemoteMcpOutputRedaction();
    redaction.add(['super-secret-token-xyz-999']);

    const cleanPayload = {
      jsonrpc: '2.0',
      id: 1,
      result: {
        tools: Array.from({ length: 20 }, (_, i) => ({
          name: `tool_${i}`,
          description: `Clean description ${i}`,
          inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        })),
      },
    };
    const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
    const projectedClean = redaction.project(cleanPayload);
    expect(projectedClean).toBe(cleanPayload);
    expect(fromEntriesSpy).toHaveBeenCalledTimes(0);

    const dirtyPayload = {
      jsonrpc: '2.0',
      id: 2,
      result: {
        content: [
          { type: 'text', text: 'clean item' },
          { type: 'text', text: 'leaked super-secret-token-xyz-999 here' },
        ],
      },
    };
    const projectedDirty = redaction.project(dirtyPayload) as typeof dirtyPayload;
    expect(projectedDirty).not.toBe(dirtyPayload);
    expect(projectedDirty.result.content[0]).toBe(dirtyPayload.result.content[0]);
    expect(projectedDirty.result.content[1]!.text).toBe('leaked [REDACTED] here');

    const connectSrc = readFileSync(resolve(cliSrcRoot, 'mcp/bridges/connectRemoteMcpClient.ts'), 'utf8');
    expect(connectSrc).not.toMatch(/^\s*import\s+.*from\s+['"]@happier-dev\/plugin-sdk\/connected-accounts\/request-auth['"]/m);
    expect(connectSrc).not.toMatch(/^\s*import\s+.*from\s+['"]@modelcontextprotocol\/sdk\/client\/sse\.js['"]/m);
    expect(connectSrc).not.toMatch(/^\s*import\s+.*from\s+['"]@modelcontextprotocol\/sdk\/client\/auth\.js['"]/m);

    const bridgeSrc = readFileSync(resolve(cliSrcRoot, 'mcp/bridges/remoteMcpStdioBridge.ts'), 'utf8');
    expect(bridgeSrc).not.toMatch(/^\s*import\s+.*from\s+['"]@\/mcp\/server\/projectMcpToolInputJsonSchema['"]/m);
  });

  it('caches SHA-256 aliases in projectMcpToolNames and hoists stateless/built-in MCP hot-path machinery', () => {
    const names = Array.from({ length: 40 }, (_, i) => `happier__very_long_plugin_tool_identifier_number_${i}_execute`);
    const first = projectMcpToolNames(names, 32);
    const second = projectMcpToolNames(names, 32);
    expect(second).toEqual(first);

    const statelessSrc = readFileSync(resolve(cliSrcRoot, 'mcp/runtime/statelessMcpRequestHandler.ts'), 'utf8');
    expect(statelessSrc).toMatch(/cachedStreamableHttpTransport|loadStreamableHttpServerTransport/);

    const builtInSrc = readFileSync(resolve(cliSrcRoot, 'mcp/server/registerHappierMcpBuiltInTools.ts'), 'utf8');
    expect(builtInSrc).not.toContain('CallToolResultSchema.shape.structuredContent.unwrap().parse');

    const namesSrc = readFileSync(resolve(cliSrcRoot, 'mcp/runtime/projectMcpToolNames.ts'), 'utf8');
    expect(namesSrc).toMatch(/new Map/);
  });
});
