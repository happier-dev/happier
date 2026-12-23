import { describe, expect, it } from 'vitest';

import { listResolvedCustomHappierTools } from './listResolvedCustomHappierTools';

const legacyServer = String.raw`
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  let response;
  if (request.method === 'initialize') {
    response = { result: { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'request-fixture', version: '1' } } };
  } else if (request.method === 'tools/list') {
    if (process.env.FIXTURE_MANY_PAGES === '1') {
      const page = Number(request.params?.cursor ?? 0);
      response = { result: { tools: [{ name: 'page_' + page, inputSchema: { type: 'object' } }],
        ...(page < 64 ? { nextCursor: String(page + 1) } : {}) } };
    } else response = process.env.FIXTURE_REFUSES_LIST === '1'
      ? { error: { code: -32603, message: 'Fixture tool catalog unavailable' } }
      : { result: { tools: [{ name: 'get_marker', description: 'Read QA marker', inputSchema: { type: 'object' } }] } };
  } else {
    response = { error: { code: -32601, message: 'Method not found' } };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response }) + '\n');
});
`;

describe('listResolvedCustomHappierTools', () => {
  it('retains the complete selected source beyond the SDK default page limit', async () => {
    // This independent discovery client must not turn a large valid source into an unavailable warning.
    const result = await listResolvedCustomHappierTools({
      mcpServers: { paged: { command: process.execPath, args: ['-e', legacyServer], env: { FIXTURE_MANY_PAGES: '1' } } },
      processEnv: {},
    });
    expect(result.warnings).toEqual([]);
    expect(result.tools.map(tool => ({ source: tool.source, name: tool.name })))
      .toEqual(Array.from({ length: 65 }, (_, page) => ({ source: 'paged', name: `page_${page}` })));
  });

  it('skips failed MCP sources and keeps listing remaining tools', async () => {
    const result = await listResolvedCustomHappierTools({
      mcpServers: {
        failing: { command: process.execPath, args: ['-e', legacyServer], env: { FIXTURE_REFUSES_LIST: '1' } },
        qa_marker_stdio_20260306: { command: process.execPath, args: ['-e', legacyServer] },
      },
      processEnv: {},
    });

    expect(result.warnings).toEqual([
      {
        source: 'failing',
        error: 'Fixture tool catalog unavailable',
      },
    ]);
    expect(result.tools).toEqual([
      expect.objectContaining({
        source: 'qa_marker_stdio_20260306',
        name: 'get_marker',
        description: 'Read QA marker',
      }),
    ]);
  });
});
