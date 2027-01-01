import { describe, expect, it } from 'vitest';

import {
  CLAUDE_AGENT_SETTINGS_CONTRIBUTION,
  CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS,
  CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES,
  CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICIES,
  DEFAULT_CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICE,
  DEFAULT_CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICY,
  resolveClaudeYoloRemovalSafetyPolicy,
} from './definition.js';

describe('CLAUDE_AGENT_SETTINGS_CONTRIBUTION', () => {
  it('keeps transcript retention unmanaged until the account explicitly chooses a policy', () => {
    expect(CLAUDE_AGENT_SETTINGS_CONTRIBUTION.scope).toBe('account');
    expect(CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find((field) => field.id === 'claudeSessionRetentionV1'))
      .toMatchObject({ default: null });
    expect(CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS).toHaveProperty('claudeSessionRetentionV1', null);
  });

  it('exposes Happier attribution as an account setting that defaults off', () => {
    expect(CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find((field) => field.id === 'claudeCodeIncludeInNativeHistory'))
      .toMatchObject({ default: false, schema: { type: 'boolean' }, presentation: { control: 'switch' } });
  });

  it('lets the account choose how Claude SDK YOLO removal checks are handled, defaulting to ask', () => {
    const key = 'claudeYoloRemovalSafetyPolicy';
    const values = ['ask', 'deny', 'allow_once'];
    const field = CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find((entry) => entry.id === key);
    expect(CLAUDE_AGENT_SETTINGS_CONTRIBUTION.scope).toBe('account');
    expect(field).toMatchObject({
      default: 'ask',
      schema: { type: 'string', enum: values },
      presentation: { control: 'select', options: values.map((value) => expect.objectContaining({ value })) },
    });
    expect(CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS).toHaveProperty(key, 'ask');
    expect(CLAUDE_AGENT_SETTINGS_CONTRIBUTION.presentation.sections.find((section) => section.id === 'claude-remote-sdk')?.fields)
      .toContain(key);
    expect(values.map(resolveClaudeYoloRemovalSafetyPolicy)).toEqual(values);
    expect(resolveClaudeYoloRemovalSafetyPolicy(undefined)).toBe('ask');
    expect(resolveClaudeYoloRemovalSafetyPolicy('always')).toBe('ask');
  });

  it('offers Herdr through the existing unified terminal host setting', () => {
    const field = CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find(
      (entry) => entry.id === 'claudeUnifiedTerminalHost',
    );
    expect(field?.schema).toEqual(expect.objectContaining({
      enum: expect.arrayContaining(['herdr']),
    }));
    expect(field?.presentation).toEqual(expect.objectContaining({
      options: expect.arrayContaining([expect.objectContaining({ value: 'herdr' })]),
    }));
  });

  it('preserves released Agent Teams and advanced Agent SDK account settings in the canonical UI contribution', () => {
    const agentTeamsField = CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find(
      (entry) => entry.id === 'claudeCodeExperimentalAgentTeamsEnabled',
    );
    expect(agentTeamsField).toEqual(expect.objectContaining({
      id: 'claudeCodeExperimentalAgentTeamsEnabled',
      schema: expect.objectContaining({ type: 'boolean' }),
      default: false,
      presentation: { control: 'switch' },
    }));

    const advancedOptionsField = CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find(
      (entry) => entry.id === 'claudeRemoteAdvancedOptionsJson',
    );
    expect(advancedOptionsField).toEqual(expect.objectContaining({
      id: 'claudeRemoteAdvancedOptionsJson',
      schema: expect.objectContaining({
        type: 'string',
        maxLength: 16_384,
      }),
      default: '',
      presentation: { control: 'json' },
    }));

    expect(CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS).toMatchObject({
      claudeCodeExperimentalAgentTeamsEnabled: false,
      claudeRemoteAdvancedOptionsJson: '',
    });
    expect(CLAUDE_AGENT_SETTINGS_CONTRIBUTION.presentation.sections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'claude-code-experiments',
          fields: expect.arrayContaining(['claudeCodeExperimentalAgentTeamsEnabled']),
        }),
        expect.objectContaining({
          id: 'claude-remote-sdk',
          fields: expect.arrayContaining(['claudeRemoteAdvancedOptionsJson']),
        }),
      ]),
    );
  });

  it('keeps the legacy file checkpointing preference while hiding its settings control', () => {
    const field = CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find(
      (entry) => entry.id === 'claudeRemoteEnableFileCheckpointing',
    );
    expect(field).toMatchObject({
      schema: { type: 'boolean' },
      default: false,
      presentation: { hidden: true },
    });
    expect(CLAUDE_AGENT_SETTINGS_CONTRIBUTION.presentation.sections.flatMap((section) => section.fields))
      .not.toContain('claudeRemoteEnableFileCheckpointing');
  });

  it('defines the unified terminal resume-choice setting in the unified terminal section', () => {
    expect(CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES).toEqual([
      'ask_every_time',
      'resume_from_summary',
      'resume_full_session',
    ]);

    const field = CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find(
      (entry) => entry.id === 'claudeUnifiedTerminalResumeChoice',
    );
    expect(field).toEqual(expect.objectContaining({
      id: 'claudeUnifiedTerminalResumeChoice',
      schema: expect.objectContaining({
        type: 'string',
        enum: ['ask_every_time', 'resume_from_summary', 'resume_full_session'],
      }),
      default: 'ask_every_time',
    }));
    expect(CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS.claudeUnifiedTerminalResumeChoice).toBe('ask_every_time');
    expect(DEFAULT_CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICE).toBe('ask_every_time');
    expect(CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICIES).toEqual([
      'ask_every_time',
      'always_trust_happier_workspaces',
      'always_reject_happier_workspaces',
    ]);
    expect(CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS.claudeUnifiedTerminalWorkspaceTrust).toBe('ask_every_time');
    expect(DEFAULT_CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICY).toBe('ask_every_time');

    const section = CLAUDE_AGENT_SETTINGS_CONTRIBUTION.presentation.sections.find(
      (entry) => entry.id === 'claude-unified-terminal',
    );
    expect(section?.fields).toEqual([
      'claudeUnifiedTerminalEnabled',
      'claudeCodeModeEnabled',
      'claudeUnifiedTerminalHost',
      'claudeUnifiedTerminalResumeChoice',
      'claudeUnifiedTerminalQuestionResponseLocation',
      'claudeUnifiedTerminalPermissionResponseLocation',
      'claudeUnifiedTerminalWorkspaceTrust',
    ]);
  });
});


describe('Claude unified terminal response locations', () => {
  it('offers independent question and permission choices in the unified terminal section', () => {
    for (const key of ['claudeUnifiedTerminalQuestionResponseLocation', 'claudeUnifiedTerminalPermissionResponseLocation']) {
      expect(CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields.find(field => field.id === key))
        .toMatchObject({
          default: 'app_and_terminal',
          schema: { type: 'string', enum: ['app_and_terminal', 'app_only', 'terminal_only'] },
          presentation: { control: 'select' },
        });
    }
  });
});
