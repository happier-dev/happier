import { describe, expect, it } from 'vitest';
import { COMMUNITY_INDEX_ACTION_IDS_V1 as store } from './actionIds.js';
import { getActionSpec, PUBLIC_ACTION_IDS } from './actionSpecs.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { DECISION_ACTION_IDS, resolveCredentialActionAdmissionV1, TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS } from './decisionAuthority.js';
import { ACCOUNT_PROFILE_ACTION_SPECS_V1 } from './specs/accountProfile.js';

// P03 2026-12-13 14:42Z: exposure comes from the catalog; authority stays at admission.
describe('full Action catalog surface reachability', () => {
  it('refuses every person-only Action a full API token can name, except the decisions a token can be allowed to make', () => {
    const tokenDecidable = new Set<string>([...DECISION_ACTION_IDS, ...TOKEN_CONVERSATIONAL_INPUT_ACTION_IDS]);
    const personOnly = PUBLIC_ACTION_IDS.filter(id => getActionSpec(id).requiredAuthority === 'present_user' && !tokenDecidable.has(id));
    expect(personOnly.length).toBeGreaterThan(0);
    expect(personOnly.filter(id => resolveCredentialActionAdmissionV1({ spec: getActionSpec(id), authority: 'account_automation',
      grant: API_TOKEN_FULL_GRANT_V1, surface: 'api', hasExternalCredential: true }).ok)).toEqual([]);
  });

  it('exposes Discussion management on SDK/HTTP while retaining the present-user refusal', () => {
    const ids = ['discussion.second_opinion.start', 'discussion.attachment.remove', 'discussion.create',
      'discussion.rename', 'discussion.archive', 'discussion.restore', 'discussion.read_state.set',
      'discussion.leave', 'discussion.owner.transfer'] as const;
    expect(ids.filter(id => getActionSpec(id).surfaces.api)).toHaveLength(9);
    for (const id of ids) {
      expect(PUBLIC_ACTION_IDS, id).toContain(id);
      expect(resolveCredentialActionAdmissionV1({ spec: getActionSpec(id), authority: 'account_automation',
        grant: null, surface: 'api', hasExternalCredential: true }), id)
        .toEqual({ ok: false, errorCode: 'present_user_required' });
    }
  });

  it('exposes Store moderation through MCP and the person-only report through SDK/HTTP', () => {
    const report = getActionSpec(store.report);
    expect(report.surfaces.api).toBe(true);
    expect(PUBLIC_ACTION_IDS).toContain(store.report);
    expect(resolveCredentialActionAdmissionV1({ spec: report, authority: 'account_automation',
      grant: null, surface: 'api', hasExternalCredential: true }))
      .toEqual({ ok: false, errorCode: 'present_user_required' });
    const ids = [store.appeal, store.reports, store.restrict, store.restore, store.dismiss];
    expect(ids.filter(id => getActionSpec(id).surfaces.mcp)).toHaveLength(5);
    for (const id of ids) expect(getActionSpec(id).bindings?.mcpToolName, id).toBe(id.replaceAll('.', '_'));
  });

  it('declares CLI routing for all three mounted Settings column filter Actions', () => {
    const ids = ['settings.column.filter.get', 'settings.column.filter.set', 'settings.column.filter.clear'] as const;
    expect(ids.filter(id => getActionSpec(id).surfaces.cli)).toHaveLength(3);
    for (const id of ids) expect(getActionSpec(id).cli?.commands, id).toContainEqual({
      path: id.split('.'), visibility: 'canonical',
    });
  });

  it('exposes Profile and named Home operations through the same MCP catalog', () => {
    const ids = [...ACCOUNT_PROFILE_ACTION_SPECS_V1.map(row => row.id), 'home.public_profiles.restrict',
      'home.public_profiles.restore', 'home.public_profiles.handle_reclaim', 'home.settings.get'] as const;
    expect(ids.filter(id => !getActionSpec(id).surfaces.mcp)).toEqual([]);
    for (const id of ids) expect(getActionSpec(id).bindings?.mcpToolName, id).toBe(id.replaceAll('.', '_'));
  });
});
