import { describe, expect, it, vi } from 'vitest';

import { InternalTaskSnapshotSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { t } from '@/text';
import type { SharePrincipalPresentation } from '../shareSheetTypes';
import {
  createTaskShareAdapter,
  readTaskShareFacts,
  readTaskShareNamedPeople,
  type TaskShareSnapshot,
} from './taskShareAdapter';

const base = {
  encrypted: false,
  readiness: new Map(),
  loading: false,
  readOnly: false,
  retryContent: () => {},
};
const taskSnapshot = (fields: Omit<Partial<TaskShareSnapshot>, 'title'> & { title: string }): TaskShareSnapshot => ({
  id: 'plain-task', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, ...fields,
});
const person = (accountId: string): SharePrincipalPresentation => ({
  ref: { kind: 'account', accountId },
  key: `account:${accountId}`,
  displayName: accountId,
  accessibilityLabel: accountId,
});
const team: SharePrincipalPresentation = {
  ref: { kind: 'team', teamId: 'core' },
  key: 'team:core',
  displayName: 'Core',
  accessibilityLabel: 'Core',
};

describe('createTaskShareAdapter', () => {
  it('lists everything the whole task discloses before the roster: notes, links, linked Session titles and blocked-by refs', () => {
    const disclosure = taskSnapshot({
      title: 'Fix login redirect',
      notes: 'Repro on Safari only.\nSee the trace.',
      links: [
        { url: 'https://github.com/acme/app/pull/42', title: 'PR #42' },
        { url: 'https://docs.acme.dev/auth' },
      ],
      linkedSessions: {
        a: { title: 'Debug Safari redirect', linkedAt: 2 },
        b: { title: 'Review auth PR', linkedAt: 1 },
      },
      blockedBy: ['task-1', 'task-2'],
    });
    const adapter = createTaskShareAdapter({ ...base, disclosure });
    const leading =
      adapter.sections?.({ idPrefix: '', editable: true, onExpand: () => {} })
        .leading ?? [];
    expect(leading).toHaveLength(1);
    const section = leading[0]!;
    if (section.kind !== 'static')
      throw new Error('Expected the disclosure section');
    expect(section.title).toBe(t('shareSheet.tasks.disclosure.title'));
    const rows = Object.fromEntries(
      section.options.map((option) => [option.label, option.subtitle]),
    );
    // Notes are drawn as they read, not as raw marks in the row's own line.
    const notes = section.options.find(option => option.id === 'disclosure:notes')?.expandedContent;
    expect(typeof notes === 'function' && notes()).toMatchObject({ props: { markdown: 'Repro on Safari only.\nSee the trace.' } });
    expect(rows[t('shareSheet.tasks.disclosure.links')]).toBe(
      'PR #42\nhttps://github.com/acme/app/pull/42\nhttps://docs.acme.dev/auth',
    );
    // Newest linked work first: the Session titles travel with the task even though the Sessions don't.
    expect(rows[t('shareSheet.tasks.disclosure.linkedSessions')]).toBe(
      'Debug Safari redirect\nReview auth PR',
    );
    expect(readTaskShareFacts(disclosure, null)).toContainEqual({
      label: t('shareSheet.tasks.disclosure.blockedBy'), value: t('shareSheet.tasks.disclosure.tasks', { count: 2 }),
    });
    // The linked resources keep their own access, said once in the rules.
    expect(adapter.notes).toEqual([t('shareSheet.tasks.notes.linkedAccess')]);
  });

  it('discloses a failed last attempt even after the Task is available again', () => {
    const task = taskSnapshot({ title: 'Review', lastAttemptFailed: true });
    const failure = { label: t('plugins.triage.tasks.activity'), value: t('plugins.triage.surface.detail.agent.failed') };
    expect(readTaskShareFacts(task, null)).toContainEqual(failure);
    expect(readTaskShareFacts(taskSnapshot({ title: 'Review' }), null)).not.toContainEqual(failure);
  });

  it('labels a phase when the preview leaves out its parent address', () => {
    const disclosure = { ...taskSnapshot({ title: 'Build', group: true }), sharePreviewGroup: 'phase' as const };
    expect(readTaskShareFacts(disclosure, null)).toContainEqual({ label: t('tools.agentTeamView.type'), value: t('plugins.triage.tasks.job.phase') });
  });

  it('omits empty disclosure rows and offers only view and edit', () => {
    const adapter = createTaskShareAdapter({
      ...base,
      disclosure: taskSnapshot({ title: 'Plain task' }),
    });
    const section = adapter.sections?.({ idPrefix: '', editable: true, onExpand: () => {} }).leading?.[0];
    if (section?.kind !== 'static') throw new Error('Expected the task preview');
    expect(section.options.map(({ id }) => id)).toEqual([
      'disclosure:task-title', 'disclosure:facts',
    ]);
    expect(section.options[0]).toMatchObject({ label: 'Plain task', onSelect: undefined });
    expect(Object.keys(adapter.levels)).toEqual(['view', 'edit']);
  });

  it('shows a GitHub issue address and the shared result references as read-only details', () => {
    const disclosure = taskSnapshot({
      title: 'Fix authentication',
      about: {
        source: { pluginId: 'happier.scm.forge.github', localId: 'github-forge' },
        kindId: 'issue',
        collisionScope: 'github:8815',
        entryId: '42',
      },
      report: 'Validated the sign-in flow',
      results: [{ artifactId: 'artifact-7', bodyVersion: 3 }],
    });
    const adapter = createTaskShareAdapter({ ...base, disclosure });
    const section = adapter.sections?.({ idPrefix: '', editable: true, onExpand: () => {} }).leading?.[0];
    if (section?.kind !== 'static') throw new Error('Expected the task preview');
    expect(section.options).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'disclosure:task-title', label: 'Fix authentication' }),
      expect.objectContaining({ id: 'disclosure:issue', label: t('plugins.triage.sessionLinks.kind.issue'), subtitle: 'GitHub · #42' }),
      expect.objectContaining({ id: 'disclosure:report', expandedContentVisibility: 'always' }),
      expect.objectContaining({ id: 'disclosure:result:artifact-7:3', label: t('shareSheet.tasks.disclosure.result', { number: 1, version: 3 }),
        subtitle: t('shareSheet.tasks.disclosure.resultAccess') }),
    ]));
    expect(section.options.every(option => option.onSelect === undefined)).toBe(true);
    const pull = createTaskShareAdapter({ ...base, disclosure: { ...disclosure, about: { ...disclosure.about!, kindId: 'pull-request' } } })
      .sections?.({ idPrefix: '', editable: true, onExpand: () => {} }).leading?.[0];
    expect(pull?.kind === 'static' && pull.options.find(option => option.id === 'disclosure:issue')?.label)
      .toBe(t('plugins.triage.sessionLinks.kind.pullRequest'));
  });

  it('shows only the issue tracker when the shared identity has an opaque ID', () => {
    const disclosure = taskSnapshot({
      title: 'Review the report',
      about: {
        source: { pluginId: 'happier.linear', localId: 'linear-issues' },
        kindId: 'issue',
        collisionScope: 'linear',
        entryId: 'a53badec-991d-4c1a-8747-078c17d09b5f',
      },
    });
    const section = createTaskShareAdapter({ ...base, disclosure })
      .sections?.({ idPrefix: '', editable: true, onExpand: () => {} }).leading?.[0];
    if (section?.kind !== 'static') throw new Error('Expected the task preview');
    expect(section.options.find(option => option.id === 'disclosure:issue'))
      .toMatchObject({ label: t('plugins.triage.sessionLinks.kind.issue'), subtitle: 'Linear' });
  });

  it('names every other set field on one row and opens them there, people by name', () => {
    const notes = 'First line\n\nMore details on the third line';
    const howTested = 'First test\nSecond test\nThird test';
    const snapshot = InternalTaskSnapshotSchema.parse({
      id: 'plain-task', title: 'Release the fix', state: 'unstarted', done: false,
      createdAt: 1, updatedAt: 1, notes, howTested,
      labels: ['incident', 'urgent'], dueAt: Date.UTC(2032, 0, 3),
      assignee: { kind: 'person', accountId: 'account-a' },
      hold: { at: 2, by: { kind: 'person', accountId: 'account-b' }, reason: 'Waiting for customer' },
      discussion: { serverId: 'home-a', discussionId: 'discussion-a' },
      links: [{ url: 'https://example.test/guide', title: 'The guide' }],
      linkedSessions: { 'session-a': { title: 'Linked Session', linkedAt: 1 } },
      blockedBy: ['blocking-task'], branch: 'fix/dispatch',
      handoff: { kind: 'leave_in_review', taskId: 'plain-task', attempt: { sessionId: 'session-a', runId: 'run-a' },
        prRef: { url: 'https://example.test/pull/42' } },
      workSpendingLimit: { basis: 'tokens', unit: 'total_tokens', amount: '16000', period: { kind: 'job' }, response: 'pause' },
      ask: { to: 'account-c', by: 'account-b', at: 2 },
    });
    expect(readTaskShareNamedPeople(snapshot).map(ref => ref.kind === 'account' ? ref.accountId : null))
      .toEqual(expect.arrayContaining(['account-a', 'account-b', 'account-c']));
    const names = new Map([['account:account-a', 'Ana'], ['account:account-b', 'Ben']]);
    const toggle = vi.fn();
    const read = (open: boolean) => {
      const adapter = createTaskShareAdapter({ ...base, disclosure: snapshot, names, facts: { open, toggle } });
      const section = adapter.sections?.({ idPrefix: '', editable: true, onExpand: () => {} }).leading?.[0];
      if (section?.kind !== 'static') throw new Error('Expected the task preview');
      return section.options;
    };
    const facts = readTaskShareFacts(snapshot, names);
    const values = facts.map(({ value }) => value).join('\n');
    for (const value of [
      howTested, 'incident', 'urgent', '2032', 'Ana', 'Waiting for customer',
      'fix/dispatch', 'https://example.test/pull/42', `Ben asked ${t('message.forgeEvidence.author.person')} to take it`, '16 thousand tokens',
    ]) expect(values).toContain(value);
    expect(values).not.toContain('account-');
    expect(read(false).find(option => option.id === 'disclosure:notes')).toMatchObject({ expandedContentVisibility: 'always', expandedContent: expect.any(Function) });
    const closed = read(false).find(option => option.id === 'disclosure:facts');
    expect(closed).toMatchObject({ subtitle: facts.map(({ label }) => label).join(', '), disclosure: true });
    expect(closed?.expandedContentVisibility).toBeUndefined();
    closed?.onSelect?.();
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(read(true).find(option => option.id === 'disclosure:facts')?.expandedContentVisibility).toBe('always');
  });

  it('shows ready beside pending and every unavailable reason in a mixed collective, and nothing when everybody can read', () => {
    const empty = { readyCount: 0, pendingCount: 0, unavailableCounts: {
      plain_account: 0, encryption_setup_required: 0, encryption_inconsistent: 0,
    } };
    const adapter = createTaskShareAdapter({ ...base, encrypted: true, disclosure: null,
      readiness: new Map([
        ['team:core', { readyCount: 2, pendingCount: 3, unavailableCounts: {
          plain_account: 1, encryption_setup_required: 1, encryption_inconsistent: 1,
        } }],
        ['account:ready', { ...empty, readyCount: 1 }], ['account:empty', empty],
      ]),
    });
    expect(adapter.principalTags?.(team)).toEqual([
      t('status.ready'), t('shareSheet.tasks.readiness.membersKeysPending', { count: 3 }),
      t('shareSheet.tasks.readiness.homeManaged'), t('shareSheet.tasks.readiness.setupRequired'),
      t('shareSheet.tasks.readiness.repairRequired'),
    ]);
    expect(adapter.principalTags?.(person('ready'))).toEqual([]);
    expect(adapter.principalTags?.(person('empty'))).toEqual([]);
    expect(adapter.principalTags?.(person('unknown'))).toEqual([]);
  });

  it('explains why a keyless recipient of an encrypted task cannot open it, and names pending Team keys', () => {
    const sendKeys = vi.fn();
    const adapter = createTaskShareAdapter({
      ...base,
      encrypted: true,
      disclosure: null,
      sendKeys,
      readiness: new Map([
        ['account:plain', { readyCount: 0, pendingCount: 0, unavailableCounts: { plain_account: 1, encryption_setup_required: 0, encryption_inconsistent: 0 } }],
        [
          'account:fresh',
          { readyCount: 0, pendingCount: 0, unavailableCounts: { plain_account: 0, encryption_setup_required: 1, encryption_inconsistent: 0 } },
        ],
        ['team:core', { readyCount: 0, pendingCount: 3, unavailableCounts: { plain_account: 0, encryption_setup_required: 0, encryption_inconsistent: 0 } }],
      ] as const),
    });
    expect(adapter.notes).toContain(t('shareSheet.tasks.notes.encrypted'));
    expect(adapter.principalTags?.(person('plain'))).toEqual([
      t('shareSheet.tasks.readiness.homeManaged'),
    ]);
    expect(adapter.principalTags?.(person('fresh'))).toEqual([
      t('shareSheet.tasks.readiness.setupRequired'),
    ]);
    expect(adapter.principalTags?.(team)).toEqual([
      t('shareSheet.tasks.readiness.membersKeysPending', { count: 3 }),
    ]);
    expect(adapter.principalTags?.(person('ready'))).toEqual([]);
  });
});
