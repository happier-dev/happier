import { describe, expect, it } from 'vitest';

import { buildApprovalPreviewSummary } from '../actionExecutor.js';
import { isApprovalRequiredByActionsSettings } from '../actionApprovalPolicy.js';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { getActionSpec } from '../actionSpecs.js';

describe('public profile approval presentation', () => {
  it('declares one compact consequence for Resume and Refresh and asks an Agent only before a page comes back', () => {
    expect(buildApprovalPreviewSummary(getActionSpec('account.public_profile.resume'), {}))
      .toBe('Your page comes back with fresh numbers. What it shares stays the same.');
    expect(buildApprovalPreviewSummary(getActionSpec('account.public_profile.refresh'), {}))
      .toBe('Your page gets fresh numbers. What it shares stays the same.');
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {} });
    expect(isApprovalRequiredByActionsSettings('account.public_profile.resume', settings, { surface: 'agent' })).toBe(true);
    expect(isApprovalRequiredByActionsSettings('account.public_profile.refresh', settings, { surface: 'agent' })).toBe(false);
  });
});
