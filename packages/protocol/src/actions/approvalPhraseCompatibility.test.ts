import { describe, expect, it } from 'vitest';
import { ActionIdSchema } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { buildApprovalPreviewSummary } from './executor/approvalPreparation.js';
import { fillApprovalPhrase } from './specs/approvalPhrase.js';
import fixtures from './approvalPhraseCompatibility.fixtures.json';

describe('English approval sentences', () => {
  it.each(fixtures)('keeps the captured text for $actionId', ({ actionId, input, context, expected }) => {
    const spec = getActionSpec(ActionIdSchema.parse(actionId));
    expect(buildApprovalPreviewSummary(spec, input, context)).toBe(expected);
    expect(buildApprovalPreviewSummary(spec, input, { ...context, phrase: fillApprovalPhrase })).toBe(expected);
  });
});
