import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';

import { describeApprovalActionFields } from '../actionApprovalPresentation.js';
import { ACTION_IDS } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';
import { unwrapActionInputSchema } from '../actionInputSchemaPath.js';

describe('the approval reading of a Home Action', () => {
  // A Home Action's own form fields are its whole approval reading. One added switch must not replace what the
  // person is asked about.
  it('shows at least one required operand wherever an effect has some', () => {
    const silent = ACTION_IDS.map(id => getActionSpec(id)).filter(spec => {
      const review = spec.approvalPresentation;
      if (['read', 'none'].includes(spec.sideEffectClass ?? '') || !review?.inputHints?.fields.length
        || review.inputSchema || review.projectInput) return false;
      const { schema } = unwrapActionInputSchema(spec.inputSchema);
      if (!(schema instanceof z.ZodMiniObject)) return false;
      const shown = new Set(review.inputHints.fields.map(field => field.path.split('.')[0]));
      const required = Object.entries(schema.shape).filter(([, field]) => !z.safeParse(field, undefined).success).map(([key]) => key);
      return required.length > 0 && !required.some(key => shown.has(key));
    }).map(spec => spec.id);
    expect(silent).toEqual([]);
  });

  it('names the changed limits and their start when somebody asks to apply plan limits', () => {
    const { rows } = describeApprovalActionFields({ actionId: 'home.plans.editor.apply',
      actionArgs: { expectedRevision: 3, changes: [], effectiveAt: '2027-01-01T00:00:00.000Z' } });
    expect(rows.map(row => row.path)).toEqual(expect.arrayContaining(['changes', 'effectiveAt']));
  });

  it('names the shared secret somebody asks to delete', () => {
    const { rows } = describeApprovalActionFields({ actionId: 'secrets.shared.delete', actionArgs: { resourceId: 'shared-key',
      expectedRevision: 1, expectedSettingsVersion: 1,
      referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 1, rows: [] } } } });
    expect(rows).toContainEqual(expect.objectContaining({ path: 'resourceId',
      reference: { kind: 'savedSecret', id: 'happier:shared-secret:v1:shared-key' } }));
  });
});
