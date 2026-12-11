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
    response = process.env.FIXTURE_REFUSES_LIST === '1'
      ? { error: { code: -32603, message: 'Fixture tool catalog unavailable' } }
      : { result: { tools: [{ name: 'get_marker', description: 'Read QA marker', inputSchema: { type: 'object' } }] } };
  } else {
    response = { error: { code: -32601, message: 'Method not found' } };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response }) + '\n');
});
`;

describe('listResolvedCustomHappierTools', () => {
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
        error: expect.stringContaining('-32603'),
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
