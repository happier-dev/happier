import { describe, expect, it } from 'vitest';
import { ActionIdSchema } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { buildApprovalPreviewSummary } from './executor/approvalPreparation.js';
import { CrewUpdateApprovalFactsSchema } from './specs/crews.js';
import { fillApprovalPhrase } from './specs/approvalPhrase.js';
import fixtures from './approvalPhraseCompatibility.fixtures.json';

describe('English approval sentences', () => {
  it.each(fixtures)('keeps the captured text for $actionId', ({ actionId, input, context, expected }) => {
    const spec = getActionSpec(ActionIdSchema.parse(actionId));
    const { crewUpdate, ...facts } = context ?? {};
    const review = { ...facts, ...(crewUpdate ? { crewUpdate: CrewUpdateApprovalFactsSchema.parse(crewUpdate) } : {}) };
    expect(buildApprovalPreviewSummary(spec, input, review)).toBe(expected);
    expect(buildApprovalPreviewSummary(spec, input, { ...review, phrase: fillApprovalPhrase })).toBe(expected);
  });
});
