// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DeploymentVersionKeepInputV1Schema, DeploymentVersionStartInputV1Schema, DeploymentVersionStopInputV1Schema } from '@happier-dev/protocol';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChanges, createVisitorReading, createVisitorStartNumbers, createVisitorTest, createVisitorTestDates, createVisitorVersion, createVisitorVersionActions, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import { setShare } from './ShareBoard';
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
const home = vi.hoisted(() => ({ execute: vi.fn(async (..._: unknown[]) => ({ ok: true, result: { environmentId: 'env-production', key: 'basket-button', revision: 2 } })) }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({ createFrontDoorActionExecute: () => home.execute, createFrontDoorUiActionExecutor: () => home.execute }));
vi.mock('../useDeploymentProject', () => ({ readDeploymentProjectOwner: () => ({ controller: null }) }));

const { t } = await import('@/text');
const { DeploymentDraftView } = await import('./DeploymentDraftView');
const { DeploymentTestView } = await import('./DeploymentTestView');
const { openTestStart } = await import('./openTestStart');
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

/** A menu shows its rows one frame after its button. */
async function choose(screen: Awaited<ReturnType<typeof renderScreen>>, trigger: string, row: string) {
    await screen.pressByTestIdAsync(trigger);
    await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(row)).not.toBeNull(); });
    await screen.pressByTestIdAsync(row);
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
    expect(latest.findByTestId('visitor-draft.title')?.props.value).toBe('Another person’s title');
    await act(async () => latest.changeTextByTestId('visitor-draft.title', 'My reviewed title'));
    await latest.pressByTestIdAsync('visitor-draft.save');
    expect(saved).toMatchObject({ revision: 4, title: 'My reviewed title' });
});

it('leads to the next step until somebody types, and then to saving the words', async () => {
    const opened = { key: 'signup-page', environmentId: 'env-production', environmentName: 'Production', production: true, revision: 1, changedAtMs: 1, title: 'First title', sentence: null, choices: [] };
    const open = vi.fn();
    const saveDraft = vi.fn<DeploymentVersionActions['saveDraft']>(async () => ({ status: 'done' }));
    const screen = await renderScreen(<DeploymentDraftView making={{ links: [], nextStep: { kind: 'pullRequestOpen', open } }} draft={opened} actions={{ saveDraft }} onBack={() => {}} onOpenApproval={() => {}} />);
    await screen.pressByTestIdAsync('visitor-next');
    expect(open).toHaveBeenCalledTimes(1);
    await act(async () => screen.changeTextByTestId('visitor-draft.title', 'Revised title'));
    expect(screen.findByTestId('visitor-next')).toBeNull();
    await screen.pressByTestIdAsync('visitor-draft.save');
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('visitor-next')).not.toBeNull();
});

it('keeps saved links when the person saves the draft words', async () => {
    const links = { session: { id: 'existing-session' } };
    const opened = {
        key: 'signup-page', environmentId: 'env-production', environmentName: 'Production', production: true,
        revision: 3, changedAtMs: 1, title: 'First title', sentence: null, choices: [], links,
    };
    const saveDraft = vi.fn<DeploymentVersionActions['saveDraft']>(async () => ({ status: 'done' }));
    const screen = await renderScreen(<DeploymentDraftView making={NOT_MADE} draft={opened} actions={{ saveDraft }} onBack={() => {}} onOpenApproval={() => {}} />);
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

    it('names the better version and keeps exactly that one', async () => {
        const keep = vi.fn<DeploymentVersionActions['keep']>(async () => ({ status: 'done' }));
        const screen = await show(over, 'one-winner', { keep });
        expect(screen.getTextContent()).toContain('B is better');
        await screen.pressByTestIdAsync('visitor-test.keep');
        expect(keep).toHaveBeenCalledWith({ environmentId: 'env-production', key: 'signup-page', expectedRevision: 1, versionId: 'b' });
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
        expect(screen.findByTestId('visitor-test.stop')).not.toBeNull();
        expect(screen.findByTestId('visitor-test.stay')).toBeNull();
        expect(screen.findByTestId('visitor-versions.note.trouble')).not.toBeNull();
    });

    it('starts without a version that was taken out, with both dates', async () => {
        const start = vi.fn<DeploymentVersionActions['start']>(async () => ({ status: 'done' }));
        const draft = { ...four, test: createVisitorTest('draft', four.choices) };
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        await act(async () => { void openTestStart({ change, version: draft, actions: { start }, counted: true, numbers: createVisitorStartNumbers() }); });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
        await sheet.pressByTestIdAsync('visitor-start.who.open');
        await sheet.pressByTestIdAsync('visitor-start.in.c');
        await sheet.pressByTestIdAsync('visitor-start.start');
        const [input] = start.mock.calls[0]!;
        expect(input.shares).toEqual([{ versionId: 'original', percent: 34 }, { versionId: 'a', percent: 33 }, { versionId: 'b', percent: 33 }]);
        expect(input.resultOnMs! - input.newVisitorsUntilMs!).toBe(7 * 86_400_000);
        expect(input).not.toHaveProperty('plan');
    });

    it('sends the Home exactly what its Action takes, with the rule somebody picked', async () => {
        const draft = createVisitorVersion({ audience: { us: false, people: [], groups: [{ id: 'trade', name: 'Trade customers' }], share: 10 }, test: null });
        const { createDeploymentVersionActions } = await import('./deploymentVersionActionDispatch');
        const actions = createDeploymentVersionActions({ scope: { serverId: 'home', accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }, 'project');
        const sheet = await renderScreen(<modal.module.ModalProvider><></></modal.module.ModalProvider>);
        await act(async () => { void openTestStart({ change, version: draft, actions, counted: false }); });
        expect(sheet.getTextContent()).toContain('55 of 100');
        await choose(sheet, 'visitor-start.rule', 'visitor-start.rule.group');
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(sheet.findByTestId('visitor-start.rule')?.props.accessibilityLabel).toMatch(/Trade customers$/);
        });
        await sheet.pressByTestIdAsync('visitor-start.start');
        const [id, input] = home.execute.mock.calls[0]!;
        expect(id).toBe('deployment.version.start');
        expect(DeploymentVersionStartInputV1Schema.parse(input)).toEqual({ serverId: 'home', environmentId: 'env-production', key: 'basket-button', expectedRevision: 1, ruleId: 'group',
            shares: [{ versionId: 'original', percent: 50 }, { versionId: 'a', percent: 50 }], newVisitorsUntilMs: null, resultOnMs: null });
    });

    it('lets somebody keep a version without numbers, while it runs and after its result date', async () => {
        const keep = vi.fn<DeploymentVersionActions['keep']>(async () => ({ status: 'done' }));
        const props = { change, actions: { ...createVisitorVersionActions(), keep }, counted: false, nowMs: VISITOR_VERSIONS_NOW, onBack: () => {}, onStart: () => {}, onTurnOnInsights: () => {}, onOpenApproval: () => {} };
        const past = await renderScreen(<DeploymentTestView {...props} version={over} />);
        expect(past.getTextContent()).toContain('Everybody gets today’s version until you choose.');
        expect(past.findByTestId('visitor-test.stop')).toBeNull();
        await past.pressByTestIdAsync('visitor-test.keep.b');
        expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: 'b' }));
        await past.pressByTestIdAsync('visitor-test.stay');
        expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ versionId: 'original' }));
        past.unmount();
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
