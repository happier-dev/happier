import { describe, expect, it } from 'vitest';

import { resolveActionApprovalRouting } from '../actionApprovalPolicy.js';
import { normalizeActionsSettingsV1 } from '../actionSettings.js';
import { resolveActionSurfaceAvailability } from '../actionSurfaceAvailability.js';
import { findVoiceExecutionActionSpec, getActionSpec } from '../actionSpecs.js';

const voice = { surface: 'voice', authority: 'account_automation', actionCaller: { kind: 'host' } } as const;
const settings = normalizeActionsSettingsV1({ v: 1 });

describe('Standalone Browser Actions on Voice', () => {
  it('can discover managed tabs and inspect a selected page with no coding Session', () => {
    for (const actionId of ['browser.view.list', 'browser.automation.semanticSnapshot', 'browser.automation.queryElements'] as const) {
      const spec = findVoiceExecutionActionSpec(actionId);
      expect(spec?.id).toBe(actionId);
      expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), context: voice, settings }).required).toBe(false);
    }
  });

  it.each(['browser.automation.setValue', 'browser.automation.click', 'browser.automation.press'] as const)(
    'requires approval for %s and accepts confirmation for the exact Action',
    actionId => {
      const spec = getActionSpec(actionId);
      expect(findVoiceExecutionActionSpec(actionId)?.id).toBe(actionId);
      expect(findVoiceExecutionActionSpec(actionId, 'named_only')).toBeUndefined();
      expect(resolveActionApprovalRouting({ actionId, spec, context: voice, settings }).required).toBe(true);
      const present = { ...voice, authority: 'present_user' } as const;
      expect(resolveActionApprovalRouting({ actionId, spec, settings,
        context: { ...voice, presentUserConfirmation: { actionId } } }).required).toBe(true);
      expect(resolveActionApprovalRouting({ actionId, spec, settings,
        context: { ...present, presentUserConfirmation: { actionId: 'browser.automation.queryElements' } } }).required).toBe(true);
      expect(resolveActionApprovalRouting({ actionId, spec, settings,
        context: { ...present, presentUserConfirmation: { actionId } } }).required).toBe(false);
      expect(resolveActionApprovalRouting({ actionId, spec,
        settings: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['voice'] } } }),
        context: { ...present, presentUserConfirmation: { actionId } } }).required).toBe(true);
    },
  );

  it('keeps the existing authority approval on cancellation when invoked from Voice', () => {
    const actionId = 'browser.automation.cancelActive';
    const spec = findVoiceExecutionActionSpec(actionId);
    expect(spec?.id).toBe(actionId);
    expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), context: voice, settings }).required).toBe(true);
  });

  it('honors policy refusal and keeps unrelated privileged Browser Actions out of Voice', () => {
    expect(resolveActionSurfaceAvailability({
      actionId: 'browser.automation.setValue', surface: 'voice',
      isActionEnabled: () => false, settings,
    })).toMatchObject({ available: false, reason: 'disabled_by_policy' });
    expect(findVoiceExecutionActionSpec('browser.diagnostics.eval')).toBeUndefined();
    expect(findVoiceExecutionActionSpec('browser.automation.secret.fill')).toBeUndefined();
  });
});
