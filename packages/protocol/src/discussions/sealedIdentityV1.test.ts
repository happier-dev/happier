import { describe, expect, it } from 'vitest';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TriageEntryRefV1Schema } from '../tasks/entryRefV1.js';
import { emptyItemSharesV1, setItemShareAudiencesV1 } from '../teams/itemShareRecordV1.js';
import { admitCreatedDiscussionRecipientsV1, admitDiscussionRecipientsV1, deriveDiscussionIdV1, readDiscussionTitleV1 } from './sealedIdentityV1.js';

const people = ['ada', 'bob'];
const shares = setItemShareAudiencesV1(emptyItemSharesV1('discussion'), [{ id: 'talk', audience: { accountIds: ['ada'], teamIds: [], groupIds: [] } }]);

describe('the id sealed into a Discussion title', () => {
  it('follows from the creator and their retry identity, and leaves a Happier Task its own', () => {
    const created = { createdByAccountId: 'me', creationLocalId: 'local' };
    const id = deriveDiscussionIdV1(created);
    // Homes and devices of different versions must agree on this value.
    expect(id).toBe('discussion-3fa19811a5a3769660639e4fbc52b285df659c59660acd6a1238cb557237640d');
    expect(deriveDiscussionIdV1({ ...created, createdByAccountId: 'ada' })).not.toBe(id);
    expect(deriveDiscussionIdV1({ ...created, creationLocalId: 'other' })).not.toBe(id);
    const outside = TriageEntryRefV1Schema.parse({ source: { pluginId: 'acme.tasks', localId: 'issues' }, kindId: 'issue', collisionScope: 'project', entryId: '42' });
    const task = (creationLocalId: string) => deriveDiscussionIdV1({ createdByAccountId: 'me', creationLocalId, anchor: { kind: 'task', entry: outside } });
    expect(task('local')).toMatch(/^task-discussion-external-/);
    expect(task('other')).toBe(task('local'));
    expect(deriveDiscussionIdV1({ ...created, anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task', 'me') } } })).toBeNull();
  });

  it('opens a title only for the Discussion it names, and one without a name for reading alone', () => {
    const named = { v: 1 as const, title: 'Release', discussionId: 'talk' };
    expect(readDiscussionTitleV1(named, 'talk')).toEqual(named);
    expect(readDiscussionTitleV1(named, 'other')).toBeNull();
    const unnamed = readDiscussionTitleV1({ v: 1, title: 'Release' }, 'talk');
    expect(unnamed?.title).toBe('Release');
    expect(people.filter(admitDiscussionRecipientsV1(shares, named))).toEqual(['ada']);
    for (const title of [unnamed, null, { ...named, discussionId: 'other' }]) expect(people.filter(admitDiscussionRecipientsV1(shares, title))).toEqual([]);
    expect(people.filter(admitDiscussionRecipientsV1(null, named))).toEqual([]);
    expect(people.filter(admitCreatedDiscussionRecipientsV1(named, [{ kind: 'account', accountId: 'bob' }]))).toEqual(['bob']);
    expect(people.filter(admitCreatedDiscussionRecipientsV1(null, [{ kind: 'account', accountId: 'bob' }]))).toEqual([]);
  });
});
