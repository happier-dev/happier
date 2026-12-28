import { describe, expect, it } from 'vitest';

import { deriveBoxPublicKeyFromSeed, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { projectCurrentAgentSessionView } from '@happier-dev/agents';

import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import type { Credentials } from '@/persistence';
import { createSessionTitleMetadataUpdater } from '@happier-dev/protocol';

import { resolveEffectiveCodingPromptText, type PromptArtifactRecord } from './resolveEffectiveCodingPrompt';

function createPromptDocArtifactRecord(params: Readonly<{
  artifactId: string;
  markdown: string;
  recipientPublicKey: Uint8Array;
}>): PromptArtifactRecord {
  const dataKey = new Uint8Array(32).fill(7);
  const encryptedDataKey = sealEncryptedDataKeyEnvelopeV1({
    dataKey,
    recipientPublicKey: params.recipientPublicKey,
    randomBytes: (size) => new Uint8Array(size).fill(3),
  });

  return {
    id: params.artifactId,
    body: encodeBase64(encryptWithDataKey({
      body: JSON.stringify({
        v: 1,
        markdown: params.markdown,
        createdAtMs: 1,
        updatedAtMs: 1,
      }),
    }, dataKey)),
    dataEncryptionKey: encodeBase64(encryptedDataKey),
  };
}

type DataKeyCredentials = Credentials & {
  encryption: Extract<Credentials['encryption'], { type: 'dataKey' }>;
};

function createCredentials(): DataKeyCredentials {
  const machineKey = new Uint8Array(32).fill(9);
  return {
    token: 'token',
    encryption: {
      type: 'dataKey',
      machineKey,
      publicKey: deriveBoxPublicKeyFromSeed(machineKey),
    },
  };
}

describe('resolveEffectiveCodingPromptText', () => {
  it.each(['native_mcp', 'shell_bridge'] as const)('omits disabled Happier tool guidance with %s delivery', async (toolDelivery) => {
    const prompt = await resolveEffectiveCodingPromptText({
      credentials: createCredentials(),
      settings: {},
      profileId: null,
      sessionMetadata: { mcpSelectionV1: { happierToolsEnabled: false } },
      toolDelivery,
      toolDeliverySessionId: 'restricted-session',
      toolDeliveryDirectory: '/workspace',
      executionRunsFeatureEnabled: true,
      memoryRecallGuidanceEnabled: true,
    });
    expect(prompt).not.toContain('change_title');
    expect(prompt).not.toContain('memory_search');
    expect(prompt).not.toContain('Happier-Managed Runs');
    expect(prompt).not.toContain('happier tools');
    expect(prompt).toContain('Linked workspace files');
  });

  it.each(['native_mcp', 'shell_bridge'] as const)('preserves an existing title under initial title policy with %s delivery', async (toolDelivery) => {
    const input = {
      credentials: createCredentials(),
      settings: { codingPromptBehaviorV1: { sessionTitleUpdates: 'initial' } },
      profileId: null,
      sessionMetadata: projectCurrentAgentSessionView({
        metadata: createSessionTitleMetadataUpdater({ title: 'Original task', updatedAt: 1 })({ flavor: 'claude' }),
        target: { agentId: 'codex', updatedAtMs: 2 },
      }),
      toolDelivery,
      toolDeliverySessionId: 'session-1',
      toolDeliveryDirectory: '/workspace',
      memoryRecallGuidanceEnabled: false,
    } as const;

    const continuation = await resolveEffectiveCodingPromptText(input);
    expect(continuation).not.toContain('change_title');
    expect(continuation).toContain('Linked workspace files');

    const untitled = await resolveEffectiveCodingPromptText({ ...input, sessionMetadata: { summary: { text: '  ' } } });
    expect(untitled).toContain('change_title');

    const ongoing = await resolveEffectiveCodingPromptText({
      ...input,
      settings: { codingPromptBehaviorV1: { sessionTitleUpdates: 'ongoing' } },
    });
    expect(ongoing).toContain('change_title');
  });

  it.each([
    { providerId: 'claude', responseOptions: 'agent', optionsBlock: false, questionTool: true },
    { providerId: 'codex', responseOptions: 'agent', optionsBlock: true, questionTool: false },
    { providerId: 'claude', responseOptions: 'disabled', optionsBlock: false, questionTool: false },
    { providerId: 'codex', responseOptions: 'disabled', optionsBlock: false, questionTool: false },
  ])('gives $providerId one way to ask with response options $responseOptions', async (scenario) => {
    const prompt = await resolveEffectiveCodingPromptText({
      credentials: createCredentials(),
      settings: { codingPromptBehaviorV1: { responseOptions: scenario.responseOptions } },
      profileId: null,
      providerId: scenario.providerId,
      memoryRecallGuidanceEnabled: false,
    });
    expect(prompt.includes('<options>')).toBe(scenario.optionsBlock);
    expect(prompt.includes('# Asking the user')).toBe(scenario.questionTool);
  });

  it.each([
    { tools: ['Read', 'Edit'], questionTool: false },
    { tools: 'Read,Edit', questionTool: false },
    { tools: [], questionTool: false },
    { tools: ['Read', 'AskUserQuestion'], questionTool: true },
    { tools: 'default', questionTool: true },
    { tools: { type: 'preset', preset: 'claude_code' }, questionTool: true },
  ])('keeps the options block when the Claude tool set $tools excludes the question tool', async ({ tools, questionTool }) => {
    const prompt = await resolveEffectiveCodingPromptText({
      credentials: createCredentials(),
      settings: { claudeRemoteAdvancedOptionsJson: JSON.stringify({ tools }) },
      profileId: null,
      providerId: 'claude',
      memoryRecallGuidanceEnabled: false,
    });
    expect(prompt.includes('# Asking the user')).toBe(questionTool);
    expect(prompt.includes('<options>')).toBe(!questionTool);
  });

  it('decrypts referenced prompt docs and caches artifact bodies across calls', async () => {
    const credentials = createCredentials();

    const artifactById: Record<string, PromptArtifactRecord> = {
      d1: createPromptDocArtifactRecord({
        artifactId: 'd1',
        markdown: 'Hello from coding',
        recipientPublicKey: credentials.encryption.publicKey,
      }),
      d2: createPromptDocArtifactRecord({
        artifactId: 'd2',
        markdown: 'Hello from profile',
        recipientPublicKey: credentials.encryption.publicKey,
      }),
    };

    let fetchCount = 0;
    const cache = new Map<string, string | null>();
    const settings = {
      promptStacksV1: {
        v: 1,
        surfaces: {
          coding: [
            {
              id: 'e1',
              ref: { kind: 'doc', artifactId: 'd1' },
              enabled: true,
              placement: 'system_append',
              editPolicy: 'user_only',
            },
          ],
          voice: [],
          profilesById: {
            p1: [
              {
                id: 'e2',
                ref: { kind: 'doc', artifactId: 'd2' },
                enabled: true,
                placement: 'system_append',
                editPolicy: 'user_only',
              },
            ],
          },
        },
      },
      executionRunsGuidanceEnabled: false,
    };

    const first = await resolveEffectiveCodingPromptText({
      credentials,
      settings,
      profileId: 'p1',
      baseOverride: 'BASE',
      cache,
      fetchPromptArtifactRecord: async (artifactId: string) => {
        fetchCount += 1;
        return artifactById[artifactId] ?? null;
      },
      executionRunsFeatureEnabled: false,
    });

    const second = await resolveEffectiveCodingPromptText({
      credentials,
      settings,
      profileId: 'p1',
      baseOverride: 'BASE',
      cache,
      fetchPromptArtifactRecord: async (artifactId: string) => {
        fetchCount += 1;
        return artifactById[artifactId] ?? null;
      },
      executionRunsFeatureEnabled: false,
    });

    expect(first).toBe('BASE\n\nHello from coding\n\nHello from profile');
    expect(second).toBe(first);
    expect(fetchCount).toBe(2);
  });

  it('appends memory recall guidance when explicitly enabled', async () => {
    const credentials = createCredentials();

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings: {},
      profileId: null,
      baseOverride: 'BASE',
      executionRunsFeatureEnabled: false,
      memoryRecallGuidanceEnabled: true,
      fetchPromptArtifactRecord: async () => null,
    });

    expect(out).toContain('BASE');
    expect(out).toContain('If the user asks you to remember or find something from past conversations');
    expect(out).toContain('use `memory_search` first');
    expect(out).toContain('use `memory_get_window`');
  });

  it('does not append repository tool-execution policy to Codex prompts', async () => {
    const credentials = createCredentials();

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings: {},
      profileId: null,
      baseOverride: 'BASE',
      executionRunsFeatureEnabled: false,
      providerId: 'codex',
      fetchPromptArtifactRecord: async () => null,
    });

    expect(out).toContain('BASE');
    expect(out).not.toContain('Tool execution ordering');
  });

  it('treats a null base override as dropping the shared base while preserving shell-bridge blocks', async () => {
    const credentials = createCredentials();

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings: {},
      profileId: null,
      baseOverride: null,
      executionRunsFeatureEnabled: false,
      providerId: 'codex',
      toolDelivery: 'shell_bridge',
      toolDeliverySessionId: 's1',
      toolDeliveryDirectory: '/tmp/worktree',
      fetchPromptArtifactRecord: async () => null,
    });

    expect(out).not.toContain('You are an AI assistant');
    expect(out).not.toContain('Tool execution ordering');
    expect(out).toContain('Happier tools are available through the CLI bridge');
  });

  it('omits shell-bridge title guidance when coding prompt title updates are disabled', async () => {
    const credentials = createCredentials();

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings: {
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'disabled',
          responseOptions: 'agent',
        },
      },
      profileId: null,
      executionRunsFeatureEnabled: false,
      toolDelivery: 'shell_bridge',
      toolDeliverySessionId: 's1',
      toolDeliveryDirectory: '/tmp/worktree',
      fetchPromptArtifactRecord: async () => null,
    });

    expect(out).toContain('Happier tools are available through the CLI bridge');
    expect(out).toContain('when you need to discover the available built-in Happier tools');
    expect(out).toContain('Use the listed tool `name` verbatim for `--tool`');
    expect(out).toContain('ActionSpec IDs (for example, `subagents.delegate.start`) are not tool names');
    expect(out).toContain('invoke the listed `action_execute` tool and pass the ID as `actionId`');
    expect(out).not.toContain('change_title');
    expect(out).not.toContain('rename the session');
    expect(out).not.toContain('# Session title');
  });

  it('omits shell-bridge title guidance when a profile codingPromptBehaviorV1 override disables title updates', async () => {
    const credentials = createCredentials();

    const settings = {
      codingPromptBehaviorV1: {
        v: 1,
        sessionTitleUpdates: 'ongoing',
        responseOptions: 'agent',
      },
      profiles: [
        {
          id: 'profile-no-titles',
          name: 'Profile (no titles)',
          codingPromptBehaviorV1: {
            v: 1,
            sessionTitleUpdates: 'disabled',
          },
        },
      ],
    };

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings,
      profileId: 'profile-no-titles',
      executionRunsFeatureEnabled: false,
      toolDelivery: 'shell_bridge',
      toolDeliverySessionId: 's1',
      toolDeliveryDirectory: '/tmp/worktree',
      fetchPromptArtifactRecord: async () => null,
    });

    // The profile override must reach the tool-delivery appendix too, not only the
    // base blocks: no rename guidance may appear anywhere in the composed prompt.
    expect(out).not.toContain('change_title');
    expect(out).not.toContain('rename the session');
    expect(out).not.toContain('# Session title');
    expect(out).not.toContain('Required first action');
    expect(out).toContain('Happier tools are available through the CLI bridge');
  });

  it('keeps shell-bridge title guidance when no profile override applies (REQ-2)', async () => {
    const credentials = createCredentials();

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings: {
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'ongoing',
          responseOptions: 'agent',
        },
      },
      profileId: null,
      executionRunsFeatureEnabled: false,
      toolDelivery: 'shell_bridge',
      toolDeliverySessionId: 's1',
      toolDeliveryDirectory: '/tmp/worktree',
      fetchPromptArtifactRecord: async () => null,
    });

    expect(out).toContain('Happier tools are available through the CLI bridge');
    expect(out).toContain('# Session title');
    expect(out).toContain('change_title');
  });

  it('leaves the shell-bridge appendix unchanged when the profile override sets only responseOptions', async () => {
    const credentials = createCredentials();

    const settings = {
      codingPromptBehaviorV1: {
        v: 1,
        sessionTitleUpdates: 'ongoing',
        responseOptions: 'agent',
      },
      profiles: [
        {
          id: 'profile-options-only',
          name: 'Profile (options only)',
          codingPromptBehaviorV1: {
            v: 1,
            responseOptions: 'disabled',
          },
        },
      ],
    };

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings,
      profileId: 'profile-options-only',
      executionRunsFeatureEnabled: false,
      toolDelivery: 'shell_bridge',
      toolDeliverySessionId: 's1',
      toolDeliveryDirectory: '/tmp/worktree',
      fetchPromptArtifactRecord: async () => null,
    });

    // responseOptions does not affect the appendix; title guidance stays from the global.
    expect(out).toContain('# Session title');
    expect(out).toContain('change_title');
    expect(out).not.toContain('# Options');
  });

  it.each([undefined, 'initial'] as const)('uses start-only shell-bridge title guidance for %s title updates', async (sessionTitleUpdates) => {
    const credentials = createCredentials();

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings: {
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates,
          responseOptions: 'disabled',
        },
      },
      profileId: null,
      executionRunsFeatureEnabled: false,
      toolDelivery: 'shell_bridge',
      toolDeliverySessionId: 's1',
      toolDeliveryDirectory: '/tmp/worktree',
      fetchPromptArtifactRecord: async () => null,
    });

    expect(out).toContain('rename the session before replying');
    expect(out).not.toContain('again if the task changes significantly');
  });

  it('applies prompt personalization settings to the effective coding prompt', async () => {
    const credentials = createCredentials();

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings: {
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'disabled',
          responseOptions: 'disabled',
        },
      },
      profileId: null,
      executionRunsFeatureEnabled: false,
      fetchPromptArtifactRecord: async () => null,
    });

    expect(out).toContain('# Attachments');
    expect(out).not.toContain('# Session title');
    expect(out).not.toContain('change_title');
    expect(out).not.toContain('# Options');
    expect(out).not.toContain('# Plan mode with options');
    expect(out).not.toContain('<options>');
  });

  it('applies a profile codingPromptBehaviorV1 override that disables responseOptions', async () => {
    const credentials = createCredentials();

    const settings = {
      profiles: [
        {
          id: 'profile-no-options',
          name: 'Profile (no options)',
          codingPromptBehaviorV1: {
            v: 1,
            responseOptions: 'disabled',
          },
        },
      ],
    };

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings,
      profileId: 'profile-no-options',
      executionRunsFeatureEnabled: false,
      providerId: 'claude',
      fetchPromptArtifactRecord: async () => null,
    });

    // Override wins: responseOptions disabled => options block omitted.
    expect(out).not.toContain('# Options');
    expect(out).not.toContain('<options>');
    // The other knob still inherits the global default (initial title update).
    expect(out).toContain('# Session title');
  });

  it('inherits the global default when the selected profile has no codingPromptBehaviorV1 override', async () => {
    const credentials = createCredentials();

    const settings = {
      profiles: [
        {
          id: 'profile-default',
          name: 'Profile (default)',
          // No codingPromptBehaviorV1 field => inherit global default.
        },
      ],
    };

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings,
      profileId: 'profile-default',
      executionRunsFeatureEnabled: false,
      providerId: 'claude',
      fetchPromptArtifactRecord: async () => null,
    });

    // Global default responseOptions is 'agent' => Claude gets its question-tool guidance.
    expect(out).toContain('# Asking the user');
    expect(out).not.toContain('<options>');
  });

  it('applies a profile override that disables session title updates while leaving options at the global default', async () => {
    const credentials = createCredentials();

    const settings = {
      profiles: [
        {
          id: 'profile-no-title',
          name: 'Profile (no title)',
          codingPromptBehaviorV1: {
            v: 1,
            sessionTitleUpdates: 'disabled',
          },
        },
      ],
    };

    const out = await resolveEffectiveCodingPromptText({
      credentials,
      settings,
      profileId: 'profile-no-title',
      executionRunsFeatureEnabled: false,
      providerId: 'claude',
      fetchPromptArtifactRecord: async () => null,
    });

    // Override wins only for title; response options inherit the global default.
    expect(out).not.toContain('# Session title');
    expect(out).toContain('# Asking the user');
    expect(out).not.toContain('<options>');
  });
});
