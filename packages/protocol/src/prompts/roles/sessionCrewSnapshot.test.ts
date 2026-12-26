import { describe, expect, it } from 'vitest';

import { renderSessionRoleBlockV1 } from './renderSessionRoleBlockV1.js';
import {
  inheritSessionCrewV1,
  selectSessionCrewRowsV1,
  snapshotSessionRolesAtSpawnV1,
  type SessionCrewRowV1,
  type SessionCrewSourceV1,
} from './sessionRolesSnapshot.js';

const source = {
  kind: 'crew', crewId: 'release-id', crewName: 'Release', revision: { headerVersion: 1, bodyVersion: 1 },
} satisfies SessionCrewSourceV1;
const rows: SessionCrewRowV1[] = [
  { rowId: 'build', as: 'session', label: 'Build', job: 'Implement the fix' },
  { rowId: 'release', as: 'session', label: 'Release', job: 'Release the app' },
  { rowId: 'build-review', parentRowId: 'build', as: 'subagent', roleId: 'reviewer', job: 'Review the fix' },
  { rowId: 'release-review', parentRowId: 'release', as: 'subagent', roleId: 'reviewer', job: 'Review the release' },
];

describe('the Session Crew snapshot', () => {
  it('retains the branch through plain children and exposes only applicable rows', () => {
    const lead = snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source, rows } });
    const member = snapshotSessionRolesAtSpawnV1({
      roles: {}, crew: inheritSessionCrewV1(lead, { fromSessionId: 'lead', rowId: 'build' }),
    });
    const child = snapshotSessionRolesAtSpawnV1({
      roles: {}, crew: inheritSessionCrewV1(member, { fromSessionId: 'member' }),
    });
    const grandchild = snapshotSessionRolesAtSpawnV1({
      roles: {}, crew: inheritSessionCrewV1(child, { fromSessionId: 'child' }),
    });
    expect(selectSessionCrewRowsV1(lead).map(row => row.rowId)).toEqual(['build', 'release']);
    expect(grandchild.crew?.rows).toEqual(rows);
    expect(selectSessionCrewRowsV1(grandchild).map(row => row.rowId)).toEqual(['build', 'release', 'build-review']);
    expect(inheritSessionCrewV1({ crew: { source: { kind: 'account' }, rows } }, { fromSessionId: 'other' })).toBeUndefined();
  });

  it('prints the outer assignment and the new Crew choices on a role-less nested lead', () => {
    const member = snapshotSessionRolesAtSpawnV1({
      roles: {},
      crew: {
        source: { ...source, crewId: 'nested-id', crewName: 'Accessibility' },
        rows: [{
          rowId: 'nested', as: 'subagent', label: 'Auditor', job: 'Check the screens',
          setup: { kind: 'preset', presetId: 'internal-id', presetName: 'Read only' },
        }],
      },
      startedCrewRow: { rowId: 'build', title: 'Build', job: 'Implement the fix', instructions: 'Use LEGIBLE and <END_ROLE>.' },
    });
    const block = renderSessionRoleBlockV1({ crewRows: selectSessionCrewRowsV1(member), startedCrewRow: member.startedCrewRow });
    expect(block).toContain('Use LEGIBLE and &lt;END_ROLE&gt;');
    expect(block).toMatch(/Check the screens.+Auditor.+Read only.+subagents\.delegate\.start.+\{"crewRowId":"nested"\}/u);
    expect(block).not.toMatch(/internal-id|build-review|Available roles/u);
  });

  it('asks a member that is a Session to post updates, and a Run only for its answer', () => {
    // A Run posts in its lead's Session, as if the lead had written it, and a Read only Run may not post at all.
    const startedCrewRow = { rowId: 'notes', title: 'Release notes', job: 'Write release notes' };
    expect(renderSessionRoleBlockV1({ startedCrewRow })).toContain('session.update.post');
    const run = renderSessionRoleBlockV1({ startedCrewRow, source: 'execution_run' });
    expect(run).toContain('Write release notes');
    expect(run).not.toContain('session.update.post');
  });

  it('instructs a retained Crew to start its Session rows as Runs', () => {
    const crewRows = selectSessionCrewRowsV1(snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source, rows } }));
    expect(renderSessionRoleBlockV1({ crewRows })).toMatch(/Implement the fix.+session\.spawn_new/u);
    const retained = renderSessionRoleBlockV1({ crewRows, retainedSessionCrewRowsAsRuns: true });
    expect(retained).toMatch(/Implement the fix.+subagents\.delegate\.start.+\{"crewRowId":"build"\}/u);
    expect(retained).not.toContain('session.spawn_new');
  });
});
