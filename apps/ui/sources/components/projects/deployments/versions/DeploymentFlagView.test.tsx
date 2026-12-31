// @vitest-environment jsdom
import * as React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChange, createVisitorVersion, createVisitorVersionActions, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentVersionActions, DeploymentVersionAudienceView } from './deploymentVersionViews';
import type { VersionVisitor } from './FlagWhy';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { t } = await import('@/text');
const { DeploymentFlagView } = await import('./DeploymentFlagView');
const { FlagPanel } = await import('./FlagPanel');
const { FlagWhy } = await import('./FlagWhy');
const { VersionPicture } = await import('./VersionPicture');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { SafeExpoImage } = await import('@/components/ui/media/SafeExpoImage');
const { StyleSheet } = await import('react-native');
const { createComingPictures, createVisitorSteps, createVisitorTest, UNSEEN_PAGES } = await import('@/dev/testkit/fixtures/visitorVersionsFixtures');
const { formatCalendarDate } = await import('@/utils/datetime/cachedIntlFormatters');

afterEach(() => { standardCleanup(); router.resetParams(); });

it('says who sees the flag now, and after a lost answer never that nothing has changed', async () => {
    const version = createVisitorVersion({ audience: { us: false, people: [], groups: [], share: 10 } });
    const failure = { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' } as const;
    const screen = await renderScreen(<DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW}
        actions={{ ...createVisitorVersionActions(), setAudience: async () => ({ status: 'answerLost', code: failure.errorCode, failure }) }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />);
    expect(screen.getTextContent(screen.findByTestId('visitor-flag.sentence')!)).toBe(t('visitorVersions.goesOn'));
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(screen.getTextContent(screen.findByTestId('visitor-versions.effect')!)).toBe(t('visitorVersions.answerLost'));
});

it('lets only us see it first, keeps us and the named at every share, and says who gets it before it counts', async () => {
    const given: Parameters<DeploymentVersionActions['setAudience']>[0][] = [];
    const page = (audience: DeploymentVersionAudienceView, revision: number, askedBy: ReturnType<typeof createVisitorVersion>['askedBy'] = []) => {
        const version = createVisitorVersion({ audience, revision, askedBy });
        return <DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW} onOpenPage={() => {}}
            actions={{ ...createVisitorVersionActions(), setAudience: async (input) => { given.push(input); return { status: 'done' }; } }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
    };
    const nobody = { us: false, people: [], groups: [], share: 0 }, trade = { id: 'trade', name: 'Trade customers' };
    const screen = await renderScreen(page(nobody, 1));
    const text = (id: string) => screen.getTextContent(screen.findByTestId(id)!);
    expect(text('visitor-flag.apply')).toBe(t('visitorVersions.giveUs'));
    expect(screen.findByTestId('visitor-flag.openPage')).toBeNull();
    for (const [askedBy, words] of [[[], 'visitorVersions.offLine'], [['website', 'server'], 'visitorVersions.offLine'], [['server'], 'visitorVersions.offLineServer']] as const) {
        await screen.update(page(nobody, 1, askedBy));
        expect(text('visitor-flag.sentence')).toBe(t(words));
    }
    await screen.pressByTestIdAsync('visitor-flag.place.us');
    expect(text('visitor-flag.sentence')).toBe(t('visitorVersions.pullUs'));
    await screen.pressByTestIdAsync('visitor-flag.apply');
    await screen.update(page({ ...nobody, us: true }, 2));
    expect(text('visitor-flag.sentence')).toBe(t('visitorVersions.lookFirst'));
    expect(screen.findByTestId('visitor-flag.openPage')).not.toBeNull();
    await screen.pressByTestIdAsync('visitor-flag.apply');
    await screen.update(page({ us: false, people: [], groups: [trade], share: 10 }, 3));
    await screen.pressByTestIdAsync('visitor-flag.place.us');
    expect(text('visitor-flag.sentence')).toBe(t('visitorVersions.pullUsChosen'));
    expect(text('visitor-flag.apply')).toBe(t('visitorVersions.giveUsAnd', { name: trade.name }));
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(given).toMatchObject([
        { audience: { ...nobody, us: true } },
        { steps: { percents: [10, 50, 100] }, rules: expect.arrayContaining([expect.objectContaining({ kind: 'share', percent: 10 })]) },
        { audience: { us: true, people: [], groups: [trade], share: 0 } },
    ]);
});

it('goes back to exactly what the Home kept from before the step, also in the history, and waits while a test decides', async () => {
    const given: Parameters<DeploymentVersionActions['setAudience']>[0][] = [];
    const some = { us: true, people: [], groups: [], share: 50 };
    const page = (version: ReturnType<typeof createVisitorVersion>) => <DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW}
        history={[
            { id: '3', atMs: VISITOR_VERSIONS_NOW, byName: 'Nora', kind: 'audience', stepKind: 'stepAdvanced', audience: some },
            { id: '2', atMs: VISITOR_VERSIONS_NOW, byName: 'Nora', kind: 'audience', stepKind: 'stepRestored', audience: { ...some, share: 30 } },
            { id: '1', atMs: VISITOR_VERSIONS_NOW, byName: 'Nora', kind: 'audience', stepKind: 'stepsEnded', audience: { ...some, share: 0 } },
        ]}
        actions={{ ...createVisitorVersionActions(), setAudience: async (input) => { given.push(input); return { status: 'done' }; } }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
    const at = createVisitorVersion({ audience: some }), versionId = at.choices[1]!.id;
    const screen = await renderScreen(page(createVisitorSteps(at, { kind: 'share', versionId, percent: 30 })));
    const text = (id: string) => screen.getTextContent(screen.findByTestId(id)!);
    // The line has no place for 30, so only this way leads there.
    expect(text('visitor-flag.back-to')).toBe(t('visitorVersions.backToShare', { count: 30 }));
    const history = text('visitor-flag.history');
    expect(history).toContain(t('visitorVersions.backToShare', { count: 30 }));
    expect(history).toContain(`${t('visitorVersions.onlyUs')} · ${t('visitorVersions.histStepsEnded')}`);
    await screen.pressByTestIdAsync('visitor-flag.back-to');
    expect(given).toHaveLength(1);
    expect(given[0]).not.toHaveProperty('steps');
    expect(given[0]!.rules).toEqual(at.serving.rules.map((rule) => rule.kind === 'share' ? { ...rule, percent: 30 } : rule));

    // The first step goes back to whoever saw it before; from nobody that is Turn off.
    await screen.update(page(createVisitorSteps({ ...at, revision: 2 }, { kind: 'off' })));
    expect(text('visitor-flag.back-to')).toBe(t('visitorVersions.backToUs'));
    await screen.update(page(createVisitorSteps(createVisitorVersion({ audience: { ...some, us: false }, revision: 3 }), { kind: 'off' })));
    expect(screen.findByTestId('visitor-flag.back-to')).toBeNull();
    expect(screen.findByTestId('visitor-flag.off')).not.toBeNull();

    await screen.update(page(createVisitorSteps(createVisitorVersion({ audience: some, revision: 4, test: createVisitorTest('running') }), { kind: 'share', versionId, percent: 10 })));
    expect(screen.findByTestId('visitor-flag.back-to')).toBeNull();
    expect(screen.findByTestId('visitor-flag.apply')).toBeNull();
    expect(screen.findByTestId('visitor-flag.line')).toBeNull();
    expect(screen.findByTestId('visitor-flag.test')).not.toBeNull();
    expect(screen.findByTestId('visitor-flag.off')).not.toBeNull();
});

it('shows us on the side we get, takes us out again, and offers the look as a visitor while only some get it', async () => {
    const given: DeploymentVersionAudienceView[] = [];
    const look = vi.fn();
    const page = (audience: DeploymentVersionAudienceView, revision: number) => {
        const version = createVisitorVersion({ audience, revision });
        return <DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW} onOpenPage={() => {}}
            us={{ people: [{ id: 'account-nora', name: 'Nora', avatarUrl: null }], more: null }} pageChange={{ entries: [], onLook: look }}
            actions={{ ...createVisitorVersionActions(), setAudience: async (input) => { if (input.audience) given.push(input.audience); return { status: 'done' }; } }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
    };
    const nobody = { us: false, people: [], groups: [], share: 0 };
    const screen = await renderScreen(page(nobody, 1));
    expect(screen.findByTestId('visitor-flag.us.today')).not.toBeNull();
    expect(screen.findByTestId('visitor-flag.look')).toBeNull();
    await screen.update(page({ ...nobody, us: true }, 2));
    expect(screen.findByTestId('visitor-flag.us.new')).not.toBeNull();
    await screen.pressByTestIdAsync('visitor-flag.look');
    await screen.update(page({ ...nobody, us: true, share: 10 }, 3));
    await screen.pressByTestIdAsync('visitor-flag.look');
    expect(look).toHaveBeenCalledTimes(2);
    await act(async () => screen.root.findByType(DropdownMenu).props.onSelect('us'));
    expect(given).toEqual([{ ...nobody, share: 10 }]);
    await screen.update(page({ ...nobody, us: true, share: 100 }, 4));
    expect(screen.findByTestId('visitor-flag.look')).toBeNull();
});

it('answers why only for somebody who is named, by ID or by group', async () => {
    const version = createVisitorVersion();
    const page = (visitor: VersionVisitor) => <FlagWhy version={version} groups={[{ id: 'wholesale', name: 'Wholesale buyers' }]} visitor={visitor} onVisitorChange={() => {}} status="ready" nowMs={VISITOR_VERSIONS_NOW} onRetry={() => {}}
        answer={{ versionId: version.choices[0]!.id, reason: 'everyone', groupName: null, ranAtMs: VISITOR_VERSIONS_NOW }} />;
    const screen = await renderScreen(page({ personId: '', groupIds: [], path: '/' }));
    expect(screen.findByTestId('visitor-why.answer')).toBeNull();
    await screen.update(page({ personId: '', groupIds: ['wholesale'], path: '/' }));
    expect(screen.findByTestId('visitor-why.answer')).not.toBeNull();
    await screen.update(page({ personId: null, groupIds: [], path: '/' }));
    expect(screen.findByTestId('visitor-why.answer')).not.toBeNull();
});

it('offers what is left to do: everybody, the same in Production, the old code, and the test that decides', async () => {
    const DAY = 86_400_000, everybody = { us: true, people: [], groups: [], share: 100 }, some = { ...everybody, share: 10 };
    const remove = vi.fn();
    const page = (environments: React.ComponentProps<typeof DeploymentFlagView>['change']['environments'], own: Partial<React.ComponentProps<typeof DeploymentFlagView>> = {}) =>
        <DeploymentFlagView change={createVisitorChange({ environments })} environmentId={environments[0]!.environmentId} nowMs={VISITOR_VERSIONS_NOW} onOpenPage={() => {}}
            actions={createVisitorVersionActions()} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} {...own} />;
    const text = (testID: string) => screen.getTextContent(screen.findByTestId(testID)!);
    // A page changed by hand goes from its first visitors straight to everybody.
    const screen = await renderScreen(page([createVisitorVersion({ audience: some })], { pageChange: { entries: [] } }));
    expect(text('visitor-flag.apply')).toBe(t('visitorVersions.giveEverybody'));
    expect(screen.findByTestId('visitor-flag.people')).not.toBeNull();

    // Another Environment's button brings Production up to it, unless a test decides there.
    const tried = createVisitorVersion({ environmentId: 'env-test', environmentName: 'Test', production: false, revision: 2, audience: { ...some, share: 50 } });
    await screen.update(page([tried, createVisitorVersion({ audience: some, revision: 2 })]));
    expect(screen.findByTestId('visitor-flag.copy')).not.toBeNull();
    expect(screen.findByTestId('visitor-flag.apply')).toBeNull();
    await screen.update(page([tried, createVisitorVersion({ audience: some, revision: 2, mayChange: false })]));
    expect(screen.findByTestId('visitor-flag.copy')).toBeNull();
    await screen.update(page([tried, createVisitorVersion({ audience: some, revision: 3, test: createVisitorTest('running') })]));
    expect(screen.findByTestId('visitor-flag.copy')).toBeNull();

    // Everybody has had it for long: only the old code is left. The day before that it can still be turned off here.
    const old = (days: number, revision: number) => page([createVisitorVersion({ audience: everybody, oneVersionId: 'a', revision, publishedAtMs: VISITOR_VERSIONS_NOW - days * DAY })], { onRemoveFromCode: remove });
    await screen.update(old(29, 4));
    expect(screen.findByTestId('visitor-flag.off')).not.toBeNull();
    expect(screen.findByTestId('visitor-flag.removeOld')).toBeNull();
    expect(screen.findByTestId('visitor-flag.people')).toBeNull();
    await screen.update(old(30, 5));
    expect(screen.findByTestId('visitor-flag.off')).toBeNull();
    expect(screen.findByTestId('visitor-flag.openPage')).toBeNull();
    expect(text('visitor-flag.sentence')).toContain(t('visitorVersions.oldOneInCode'));
    await screen.pressByTestIdAsync('visitor-flag.removeOld');
    expect(remove).toHaveBeenCalledOnce();

    // While a test runs: until when, the test itself, and Turn off.
    const resultOnMs = VISITOR_VERSIONS_NOW + 9 * DAY;
    await screen.update(page([createVisitorVersion({ audience: some, revision: 6, test: { ...createVisitorTest('running'), resultOnMs } })]));
    expect(text('visitor-flag.sentence')).toBe(t('visitorVersions.testDecidesUntil', { environment: 'Production', when: formatCalendarDate(new Date(resultOnMs), undefined, VISITOR_VERSIONS_NOW) }));
    expect(text('visitor-flag.off')).toBe(t('visitorVersions.turnOff'));
});

it('changes a number only here with − and +, and gives it out only with Save', async () => {
    const saved: unknown[] = [];
    const version = (number: number) => createVisitorVersion({ choices: [
        { id: 'original', original: true, name: null, sentence: null, value: { kind: 'number', number: 120 }, picture: null },
        { id: 'new', original: false, name: null, sentence: null, value: { kind: 'number', number }, picture: null },
    ], audience: { us: true, people: [], groups: [], share: 0 } });
    const page = (number: number) => <DeploymentFlagView change={createVisitorChange({ environments: [version(number)] })} environmentId="env-production" nowMs={VISITOR_VERSIONS_NOW}
        actions={{ ...createVisitorVersionActions(), save: async (input) => { saved.push(input.draft.choices.map((choice) => choice.value)); return { status: 'done' }; } }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
    const screen = await renderScreen(page(99));
    const shown = () => screen.getTextContent(screen.findByTestId('visitor-flag.number')!);
    await screen.pressByTestIdAsync('visitor-flag.number.more');
    expect(shown()).toBe('100');
    await screen.pressByTestIdAsync('visitor-flag.number.more');
    expect(shown()).toBe('110');
    expect(screen.findByTestId('visitor-flag.apply')).toBeNull();
    await screen.pressByTestIdAsync('visitor-flag.undo');
    expect(shown()).toBe('99');
    expect(screen.findByTestId('visitor-flag.apply')).not.toBeNull();
    await screen.pressByTestIdAsync('visitor-flag.number.less');
    expect(saved).toEqual([]);
    await screen.pressByTestIdAsync('visitor-flag.save');
    expect(saved).toEqual([[{ kind: 'number', number: 120 }, { kind: 'number', number: 98 }]]);
});

it('keeps the place of a page’s picture and every name while the picture comes, and leaves no place where none will', async () => {
    const coming = createComingPictures(UNSEEN_PAGES.slice(0, 2));
    const page = (choices: typeof UNSEEN_PAGES) => <DeploymentFlagView change={createVisitorChange({ environments: [createVisitorVersion({ choices, serving: undefined, audience: { us: true, people: [], groups: [], share: 0 } })] })} environmentId="env-production" nowMs={VISITOR_VERSIONS_NOW}
        actions={createVisitorVersionActions()} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
    const screen = await renderScreen(page(coming.choices));
    const picturePlace = (tile: ReactTestInstance) => {
        const child = tile.children[0];
        if (!child || typeof child === 'string') throw new Error('Expected the picture container');
        const { aspectRatio, height, maxHeight } = StyleSheet.flatten(child.props.style);
        return { aspectRatio, height, maxHeight };
    };
    const places = () => screen.tree.findAllByType(VersionPicture).map(picturePlace);
    const names = () => screen.tree.findAllByType(FlagPanel)[0]!.props.sides.map((side: { name: string }) => side.name);
    const before = { places: places(), names: names() };
    await act(async () => { coming.hand('original', { ok: true, pngBase64: 'dG9kYXk=', title: null }); });
    expect(screen.tree.findAllByType(SafeExpoImage).map((image) => image.props.source)).toEqual([{ uri: 'data:image/png;base64,dG9kYXk=' }]);
    await act(async () => { coming.hand('a', null); });
    expect({ places: places(), names: names() }).toEqual(before);
    standardCleanup();

    const unseen = await renderScreen(page(UNSEEN_PAGES.slice(0, 2)));
    expect(picturePlace(unseen.tree.findAllByType(VersionPicture)[0]!).aspectRatio).not.toBe(before.places[0]!.aspectRatio);
});
