import { describe, expect, it } from 'vitest';
import { normalizeUsageQuery } from '../../inputs/usageQuery.js';
import { createUsageCoachDigestSuggestion } from './coachDigestSuggestion.js';

const endMs = Date.UTC(2026, 11, 22, 12);
const witnessed = { startMs: 0, endMs };

describe('createUsageCoachDigestSuggestion', () => {
  // A recurring review replays a rolling lookback; All time has none to replay.
  it.each([
    ['relative All time', { relative: 'all' }],
    ['stored unbounded range', {}],
    ['range with only an end', { endMs }],
  ] as const)('offers no recurring digest for %s', (_name, period) => {
    expect(
      createUsageCoachDigestSuggestion(
        normalizeUsageQuery({ period }),
        witnessed,
      ),
    ).toBeUndefined();
  });

  it('offers the bounded period as its lookback', () => {
    const startMs = endMs - 7 * 86_400_000;
    const suggestion = createUsageCoachDigestSuggestion(
      normalizeUsageQuery({ period: { startMs, endMs } }),
      { startMs, endMs },
    );
    expect(suggestion).toMatchObject({
      kind: 'recurring_automation',
      lookbackMs: 7 * 86_400_000,
    });
  });

  it('keeps the digest as the result of a run that could not notify anyone', () => {
    const definition = createUsageCoachDigestSuggestion(normalizeUsageQuery({ period: { relative: '30days' } }), witnessed)?.target.definition;
    // A person without a phone, email or webhook reads the digest in the run.
    expect(definition?.blocks.find(block => block.id === 'notify')).toMatchObject({ onFailure: { then: 'continue' } });
  });
});
