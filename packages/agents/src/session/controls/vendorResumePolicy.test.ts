import { describe, expect, it } from 'vitest';
import { accountSettingsParse, buildBackendTargetKey, createSessionOwnerMetadataV1,
  projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { AGENTS_CORE } from '../../manifest.js';

import {
  evaluateVendorResumeEligibility,
  projectSessionWakeLaunchFromMetadata,
  resolveAgentNativeResumeIdentityFromSessionMetadata,
  resolveAgentNativeTranscriptPathFromSessionMetadata,
  resolveVendorResumeIdFromSessionMetadata,
} from './vendorResumePolicy.js';

describe('vendorResumePolicy', () => {
  it('describes the same wake launch before and after migration and while the runner starts', () => {
    const released = { machineId: 'machine-1', path: '/repo', host: 'host', flavor: 'codex', codexSessionId: 'native-1',
      permissionMode: 'yolo', permissionModeUpdatedAt: 5, modelOverrideV1: { v: 1, updatedAt: 6, modelId: 'gpt-5' } };
    const view = (metadata: Record<string, unknown>) => {
      const owner = createSessionOwnerMetadataV1({ metadata }, 'stored');
      if (!owner.ok) throw new Error('Expected owner metadata');
      return projectSessionOwnerCompatibilityViewV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata }),
        ownerMetadata: owner.ownerMetadata });
    };
    const launch = projectSessionWakeLaunchFromMetadata(released);
    expect(launch).toMatchObject({ machineId: 'machine-1', path: '/repo', agentId: 'codex', nativeResumeId: 'native-1' });
    expect(projectSessionWakeLaunchFromMetadata(view(released))).toEqual(launch);
    expect(projectSessionWakeLaunchFromMetadata(view({ ...released, hostPid: 12, lifecycleState: 'running', lifecycleStateSince: 7 })))
      .toEqual(launch);
    for (const change of [{ machineId: 'machine-2' }, { path: '/other' }, { flavor: 'claude' }, { codexSessionId: 'native-2' },
      { permissionMode: 'read-only' }, { modelOverrideV1: { v: 1, updatedAt: 6, modelId: 'other' } }]) {
      expect(projectSessionWakeLaunchFromMetadata({ ...released, ...change })).not.toEqual(launch);
    }
  });

  const antigravityLinkedSession = {
    v: 1 as const,
    agentId: 'antigravity' as const,
    machineId: 'machine-1',
    remoteSessionId: 'conversation-1',
    source: {
      kind: 'antigravityCliPrint' as const,
      brainDir: '/tmp/antigravity-brain',
    },
    qualifiedIdentity: {
      v: 1 as const,
      agent: {
        pluginId: 'happier.agent.antigravity',
        localId: 'antigravity',
      },
      source: {
        kind: 'antigravityCliPrint',
        contractVersion: 1 as const,
      },
    },
  };
  const currentAntigravityAgent = {
    identity: {
      pluginId: 'happier.agent.antigravity',
      localId: 'antigravity',
    },
    sourceKinds: ['antigravityCliPrint'],
  };

  it('exposes claudeSessionId as the Claude vendor resume id field', () => {
    expect(AGENTS_CORE.claude.resume.vendorResumeIdField).toBe('claudeSessionId');
    // The same catalog slot, now read ONLY as the Agent's own session-log
    // pointer for the handoff brief — it gates nothing (`AM-24`). The key name
    // is predecessor vocabulary held by a generated projection; see
    // `AgentResumeConfig`.
    expect(AGENTS_CORE.claude.resume.vendorResumeContinuityProofField).toBe('claudeTranscriptPath');
  });

  it('resolves vendor resume ids from metadata as opaque Agent bytes', () => {
    // Presence is the only judgement: a blank-only field is no identity, and an
    // id the Agent padded is still that Agent's id.
    expect(resolveVendorResumeIdFromSessionMetadata('claude', { claudeSessionId: ' c1 ' })).toBe(' c1 ');
    expect(resolveVendorResumeIdFromSessionMetadata('claude', { claudeSessionId: '   ' })).toBeNull();
  });

  it('resolves the generated Grok vendor resume field from session metadata', () => {
    expect(AGENTS_CORE.grok.resume.vendorResumeIdField).toBe('grokSessionId');
    expect(resolveVendorResumeIdFromSessionMetadata('grok', { grokSessionId: ' grok-session-1 ' }))
      .toBe(' grok-session-1 ');
  });

  it('resumes Claude from its recorded id with no continuity proof of any kind', () => {
    // `AM-24`. The proof gate is gone: a recorded id is either still resumable,
    // which resuming answers, or it is not — and Claude raises
    // `ClaudeAgentSdkResumeIdentityMismatchError` when it is not, so there was
    // never a silent-zero-context path for a pre-check to prevent. It was also
    // never general: 15 Agents declare vendor resume and exactly one declared a
    // proof field, so the canonical Codex→Claude→Codex round trip had no gate.
    for (const metadata of [
      { claudeSessionId: 'c1' },
      { claudeSessionId: 'c1', claudeTranscriptPath: '   ' },
      { claudeSessionId: 'c1', claudeTranscriptPath: '/tmp/c1.jsonl' },
    ]) {
      expect(
        evaluateVendorResumeEligibility({ agentId: 'claude', metadata, accountSettings: {} }),
      ).toEqual({ eligible: true, vendorResumeId: 'c1' });
    }
  });

  it('does not impose Claude transcript proof on other provider resume policy', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'ohMyPi',
        metadata: { ohMyPiSessionId: 'omp-session-1' },
        accountSettings: {},
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'omp-session-1' });
  });

  it('does not interpret provider session ids from the opaque runtime descriptor', () => {
    expect(resolveVendorResumeIdFromSessionMetadata('codex', {
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        provider: { backendMode: 'appServer', providerSessionId: 'runtime_thread' },
      },
      codexSessionId: 'legacy_thread',
    })).toBe('legacy_thread');
  });

  it('does not treat a legacy descriptor envelope as a generic identity carrier', () => {
    expect(resolveVendorResumeIdFromSessionMetadata('codex', {
      agentRuntimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        provider: { backendMode: 'appServer', providerSessionId: 'runtime_thread' },
      },
      codexSessionId: 'legacy_thread',
    })).toBe('legacy_thread');
  });

  it('allows Pi resume when a session id is present', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'pi',
        metadata: { piSessionId: 'p1' },
        accountSettings: {},
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'p1' });
  });

  it('allows Antigravity exact conversation resume when its canonical session id is present', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'antigravity',
        metadata: { antigravitySessionId: 'conversation-1' },
        accountSettings: {},
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'conversation-1' });
  });

  it('keeps released direct-session metadata on its predecessor resume path', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'antigravity',
        metadata: {
          antigravitySessionId: 'conversation-1',
          directSessionV1: {
            v: 1,
            providerId: 'antigravity',
            machineId: 'machine-1',
            remoteSessionId: 'conversation-1',
            source: {
              kind: 'antigravityCliPrint',
              brainDir: '/tmp/antigravity-brain',
            },
          },
        },
        accountSettings: {},
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'conversation-1' });
  });

  it('rejects released direct-session metadata when its Agent or remote session id does not match resume state', () => {
    for (const directSessionV1 of [
      {
        v: 1 as const,
        providerId: 'antigravity',
        machineId: 'machine-1',
        remoteSessionId: 'different-conversation',
        source: {
          kind: 'antigravityCliPrint',
          brainDir: '/tmp/antigravity-brain',
        },
      },
      {
        v: 1 as const,
        providerId: 'opencode',
        machineId: 'machine-1',
        remoteSessionId: 'conversation-1',
        source: {
          kind: 'opencodeServer',
        },
      },
    ]) {
      expect(
        evaluateVendorResumeEligibility({
          agentId: 'antigravity',
          metadata: {
            antigravitySessionId: 'conversation-1',
            directSessionV1,
          },
          accountSettings: {},
        }),
      ).toEqual({ eligible: false, reasonCode: 'linked_session_identity_unverified' });
    }
  });

  it('fails malformed released direct-session metadata closed', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'antigravity',
        metadata: {
          antigravitySessionId: 'conversation-1',
          directSessionV1: {
            v: 1,
            providerId: 'antigravity',
          },
        },
        accountSettings: {},
      }),
    ).toEqual({ eligible: false, reasonCode: 'linked_session_identity_unverified' });
  });

  it('requires a linked vendor resume id to exactly match the current remote session id', () => {
    for (const antigravitySessionId of ['different-conversation', ' conversation-1 ']) {
      expect(
        evaluateVendorResumeEligibility({
          agentId: 'antigravity',
          metadata: {
            antigravitySessionId,
            externalSessionV1: antigravityLinkedSession,
          },
          accountSettings: {},
          linkedSessionCurrentAgent: currentAntigravityAgent,
        }),
      ).toEqual({ eligible: false, reasonCode: 'linked_session_identity_unverified' });
    }
  });

  it('resumes a converted 0.2 Session by the link of its own runner, and no other linked one', () => {
    // Released links name no contribution. Conversion keeps the link and who ran the Session.
    const convert = (metadata: Record<string, unknown>) => {
      const owner = createSessionOwnerMetadataV1({ metadata }, 'stored');
      if (!owner.ok) throw new Error('Expected owner metadata');
      return projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: projectSessionSharedMetadataV1({ metadata }), ownerMetadata: owner.ownerMetadata });
    };
    const released = { path: '/repo', flavor: 'claude', claudeSessionId: 'native-1', directSessionV1: { v: 1, providerId: 'claude',
      machineId: 'machine-1', remoteSessionId: 'native-1', source: { kind: 'claudeConfig', configDir: '/tmp/claude' }, linkedAtMs: 1 } };
    const evaluate = (metadata: Record<string, unknown>) => evaluateVendorResumeEligibility({ agentId: 'claude', metadata: convert(metadata), accountSettings: {} });

    expect(evaluate({ ...released, startedBy: 'daemon' })).toEqual({ eligible: true, vendorResumeId: 'native-1' });
    expect(evaluate(released)).toEqual({ eligible: false, reasonCode: 'linked_session_identity_unverified' });
    // Another conversation than the one it shows is never continued.
    expect(evaluate({ ...released, startedBy: 'daemon', claudeSessionId: 'native-2' }))
      .toEqual({ eligible: false, reasonCode: 'linked_session_identity_unverified' });
  });

  it('rejects linked vendor resume when the qualified identity is missing or malformed', () => {
    for (const qualifiedIdentity of [
      undefined,
      {
        v: 1,
        agent: {
          pluginId: 'happier.agent.antigravity',
        },
        source: {
          kind: 'antigravityCliPrint',
          contractVersion: 1,
        },
      },
    ]) {
      expect(
        evaluateVendorResumeEligibility({
          agentId: 'antigravity',
          metadata: {
            antigravitySessionId: 'conversation-1',
            externalSessionV1: {
              ...antigravityLinkedSession,
              qualifiedIdentity,
            },
          },
          accountSettings: {},
          linkedSessionCurrentAgent: currentAntigravityAgent,
        }),
      ).toEqual({ eligible: false, reasonCode: 'linked_session_identity_unverified' });
    }
  });

  it('rejects linked vendor resume after the installed Agent identity or source contract is replaced', () => {
    for (const linkedSessionCurrentAgent of [
      {
        identity: {
          pluginId: 'replacement.antigravity',
          localId: 'antigravity',
        },
        sourceKinds: ['antigravityCliPrint'],
      },
      {
        identity: {
          pluginId: 'happier.agent.antigravity',
          localId: 'antigravity',
        },
        sourceKinds: ['replacementSource'],
      },
    ]) {
      expect(
        evaluateVendorResumeEligibility({
          agentId: 'antigravity',
          metadata: {
            antigravitySessionId: 'conversation-1',
            externalSessionV1: antigravityLinkedSession,
          },
          accountSettings: {},
          linkedSessionCurrentAgent,
        }),
      ).toEqual({ eligible: false, reasonCode: 'linked_session_identity_unverified' });
    }
  });

  it('allows linked vendor resume when the id, qualified Agent, and source contract are current', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'antigravity',
        metadata: {
          antigravitySessionId: 'conversation-1',
          externalSessionV1: antigravityLinkedSession,
        },
        accountSettings: {},
        linkedSessionCurrentAgent: currentAntigravityAgent,
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'conversation-1' });
  });

  it('resumes a linked bundled Agent with its qualified routing id while rejecting a different contribution', () => {
    const resumeWithLinkAgent = (agentId: string) => evaluateVendorResumeEligibility({
      agentId: 'antigravity',
      metadata: {
        antigravitySessionId: 'conversation-1',
        externalSessionV1: { ...antigravityLinkedSession, agentId },
      },
      linkedSessionCurrentAgent: currentAntigravityAgent,
    });

    expect(resumeWithLinkAgent(buildQualifiedPluginContributionKey(currentAntigravityAgent.identity)))
      .toEqual({ eligible: true, vendorResumeId: 'conversation-1' });
    expect(resumeWithLinkAgent(buildQualifiedPluginContributionKey({ pluginId: 'replacement.agent', localId: 'antigravity' })))
      .toEqual({ eligible: false, reasonCode: 'linked_session_identity_unverified' });
  });

  it('uses Pi released resume identity without interpreting provider descriptor details', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'pi',
        metadata: {
          piSessionId: 'p1',
          agentRuntimeDescriptorV1: {
            v: 1,
            agentId: 'pi',
            provider: {
              resumeStrategy: 'sessionFileAbsolutePreferred',
              providerSessionId: 'p1',
              sessionFile: '/tmp/pi/sessions/2026-05-27T00-00-00-000Z_p1.jsonl',
            },
          },
        },
        accountSettings: {},
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'p1' });
  });

  it('rejects when vendor resume id is missing', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'claude',
        metadata: { flavor: 'claude' },
        accountSettings: {},
      }),
    ).toEqual({ eligible: false, reasonCode: 'vendor_resume_id_missing' });
  });

  it('uses the declared Codex runtime default when session metadata has no runtime identity', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: { codexSessionId: 'x1' },
        accountSettings: { codexBackendMode: 'mcp' },
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'x1' });
  });

  it('allows experimental codex resume when ACP is enabled by settings', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: { codexSessionId: 'x1' },
        accountSettings: { codexBackendMode: 'acp' },
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'x1' });
  });

  it('allows codex resume when appServer is enabled by settings', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: { codexSessionId: 'x1' },
        accountSettings: { codexBackendMode: 'appServer' },
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'x1' });
  });

  it('allows runtime-checked experimental Cursor resume when a session id is present', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'cursor',
        metadata: { cursorSessionId: 'cursor-session-1' },
        accountSettings: {},
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'cursor-session-1' });
  });

  it('does not impose a second experimental gate when Kiro declares resume support', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'kiro',
        metadata: { kiroSessionId: 'kiro-session-1' },
        accountSettings: {},
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'kiro-session-1' });
  });

  it('prefers persisted codexBackendMode metadata over account settings for appServer sessions', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: { codexSessionId: 'x1', codexBackendMode: 'appServer' },
        accountSettings: { codexBackendMode: 'mcp' },
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'x1' });
  });

  it('prefers persisted codexBackendMode metadata over account settings for mcp sessions', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: { codexSessionId: 'x1', codexBackendMode: 'mcp' },
        accountSettings: { codexBackendMode: 'appServer' },
      }),
    ).toEqual({ eligible: false, reasonCode: 'experimental_disabled' });
  });

  it('prefers the canonical runtime descriptor over legacy codexBackendMode metadata', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: {
          codexSessionId: 'x1',
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            agent: { backendMode: 'appServer', providerSessionId: 'x1' },
          },
          codexBackendMode: 'mcp',
        },
        accountSettings: { codexBackendMode: 'mcp' },
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'x1' });
  });

  it('infers appServer resume eligibility for legacy Codex sessions from generic codex control metadata', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: {
          codexSessionId: 'x1',
          sessionConfigOptionsV1: {
            v: 1,
            agentId: 'codex',
            updatedAt: 1,
            options: [],
          },
        },
        accountSettings: { codexBackendMode: 'mcp' },
      }),
    ).toEqual({ eligible: true, vendorResumeId: 'x1' });
  });

  it('rejects when the backend is disabled by account settings', () => {
    expect(
      evaluateVendorResumeEligibility({
        agentId: 'codex',
        metadata: { codexSessionId: 'x1' },
        // The fixture is the canonical PARSED projection, not a record keyed by
        // the same builder the policy used to call. Restating that builder here
        // made the assertion pass for any key vocabulary, including one the
        // catalog no longer stores.
        accountSettings: accountSettingsParse({
          codexBackendMode: 'acp',
          backendEnabledByTargetKey: {
            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: false,
          },
        }) as unknown as Record<string, unknown>,
      }),
    ).toEqual({ eligible: false, reasonCode: 'backend_disabled_by_account_settings' });
  });
});

describe('resolveAgentNativeResumeIdentityFromSessionMetadata', () => {
  it('returns the id from the Agent’s catalog-declared slot and nothing else', () => {
    expect(
      resolveAgentNativeResumeIdentityFromSessionMetadata('claude', {
        claudeSessionId: 'claude-1',
        claudeTranscriptPath: '/home/u/.claude/p/claude-1.jsonl',
      }),
    ).toEqual({ v: 1, vendorResumeId: 'claude-1' });
  });

  it('returns the id whether or not the Agent’s log path is stored', () => {
    expect(
      resolveAgentNativeResumeIdentityFromSessionMetadata('claude', { claudeSessionId: 'claude-1' }),
    ).toEqual({ v: 1, vendorResumeId: 'claude-1' });
  });

  it('returns null when the Agent has no recorded id', () => {
    expect(resolveAgentNativeResumeIdentityFromSessionMetadata('claude', { codexSessionId: 'c' })).toBeNull();
  });
});

describe('resolveAgentNativeTranscriptPathFromSessionMetadata', () => {
  /**
   * The successor-facing POINTER, and the one surviving reader of the
   * catalog-declared log-path slot. Its whole job is to hand the incoming Agent
   * somewhere to read; it decides nothing about resuming (`AM-24`).
   */
  it('reads the declaring Agent’s own log path', () => {
    expect(
      resolveAgentNativeTranscriptPathFromSessionMetadata('claude', {
        claudeSessionId: 'claude-1',
        claudeTranscriptPath: ' /home/u/.claude/p/claude-1.jsonl ',
      }),
    ).toBe('/home/u/.claude/p/claude-1.jsonl');
  });

  it('never hands one Agent another Agent’s log', () => {
    // Codex declares no log-path slot; borrowing Claude's key would point the
    // reader at a conversation that is not the one being handed over.
    expect(
      resolveAgentNativeTranscriptPathFromSessionMetadata('codex', {
        codexSessionId: 'codex-1',
        claudeTranscriptPath: '/home/u/.claude/p/claude-1.jsonl',
      }),
    ).toBeNull();
  });

  it('reads a blank or non-string slot as no log', () => {
    expect(
      resolveAgentNativeTranscriptPathFromSessionMetadata('claude', { claudeTranscriptPath: '   ' }),
    ).toBeNull();
    expect(
      resolveAgentNativeTranscriptPathFromSessionMetadata('claude', { claudeTranscriptPath: 7 }),
    ).toBeNull();
  });
});

/**
 * An external (manifest-contributed) Agent has no generated `<vendor>SessionId`
 * slot and no generated session-control adapter. Its native conversation id
 * lives in `nativeResumeIdentityV1`; the runtime descriptor only attributes
 * that generic identity to the current Agent, and its payload remains opaque.
 */
describe('resolveVendorResumeIdFromSessionMetadata — external Agent identity', () => {
  const externalDescriptorMetadata = (providerSessionId: string, agentId = 'acme') => ({
    runtimeDescriptorV1: {
      v: 1,
      agentId,
      agent: {
        backendMode: 'custom',
        privateResumeFact: providerSessionId,
      },
    },
    nativeResumeIdentityV1: { v: 1, vendorResumeId: providerSessionId },
  });

  it('reads an external Agent’s native session id from the canonical Session identity carrier', () => {
    // Opaque Agent identity: resolved byte for byte, blank-only still absent.
    expect(
      resolveVendorResumeIdFromSessionMetadata('acme', externalDescriptorMetadata(' acme-native-1 ')),
    ).toBe(' acme-native-1 ');
    expect(
      resolveVendorResumeIdFromSessionMetadata('acme', externalDescriptorMetadata('   ')),
    ).toBeNull();
  });

  it('never hands one Agent another Agent’s descriptor session id', () => {
    expect(
      resolveVendorResumeIdFromSessionMetadata('acme', externalDescriptorMetadata('other-native-1', 'other')),
    ).toBeNull();
  });

  it('attributes generic native state to the bundled Agent named by a qualified runtime descriptor', () => {
    const descriptorFor = (pluginId: string) => externalDescriptorMetadata(' conversation-1 ',
      buildQualifiedPluginContributionKey({ pluginId, localId: 'antigravity' }));

    expect(resolveVendorResumeIdFromSessionMetadata('antigravity', descriptorFor('happier.agent.antigravity')))
      .toBe(' conversation-1 ');
    expect(resolveVendorResumeIdFromSessionMetadata('antigravity', descriptorFor('replacement.agent')))
      .toBeNull();
  });

  it('keeps Agent-owned resume details opaque without a generic provider-descriptor reader', () => {
    expect(
      resolveVendorResumeIdFromSessionMetadata('pi', {
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'pi',
          agent: {
            backendMode: 'rpc',
            providerSessionId: 'pi-bare-id',
            sessionFile: '/home/u/.pi/sessions/pi-1.json',
          },
        },
      }),
    ).toBeNull();
  });

  it('keeps a bundled Agent released flat field authoritative over opaque descriptor data', () => {
    expect(
      resolveVendorResumeIdFromSessionMetadata('claude', {
        claudeSessionId: 'claude-flat-1',
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'claude',
          agent: { backendMode: 'sdk', providerSessionId: 'claude-descriptor-1' },
        },
      }),
    ).toBe('claude-flat-1');
  });
});
