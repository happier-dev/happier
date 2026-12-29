import axios from 'axios';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { initializeBackendApiContext } from '@/agent/runtime/initializeBackendApiContext';
import { codeModeStdioServer, createCodeModePermissionFixture, openCodeModeMcpFixture } from '@/mcp/runtime/codeModeMcp.testkit';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { handleToolsCommand } from './tools';
import type { ToolsCommandDeps } from './toolsAccount';

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn() } };
});

vi.mock('@/api/client/serverHttpBaseUrl', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client/serverHttpBaseUrl')>(),
  resolveServerHttpBaseUrl: () => 'https://tools-call.example.test',
}));

const payload = {
  isError: true,
  content: [{ type: 'text' as const, text: 'Record is closed' }],
  structuredContent: { status: 'closed', retryable: false },
};
const records = {
  ...codeModeStdioServer('records', ['read'], undefined, payload),
  tools: { default: 'allow_all' as const, overrides: {}, loading: 'on_demand' as const },
};
const call = ['call', '--source', records.name, '--tool', 'read',
  '--args-json', '{"namespace":"test","key":"closed"}'];

async function withFixtureHome(run: (deps: Partial<ToolsCommandDeps>) => Promise<void>, servers: unknown[] = [records]) {
  const catalog = McpServerCatalogV1Schema.parse({ v: 1, servers, bindings: [{ id: 'records-binding', serverId: records.id,
    enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] });
  // Only the Home API is stubbed. Both routes use the real stdio MCP peer.
  const get = vi.mocked(axios.get).mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
    } };
    if (path === '/v1/account/entity-rows/mcp') return { status: 200, data: {
      status: 'present', revision: 1, content: { t: 'plain', v: catalog },
    } };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
    throw new Error(`Unexpected fixture Home request: ${path}`);
  });
  const readCache = async () => null;
  try {
    await run({
      readCredentials: async () => ({ token: 'local-tool-fixture', encryption: null, credentialProvenance: 'stored_session' }),
      initializeBackendApiContext: input => initializeBackendApiContext({ ...input, admittedMachineId: 'fixture-machine' }),
      bootstrapAccountSettingsContext: input => bootstrapAccountSettingsContext({ ...input, honorAccountSettingsModeEnv: false,
        deps: { readCache, writeCache: async () => undefined,
          fetchFromServer: async () => ({ settingsVersion: 1, settingsContent: { t: 'plain', v: {} } }),
        },
      }),
    });
  } finally {
    resetInMemoryAccountSettingsContextForTests();
    get.mockReset();
  }
}

async function assertToolError(args: string[], deps?: Partial<ToolsCommandDeps>) {
  const output = captureStdoutJsonOutput();
  const exitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await handleToolsCommand([...args, '--json'], deps, new AbortController().signal);
    // Establish that the returned payload came from the peer before asserting the exit status.
    const envelope = output.json();
    expect(envelope.data?.output, JSON.stringify(envelope)).toEqual(payload);
    expect({ isError: envelope.data?.isError, exitCode: process.exitCode }).toEqual({ isError: true, exitCode: 1 });
    expect(envelope).toMatchObject({ ok: true, kind: 'tools_call' });
    output.chunks.length = 0;
    process.exitCode = undefined;

    await handleToolsCommand(args, deps, new AbortController().signal);
    expect(output.json()).toEqual(payload);
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = exitCode;
    output.restore();
  }
}

describe('tools call MCP errors', () => {
  it('reports the OAuth recovery action when listing or calling outside a Happier Session', async () => {
    const output = captureStdoutJsonOutput();
    const exitCode = process.exitCode;
    try {
      await withFixtureHome(async deps => {
        await handleToolsCommand(['list', '--json'], deps);
        expect.soft(output.json()).toMatchObject({ ok: true, data: { warnings: [{
          source: records.name, code: 'mcp_sign_in_required', error: expect.stringContaining('Happier Session'),
        }] } });
        expect(process.exitCode).toBe(0);
        output.chunks.length = 0;

        await handleToolsCommand([...call, '--session-id', 'session-1', '--json'], deps);
        expect(output.json()).toMatchObject({ ok: false, error: {
          code: 'mcp_sign_in_required', message: expect.stringContaining('Happier Session'),
        } });
        expect(process.exitCode).toBe(1);
      }, [{ id: records.id, name: records.name, transport: 'http',
        remote: { url: 'https://oauth-mcp.example.test', headers: {}, auth: { kind: 'oauth' } },
        env: {}, createdAt: 1, updatedAt: 1 }]);
    } finally {
      process.exitCode = exitCode;
      output.restore();
    }
  });

  it.runIf(process.platform === 'linux')('reports a tool error through the Account route', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    try { await withFixtureHome(deps => assertToolError([...call, '--session-id', 'session-1'], deps)); }
    finally { vi.unstubAllEnvs(); }
  });

  it.runIf(process.platform === 'linux').each([false, true])('reports a tool error through the Session route (Code Mode %s)', async featureEnabled => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const root = await mkdtemp(join(tmpdir(), 'happier-tools-call-'));
    const { permission, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
    let fixture: Awaited<ReturnType<typeof openCodeModeMcpFixture>> | undefined;
    try {
      fixture = await openCodeModeMcpFixture({ featureEnabled, servers: [records],
        profile: { mcpPermissionHandler: permission }, session: { getActiveTurnAdmissionWitness } });
      const file = join(root, 'context.json');
      await writeFile(file, JSON.stringify(fixture.profile.sessionMcpContext), { mode: 0o600 });
      vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, file);
      await assertToolError([...call, '--agent-bridge']);
    } finally {
      vi.unstubAllEnvs();
      try {
        await permission.reset();
        await fixture?.close();
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    }
  }, 60_000);
});
