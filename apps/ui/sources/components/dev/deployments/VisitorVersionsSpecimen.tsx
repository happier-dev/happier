import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { DeploymentChangeView, DeploymentVersionEffectResult, DeploymentVersionTestView, DeploymentVersionView } from '@/components/projects/deployments/versions/deploymentVersionViews';
import { DeploymentDraftView } from '@/components/projects/deployments/versions/DeploymentDraftView';
import { DeploymentFlagsView } from '@/components/projects/deployments/versions/DeploymentFlagsView';
import { DeploymentFlagView } from '@/components/projects/deployments/versions/DeploymentFlagView';
import { DeploymentTestsView, deploymentTestEntries } from '@/components/projects/deployments/versions/DeploymentTestsView';
import { DeploymentTestView } from '@/components/projects/deployments/versions/DeploymentTestView';
import type { DeploymentTestReading } from '@/components/projects/deployments/versions/testReading';
import type { TestNumberParts } from '@/components/projects/deployments/versions/TestNumbers';
import { openChangeShares } from '@/components/projects/deployments/versions/openChangeShares';
import { openTestStart } from '@/components/projects/deployments/versions/openTestStart';
import type { TestMakingFacts } from '@/components/projects/deployments/versions/TestMaking';
import { ClosedEnvironment } from '@/components/projects/deployments/versions/ClosedEnvironment';
import { openFlagsRemoval } from '@/components/projects/deployments/versions/openFlagsRemoval';
import { openPartOfCode } from '@/components/projects/deployments/versions/openPartOfCode';
import { DeploymentEventsView } from '@/components/projects/deployments/versions/DeploymentEventsView';
import { openAddEvent } from '@/components/projects/deployments/versions/openAddEvent';
import { openFlagWhy } from '@/components/projects/deployments/versions/openFlagWhy';
import type { PageEditorEntry } from '@/sync/domains/browser/pageEdits/types';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createVisitorEvents } from '@/dev/testkit/fixtures/visitorEventsFixtures';
import { BASKET_WORDS, createComingPictures, createGuardedSteps, createManyVisitorFlags, createManyVisitorTests, createScopedVisitorReading, createVisitorChange, createVisitorChanges, createVisitorDrafts, createVisitorFlags, createVisitorReading, createVisitorStartNumbers, createVisitorSteps, createVisitorTest, createVisitorTestDates, createVisitorTestPart, createVisitorTestWay, createVisitorVersion, createVisitorVersionActions, createUncountedReading, createUnversionedReading, createUnvisitedReading, UNSEEN_PAGES, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import { isPosthogFlagsState, POSTHOG_FLAGS_STATES, PosthogFlagsSpecimen } from './PosthogFlagsSpecimen';

/** After the merge: how the release with the change is doing. */
const ONLINE_STATES = ['draft-waits', 'draft-running', 'draft-failed', 'draft-unknown', 'draft-online', 'draft-online-page', 'draft-asks', 'draft-unread', 'flag-made-waits', 'flag-made-running', 'flag-made-failed', 'flag-made-unknown', 'flag-made-online', 'flag-made-newer', 'flag-made-unread'] as const;
const VISITOR_ANSWERS = ['one-winner', 'several-winners', 'too-close', 'too-few', 'limit-uncertain', 'limit-exceeded', 'uneven', 'display-gap', 'missing-evidence', 'in-order'] as const;
export const VISITOR_VERSIONS_STATES = [...POSTHOG_FLAGS_STATES, 'flag-scoped', 'flags-scoped', 'kept-scoped', 'start-scoped', 'guard-ten', 'guard-auto', 'guard-nodata', 'guard-rise', 'guard-rise-share', 'guard-first', 'guard-away', 'guard-unseen', 'guard-uncounted', 'guard-tested', 'guard-refused', 'guard-computer', 'guard-some-computer', 'test', 'running', 'stopped', 'stopped-numbers', 'ended-keep', 'refused', 'uncounted', 'choose', 'last-visitors', 'four', 'numbers', 'numbers-some', 'numbers-begun', 'numbers-round', 'numbers-way-refused', 'between', 'numbers-two', 'start', 'start-slow', 'start-rule', 'start-filter', 'start-by-hand', 'start-words', 'start-off', 'start-away', 'start-denied', 'start-collector', 'start-nothing', 'close-pending', 'close-away', 'close-off', 'close-nobody', ...VISITOR_ANSWERS, 'nobody-came', 'unversioned', 'unversioned-limit', 'numbers-unversioned', 'numbers-unversioned-limit', 'some-uncounted', 'nobody-counted', 'numbers-some-uncounted', 'kept', 'kept-page', 'tests', 'tests-empty', 'flags', 'flags-empty', 'flags-drafts', 'draft', 'draft-page', 'draft-open', 'draft-merged', 'draft-closed', 'draft-refused', 'flag-made', 'flag-made-merged', ...ONLINE_STATES, 'flag', 'flag-half', 'flag-ten', 'flag-fifty', 'flag-from-thirty', 'flag-steps-tested', 'flag-old', 'flag-number', 'flag-tested', 'flag-off-tested', 'flag-refused', 'flag-full', 'flag-closed', 'flag-away', 'closed', 'flag-page', 'flag-page-off', 'flag-page-some', 'flag-page-all', 'flag-page-coming', 'flag-page-unseen', 'start-coming', 'flag-try', 'flag-try-some', 'flag-try-few', 'flag-try-uncounted', 'why', 'removal', 'flags-many', 'tests-many', 'events', 'events-empty'] as const;
export type VisitorVersionsSpecimenState = (typeof VISITOR_VERSIONS_STATES)[number];

const NOOP = () => {};
/** Two kept tests: one for the phones of a group, one for the people who belong to two groups. */
const SCOPED_GROUPS = [{ id: 'trade', name: 'Trade customers' }, { id: 'testers', name: 'Testers' }] as const;
const scopedAudience = (versionId: string): DeploymentVersionView['audience'] => ({ us: false, people: [], groups: [], share: 0, restricted: [
    { rule: { id: 'kept-phones', kind: 'group', versionId, off: false, kept: true, groupIds: ['trade'], within: { scopes: [{ visitors: { device: 'phones' } }] } }, groups: [SCOPED_GROUPS[0]] },
    { rule: { id: 'kept-groups', kind: 'group', versionId, off: false, kept: true, groupIds: ['trade'], within: { scopes: [{ groupIds: ['testers'] }] } }, groups: [...SCOPED_GROUPS] },
] });
const scopedFlag = (flag: DeploymentChangeView): DeploymentChangeView => ({ ...flag, environments: flag.environments.map((version) => version.production
    ? createVisitorVersion({ ...version, serving: undefined, off: false, audience: scopedAudience(version.choices[1]!.id) }) : version) });
const SCOPED_HISTORY = [
    { id: '5', atMs: VISITOR_VERSIONS_NOW - 3_600_000, byName: 'Nora', kind: 'audience', audience: scopedAudience('new') },
    { id: '1', atMs: VISITOR_VERSIONS_NOW - 180_000_000, byName: 'Nora', kind: 'created', audience: null },
] as const;
const answerScopedWhy = () => ({ status: 'ready' as const, retry: NOOP, value: { versionId: 'new', reason: 'group' as const, groupName: 'Trade customers', ruleId: 'kept-groups', ranAtMs: VISITOR_VERSIONS_NOW } });
/** The test is for some visitors of one group. */
const SOME = { participation: 10, groupIds: ['trade'], groups: [{ id: 'trade', name: 'Trade customers' }] } as const;

/** One word, three, and a long German line, above their shares. */
const LONG_WORDS = [{ ...BASKET_WORDS[0], value: { kind: 'text', text: 'Kaufen' } }, BASKET_WORDS[1], { ...BASKET_WORDS[1], id: 'b', value: { kind: 'text', text: 'Jetzt unverbindlich Beratungstermin vereinbaren' } }] as const;

function useSpecimenParts(reading: ReturnType<typeof createVisitorReading> | null, wayRefused = false): TestNumberParts | undefined {
    const [group, setGroup] = React.useState<TestNumberParts['group']>('all');
    const [kinds, setKinds] = React.useState<TestNumberParts['kinds']>({ devices: 'device', sources: 'referrer', pages: 'entry' });
    return React.useMemo(() => {
        if (!reading) return undefined;
        const ids = reading.comparison.versions.map(({ version }) => version);
        return { group, onGroup: setGroup, grouped: reading, kinds, onKind: (card, kind) => setKinds((current) => ({ ...current, [card]: kind })),
            parts: { devices: createVisitorTestPart(kinds.devices, ids), sources: createVisitorTestPart(kinds.sources, ids), pages: createVisitorTestPart(kinds.pages, ids) }, way: wayRefused ? null : createVisitorTestWay(ids), ...(wayRefused ? { wayRefused: { code: 'deployment_content_unavailable', retry: NOOP } } : {}), onOpenProduct: NOOP };
    }, [group, kinds, reading, wayRefused]);
}
const REFUSED = { status: 'refused', reason: 'noRight', code: 'forbidden', failure: { ok: false, errorCode: 'forbidden', error: 'forbidden' } } as unknown as DeploymentVersionEffectResult;

/** Tests and flags of Insights over fixture data (lab agents-at-work-1227, stories 14 and 15). Presses change only this page. */
export function VisitorVersionsSpecimen({ state }: Readonly<{ state: VisitorVersionsSpecimenState }>) {
    return <View testID="visitor-versions-specimen" style={styles.root}>{isPosthogFlagsState(state) ? <PosthogFlagsSpecimen key={state} state={state} />
        : state === 'closed' ? <ClosedEnvironment environment={CLOSED} action={{ label: 'Feature flags', onPress: NOOP }} />
        : state === 'tests-many' ? <ManyTests />
        : state === 'events' || state === 'events-empty' ? <DeploymentEventsView events={state === 'events' ? createVisitorEvents() : []} nowMs={VISITOR_VERSIONS_NOW} onAdd={() => openAddEvent({ onPoint: NOOP, onLetAgent: async () => false })}
            onOpenUse={NOOP} onPointAgain={NOOP} onMakePartOfCode={NOOP} onUseInTest={NOOP} onTellMe={NOOP} />
        : state === 'flags-many' || state === 'removal' ? <DeploymentFlagsView nowMs={VISITOR_VERSIONS_NOW} changes={createManyVisitorFlags()} visible onOpen={NOOP} onNew={NOOP} onAskAgent={NOOP}
            onRemoveFromCode={(keys) => openFlagsRemoval({ flags: createManyVisitorFlags().filter((change) => keys.includes(change.key)).map((change) => ({ change, version: change.environments[1]! })), nowMs: VISITOR_VERSIONS_NOW,
                loadLines: async (wanted) => Object.fromEntries(wanted.map((key) => [key, CODE])), onRemove: NOOP })} />
        : state.startsWith('draft') ? <DeploymentDraftView {...(state === 'draft-page' ? { onChangeOnPage: NOOP } : state === 'draft-online-page' ? { onSeeOnline: NOOP } : {})} making={state === 'draft' || state === 'draft-page' ? { links: [], nextStep: { kind: 'none' } } : makingOf(state)} draft={createVisitorDrafts()[1]!} actions={createVisitorVersionActions()} onBack={NOOP} onOpenApproval={NOOP} />
        : state === 'flags-scoped' ? <DeploymentFlagsView nowMs={VISITOR_VERSIONS_NOW} changes={createVisitorFlags().map((flag, index) => index === 0 ? scopedFlag(flag) : flag)} visible onOpen={NOOP} onNew={NOOP} />
        : state === 'flags' || state === 'flags-empty' || state === 'flags-drafts'
        ? <DeploymentFlagsView nowMs={VISITOR_VERSIONS_NOW} changes={state === 'flags-empty' ? [] : createVisitorFlags()} drafts={state === 'flags-drafts' ? createVisitorDrafts() : []} onOpenDraft={NOOP} visible onOpen={NOOP} onNew={NOOP} />
        : state.startsWith('flag') || state.startsWith('guard') ? <Flag key={state} state={state} /> : <Body key={state} state={state} />}</View>;
}

const CLOSED = { environmentId: 'env-production', environmentName: 'Production', production: true, askNames: ['Nora', 'Sam'] } as const;
const CODE = [{ path: 'src/shop/Checkout.tsx', line: 41, text: '' }, { path: 'src/shop/Basket.tsx', line: 12, text: '' }] as const;
const HISTORY = [
    { id: '3', atMs: VISITOR_VERSIONS_NOW - 3_600_000, byName: 'Nora', kind: 'audience', audience: { us: true, people: [], groups: [], share: 0 } },
    { id: '2', atMs: VISITOR_VERSIONS_NOW - 90_000_000, byName: 'Sam', kind: 'turnedOff', audience: null },
    { id: '1', atMs: VISITOR_VERSIONS_NOW - 180_000_000, byName: 'Nora', kind: 'created', audience: null },
] as const;
const STEP_HISTORY = [
    { id: '7', atMs: VISITOR_VERSIONS_NOW - 3_600_000, byName: 'Nora', kind: 'audience', stepKind: 'stepAdvanced', audience: { us: true, people: [], groups: [], share: 50 } },
    { id: '6', atMs: VISITOR_VERSIONS_NOW - 90_000_000, byName: 'Sam', kind: 'audience', stepKind: 'stepRestored', audience: { us: true, people: [], groups: [], share: 10 } },
    { id: '5', atMs: VISITOR_VERSIONS_NOW - 120_000_000, byName: 'Sam', kind: 'audience', stepKind: 'stepsEnded', audience: { us: true, people: [], groups: [], share: 30 } },
    ...HISTORY.slice(-1),
] as const;
const GUARD_HISTORY = [
    { id: '9', atMs: VISITOR_VERSIONS_NOW - 1_440_000, byName: 'Nora', kind: 'audience', stepKind: 'stepGuardRestored', audience: { us: false, people: [], groups: [], share: 0 },
        guardReading: { measure: { kind: 'rate', id: 'limit:0', unit: 'rate', direction: 'lower', windowMs: 604_800_000, step: { event: 'exception' } }, judgment: 'worse',
            original: { versionId: 'original', value: 1 / 129, people: 129 }, challenger: { versionId: 'new', value: 5 / 14, people: 14 } } },
    { id: '8', atMs: VISITOR_VERSIONS_NOW - 90_000_000, byName: 'Nora', kind: 'audience', stepKind: 'stepAdvanced', audience: { us: true, people: [], groups: [], share: 10 } },
    ...HISTORY,
] as const;
const FLAG_STEPS: Readonly<Partial<Record<VisitorVersionsSpecimenState, readonly [share: number, before: number]>>> = { 'flag-ten': [10, 0], 'flag-fifty': [50, 10], 'flag-from-thirty': [50, 30], 'flag-steps-tested': [50, 10] };
/** What looks after a step (story 15, "ten", "auto", "nodata" and "rise"). */
const GUARDED: Readonly<Partial<Record<VisitorVersionsSpecimenState, Readonly<{ share: number; automatic?: boolean; looked?: boolean; hold?: NonNullable<DeploymentVersionView['steps']>['hold'] }>>>> = {
    'guard-ten': { share: 10, hold: 'uncertain' }, 'guard-auto': { share: 10, automatic: true, hold: 'uncertain' }, 'guard-nodata': { share: 10, automatic: true, hold: 'evidence_gap' },
    'guard-rise': { share: 0, hold: 'restored' }, 'guard-rise-share': { share: 10, hold: 'restored' }, 'guard-first': { share: 10, looked: false }, 'guard-away': { share: 50, automatic: true, hold: 'evidence_unavailable' },
    'guard-unseen': { share: 50, hold: 'no_reading' }, 'guard-uncounted': { share: 10, automatic: true, hold: 'evidence_unavailable' }, 'guard-tested': { share: 10, automatic: true }, 'guard-refused': { share: 0 }, 'guard-computer': { share: 0 }, 'guard-some-computer': { share: 0 },
};
/** The Home can't look after a step: nothing is counted, or a computer keeps the numbers. */
const stepCheckRefused = (state: VisitorVersionsSpecimenState) => state === 'guard-refused' || state === 'guard-computer' || state === 'guard-some-computer';
function guardedFlag(flag: DeploymentChangeView, state: VisitorVersionsSpecimenState, { share, ...input }: NonNullable<(typeof GUARDED)[VisitorVersionsSpecimenState]>): DeploymentChangeView {
    return { ...flag, environments: flag.environments.map((version) => {
        if (!version.production) return version;
        const at = createVisitorVersion({ ...version, serving: undefined, off: state === 'guard-rise', audience: { us: state !== 'guard-rise', people: [], groups: [], share },
            ...(state === 'guard-tested' ? { test: { ...createVisitorTest('running', version.choices), ...createVisitorTestDates(false) } } : {}) });
        return stepCheckRefused(state) ? { ...at, supportsSteps: true, supportsStepGuards: true } : createGuardedSteps(at, input);
    }) };
}
function stepsFlag(flag: DeploymentChangeView, [share, before]: readonly [number, number], tested: boolean): DeploymentChangeView {
    return { ...flag, environments: flag.environments.map((version) => version.production ? createVisitorSteps(createVisitorVersion({ ...version, serving: undefined, off: false, audience: { us: true, people: [], groups: [], share },
        ...(tested ? { test: { ...createVisitorTest('running', version.choices), ...createVisitorTestDates(false) } } : {}) }), before ? { kind: 'share', versionId: version.choices[1]!.id, percent: before } : { kind: 'off' }) : version) };
}
const answerWhy = (visitor: { personId: string | null }) => ({ status: 'ready' as const, retry: NOOP, value: { versionId: visitor.personId === 'nora' ? 'new' : 'original', reason: visitor.personId === 'nora' ? 'team' as const : 'noRule' as const, groupName: null, ranAtMs: VISITOR_VERSIONS_NOW } });

const LINKS: TestMakingFacts['links'] = [
    { kind: 'session', id: 'session-1', title: 'Build the first line', open: NOOP }, { kind: 'pullRequest', id: '41', title: 'Take it home', open: () => undefined },
    { kind: 'design', id: 'a', versionId: 'a', title: 'Fired this week', built: true, open: NOOP }, { kind: 'design', id: 'new', versionId: 'new', title: 'New', built: true, open: NOOP },
    { kind: 'release', id: 'release-1', title: '2.15.0', open: NOOP },
];
const TEST_LINKS: TestMakingFacts['links'] = [...LINKS.slice(0, 2), ...['a', 'b', 'c'].map((id) => ({ kind: 'design' as const, id, versionId: id, title: id, built: true, open: NOOP }))];
const RECEIPT = createDeploymentReceiptHeaderV1({ id: 'release-1' });
const FAILED = { receipt: { ...RECEIPT, id: 'release-2', state: 'failed' }, reason: { code: 'deployment_failed', phase: 'build' } } as const;
const ONLINE = { comparedCommitSha: 'a'.repeat(40), comparedCommitKind: 'merge', commitSha: 'a'.repeat(40), relation: 'exact', receipt: RECEIPT } as const;
const NEXT: Readonly<Record<string, TestMakingFacts['nextStep']>> = {
    waits: { kind: 'not_deployed', openDeployment: NOOP }, running: { kind: 'running', receipt: RECEIPT, openReceipt: NOOP },
    failed: { kind: 'failed', ...FAILED, openReceipt: NOOP }, unknown: { kind: 'cannot_compare', receipt: RECEIPT, openReceipt: NOOP },
    asks: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'scm.pullRequest.get', openApproval: NOOP },
    unread: { kind: 'deploymentRefused', retry: NOOP, result: { ok: false, error: 'machine_unavailable', role: 'controller', machineIds: ['machine-a'], nextActions: ['start'] } },
    online: { kind: 'deployed', ...ONLINE, openReceipt: NOOP }, page: { kind: 'deployed', ...ONLINE, openReceipt: NOOP },
    newer: { kind: 'deployed', ...ONLINE, newerFailure: FAILED, openReceipt: NOOP },
};
const makingOf = (state: VisitorVersionsSpecimenState, start?: () => void): TestMakingFacts => {
    const next = NEXT[state.split('-').at(-1)!];
    return next ? { links: next.kind === 'deployed' ? LINKS : LINKS.slice(0, 4), nextStep: next.kind === 'deployed' && start ? { ...next, start } : next } : pullRequestOf(state);
};
const pullRequestOf = (state: VisitorVersionsSpecimenState): TestMakingFacts => state.endsWith('refused')
    ? { links: LINKS.slice(0, 4), nextStep: { kind: 'refused', retry: NOOP, result: { success: false, errorCode: 'REMOTE_AUTH_REQUIRED', error: 'Sign in to the repository host' } } }
    : { links: state.endsWith('merged') ? LINKS : LINKS.slice(0, 4), nextStep: { kind: state.endsWith('merged') ? 'merged' : state.endsWith('closed') ? 'closed' : 'pullRequestOpen', open: NOOP } };

function ManyTests() {
    const { changes, readings } = createManyVisitorTests();
    return <DeploymentTestsView entries={deploymentTestEntries(changes, 'env-production')} readings={readings} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={NOOP} onNew={NOOP} />;
}

const pagePart = { matchCount: 1, kind: 'selector', selector: 'h1' } as const;
const PAGE_ENTRIES: readonly PageEditorEntry[] = [
    { id: 'words', by: { kind: 'person' }, hidden: false, device: 'both', partKind: 'text', partName: 'Headline', payload: { kind: 'text', target: pagePart, text: 'A teapot for slow mornings' } },
    { id: 'script', by: { kind: 'agent', sessionId: 'session-1', agentId: 'claude', turnId: 'turn-1' }, hidden: false, device: 'both', partKind: null, partName: '3 people look at this', payload: { kind: 'script', start: '', cleanup: '' } },
];
const pagePicture = (title: string, fill: string) => ({ uri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="708" viewBox="0 0 960 708"><rect width="960" height="708" fill="#fbf6ec"/><text x="40" y="60" font-family="Georgia" font-size="26">Little Kiln</text><rect x="40" y="110" width="420" height="420" rx="16" fill="#efe4d0"/><circle cx="250" cy="330" r="110" fill="${fill}"/><text x="510" y="190" font-family="Georgia" font-size="38">${title}</text><rect x="510" y="380" width="170" height="54" rx="27" fill="#2c2a26"/></svg>`)}`, width: 960, height: 708 });

/** A page changed over the live one: nothing of it is in the code. */
function pageFlag(state: VisitorVersionsSpecimenState): DeploymentChangeView {
    const flag = createVisitorFlags()[0]!;
    const share = state === 'flag-page-some' ? 10 : state === 'flag-page-all' ? 100 : 0;
    return { ...flag, title: 'Teapot, for slow mornings', sentence: 'The page of the teapot, changed by hand.', environments: flag.environments.filter((version) => version.production).map((version) => createVisitorVersion({ ...version, serving: undefined, off: state === 'flag-page-off',
        audience: { us: state !== 'flag-page-off', people: [], groups: [], share },
        choices: state === 'flag-page-coming' ? createComingPictures(UNSEEN_PAGES.slice(0, 2)).choices : state === 'flag-page-unseen' ? UNSEEN_PAGES.slice(0, 2)
            : version.choices.map((choice) => ({ ...choice, picture: choice.original ? pagePicture('Teapot', '#e9b48a') : pagePicture('A teapot for slow mornings', '#cf8a5c') })) })) };
}

/** Everybody has had it for more than a month. */
function oldFlag(flag: DeploymentChangeView): DeploymentChangeView {
    const publishedAtMs = VISITOR_VERSIONS_NOW - 35 * 86_400_000;
    return { ...flag, environments: flag.environments.map((version) => ({ ...version, audience: { us: true, people: [], groups: [], share: 100 }, oneVersionId: version.choices[1]!.id, publishedAtMs })) };
}

const US = { people: [{ id: 'account-nora', name: 'Nora', avatarUrl: null }, { id: 'account-sam', name: 'Sam', avatarUrl: null }], more: null };

function Flag({ state }: Readonly<{ state: VisitorVersionsSpecimenState }>) {
    const [change, setChange] = React.useState<DeploymentChangeView>(() => {
        const flag = createVisitorFlags()[state === 'flag-half' ? 1 : state === 'flag-number' ? 2 : 0]!;
        if (state === 'flag-scoped') return scopedFlag(flag);
        if (state.startsWith('flag-page')) return pageFlag(state);
        if (GUARDED[state]) return guardedFlag(flag, state, GUARDED[state]);
        if (FLAG_STEPS[state]) return stepsFlag(flag, FLAG_STEPS[state], state === 'flag-steps-tested');
        if (state === 'flag-old') return oldFlag(flag);
        if (state === 'flag-try-few') return { ...flag, environments: flag.environments.map((version) => version.production ? { ...version, audience: { us: true, people: [], groups: [{ id: 'trade', name: 'Trade customers' }], share: 0 } } : version) };
        if (state === 'flag-try-some') return { ...flag, environments: flag.environments.map((version) => {
            if (!version.production) return version;
            const { id, shares } = createVisitorTest('stopped', version.choices);
            return { ...version, serving: { ...version.serving, test: { id, ruleId: 'original', round: 1, allocationRevision: 1, state: 'stopped', startedAtMs: VISITOR_VERSIONS_NOW - 10 * 86_400_000, newVisitorsUntilMs: null, resultOnMs: null,
                endedAtMs: VISITOR_VERSIONS_NOW - 86_400_000, keptVersionId: null, shares: [...shares], participation: 10 } } };
        }) };
        if (state === 'flag-closed') return { ...flag, environments: flag.environments.slice(0, 1) };
        if (state === 'flag-full') return { ...flag, environments: flag.environments.map((version) => version.production ? { ...version, offFor: { us: false, people: [], groups: [{ id: 'trade', name: 'Trade customers' }], share: 0 } } : version) };
        return state !== 'flag-tested' && state !== 'flag-off-tested' ? flag : { ...flag, environments: flag.environments.map((version) => version.production ? { ...version, off: state === 'flag-off-tested', test: { ...createVisitorTest('running', version.choices), ...createVisitorTestDates(false) } } : version) };
    });
    const page = state.startsWith('flag-page');
    const [environmentId, setEnvironmentId] = React.useState('env-production');
    const guarded = GUARDED[state] !== undefined;
    const numbers = React.useMemo(() => createVisitorStartNumbers(), []);
    const answer = createVisitorVersionActions(state === 'flag-refused' ? REFUSED : undefined);
    const update = (id: string, next: Partial<DeploymentVersionView>) => setChange((current) => ({ ...current, environments: current.environments.map((version) =>
        version.environmentId === id ? { ...version, ...next, revision: version.revision + 1, changedAtMs: VISITOR_VERSIONS_NOW } : version) }));
    const tryIt = () => void openTestStart({ change, version: change.environments.at(-1)!, fromFlag: change.environments.slice(0, -1), counted: state !== 'flag-try-uncounted', onTurnOnInsights: NOOP, actions: { start: createVisitorVersionActions().start }, numbers: createVisitorStartNumbers(false) });
    const opens = React.useRef(state.startsWith('flag-try'));
    React.useEffect(() => { if (opens.current) tryIt(); opens.current = false; });
    return <DeploymentFlagView change={change} us={US} {...(guarded ? { guarding: { counted: state !== 'guard-uncounted', numbers }, onLookInto: NOOP, onTurnOnInsights: NOOP } : {})} {...(state === 'guard-computer' ? { numbersComputer: 'Studio Mac' } : state === 'guard-some-computer' ? { numbersComputer: null } : {})} {...(state.startsWith('flag-made') ? { making: makingOf(state, tryIt) } : {})} closedEnvironments={state === 'flag-closed' ? [CLOSED] : undefined} environmentId={environmentId === 'env-production' && state === 'flag-closed' ? 'env-test' : environmentId} nowMs={VISITOR_VERSIONS_NOW} onBack={NOOP} onSelectEnvironment={setEnvironmentId} {...(page ? { pageChange: { entries: PAGE_ENTRIES, onChange: NOOP, onLook: NOOP, onMakePartOfCode: () => openPartOfCode({ entries: PAGE_ENTRIES, onStart: async () => {} }) } } : {})} groups={[{ id: 'testers', name: 'Testers' }]}
        {...(state === 'flag-away' ? { groupsAgain: NOOP, historyAgain: NOOP } : state === 'flag' ? {} : { history: state === 'guard-rise' ? GUARD_HISTORY : state === 'flag-scoped' ? SCOPED_HISTORY : page ? HISTORY.slice(-1) : FLAG_STEPS[state] ? STEP_HISTORY : HISTORY, code: CODE, onWhy: () => openFlagWhy({ change, version: change.environments.at(-1)!, nowMs: VISITOR_VERSIONS_NOW, groups: [{ id: 'testers', name: 'Testers' }], useExplanation: state === 'flag-scoped' ? answerScopedWhy : answerWhy }) })}
        onTryWithVisitors={tryIt} {...(state === 'flag-old' ? { onRemoveFromCode: NOOP } : {})}
        onOpenPage={NOOP} onOpenTest={NOOP} onOpenApproval={NOOP} actions={{
            moveStep: answer.moveStep,
            setAudience: async (input) => {
                const result: DeploymentVersionEffectResult = stepCheckRefused(state) && input.steps?.guards ? STEP_CHECK_REFUSED : await answer.setAudience(input);
                const version = change.environments.find((candidate) => candidate.environmentId === input.environmentId)!;
                const broad = input.rules?.find((rule) => !rule.off && rule.versionId === version.choices[1]!.id && (rule.kind === 'share' || rule.kind === 'everyone'));
                const audience = input.audience ?? { ...version.audience, us: true, share: broad?.kind === 'share' ? broad.percent : broad ? 100 : 0 };
                const next = createVisitorVersion({ ...version, serving: undefined, off: false, audience });
                const { share } = version.audience;
                if (result.status === 'done') update(input.environmentId, { ...next, steps: guarded && input.steps ? createGuardedSteps(next, { automatic: input.steps.advance === 'automatic', looked: false, guards: input.steps.guards ?? [] }).steps
                    : input.steps ? createVisitorSteps(next, share > 0 ? { kind: 'share', versionId: version.choices[1]!.id, percent: share } : { kind: 'off' }).steps : undefined });
                return result;
            },
            save: answer.save, keepOnPurpose: answer.keepOnPurpose,
            turnOff: async (input) => {
                const result = await answer.turnOff(input);
                if (result.status === 'done') update(input.environmentId, { off: true, test: null });
                return result;
            } }} />;
}

const STEP_CHECK_REFUSED: DeploymentVersionEffectResult = { status: 'refused', reason: 'stepCheckAway', code: 'deployment_conflict', failure: { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' } };
const CLOSES: Readonly<Record<string, Partial<DeploymentVersionTestView>>> = {
    'close-pending': { countedClosePending: true }, 'close-away': { countedClosePending: true, countedCloseRefusal: 'analytics_store_unavailable' },
    'close-off': { countedCloseUnavailable: true, countedCloseRefusal: 'hosted_analytics_not_configured' }, 'close-nobody': { countedCloseUnavailable: true },
};
const FILTER_REFUSED: DeploymentVersionEffectResult = { status: 'refused', reason: 'countedFilterRequiresPlaintext', code: 'counted_filter_requires_plaintext',
    failure: { ok: false, errorCode: 'counted_filter_requires_plaintext', error: 'counted_filter_requires_plaintext' } };

const isAnswer = (state: string): state is (typeof VISITOR_ANSWERS)[number] => (VISITOR_ANSWERS as readonly string[]).includes(state);

const MISSING_PEOPLE_OR_VERSION: Readonly<Partial<Record<VisitorVersionsSpecimenState, DeploymentTestReading>>> = {
    unversioned: createUnversionedReading('signup', 3), 'unversioned-limit': createUnversionedReading('orders', 1),
    'numbers-unversioned': createUnversionedReading('signup', 3, 'collecting'), 'numbers-unversioned-limit': createUnversionedReading('orders', 14, 'collecting'),
    'some-uncounted': createUncountedReading(['signup', 'orders'], [0, 1, 1204, 0]), 'nobody-counted': createUncountedReading(['signup'], [0, 0, 7397, 0]),
    'numbers-some-uncounted': createUncountedReading(['signup', 'basket', 'orders'], [0, 1, 412, 2369], 'collecting'),
};
const isEndedEarly = (state: string) => state === 'stopped-numbers' || state === 'ended-keep';
const readingFirstDay = () => { const reading = createVisitorReading('collecting'); return { ...reading, comparison: { ...reading.comparison, cohorts: reading.comparison.cohorts.slice(-1) } }; };
const readingEndedEarly = () => { const reading = createVisitorReading('collecting'); return { ...reading, comparison: { ...reading.comparison, case: 'stopped' as const } }; };

function Body({ state }: Readonly<{ state: VisitorVersionsSpecimenState }>) {
    const four = MISSING_PEOPLE_OR_VERSION[state] !== undefined || state === 'four' || state === 'start' || state === 'start-slow' || state === 'start-filter' || state.startsWith('close') || state === 'numbers' || state === 'numbers-some' || state === 'numbers-begun' || state === 'numbers-round' || state === 'numbers-way-refused' || state === 'between' || isEndedEarly(state) || state.startsWith('kept') || isAnswer(state) || state === 'nobody-came';
    const [version, setVersion] = React.useState<DeploymentVersionView>(() => { const made = createVisitorVersion({
        test: createVisitorTest(state === 'running' || state === 'uncounted' || state === 'numbers-two' ? 'running' : state === 'choose' ? 'decide' : state === 'last-visitors' ? 'lastVisitors' : state === 'stopped' ? 'stopped' : 'draft'),
        ...(four ? (({ choices, test }) => ({ choices, test: state.startsWith('close') ? { ...test!, ...createVisitorTestDates(true), state: 'decide' as const, ...CLOSES[state] }
            : state === 'nobody-came' ? { ...test!, ...createVisitorTestDates(true), state: 'decide' as const, shares: UNSEEN_PAGES.map(({ id }, index) => ({ versionId: id, percent: index === 0 ? 34 : 33 })) }
            : isAnswer(state) || state.startsWith('unversioned') || state === 'some-uncounted' || state === 'nobody-counted' ? { ...test!, ...createVisitorTestDates(true), state: 'decide' as const }
            : state.startsWith('kept') ? { ...test!, ...createVisitorTestDates(true), state: 'kept' as const, keptVersionId: 'b', endedAtMs: VISITOR_VERSIONS_NOW - 3_600_000 }
                : isEndedEarly(state) ? { ...test!, ...createVisitorTestDates(false), endedAtMs: VISITOR_VERSIONS_NOW, ...(state === 'ended-keep' ? { state: 'kept' as const, keptVersionId: 'b' } : { state: 'stopped' as const }) }
                : state === 'numbers-some' ? { ...test!, ...createVisitorTestDates(false), ...SOME } : state === 'numbers' || state.startsWith('numbers-unversioned') || state === 'numbers-some-uncounted' || state === 'numbers-way-refused' ? { ...test!, ...createVisitorTestDates(false) } : state === 'numbers-round' ? { ...test!, ...createVisitorTestDates(false), endsAtMs: VISITOR_VERSIONS_NOW + 60 * 86_400_000 } : state === 'numbers-begun' ? { ...test!, ...createVisitorTestDates(false), startedAtMs: VISITOR_VERSIONS_NOW - 3_600_000 }
                : state === 'between' ? { ...test!, ...createVisitorTestDates(true), state: 'decide' as const, endsAtMs: VISITOR_VERSIONS_NOW + 30 * 86_400_000, shares: test!.shares.map((share, index) => ({ ...share, percent: index === 0 ? 70 : 10 })) } : state.startsWith('start') ? createVisitorTest('draft', choices) : test }))(createVisitorChanges()[1]!.environments[0]!) : {}),
        ...(state === 'nobody-came' ? { choices: UNSEEN_PAGES } : state === 'start-coming' ? { choices: createComingPictures(UNSEEN_PAGES).choices } : {}),
        ...(state.startsWith('kept') || state === 'ended-keep' ? { audience: state === 'kept-scoped' ? { ...scopedAudience('b'), restricted: scopedAudience('b').restricted!.slice(0, 1) } : { us: false, people: [], groups: [], share: 100 } } : {}),
        ...(state === 'start-words' ? { choices: LONG_WORDS, test: createVisitorTest('draft', LONG_WORDS) } : {}),
        ...(state === 'start-scoped' ? { audience: scopedAudience('b') } : {}),
        ...(state === 'start-rule' ? { audience: { us: false, people: [], groups: [{ id: 'trade', name: 'Trade customers' }], share: 10 } } : {}),
    }); return state === 'start-by-hand' ? { ...made, serving: { ...made.serving, test: { id: 'test-1', ruleId: 'original', round: 1, allocationRevision: 1, state: 'stopped', startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null,
        endedAtMs: 2, keptVersionId: null, shares: made.choices.map(({ id }) => ({ versionId: id, percent: 100 / made.choices.length })), participation: SOME.participation, groupIds: [...SOME.groupIds] } } } : made; });
    const reading = React.useMemo(() => MISSING_PEOPLE_OR_VERSION[state] ? MISSING_PEOPLE_OR_VERSION[state] : state === 'nobody-came' ? createUnvisitedReading(UNSEEN_PAGES.map(({ id }) => id)) : isAnswer(state) ? createVisitorReading(state) : state.startsWith('kept') ? createVisitorReading('one-winner')
        : isEndedEarly(state) ? readingEndedEarly() : state === 'between' ? createVisitorReading('too-close') : state === 'numbers-some' ? createScopedVisitorReading() : state === 'numbers' || state === 'numbers-round' || state === 'numbers-way-refused' ? createVisitorReading('collecting') : state === 'numbers-begun' ? readingFirstDay() : state === 'numbers-two' ? createVisitorReading('collecting', ['original', 'a']) : null, [state]);
    const behind = useSpecimenParts(state === 'nobody-came' ? null : reading, state === 'numbers-way-refused');
    if (state === 'tests' || state === 'tests-empty') {
        return <DeploymentTestsView entries={state === 'tests' ? deploymentTestEntries(createVisitorChanges(), 'env-production') : []}
            nowMs={VISITOR_VERSIONS_NOW} visible onOpen={NOOP} onNew={NOOP} onChangePage={NOOP} onTakeOut={NOOP} removable={new Set(['hello'])} />;
    }
    const counted = state !== 'uncounted' && state !== 'start-off';
    const change = createVisitorChange(four ? { title: createVisitorChanges()[1]!.title } : {});
    const answer = createVisitorVersionActions(state === 'refused' ? REFUSED : undefined);
    const refusesFilter = state === 'start-filter' || state === 'start-by-hand';
    const start = async () => {
        await openTestStart({ change, version, counted, onTurnOnInsights: NOOP, onAddEvent: () => openAddEvent({ onPoint: NOOP, onLetAgent: async () => false }), numbers: refusesFilter ? { ...createVisitorStartNumbers(), events: createVisitorStartNumbers().events.map((event) => ({ ...event, conditions: [{ key: 'plan', value: 'pro', title: 'Plan is Pro' }] })) } : state === 'start-away' ? { status: 'unavailable', retry: NOOP } : state === 'start-denied' ? { status: 'denied' } : state === 'start-collector' ? { status: 'collector' }
            : state === 'start-nothing' ? { ...createVisitorStartNumbers(), events: [] } : createVisitorStartNumbers(state === 'start-slow'), actions: { start: async (input) => {
            const result = refusesFilter && input.counted?.plan.comparison.goal.step?.propertyFilter ? FILTER_REFUSED : await answer.start(input);
            if (result.status === 'done') setVersion((current) => ({ ...current, test: { ...createVisitorTest('running', current.choices), startedAtMs: VISITOR_VERSIONS_NOW, shares: input.shares } }));
            return result;
        } } });
    };
    return <DeploymentTestView change={change} version={version} counted={counted} reading={reading} {...(behind ? { behind } : {})} anotherRound={() => async () => {}} nowMs={VISITOR_VERSIONS_NOW} onBack={NOOP} onTurnOnInsights={NOOP} onOpenApproval={NOOP}
        onStart={() => void start()} {...(state === 'kept-page' ? { onPage: { onMakePartOfCode: () => openPartOfCode({ entries: PAGE_ENTRIES, onStart: async () => {} }) } } : {})} onTellMe={NOOP} onShare={NOOP} onAskAboutEvent={NOOP} links={TEST_LINKS}
        check={state === 'kept' ? { goal: 'Sends the sign-up form', counts: 'people', on: { automationId: 'sign-up-check', side: 'below', limit: 320 }, onOpen: NOOP } : null}
        onChangeShares={() => openChangeShares({ change, version, reading, onOpenApproval: NOOP, actions: { start: async (input) => {
            const result = await answer.start(input);
            if (result.status === 'done') setVersion((current) => ({ ...current, test: { ...current.test!, startedAtMs: VISITOR_VERSIONS_NOW, shares: input.shares, newVisitorsUntilMs: input.newVisitorsUntilMs, resultOnMs: input.resultOnMs } }));
            return result;
        } } })} actions={{ ...answer, stop: async (input) => {
            const result = await answer.stop(input);
            if (result.status === 'done') setVersion((current) => ({ ...current, test: { ...current.test!, state: 'stopped', endedAtMs: VISITOR_VERSIONS_NOW } }));
            return result;
        }, keep: async (input) => {
            const result = await answer.keep(input);
            if (result.status === 'done') setVersion((current) => ({ ...current, audience: { ...current.audience, share: input.versionId === 'original' ? 0 : 100 },
                test: { ...current.test!, state: 'kept', keptVersionId: input.versionId, endedAtMs: VISITOR_VERSIONS_NOW } }));
            return result;
        } }} />;
}

const styles = StyleSheet.create((theme) => ({ root: { flex: 1, backgroundColor: theme.colors.surface.base } }));
