import { describe, expect, it } from 'vitest';
import { getActionSpec } from '../actionSpecs.js';
import { buildApprovalPreviewSummary } from '../executor/approvalPreparation.js';
import { SCREEN_CAPTURE_ACTION_IDS } from '../screenCaptureActionIds.js';

describe('screen capture approval review', () => {
  it.each(SCREEN_CAPTURE_ACTION_IDS)('%s says that its live-only content is not shown', actionId => {
    const spec = getActionSpec(actionId);
    expect(spec.approvalInputCustody).toBe('live_only');
    expect(buildApprovalPreviewSummary(spec, {})).not.toBe(`${spec.title}.`);
  });
});
