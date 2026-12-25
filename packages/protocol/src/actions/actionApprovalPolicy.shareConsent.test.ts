import { describe, expect, it } from 'vitest';

import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { getActionSpec } from './actionSpecs.js';
import type { ActionId } from './actionIds.js';
import { ExternalActionRequesterInvocationV1Schema } from '../sessions/creation/sessionRequesterBootstrapV1.js';

const EMPTY = normalizeActionsSettingsV1({ v: 1, actions: {} });
const voice = { surface: 'voice' as const, authority: 'account_automation' as const };
const asks = (actionId: ActionId, args: Partial<Parameters<typeof resolveActionApprovalRouting>[0]> = {}) =>
  resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), settings: EMPTY, context: voice, ...args }).required;

/** A Browser tab and a Computer window shared with "See and use" follow the same rule. */
describe.each(['browser.automation.setValue', 'computer.input'] as const)('an allowed share as consent for %s', actionId => {
  const askOnVoice = { [actionId]: { approvalRequiredSurfaces: ['voice' as const] } };

  it('runs without another question only while the share allows it', () => {
    expect(asks(actionId, { shareConsentGranted: true })).toBe(false);
    expect(asks(actionId, { shareConsentGranted: false })).toBe(true);
    expect(asks(actionId)).toBe(true);
  });

  it('still asks an Agent outside Voice', () => {
    expect(asks(actionId, { context: { surface: 'agent', authority: 'account_automation' } })).toBe(true);
  });

  it('still asks when the person saved Ask on the Account', () => {
    expect(asks(actionId, { shareConsentGranted: true, settings: normalizeActionsSettingsV1({ v: 1, actions: askOnVoice }) })).toBe(true);
  });

  it('still asks when the approval profile in use says Ask', () => {
    expect(asks(actionId, { shareConsentGranted: true, context: { ...voice, approvalProfileId: 'careful',
      approvalProfile: { profile: { id: 'careful', name: 'Careful', actions: askOnVoice },
        resolution: { status: 'available', requestedId: 'careful' } } } })).toBe(true);
  });

  it('still asks when the page that called says Ask', () => {
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {},
      callerSurfacePolicies: { foreign_session_html: { [actionId]: 'ask_first' } } });
    expect(asks(actionId, { shareConsentGranted: true, settings, context: { ...voice, callerSurface: 'foreign_session_html' } })).toBe(true);
  });
});

it('cannot be claimed by a call from outside the App', () => {
  const invocation = { surface: 'voice', authority: 'account_automation', caller: { kind: 'host' } };
  expect(ExternalActionRequesterInvocationV1Schema.safeParse(invocation).success).toBe(true);
  expect(ExternalActionRequesterInvocationV1Schema.safeParse({ ...invocation, shareConsentGranted: true }).success).toBe(false);
});

describe('steps in a tab the person shared with "See and use"', () => {
  it.each(['tap', 'press', 'type', 'drag', 'navigate', 'scroll'] as const)('runs %s without another question, unless the person chose Ask', step => {
    const actionId = `browser.automation.${step}` as const;
    expect(asks(actionId, { shareConsentGranted: true })).toBe(false);
    expect(asks(actionId)).toBe(true);
    expect(asks(actionId, { shareConsentGranted: true, settings: normalizeActionsSettingsV1({ v: 1,
      actions: { [actionId]: { approvalRequiredSurfaces: ['voice'] } } }) })).toBe(true);
  });

  it('does not cover the click that sends a reviewed form, or another tab', () => {
    expect(asks('browser.automation.click', { shareConsentGranted: true })).toBe(true);
    expect(asks('browser.view.open', { shareConsentGranted: true })).toBe(true);
  });
});
