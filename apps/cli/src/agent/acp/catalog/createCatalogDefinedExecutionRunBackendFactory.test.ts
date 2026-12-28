import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentBackend } from '@/agent/core';

const createCatalogAcpBackend = vi.fn();
vi.mock('@/agent/acp/createCatalogAcpBackend', () => ({
  createCatalogAcpBackend: (...args: unknown[]) => createCatalogAcpBackend(...args),
}));

import { createCatalogDefinedExecutionRunBackendFactory } from './createCatalogDefinedExecutionRunBackendFactory';

function fakeBackend(): AgentBackend {
  return {
    startSession: vi.fn(async () => ({ sessionId: 'agy-session-1' })),
    loadSession: vi.fn(async (sessionId) => ({ sessionId })),
    sendPrompt: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    onMessage: vi.fn(),
    dispose: vi.fn(async () => {}),
  };
}

describe('createCatalogDefinedExecutionRunBackendFactory', () => {
  beforeEach(() => createCatalogAcpBackend.mockReset());

  it('defers catalog backend resolution until session launch so managed prerequisites can be ensured', async () => {
    const resolved = fakeBackend();
    const mcpServers = { happier: { command: 'happier-mcp', args: ['bridge'] } };
    const resolveMcpServers = vi.fn(async () => mcpServers);
    createCatalogAcpBackend.mockResolvedValue({ backend: resolved });
    const factory = createCatalogDefinedExecutionRunBackendFactory('agy');
    const backend = factory({
      cwd: '/workspace',
      backendId: 'agy',
      permissionMode: 'read_only',
      accountSettings: {},
      permissionHandler: { handleToolCall: vi.fn() },
      resolveMcpServers,
    });

    expect(createCatalogAcpBackend).not.toHaveBeenCalled();
    await backend.startSession();
    expect(createCatalogAcpBackend).toHaveBeenCalledTimes(1);
    expect(createCatalogAcpBackend).toHaveBeenCalledWith('agy', expect.objectContaining({
      cwd: '/workspace',
      cancelTurnOnPermissionDenied: false,
      formElicitation: false,
      permissionMode: 'read-only',
      accountSettings: {},
      mcpServers,
    }));
    expect(resolveMcpServers).toHaveBeenCalledTimes(1);
  });

  it('shares one in-flight catalog resolution across concurrent launch calls', async () => {
    const resolved = fakeBackend();
    createCatalogAcpBackend.mockResolvedValue({ backend: resolved });
    const backend = createCatalogDefinedExecutionRunBackendFactory('agy')({
      cwd: '/workspace',
      backendId: 'agy',
      permissionMode: 'read_only',
      permissionHandler: { handleToolCall: vi.fn() },
    });

    await Promise.all([backend.startSession(), backend.loadSession?.('agy-session-existing')]);
    expect(createCatalogAcpBackend).toHaveBeenCalledTimes(1);
  });

  it('keeps slash commands in run prompts inert for an agent that runs them anywhere in a prompt', async () => {
    const resolved = fakeBackend();
    createCatalogAcpBackend.mockResolvedValue({ backend: resolved });
    const backend = createCatalogDefinedExecutionRunBackendFactory('agy')({
      cwd: '/workspace',
      backendId: 'agy',
      permissionMode: 'read_only',
      permissionHandler: { handleToolCall: vi.fn() },
    });

    const { sessionId } = await backend.startSession('Do not run /plan here.');
    expect(resolved.startSession).toHaveBeenCalledWith('Do not run /\u2060plan here.', undefined);
    await backend.sendPrompt(sessionId, 'Review the diff; do not run /goal here. Paths like /tmp/x stay.');
    expect(resolved.sendPrompt).toHaveBeenCalledWith(sessionId, 'Review the diff; do not run /\u2060goal here. Paths like /tmp/x stay.');
  });

  it('keeps cancelTurnOnPermissionDenied enabled for default interactive execution runs', async () => {
    const resolved = fakeBackend();
    createCatalogAcpBackend.mockResolvedValue({ backend: resolved });
    const backend = createCatalogDefinedExecutionRunBackendFactory('agy')({
      cwd: '/workspace',
      backendId: 'agy',
      permissionMode: 'default',
      permissionHandler: { handleToolCall: vi.fn() },
    });

    await backend.startSession();
    expect(createCatalogAcpBackend).toHaveBeenCalledWith('agy', expect.objectContaining({
      cancelTurnOnPermissionDenied: true,
      permissionMode: 'default',
    }));
  });
});
