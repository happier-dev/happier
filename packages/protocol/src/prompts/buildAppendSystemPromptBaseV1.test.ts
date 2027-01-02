import { describe, expect, it } from 'vitest';

import { getActionSpec } from '../actions/actionSpecs.js';
import { buildAppendSystemPromptBaseV1, buildCodingSessionPromptPlanBaseV1 } from './buildAppendSystemPromptBaseV1.js';

import { renderSessionInputPromptPlanV1 } from './promptPlanV1.js';
import { readSessionInputPromptUserTextV1 } from './systemPromptBaseV1.js';

describe('buildAppendSystemPromptBaseV1', () => {
  it('removes only the helper advice when the Account turns it off', () => {
    const on = buildAppendSystemPromptBaseV1({ settings: {}, base: 'BASE' });
    const off = buildAppendSystemPromptBaseV1({
      settings: { codingPromptBehaviorV1: { workingWithHelpersGuidance: false } },
      base: 'BASE',
    });
    expect(off).toContain('## How to take on work');
    expect(off).toContain('Before you finish, compare the result with what the user asked for.');
    expect(on).toBe(off + '\n\n' + on.slice(on.indexOf('## Working with helpers')));
    expect(on).toContain('Keep steps that need each other with one agent.');
    expect(off).not.toContain('## Working with helpers');
  });

  it.each([true, false])('hides the work advice in sent input with helper guidance set to %s', workingWithHelpersGuidance => {
    const plan = buildCodingSessionPromptPlanBaseV1({ settings: { codingPromptBehaviorV1: { workingWithHelpersGuidance } } });
    expect(readSessionInputPromptUserTextV1(renderSessionInputPromptPlanV1(plan) + '\n\nReview the release.'))
      .toBe('Review the release.');
  });

  it('includes the Plan-first guidance in the work advice', () => {
    expect(buildAppendSystemPromptBaseV1({ settings: {} })).toContain(
      'If the user wants to see the plan first, switch this Session to Plan with session.mode.set before you start anything. Then show the plan and wait until they start it.',
    );
  });
  it('places fresh-Bot first-message guidance in the canonical coding base', () => {
    const text = buildAppendSystemPromptBaseV1({ settings: {}, createdAsBot: true });
    expect(text).toMatch(/task or remit[\s\S]*proceed[\s\S]*without asking/i);
    expect(text).toMatch(/one concise focus question/i);
    expect(text).toMatch(/persona name/i);
    expect(text).not.toContain('task changes significantly');
  });
  it('returns just the base prompt when Happier tools are off', () => {
    expect(buildAppendSystemPromptBaseV1({
      settings: {},
      base: 'BASE',
      sessionMetadata: { mcpSelectionV1: { happierToolsEnabled: false } },
    })).toBe('BASE');
  });

  it('honors an explicit guidance opt-out', () => {
    expect(buildAppendSystemPromptBaseV1({
      settings: {
        executionRunsGuidanceEnabled: false,
        executionRunsGuidanceEntries: [{ id: 'rule', description: 'Use a Happier review run' }],
      },
      base: 'BASE',
    })).toMatch(/^BASE\n\n## How to take on work\n/);
  });

  it('does not mention custom rules when no valid enabled rules exist', () => {
    const out = buildAppendSystemPromptBaseV1({
      settings: {
        executionRunsGuidanceEntries: [
          { id: 'disabled', description: 'Disabled custom rule', enabled: false },
          { id: 'invalid', description: '   ', enabled: true },
        ],
      },
      base: 'BASE',
    });

    expect(out).toMatch(/^BASE\n\n## How to take on work\n/);
    expect(out.toLowerCase()).not.toContain('custom rule');
    expect(out).not.toContain('Disabled custom rule');
  });

  it('does not freeze legacy routing entries into the fresh-session base', () => {
    const out = buildAppendSystemPromptBaseV1({
      settings: {
        executionRunsGuidanceEnabled: true,
        executionRunsGuidanceEntries: [
          {
            id: 'g1',
            description: 'Always use execution runs for code reviews.',
            enabled: true,
            suggestedBackendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          },
        ],
      },
      base: 'BASE',
    });

    expect(out).toMatch(/^BASE\n\n## How to take on work\n/);
    expect(out).not.toContain('Always use execution runs for code reviews.');
  });

  it('appends memory recall guidance only when explicitly enabled', () => {
    const withMemory = buildAppendSystemPromptBaseV1({
      settings: {},
      base: 'BASE',
      memoryRecallGuidanceEnabled: true,
    });
    const withoutMemory = buildAppendSystemPromptBaseV1({
      settings: {},
      base: 'BASE',
      memoryRecallGuidanceEnabled: false,
    });

    expect(withMemory).toContain('If the user asks you to remember or find something from past conversations');
    // Agents are offered `action_execute` by default, not a named tool per memory Action.
    expect(withMemory).toContain('with the `action_execute` tool');
    for (const actionId of ['memory.read', 'memory.search', 'memory.get_window'] as const) {
      expect(withMemory).toContain(`\`${getActionSpec(actionId).id}\``);
    }
    expect(withMemory).not.toMatch(/memory_(read|search|get_window)/);
    expect(withoutMemory).not.toContain('If the user asks you to remember or find something from past conversations');
  });

  it('omits session title instructions when coding prompt title updates are disabled', () => {
    const out = buildAppendSystemPromptBaseV1({
      settings: {
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'disabled',
          responseOptions: 'agent',
        },
      },
      memoryRecallGuidanceEnabled: false,
    });

    expect(out).not.toContain('# Session title');
    expect(out).not.toContain('change_title');
    expect(out).toContain('# Options');
    expect(out).toContain('# Attachments');
  });

  it('omits session title instructions when the delivery has no title tool', () => {
    const out = buildAppendSystemPromptBaseV1({
      settings: {},
      memoryRecallGuidanceEnabled: false,
      sessionTitleToolAvailable: false,
    });

    expect(out).not.toContain('# Session title');
    expect(out).not.toContain('change_title');
    expect(out).toContain('# Attachments');
  });

  it('uses start-only session title instructions for the persisted initial mode', () => {
    const out = buildAppendSystemPromptBaseV1({
      settings: {
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'initial',
          responseOptions: 'disabled',
        },
      },
      memoryRecallGuidanceEnabled: false,
    });

    expect(out).toContain('# Session title');
    expect(out).toContain('first user message');
    expect(out).toContain('call the change_title tool only if the Session has no title');
    expect(out).not.toContain('task changes significantly');
    expect(out).not.toContain('# Options');
  });

  it('uses ongoing session title instructions for ongoing title updates', () => {
    const out = buildAppendSystemPromptBaseV1({
      settings: {
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'ongoing',
          responseOptions: 'disabled',
        },
      },
      memoryRecallGuidanceEnabled: false,
    });

    expect(out).toContain('# Session title');
    expect(out).toContain('first user message');
    expect(out).toContain('task changes significantly');
    expect(out).not.toContain('# Options');
  });

  it('omits options instructions when coding prompt response options are disabled', () => {
    const out = buildAppendSystemPromptBaseV1({
      settings: {
        codingPromptBehaviorV1: {
          v: 1,
          sessionTitleUpdates: 'ongoing',
          responseOptions: 'disabled',
        },
      },
      memoryRecallGuidanceEnabled: false,
    });

    expect(out).toContain('# Session title');
    expect(out).not.toContain('# Options');
    expect(out).not.toContain('# Plan mode with options');
    expect(out).not.toContain('<options>');
    expect(out).toContain('# Attachments');
  });
});
