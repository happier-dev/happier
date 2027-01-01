import { describe, expect, it } from 'vitest';

import { admitCanonicalProtocolComposableSchema } from '../plugins/actions/protocolComposableSchema.js';
import { ScmComparisonSchema, ScmComparisonSourceProtocolSchema } from './comparison.js';

describe('SCM comparison inventory', () => {
  it('carries a typed missing checkpoint cause and still reads comparisons that omit it', () => {
    const unavailable = {
      id: 'a'.repeat(64), source: { kind: 'turnCheckpoint', sessionId: 'session', turnId: 'turn' },
      repository: { rootPath: '/repo' }, endpoints: {},
      inventory: { state: 'unavailable', files: [], reasons: ['Checkpoint object is unavailable'] },
    };
    expect(ScmComparisonSchema.parse(unavailable)).toEqual(unavailable);
    const typed = { ...unavailable, inventory: { ...unavailable.inventory, unavailableCode: 'turn_checkpoint_unavailable' } };
    expect(ScmComparisonSchema.parse(typed)).toEqual(typed);
  });
});

describe('ScmComparisonSourceProtocolSchema', () => {
  // Plugin contribution points embed this source in their operation results (Triage's sources `get`).
  // A point whose schemas are not canonical loses its semantics, and every contribution to it is refused.
  it('projects a canonical composable schema that contribution-point semantics can admit', () => {
    expect(
      admitCanonicalProtocolComposableSchema(
        ScmComparisonSourceProtocolSchema.jsonSchema,
      ),
    ).not.toBeNull();
  });
});
