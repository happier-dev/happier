import { describe, expect, it } from 'vitest';

import { DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_EDITS_APPLY_ACTION_ID_V1 } from './actionIdsDatabaseV1.js';
import { readSessionApprovalConsentActionIdV1 } from './sessionApprovalConsentPolicyV1.js';

describe('readSessionApprovalConsentActionIdV1', () => {
  it('names a built-in Action by its own id', () => {
    expect(
      readSessionApprovalConsentActionIdV1({
        actionId: 'deployments.deploy',
        actionArgs: {},
      }),
    ).toBe('deployments.deploy');
  });

  it('names a contributed Action by its qualified id, never the invoke carrier', () => {
    expect(
      readSessionApprovalConsentActionIdV1({
        actionId: 'action.invoke',
        actionArgs: {
          action: { pluginId: 'acme.tools', localId: 'publish' },
          input: {},
        },
      }),
    ).toBe('acme.tools/actions/publish');
    expect(
      readSessionApprovalConsentActionIdV1({
        actionId: 'action.invoke',
        actionArgs: {},
      }),
    ).toBeNull();
  });

  it('names a contributed target-Action request by its qualified id', () => {
    expect(
      readSessionApprovalConsentActionIdV1({
        kind: 'plugin_target_action',
        qualifiedActionId: 'acme.publisher/actions/releases/publish',
      }),
    ).toBe('acme.publisher/actions/releases/publish');
  });

  it('hides Always for a person-only database access change and keeps it for an ordinary write', () => {
    const accessChange = {
      kind: 'plugin_target_action',
      qualifiedActionId: DATABASE_ACCESS_SET_ACTION_ID_V1,
      deciderRequirement: 'person',
    } as const;
    expect(readSessionApprovalConsentActionIdV1(accessChange)).toBeNull();
    expect(readSessionApprovalConsentActionIdV1({
      kind: 'plugin_target_action',
      qualifiedActionId: DATABASE_EDITS_APPLY_ACTION_ID_V1,
    })).toBe(DATABASE_EDITS_APPLY_ACTION_ID_V1);
  });

  it('offers no Session row where the policy owner decides elsewhere', () => {
    expect(
      readSessionApprovalConsentActionIdV1({
        actionId: 'actions.policy.set',
        actionArgs: {},
      }),
    ).toBeNull();
    expect(
      readSessionApprovalConsentActionIdV1({
        actionId: 'approval.request.list',
        actionArgs: {},
      }),
    ).toBeNull();
  });
});
