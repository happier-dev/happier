import { describe, expect, it } from 'vitest';

import { HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1, HAPPIER_BASE_SYSTEM_PROMPT_V1, buildHappierBaseSystemPromptV1 } from './systemPromptBaseV1.js';

describe('HAPPIER_BASE_SYSTEM_PROMPT_V1', () => {
  it('documents inline @path workspace file references', () => {
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('Linked workspace files');
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('`@path`');
  });

  it('tells agents that Mermaid renders and how to keep a plan Happier can follow', () => {
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('`mermaid` code block');
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('keep exactly one step in progress');
  });

  it('omits plan steps and diagram suggestions only when the Account turned each switch off', () => {
    const prompt = (codingPromptBehaviorV1: unknown) => buildHappierBaseSystemPromptV1({ settings: { codingPromptBehaviorV1 } });
    expect(prompt({ planStepsGuidance: false })).not.toContain('# Plan steps');
    expect(prompt({ planStepsGuidance: false })).toContain('# Diagrams');
    expect(prompt({ visualSuggestions: false })).not.toContain('# Diagrams');
    expect(prompt({ visualSuggestions: false })).toContain('# Plan steps');
    for (const kept of [undefined, {}, { planStepsGuidance: true, visualSuggestions: true },
      { planStepsGuidance: 'off', visualSuggestions: 0 }]) {
      expect(prompt(kept)).toContain('# Plan steps');
      expect(prompt(kept)).toContain('# Diagrams');
    }
  });

  it('mentions change_title for session titles', () => {
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('change_title');
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('first user message');
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('MUST');
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('Prefer "mcp__happier__change_title"');
  });

  it('documents attachment blocks so referenced files are read before answering', () => {
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('[attachments]');
    expect(HAPPIER_BASE_SYSTEM_PROMPT_V1).toContain('attachments block');
  });

  it('states that relative attachment paths resolve against the session working directory', () => {
    expect(HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1).toMatch(/relative to the session working directory/i);
  });

  it('tells agents not to reopen image attachments that are already included inline', () => {
    expect(HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1).toMatch(/already included inline/i);
    expect(HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1).toContain('view_image');
  });
});
