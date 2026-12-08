import { describe, expect, it, vi } from 'vitest';

const createZellijTerminalHostAdapter = vi.hoisted(() => vi.fn(() => ({ kind: 'zellij' })));
const createHerdrTerminalHostAdapter = vi.hoisted(() => vi.fn(() => ({ kind: 'herdr' })));
const createHerdrCoreTerminalHostAdapter = vi.hoisted(() => vi.fn(() => ({ kind: 'herdr_core' })));
const resolveAgentManagerRuntimeBinary = vi.hoisted(() => vi.fn(async () => '/tools/agent-manager'));
const resolveZellijRuntimeBinary = vi.hoisted(() => vi.fn(async () => '/tools/zellij'));
const resolveHerdrRuntimeBinary = vi.hoisted(() => vi.fn(async () => '/tools/herdr'));
const createAgentManagerTerminalHostAdapter = vi.hoisted(() => vi.fn(() => ({ kind: 'agent_manager' })));

vi.mock('@/configuration', () => ({
  configuration: {
    happyHomeDir: '/home/happier',
    claudeUnifiedTerminalHostActionTimeoutMs: 15_000,
  },
}));
vi.mock('@/integrations/tmux', () => ({
  createTmuxTerminalHostAdapter: () => ({ kind: 'tmux' }),
}));
vi.mock('@/integrations/zellij/adapter', () => ({
  DEFAULT_ZELLIJ_STARTUP_ACTION_TIMEOUT_MS: 60_000,
  createZellijTerminalHostAdapter,
}));
vi.mock('@/integrations/zellij/runtimeBinary', () => ({
  resolveZellijRuntimeBinary,
}));
vi.mock('@/integrations/herdr/runtimeBinary', () => ({
  resolveHerdrRuntimeBinary,
}));
vi.mock('@/integrations/herdr/adapter', () => ({
  createHerdrTerminalHostAdapter,
}));
vi.mock('@/integrations/herdrCore/adapter', () => ({
  createHerdrCoreTerminalHostAdapter,
}));
vi.mock('@/integrations/agentManager/client', () => ({
  resolveAgentManagerRuntimeBinary,
  createAgentManagerClient: () => ({}),
}));
vi.mock('@/integrations/agentManager/adapter', () => ({
  createAgentManagerTerminalHostAdapter,
}));
vi.mock('./registry', () => ({
  createTerminalHostRegistry: (adapters: unknown) => adapters,
}));

import { createDefaultTerminalHostRegistry } from './defaultRegistry';

describe('createDefaultTerminalHostRegistry', () => {
  it('does not let the routine action timeout undercut Zellij startup', async () => {
    await createDefaultTerminalHostRegistry();

    expect(createZellijTerminalHostAdapter).toHaveBeenCalledWith(expect.objectContaining({
      actionTimeoutMs: 15_000,
      startupActionTimeoutMs: 60_000,
    }));
  });

  it('does not probe agent-manager when opening an unrelated registry', async () => {
    resolveAgentManagerRuntimeBinary.mockClear();
    await createDefaultTerminalHostRegistry();
    expect(resolveAgentManagerRuntimeBinary).not.toHaveBeenCalled();
    await createDefaultTerminalHostRegistry({ forExistingAttachments: true });
    expect(resolveAgentManagerRuntimeBinary).not.toHaveBeenCalled();
  });

  it('skips unrelated runtime probes for an explicit agent-manager launch', async () => {
    resolveZellijRuntimeBinary.mockClear();
    resolveHerdrRuntimeBinary.mockClear();
    await expect(createDefaultTerminalHostRegistry({ preference: 'agent_manager' })).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'agent_manager' }),
    ]));
    expect(resolveZellijRuntimeBinary).not.toHaveBeenCalled();
    expect(resolveHerdrRuntimeBinary).not.toHaveBeenCalled();
  });

  it('skips unrelated runtime probes for an explicit herdr-core launch', async () => {
    resolveZellijRuntimeBinary.mockClear();
    resolveHerdrRuntimeBinary.mockClear();
    await createDefaultTerminalHostRegistry({ preference: 'herdr_core' });
    expect(resolveZellijRuntimeBinary).not.toHaveBeenCalled();
    expect(resolveHerdrRuntimeBinary).not.toHaveBeenCalled();
  });

  it('registers herdr-core off native Windows without probing for a running core', async () => {
    const registry = await createDefaultTerminalHostRegistry();
    if (process.platform === 'win32') {
      expect(registry).not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'herdr_core' })]));
    } else {
      expect(registry).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'herdr_core' })]));
    }
  });

  it('passes one provider prompt-verification policy to every configured host', async () => {
    const policy = {
      shouldVerifyAfterSubmit: () => true,
      isPromptStagedBeforeSubmit: () => true,
      isPromptStillPendingAfterSubmit: () => false,
    };
    await createDefaultTerminalHostRegistry({ promptSubmitVerification: policy });
    await createDefaultTerminalHostRegistry({ preference: 'agent_manager', promptSubmitVerification: policy });
    expect(createZellijTerminalHostAdapter).toHaveBeenCalledWith(expect.objectContaining({
      promptSubmitVerification: policy,
    }));
    expect(createHerdrTerminalHostAdapter).toHaveBeenCalledWith(expect.objectContaining({
      promptSubmitVerification: policy,
    }));
    expect(createAgentManagerTerminalHostAdapter).toHaveBeenCalledWith(expect.objectContaining({
      promptSubmitVerification: policy,
    }));
  });
});
