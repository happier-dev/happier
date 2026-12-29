import { describe, expect, it } from 'vitest';
import { AgentSessionProviderCheckpointMaxJsonBytesV1 } from '@happier-dev/protocol/runtime';
import { SessionIndexedIdentifierMaxLengthV1 } from '@happier-dev/protocol/sessions/idsV1';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

import {
  AgentRuntimeDaemonSessionDescriptorV1Schema,
  projectAgentRuntimeDaemonSessionOpenAttestationRequestV1,
  AgentRuntimeDaemonSessionOpenRequestV1Schema,
  AgentRuntimeDaemonSessionOpenAttestationRequestV1Schema,
  AgentRuntimeDaemonTurnContributionRequestV1Schema,
  AgentRuntimeDaemonTurnContributionsResultV1Schema,
  COMPOSER_STAGED_MEDIA_ADMISSION_SETTLEMENT_FIELD,
  extractComposerStagedMediaAdmissionSettlement,
} from './agentRuntimeRunnerProtocol';

describe('Runner Agent protocol', () => {
  it('preserves canonical Session identities across open and retained attestation carriers', () => {
    const sessionId = 's'.repeat(SessionIndexedIdentifierMaxLengthV1);
    for (const schema of [AgentRuntimeDaemonSessionOpenRequestV1Schema, AgentRuntimeDaemonSessionOpenAttestationRequestV1Schema]) {
      expect(schema.parse({ kind: 'create', sessionId, cwd: '/workspace' }).sessionId).toBe(sessionId);
      for (const invalidId of [`${sessionId}s`, ' lead', 'lead ']) {
        expect(schema.safeParse({ kind: 'create', sessionId: invalidId, cwd: '/workspace' }).success).toBe(false);
      }
    }
    expect(projectAgentRuntimeDaemonSessionOpenAttestationRequestV1({
      kind: 'create', sessionId, cwd: '/workspace',
    }).sessionId).toBe(sessionId);
    expect(() => projectAgentRuntimeDaemonSessionOpenAttestationRequestV1({
      kind: 'fork', sessionId, cwd: '/workspace',
      source: { sessionId: ' source', providerSessionId: 'provider', cwd: '/workspace' },
    })).toThrow();
  });
  it('keeps the private runner descriptor strict and bounded', () => {
    const descriptor = {
      v: 1,
      pluginId: 'happier.agent.codex',
      pluginVersion: '1.0.0',
      agentId: 'codex',
      backendId: 'codex',
      occurrenceId: 'occurrence:happier.agent.codex:1',
      sourceCustody: {
        kind: 'bundled_first_party' as const,
        packagedRuntime: {
          kind: 'cli_version_root' as const,
          versionRootId: 'cli-version-root-1',
        },
      },
      agentDeclaration: {
        provenance: 'first_party' as const,
        source: { kind: 'bundled' as const },
        definition: {
          id: 'codex',
          title: 'Codex',
          runtime: { kind: 'custom' as const },
          primary: 'sessions' as const,
          capabilities: {
            sessions: {
              open: ['create' as const],
              delivery: ['newTurn' as const],
              cancel: true,
            },
          },
        },
      },
    } as const;

    expect(
      AgentRuntimeDaemonSessionDescriptorV1Schema.safeParse(descriptor)
        .success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonSessionDescriptorV1Schema.safeParse({
        ...descriptor,
        unexpected: true,
      }).success,
    ).toBe(false);
    expect(
      AgentRuntimeDaemonSessionDescriptorV1Schema.safeParse({
        ...descriptor,
        agentDeclaration: {
          ...descriptor.agentDeclaration,
          manifestDigest: 'manifest:codex-generation-1',
        },
      }).success,
    ).toBe(false);
    const runtimeAuthorityDescriptor = {
      ...descriptor,
      runtimeAuthority: {
        runtimeCapabilities: ['sessionHooks'],
      },
    } as const;
    expect(
      AgentRuntimeDaemonSessionDescriptorV1Schema.safeParse(
        runtimeAuthorityDescriptor,
      ).success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonSessionDescriptorV1Schema.safeParse({
        ...runtimeAuthorityDescriptor,
        runtimeAuthority: {
          ...runtimeAuthorityDescriptor.runtimeAuthority,
          permissions: ['process.spawn'],
        },
      }).success,
    ).toBe(false);
  });

  it('accepts the maximum qualified external Agent identity in both routing fields', () => {
    const pluginId = 'p'.repeat(256);
    const localId = 'a'.repeat(256);
    const agentId = `${pluginId}/${localId}`;
    const descriptor = {
      v: 1 as const,
      pluginId,
      pluginVersion: '1.0.0',
      agentId,
      backendId: agentId,
      occurrenceId: `occurrence:${pluginId}:1`,
      sourceCustody: {
        kind: 'managed' as const,
        immutableGenerationId: 'generation-1',
        installSource: 'npm' as const,
      },
    };
    expect(AgentRuntimeDaemonSessionDescriptorV1Schema.safeParse(descriptor).success).toBe(true);
  });

  it.each([
    {
      kind: 'create',
      sessionId: 'session-create',
      cwd: '/workspace',
    },
    {
      kind: 'resume',
      sessionId: 'session-resume',
      cwd: '/workspace',
      providerSessionId: 'provider-session-1',
    },
    {
      kind: 'fork',
      sessionId: 'session-fork',
      cwd: '/workspace/fork',
      source: {
        sessionId: 'session-source',
        providerSessionId: 'provider-session-source',
        cwd: '/workspace/source',
      },
    },
  ] as const)('accepts a strict $kind session-open request', (request) => {
    const skills = {
      pluginRoot: '/skills/session',
      skillsRoot: '/skills/session/skills',
      items: [{ name: 'review', skillId: 'library-review', digest: 'sha256:review', directory: '/skills/session/skills/source-review' }],
      nativeDisables: [{ name: 'native-review', path: '/native/review/SKILL.md' }],
    } satisfies NonNullable<AgentSessionOpenRequest['skills']>;
    const deliveredRequest = { ...request, skills, mcpServersStrictMode: true };
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse(deliveredRequest).skills).toEqual(skills);
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse(deliveredRequest).mcpServersStrictMode).toBe(true);
    const idleCompaction = { enabled: false, minContextTokens: 0 };
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse({ ...request, idleCompaction }).idleCompaction).toEqual(idleCompaction);
    for (const invalid of [
      { enabled: true, cacheWindowOverrideMs: 1 }, { enabled: true, minContextTokens: -1 },
      { enabled: true, minContextTokens: 0.5 }, { enabled: true, minContextTokens: Number.MAX_SAFE_INTEGER + 1 },
    ]) expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.safeParse({ ...request, idleCompaction: invalid }).success).toBe(false);
    // The durable record names this open and nothing it was started with.
    expect(projectAgentRuntimeDaemonSessionOpenAttestationRequestV1({ ...deliveredRequest, idleCompaction, sessionDirectoryKind: 'path',
      stateSharing: { configMode: 'linked', stateMode: 'shared' },
      launchEnvironment: { values: { PROVIDER_KEY: 'fixture-key' }, unset: [] },
      mcpServers: { docs: { command: '/tools/docs', env: { DOCS_KEY: 'fixture-key' } } } })).toEqual(request);
    expect(AgentRuntimeDaemonSessionOpenAttestationRequestV1Schema.safeParse(deliveredRequest).success).toBe(false);
    for (const invalidSkills of [
      { ...skills, unexpected: true },
      { ...skills, pluginRoot: '' },
      { ...skills, items: [{ ...skills.items[0], digest: 42 }] },
      { ...skills, items: [{ ...skills.items[0], directory: undefined }] },
      { ...skills, items: [{ ...skills.items[0], content: 'undeclared body' }] },
      { ...skills, nativeDisables: [{ ...skills.nativeDisables[0], unexpected: true }] },
    ]) {
      expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.safeParse({ ...request, skills: invalidSkills }).success).toBe(false);
    }
    expect(
      AgentRuntimeDaemonSessionOpenRequestV1Schema.safeParse(request)
        .success,
    ).toBe(true);
    for (const sessionDirectoryKind of ['path', 'managed']) {
      expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse({
        ...request,
        sessionDirectoryKind,
      })).toMatchObject({ sessionDirectoryKind });
    }
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.safeParse({
      ...request,
      sessionDirectoryKind: 'Managed',
    }).success).toBe(false);
    expect(
      AgentRuntimeDaemonSessionOpenRequestV1Schema.safeParse({
        ...request,
        unexpected: true,
      }).success,
    ).toBe(false);
  });

  it.each([
    { kind: 'create' as const },
    { kind: 'resume' as const, providerSessionId: 'native-session' },
  ])('attests the identity of a returning $kind with a saved model', kind => {
    const identity = { ...kind, sessionId: 'returning-session', cwd: '/workspace' };
    const request = { ...identity, restoreSavedModel: true as const };
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse(request)).toEqual(request);
    expect(projectAgentRuntimeDaemonSessionOpenAttestationRequestV1(request)).toEqual(identity);
  });

  it('carries strict native-return identity to the runner but not durable open attestation', () => {
    const request = {
      kind: 'resume' as const,
      sessionId: 'session-resume',
      cwd: '/workspace',
      providerSessionId: 'provider-session-1',
      strictNativeResumeIdentity: true,
    };

    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse(request))
      .toMatchObject({ strictNativeResumeIdentity: true });
    expect(projectAgentRuntimeDaemonSessionOpenAttestationRequestV1(request))
      .not.toHaveProperty('strictNativeResumeIdentity');
  });

  it.each([
    {
      configMode: 'linked' as const,
      stateMode: 'shared' as const,
    },
    {
      configMode: 'isolated' as const,
      stateMode: 'isolated' as const,
    },
  ])('accepts the resolved %o state-sharing policy', (stateSharing) => {
    const request = {
      kind: 'create' as const,
      sessionId: 'session-state-sharing',
      cwd: '/workspace',
      stateSharing,
    };

    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.parse(request))
      .toMatchObject({ stateSharing });
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.safeParse({
      ...request,
      stateSharing: { ...stateSharing, unexpected: true },
    }).success).toBe(false);
  });

  it('rejects fork-open Provider checkpoints above the canonical byte bound', () => {
    expect(AgentRuntimeDaemonSessionOpenRequestV1Schema.safeParse({
      kind: 'fork',
      sessionId: 'session-fork',
      cwd: '/workspace/fork',
      source: {
        sessionId: 'session-source',
        providerSessionId: 'provider-session-source',
        cwd: '/workspace/source',
        target: {
          turnId: 'turn-1',
          providerCheckpoint: 'x'.repeat(
            AgentSessionProviderCheckpointMaxJsonBytesV1 + 1,
          ),
        },
      },
    }).success).toBe(false);
  });

  it('rejects unknown fields and oversized prompt results', () => {
    const result = {
      kind: 'prompt',
      promptAssetBlocks: [{
        id: 'prompt-1',
        scope: 'turn',
        text: 'Use the repository conventions.',
      }],
      toolPromptContributions: [],
    } as const;

    expect(
      AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse(result)
        .success,
    ).toBe(true);
    expect(
      AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
        ...result,
        unexpected: true,
      }).success,
    ).toBe(false);
    expect(
      AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
        ...result,
        promptAssetBlocks: [{
          ...result.promptAssetBlocks[0],
          text: 'x'.repeat(300_000),
        }],
      }).success,
    ).toBe(false);
  });

  it('keeps Composer resolution a bounded transient turn contribution', () => {
    const request = {
      kind: 'composerReference',
      reference: { pluginId: 'acme.issues', localId: 'issues' },
      candidateId: 'issue:42',
    } as const;
    const result = {
      kind: 'composerReference',
      resolution: {
        id: 'issue:42',
        label: 'Issue 42',
        context: 'Issue context safe for the prompt.',
      },
    } as const;

    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse(request).success)
      .toBe(true);
    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse({
      ...request,
      provider: request.reference,
    }).success).toBe(false);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse(result).success)
      .toBe(true);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
      ...result,
      resolution: {
        ...result.resolution,
        context: { path: '/workspace/secret.txt' },
      },
    }).success).toBe(false);
  });

  it('carries Composer attachment dispatch resolution with only the stable admission identity', () => {
    const request = {
      kind: 'composerAttachment',
      attachment: { pluginId: 'acme.review', localId: 'review-comment' },
      request: {
        sessionId: 'session-1',
        localId: 'local-1',
        attachments: [{
          instanceId: 'review-1',
          key: 'review-1',
          value: { reviewId: '42' },
        }],
      },
    } as const;
    const result = {
      kind: 'composerAttachment',
      result: {
        attachments: [{
          instanceId: 'review-1',
          status: 'ready',
          context: 'Fresh review context.',
          data: { refreshed: true },
        }],
      },
    } as const;

    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse(request).success)
      .toBe(true);
    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse({
      ...request,
      request: { ...request.request, messageId: 'forbidden' },
    }).success).toBe(false);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse(result).success)
      .toBe(true);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
      ...result,
      result: {
        ...result.result,
        attachments: [{ ...result.result.attachments[0], unknown: true }],
      },
    }).success).toBe(false);
  });

  it('carries Composer attachment post-acceptance notification without a terminal message identity', () => {
    const request = {
      kind: 'composerAttachmentAccepted',
      attachment: { pluginId: 'acme.review', localId: 'review-comment' },
      event: {
        sessionId: 'session-1',
        localId: 'local-1',
        attachments: [{
          instanceId: 'review-1',
          key: 'review-1',
          value: { reviewId: '42' },
        }],
      },
    } as const;
    const result = {
      kind: 'composerAttachmentAccepted',
    } as const;

    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse(request).success)
      .toBe(true);
    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse({
      ...request,
      event: { ...request.event, messageId: 'forbidden' },
    }).success).toBe(false);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse(result).success)
      .toBe(true);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
      ...result,
      accepted: true,
    }).success).toBe(false);
  });

  it('keeps staged-media settlement request-local and strict before Message admission', () => {
    const handle = {
      v: 1,
      id: 'composer-media-1',
      executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
      owner: { pluginId: 'com.example.media', localId: 'composer' },
      mediaKind: 'image',
      mimeType: 'image/png',
      name: 'review.png',
      sizeBytes: 67,
      sha256: 'a'.repeat(64),
    } as const;
    const settlement = {
      v: 1,
      releaseIntents: [{
        handle,
        executionTarget: handle.executionTarget,
        owner: handle.owner,
        claimant: {
          composer: { kind: 'session', sessionId: 'session-1' },
          attachmentInstanceId: 'attachment-1',
        },
      }],
      createdWorkspaceRelativePaths: [
        '.happier/uploads/messages/session-1/local-1/review.png',
      ],
      workingDirectory: '/tmp/session-1-workspace',
    } as const;

    const extracted = extractComposerStagedMediaAdmissionSettlement({
      text: 'Review this image.',
      [COMPOSER_STAGED_MEDIA_ADMISSION_SETTLEMENT_FIELD]: settlement,
    });

    expect(extracted.transformed).toEqual({ text: 'Review this image.' });
    expect(extracted.settlement).toEqual(settlement);
    const fullSnapshotSettlement = {
      ...settlement,
      releaseIntents: Array.from({ length: 128 }, (_, index) => ({
        ...settlement.releaseIntents[0], handle: { ...handle, id: `snapshot-${index}` },
      })),
    };
    expect(extractComposerStagedMediaAdmissionSettlement({
      [COMPOSER_STAGED_MEDIA_ADMISSION_SETTLEMENT_FIELD]: fullSnapshotSettlement,
    }).settlement?.releaseIntents).toHaveLength(128);
    expect(() => extractComposerStagedMediaAdmissionSettlement({
      [COMPOSER_STAGED_MEDIA_ADMISSION_SETTLEMENT_FIELD]: {
        ...fullSnapshotSettlement, releaseIntents: [...fullSnapshotSettlement.releaseIntents, settlement.releaseIntents[0]],
      },
    })).toThrow('Daemon returned an invalid staged-media admission settlement');
    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse({
      kind: 'settleComposerStagedMedia',
      outcome: 'accepted',
      settlement,
    }).success).toBe(true);
    expect(() => extractComposerStagedMediaAdmissionSettlement({
      [COMPOSER_STAGED_MEDIA_ADMISSION_SETTLEMENT_FIELD]: {
        ...settlement,
        releaseIntents: [{ ...settlement.releaseIntents[0], unexpected: true }],
      },
    })).toThrow('Daemon returned an invalid staged-media admission settlement');
  });

  it('carries bounded next-turn Agent composition without a raw runtime or prompt replacement', () => {
    const request = {
      kind: 'composition',
      runtimeFamily: 'hostSession',
      machineId: 'machine-1',
      featureIds: ['execution.runs'],
    } as const;
    const result = {
      kind: 'composition',
      managedPluginIds: ['example.agent-context-companion'],
      selectedTools: [{
        pluginId: 'example.agent-context-companion',
        localId: 'review-summary-tool',
      }],
      selectedToolBindings: [{
        tool: {
          toolId: 'example.agent-context-companion/review-summary-tool',
          actionId: 'example.agent-context-companion/actions/review-summary-tool',
          name: 'review_summary',
          title: 'Review summary',
          description: 'Summarize the bounded review transcript.',
          inputSchema: { type: 'object', additionalProperties: false },
          inputHints: {},
          safety: 'safe',
          contextualDefaults: { sessionId: 'current_session' },
          actionDefinition: {
            id: 'example.agent-context-companion/actions/review-summary-tool',
            safety: 'safe',
            sideEffectClass: 'read',
            returnsContent: 'none',
          },
          toolExposure: { mcp: 'discoverable_only' },
          examples: { voice: { argsExample: '{}' } },
          promptSnippet: 'Use review_summary when it helps the current turn.',
          promptGuidelines: ['Keep the summary tied to the requested review scope.'],
          availability: {
            when: { fact: 'host.feature', operator: 'enabled', value: 'summary' },
          },
          surfaces: ['agent', 'mcp'],
        },
        expectedContributorOccurrenceId: 'occurrence-g',
      }],
      toolPromptContributions: [{
        pluginId: 'example.agent-context-companion',
        id: 'review-summary-tool',
        title: 'Review summary',
        promptSnippet: 'Use the review summary tool when it is relevant.',
      }],
      promptAssetBlocks: [{
        id: 'plugin_prompt_asset.example.agent-context-companion/review-context',
        scope: 'turn',
        text: 'Keep the review bounded to the requested change.',
      }],
      additionalInstructions: [{
        pluginId: 'example.agent-context-companion',
        text: 'Preserve the session review cursor for the next turn.',
      }],
    } as const;

    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse(request).success)
      .toBe(true);
    const { contextualDefaults, actionDefinition, toolExposure } = result.selectedToolBindings[0].tool;
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse(result)).toMatchObject({
      success: true,
      data: {
        selectedToolBindings: [{
          expectedContributorOccurrenceId: result.selectedToolBindings[0].expectedContributorOccurrenceId,
          tool: { contextualDefaults, actionDefinition, toolExposure },
        }],
        additionalInstructions: result.additionalInstructions,
      },
    });
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
      ...result,
      selectedToolBindings: [{
        ...result.selectedToolBindings[0],
        tool: { ...result.selectedToolBindings[0].tool, runtimeCredentials: {} },
      }],
    }).success).toBe(false);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
      ...result,
      prompt: 'replace the complete provider prompt',
    }).success).toBe(false);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
      ...result,
      selectedTools: [{
        pluginId: 'unmanaged.plugin',
        localId: 'foreign-tool',
      }],
    }).success).toBe(false);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
      ...result,
      selectedToolBindings: [],
    }).success).toBe(false);
  });

  it('carries the bounded raw ACP request transform through the existing daemon turn channel', () => {
    const payload = {
      sessionId: 'host-session-1',
      agentId: 'codex',
      runtimeFamily: 'acpSession',
      method: 'session/prompt',
      request: {
        sessionId: 'provider-session-1',
        prompt: [{ type: 'text', text: 'hello' }],
      },
      timestampMs: 1,
    } as const;

    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse({
      kind: 'transformAgentRequest',
      payload,
    }).success).toBe(true);
    expect(AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse({
      kind: 'transformAgentRequest',
      payload,
    }).success).toBe(true);
  });

  it('carries an admitted ACP image intact through a turn contribution result', () => {
    const data = Buffer.alloc(7 * 1024 * 1024, 17).toString('base64');
    const result = {
      kind: 'transformAgentRequest',
      payload: {
        sessionId: 'host-session-1', agentId: 'codex', runtimeFamily: 'acpSession',
        method: 'session/prompt', timestampMs: 1,
        request: { sessionId: 'provider-session-1', prompt: [{ type: 'image', data, mimeType: 'image/png' }] },
      },
    } as const;
    expect(AgentRuntimeDaemonTurnContributionRequestV1Schema.safeParse(result).success).toBe(true);
    const parsed = AgentRuntimeDaemonTurnContributionsResultV1Schema.safeParse(result);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual(result);
  });
});
