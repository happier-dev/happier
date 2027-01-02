// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DeploymentVersionKeepInputV1Schema, DeploymentVersionStartInputV1Schema, DeploymentVersionStopInputV1Schema } from '@happier-dev/protocol';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { CustomModalChromeConfig } from '@/modal/types';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@/encryption/base64';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createScopedVisitorReading, createUnvisitedReading, createVisitorChanges, createVisitorReading, createVisitorStartNumbers, createVisitorTest, createVisitorTestDates, createVisitorVersion, createVisitorVersionActions, UNSEEN_PAGES, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import { scopedVisitorStartInput, scopedVisitorStartNow } from '../../../../../../../packages/protocol/src/testing/deploymentTestScopeFixtureV1';

import { setShare } from './ShareBoard';
import { estimateTest } from './testEstimate';
import { testDayWords, testDaysRun, versionNow } from './testNow';
import type { DeploymentVersionActions, DeploymentVersionDraftView, DeploymentVersionView } from './deploymentVersionViews';
import type { TestComparison } from './testReading';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 720, placement: 'bottom' }));
const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }));
vi.mock('@/modal', () => modal.module);
// The Home answers here; everything up to the Action it is asked for is real.
const home = vi.hoisted(() => ({ execute: vi.fn(async (..._: unknown[]): Promise<unknown> => ({ ok: true, result: { environmentId: 'env-production', key: 'basket-button', revision: 2 } })) }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({ createFrontDoorActionExecute: () => home.execute, createFrontDoorUiActionExecutor: () => home.execute }));
vi.mock('../useDeploymentProject', async (importOriginal) => ({
    ...await importOriginal<typeof import('../useDeploymentProject')>(),
    readDeploymentProjectOwner: () => ({ controller: null }),
}));

const { HappierListDetailLayout } = await import('@happier-dev/plugin-ui/presentation');
const { t } = await import('@/text');
const { DeploymentDraftView } = await import('./DeploymentDraftView');
const { DeploymentTestsView } = await import('./DeploymentTestsView');
const { DeploymentTestView } = await import('./DeploymentTestView');
const { openTestStart } = await import('./openTestStart');
const { openChangeShares } = await import('./openChangeShares');
const { planTestAnew } = await import('./testAnew');
const { TestStartPlan } = await import('./TestStartPlan');
const { TestAudience } = await import('./TestAudience');
const { ruleWords, sentenceStart } = await import('./versionWords');
const { versionPaneTitle } = await import('./TestVersionPane');
const { VersionPicture } = await import('./VersionPicture');
const { StyleSheet } = await import('react-native');
const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/PageHeader');
const { RouteRemovalStepConsumer } = await import('@/utils/navigation/RouteRemovalStepConsumer');
const { testAnswer } = await import('./testReading');
const { projectDeploymentVersionReadRow } = await import('./deploymentVersionReadRow');
const { settleDeploymentVersionActionResult } = await import('./deploymentVersionActionResult');
const NOT_MADE = { links: [], nextStep: { kind: 'none' } } as const;

afterEach(() => { standardCleanup(); router.resetParams(); home.execute.mockClear(); });

const change = createVisitorChanges()[1]!;
const four = change.environments[0]!;
const over: DeploymentVersionView = { ...four, test: { ...four.test!, ...createVisitorTestDates(true), state: 'decide' } };
const running: DeploymentVersionView = { ...four, test: { ...four.test!, ...createVisitorTestDates(false) } };

function show(version: DeploymentVersionView, found: TestComparison['case'], actions: Partial<DeploymentVersionActions> = {}) {
    return renderScreen(<DeploymentTestView change={change} version={version} actions={{ ...createVisitorVersionActions(), ...actions }} counted reading={createVisitorReading(found)}
        nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
}

const OPERANDS: NonNullable<DeploymentVersionView['testReading']>['comparison'] = {
    versions: [{ version: 'original', share: 5000, needed: null }, { version: 'b', share: 5000, needed: null }],
    goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 1, step: { event: 'signup' } }, furtherGoals: [], limits: [],
};
const SETTLED: NonNullable<DeploymentVersionView['countedRounds']>[number]['comparison'] = {
    testId: 'test-1', round: 1, allocationRevision: 1, readAt: VISITOR_VERSIONS_NOW, case: 'one-winner', keepVersion: 'b', qualifyingVersions: ['b'],
    gaps: [], versions: [], arrival: [], display: [], goals: [], limits: [], cohorts: [],
};

/** Two weeks, in the menu of how long a test runs. */
const WEEKS_ROW = 'dropdown-option-2';

/** A menu shows its rows one frame after its button. */
async function offers(screen: Awaited<ReturnType<typeof renderScreen>>, trigger: string, row: string) {
    await screen.pressByTestIdAsync(trigger);
    await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(row)).not.toBeNull(); });
}

async function choose(screen: Awaited<ReturnType<typeof renderScreen>>, trigger: string, row: string) {
    await offers(screen, trigger, row);
    await pick(screen, row);
}

async function pick(screen: Awaited<ReturnType<typeof renderScreen>>, row: string) {
    await screen.pressByTestIdAsync(row);
    // The menu closes first and applies the choice in the next frame.
    for (let frame = 0; frame < 2; frame += 1) await act(async () => { await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); }); });
}

it('lets a clean draft follow the Home, then preserves both edits when a stale save conflicts', async () => {
    let saved: DeploymentVersionDraftView = {
        key: 'signup-page', environmentId: 'env-production', environmentName: 'Production', production: true,
        revision: 1, changedAtMs: 1, title: 'First title', sentence: null, choices: [],
    };
    const saveDraft = vi.fn<DeploymentVersionActions['saveDraft']>(async ({ expectedRevision, draft }) => {
        if (saved.revision !== expectedRevision) return {
            status: 'changedMeanwhile', code: 'deployment_conflict',
            failure: { ok: false, error: 'deployment_conflict', errorCode: 'deployment_conflict' },
        };
        saved = { ...saved, ...draft, revision: saved.revision + 1 };
        return { status: 'done' };
    });
    const page = () => <DeploymentDraftView making={NOT_MADE} draft={saved} actions={{ saveDraft }} onBack={() => {}} onOpenApproval={() => {}} />;
    const screen = await renderScreen(page());
    await screen.pressByTestIdAsync('visitor-draft.edit');
    saved = { ...saved, revision: 2, title: 'Updated before typing' };
    await screen.update(page());
    expect(screen.findByTestId('visitor-draft.title')?.props.value).toBe('Updated before typing');
    await act(async () => screen.changeTextByTestId('visitor-draft.title', 'My unsaved title'));
    saved = { ...saved, revision: 3, title: 'Another person’s title' };
    await screen.update(page());
    await screen.pressByTestIdAsync('visitor-draft.save');
    expect(saved).toMatchObject({ revision: 3, title: 'Another person’s title' });
    expect(screen.findByTestId('visitor-draft.title')?.props.value).toBe('My unsaved title');
    // The words on the page are the person's own, so the page never calls them the newest state.
    expect(screen.getTextContent(screen.findByTestId('visitor-versions.effect')!)).toBe(t('visitorVersions.draftChangedMeanwhile'));

    // Reopening the revision supplies a fresh basis for a deliberate save.
    await screen.unmount();
    const latest = await renderScreen(page());
    await latest.pressByTestIdAsync('visitor-draft.edit');
    expect(latest.findByTestId('visitor-draft.title')?.props.value).toBe('Another person’s title');
    await act(async () => latest.changeTextByTestId('visitor-draft.title', 'My reviewed title'));
    await latest.pressByTestIdAsync('visitor-draft.save');
    expect(saved).toMatchObject({ revision: 4, title: 'My reviewed title' });
});

it('shows where a change that is being made stands and its versions, and keeps its words when somebody changes them', async () => {
    const opened = { key: 'signup-page', environmentId: 'env-production', environmentName: 'Production', production: true, revision: 1, changedAtMs: 1, title: 'First title', sentence: null,
        choices: [{ id: 'original', name: 'Made by hand', sentence: null }, { id: 'a', name: 'Fired this week', sentence: 'From the kiln on Friday.' }] };
    const open = vi.fn();
    const links = [{ kind: 'design' as const, id: 'a', versionId: 'a', title: 'Fired this week', built: false, open: () => {} }];
    const saveDraft = vi.fn<DeploymentVersionActions['saveDraft']>(async () => ({ status: 'done' }));
    const screen = await renderScreen(<DeploymentDraftView making={{ links, nextStep: { kind: 'pullRequestOpen', open } }} draft={opened} actions={{ saveDraft }} onBack={() => {}} onOpenApproval={() => {}} />);
    expect(screen.findByTestId('visitor-test.steps')?.props.accessibilityValue).toMatchObject({ now: 1, max: 5 });
    expect(screen.getTextContent(screen.findByTestId('visitor-draft.versions.a')!)).toContain('From the kiln on Friday.');
    await screen.pressByTestIdAsync('visitor-next');
    expect(open).toHaveBeenCalledTimes(1);
    await screen.pressByTestIdAsync('visitor-draft.edit');
    await act(async () => screen.changeTextByTestId('visitor-draft.title', 'Thrown away'));
    await screen.pressByTestIdAsync('visitor-draft.cancel');
    expect(screen.getTextContent()).not.toContain('Thrown away');
    await screen.pressByTestIdAsync('visitor-draft.edit');
    await act(async () => screen.changeTextByTestId('visitor-draft.title', 'Revised title'));
    expect(screen.findByTestId('visitor-next')).toBeNull();
    await screen.pressByTestIdAsync('visitor-draft.save');
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('visitor-next')).not.toBeNull();
});

it('goes back to the live page from a draft that is made there, and only then', async () => {
    const opened = { key: 'signup-page', environmentId: 'env-production', environmentName: 'Production', production: true, revision: 1, changedAtMs: 1, title: 'First title', sentence: null,
        choices: [{ id: 'original', name: 'Today', sentence: null }, { id: 'a', name: 'A', sentence: null }] };
    const onChangeOnPage = vi.fn();
    const page = (made: boolean) => <DeploymentDraftView making={NOT_MADE} draft={opened} actions={{ saveDraft: async () => ({ status: 'done' }) }} onBack={() => {}} onOpenApproval={() => {}} {...(made ? { onChangeOnPage } : {})} />;
    const screen = await renderScreen(page(false));
    expect(screen.findByTestId('visitor-draft.page')).toBeNull();
    await screen.update(page(true));
    await screen.pressByTestIdAsync('visitor-draft.page');
    expect(onChangeOnPage).toHaveBeenCalledTimes(1);
});

it('keeps saved links when the person saves the draft words', async () => {
    const links = { session: { id: 'existing-session' } };
    const opened = {
        key: 'signup-page', environmentId: 'env-production', environmentName: 'Production', production: true,
        revision: 3, changedAtMs: 1, title: 'First title', sentence: null, choices: [], links,
    };
    const saveDraft = vi.fn<DeploymentVersionActions['saveDraft']>(async () => ({ status: 'done' }));
    const screen = await renderScreen(<DeploymentDraftView making={NOT_MADE} draft={opened} actions={{ saveDraft }} onBack={() => {}} onOpenApproval={() => {}} />);
    await screen.pressByTestIdAsync('visitor-draft.edit');
    await act(async () => screen.changeTextByTestId('visitor-draft.title', 'Revised title'));
    await screen.pressByTestIdAsync('visitor-draft.save');
    expect(saveDraft).toHaveBeenCalledWith({
        environmentId: opened.environmentId, key: opened.key, expectedRevision: opened.revision,
        draft: { title: 'Revised title', sentence: null, choices: [], links },
    });
});

it.each([running, over])('only offers B and C to Keep for a B/C-only test in $test.state', async (version) => {
    const test = { ...version.test!, shares: [{ versionId: 'b', percent: 50 }, { versionId: 'c', percent: 50 }] };
    const { createDeploymentVersionActions } = await import('./deploymentVersionActionDispatch');
    const actions = createDeploymentVersionActions({ scope: { serverId: 'home', accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }, 'project');
    const screen = await renderScreen(<DeploymentTestView change={change} version={{ ...version, test }} actions={actions}
        counted={false} nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
    const expectedInput = { serverId: 'home', environmentId: 'env-production', key: 'signup-page', expectedRevision: 1 };
    const homeResult = { ok: true, result: { environmentId: 'env-production', key: 'signup-page', revision: 2 } };
    for (const [index, versionId] of ['b', 'c'].entries()) {
        if (test.state === 'running') {
            await screen.pressByTestIdAsync('visitor-test.menu.trigger');
            await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(`visitor-test.keep.${versionId}`)).not.toBeNull(); });
            modal.spies.confirm.mockResolvedValueOnce(true);
        }
        expect(screen.findByTestId('visitor-test.keep.a')).toBeNull();
        expect(screen.findByTestId('visitor-test.keep.original')).toBeNull();
        home.execute.mockResolvedValueOnce(homeResult);
        await screen.pressByTestIdAsync(`visitor-test.keep.${versionId}`);
        await vi.waitFor(() => expect(home.execute.mock.calls.length).toBe(index + 1));
        const [id, input] = home.execute.mock.calls[index]!;
        expect(id).toBe(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1);
        expect(DeploymentVersionKeepInputV1Schema.parse(input)).toEqual({ ...expectedInput, versionId });
    }
    if (test.state === 'running') return;
    home.execute.mockResolvedValueOnce(homeResult);
    await screen.pressByTestIdAsync('visitor-test.stay');
    const [id, input] = home.execute.mock.calls[2]!;
    expect(id).toBe(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1);
    expect(DeploymentVersionStopInputV1Schema.parse(input)).toEqual(expectedInput);
});

describe('a test with visitors', () => {
    it('does not offer an untested winner from a reading after the result date', async () => {
        const stop = vi.fn<DeploymentVersionActions['stop']>(async () => ({ status: 'done' }));
        const test = { ...over.test!, shares: [{ versionId: 'a', percent: 50 }, { versionId: 'c', percent: 50 }] };
        const screen = await show({ ...over, test }, 'one-winner', { stop });
        expect(screen.findByTestId('visitor-test.keep')).toBeNull();
        await screen.pressByTestIdAsync('visitor-test.stay');
        expect(stop).toHaveBeenCalledWith({ environmentId: 'env-production', key: 'signup-page', expectedRevision: 1 });
    });

    it('reads like on a phone in a narrow pane beside the Inbox', async () => {
        const page = <DeploymentTestView change={change} version={running} actions={createVisitorVersionActions()} counted
            nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />;
        const beside = async (width: number) => {
            const screen = await renderScreen(<HappierListDetailLayout list={null} detail={page} testID="pane" minListWidth={300} minDetailWidth={300} preferredListRatio={0.6} />);
            await act(async () => { screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 900 } } }); });
            const said = screen.getTextContent();
            standardCleanup();
            return said;
        };
        // A narrow page has room for one step's name: the one it is in.
        const first = t('visitorVersions.stepMade');
        expect(await beside(2400)).toContain(first);
        expect(await beside(1000)).not.toContain(first);
    });

    it('opens a version on a phone as a page with one Back, in the app bar beside its name', async () => {
        const onTitle = vi.fn(), onBack = vi.fn();
        function Phone() {
            const [back, setBack] = React.useState<React.ReactNode>(null);
            const publisher = React.useMemo(() => ({ setBack, setTitle: onTitle }), []);
            return <>{back}<NavigationTitleChromeProvider showsTitle showsBack={false} publisher={publisher}>
                <DeploymentTestView change={change} version={running} actions={createVisitorVersionActions()} counted reading={createVisitorReading('collecting')}
                    nowMs={VISITOR_VERSIONS_NOW} onBack={onBack} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />
            </NavigationTitleChromeProvider></>;
        }
        const screen = await renderScreen(<Phone />);
        const layout = screen.tree.findAllByType(HappierListDetailLayout)[0]!;
        await act(async () => { layout.findAll((candidate) => typeof candidate.props.onLayout === 'function')[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 780 } } }); });
        const place = running.choices.findIndex((choice) => choice.id === 'b');
        const open = () => screen.pressByTestIdAsync('visitor-test.version.b.open');
        await open();
        expect(onTitle).toHaveBeenLastCalledWith(versionPaneTitle(running.choices[place]!, place));
        expect(screen.findByTestId('visitor-test.back')).toBeNull();
        expect(screen.findByTestId('visitor-test.version-pane')!.findAll((node) => node.props.testID === 'visitor-test.version.close')).toEqual([]);
        await screen.pressByTestIdAsync('visitor-test.version.close');
        expect(screen.findByTestId('visitor-test.version-pane')).toBeNull();
        expect(screen.findByTestId('visitor-test.back')).not.toBeNull();

        // The device's and the browser's Back take the same step.
        await open();
        await act(async () => { expect(screen.tree.findAllByType(RouteRemovalStepConsumer)[0]!.props.consume()).toBe(true); });
        expect(screen.findByTestId('visitor-test.version-pane')).toBeNull();
        expect(onBack).not.toHaveBeenCalled();
    });

    it('shows the weekly rate already counted for the test audience', async () => {
        const version = { ...running, test: { ...running.test!, participation: 10, groupIds: ['trade'], groups: [{ id: 'trade', name: 'Trade customers' }] } };
        const screen = await renderScreen(<DeploymentTestView change={change} version={version} actions={createVisitorVersionActions()} counted
            reading={createScopedVisitorReading()} nowMs={VISITOR_VERSIONS_NOW}
            onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
        expect(screen.getTextContent()).toContain(t('visitorVersions.visitorsPerWeek', { count: '67' }));
    });

    it('says on the reopened test who takes part, and names the page Back leads to', async () => {
        const { id, startedAtMs, newVisitorsUntilMs, resultOnMs, shares } = running.test!;
        const reopened = (scope: Readonly<{ participation?: number; groupIds?: string[] }>, testGroups?: { id: string; name: string }[]) => {
            const { environmentId, environmentName, production, key, revision, changedAtMs } = running;
            const serving = { ...running.serving, test: { id, ruleId: 'original', round: 1, allocationRevision: 1, state: 'running' as const, startedAtMs: startedAtMs!,
                newVisitorsUntilMs, resultOnMs, endedAtMs: null, keptVersionId: null, shares: [...shares], ...scope } };
            return projectDeploymentVersionReadRow({ environmentId, environmentName, production, key, revision, changedAtMs, mayChange: true, serving, content: null, lastAskedOnDay: null,
                ...(testGroups ? { testGroups } : {}) }, serving, null).environment;
        };
        const page = async (version: DeploymentVersionView, fromEvent = false) => {
            const screen = await renderScreen(<DeploymentTestView change={change} version={version} actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW}
                fromEvent={fromEvent} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
            const said = screen.getTextContent();
            standardCleanup();
            return said;
        };
        const group = 'Trade customers', trade = [{ id: 'trade', name: group }];
        const both = await page(reopened({ participation: 10, groupIds: ['trade'] }, trade), true);
        expect(both).toContain(t('visitorVersions.takePartGroupOfHundred', { group, count: 10 }));
        expect(both).toContain(t('visitorVersions.events'));
        expect(await page(reopened({ participation: 10 }))).toContain(t('visitorVersions.takePartOfHundred', { count: 10 }));
        expect(await page(reopened({ groupIds: ['trade'] }, trade))).toContain(t('visitorVersions.takePartGroup', { group }));
        // A group without a name is never shown by its id.
        const unnamed = await page(reopened({ groupIds: ['trade'] }, []));
        expect(unnamed).toContain(t('visitorVersions.takePartGroup', { group: t('visitorVersions.whyGroups') }));
        expect(unnamed).not.toContain('trade');
        const everybody = await page(reopened({}));
        expect(everybody).not.toContain('take part');
        // Each version's share is of those who take part, never of all new visitors, here and in the list.
        const list = async (version: DeploymentVersionView) => {
            const screen = await renderScreen(<DeploymentTestsView entries={[{ change, version }]} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} />);
            const said = screen.getTextContent();
            standardCleanup();
            return said;
        };
        const ofAll = t('visitorVersions.share', { percent: '25%' }), ofThose = t('visitorVersions.shareTakingPart', { percent: '25%' });
        const onRules = (...rules: DeploymentVersionView['serving']['rules']) => { const version = reopened({}); return { ...version, serving: { ...version.serving, rules } }; };
        const all = { id: 'original', kind: 'everyone' as const, versionId: 'original', off: false };
        const narrowed = [reopened({ participation: 10 }), reopened({ groupIds: ['trade'] }, trade), onRules({ ...all, kind: 'share', percent: 20 }),
            onRules({ ...all, kind: 'group', groupIds: ['trade'] }), onRules({ ...all, kind: 'person', personIds: ['nora'] }), onRules({ ...all, id: 'some', kind: 'share', percent: 20 }, all)];
        for (const version of narrowed) for (const said of [await page(version), await list(version)]) {
            expect(said).toContain(ofThose);
            expect(said).not.toContain(ofAll);
        }
        for (const said of [everybody, await list(reopened({})), await page(onRules({ ...all, id: 'team', kind: 'team', versionId: 'a' }, all))]) {
            expect(said).toContain(ofAll);
            expect(said).not.toContain(ofThose);
        }
        expect(everybody).toContain(t('visitorVersions.tests'));
        // A test narrowed only by its rule says so in the same sentence.
        const named = onRules({ ...all, kind: 'group', groupIds: ['trade'] });
        expect(await page({ ...named, audience: { ...named.audience, groups: trade } })).toContain(t('visitorVersions.takePartGroup', { group }));
        expect(await page(onRules({ ...all, kind: 'share', percent: 20 }))).toContain(t('visitorVersions.takePartOfHundred', { count: 20 }));
        expect(await page(onRules({ ...all, id: 'some', kind: 'share', percent: 20 }, all))).toContain(t('visitorVersions.takePartOfHundred', { count: 80 }));
    });

    it('says on a narrow page only the percent under a version, with the days of the test below, before anything was counted', async () => {
        const version: DeploymentVersionView = { ...running, test: { ...running.test!, participation: 10 } };
        const screen = await renderScreen(<HappierListDetailLayout list={null} minListWidth={300} minDetailWidth={300} preferredListRatio={0.6} testID="pane" detail={
            <DeploymentTestView change={change} version={version} actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />} />);
        await act(async () => { screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } } }); });
        const said = t('visitorVersions.shareTakingPart', { percent: '25%' });
        expect(screen.getTextContent()).toContain('25%');
        expect(screen.getTextContent()).not.toContain(said);
        expect(screen.getTextContent()).toContain(t('visitorVersions.takePartOfHundred', { count: 10 }));
        expect(screen.findByTestId('visitor-test.version.b')?.props.accessibilityLabel).toContain(said);
        const days = screen.findByTestId('visitor-test.days')?.props.accessibilityLabel;
        for (const at of [version.test!.startedAtMs!, version.test!.newVisitorsUntilMs!, version.test!.resultOnMs!]) expect(days).toContain(testDayWords(at));
    });

    it('lets every version say which one it is without a picture or a name, all in one proportion', async () => {
        const unnamed = { name: null, sentence: null, picture: null };
        const original = { ...unnamed, id: 'original', original: true, value: { kind: 'page' as const, address: 'https://little-kiln.example/b.json' } };
        const cards = async (value: DeploymentVersionView['choices'][number]['value']) => {
            const choices = [original, { ...unnamed, id: 'a', original: false, value }];
            const screen = await renderScreen(<DeploymentTestView change={change} version={{ ...running, choices, test: { ...running.test!, shares: choices.map(({ id }) => ({ versionId: id, percent: 50 })) } }}
                actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
            const frames = () => screen.tree.findAllByType(VersionPicture).map((picture) => picture.findAll((node) => typeof node.props.onLayout === 'function')[0]!);
            await act(async () => { for (const frame of frames()) frame.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 200 } } }); });
            const found = frames().map((frame) => { const { aspectRatio, height } = StyleSheet.flatten(frame.props.style); return { words: screen.getTextContent(frame), stands: { aspectRatio, height } }; });
            standardCleanup();
            expect(found[1]!.stands).toEqual(found[0]!.stands);
            return found.map(({ words }) => words);
        };
        expect(await cards({ kind: 'text', text: '' })).toEqual([t('visitorVersions.original'), 'A']);
        expect(await cards({ kind: 'text', text: 'Take it home' })).toEqual([t('visitorVersions.original'), 'Take it home']);
        expect(await cards({ kind: 'page', address: 'https://little-kiln.example/c.json' })).toEqual([t('visitorVersions.original'), t('visitorVersions.newOne')]);
    });

    it('names the better version and keeps exactly that one', async () => {
        const keep = vi.fn<DeploymentVersionActions['keep']>(async () => ({ status: 'done' }));
        const screen = await show(over, 'one-winner', { keep });
        expect(screen.getTextContent()).toContain('B is better');
        await screen.pressByTestIdAsync('visitor-test.keep');
        expect(keep).toHaveBeenCalledWith({ environmentId: 'env-production', key: 'signup-page', expectedRevision: 1, versionId: 'b' });
    });

    it('offers another round only from a version Happier can go on from', async () => {
        const goOn = vi.fn(async () => {});
        const page = (from: (versionId: string) => (() => Promise<void>) | null) => renderScreen(<DeploymentTestView change={change} version={over} actions={createVisitorVersionActions()} counted
            reading={createVisitorReading('one-winner')} anotherRound={from} nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
        expect((await page(() => null)).findByTestId('visitor-test.round')).toBeNull();
        const screen = await page((versionId) => versionId === 'b' ? goOn : null);
        await screen.pressByTestIdAsync('visitor-test.round');
        expect(goOn).toHaveBeenCalledTimes(1);
    });

    it('says that nobody took part instead of counting to zero, and calls a page without a picture by its name', async () => {
        const version: DeploymentVersionView = { ...over, choices: UNSEEN_PAGES, test: { ...over.test!, shares: UNSEEN_PAGES.map(({ id }, index) => ({ versionId: id, percent: index === 0 ? 34 : 33 })) } };
        const screen = await renderScreen(<DeploymentTestView change={change} version={version} actions={createVisitorVersionActions()} counted reading={createUnvisitedReading(UNSEEN_PAGES.map(({ id }) => id))}
            nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
        for (const node of screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')) await act(async () => { node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 300 } } }); });
        const said = screen.getTextContent();
        expect(said).toContain(t('visitorVersions.resNobody'));
        expect(said).toContain(t('visitorVersions.descNobody'));
        expect(said).not.toContain(t('visitorVersions.descFew', { people: '0' }));
        expect(said).toContain('One field');
        expect(said).toContain(t('visitorVersions.newOne'));
        const spoken = screen.root.findAll((candidate) => typeof candidate.props.accessibilityLabel === 'string').map((node) => node.props.accessibilityLabel).join(' ');
        expect(`${said} ${spoken}`).not.toContain('/v1/page-files/');
    });

    it('counts no zero either when only one version stayed without visitors', () => {
        const reading = createVisitorReading('too-few'), goal = reading.comparison.goals[0]!;
        const found = testAnswer({ ...reading, comparison: { ...reading.comparison, versions: reading.comparison.versions.map((entry, index) => index === 0 ? { ...entry, assigned: 0 } : entry),
            goals: [{ ...goal, versions: goal.versions.map((entry, index) => index === 0 ? { ...entry, n: 0, value: null, range: null } : entry) }] } }, over.choices, String);
        expect(found).toMatchObject({ title: t('visitorVersions.resFew'), description: t('visitorVersions.descFewNone') });
    });

    it.each(['too-close', 'too-few', 'uneven', 'display-gap', 'missing-evidence'] as const)('offers to keep nothing when the numbers say %s', async (found) => {
        const keep = vi.fn<DeploymentVersionActions['keep']>(async () => ({ status: 'done' }));
        const screen = await show(over, found, { keep });
        expect(screen.findByTestId('visitor-test.keep')).toBeNull();
        await screen.pressByTestIdAsync('visitor-test.stay');
        expect(keep).toHaveBeenCalledWith(expect.objectContaining({ versionId: 'original' }));
    });

    it('goes on running when numbers go missing, and says so', async () => {
        const screen = await show(running, 'missing-evidence');
        await offers(screen, 'visitor-test.menu.trigger', 'visitor-test.stop');
        expect(screen.findByTestId('visitor-test.stay')).toBeNull();
        expect(screen.findByTestId('visitor-versions.note.trouble')).not.toBeNull();
    });

    it('lets nobody new in while it is paused, says when it still ends, and goes on with one press until its last day', async () => {
        const pause = vi.fn<DeploymentVersionActions['pause']>(async () => ({ status: 'done' }));
        const press = { environmentId: 'env-production', key: 'signup-page', expectedRevision: 1 };
        const screen = await show(running, 'collecting', { pause });
        await choose(screen, 'visitor-test.menu.trigger', 'visitor-test.pause');
        expect(pause).toHaveBeenLastCalledWith({ ...press, enrollmentPaused: true });
        standardCleanup();
        const paused: DeploymentVersionView = { ...running, test: { ...running.test!, enrollmentPaused: true } };
        const waiting = await show(paused, 'collecting', { pause });
        expect(waiting.getTextContent()).toContain(t('visitorVersions.pausedLine'));
        await waiting.pressByTestIdAsync('visitor-test.goOnNow');
        expect(pause).toHaveBeenLastCalledWith({ ...press, enrollmentPaused: false });
        standardCleanup();
        const list = await renderScreen(<DeploymentTestsView entries={[{ change, version: paused }]} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} />);
        expect(list.getTextContent()).toContain(t('visitorVersions.paused'));
        expect(list.getTextContent()).not.toContain(t('visitorVersions.pausedLine'));
        standardCleanup();
        // Without a last day the page doesn't say that new visitors are still shared out.
        const open: DeploymentVersionView = { ...paused, test: { ...paused.test!, newVisitorsUntilMs: null, resultOnMs: null } };
        const undated = await renderScreen(<DeploymentTestView change={change} version={open} actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW}
            onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
        expect(undated.getTextContent()).toContain(t('visitorVersions.pausedLine'));
        expect(undated.getTextContent()).not.toContain(t('visitorVersions.keepsTheirs'));

        const later = await show(versionNow(paused, paused.test!.newVisitorsUntilMs!), 'collecting', { pause });
        expect(later.findByTestId('visitor-test.goOnNow')).toBeNull();
        expect(later.getTextContent()).not.toContain(t('visitorVersions.pausedLine'));
    });

    it('compares with the original when only some visitors have the new version so far', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const version = createVisitorVersion();
        const some: DeploymentVersionView = { ...version, test: null, serving: { ...version.serving, test: null,
            rules: [{ id: 'team', versionId: 'a', kind: 'team', off: false }, { id: 'share', versionId: 'a', kind: 'share', percent: 50, off: false }] } };
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        const numbers = { ...createVisitorStartNumbers(), loadTraffic: async () => ({ visitorsPerWeek: 7400, goalRate: 3, keepsDays: 180 }) };
        await act(async () => { void openTestStart({ change, version: some, actions: { start }, counted: true, numbers }); });
        await sheet.pressByTestIdAsync('visitor-start.start');
        const [input] = start.mock.calls[0]!;
        expect(input.ruleId).toBe('share');
        expect(input.counted?.plan.comparison.versions[0]?.version).toBe('original');
        expect(input.shares[0]?.versionId).toBe('original');
    });

    it('compares against the version kept for the default rule', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const draft: DeploymentVersionView = { ...four, test: null, serving: {
            originalVersionId: 'original', allowedOrigins: [], test: null,
            versions: four.choices.map(({ id, value }) => ({ id, value })),
            rules: [{ id: 'existing', versionId: 'b', kind: 'everyone', off: false }],
        } };
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        const numbers = { ...createVisitorStartNumbers(), loadTraffic: async () => ({ visitorsPerWeek: 7400, goalRate: 3, keepsDays: 180 }) };
        await act(async () => { void openTestStart({ change, version: draft, actions: { start }, counted: true, numbers }); });
        await sheet.pressByTestIdAsync('visitor-start.start');
        const [input] = start.mock.calls[0]!;
        expect(input.counted?.plan.comparison.versions.map(({ version }) => version)).toEqual(['b', 'original', 'a', 'c']);
        expect(input.shares).toEqual([{ versionId: 'b', percent: 25 }, { versionId: 'original', percent: 25 },
            { versionId: 'a', percent: 25 }, { versionId: 'c', percent: 25 }]);
    });

    it('asks a flag’s test only for its start, from who has the flag now, and says when there is an answer', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const numbers = { ...createVisitorStartNumbers(), loadTraffic: async () => ({ visitorsPerWeek: 7400, goalRate: 3, keepsDays: 180 }) };
        const test = createVisitorVersion({ environmentId: 'env-test', environmentName: 'Test', production: false });
        const open = async (version: DeploymentVersionView, more: Partial<Parameters<typeof openTestStart>[0]> = {}) => {
            // A window nobody closed would still stand in the next page.
            modal.spies.hideAll();
            const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
            await act(async () => { void openTestStart({ change, version, fromFlag: [test], actions: { start }, counted: true, numbers, ...more }); });
            return sheet;
        };
        const audience = { us: true, people: [], groups: [], share: 10 };
        const sheet = await open(createVisitorVersion({ audience }));
        expect(sheet.getTextContent()).toContain(t('visitorVersions.sameAsNow'));
        expect(sheet.getTextContent()).toContain(t('visitorVersions.tryUsToo'));
        expect(sheet.findByTestId('visitor-start.who.open')).toBeNull();
        await sheet.pressByTestIdAsync('visitor-start.start');
        const [input] = start.mock.calls[0]!;
        expect(input.shares).toEqual([{ versionId: 'original', percent: 90 }, { versionId: 'a', percent: 10 }]);
        const weeks = (input.newVisitorsUntilMs! - Date.now()) / (7 * 86_400_000);
        expect(input.counted?.plan.comparison.versions).toHaveLength(2);
        expect(input.resultOnMs).toBeGreaterThan(input.newVisitorsUntilMs!);
        standardCleanup();

        // Another round keeps who took part in the last one, and says so.
        const before = createVisitorVersion({ audience });
        const again = await open({ ...before, serving: { ...before.serving, test: { id: 'test-1', ruleId: 'share', round: 1, allocationRevision: 1, state: 'stopped', startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null,
            endedAtMs: 2, keptVersionId: null, shares: [...input.shares], participation: 10 } } });
        expect(again.getTextContent()).toContain(t('visitorVersions.takePartOfHundred', { count: 10 }));
        standardCleanup();

        // Nobody knows here how many of all visitors a group is, so its number stands beside its name.
        const trade = await open({ ...before, serving: { ...before.serving, rules: [{ id: 'all', kind: 'everyone', versionId: 'original', off: false }],
            test: { id: 'test-1', ruleId: 'all', round: 1, allocationRevision: 1, state: 'stopped', startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null,
                endedAtMs: 2, keptVersionId: null, shares: [...input.shares], groupIds: ['trade'] } } },
        { numbers: { ...numbers, groups: [{ id: 'trade', name: 'Trade customers' }] } });
        expect(trade.getTextContent()).toContain('Trade customers: ' + t('visitorVersions.ofHundred', { count: 10 }));
        standardCleanup();

        const half = await open(createVisitorVersion({ audience }));
        await half.pressByTestIdAsync('visitor-start.half');
        await half.pressByTestIdAsync('visitor-start.start');
        const [faster] = start.mock.calls[1]!;
        expect(faster.shares).toEqual([{ versionId: 'original', percent: 50 }, { versionId: 'a', percent: 50 }]);
        expect((faster.newVisitorsUntilMs! - Date.now()) / (7 * 86_400_000)).toBeLessThan(weeks);
        standardCleanup();

        // Chosen people are too few for an answer, so visitors have to be let in first.
        const few = await open(createVisitorVersion({ audience: { us: true, people: [], groups: [{ id: 'trade', name: 'Trade customers' }], share: 0 } }));
        expect(few.findByTestId('visitor-start.start')?.props.disabled).toBe(true);
        await few.pressByTestIdAsync('visitor-start.half');
        expect(few.findByTestId('visitor-start.start')?.props.disabled).toBe(false);
        standardCleanup();

        const onTurnOnInsights = vi.fn();
        const uncounted = await open(createVisitorVersion({ audience }), { counted: false, onTurnOnInsights });
        expect(uncounted.findByTestId('visitor-start.start')).toBeNull();
        await uncounted.pressByTestIdAsync('visitor-start.insights');
        expect(onTurnOnInsights).toHaveBeenCalledOnce();

        // Nothing arrived yet to work the end out from: the whole window asks how long it runs.
        const unknown = await open(createVisitorVersion({ audience }), { numbers: { ...numbers, loadTraffic: async () => null } });
        expect(unknown.findByTestId('visitor-start.try')).toBeNull();
        await unknown.pressByTestIdAsync('visitor-start.toLength');
        await choose(unknown, 'visitor-start.weeks', WEEKS_ROW);
        // It doesn't turn into the short window: the length can still be changed.
        await vi.waitFor(async () => { await act(async () => {}); expect(unknown.findByTestId('visitor-start.start')?.props.disabled).toBe(false); });
        expect(unknown.findByTestId('visitor-start.weeks')).not.toBeNull();
        await act(async () => { modal.spies.hideAll(); });
    });

    it('says who has the change now and who gets it while it runs, wherever the test is started from', async () => {
        const original = { id: 'original', kind: 'everyone' as const, versionId: 'original', off: false };
        const open = async (version: DeploymentVersionView, compared?: boolean) => {
            modal.spies.hideAll();
            const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
            await act(async () => { void openTestStart({ change, version, ...(compared ? { compared } : {}), actions: { start: async () => ({ status: 'done' }) }, counted: true, shares: [{ versionId: 'original', percent: 75 }, { versionId: 'a', percent: 25 }],
                numbers: { ...createVisitorStartNumbers(), loadTraffic: async () => null } }); });
            const audience = sheet.findByTestId('visitor-start.audience');
            return audience && sheet.getTextContent(audience);
        };
        // An edited page comes with the original's rule alone; who has the version before the edit stands beside it.
        const edited = createVisitorVersion({ audience: { us: true, people: [], groups: [], share: 20 } });
        const said = await open({ ...edited, serving: { ...edited.serving, rules: [original] } });
        expect(said).toContain(t('visitorVersions.ofHundred', { count: 20 }));
        expect(said).toContain(t('visitorVersions.ofHundred', { count: 25 }));
        // We have no rule of our own any more, so nobody is promised to see it anyway.
        expect(said).not.toContain(t('visitorVersions.chosenKeep'));
        standardCleanup();
        expect(await open(edited)).toContain(t('visitorVersions.chosenKeep'));
        standardCleanup();
        // Nobody has it yet: there is nothing to compare with, unless the page it was made on asks for it.
        expect(await open(createVisitorVersion())).toBeNull();
        standardCleanup();
        const first = await open(createVisitorVersion(), true);
        for (const words of [t('visitorVersions.nobody'), t('visitorVersions.ofHundred', { count: 25 }), t('visitorVersions.moreThanNow', { count: 25 })]) expect(first).toContain(words);
        await act(async () => { modal.spies.hideAll(); });
    });

    it('asks inside the goal chooser how the goal counts, and the sentence says it', async () => {
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        await act(async () => { void openTestStart({ change, version: { ...four, test: null }, actions: { start: async () => ({ status: 'done' }) }, counted: true, numbers: createVisitorStartNumbers() }); });
        const sentence = (key: 'goalSentence' | 'goalSentenceOften') => t(`visitorVersions.${key}`, { thing: t('visitorVersions.theVersion'), goal: 'Sign-ups', time: t('visitorVersions.withinDays', { words: 'seven', days: '7' }) }).replaceAll(' ', '');
        const said = () => sheet.getTextContent().replaceAll(' ', '');
        expect(said()).toContain(sentence('goalSentence'));
        await offers(sheet, 'visitor-start.goal', 'visitor-start.count:segments');
        const often = sheet.findByTestId('visitor-start.count:segments')!.findAll((node) => node.props.accessibilityLabel === t('visitorVersions.countOften') && typeof node.props.onPress === 'function')[0]!;
        await act(async () => { often.props.onPress(); });
        // The open menu stands behind its word here, so only the words before it are read.
        expect(said()).toContain(sentence('goalSentenceOften').split('Sign-ups')[0] + 'Sign-ups');
        // The setting changes in place; the goals stay there to choose from.
        expect(sheet.findByTestId('visitor-start.count:segments')).not.toBeNull();
        await act(async () => { modal.spies.hideAll(); });
    });

    it('says that everybody else stays on the original only where the shares do not show it', async () => {
        const audience = (participation: number) => renderScreen(<TestAudience version={{ ...createVisitorVersion(), off: true }} ruleId={null} continuedShareRuleId={undefined} newShare={50} participation={participation} groupWords={null} others={[]} />);
        expect((await audience(100)).getTextContent()).not.toContain(t('visitorVersions.startOffRest'));
        standardCleanup();
        expect((await audience(10)).getTextContent()).toContain(t('visitorVersions.startOffRest'));
    });

    it('says beside Start that a length has to be chosen where nothing tells how long it takes, and leads to it', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        await act(async () => { void openTestStart({ change, version: { ...four, test: null }, actions: { start }, counted: true, numbers: { ...createVisitorStartNumbers(), loadTraffic: async () => null } }); });
        expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(true);
        expect(sheet.getTextContent()).toContain(t('visitorVersions.lengthFirst'));
        expect(sheet.getTextContent()).not.toContain(t('visitorVersions.stopNote'));
        expect(sheet.findByTestId('visitor-start.weeks')).toBeNull();
        await sheet.pressByTestIdAsync('visitor-start.toLength');
        await choose(sheet, 'visitor-start.weeks', WEEKS_ROW);
        await vi.waitFor(async () => { await act(async () => {}); expect(sheet.getTextContent()).toContain(t('visitorVersions.stopNote')); });
        await sheet.pressByTestIdAsync('visitor-start.start');
        const [input] = start.mock.calls[0]!;
        expect(Math.round((input.newVisitorsUntilMs! - Date.now()) / (7 * 86_400_000))).toBe(2);
        await act(async () => { modal.spies.hideAll(); });
    });

    /** The start window of the four pages, and what its Start sent. */
    const startWindow = async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        await act(async () => { void openTestStart({ change, version: { ...four, test: null }, actions: { start }, counted: true, numbers: createVisitorStartNumbers() }); });
        /** Start waits for a length, says so and leads to it. */
        const needsLength = async () => {
            await vi.waitFor(async () => { await act(async () => {}); expect(sheet.getTextContent()).toContain(t('visitorVersions.lengthFirst')); });
            expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(true);
            await sheet.pressByTestIdAsync('visitor-start.toLength');
        };
        const ready = () => vi.waitFor(async () => { await act(async () => {}); expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(false); });
        return { sheet, needsLength, ready, startIt: async () => { await ready(); await sheet.pressByTestIdAsync('visitor-start.start'); return start.mock.calls[0]![0]; } };
    };
    const countIt = async (sheet: Awaited<ReturnType<typeof renderScreen>>, label: string) => {
        await offers(sheet, 'visitor-start.goal', 'visitor-start.count:segments');
        const segment = () => sheet.findByTestId('visitor-start.count:segments')!.findAll((node) => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
        await vi.waitFor(async () => { await act(async () => {}); expect(segment()).toBeDefined(); });
        await act(async () => { segment()!.props.onPress(); });
    };

    it('starts for the people on phones, and says so', async () => {
        const { sheet, startIt } = await startWindow();
        await sheet.pressByTestIdAsync('visitor-start.who.open');
        await choose(sheet, 'visitor-start.group', 'dropdown-option-_device_phones');
        expect(sheet.getTextContent()).toContain(t('visitorVersions.peopleOnPhones'));
        expect((await startIt()).counted?.plan).toMatchObject({ visitors: { device: 'phones' } });
        await act(async () => { modal.spies.hideAll(); });
    });

    it('offers only visitors whom a kept group with a condition can still hold', async () => {
        const everyone = { id: 'original', kind: 'everyone' as const, versionId: 'original', off: false };
        const open = async (within?: { scopes: { visitors: { device: 'phones' } | { campaign: string } }[] }) => {
            modal.spies.hideAll();
            standardCleanup();
            const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
            // As keeping a version for a part of a group leaves it: the kept rule first, and the next test goes on with it.
            const serving = { ...four.serving, rules: [{ id: 'kept', kind: 'group' as const, versionId: 'b', off: false, kept: true as const, groupIds: ['trade'], ...(within ? { within } : {}) }, everyone],
                test: { ...four.serving.test!, ruleId: 'kept', state: 'kept' as const, keptVersionId: 'b' } };
            await act(async () => { void openTestStart({ change, version: { ...four, audience: { us: false, people: [], groups: [{ id: 'trade', name: 'Trade customers' }], share: 0 }, serving, test: null }, actions: { start: async () => ({ status: 'done' }) }, counted: true, numbers: createVisitorStartNumbers() }); });
            await sheet.pressByTestIdAsync('visitor-start.who.open');
            await offers(sheet, 'visitor-start.group', 'dropdown-option-trade');
            return Object.assign((id: string) => sheet.findByTestId(`dropdown-option-_device_${id}`) !== null, { sheet });
        };
        const whole = await open();
        expect([whole('phones'), whole('computers')]).toEqual([true, true]);
        const phones = await open({ scopes: [{ visitors: { device: 'phones' } }] });
        expect([phones('phones'), phones('computers')]).toEqual([false, false]);
        // Computers chosen for everybody don't stay chosen for a rule that holds phones only.
        const { sheet } = phones;
        const chosen = () => (sheet.tree.findAllByType(TestStartPlan)[0]!.props as React.ComponentProps<typeof TestStartPlan>).plan.visitors;
        await pick(sheet, 'dropdown-option-trade');
        await choose(sheet, 'visitor-start.rule', 'visitor-start.rule.original');
        await choose(sheet, 'visitor-start.group', 'dropdown-option-_device_computers');
        expect(chosen()).toEqual({ device: 'computers' });
        // The people of the kept rule aren't part of this test, and keep what they have.
        expect(sheet.getTextContent()).toContain(t('visitorVersions.chosenKeep'));
        await choose(sheet, 'visitor-start.rule', 'visitor-start.rule.kept');
        expect(chosen()).toBeUndefined();
        const campaign = await open({ scopes: [{ visitors: { campaign: 'spring' } }] });
        expect([campaign('phones'), campaign('computers')]).toEqual([true, true]);
        await act(async () => { modal.spies.hideAll(); });
    });

    it('says who has which version before the start and after the test, when rules give one to some people', async () => {
        const rules = [{ id: 'kept', kind: 'group' as const, versionId: 'b', off: false, kept: true as const, groupIds: ['trade'], within: { scopes: [{ visitors: { device: 'phones' as const } }] } } satisfies DeploymentVersionView['serving']['rules'][number],
            { id: 'original', kind: 'everyone' as const, versionId: 'original', off: false }];
        const startedAtMs = VISITOR_VERSIONS_NOW + 86_400_000;
        const test = { ...running.test!, startedAtMs, newVisitorsUntilMs: startedAtMs + 14 * 86_400_000, resultOnMs: startedAtMs + 21 * 86_400_000 };
        const lines = async (state: Partial<NonNullable<DeploymentVersionView['test']>>, ruleId: string) => {
            standardCleanup();
            const screen = await renderScreen(<DeploymentTestView change={change} version={{ ...running, serving: { ...running.serving, rules, test: { ...running.serving.test!, ruleId } }, test: { ...test, ...state } }}
                actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
            return (id: string) => screen.findByTestId(`visitor-test.version.${id}`)?.props.accessibilityLabel as string;
        };
        const some = sentenceStart(ruleWords(rules[0]!, running));
        const before = await lines({ state: 'planned' }, 'original');
        expect(before('b')).toContain(some);
        expect(before('original')).toContain(t('visitorVersions.everybodyElse'));
        expect(before('a')).toContain(t('visitorVersions.onlyBeforeStart'));
        const kept = await lines({ state: 'kept', keptVersionId: 'b', endedAtMs: VISITOR_VERSIONS_NOW, startedAtMs: VISITOR_VERSIONS_NOW - 30 * 86_400_000 }, 'kept');
        expect(kept('b')).toContain(some);
        expect(kept('original')).toContain(t('visitorVersions.everybodyElse'));
    });

    it('counts an amount of the event that carries one, for as long as somebody chooses', async () => {
        const { sheet, needsLength, startIt } = await startWindow();
        await choose(sheet, 'visitor-start.goal', 'dropdown-option-order_placed');
        await countIt(sheet, t('visitorVersions.countAmount'));
        await needsLength();
        expect(sheet.getTextContent()).toContain(t('visitorVersions.lengthCantTell'));
        await choose(sheet, 'visitor-start.weeks', WEEKS_ROW);
        expect((await startIt()).counted?.plan.comparison.goal).toMatchObject({ kind: 'amount', direction: 'higher', step: { event: 'order_placed' }, valueProperty: 'value' });
        await act(async () => { modal.spies.hideAll(); });
    });

    it('says what is missing when every time counts, and starts once a length is chosen', async () => {
        const { sheet, needsLength, startIt } = await startWindow();
        await countIt(sheet, t('visitorVersions.countOften'));
        await needsLength();
        await choose(sheet, 'visitor-start.weeks', WEEKS_ROW);
        expect((await startIt()).counted?.plan.comparison.goal).toMatchObject({ kind: 'frequency' });
        await act(async () => { modal.spies.hideAll(); });
    });

    it('starts with other dates, whose result never comes before the last visitors had their time', async () => {
        const { sheet, ready, startIt } = await startWindow();
        await ready();
        await sheet.pressByTestIdAsync('visitor-start.length.open');
        await choose(sheet, 'visitor-start.weeks', 'dropdown-option-dates');
        const days = () => sheet.findAll((node) => typeof node.type === 'string' && /^dropdown-option-\d{13}$/.test(String(node.props.testID))).map((node) => Number(node.props.testID.slice('dropdown-option-'.length)));
        const openDays = async (trigger: string) => { await sheet.pressByTestIdAsync(trigger); await vi.waitFor(async () => { await act(async () => {}); expect(days().length).toBeGreaterThan(0); }); };
        await openDays('visitor-start.until');
        const until = days()[4]!;
        await pick(sheet, `dropdown-option-${until}`);
        await openDays('visitor-start.result');
        const firstResult = Math.min(...days().filter((day) => day > until));
        expect(Math.round((firstResult - until) / 86_400_000)).toBe(7);
        const input = await startIt();
        expect(input.newVisitorsUntilMs).toBe(until);
        expect(input.resultOnMs).toBeGreaterThanOrEqual(until + 7 * 86_400_000 - 3_600_000);
        await act(async () => { modal.spies.hideAll(); });
    });

    it.each(['off', 'collector', 'denied', 'unavailable'] as const)('says why a test cannot count here and starts nothing (%s)', async (status) => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const retry = vi.fn(), onTurnOnInsights = vi.fn();
        const words = { off: t('visitorVersions.tryUncountedBody'), collector: t('visitorVersions.tryElsewhere'),
            denied: t('visitorVersions.startNoRight', { environment: four.environmentName }), unavailable: t('visitorVersions.closeAway') }[status];
        await act(async () => { void openTestStart({ change, version: { ...four, test: null }, actions: { start }, counted: true, onTurnOnInsights,
            numbers: status === 'unavailable' ? { status, retry } : { status } }); });
        // The reason stands in the window's head, which the host draws.
        const { component: Sheet, props } = modal.spies.show.mock.lastCall![0];
        const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
        const body = await renderScreen(<Sheet {...props} onClose={() => {}} setChrome={setChrome} />);
        const chrome = setChrome.mock.lastCall?.[0];
        if (chrome?.kind !== 'card') throw new Error('Expected the start window');
        expect(`${chrome.title} ${chrome.subtitle}`).toContain(words);
        expect(body.getTextContent()).toContain(t('visitorVersions.startNothing'));
        const sheet = await renderScreen(<>{chrome.footer}</>);
        expect(sheet.findByTestId('visitor-start.start')).toBeNull();
        expect(sheet.findByTestId('visitor-start.insights') !== null).toBe(status === 'off');
        expect(sheet.findByTestId('visitor-start.retry') !== null).toBe(status === 'unavailable');
        if (status === 'unavailable') await sheet.pressByTestIdAsync('visitor-start.retry');
        if (status === 'off') await sheet.pressByTestIdAsync('visitor-start.insights');
        expect(retry).toHaveBeenCalledTimes(status === 'unavailable' ? 1 : 0);
        expect(onTurnOnInsights).toHaveBeenCalledTimes(status === 'off' ? 1 : 0);
        expect(start).not.toHaveBeenCalled();
        await act(async () => { modal.spies.hideAll(); });
    });

    it('asks for an event where none has arrived, and takes one that was added as the goal', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const onAddEvent = vi.fn();
        const nothing = { ...createVisitorStartNumbers(), events: [], limitChoices: [], loadTraffic: async () => null };
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        const open = (numbers: typeof nothing) => act(async () => { void openTestStart({ change, version: { ...four, test: null }, actions: { start }, counted: true, numbers, onAddEvent }); });
        await open(nothing);
        expect(sheet.getTextContent()).toContain(t('visitorVersions.eventsEmptyTitle'));
        expect(sheet.getTextContent()).toContain(t('visitorVersions.goalFirst'));
        expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(true);
        await sheet.pressByTestIdAsync('visitor-versions.note.noEvent.action');
        expect(onAddEvent).toHaveBeenCalledOnce();

        await open({ ...nothing, announced: [{ name: 'field_pressed', title: 'Pressed the field', meaning: null, perWeek: 0, conditions: [] }] } as typeof nothing);
        expect(sheet.getTextContent()).toContain('Pressed the field');
        expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(true);
        await sheet.pressByTestIdAsync('visitor-start.toLength');
        await choose(sheet, 'visitor-start.weeks', WEEKS_ROW);
        await vi.waitFor(async () => { await act(async () => {}); expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(false); });
        await sheet.pressByTestIdAsync('visitor-start.start');
        expect(start.mock.calls[0]![0].counted?.plan.comparison.goal.step).toEqual({ event: 'field_pressed' });
        await act(async () => { modal.spies.hideAll(); });
    });

    it('starts with the shares that were chosen before the window opened', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const draft = createVisitorVersion({ test: null });
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        const [original, changed] = draft.choices;
        const shares = [{ versionId: original!.id, percent: 80 }, { versionId: changed!.id, percent: 20 }];
        await act(async () => { void openTestStart({ change, version: draft, actions: { start }, counted: true, shares,
            numbers: { ...createVisitorStartNumbers(), loadTraffic: async () => ({ visitorsPerWeek: 7400, goalRate: 3, keepsDays: 180 }) } }); });
        await sheet.pressByTestIdAsync('visitor-start.start');
        expect(start.mock.calls[0]![0].shares).toEqual(shares);
    });

    it('keeps the settled round’s baseline when the person stays with today’s version', async () => {
        const keep = vi.fn<DeploymentVersionActions['keep']>(async () => ({ status: 'done' }));
        const reading = createVisitorReading('too-close', ['b', 'original', 'a', 'c']);
        const screen = await renderScreen(<DeploymentTestView change={change} version={over}
            actions={{ ...createVisitorVersionActions(), keep }} counted reading={reading}
            nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
        await screen.pressByTestIdAsync('visitor-test.stay');
        expect(keep).toHaveBeenCalledWith(expect.objectContaining({ versionId: 'b' }));
    });

    it('starts without a version that was taken out, with both dates', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const pageEvents = [{ versionId: 'original', ruleId: 'original', name: 'enrolled',
            meaning: 'Finished enrollment', address: 'https://docs.example.com/join', pathIndex: 0 }];
        const links = { session: { id: 'made-here', title: 'Shorter delivery' } };
        const draft = { ...four, pageEvents, links, test: createVisitorTest('draft', four.choices) };
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        await act(async () => { void openTestStart({ change, version: draft, actions: { start }, counted: true, numbers: createVisitorStartNumbers() }); });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
        await sheet.pressByTestIdAsync('visitor-start.who.open');
        await sheet.pressByTestIdAsync('visitor-start.in.c');
        await sheet.pressByTestIdAsync('visitor-start.start');
        const [input] = start.mock.calls[0]!;
        expect(input.shares).toEqual([{ versionId: 'original', percent: 34 }, { versionId: 'a', percent: 33 }, { versionId: 'b', percent: 33 }]);
        expect(input.resultOnMs! - input.newVisitorsUntilMs!).toBe(7 * 86_400_000);
        expect(input.counted).toMatchObject({
            kind: 'hosted', plan: { decision: 'manual', comparison: { versions: [
                { version: 'original', share: 3400 }, { version: 'a', share: 3300 }, { version: 'b', share: 3300 },
            ] } }, privateDraft: { pageEvents, links },
        });
        expect(input).not.toHaveProperty('plan');
    });

    it('sends the Home exactly what its Action takes, with the rule somebody picked', async () => {
        const draft = createVisitorVersion({ audience: { us: false, people: [], groups: [{ id: 'trade', name: 'Trade customers' }], share: 10 }, test: null });
        const { createDeploymentVersionActions } = await import('./deploymentVersionActionDispatch');
        const actions = createDeploymentVersionActions({ scope: { serverId: 'home', accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }, 'project');
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        // Only a test somebody chose not to count goes without its goal.
        const start = vi.fn(actions.start).mockResolvedValueOnce(await settleDeploymentVersionActionResult(
            { ok: false, error: 'counted_filter_requires_plaintext', errorCode: 'counted_filter_requires_plaintext' }, async () => {}));
        await act(async () => { void openTestStart({ change, version: draft, actions: { start }, counted: true, numbers: createVisitorStartNumbers() }); });
        expect(sheet.getTextContent()).toContain('50 of 100');
        await choose(sheet, 'visitor-start.rule', 'visitor-start.rule.group');
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(sheet.findByTestId('visitor-start.rule')?.props.accessibilityLabel).toMatch(/Trade customers$/);
        });
        expect(sheet.getTextContent()).toContain(`Trade customers, ${t('visitorVersions.spreadEven')}`);
        const startPlan = () => sheet.tree.findAllByType(TestStartPlan)[0]!.props as React.ComponentProps<typeof TestStartPlan>;
        await act(async () => { const { plan, onChange } = startPlan(); onChange({ ...plan, weeks: 2, goal: { ...plan.goal, condition: { key: 'tier', value: 'priority', title: 'Priority tier' } } }); });
        await vi.waitFor(async () => { await act(async () => {}); expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(false); });
        await sheet.pressByTestIdAsync('visitor-start.start');
        expect(home.execute).not.toHaveBeenCalled();
        await sheet.pressByTestIdAsync('visitor-start.filter.byHand');
        await sheet.pressByTestIdAsync('visitor-start.start');
        const [id, input] = home.execute.mock.calls[0]!;
        expect(id).toBe('deployment.version.start');
        expect(DeploymentVersionStartInputV1Schema.parse(input)).toEqual({ serverId: 'home', environmentId: 'env-production', key: 'basket-button', expectedRevision: 1, ruleId: 'group',
            shares: [{ versionId: 'original', percent: 50 }, { versionId: 'a', percent: 50 }], newVisitorsUntilMs: expect.any(Number), resultOnMs: expect.any(Number) });
    });

    it.each(['now', 'later'] as const)('sends the chosen visitor scope and start (%s) to the Home, including by hand', async when => {
        const { serverId: serverIdentityId, environmentId, shares } = scopedVisitorStartInput;
        const accountId = 'owner';
        const projectSourceId = 'project';
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const { serverId } = await addSealingAccountHomeForTests(homes, {
            name: 'Scope Home', serverUrl: 'https://scope-start.test', serverIdentityId, accountId,
            credentials: { token, secret: encodeBase64(new Uint8Array(32).fill(11), 'base64url') },
        });
        homes.answer(serverId, `/v1/deployments/environments/${environmentId}`, { body: { ok: true, targetLinks: [],
            environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, projectSourceId,
                owner: { kind: 'account', accountId } }) } });
        const accountLifetime = { isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        home.execute.mockImplementationOnce(async () => ({ ok: true, result: { ok: true, canManage: true,
            source: { id: 'project', revision: 1, name: 'Trade checkout', owner: { kind: 'account', accountId: 'owner' },
                audience: [], createdByAccountId: 'owner' } } }))
            .mockImplementationOnce(async () => ({ ok: false, error: 'counted_filter_requires_plaintext', errorCode: 'counted_filter_requires_plaintext' }));
        const { createDeploymentVersionActions } = await import('./deploymentVersionActionDispatch');
        const dispatched = createDeploymentVersionActions({ ...accountLifetime, scope: { serverId: serverIdentityId, accountId } }, projectSourceId);
        const actions = { start: vi.fn(dispatched.start) };
        const filter = { key: 'tier', value: 'priority', title: 'Priority tier' };
        const fixture = createVisitorStartNumbers();
        const numbers = { ...fixture, limitChoices: [], estimate: estimateTest,
            events: fixture.events.slice(0, 1).map(event => ({ ...event, conditions: [filter] })),
            loadTraffic: async () => ({ visitorsPerWeek: 7400, goalRate: 3, keepsDays: 180 }),
        };
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        const day = new Date(scopedVisitorStartNow);
        day.setHours(0, 0, 0, 0);
        day.setDate(day.getDate() + 1);
        const startsAtMs = day.getTime();
        const delay = startsAtMs - scopedVisitorStartNow;
        const expected = when === 'later' ? { ...scopedVisitorStartInput, startsAtMs,
            newVisitorsUntilMs: scopedVisitorStartInput.newVisitorsUntilMs + delay,
            resultOnMs: scopedVisitorStartInput.resultOnMs + delay,
        } : scopedVisitorStartInput;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(scopedVisitorStartNow);
        try {
            await act(async () => { void openTestStart({ change, version: createVisitorVersion(), actions, counted: true, numbers, shares }); });
            clock.mockRestore();
            await sheet.pressByTestIdAsync('visitor-start.who.open');
            await choose(sheet, 'visitor-start.part', 'dropdown-option-10');
            await choose(sheet, 'visitor-start.group', 'dropdown-option-trade');
            await sheet.pressByTestIdAsync('visitor-start.length.open');
            await choose(sheet, 'visitor-start.weeks', 'dropdown-option-2');
            if (when === 'later') await choose(sheet, 'visitor-start.when', `dropdown-option-${startsAtMs}`);
            // A filtered test can be retried by hand if the Home refuses to count it.
            await choose(sheet, 'visitor-start.condition', 'dropdown-option-tier_priority');
            await vi.waitFor(() => expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(false));
            await sheet.pressByTestIdAsync('visitor-start.start');
            const started = await actions.start.mock.results[0]?.value;
            const counted = home.execute.mock.calls.find(([id]) => id === 'deployment.version.start')?.[1];
            expect(started, JSON.stringify(started)).toMatchObject({ status: 'refused', reason: 'countedFilterRequiresPlaintext' });
            expect(counted).toMatchObject(expected);
            if (when === 'now') expect(counted).not.toHaveProperty('startsAtMs');
            const admitted = DeploymentVersionStartInputV1Schema.parse(counted).counted;
            if (admitted?.kind !== 'hosted') throw new Error('Expected a test the Home counts');
            expect(admitted.comparison.versions.map(row => row.needed)).toEqual([null, null]);
            await vi.waitFor(() => expect(sheet.findByTestId('visitor-start.filter.byHand')).not.toBeNull());
            await sheet.pressByTestIdAsync('visitor-start.filter.byHand');
            await vi.waitFor(() => expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(false));
            // The line about who takes part is gone here, so a sentence says it.
            expect(sheet.getTextContent()).toContain(t('visitorVersions.takePartGroupOfHundred', { group: 'Trade customers', count: 10 }));
            await sheet.pressByTestIdAsync('visitor-start.start');
            expect(home.execute.mock.lastCall?.slice(0, 2)).toEqual(['deployment.version.start', expected]);
        } finally {
            clock.mockRestore();
            await homes.reset();
            home.execute.mockReset();
            home.execute.mockImplementation(async () => ({ ok: true, result: { environmentId: 'env-production', key: 'basket-button', revision: 2 } }));
            await sheet.unmount();
        }
    });

    it.each([
        { control: 'keep.c', action: DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, target: 'c' },
        { control: 'stay', action: DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, target: 'b' },
        { control: 'stop', action: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, target: null },
    ] as const)('offers $control while the counted close is pending after the result date', async ({ control, action, target }) => {
        const dates = createVisitorTestDates(true);
        const shares = [{ versionId: 'b', percent: 60 }, { versionId: 'c', percent: 40 }];
        const test = { ...four.test!, ...dates, shares, countedClosePending: true as const,
            countedCloseRefusal: 'hosted_analytics_writes_pending' as const };
        const serving: DeploymentVersionView['serving'] = { ...four.serving,
            rules: [{ id: 'existing', versionId: 'b', kind: 'everyone', off: false }],
            test: { id: test.id, ruleId: 'existing', round: 1, allocationRevision: 3, state: 'running',
                startedAtMs: dates.startedAtMs!, newVisitorsUntilMs: dates.newVisitorsUntilMs, resultOnMs: dates.resultOnMs,
                endedAtMs: null, keptVersionId: null, shares },
        };
        const version = versionNow({ ...four, revision: 3, serving, test }, VISITOR_VERSIONS_NOW);
        const { createDeploymentVersionActions } = await import('./deploymentVersionActionDispatch');
        const actions = createDeploymentVersionActions({ scope: { serverId: 'home', accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }, 'project');
        const screen = await renderScreen(<DeploymentTestView change={change} version={version} actions={actions}
            counted nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
        expect(screen.findByTestId('visitor-test.keep.c')).not.toBeNull();
        expect(screen.findByTestId('visitor-test.keep.b')).toBeNull();
        if (control === 'stop') modal.spies.confirm.mockResolvedValueOnce(true);
        home.execute.mockResolvedValueOnce({ ok: true, result: { environmentId: version.environmentId, key: version.key, revision: version.revision + 1 } });
        if (control === 'stop') await choose(screen, 'visitor-test.menu.trigger', 'visitor-test.stop');
        else await screen.pressByTestIdAsync(`visitor-test.${control}`);
        const [id, input] = home.execute.mock.calls.at(-1)!;
        expect(id).toBe(action);
        const expected = { serverId: 'home', environmentId: version.environmentId, key: version.key, expectedRevision: version.revision };
        if (target === null) expect(DeploymentVersionStopInputV1Schema.parse(input)).toEqual(expected);
        else expect(DeploymentVersionKeepInputV1Schema.parse(input)).toEqual({ ...expected, versionId: target });
    });

    it.each(['prepareWithoutFilter', 'prepareByHand'] as const)('requires an explicit %s recovery and a second Start after the filter is refused', async (recover) => {
        const failure = { ok: false as const, error: 'counted_filter_requires_plaintext', errorCode: 'counted_filter_requires_plaintext' };
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        start.mockImplementationOnce(async () => settleDeploymentVersionActionResult(failure, async () => {}));
        const filter = { key: 'tier', value: 'priority', title: 'Priority tier' };
        const fixture = createVisitorStartNumbers();
        const numbers = { ...fixture, events: fixture.events.map(event => ({ ...event, conditions: [filter] })) };
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        try {
            await act(async () => { void openTestStart({ change, version: { ...four, test: null }, actions: { start }, counted: true, numbers }); });
            const startPlan = () => sheet.tree.findAllByType(TestStartPlan)[0]!.props as React.ComponentProps<typeof TestStartPlan>;
            await act(async () => { const { plan, onChange } = startPlan(); onChange({ ...plan, weeks: 2 }); });
            await choose(sheet, 'visitor-start.condition', 'dropdown-option-tier_priority');
            const pressStart = async () => {
                await vi.waitFor(() => expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(false));
                await sheet.pressByTestIdAsync('visitor-start.start');
            };
            await pressStart();
            expect(start).toHaveBeenCalledTimes(1);
            expect(start.mock.calls[0]?.[0].counted?.plan.comparison.goal.step).toMatchObject({ propertyFilter: { key: filter.key, value: filter.value } });
            await vi.waitFor(() => expect(startPlan().filterRecovery?.refusal.failure).toEqual(failure));
            expect(sheet.findByTestId('visitor-start.start')?.props.disabled).toBe(true);
            await act(async () => { startPlan().filterRecovery?.[recover](); });
            expect(start).toHaveBeenCalledTimes(1);
            await pressStart();
            expect(start).toHaveBeenCalledTimes(2);
            const second = start.mock.calls[1]![0];
            expect(second.newVisitorsUntilMs).toBe(start.mock.calls[0]![0].newVisitorsUntilMs);
            expect(second.resultOnMs).toBe(start.mock.calls[0]![0].resultOnMs);
            if (recover === 'prepareByHand') expect(second.counted).toBeUndefined();
            else expect(second.counted?.plan.comparison.goal.step).toEqual({ event: start.mock.calls[0]![0].counted?.plan.comparison.goal.step?.event });
        } finally {
            await sheet.unmount();
        }
    });

    it('offers the same stop and keep controls after the counted close becomes unavailable', async () => {
        const stop = vi.fn<DeploymentVersionActions['stop']>(async () => ({ status: 'done' }));
        const keep = vi.fn<DeploymentVersionActions['keep']>(async () => ({ status: 'done' }));
        const props = { change, actions: { ...createVisitorVersionActions(), stop, keep }, counted: true, nowMs: VISITOR_VERSIONS_NOW, onBack: () => {}, onStart: () => {}, onTurnOnInsights: () => {}, onOpenApproval: () => {} };
        const before = await renderScreen(<DeploymentTestView {...props} version={{ ...running, test: { ...running.test!, countedCloseUnavailable: true } }} />);
        expect(before.getTextContent()).toContain('Nobody is counting this test any more.');
        modal.spies.confirm.mockResolvedValueOnce(true);
        await choose(before, 'visitor-test.menu.trigger', 'visitor-test.stop');
        await vi.waitFor(() => expect(stop).toHaveBeenCalled());
        expect(stop).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: running.revision }));
        await before.unmount();
        const shares = [{ versionId: 'c', percent: 40 }, { versionId: 'b', percent: 60 }];
        const serving: DeploymentVersionView['serving'] = { ...over.serving,
            rules: [{ id: 'existing', versionId: 'b', kind: 'everyone', off: false }],
            test: { id: over.test!.id, ruleId: 'existing', round: 1, allocationRevision: 1,
                startedAtMs: over.test!.startedAtMs!, newVisitorsUntilMs: over.test!.newVisitorsUntilMs, resultOnMs: over.test!.resultOnMs,
                state: 'running', endedAtMs: null, keptVersionId: null, shares },
        };
        const after = await renderScreen(<DeploymentTestView {...props} version={{ ...over, serving, test: { ...over.test!, shares, countedCloseUnavailable: true } }} />);
        await after.pressByTestIdAsync('visitor-test.keep.c');
        expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: 'c' }));
        await after.pressByTestIdAsync('visitor-test.stay');
        expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: 'b' }));
    });

    it('takes a kept version back for everybody', async () => {
        const turnOff = vi.fn<DeploymentVersionActions['turnOff']>(async () => ({ status: 'done' }));
        const kept: DeploymentVersionView = { ...four, test: { ...four.test!, state: 'kept', keptVersionId: 'b', endedAtMs: VISITOR_VERSIONS_NOW } };
        const screen = await show(kept, 'one-winner', { turnOff });
        await screen.pressByTestIdAsync('visitor-test.back-to-original');
        expect(turnOff).toHaveBeenCalledWith({ environmentId: 'env-production', key: 'signup-page', expectedRevision: 1 });
        await screen.unmount();
        const back = await show({ ...kept, off: true }, 'one-winner', { turnOff });
        expect(back.findByTestId('visitor-test.back-to-original')).toBeNull();
        expect(back.getTextContent()).toContain(t('visitorVersions.stayedTitle'));
    });

    it('says nothing about limits that were never compared', async () => {
        const reading = createVisitorReading('collecting');
        const props = { change, version: running, actions: createVisitorVersionActions(), counted: true, nowMs: VISITOR_VERSIONS_NOW, onBack: () => {}, onStart: () => {}, onTurnOnInsights: () => {}, onOpenApproval: () => {} };
        const compared = await renderScreen(<DeploymentTestView {...props} reading={reading} />);
        expect(compared.findByTestId('visitor-versions.note.limits')).not.toBeNull();
        await compared.unmount();
        const comparison = { ...reading.comparison, limits: reading.comparison.limits.map((limit) => ({ ...limit, contrasts: [] })) };
        const screen = await renderScreen(<DeploymentTestView {...props} reading={{ ...reading, comparison }} />);
        expect(screen.findByTestId('visitor-versions.note.limits')).toBeNull();
    });

    it.each([
        { found: 'one-winner', keptVersionId: 'b', more: true }, { found: 'one-winner', keptVersionId: 'a', more: false },
        { found: 'too-close', keptVersionId: 'b', more: false }, { found: 'too-few', keptVersionId: 'b', more: false },
        { found: 'limit-exceeded', keptVersionId: 'b', more: false }, { found: 'uneven', keptVersionId: 'b', more: false },
    ] as const)('promises more a week for $keptVersionId after $found: $more', async ({ found, keptVersionId, more }) => {
        const screen = await show({ ...four, test: { ...over.test!, state: 'kept', keptVersionId } }, found);
        const words = screen.getTextContent();
        expect(words.includes('if it stays like in the test')).toBe(more);
        if (!more && found !== 'one-winner') expect(words).toContain(testAnswer(createVisitorReading(found), four.choices, String)!.description);
    });

    it.each(['manual', 'automatic'] as const)('says what happens after the last day when the decision is %s', async (decision) => {
        const { comparison: _comparison, ...reading } = createVisitorReading('collecting');
        const screen = await show({ ...running, testReading: { decision, comparison: OPERANDS, ...reading } }, 'collecting');
        const words = screen.getTextContent();
        expect(words.includes('if no version is clearly better')).toBe(decision === 'automatic');
        expect(words.includes('unless you keep a version')).toBe(decision === 'manual');
    });

    it('promises counts after a stop only when they are there', async () => {
        const { newVisitorsUntilMs } = createVisitorTestDates(false);
        const stopped: DeploymentVersionView = { ...running, test: { ...running.test!, state: 'stopped', endedAtMs: newVisitorsUntilMs! - 86_400_000 } };
        const kept = await show(stopped, 'stopped');
        expect(kept.findByTestId('visitor-test.numbers')).not.toBeNull();
        const words = t('visitorVersions.stoppedAfter', { ...testDaysRun(stopped.test!)!, version: t('visitorVersions.backToday') });
        expect(kept.getTextContent()).toContain(words);
        // Nothing was compared, so no version is said to be close, and its steps are done.
        expect(kept.getTextContent()).not.toContain(t('visitorVersions.resClose'));
        expect(kept.findByTestId('visitor-test.steps')).not.toBeNull();
        const none = await renderScreen(<DeploymentTestView change={change} version={stopped} actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW}
            onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
        expect(none.getTextContent()).not.toContain(words);
        expect(none.getTextContent()).toContain(t('visitorVersions.stoppedTitle'));
    });

    it('shows the shares on the first day of a test, and no numbers of the first few people', async () => {
        const today: DeploymentVersionView = { ...running, test: { ...running.test!, startedAtMs: VISITOR_VERSIONS_NOW - 3_600_000 } };
        const first = await show(today, 'collecting');
        expect(first.getTextContent()).toContain(t('visitorVersions.share', { percent: '25%' }));
        expect(first.getTextContent()).toContain(t('visitorVersions.checksLimits', { limits: 'Orders' }));
        expect(first.getTextContent()).not.toContain(t('visitorVersions.withinLimits', { limits: 'Orders' }));
        await first.unmount();
        const later = await show(running, 'collecting');
        expect(later.getTextContent()).not.toContain(t('visitorVersions.share', { percent: '25%' }));
        expect(later.getTextContent()).toContain(t('visitorVersions.withinLimits', { limits: 'Orders' }));
    });

    it('says that whoever has a version keeps it until the whole experiment ends', async () => {
        const endsAtMs = VISITOR_VERSIONS_NOW + 5 * 86_400_000;
        const keeps = t('visitorVersions.overKeepsVersions', { end: testDayWords(endsAtMs), version: t('visitorVersions.backToday') });
        const between = await show({ ...over, test: { ...over.test!, endsAtMs } }, 'one-winner');
        expect(between.getTextContent()).toContain(keeps);
        expect(between.getTextContent()).not.toContain(t('visitorVersions.overUntilYouChoose', { version: t('visitorVersions.backToday') }));
        await between.unmount();
        // With nobody to ask, the end alone counts.
        const reader = await renderScreen(<DeploymentTestView change={change} version={{ ...over, test: { ...over.test!, endsAtMs } }} actions={createVisitorVersionActions()} counted readOnly reading={createVisitorReading('one-winner')}
            nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);
        expect(reader.getTextContent()).toContain(t('visitorVersions.overKeepsToEnd', { end: testDayWords(endsAtMs), version: t('visitorVersions.backToday') }));
        await reader.unmount();
        // While it runs, the end stands under its days, apart from the result.
        const end = running.test!.resultOnMs! + 14 * 86_400_000, whole = t('visitorVersions.wholeEnds', { end: testDayWords(end) });
        const round = await show({ ...running, test: { ...running.test!, endsAtMs: end } }, 'collecting');
        expect(round.findByTestId('visitor-test.days')?.props.accessibilityLabel).toContain(whole);
        expect(round.getTextContent()).toContain(whole);
        await round.unmount();
        const ended = await show({ ...over, test: { ...over.test!, endsAtMs: VISITOR_VERSIONS_NOW - 1 } }, 'one-winner');
        expect(ended.getTextContent()).toContain(t('visitorVersions.overUntilYouChoose', { version: t('visitorVersions.backToday') }));
    });

    describe.each([
        { before: 'the original', versionId: 'original', kept: false, later: 'backOriginal', today: 'backToday', everybody: 'original' },
        { before: 'a version somebody kept', versionId: 'b', kept: true, later: 'backKept', today: 'backToday', everybody: 'b' },
        { before: 'a published version nobody kept', versionId: 'b', kept: false, later: 'backOriginal', today: 'backOriginal', everybody: 'original' },
    ] as const)('after $before', ({ versionId, kept, later, today, everybody }) => {
        const back = { version: t(`visitorVersions.${later}`) }, now = { version: t(`visitorVersions.${today}`) };
        const at = (version: DeploymentVersionView): DeploymentVersionView => {
            const { id, shares, startedAtMs, newVisitorsUntilMs, resultOnMs, endedAtMs, state } = version.test!;
            return { ...version, serving: { ...version.serving,
                rules: [{ id: 'everyone', kind: 'everyone', versionId, off: state === 'stopped' && !kept && versionId !== 'original' }],
                test: { id, ruleId: 'everyone', shares: [...shares], allocationRevision: 1, round: 1, startedAtMs: startedAtMs ?? 1, newVisitorsUntilMs, resultOnMs, endedAtMs, keptVersionId: null,
                    state: state === 'stopped' ? 'stopped' : state === 'decide' ? 'finished' : 'running', ...(kept ? { fallbackVersionId: versionId } : {}) } } };
        };
        const page = (version: DeploymentVersionView, actions: Partial<DeploymentVersionActions> = {}) => renderScreen(<DeploymentTestView change={change} version={versionNow(at(version), VISITOR_VERSIONS_NOW)}
            actions={{ ...createVisitorVersionActions(), ...actions }} counted={false} nowMs={VISITOR_VERSIONS_NOW} onBack={() => {}} onStart={() => {}} onTurnOnInsights={() => {}} onOpenApproval={() => {}} />);

        it('names what new visitors get after the last day, and what Stop brings back', async () => {
            const screen = await page(running);
            expect(screen.getTextContent()).toContain(t('visitorVersions.afterLastDay', { last: testDayWords(running.test!.newVisitorsUntilMs!), ...back }));
            expect(screen.getTextContent()).toContain(back.version);
            modal.spies.confirm.mockResolvedValueOnce(false);
            await choose(screen, 'visitor-test.menu.trigger', 'visitor-test.stop');
            await vi.waitFor(() => expect(modal.spies.confirm).toHaveBeenLastCalledWith(t('visitorVersions.stopTitle'), t('visitorVersions.stopBody', now), expect.anything()));
            expect(modal.spies.confirm.mock.lastCall?.[1]).toContain(now.version);
            await screen.unmount();
            const last = VISITOR_VERSIONS_NOW - 3_600_000, result = VISITOR_VERSIONS_NOW + 5 * 86_400_000;
            const closing = await page({ ...running, test: { ...running.test!, newVisitorsUntilMs: last, resultOnMs: result } });
            expect(closing.getTextContent()).toContain(t('visitorVersions.lastVisitorsLine', { last: testDayWords(last), result: testDayWords(result), ...back }));
            expect(closing.getTextContent()).toContain(t('visitorVersions.newGetToday', now));
        });

        it('says before its first day when it starts, and offers only to stop it', async () => {
            const day = 86_400_000, startedAtMs = VISITOR_VERSIONS_NOW + 5 * day, last = startedAtMs + 14 * day, result = startedAtMs + 21 * day;
            const screen = await page({ ...running, test: { ...running.test!, startedAtMs, newVisitorsUntilMs: last, resultOnMs: result } });
            const words = screen.getTextContent();
            expect(words).toContain([t('visitorVersions.startsOn', { day: testDayWords(startedAtMs) }), t('visitorVersions.untilStart'),
                t('visitorVersions.runningUntil', { last: testDayWords(last), result: testDayWords(result) })].join(' '));
            expect(words).not.toContain(t('visitorVersions.justStarted'));
            expect(words).not.toContain(t('visitorVersions.firstVisitors'));
            expect(screen.findByTestId('visitor-test.start')).toBeNull();
            // Until then everybody has what they had, also a version nobody kept.
            for (const { id } of four.choices) expect(screen.findByTestId(`visitor-test.version.${id}`)?.props.accessibilityLabel.includes(t('visitorVersions.everybody'))).toBe(id === versionId);
            modal.spies.confirm.mockResolvedValueOnce(false);
            await choose(screen, 'visitor-test.menu.trigger', 'visitor-test.stop');
            await vi.waitFor(() => expect(modal.spies.confirm).toHaveBeenLastCalledWith(t('visitorVersions.stopTitle'), undefined, expect.anything()));
        });

        it('shows everybody on that version once the test is over', async () => {
            const keep = vi.fn<DeploymentVersionActions['keep']>(async () => ({ status: 'done' }));
            const stopped = await page({ ...running, test: { ...running.test!, state: 'stopped', endedAtMs: VISITOR_VERSIONS_NOW } });
            for (const { id } of four.choices) expect(stopped.findByTestId(`visitor-test.version.${id}`)?.props.accessibilityLabel.includes(t('visitorVersions.everybody'))).toBe(id === everybody);
            await stopped.unmount();
            const screen = await page(over, { keep });
            expect(screen.getTextContent()).toContain(t('visitorVersions.overUntilYouChoose', now));
            for (const { id } of four.choices) expect(screen.findByTestId(`visitor-test.version.${id}`)?.props.accessibilityLabel.includes(t('visitorVersions.everybody'))).toBe(id === everybody);
            // "Stay with today's version" keeps what people had before this test.
            await screen.pressByTestIdAsync('visitor-test.stay');
            expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId }));
        });

        it('says before the start what comes back', async () => {
            const { serving } = at(running);
            const before = kept ? { ...serving.test!, state: 'kept' as const, keptVersionId: versionId, fallbackVersionId: undefined } : null;
            const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
            const numbers = { ...createVisitorStartNumbers(), loadTraffic: async () => ({ visitorsPerWeek: 7400, goalRate: 3, keepsDays: 180 }) };
            await act(async () => { void openTestStart({ change, version: { ...four, test: null, serving: { ...serving, test: before } }, actions: createVisitorVersionActions(), counted: true, numbers }); });
            await sheet.pressByTestIdAsync('visitor-start.know.open');
            expect(sheet.getTextContent()).toContain(t('visitorVersions.knowEnd', now));
            expect(t('visitorVersions.knowEnd', now)).toContain(now.version);
            await sheet.pressByTestIdAsync('visitor-start.end.open');
            expect(sheet.getTextContent()).toContain(t('visitorVersions.youChooseBody', now));
        });
    });

    it('gives the least number of visitors when the shares are unequal', async () => {
        const shares = over.test!.shares.map((share, index) => ({ ...share, percent: index === 0 ? 70 : 10 }));
        const uneven = await show({ ...over, test: { ...over.test!, shares } }, 'too-close');
        expect(uneven.getTextContent()).toContain('from at least');
        await uneven.unmount();
        const even = await show(over, 'too-close');
        expect(even.getTextContent()).not.toContain('from at least');
    });

    it('says that the results kept a version, not that somebody chose it', async () => {
        const settled = { state: 'settled', choice: { kind: 'keep', versionId: 'b' }, comparison: SETTLED, measures: {} } as const;
        const kept: DeploymentVersionView = { ...four, test: { ...over.test!, state: 'kept', keptVersionId: 'b', reading: settled } };
        const screen = await show(kept, 'one-winner');
        expect(screen.getTextContent()).toContain(t('visitorVersions.clearlyBetter', { version: 'B' }));
        expect(screen.getTextContent()).not.toContain(t('visitorVersions.youChose', { version: 'B' }));
        await screen.unmount();
        const byHand = await show({ ...kept, test: { ...kept.test!, reading: { ...settled, choice: { kind: 'ask' } } } }, 'one-winner');
        expect(byHand.getTextContent()).toContain(t('visitorVersions.youChose', { version: 'B' }));
    });

    it('lets somebody keep a version without numbers, while it runs and after its result date', async () => {
        const keep = vi.fn<DeploymentVersionActions['keep']>(async () => ({ status: 'done' }));
        const props = { change, actions: { ...createVisitorVersionActions(), keep }, counted: false, nowMs: VISITOR_VERSIONS_NOW, onBack: () => {}, onStart: () => {}, onTurnOnInsights: () => {}, onOpenApproval: () => {} };
        const past = await renderScreen(<DeploymentTestView {...props} version={over} />);
        expect(past.getTextContent()).toContain(t('visitorVersions.overUntilYouChoose', { version: t('visitorVersions.backToday') }));
        expect(past.findByTestId('visitor-test.menu.trigger')).toBeNull();
        await past.pressByTestIdAsync('visitor-test.keep.b');
        expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: 'b' }));
        await past.pressByTestIdAsync('visitor-test.stay');
        expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: 'original' }));
        await past.unmount();
        modal.spies.confirm.mockResolvedValueOnce(true);
        const now = await renderScreen(<DeploymentTestView {...props} version={running} />);
        await choose(now, 'visitor-test.menu.trigger', 'visitor-test.keep.a');
        await vi.waitFor(() => expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: 'a' })));
        modal.spies.confirm.mockResolvedValueOnce(true);
        await choose(now, 'visitor-test.menu.trigger', 'visitor-test.menu.stay');
        await vi.waitFor(() => expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: 'original' })));
        expect(modal.spies.confirm).toHaveBeenLastCalledWith(t('visitorVersions.stayNowTitle'), t('visitorVersions.stayNowBody'), expect.anything());
    });
});

describe('shares', () => {
    it.each([[[25, 25, 25, 25], 0, 90], [[97, 1, 1, 1], 1, 50], [[34, 33, 33], 2, 99], [[50, 50], 0, 1]] as const)('stays at 100 when one of %j is typed', (shares, at, value) => {
        const next = setShare(shares, at, value);
        expect(next.reduce((sum, share) => sum + share, 0)).toBe(100);
        expect(Math.min(...next)).toBeGreaterThanOrEqual(1);
    });
});

describe('other shares while a test runs', () => {
    const two: DeploymentVersionView = { ...running, test: { ...running.test!, shares: [{ versionId: 'original', percent: 50 }, { versionId: 'b', percent: 50 }] },
        testReading: { allocationRevision: 1, decision: 'manual', measures: {}, comparison: { ...OPERANDS, versions: OPERANDS.versions.map((entry) => ({ ...entry, needed: 2000 })) } } };
    const refused = (code: string): DeploymentVersionActions['start'] => async () => settleDeploymentVersionActionResult({ ok: false, error: code, errorCode: code }, async () => {});

    it('runs longer when the smallest part gets smaller, and as long as before without a planned size', () => {
        const DAY = 86_400_000, after = two.test!.resultOnMs! - two.test!.newVisitorsUntilMs!;
        const shares = [{ versionId: 'original', percent: 90 }, { versionId: 'b', percent: 10 }];
        // 4,000 visitors in four weeks; a tenth needs 2.8 times as many.
        const start = two.test!.startedAtMs!;
        expect(planTestAnew(two, null, shares, start)).toMatchObject({ dates: { newVisitorsUntilMs: start + 12 * 7 * DAY, resultOnMs: start + 12 * 7 * DAY + after },
            counted: { comparison: { versions: [{ version: 'original', share: 9000, needed: 10_000 }, { version: 'b', share: 1000, needed: 1112 }] } } });
        expect(planTestAnew({ ...two, testReading: undefined }, null, shares, start)).toEqual({ dates: { newVisitorsUntilMs: start + 4 * 7 * DAY, resultOnMs: start + 4 * 7 * DAY + after }, tooLate: false, counted: null });
    });

    it('keeps the planned first day when the shares change before anyone enters', () => {
        const DAY = 86_400_000;
        const { startedAtMs, newVisitorsUntilMs, resultOnMs } = two.test!;
        const shares = [{ versionId: 'original', percent: 90 }, { versionId: 'b', percent: 10 }];
        expect(planTestAnew({ ...two, testReading: undefined }, null, shares, startedAtMs! - DAY).dates)
            .toEqual({ newVisitorsUntilMs, resultOnMs });
    });

    it('never moves the result past the end of the whole experiment, and says when no time is left', async () => {
        const DAY = 86_400_000, after = two.test!.resultOnMs! - two.test!.newVisitorsUntilMs!;
        const shares = [{ versionId: 'original', percent: 90 }, { versionId: 'b', percent: 10 }];
        const until = (endsAtMs: number) => ({ ...two, test: { ...two.test!, endsAtMs } });
        const start = two.test!.startedAtMs!;
        const outerEnd = start + 40 * DAY;
        expect(planTestAnew(until(outerEnd), null, shares, start).dates).toEqual({ newVisitorsUntilMs: outerEnd - after, resultOnMs: outerEnd });
        expect(planTestAnew(until(start + after), null, shares, start)).toMatchObject({ dates: null, tooLate: true });
        const endsAtMs = Date.now() + after - DAY;
        const screen = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        await act(async () => { openChangeShares({ change, version: until(endsAtMs), reading: null, actions: { start: async () => ({ status: 'done' }) }, onOpenApproval: () => {} }); });
        await screen.pressByTestIdAsync('visitor-shares.few');
        expect(screen.getTextContent()).toContain(t('visitorVersions.noTimeAnew', { end: testDayWords(endsAtMs) }));
        expect(screen.findByTestId('visitor-shares.save')!.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('visitor-shares.cancel');
    });

    it('says what happens to everybody so far before it starts anew, and nothing changed when the last visits still count', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(refused('hosted_analytics_writes_pending'));
        const screen = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        await act(async () => { openChangeShares({ change, version: two, reading: createVisitorReading('collecting', ['original', 'b']), actions: { start }, onOpenApproval: () => {} }); });
        const save = () => screen.findByTestId('visitor-shares.save')!;
        expect(save().props.disabled ?? save().props.accessibilityState?.disabled).toBe(true);
        await screen.pressByTestIdAsync('visitor-shares.few');
        expect(screen.getTextContent()).toContain(t('visitorVersions.anewTitle'));
        expect(screen.getTextContent()).toContain(t('visitorVersions.anewPeople', { people: '4,738' }));
        await screen.pressByTestIdAsync('visitor-shares.save');
        expect(start.mock.lastCall?.[0]).toMatchObject({ expectedRevision: two.revision, shares: [{ versionId: 'original', percent: 90 }, { versionId: 'b', percent: 10 }],
            counted: { plan: { comparison: { versions: [{ share: 9000 }, { share: 1000 }] } }, privateDraft: { title: change.title } } });
        expect(start.mock.lastCall![0].resultOnMs! - start.mock.lastCall![0].newVisitorsUntilMs!).toBe(two.test!.resultOnMs! - two.test!.newVisitorsUntilMs!);
        expect(screen.getTextContent()).toContain(t('visitorVersions.writesPending'));
        start.mockImplementation(refused('analytics_store_unavailable'));
        await screen.pressByTestIdAsync('visitor-shares.save');
        expect(screen.getTextContent()).toContain(t('visitorVersions.numbersAway'));
        start.mockResolvedValue({ status: 'done' });
        await screen.pressByTestIdAsync('visitor-shares.save');
        expect(screen.findByTestId('visitor-shares.save')).toBeNull();
    });

    it('keeps the days with other shares apart, only of this test', async () => {
        const round = (testId: string, at: number): NonNullable<DeploymentVersionView['countedRounds']>[number] => ({ state: 'settled', choice: { kind: 'record' }, measures: {}, interruptedPeriod: { fromMs: VISITOR_VERSIONS_NOW - 9 * 86_400_000, toMs: VISITOR_VERSIONS_NOW },
            comparison: { ...SETTLED, testId, round: at, versions: [{ version: 'original', assigned: 2100, displayed: 2100, couldntShow: 0, unreported: 0 }, { version: 'b', assigned: 2100, displayed: 2100, couldntShow: 0, unreported: 0 }] } });
        const screen = await show({ ...two, test: { ...two.test!, startedAtMs: VISITOR_VERSIONS_NOW }, countedRounds: [round(two.test!.id, 1), round('another-test', 1)] }, 'collecting');
        expect(screen.findAllByTestId('visitor-test.apart.1')).toHaveLength(1);
        expect(screen.getTextContent()).toContain(t('visitorVersions.roundApartBody', { people: '4,200' }));
        expect(screen.getTextContent()).toContain(t('visitorVersions.startedAnew'));
    });
});
