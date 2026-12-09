import { describe, expect, it } from 'vitest';
import { WorkflowAgentLeafV1Schema, WorkflowDecisionModeV1Schema } from './workflowV1.js';

const baseStep = {
  kind: 'step' as const,
  id: 'triage',
  document: {
    text: 'Classify the incoming invoice based on the structured input.',
    references: [],
    attachments: [],
  },
  input: [{ kind: 'input' as const, name: 'filename' }],
  result: { kind: 'text' as const },
};

describe('WorkflowDecisionModeV1Schema & WorkflowAgentLeafV1Schema decisionMode', () => {
  it('accepts yesno, choice, and score decision modes with structured inputs', () => {
    expect(WorkflowDecisionModeV1Schema.safeParse({ kind: 'yesno' }).success).toBe(true);
    expect(WorkflowDecisionModeV1Schema.safeParse({
      kind: 'choice',
      choices: ['urgent', 'normal', 'ignore'],
    }).success).toBe(true);
    expect(WorkflowDecisionModeV1Schema.safeParse({
      kind: 'score',
      min: 1,
      max: 10,
    }).success).toBe(true);

    const parsedChoice = WorkflowAgentLeafV1Schema.safeParse({
      ...baseStep,
      decisionMode: { kind: 'choice', choices: ['urgent', 'normal', 'ignore'] },
    });
    expect(parsedChoice.success).toBe(true);
  });

  it('rejects raw {{...}} template interpolation inside decisionMode prompts at schema parse time', () => {
    const interpolated = WorkflowAgentLeafV1Schema.safeParse({
      ...baseStep,
      document: {
        text: 'Is {{event.payload.filename}} urgent?',
        references: [],
        attachments: [],
      },
      decisionMode: { kind: 'yesno' },
    });
    expect(interpolated.success).toBe(false);

    const unclosedBrace = WorkflowAgentLeafV1Schema.safeParse({
      ...baseStep,
      document: {
        text: 'Score this item: {{raw_untrusted_text',
        references: [],
        attachments: [],
      },
      decisionMode: { kind: 'score', min: 0, max: 5 },
    });
    expect(unclosedBrace.success).toBe(false);
  });

  it('rejects malformed choice or score bounds', () => {
    expect(WorkflowDecisionModeV1Schema.safeParse({ kind: 'choice', choices: ['only_one'] }).success).toBe(false);
    expect(WorkflowDecisionModeV1Schema.safeParse({ kind: 'choice', choices: ['a', ''] }).success).toBe(false);
    expect(WorkflowDecisionModeV1Schema.safeParse({ kind: 'score', min: 5, max: 5 }).success).toBe(false);
    expect(WorkflowDecisionModeV1Schema.safeParse({ kind: 'score', min: 10, max: 1 }).success).toBe(false);
  });

  it('still allows ordinary non-decision agent steps without decisionMode', () => {
    const regular = WorkflowAgentLeafV1Schema.safeParse({
      ...baseStep,
      document: {
        text: 'Explain how {{templates}} work in handlebars.',
        references: [],
        attachments: [],
      },
    });
    expect(regular.success).toBe(true);
  });
});
