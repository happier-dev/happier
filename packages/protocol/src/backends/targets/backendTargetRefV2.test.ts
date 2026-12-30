import { describe, expect, it, vi } from 'vitest';
import { z as zodMiniCore0 } from 'zod/mini';

import * as protocol from '../../index.js';
import { normalizeLegacyContinueWithReplayRpcParamsInput } from './compat/continueWithReplayRpcParamsCompat.js';
import { backendTargetKeysMatch, BackendTargetKeyV2Schema, buildBackendTargetKeyV2, BackendTargetKeyV2InputSchema, isBackendTargetKeyV2, PersistedBackendTargetRefV2Schema, parseBackendTargetKeyV2, readBackendTargetKeyV2, resolveBackendTargetKeyV2 } from './backendTargetRefV2.js';

describe('BackendTargetRefV2 compatibility', () => {
  it('reads the released last-used Goose target as an exact configured Agent choice', () => {
    const target = { kind: 'builtInAgent' as const, agentId: 'goose' };
    expect(protocol.readBackendTargetRefV2(target)).toEqual({
      kind: 'backend', backendId: 'registry-f6f3c5c8f04a-goose',
      configuredBackendId: 'registry-f6f3c5c8f04a-goose', sourceKind: 'configured',
    });
    expect(readBackendTargetKeyV2({ kind: 'backend', backendId: 'goose' })).toBe('backend:goose');
  });
  it('normalizes valid routing targets and keys without throwing strict JSON errors for a nonmatching arm', () => {
    const NativeError = globalThis.Error;
    let strictJsonErrors = 0;
    let protocolErrors = 0;
    // Observe the language exception boundary; every Protocol parser remains real.
    vi.stubGlobal('Error', class extends NativeError {
      constructor(message?: string, options?: ErrorOptions) {
        super(message, options);
        if (message?.includes('must contain strict JSON data')) strictJsonErrors += 1;
        if (message === 'Protocol schema validation failed') protocolErrors += 1;
      }
    });
    try {
      for (const target of [
        { kind: 'backend' as const, backendId: 'claude' },
        { kind: 'backend' as const, backendId: 'acme.review/reviewer' },
        { kind: 'backend' as const, backendId: 'review', configuredBackendId: 'review' },
        'agent:acme.review/reviewer',
        'agent:happier.agent.custom-acp/custom-acp:definition:review',
        'backend:claude',
        'acpBackend:review',
        { kind: 'configuredAcpBackend' as const, backendId: 'review' },
      ]) {
        expect(readBackendTargetKeyV2(target)).not.toBeNull();
      }
      expect(strictJsonErrors).toBe(0);
      expect(protocolErrors).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it('reads a backend reference after the nonmatching Agent identity candidate is refused', () => {
    // QA-PROBE-19 caught strict-JSON probing inside buildBackendTargetKeyV2's
    // Agent candidate. A backend ref has no identity; the backend arm must win.
    expect(readBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }))
      .toBe('agent:happier.agent.claude/claude');
    expect(readBackendTargetKeyV2({ kind: 'backend', backendId: 'review-agent', configuredBackendId: 'review-agent' }))
      .toBe('agent:happier.agent.custom-acp/custom-acp:definition:review-agent');
  });

  it('refuses an abstract configured Agent key at strict target resolution', () => {
    expect(() => resolveBackendTargetKeyV2('backend:custom-acp')).toThrow(zodMiniCore0.core.$ZodError);
  });

  it('does not admit a retained routing reference that cannot produce a target key', () => {
    expect(PersistedBackendTargetRefV2Schema.safeParse({ kind: 'backend', backendId: 'bad:target' }).success).toBe(false);
  });

  it('classifies malformed stored targets without permitting them as current input', () => {
    for (const target of [null, undefined, '', 'backend:custom-acp', 'agent:happier.agent.custom-acp/custom-acp',
      { kind: 'backend', backendId: 'bad:target' }, { kind: 'backend', backendId: 'custom-acp' }]) {
      expect(readBackendTargetKeyV2(target)).toBeNull();
      expect(BackendTargetKeyV2InputSchema.safeParse(target).success).toBe(false);
    }
    expect(backendTargetKeysMatch('backend:custom-acp', 'backend:custom-acp')).toBe(false);
    const failure = new Error('Stored source unavailable');
    expect(() => readBackendTargetKeyV2({ kind: 'backend', get backendId() { throw failure; } })).toThrow(failure);
  });

  it('reads actual predecessor configured and flat Agent targets without changing their identity', () => {
    // ../0.2 e087d15a2f0cce1de6de8ef0895d9c8bcc035056:
    // packages/protocol/src/backendTargets/backendTargetRef.ts serializes these V1 shapes.
    const configuredKey = 'agent:happier.agent.custom-acp/custom-acp:definition:review-agent';
    expect(readBackendTargetKeyV2({ kind: 'configuredAcpBackend', backendId: 'review-agent' })).toBe(configuredKey);
    expect(readBackendTargetKeyV2('acpBackend:review-agent')).toBe(configuredKey);
    expect(readBackendTargetKeyV2('agent:claude')).toBe('agent:happier.agent.claude/claude');
    expect(readBackendTargetKeyV2('agent:acme.agent/native')).toBe('agent:acme.agent/native');
    expect(readBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
      definitionId: 'review:with/slashes' })).toBe('agent:happier.agent.custom-acp/custom-acp:definition:review%3Awith%2Fslashes');
  });

  it('roundtrips distinct configured definition keys under the same real Agent contribution', () => {
    const identity = { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' };
    const a = { kind: 'agent' as const, identity, definitionId: 'review-a' };
    const b = { kind: 'agent' as const, identity, definitionId: 'review-b' };
    const aKey = buildBackendTargetKeyV2(a);
    const bKey = buildBackendTargetKeyV2(b);
    expect(aKey).not.toBe(bKey);
    expect(parseBackendTargetKeyV2(aKey)).toEqual(a);
    expect(parseBackendTargetKeyV2(bKey)).toEqual(b);
    expect(buildBackendTargetKeyV2({ kind: 'backend', backendId: 'review-a', configuredBackendId: 'review-a' })).toBe(aKey);
  });
  it('keys an installed Agent routing ref by its contribution identity without collapsing configured instances', () => {
    const backendId = 'acme.review/reviewer';
    expect(buildBackendTargetKeyV2({ kind: 'backend', backendId })).toBe(`agent:${backendId}`);
    expect(BackendTargetKeyV2InputSchema.parse(`backend:${backendId}`)).toBe(`agent:${backendId}`);
    expect(buildBackendTargetKeyV2({ kind: 'backend', backendId, configuredBackendId: 'instance-1' }))
      .toBe('agent:happier.agent.custom-acp/custom-acp:definition:instance-1');
  });
  it('exports additive V2 backend target schemas and helpers', () => {
    expect(typeof (protocol as any).BackendTargetRefV2Schema?.safeParse).toBe('function');
    expect(typeof (protocol as any).BackendTargetKeyV2Schema?.safeParse).toBe('function');
    expect(typeof (protocol as any).buildBackendTargetKeyV2).toBe('function');
    expect(typeof (protocol as any).parseBackendTargetKeyV2).toBe('function');
    expect(typeof (protocol as any).readBackendTargetRefV2).toBe('function');
    expect((protocol as any).BackendTargetKeyV2Schema.safeParse(
      'agent:acme.plugin/provider',
    ).success).toBe(true);
    expect((protocol as any).BackendTargetKeyV2InputSchema.parse('agent:ohMyPi')).toBe(
      'agent:happier.agent.ohmypi/ohmypi',
    );
  });

  it('reads V2 targets, V2 keys, and legacy V1 shapes into the additive V2 form', () => {
    const direct = (protocol as any).readBackendTargetRefV2({
      kind: 'backend',
      backendId: 'claude',
    });

    const builtInFromKey = (protocol as any).parseBackendTargetKeyV2('backend:claude');
    const fromKey = (protocol as any).parseBackendTargetKeyV2('backend:codex:configured:team-review');

    const fromBuiltInV1 = (protocol as any).readBackendTargetRefV2({
      kind: 'builtInAgent',
      agentId: 'opencode',
    });

    const fromConfiguredV1 = (protocol as any).readBackendTargetRefV2({
      kind: 'configuredAcpBackend',
      backendId: 'review-bot',
    });

    expect(direct).toEqual({
      kind: 'backend',
      backendId: 'claude',
    });
    // One bundled Agent has exactly one key: its qualified contribution identity,
    // whether a writer holds the routing ref or the Agent execution target.
    expect((protocol as any).buildBackendTargetKeyV2(direct)).toBe('agent:happier.agent.claude/claude');
    expect((protocol as any).buildBackendTargetKeyV2({
      kind: 'agent',
      identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    })).toBe('agent:happier.agent.claude/claude');
    expect((protocol as any).readBackendTargetRefV2('agent:happier.agent.claude/claude')).toEqual({
      kind: 'backend',
      backendId: 'claude',
      sourceKind: 'built_in',
    });
    expect(builtInFromKey).toEqual({
      kind: 'backend',
      backendId: 'claude',
      sourceKind: 'built_in',
    });
    expect(fromKey).toEqual({
      kind: 'backend',
      backendId: 'codex',
      configuredBackendId: 'team-review',
      sourceKind: 'configured',
    });
    expect(fromBuiltInV1).toEqual({
      kind: 'backend',
      backendId: 'opencode',
      sourceKind: 'built_in',
    });
    expect(fromConfiguredV1).toEqual({
      kind: 'backend',
      backendId: 'review-bot',
      configuredBackendId: 'review-bot',
      sourceKind: 'configured',
    });
  });

  it('parses a qualified Agent key without collapsing its plugin identity', () => {
    expect((protocol as any).parseBackendTargetKeyV2(
      'agent:acme.review/reviewer',
    )).toEqual({
      kind: 'agent',
      identity: {
        pluginId: 'acme.review',
        localId: 'reviewer',
      },
    });
  });

  it('reads legacy V1 backend target key strings into the additive V2 form', () => {
    expect((protocol as any).readBackendTargetRefV2('agent:codex')).toEqual({
      kind: 'backend',
      backendId: 'codex',
      sourceKind: 'built_in',
    });
    expect((protocol as any).readBackendTargetRefV2('acpBackend:review-bot')).toEqual({
      kind: 'backend',
      backendId: 'review-bot',
      configuredBackendId: 'review-bot',
      sourceKind: 'configured',
    });
    // `agent:claude` is the key 0.2's `buildBackendTargetKey` writes for a
    // built-in Agent (produced by ../0.2 packages/protocol dist at ff95c165);
    // it reads as the same Agent's canonical key.
    expect((protocol as any).BackendTargetKeyV2InputSchema.parse('agent:claude')).toBe(
      'agent:happier.agent.claude/claude',
    );
    expect((protocol as any).BackendTargetKeyV2InputSchema.parse('acpBackend:claude')).toBe(
      'agent:happier.agent.custom-acp/custom-acp:definition:claude',
    );
  });

  it('retains the legacy builtInAgent carrier for plugin backend ids at V1 compatibility boundaries', () => {
    expect((protocol as any).readBackendTargetRefV2({
      kind: 'builtInAgent',
      agentId: 'acme.review.backend',
    })).toEqual({
      kind: 'backend',
      backendId: 'acme.review.backend',
      sourceKind: 'built_in',
    });

    expect((protocol as any).convertBackendTargetRefV2ToV1({
      kind: 'backend',
      backendId: 'acme.review.backend',
      sourceKind: 'built_in',
    })).toEqual({
      kind: 'builtInAgent',
      agentId: 'acme.review.backend',
    });
  });

  it('converts additive V2 targets back to the legacy V1 transport shape for compatibility boundaries', () => {
    expect((protocol as any).convertBackendTargetRefV2ToV1({
      kind: 'backend',
      backendId: 'codex',
      sourceKind: 'built_in',
    })).toEqual({
      kind: 'builtInAgent',
      agentId: 'codex',
    });

    expect((protocol as any).convertBackendTargetRefV2ToV1({
      kind: 'backend',
      backendId: 'plugin-review-bot',
      configuredBackendId: 'plugin-review-bot',
      sourceKind: 'configured',
    })).toEqual({
      kind: 'configuredAcpBackend',
      backendId: 'plugin-review-bot',
    });
  });

  it('fails closed when configured source kind is missing configured backend identity', () => {
    expect(() => (protocol as any).readBackendTargetRefV2({
      kind: 'backend',
      backendId: 'codex',
      sourceKind: 'configured',
    })).toThrow();

    expect(() => (protocol as any).buildBackendTargetKeyV2({
      kind: 'backend',
      backendId: 'codex',
      sourceKind: 'configured',
    })).toThrow();
  });

  it('rejects customAcp placeholders as concrete backend targets', () => {
    // A configured Agent lowered to its current container id must remain an
    // invalid input. UI compatibility readers classify this exact error;
    // executable admission must not reinterpret the container as a definition.
    expect(() => resolveBackendTargetKeyV2('agent:happier.agent.custom-acp/custom-acp')).toThrow(zodMiniCore0.core.$ZodError);
    expect(() => resolveBackendTargetKeyV2({ kind: 'builtInAgent', agentId: 'custom-acp' })).toThrow(zodMiniCore0.core.$ZodError);

    expect(() => (protocol as any).readBackendTargetRefV2({
      kind: 'backend',
      backendId: 'customAcp',
      sourceKind: 'built_in',
    })).toThrow();

    expect(() => (protocol as any).readBackendTargetRefV2({
      kind: 'backend',
      backendId: 'codex',
      configuredBackendId: 'customAcp',
      sourceKind: 'configured',
    })).toThrow();

    expect(() => (protocol as any).readBackendTargetRefV2('backend:customAcp')).toThrow();

    expect(() => (protocol as any).readBackendTargetRefV2({
      kind: 'builtInAgent',
      agentId: 'customAcp',
    })).toThrow();
  });

  it('rejects legacy configured ACP flavor carriers as concrete backend targets', () => {
    expect(() => (protocol as any).readBackendTargetRefV2({
      kind: 'backend',
      backendId: 'acp:review-bot',
      sourceKind: 'built_in',
    })).toThrow();

    expect(() => (protocol as any).readBackendTargetRefV2({
      kind: 'backend',
      backendId: 'review-bot',
      configuredBackendId: 'acp:review-bot',
      sourceKind: 'configured',
    })).toThrow();
  });

  it('normalizes legacy continueWithReplay agent carriers into additive V2 backend targets at the backend-target compatibility seam', () => {
    const builtInCompat = normalizeLegacyContinueWithReplayRpcParamsInput({
      directory: '/repo',
      agent: 'claude',
      replay: { previousSessionId: 'sess-prev' },
    }) as { backendTarget?: unknown };

    const configuredCompat = normalizeLegacyContinueWithReplayRpcParamsInput({
      directory: '/repo',
      agent: 'acp:review-bot',
      replay: { previousSessionId: 'sess-prev' },
    }) as { backendTarget?: unknown };

    expect((protocol as any).readBackendTargetRefV2(builtInCompat.backendTarget)).toEqual({
      kind: 'backend',
      backendId: 'claude',
      sourceKind: 'built_in',
    });
    expect((protocol as any).readBackendTargetRefV2(configuredCompat.backendTarget)).toEqual({
      kind: 'backend',
      backendId: 'review-bot',
      configuredBackendId: 'review-bot',
      sourceKind: 'configured',
    });
  });

  it('uses structured durable Oh My Pi identity while keeping flat runtime routing derived', () => {
    const runtimeTarget = {
      kind: 'backend',
      backendId: 'ohMyPi',
      sourceKind: 'built_in',
    };
    const persistedTarget = {
      kind: 'agent',
      identity: {
        pluginId: 'happier.agent.ohmypi',
        localId: 'ohmypi',
      },
    };

    expect((protocol as any).writePersistedBackendTargetRefV2(runtimeTarget)).toEqual(persistedTarget);
    expect((protocol as any).readBackendTargetRefV2(persistedTarget)).toEqual(runtimeTarget);
    expect((protocol as any).readBackendTargetRefV2({
      kind: 'builtInAgent',
      agentId: 'ohMyPi',
    })).toEqual(runtimeTarget);
    expect((protocol as any).buildBackendTargetKeyV2(runtimeTarget)).toBe(
      'agent:happier.agent.ohmypi/ohmypi',
    );
    expect((protocol as any).parseBackendTargetKeyV2(
      'agent:happier.agent.ohmypi/ohmypi',
    )).toEqual(persistedTarget);
    expect((protocol as any).readBackendTargetRefV2(
      'agent:happier.agent.ohmypi/ohmypi',
    )).toEqual(runtimeTarget);
    expect((protocol as any).readBackendTargetRefV2('agent:ohMyPi')).toEqual(runtimeTarget);
    expect(JSON.stringify((protocol as any).writePersistedBackendTargetRefV2(runtimeTarget)))
      .not.toContain('ohMyPi');
  });

  it('exports isBackendTargetKeyV2 with exact BackendTargetKeyV2Schema parity for agent, backend, and non-target strings', () => {
    const samples = [
      'agent:happier.agent.muse/muse',
      'agent:happier.agent.custom-acp/custom-acp:definition:review-agent',
      'agent:happier.agent.custom-acp/custom-acp:definition:review%3Awith%2Fslashes',
      'agent:bad-no-slash',
      'agent:acme.plugin/provider:definition:a:definition:b',
      'agent:acme.plugin/provider:definition:%E0%A4%A',
      'backend:claude',
      'backend:review:configured:review',
      'backend:bad:extra:colons',
      'backend:',
      'Muse',
      'Deploy step 1',
      '',
    ];
    for (const sample of samples) {
      expect(isBackendTargetKeyV2(sample), sample).toBe(BackendTargetKeyV2Schema.safeParse(sample).success);
    }
    expect(isBackendTargetKeyV2('agent:happier.agent.muse/muse')).toBe(true);
    expect(isBackendTargetKeyV2('backend:claude')).toBe(true);
    expect(isBackendTargetKeyV2('backend:review:configured:review')).toBe(true);
    expect(isBackendTargetKeyV2('Muse')).toBe(false);
    // False branch must keep `string` (never narrow to `never` because BackendTargetKeyV2 is unbranded string).
    const label: string = 'Muse';
    expect(isBackendTargetKeyV2(label) ? label : label.trim()).toBe('Muse');
    expect(protocol.isBackendTargetKeyV2).toBe(isBackendTargetKeyV2);
  });
});
