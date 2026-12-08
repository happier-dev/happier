import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import * as runtimeDescriptorV1 from './runtimeDescriptorV1.js';
import {
  buildOpenCodeAgentRuntimeDescriptorV1,
  readCanonicalOpenCodeAgentRuntimeDescriptorV1,
} from '../../../../plugins/opencode/src/protocol/runtimeDescriptorV1.js';
import {
  PortableRuntimeDescriptorV1Schema,
  RuntimeDescriptorV1Schema,
  readRuntimeDescriptorV1ForAgent,
  writeRuntimeDescriptorV1ForPersistence,
} from './runtimeDescriptorV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';

describe('runtimeDescriptorV1 aliases', () => {
  it('preserves the explicitly open native recovery bags inside derived stored parents', () => {
    const descriptor = { v: 1, agentId: 'codex', nativeEnvelope: { keep: true },
      agent: { backendMode: 'appServer', providerSessionId: 'thread', opaqueNativeState: { keep: true },
        agentExtra: { owner: 'codex', schemaId: 'native', v: 1, arbitraryNativeState: { keep: true } } } };
    const stored = createStoredReadSchema(RuntimeDescriptorV1Schema);
    expect(stored.parse(descriptor)).toEqual(descriptor);
    expect(stored.safeParse({ ...descriptor, v: 2 }).success).toBe(false);
    expect(stored.safeParse({ ...descriptor, agent: { ...descriptor.agent,
      agentExtra: { ...descriptor.agent.agentExtra, v: 0 } } }).success).toBe(false);
    expect(runtimeDescriptorV1.PortableRuntimeDescriptorV1Schema.safeParse(descriptor).success).toBe(false);
  });

  it('normalizes retained contribution identity annotations without losing opaque Agent recovery data', () => {
    const identity = { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' };
    const retained = { v: 1, agentIdentity: { ...identity, retired: true },
      agent: { providerSessionId: 'thread', opaqueNativeState: { retired: true } } };
    const expected = { v: 1, agentId: 'ohMyPi', agent: retained.agent };
    expect(readRuntimeDescriptorV1ForAgent({ ...retained, agentIdentity: identity }, 'ohMyPi')).toEqual(expected);
    expect(readRuntimeDescriptorV1ForAgent(retained, 'ohMyPi')).toEqual(expected);
    expect(readRuntimeDescriptorV1ForAgent({ ...retained,
      agentIdentity: { ...retained.agentIdentity, localId: 7 } }, 'ohMyPi')).toBeNull();
  });
  it('retains source-owned runtime selection and handles when reading a persisted descriptor', () => {
    // Current producer: plugins/opencode/src/protocol/runtimeDescriptorV1.ts
    // #buildOpenCodeAgentRuntimeDescriptorV1, including its owned runtimeHandle.
    const descriptor = buildOpenCodeAgentRuntimeDescriptorV1({
      backendMode: 'acp',
      providerSessionId: 'native-session-1',
      serverBaseUrl: 'http://127.0.0.1:4096/',
      serverBaseUrlExplicit: true,
    });
    const stored = createStoredReadSchema(RuntimeDescriptorV1Schema).parse({
      ...descriptor,
      unrelatedProjection: 'drop',
    });

    expect(stored).toEqual({ ...descriptor, unrelatedProjection: 'drop' });
    expect(readCanonicalOpenCodeAgentRuntimeDescriptorV1(stored)).toMatchObject({
      backendMode: 'acp', providerSessionId: 'native-session-1',
      serverBaseUrl: 'http://127.0.0.1:4096/', serverBaseUrlExplicit: true,
    });
    // Custody of a live runtime handle does not admit it into an authored recipe.
    expect(PortableRuntimeDescriptorV1Schema.safeParse(stored).success).toBe(false);
  });

  it('does not promote a foreign Agent handle or relax descriptor identity on stored reads', () => {
    const storedRead = createStoredReadSchema(RuntimeDescriptorV1Schema);
    const stored = storedRead.parse({
      v: 1,
      agentId: 'opencode',
      agent: {
        agentExtra: {
          owner: 'codex',
          schemaId: 'codex.agentRuntimeDescriptorExtra',
          v: 1,
          runtimeHandle: { backendMode: 'acp', providerSessionId: 'foreign-session' },
        },
      },
    });
    expect(readRuntimeDescriptorV1ForAgent(stored, 'codex')).toBeNull();
    expect(readCanonicalOpenCodeAgentRuntimeDescriptorV1(stored)?.providerSessionId).toBeNull();
    expect(PortableRuntimeDescriptorV1Schema.safeParse(stored).success).toBe(false);
    expect(storedRead.safeParse({ v: 1, agentId: '', agent: {} }).success).toBe(false);
    expect(storedRead.safeParse({
      v: 1, agentId: 'opencode', agent: { agentExtra: { owner: 'opencode', schemaId: 'handle', v: 0 } },
    }).success).toBe(false);
  });
  it('keeps canonical descriptor custody generic instead of dispatching bundled readers', () => {
    const source = readFileSync(new URL('./runtimeDescriptorV1.ts', import.meta.url), 'utf8');
    const indexSource = readFileSync(new URL('../../index.ts', import.meta.url), 'utf8');
    const obsoleteProviderDescriptorImport = (providerId: string) => `./${providerId}/runtimeDescriptorV1.js`;

    expect(source).not.toContain('runtimeDescriptorContributionsV1');
    expect(source).not.toContain('getGeneratedRuntimeDescriptorContributionV1');
    expect(source).not.toMatch(/\b(Codex|Pi)AgentRuntimeDescriptorV1\b/);
    expect(source).not.toMatch(/\bbuild(Codex|Pi)AgentRuntimeDescriptorV1\b/);
    expect(source).not.toMatch(/\bbuild(Codex|Pi)RuntimeIdentityDescriptorV1\b/);
    expect(source).not.toMatch(/switch\s*\(\s*providerId\s*\)/);
    expect(indexSource).not.toContain(`from '${obsoleteProviderDescriptorImport('pi').replace('./', './providers/')}'`);
    expect(indexSource).not.toMatch(/\b(Codex|Pi)AgentRuntimeDescriptorV1\b/);
    expect(indexSource).not.toMatch(/\bbuild(Codex|Pi)AgentRuntimeDescriptorV1\b/);
    expect(indexSource).not.toMatch(/\bbuild(Codex|Pi)RuntimeIdentityDescriptorV1\b/);
    expect(indexSource).not.toContain('readCanonicalPiAgentRuntimeDescriptorV1');
  });

  it('does not expose OpenCode-specific descriptor helpers from protocol', () => {
    expect(Object.hasOwn(runtimeDescriptorV1, 'buildOpenCodeAgentRuntimeDescriptorV1')).toBe(false);
    expect(Object.hasOwn(runtimeDescriptorV1, 'buildOpenCodeRuntimeIdentityDescriptorV1')).toBe(false);
    expect(Object.hasOwn(runtimeDescriptorV1, 'readCanonicalOpenCodeAgentRuntimeDescriptorV1')).toBe(false);
  });

  it('keeps generated plugin protocol codecs independent from the protocol package root', () => {
    const pluginProtocolSources = [
      '../../../../../packages/plugins/codex/src/protocol/runtimeDescriptorV1.ts',
      '../../../../../packages/plugins/opencode/src/protocol/runtimeDescriptorV1.ts',
      '../../../../../packages/plugins/pi/src/protocol/runtimeDescriptorV1.ts',
    ];

    for (const sourcePath of pluginProtocolSources) {
      const source = readFileSync(new URL(sourcePath, import.meta.url), 'utf8');
      expect(source).not.toContain("from '@happier-dev/protocol'");
      expect(source).not.toContain('from "@happier-dev/protocol"');
    }
  });

  it('parses runtime descriptors through canonical runtime naming', () => {
    const built = {
      v: 1,
      agentId: 'codex',
      agent: {
        backendMode: 'appServer',
        providerSessionId: 'thread_1',
      },
    };

    const parsed = RuntimeDescriptorV1Schema.parse({
      ...built,
      futureRuntimeDescriptorFlag: 'keep-me',
    });

    expect(parsed).toMatchObject({
      agentId: 'codex',
      agent: {
        backendMode: 'appServer',
        providerSessionId: 'thread_1',
      },
    });
    expect(parsed).toHaveProperty('futureRuntimeDescriptorFlag', 'keep-me');
  });

  it('reads agent-scoped runtime descriptor envelopes without owning agent-specific helpers', () => {
    const built = {
      v: 1,
      agentId: 'opencode',
      agent: {
        backendMode: 'server',
        providerSessionId: 'sess_1',
        serverBaseUrl: 'http://127.0.0.1:4096/',
        serverBaseUrlExplicit: true,
      },
    };

    expect(readRuntimeDescriptorV1ForAgent(built, 'opencode')).toMatchObject({
      agentId: 'opencode',
      agent: {
        backendMode: 'server',
        providerSessionId: 'sess_1',
      },
    });
  });

  it('reads legacy flat Oh My Pi runtime identity and persists only the structured contribution identity', () => {
    const runtimeDescriptor = RuntimeDescriptorV1Schema.parse({
      v: 1,
      agentId: 'ohMyPi',
      agent: {
        backendMode: 'acp',
        providerSessionId: 'omp-session-1',
      },
    });

    const persisted = writeRuntimeDescriptorV1ForPersistence(runtimeDescriptor);
    expect(persisted).toEqual({
      v: 1,
      agentIdentity: {
        pluginId: 'happier.agent.ohmypi',
        localId: 'ohmypi',
      },
      agent: {
        backendMode: 'acp',
        providerSessionId: 'omp-session-1',
      },
    });
    expect(RuntimeDescriptorV1Schema.parse(persisted)).toEqual(runtimeDescriptor);
    expect(persisted).not.toHaveProperty('agentId');
  });
});
