import { describe, expect, it } from 'vitest';

import { usesAcpForkProtocol } from './acpForkProtocol.js';

describe('usesAcpForkProtocol', () => {
  it('uses the same published ACP fork strategy for an external Agent', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'externalAcp',
        metadata: {
          agentRuntimeCapabilitiesV1: {
            sessionCapabilities: {
              sessionFork: { protocol: 'acp' },
            },
          },
        },
      }),
    ).toBe(true);
  });

  it('uses the same published ACP fork strategy for a bundled Agent', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'gemini',
        metadata: {
          agentRuntimeCapabilitiesV1: {
            sessionCapabilities: {
              sessionFork: { protocol: 'acp' },
            },
          },
        },
      }),
    ).toBe(true);
  });

  it('rejects a published strategy when the current descriptor belongs to another Agent', () => {
    expect(usesAcpForkProtocol({
      agentId: 'externalAcp',
      metadata: {
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'different-agent',
          agent: {},
        },
        agentRuntimeCapabilitiesV1: {
          sessionCapabilities: {
            sessionFork: { protocol: 'acp' },
          },
        },
      },
    })).toBe(false);
  });

  it('matches the bundled contribution identity in published ACP metadata', () => {
    expect(usesAcpForkProtocol({
      agentId: 'codex',
      metadata: {
        runtimeDescriptorV1: { v: 1, agentId: 'happier.agent.codex/codex', agent: {} },
        agentRuntimeCapabilitiesV1: { sessionCapabilities: { sessionFork: { protocol: 'acp' } } },
      },
    })).toBe(true);
  });

  it('keeps canonical descriptor precedence over legacy ACP metadata with either bundled spelling', () => {
    expect(usesAcpForkProtocol({
      agentId: 'happier.agent.codex/codex',
      metadata: {
        runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} },
        acpTransportV1: { v: 1, provider: 'happier.agent.codex/codex' },
      },
    })).toBe(false);
  });

  it('reads legacy ACP state when it belongs to the same bundled contribution identity', () => {
    expect(usesAcpForkProtocol({
      agentId: 'happier.agent.codex/codex',
      metadata: { codexRuntimeDescriptorV1: { v: 1, backendMode: 'acp' } },
    })).toBe(true);
    expect(usesAcpForkProtocol({
      agentId: 'codex',
      metadata: { acpTransportV1: { v: 1, provider: 'happier.agent.codex/codex' } },
    })).toBe(true);
  });

  it('does not infer ACP fork from a bundled Agent id or tool-delivery convention', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'pi',
        metadata: {},
      }),
    ).toBe(false);
  });

  it('keeps the provider-owned current runtime descriptor opaque', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'codex',
        metadata: {
          agentRuntimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            provider: { backendMode: 'acp', providerSessionId: 'codex_parent' },
          },
          codexSessionId: 'codex_parent',
        },
      }),
    ).toBe(false);
  });

  it('preserves legacy codexRuntimeDescriptorV1 ACP compatibility for codex', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'codex',
        metadata: {
          codexRuntimeDescriptorV1: {
            v: 1,
            backendMode: 'acp',
          },
          codexSessionId: 'codex_parent',
        },
      }),
    ).toBe(true);
  });

  it('preserves legacy affinity.backendMode ACP compatibility for codex', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'codex',
        metadata: {
          affinity: {
            backendMode: 'acp',
          },
          codexSessionId: 'codex_parent',
        },
      }),
    ).toBe(true);
  });

  it('preserves nested externalSessionV1.codexBackendMode ACP compatibility for codex', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'codex',
        metadata: {
          externalSessionV1: {
            v: 1,
            agentId: 'codex',
            machineId: 'machine_source',
            remoteSessionId: 'codex_parent',
            source: { kind: 'codexHome', home: 'user' },
            codexBackendMode: 'acp',
          },
          codexSessionId: 'codex_parent',
        },
      }),
    ).toBe(true);
  });

  it('fails closed when a current runtimeDescriptorV1 is accompanied by stale legacy ACP breadcrumbs', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'codex',
        metadata: {
          acpHistoryImportV1: { v: 1, provider: 'codex' },
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            agent: { backendMode: 'acp', providerSessionId: 'codex_parent' },
          },
          agentRuntimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            provider: { backendMode: 'acp', providerSessionId: 'codex_parent_legacy' },
          },
          codexSessionId: 'codex_parent',
        },
      }),
    ).toBe(false);
  });

  it('treats generic acpTransportV1 metadata as ACP eligibility for the matching provider', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'opencode',
        metadata: {
          acpTransportV1: { v: 1, provider: 'opencode' },
          opencodeBackendMode: 'server',
        },
      }),
    ).toBe(true);
  });

  it('does not let legacy breadcrumbs override a current opaque runtime descriptor', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'opencode',
        metadata: {
          acpTransportV1: { v: 1, provider: 'opencode' },
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'opencode',
            agent: { providerSessionId: 'opencode_parent' },
          },
          opencodeBackendMode: 'server',
        },
      }),
    ).toBe(false);
  });

  it('does not treat acpTransportV1 from a different provider as eligible', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'opencode',
        metadata: {
          acpTransportV1: { v: 1, provider: 'codex' },
        },
      }),
    ).toBe(false);
  });

  it('treats legacy opencodeBackendMode=acp metadata as ACP eligibility for opencode', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'opencode',
        metadata: {
          opencodeBackendMode: 'acp',
        },
      }),
    ).toBe(true);
  });

  it('treats provider-keyed legacy runtime descriptors as ACP eligibility for the matching provider', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'opencode',
        metadata: {
          opencodeRuntimeDescriptorV1: {
            v: 1,
            backendMode: 'acp',
          },
        },
      }),
    ).toBe(true);
  });

  it('treats the top-level agent-keyed backend mode as eligibility alongside a matching canonical link', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'opencode',
        metadata: {
          externalSessionV1: {
            v: 1,
            agentId: 'opencode',
            machineId: 'machine_source',
            remoteSessionId: 'opencode_parent',
            source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096/' },
          },
          opencodeBackendMode: 'acp',
        },
      }),
    ).toBe(true);
  });

  it('does not apply linked-session backend mode from a different canonical agent', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'opencode',
        metadata: {
          externalSessionV1: {
            v: 1,
            agentId: 'codex',
            machineId: 'machine_source',
            remoteSessionId: 'codex_parent',
            source: { kind: 'codexHome', home: 'user' },
            codexBackendMode: 'acp',
          },
        },
      }),
    ).toBe(false);
  });

  it.each([
    ['acp', true],
    ['mcp_resume', true],
    ['mcp', false],
  ] as const)('uses the admitted released directSessionV1 Codex selector %s', (codexBackendMode, eligible) => {
    expect(
      usesAcpForkProtocol({
        agentId: 'codex',
        metadata: {
          ...(eligible ? {} : { acpTransportV1: { v: 1, provider: 'codex' } }),
          directSessionV1: {
            v: 1,
            providerId: 'codex',
            machineId: 'machine_source',
            remoteSessionId: 'codex_parent',
            source: { kind: 'codexHome', home: 'user' },
            codexBackendMode,
          },
        },
      }),
    ).toBe(eligible);
  });

  it('does not use a released selector when the canonical link requires reconciliation', () => {
    const source = { kind: 'codexHome', home: 'user' };
    expect(usesAcpForkProtocol({
      agentId: 'codex',
      metadata: {
        externalSessionV1: {
          v: 1,
          agentId: 'codex',
          machineId: 'machine_source',
          remoteSessionId: 'canonical_parent',
          source,
        },
        directSessionV1: {
          v: 1,
          providerId: 'codex',
          machineId: 'machine_source',
          remoteSessionId: 'released_parent',
          source,
          codexBackendMode: 'acp',
        },
      },
    })).toBe(false);
  });

  it('keeps a linked-session runtime descriptor opaque without a released selector key', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'codex',
        metadata: {
          externalSessionV1: {
            v: 1,
            agentId: 'codex',
            machineId: 'machine_source',
            remoteSessionId: 'codex_parent',
            source: { kind: 'codexHome', home: 'user' },
            runtimeDescriptorV1: {
              v: 1,
              agentId: 'codex',
              agent: { backendMode: 'acp' },
            },
          },
        },
      }),
    ).toBe(false);
  });

  it('does not treat provider-specific legacy mode aliases as generic ACP eligibility', () => {
    expect(
      usesAcpForkProtocol({
        agentId: 'opencode',
        metadata: {
          opencodeRuntimeDescriptorV1: {
            v: 1,
            backendMode: 'mcp_resume',
          },
        },
      }),
    ).toBe(false);
  });
});
