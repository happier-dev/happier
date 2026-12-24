import { describe, expect, it } from 'vitest';
import type { ArtifactAccessGrantsListResponseV1 } from '../artifacts/artifactAccessV1.js';
import { listWorkflowRunTeamIdsV1, resolveWorkflowRunVisibleTeamV1 } from './workflowRunVisibilityV1.js';

describe('Workflow Run audience selection', () => {
  it('offers a person their own Teams beside the shares they may see, each once', () => {
    const grant = (principal: ArtifactAccessGrantsListResponseV1['grants'][number]['principal']) =>
      ({ principal, accessLevel: 'view' as const, createdByAccountId: 'author', createdAt: 1 });
    const orchard = { kind: 'team', teamId: 'orchard' } as const;
    const person = { kind: 'account', accountId: 'person' } as const;
    const builders = { kind: 'team', teamId: 'builders' } as const;
    for (const [memberTeamIds, principals, expected] of [
      [['orchard'], [], ['orchard']],
      [['orchard'], [person, builders, orchard], ['orchard', 'builders']],
      // Reached through another Team's share, which only a manager's roster lists.
      [['builders'], [], ['builders']],
      // A guest reaches the Workflow by their own share.
      [undefined, [person], []],
      [undefined, [person, builders], ['builders']],
    ] as const) {
      expect(listWorkflowRunTeamIdsV1({ ...(memberTeamIds ? { memberTeamIds: [...memberTeamIds] } : {}), grants: principals.map(grant) })).toEqual(expected);
    }
  });

  it('keeps private sources private and freezes one granted Team without allowing a shared opt-out', () => {
    expect(resolveWorkflowRunVisibleTeamV1([])).toEqual({ ok: true, visibleTeamId: null });
    expect(resolveWorkflowRunVisibleTeamV1(['one'])).toEqual({ ok: true, visibleTeamId: 'one' });
    expect(resolveWorkflowRunVisibleTeamV1(['one', 'two'], 'two')).toEqual({ ok: true, visibleTeamId: 'two' });
    for (const [grants, selection] of [
      [[], 'foreign'], [['one'], null], [['one', 'two'], undefined], [['one', 'two'], 'foreign'],
    ] satisfies readonly (readonly [readonly string[], string | null | undefined])[]) {
      expect(resolveWorkflowRunVisibleTeamV1(grants, selection)).toEqual({ ok: false, code: 'visible_team_not_granted' });
    }
  });

  it('keeps a check Run under an actor consent row private even when Teams are granted or chosen', () => {
    const consentFor = { automationId: 'shared-automation', triggerId: 'shared-trigger' };
    for (const [grants, selection] of [
      [['one'], undefined], [['one', 'two'], undefined], [['one', 'two'], 'two'],
    ] satisfies readonly (readonly [readonly string[], string | undefined])[]) {
      expect(resolveWorkflowRunVisibleTeamV1(grants, selection, consentFor)).toEqual({ ok: true, visibleTeamId: null });
    }
  });
});
