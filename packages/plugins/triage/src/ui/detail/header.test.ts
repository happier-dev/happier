import { describe, expect, it } from 'vitest';

import {
    TriageSourceDescriptorV1Schema,
    type TriageSourceDescriptorV1,
} from '@happier-dev/triage-protocol/v1';

import { CORPUS_LANE } from '../../corpus/fold/lane.js';
import {
    testkitLocator,
    testkitPresentOutcome,
    testkitSnapshot,
    testkitViewer,
} from '../../corpus/testkit/observations.test-support.js';
import { REVIEW_TRIAGE_SOURCE_V1, reviewTriageLocalRefV1, type TriagePullRequestStatusV1 } from '@happier-dev/triage-protocol/v1';

import { foldTriagePostMutationObservation, type TriageListLaneV1, type TriageListRowV1 } from '../../projection/listWindow.js';
import type { TaskList } from '../../internalTasks/source.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../../internalTasks/contribution.js';
import { INTERNAL_TASK_SOURCE_LABEL_V1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../internalTasks/identity.js';
import { projectTriageDetailHeaderV1, readTriageDetailAttentionReasonV1, readTriageDetailContextLineV1, readTriageDetailContextSegmentsV1, readTriageDetailLeadV1 } from './header.js';

/**
 * The common header's own boundary.
 *
 * Its failure mode is a sentence: this projection decides what the detail pane
 * says about the connection the entry is being read through, and the reader has
 * no way to check it. So the discriminating case is a connection **no pass
 * asked** — which the surface once reported as one that did not answer.
 */

const SOURCE = { pluginId: 'happier.forge', localId: 'items' } as const;
const INSTANCE = '11111111-1111-4111-8111-111111111111';

function row(): TriageListRowV1 {
    const outcome = testkitPresentOutcome({
        locator: testkitLocator(),
        snapshot: testkitSnapshot({ title: 'Fix the parser' }),
        viewer: testkitViewer(),
    });
    return {
        entryRef: { source: SOURCE, kindId: 'pull-request', collisionScope: 'origin', entryId: '42' },
        content: { sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome },
        lane: CORPUS_LANE.open,
        sortAtMs: 1_000,
        presence: { kind: 'present' },
        attention: null,
        selected: { kind: 'selected', sourceInstanceId: INSTANCE, reason: 'onlyPresent' },
        observations: [{ sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome }],
    };
}

const DESCRIPTOR: TriageSourceDescriptorV1 = TriageSourceDescriptorV1Schema.parse({
    v: 1,
    purpose: 'triage-source',
    displayName: 'Example forge',
    kinds: [
        { id: 'issue', workflowSubject: 'issue', displayName: 'Issue' },
        { id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' },
    ],
});

function header(
    lane: TriageListLaneV1,
    sourceDescriptor: TriageSourceDescriptorV1 | null = null,
) {
    return projectTriageDetailHeaderV1({
        row: row(),
        lanes: [lane],
        connectionLabel: 'acme/widgets',
        sourceDescriptor,
        linkedSessions: [],
        linkedSessionsHasMore: false,
    });
}

const HEALTHY_LANE: TriageListLaneV1 = {
    sourceInstanceId: INSTANCE,
    source: SOURCE,
    health: { kind: 'unavailable' },
    exhausted: false,
};

describe('projectTriageDetailHeaderV1', () => {
    it('keeps the last successful title and read time after an exact read fails', () => {
        const previous = row();
        const refreshed = foldTriagePostMutationObservation({
            row: previous,
            observation: {
                entryRef: previous.entryRef,
                sourceInstanceId: INSTANCE,
                observedAtMs: 2_000,
                outcome: { kind: 'unresolved', failure: { class: 'transient', code: 'offline' } },
            },
            lanes: [HEALTHY_LANE],
            assembledAtMs: 2_000,
        });
        expect(refreshed).not.toBeNull();
        expect(projectTriageDetailHeaderV1({
            row: refreshed!,
            lanes: [HEALTHY_LANE],
            connectionLabel: 'Example',
            sourceDescriptor: DESCRIPTOR,
            linkedSessions: [],
            linkedSessionsHasMore: false,
        })).toMatchObject({ title: 'Fix the parser', lastReadAtMs: 1_000, presence: 'unresolved' });
    });

    it('never repeats the title as the address: a task addressed by its own title falls back to its scope', () => {
        const outcome = testkitPresentOutcome({
            locator: testkitLocator({ displayPath: 'Write the release notes' }),
            snapshot: testkitSnapshot({ title: 'Write the release notes', scopeLabel: 'Personal tasks' }),
            viewer: testkitViewer(),
        });
        const projected = projectTriageDetailHeaderV1({
            row: { ...row(), content: { sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome },
                observations: [{ sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome }] },
            lanes: [HEALTHY_LANE], connectionLabel: null, sourceDescriptor: DESCRIPTOR,
            linkedSessions: [], linkedSessionsHasMore: false,
        });
        expect(projected.title).toBe('Write the release notes');
        expect(projected.addressLabel).toBe('Personal tasks');
        // An ordinary provider path still leads.
        expect(header(HEALTHY_LANE).addressLabel).toBe('example/repository #17');
    });

    it('knows a Happier task, so an absent one can say it was deleted rather than gone from a source', () => {
        const task = { ...row(), entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('t1') }, presence: { kind: 'absent' } as const };
        const projected = projectTriageDetailHeaderV1({ row: task, lanes: [HEALTHY_LANE], connectionLabel: null, sourceDescriptor: DESCRIPTOR,
            linkedSessions: [], linkedSessionsHasMore: false });
        expect(projected.presence).toBe('absent');
        expect(projected.happierTask).toBe(true);
        expect(header(HEALTHY_LANE).happierTask).toBe(false);
    });

    it('says which job a Task belongs to in place of who opened it, once the Tasks are read', () => {
        const task = (id: string, fields: Partial<TaskList['todos'][number]>): TaskList['todos'][number] => ({
            id, title: id, done: false, state: 'unstarted', createdAt: 1, updatedAt: 1, version: 1, readiness: { ready: true }, ...fields });
        const taskList: TaskList = { status: 'ok', scope: { serverId: 'home', accountId: 'me' }, undoneOrder: [], completedOrder: [], todos: [
            task('job', { title: 'New checkout', group: true }), task('build', { group: true, parentId: 'job' }),
            task('basket', { parentId: 'build' }), task('address', { parentId: 'build' }),
        ] };
        const read = (id: string, list?: TaskList) => projectTriageDetailHeaderV1({
            row: { ...row(), entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id) } },
            lanes: [HEALTHY_LANE], connectionLabel: null, sourceDescriptor: DESCRIPTOR, linkedSessions: [], linkedSessionsHasMore: false, taskList: list,
        });
        const english = (_key: string, fallback = '', values: Readonly<Record<string, string>> = {}) => fallback.replace(/\{(\w+)\}/gu, (_match, name: string) => values[name] ?? '');
        const line = (id: string, list?: TaskList) => readTriageDetailContextLineV1(read(id, list), english, { locale: 'en', nowMs: 2_000 });
        const facts = (id: string, list: TaskList) => readTriageDetailContextSegmentsV1(read(id, list), english, { locale: 'en', nowMs: 2_000 });
        expect(line('build', taskList)).toContain('2 Tasks of New checkout');
        expect(line('basket', taskList)).toContain('Part of New checkout');
        expect(facts('basket', taskList)).toContainEqual({ text: 'Part of New checkout', opens: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') } });
        expect(line('job', taskList)).toBe(line('build'));
        // A Task made in a Discussion says so in the same line: after its job, and instead of who opened it.
        const origin = { key: 'discussion:home:falling', prefix: 'From', text: 'Falling sales', onPress: () => {} };
        const words = (id: string, list?: TaskList) => readTriageDetailContextSegmentsV1(read(id, list), english, { locale: 'en', nowMs: 2_000 }, origin)
            .map(fact => typeof fact === 'string' ? fact : fact.text);
        expect(words('basket', taskList).slice(-2)).toEqual(['Part of New checkout', 'Falling sales']);
        expect(words('basket').at(-1)).toBe('Falling sales');
        expect(words('basket').join()).not.toContain('opened');
        // A job with its own issue lives where that issue is; who opened it still follows.
        const issue = { key: 'issue:shop-43', text: 'SHOP-43 in Linear', onPress: () => {} };
        const plain = readTriageDetailContextSegmentsV1(read('job', taskList), english, { locale: 'en', nowMs: 2_000 });
        expect(readTriageDetailContextSegmentsV1(read('job', taskList), english, { locale: 'en', nowMs: 2_000 }, null, issue)).toEqual([issue, ...plain.slice(1)]);
    });

    it('gives the attention chip the same mark as its row chip', () => {
        const projected = projectTriageDetailHeaderV1({
            row: { ...row(), attention: { level: 'required', fromSourceInstanceId: INSTANCE, reasonId: 'involvement/review-requested', reasonLabel: 'Review requested' } },
            lanes: [HEALTHY_LANE],
            connectionLabel: null,
            sourceDescriptor: DESCRIPTOR,
            linkedSessions: [],
            linkedSessionsHasMore: false,
        });
        expect(projected.attention).toEqual({ level: 'required', reasonLabel: 'Review requested', icon: 'review', danger: false, reviewRequested: true, slot: 'none' });
    });

    it('names the source and this entry\'s kind in the source\'s own words', () => {
        // The row's `kindId` is `pull-request`, and the descriptor declares
        // `issue` first. A projection that took the declared order — or the
        // first kind — would call a pull request an Issue.
        const named = header(HEALTHY_LANE, DESCRIPTOR);

        expect(named.sourceLabel).toBe('Example forge');
        expect(named.kindLabel).toBe('Pull request');
    });

    it('says nothing about a kind the source never declared', () => {
        // The `kindId` is a routing token the source chose. Falling back to it
        // would print an internal identifier as the source's own word for the
        // thing, which is worse than saying nothing.
        const undeclared = header(HEALTHY_LANE, TriageSourceDescriptorV1Schema.parse({
            v: 1,
            purpose: 'triage-source',
            displayName: 'Example forge',
            kinds: [{ id: 'issue', workflowSubject: 'issue', displayName: 'Issue' }],
        }));

        expect(undeclared.sourceLabel).toBe('Example forge');
        expect(undeclared.kindLabel).toBeNull();
    });

    it('splits the entry\'s address into where it lives and its own number, for the breadcrumb', () => {
        const projected = (snapshot: Parameters<typeof testkitSnapshot>[0]) => {
            const outcome = testkitPresentOutcome({ locator: testkitLocator(), snapshot: testkitSnapshot(snapshot), viewer: testkitViewer() });
            return projectTriageDetailHeaderV1({
                row: { ...row(), content: { sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome },
                    observations: [{ sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome }] },
                lanes: [HEALTHY_LANE], connectionLabel: null, sourceDescriptor: DESCRIPTOR,
                linkedSessions: [], linkedSessionsHasMore: false,
            }).breadcrumb;
        };
        // The source's own scope and designation, never a split of the display path.
        expect(projected({ title: 'Fix the parser', scopeLabel: 'tidewater/checkout-web', designation: '#2476' }))
            .toEqual(['tidewater/checkout-web', '#2476']);
        // A kind with no designation still says where it lives.
        expect(projected({ title: 'Write the release notes', scopeLabel: 'Personal tasks' })).toEqual(['Personal tasks']);
    });

    it.each([
        ['issue', 'octo-org/example-app#7', null],
        ['issue', 'octo-org/example-app #7', null],
        ['issue', 'example-app#7', ['octo-org/example-app', '#7']],
        ['pull-request', 'octo-org/example-app#7', null],
        ['pull-request', 'example-app#7', ['octo-org/example-app', '#7']],
    ] as const)('gives an %s addressed as "%s" the breadcrumb %j', (kindId, displayPath, breadcrumb) => {
        const outcome = testkitPresentOutcome({ locator: testkitLocator({ displayPath }),
            snapshot: testkitSnapshot({ title: 'Reconnect loop', scopeLabel: 'octo-org/example-app', designation: '#7' }), viewer: testkitViewer() });
        const projected = projectTriageDetailHeaderV1({
            row: { ...row(), entryRef: { ...row().entryRef, kindId }, content: { sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome },
                observations: [{ sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome }] },
            lanes: [HEALTHY_LANE], connectionLabel: null, sourceDescriptor: DESCRIPTOR,
            linkedSessions: [], linkedSessionsHasMore: false,
        });
        expect(projected.addressLabel).toBe(displayPath);
        expect(projected.breadcrumb).toEqual(breadcrumb);
    });

    it.each([
        ['English', undefined, INTERNAL_TASK_SOURCE_LABEL_V1],
        ['German', (key: string, fallback?: string) => key === 'plugins.triage.source.tasks' ? 'Happier-Aufgaben' : fallback ?? key, 'Happier-Aufgaben'],
    ] as const)('names a Happier task\'s place once, in its facts line (%s)', (_language, text, name) => {
        const outcome = testkitPresentOutcome({ locator: testkitLocator({ displayPath: 'New checkout' }),
            snapshot: testkitSnapshot({ title: 'New checkout', scopeLabel: INTERNAL_TASK_SOURCE_LABEL_V1, scopeDisplayName: INTERNAL_TASK_SOURCE_LABEL_V1 }),
            viewer: testkitViewer() });
        const projected = projectTriageDetailHeaderV1({
            row: { ...row(), entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('t1') },
                content: { sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome }, observations: [{ sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome }] },
            lanes: [HEALTHY_LANE], connectionLabel: null, sourceDescriptor: INTERNAL_TASK_DESCRIPTOR_V1,
            linkedSessions: [], linkedSessionsHasMore: false, ...(text === undefined ? {} : { text }),
        });
        expect(projected.addressLabel).toBe(name);
        expect(projected.breadcrumb).toBeNull();
    });

    it('carries neither name while no admitted contribution has answered', () => {
        expect(header(HEALTHY_LANE).sourceLabel).toBeNull();
        expect(header(HEALTHY_LANE).kindLabel).toBeNull();
    });
});

describe('the detail header line (lab meta: where the entry lives, then who opened it)', () => {
    const CREATED = 1_760_000_000_000;
    const NOW = CREATED + 42 * 60_000;
    const english = (_key: string, fallback = '', values: Readonly<Record<string, string>> = {}) =>
        fallback.replace(/\{(\w+)\}/gu, (_match, name: string) => values[name] ?? '');
    const OTHER = '22222222-2222-4222-8222-222222222222';

    function observed(viewer = testkitViewer(), authorLabel: string | null = 'Mara Oduya') {
        return testkitPresentOutcome({
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: 'Fix the parser', createdAtMs: CREATED, ...(authorLabel === null ? {} : { authorLabel }) }),
            viewer,
        });
    }

    const lane = (sourceInstanceId: string): TriageListLaneV1 => ({
        sourceInstanceId, source: SOURCE, health: { kind: 'unavailable' }, exhausted: false,
    });

    function lineFor(input: Readonly<{ outcome?: ReturnType<typeof observed>; second?: boolean; secondConfigured?: boolean; connectionLabel?: string }>) {
        const outcome = input.outcome ?? observed();
        const base = row();
        const entry: TriageListRowV1 = {
            ...base,
            content: { sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome },
            observations: [
                { sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome },
                ...(input.second === true ? [{ sourceInstanceId: OTHER, observedAtMs: 1_000, outcome }] : []),
            ],
        };
        const projected = projectTriageDetailHeaderV1({
            row: entry,
            lanes: [lane(INSTANCE), ...(input.second === true || input.secondConfigured === true ? [lane(OTHER)] : [])],
            connectionLabel: input.connectionLabel ?? 'Example account',
            sourceDescriptor: DESCRIPTOR,
            linkedSessions: [],
            linkedSessionsHasMore: false,
            text: english,
        });
        return readTriageDetailContextLineV1(projected, english, { locale: 'en', nowMs: NOW });
    }

    it('names the entry\'s address and who opened it when, without the source name or the state word', () => {
        expect(lineFor({})).toBe('example/repository #17 · Mara Oduya opened it 42 minutes ago');
    });

    it('leaves a pull request\'s branch pair to the story\'s What changed, beside its diff', () => {
        const outcome = testkitPresentOutcome({
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: 'Fix the parser', createdAtMs: CREATED, authorLabel: 'Mara Oduya',
                branches: { head: 'leeroy/server-rounding', base: 'main' } }),
            viewer: testkitViewer(),
        });
        expect(lineFor({ outcome })).not.toContain('leeroy/server-rounding');
    });

    it('says "You" when the reader opened it, through the row display\'s one rule', () => {
        expect(lineFor({ outcome: observed(testkitViewer({ involvement: ['author'] })) }))
            .toBe('example/repository #17 · You opened it 42 minutes ago');
    });

    it('says when it was opened without inventing who, when the source names nobody', () => {
        expect(lineFor({ outcome: observed(testkitViewer(), null) }))
            .toBe('example/repository #17 · Opened 42 minutes ago');
    });

    it('names a second connection by its own name, without the source name the line\'s mark already says', () => {
        expect(lineFor({ second: true, connectionLabel: 'Example forge · Example account' }))
            .toBe('example/repository #17 · Mara Oduya opened it 42 minutes ago · via Example account');
    });

    it('names the connection only when the reader has more than one connection to this source', () => {
        expect(lineFor({ second: true }))
            .toBe('example/repository #17 · Mara Oduya opened it 42 minutes ago · via Example account');
        // A second configured connection that does not observe the entry still makes the choice real: a launch can
        // name it, and the header must say which one this detail is read through.
        expect(lineFor({ secondConfigured: true }))
            .toBe('example/repository #17 · Mara Oduya opened it 42 minutes ago · via Example account');
    });
});

/**
 * A change request's glance cells (status, checks, review), read through the one PR facts owner.
 *
 * The failures this guards: an issue drawing a pull request's cells (a linked fix PR is drawn once, in its own step),
 * cells that appear only once the status read lands (pushing the actions down), and the reader's own requested review
 * said twice, as a cell and as a badge.
 */
describe('the change request cells', () => {
    function status(overrides: Partial<TriagePullRequestStatusV1> = {}): TriagePullRequestStatusV1 {
        return {
            kind: 'status', observedAtMs: 1_000, facts: [],
            checks: { state: 'complete', passed: 5, failed: 0, pending: 0, total: 7, rows: [], incomplete: false },
            review: { decision: 'changesRequested', incomplete: false, reviewers: [
                { id: 'u1', name: 'Mika Tanaka', verb: 'approved' },
                { id: 'u2', name: 'Sam Okafor', verb: 'changesRequested' },
            ] },
            merge: null,
            branch: { head: 'leeroy/server-rounding', base: 'main', additions: 28, deletions: 3 },
            ...overrides,
        };
    }

    const REVIEW_REQUESTED = { level: 'required', fromSourceInstanceId: INSTANCE, reasonId: 'involvement/review-requested', reasonLabel: 'Review requested' } as const;

    const project = (input: Readonly<{ kindId?: string; pullRequestStatus?: TriagePullRequestStatusV1 | null;
        presentation?: 'active' | 'resolved' | 'closed'; attention?: TriageListRowV1['attention']; reading?: boolean;
        entryRef?: TriageListRowV1['entryRef']; facts?: NonNullable<Parameters<typeof testkitSnapshot>[0]>['facts'] }>) => {
        const base = row();
        const outcome = testkitPresentOutcome({
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: 'Fix the parser', ...(input.facts === undefined ? {} : { facts: input.facts }),
                state: { presentation: input.presentation ?? 'active', nativeLabel: input.presentation === 'resolved' ? 'Merged' : 'Open' } }),
            viewer: testkitViewer(),
        });
        return projectTriageDetailHeaderV1({
            row: { ...base, entryRef: input.entryRef ?? { ...base.entryRef, kindId: input.kindId ?? 'pull-request' },
                content: { sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome },
                observations: [{ sourceInstanceId: INSTANCE, observedAtMs: 1_000, outcome }],
                attention: input.attention ?? null },
            lanes: [HEALTHY_LANE], connectionLabel: null, sourceDescriptor: DESCRIPTOR,
            linkedSessions: [], linkedSessionsHasMore: false,
            ...(input.pullRequestStatus === undefined ? {} : { pullRequestStatus: input.pullRequestStatus }),
            ...(input.reading === undefined ? {} : { pullRequestStatusReading: input.reading }),
        });
    };

    it('draws no cells for an issue, even when a status is offered beside it (a linked fix PR)', () => {
        expect(project({ kindId: 'issue' }).pullRequestFacts).toBeNull();
        expect(project({ kindId: 'issue', pullRequestStatus: status() }).pullRequestFacts).toBeNull();
    });

    it('holds a pull request\'s cells from first paint, unknown until its status read lands', () => {
        expect(project({}).pullRequestFacts).toEqual({ branch: null, checks: { kind: 'unknown' }, review: { kind: 'unknown' }, merge: { kind: 'unknown' } });
        // While the source's read runs, every cell says so with the one loading word.
        expect(project({ reading: true }).pullRequestFacts?.checks).toEqual({ kind: 'unknown', reading: true });
    });

    it('fills them from the PR facts owner once the status read lands', () => {
        const facts = project({ pullRequestStatus: status() }).pullRequestFacts;
        expect(facts?.checks).toEqual({ kind: 'passed', count: 5, cancelled: 0 });
        expect(facts?.review).toEqual({ kind: 'changesRequested', people: ['Sam Okafor'] });
    });

    it('says a merged pull request is merged, from its own lifecycle', () => {
        expect(project({ presentation: 'resolved', pullRequestStatus: status() }).pullRequestFacts?.merge).toEqual({ kind: 'merged' });
    });

    // Owner decision 4 (polish-1130, 2026-11-30): the header reads the attention owner's slot and has no classifier
    // of its own; a reason leads the meta line exactly when no other header fact says it.
    it('leads the meta line with a reason that adds information, on every kind', () => {
        expect(readTriageDetailAttentionReasonV1(project({ attention: REVIEW_REQUESTED }))?.reasonLabel).toBe('Review requested');
        expect(readTriageDetailAttentionReasonV1(project({ kindId: 'issue', attention: REVIEW_REQUESTED }))?.reasonLabel).toBe('Review requested');
        const review = { source: REVIEW_TRIAGE_SOURCE_V1, ...reviewTriageLocalRefV1('review-1') };
        const decision = { level: 'required', fromSourceInstanceId: INSTANCE, reasonId: 'review_needs_you', reasonLabel: 'Needs your decision' } as const;
        expect(readTriageDetailAttentionReasonV1(project({ entryRef: review, attention: decision }))?.reasonLabel).toBe('Needs your decision');
    });

    it('leads with the source\'s own speaking status in amber when no reason does (polish-1130 reason slot ruling)', () => {
        const regressed = { id: 'regressed', importance: 'primary', value: { kind: 'status', value: 'Regressed', tone: 'danger' } } as const;
        expect(readTriageDetailLeadV1(project({ kindId: 'issue', facts: [regressed] }))).toEqual({ text: 'Regressed', tone: 'attention' });
        // A PR's failing checks signal keeps its text in the amber reason slot; check status stays in the Checks fact.
        const failingChecks = { id: 'checks', label: 'Checks', importance: 'primary', value: { kind: 'status', value: '2 failing', tone: 'danger' } } as const;
        expect(readTriageDetailLeadV1(project({ kindId: 'pullRequest', facts: [failingChecks] }))).toEqual({ text: '2 failing', tone: 'attention' });
        // A reason that adds information still leads; a quiet status stays in the facts.
        expect(readTriageDetailLeadV1(project({ kindId: 'issue', facts: [regressed], attention: REVIEW_REQUESTED }))?.text).toBe('Review requested');
        const quiet = { ...regressed, value: { ...regressed.value, value: 'Open', tone: 'neutral' } } as const;
        expect(readTriageDetailLeadV1(project({ kindId: 'issue', facts: [quiet] }))).toBeNull();
    });

    it('stays silent for a reason the header already says or the list alone carries', () => {
        const reason = (reasonId: string, reasonLabel: string) => ({ level: 'suggested', fromSourceInstanceId: INSTANCE, reasonId, reasonLabel } as const);
        // The meta line's author, the Assignee pill, and quiet involvement.
        expect(readTriageDetailAttentionReasonV1(project({ kindId: 'issue', attention: reason('involvement/author', 'Opened by you') }))).toBeNull();
        expect(readTriageDetailAttentionReasonV1(project({ kindId: 'issue', attention: reason('involvement/assignee', 'Assigned to you') }))).toBeNull();
        expect(readTriageDetailAttentionReasonV1(project({ kindId: 'issue', attention: reason('involvement/subscribed', 'Subscribed') }))).toBeNull();
        expect(readTriageDetailAttentionReasonV1(project({ kindId: 'issue' }))).toBeNull();
    });
});
