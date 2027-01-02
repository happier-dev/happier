// @vitest-environment jsdom
import * as React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChange, createVisitorVersion, createVisitorVersionActions, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentVersionActions, DeploymentVersionAudienceView, DeploymentVersionEffectResult } from './deploymentVersionViews';
import type { VersionVisitor } from './FlagWhy';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { t } = await import('@/text');
const { DeploymentFlagView } = await import('./DeploymentFlagView');
const { projectDeploymentVersionReadRow } = await import('./deploymentVersionReadRow');
const { Modal } = await import('@/modal');
const { FlagPanel } = await import('./FlagPanel');
const { FlagWhy } = await import('./FlagWhy');
const { FlagFaces } = await import('./FlagFaces');
const { VersionPicture } = await import('./VersionPicture');
const { PageHeaderMenu } = await import('@/components/ui/layout/PageHeaderEntityParts');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { SafeExpoImage } = await import('@/components/ui/media/SafeExpoImage');
const { StyleSheet } = await import('react-native');
const { createComingPictures, createGuardedSteps, createVisitorStartNumbers, createVisitorSteps, createVisitorTest, UNSEEN_PAGES } = await import('@/dev/testkit/fixtures/visitorVersionsFixtures');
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

it('never shows the ID an experiment gave a version: its name, or only that it is new', async () => {
    const made = '4b8652f7-5f6a-4d33-bd9e-660a82dbcfcc-1-1', before = '08711638-5979-4c53-8558-07a314d9b353-1-2';
    const servingOf = (second: string) => createVisitorVersion({ choices: [before, second].map((id, index) => ({ id, original: index === 0, name: null, sentence: null, value: { kind: 'branch' as const, name: id }, picture: null })),
        audience: { us: false, people: [], groups: [], share: 100 } }).serving;
    const said = async (names: readonly Readonly<{ id: string; name: string }>[], second = made) => {
        const serving = servingOf(second);
        const version = projectDeploymentVersionReadRow({ environmentId: 'env-production', environmentName: 'Production', production: true, key: 'signup', revision: 1, changedAtMs: 1, mayChange: true,
            serving, content: null, lastAskedOnDay: null }, serving, { title: null, sentence: null, choices: names.map((choice) => ({ ...choice, sentence: null })) }).environment;
        const screen = await renderScreen(<DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW}
            actions={createVisitorVersionActions()} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />);
        const pictures = screen.tree.findAllByType(VersionPicture);
        for (const node of pictures.flatMap((picture) => picture.findAll((candidate) => typeof candidate.props.onLayout === 'function'))) await act(async () => { node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 96 } } }); });
        const words = [pictures.map((picture) => screen.getTextContent(picture)), screen.getTextContent()] as const;
        standardCleanup();
        return words;
    };
    const [unnamed, page] = await said([]);
    expect(unnamed).toEqual([t('visitorVersions.original'), t('visitorVersions.newOne')]);
    expect(page).not.toContain(made);
    expect(page).not.toContain(before);
    expect((await said([{ id: made, name: 'One field' }]))[0]).toEqual([t('visitorVersions.original'), 'One field']);
    // Somebody called the code like the version: that says something.
    expect((await said([], 'calm-signup'))[0]).toEqual([t('visitorVersions.original'), 'calm-signup']);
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
    const moveStep = vi.fn().mockResolvedValue({ status: 'done' });
    const some = { us: true, people: [], groups: [], share: 50 };
    const page = (version: ReturnType<typeof createVisitorVersion>) => <DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW}
        history={[
            { id: '3', atMs: VISITOR_VERSIONS_NOW, byName: 'Nora', kind: 'audience', stepKind: 'stepAdvanced', audience: some },
            { id: '2', atMs: VISITOR_VERSIONS_NOW, byName: 'Nora', kind: 'audience', stepKind: 'stepRestored', audience: { ...some, share: 30 } },
            { id: '1', atMs: VISITOR_VERSIONS_NOW, byName: 'Nora', kind: 'audience', stepKind: 'stepsEnded', audience: { ...some, share: 0 } },
        ]}
        actions={{ ...createVisitorVersionActions(), moveStep }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
    const at = createVisitorVersion({ audience: some }), versionId = at.choices[1]!.id;
    const screen = await renderScreen(page(createVisitorSteps(at, { kind: 'share', versionId, percent: 30 })));
    const text = (id: string) => screen.getTextContent(screen.findByTestId(id)!);
    // The line has no place for 30, so only this way leads there.
    expect(text('visitor-flag.back-to')).toBe(t('visitorVersions.backToShare', { count: 30 }));
    const history = text('visitor-flag.history');
    expect(history).toContain(t('visitorVersions.backToShare', { count: 30 }));
    expect(history).toContain(`${t('visitorVersions.onlyUs')} · ${t('visitorVersions.histStepsEnded')}`);
    await screen.pressByTestIdAsync('visitor-flag.back-to');
    expect(moveStep).toHaveBeenCalledExactlyOnceWith({
        environmentId: at.environmentId, key: at.key, expectedRevision: at.revision, direction: 'back',
    });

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

it('says a rule with two conditions in words when that rule decided', async () => {
    const trade = { id: 'trade', name: 'Trade customers' }, testers = { id: 'testers', name: 'Testers' };
    const rule = { id: 'kept', kind: 'group' as const, versionId: 'a', off: false, groupIds: [trade.id], within: { scopes: [{ groupIds: [testers.id] }] } };
    const version = createVisitorVersion({ audience: { us: false, people: [], groups: [], share: 0, restricted: [{ rule, groups: [trade, testers] }] } });
    const screen = await renderScreen(<FlagWhy version={version} groups={[trade, testers]} visitor={{ personId: '', groupIds: [trade.id, testers.id], path: '/' }} onVisitorChange={() => {}} status="ready" nowMs={VISITOR_VERSIONS_NOW} onRetry={() => {}}
        answer={{ versionId: 'a', reason: 'group', groupName: trade.name, ruleId: rule.id, ranAtMs: VISITOR_VERSIONS_NOW }} />);
    expect(screen.getTextContent()).toContain('Because there is a rule for people in Trade customers who also belong to Testers.');
});

it('names the visitors whose rule decided, and only those', async () => {
    const version = createVisitorVersion({ audience: { us: false, people: [], groups: [], share: 0, visitors: [{ device: 'phones' }, { campaign: 'launch' }] } });
    const screen = await renderScreen(<FlagWhy version={version} groups={[]} visitor={{ personId: null, groupIds: [], path: '/' }} onVisitorChange={() => {}} status="ready" nowMs={VISITOR_VERSIONS_NOW} onRetry={() => {}}
        answer={{ versionId: version.choices[1]!.id, reason: 'visitors', groupName: 'launch', ranAtMs: VISITOR_VERSIONS_NOW }} />);
    expect(screen.getTextContent()).toContain(t('visitorVersions.peopleFromCampaign', { campaign: 'launch' }));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.peopleOnPhones'));
});

it('says that a flag is off only outside its running test, and who takes part in that', async () => {
    const off = createVisitorVersion({ off: true });
    const why = async (test: Partial<NonNullable<typeof off.test>> | null) => {
        const running = createVisitorTest('running');
        const scoped = test ? { ...running, ...test } : null;
        const version = { ...off, test: scoped, serving: { ...off.serving, rules: off.serving.rules.map((rule) => ({ ...rule, off: true })),
            test: scoped ? { id: running.id, ruleId: 'original', round: 1, allocationRevision: 1, state: 'running' as const, startedAtMs: running.startedAtMs!, newVisitorsUntilMs: null, resultOnMs: null, endedAtMs: null, keptVersionId: null, shares: [...running.shares] } : null } };
        const screen = await renderScreen(<FlagWhy version={version} groups={[]} visitor={{ personId: null, groupIds: [], path: '/' }} onVisitorChange={() => {}} status="ready" nowMs={VISITOR_VERSIONS_NOW} onRetry={() => {}}
            answer={{ versionId: 'original', reason: 'off', groupName: null, ranAtMs: VISITOR_VERSIONS_NOW }} />);
        return screen.getTextContent();
    };
    const outside = t('visitorVersions.whyOffOutsideTest'), plain = t('visitorVersions.whyOff');
    for (const [scope, group] of [
        [{ visitors: { campaign: 'launch' } }, t('visitorVersions.peopleFromCampaign', { campaign: 'launch' })],
        [{ visitors: { source: 'news.example' } }, t('visitorVersions.peopleFrom', { source: 'news.example' })],
        [{ visitors: { device: 'phones' } }, t('visitorVersions.peopleOnPhones')],
        [{ groupIds: ['trade'], groups: [{ id: 'trade', name: 'Trade customers' }] }, 'Trade customers'],
    ] as const) {
        const said = await why(scope as Partial<NonNullable<typeof off.test>>);
        expect(said).toContain(`${outside} ${t('visitorVersions.takePartGroup', { group })}`);
        expect(said).not.toContain(plain);
    }
    const everybody = await why({});
    expect(everybody).toContain(outside);
    expect(everybody).not.toContain('take part.');
    // Nothing runs, so off is the whole reason.
    for (const said of [await why(null), await why({ state: 'stopped' })]) {
        expect(said).toContain(plain);
        expect(said).not.toContain(outside);
    }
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

    // Of those who take part, where not everybody does.
    const shares = (version: React.ComponentProps<typeof DeploymentFlagView>['change']['environments'][number]) => screen.update(page([version])).then(() => screen.getTextContent());
    const halves = createVisitorVersion({ audience: some, revision: 6, test: { ...createVisitorTest('running'), resultOnMs } });
    expect(await shares(halves)).toContain(t('visitorVersions.ofHundred', { count: 50 }));
    const narrowed = await shares({ ...halves, test: { ...halves.test!, participation: 10 } });
    expect(narrowed).toContain(t('visitorVersions.shareTakingPart', { percent: '50%' }));
    expect(narrowed).not.toContain(t('visitorVersions.ofHundred', { count: 50 }));

    // The name of the Environment comes a moment later: no ID stands in for it.
    const unnamed = createVisitorVersion({ audience: some, revision: 6, test: { ...createVisitorTest('running'), resultOnMs } });
    await screen.update(page([{ ...unnamed, environmentName: unnamed.environmentId }]));
    expect(text('visitor-flag.sentence')).not.toContain(unnamed.environmentId);
    expect(screen.findByTestId('visitor-flag.test')).not.toBeNull();

    // Before its first day it decides nothing yet.
    await screen.update(page([createVisitorVersion({ audience: some, revision: 7, test: { ...createVisitorTest('planned'), startedAtMs: VISITOR_VERSIONS_NOW + DAY } })]));
    expect(text('visitor-flag.sentence')).toContain(t('visitorVersions.untilStart'));
    expect(text('visitor-flag.sentence')).not.toContain(t('visitorVersions.testDecides', { environment: 'Production' }));
});

it.each(['people', 'groups'] as const)('offers a copy when the audience differs by %s IDs at the same share', async (kind) => {
    const audience = {
        us: false, share: 10,
        people: [{ id: 'alice', name: 'Alice' }, { id: 'carol', name: 'Carol' }],
        groups: [{ id: 'buyers', name: 'Buyers' }, { id: 'readers', name: 'Readers' }],
    };
    const test = createVisitorVersion({ environmentId: 'env-test', environmentName: 'Test', production: false, audience });
    const page = (productionAudience: DeploymentVersionAudienceView) => <DeploymentFlagView
        change={createVisitorChange({ environments: [test, createVisitorVersion({ audience: productionAudience })] })}
        environmentId={test.environmentId} nowMs={VISITOR_VERSIONS_NOW} actions={createVisitorVersionActions()}
        onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
    const screen = await renderScreen(page({
        ...audience,
        people: [{ id: 'carol', name: 'Carol' }, { id: 'alice', name: 'Renamed' }],
        groups: [...audience.groups].reverse(),
    }));
    expect(screen.findByTestId('visitor-flag.copy')).toBeNull();

    await screen.update(page({ ...audience, [kind]: [{ id: 'different', name: 'Somebody else' }, audience[kind][1]!] }));
    // The share is the same, so the confirmation names who is different.
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    await screen.pressByTestIdAsync('visitor-flag.copy');
    const [now, then] = confirm.mock.lastCall![2]!.facts![0]!.value.split(' → ');
    confirm.mockRestore();
    expect(now).toContain('Somebody else');
    expect(now).not.toContain(audience[kind][0]!.name);
    expect(then).toContain(audience[kind][0]!.name);
    expect(then).not.toContain('Somebody else');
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

it('undoes a keep from Production only in writable Environments that kept it', async () => {
    const production = createVisitorVersion();
    const test = createVisitorVersion({
        environmentId: 'env-test', environmentName: 'Test', production: false, revision: 3, keptOnPurpose: true,
    });
    const preview = createVisitorVersion({
        environmentId: 'env-preview', environmentName: 'Preview', production: false, revision: 5, keptOnPurpose: true,
    });
    const locked = createVisitorVersion({
        environmentId: 'env-locked', environmentName: 'Locked', production: false, keptOnPurpose: true, mayChange: false,
    });
    const clear = vi.fn<DeploymentVersionActions['keepOnPurpose']>().mockResolvedValue({ status: 'done' });
    const screen = await renderScreen(<DeploymentFlagView
        change={createVisitorChange({ environments: [production, test, preview, locked] })}
        environmentId={production.environmentId} nowMs={VISITOR_VERSIONS_NOW}
        actions={{ ...createVisitorVersionActions(), keepOnPurpose: clear }}
        onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}}
        onTryWithVisitors={() => {}} />);
    const actions = screen.tree.findByType(PageHeaderMenu).props.actions as React.ComponentProps<typeof PageHeaderMenu>['actions'];
    const keep = actions.find(action => action.testID === 'visitor-flag.keep');
    expect(keep).toMatchObject({ checked: true, disabled: false });
    await act(async () => { await keep!.onSelect(); });
    expect(clear.mock.calls.map(([input]) => input)).toEqual([
        { environmentId: test.environmentId, key: test.key, expectedRevision: 3, keep: false },
        { environmentId: preview.environmentId, key: preview.key, expectedRevision: 5, keep: false },
    ]);
});

type Change = Parameters<DeploymentVersionActions['setAudience']>[0];
const guardedPage = (version: ReturnType<typeof createVisitorVersion>, setAudience: DeploymentVersionActions['setAudience'], more: Partial<React.ComponentProps<typeof DeploymentFlagView>> = {}) =>
    <DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW} guarding={{ counted: true, numbers: createVisitorStartNumbers() }} onTryWithVisitors={() => {}}
        actions={{ ...createVisitorVersionActions(), setAudience }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} {...more} />;
const shareOf = (share: number) => ({ us: true, people: [], groups: [], share });

it('looks after the first step without asking, and changes what is checked and when it goes on in its sentence', async () => {
    const given: Change[] = [];
    const save = async (input: Change) => { given.push(input); return { status: 'done' as const }; };
    const events = ({ steps }: Change) => steps?.guards?.map(({ measure }) => [measure.step?.event, measure.direction]) ?? null;
    const both = [['exception', 'lower'], ['order_placed', 'higher']];
    const screen = await renderScreen(guardedPage(createVisitorVersion({ audience: shareOf(0), supportsSteps: true, supportsStepGuards: true }), save));
    const text = (id: string) => screen.getTextContent(screen.findByTestId(id)!);
    const menu = (id: string) => screen.root.findAllByType(DropdownMenu).find(({ props }) => props.testID === id)!.props;
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(events(given[0]!)).toEqual(both);
    expect(given[0]!.steps).not.toHaveProperty('advance');

    const ten = createGuardedSteps(createVisitorVersion({ audience: shareOf(10), revision: 2 }));
    await screen.update(guardedPage(ten, save));
    expect(menu('visitor-flag.guard').selectedId).toBe('both');
    expect(text('visitor-flag.guard')).toBe('errors or orders');
    await act(async () => menu('visitor-flag.when').onSelect('day'));
    expect(events(given[1]!)).toEqual(both);
    expect(given[1]!.steps).toMatchObject({ advance: 'automatic', dueAtMs: expect.any(Number) });
    expect(given[1]!.rules).toEqual(ten.serving.rules);
    await act(async () => menu('visitor-flag.guard').onSelect('errors'));
    expect(events(given[2]!)).toEqual(both.slice(0, 1));
    await act(async () => menu('visitor-flag.guard').onSelect('nothing'));
    expect(events(given[3]!)).toBeNull();

    // By itself it needs no press; the dates stand at the places to come.
    const moveStep = vi.fn<DeploymentVersionActions['moveStep']>().mockResolvedValue({ status: 'done' });
    await screen.update(guardedPage(createGuardedSteps(createVisitorVersion({ audience: shareOf(10), revision: 3 }), { automatic: true }), save,
        { actions: { ...createVisitorVersionActions(), setAudience: save, moveStep } }));
    expect(screen.findByTestId('visitor-flag.apply')).toBeNull();
    expect(screen.findByTestId('visitor-flag.comes.ten')).toBeNull();
    expect(screen.findByTestId('visitor-flag.comes.half')).not.toBeNull();
    expect(text('visitor-flag.comes.half')).not.toBe(text('visitor-flag.comes.everybody'));
    await screen.pressByTestIdAsync('visitor-flag.place.half');
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(given).toHaveLength(4);
    expect(moveStep).toHaveBeenCalledExactlyOnceWith({
        environmentId: ten.environmentId, key: ten.key, expectedRevision: 3, direction: 'on',
    });

    // A site that sends no error has none to offer.
    const numbers = createVisitorStartNumbers();
    await screen.update(guardedPage({ ...ten, revision: 4 }, save, { guarding: { counted: true, numbers: { ...numbers, limitChoices: [] } } }));
    expect(menu('visitor-flag.guard').items.map(({ id }: { id: string }) => id)).toEqual([...numbers.events.map(({ name }) => `event:${name}`), 'nothing']);
    // Without Insights nothing can be chosen, and the page says so.
    await screen.update(guardedPage({ ...ten, revision: 5 }, save, { guarding: { counted: false, numbers: null } }));
    expect(screen.findByTestId('visitor-flag.when')).toBeNull();
    expect(text('visitor-flag.sentence')).toBe(t('visitorVersions.uncountedStays', { count: 10 }));
});

it('takes the first step without a check nobody asked for when the Home can’t look, and says so', async () => {
    const given: Change[] = [];
    const failure = { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' } as const;
    const version = createVisitorVersion({ audience: shareOf(0), supportsSteps: true, supportsStepGuards: true });
    const screen = await renderScreen(guardedPage(version, async (input) => {
        given.push(input);
        return input.steps?.guards ? { status: 'refused', reason: 'stepCheckAway', code: failure.errorCode, failure } : { status: 'done' };
    }));
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(given.map(({ steps }) => steps?.guards?.length ?? 0)).toEqual([2, 0]);
    expect(screen.getTextContent(screen.findByTestId('visitor-versions.effect')!)).toBe(t('visitorVersions.stepCheckAway', { environment: version.environmentName }));
});

it.each([['Studio Mac', 'Studio Mac'], [null, 'a computer']])('says that the numbers are kept on a computer (%s), and still takes the step', async (numbersComputer, named) => {
    const given: Change[] = [];
    const failure = { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' } as const;
    const version = createVisitorVersion({ audience: shareOf(0), supportsSteps: true, supportsStepGuards: true });
    const save = async (input: Change): Promise<DeploymentVersionEffectResult> => {
        given.push(input);
        return input.steps?.guards ? { status: 'refused', reason: 'stepCheckAway', code: failure.errorCode, failure } : { status: 'done' };
    };
    const screen = await renderScreen(guardedPage(version, save, { numbersComputer }));
    const said = () => screen.getTextContent(screen.findByTestId('visitor-versions.effect')!);
    const words = `The numbers for ${version.environmentName} are kept on ${named}, so steps don’t go on or back by themselves. You can still go on, go back and turn it off by hand.`;
    // Nobody asked for this check, so the step is taken without it.
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(given.map(({ steps }) => steps?.guards?.length ?? 0)).toEqual([2, 0]);
    expect(said()).toBe(words);
    // Asked for, the step is refused and says the same.
    await screen.update(guardedPage(createGuardedSteps(createVisitorVersion({ audience: shareOf(10), revision: 2 }), {}), save, { numbersComputer }));
    await screen.pressByTestIdAsync('visitor-flag.place.everybody');
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(given).toHaveLength(3);
    expect(said()).toBe(words);
});

it('says why a step waits, and what got worse once it went back by itself', async () => {
    const looks: string[] = [];
    const more = { onLookInto: () => { looks.push('look'); } };
    const at = createVisitorVersion({ audience: shareOf(10) });
    const save = createVisitorVersionActions().setAudience;
    const screen = await renderScreen(guardedPage(createGuardedSteps(at, { hold: 'uncertain' }), save, more));
    const text = (id: string) => screen.getTextContent(screen.findByTestId(id)!);
    expect(text('visitor-flag.guarded')).toContain(t('visitorVersions.guardCount', { count: 'None', people: '18', oldCount: '1', oldPeople: '159' }));
    expect(text('visitor-flag.waits')).toBe(t('visitorVersions.guardTooFew'));
    expect(screen.findByTestId('visitor-flag.guard.try')).not.toBeNull();
    await screen.update(guardedPage(createGuardedSteps(at, { automatic: true, hold: 'evidence_gap' }), save, more));
    expect(text('visitor-flag.waits')).toBe(`${t('visitorVersions.guardStays', { count: 10 })} ${t('visitorVersions.guardGap')}`);
    expect(text('visitor-flag.guarded')).toContain(t('visitorVersions.guardNoNumber'));
    expect(screen.findByTestId('visitor-flag.comes.half')).toBeNull();
    await screen.pressByTestIdAsync('visitor-flag.guard.look');
    for (const [hold, words] of [['no_reading', 'guardNotSeen'], ['evidence_unavailable', 'guardAway']] as const) {
        await screen.update(guardedPage(createGuardedSteps(at, { hold }), save, more));
        expect(text('visitor-flag.waits')).toBe(t(`visitorVersions.${words}`));
    }
    await screen.update(guardedPage(createGuardedSteps(at, { looked: false }), save, more));
    expect(screen.findByTestId('visitor-flag.waits')).toBeNull();
    await screen.update(guardedPage(createGuardedSteps(createVisitorVersion({ audience: shareOf(10), test: createVisitorTest('running') }), { automatic: true }), save, more));
    expect(text('visitor-flag.sentence')).toContain(t('visitorVersions.guardAfterTest'));
    expect(screen.findByTestId('visitor-flag.guarded')).toBeNull();

    const names = at.choices.map((choice) => choice.original ? { ...choice, name: 'The old checkout' } : choice);
    const back = createGuardedSteps(createVisitorVersion({ off: true, audience: shareOf(0), choices: names }), { hold: 'restored' });
    const guardReading = back.steps!.guards![0]!.last!;
    await screen.update(guardedPage(back, save, { ...more, history: [{ id: '1', atMs: VISITOR_VERSIONS_NOW, byName: 'Nora', kind: 'audience', stepKind: 'stepGuardRestored', audience: shareOf(0), guardReading }] }));
    const reading = t('visitorVersions.guardCount', { count: '5', people: '14', oldCount: '1', oldPeople: '129' });
    for (const id of ['visitor-flag.went-back', 'visitor-flag.history']) expect(text(id)).toContain(reading);
    expect(text('visitor-flag.went-back')).toContain(t('visitorVersions.guardErrorsRose'));
    expect(text('visitor-flag.went-back')).toContain('Everybody has the old checkout again');
    expect(text('visitor-flag.happened')).toContain(t('visitorVersions.guardSaw', { count: '5', people: '14' }));
    // Nobody pressed it, so it carries no name.
    expect(text('visitor-flag.history')).not.toContain('Nora');
    await screen.pressByTestIdAsync('visitor-flag.went-back.look');
    expect(looks).toHaveLength(2);
});

it('tells two groups apart on a phone, where a person is a face', async () => {
    const trade = { id: 'trade', name: 'Trade customers' };
    const rule = { id: 'kept', kind: 'group' as const, versionId: 'a', off: false, groupIds: [trade.id], within: { scopes: [{ visitors: { device: 'phones' as const } }] } };
    const screen = await renderScreen(<FlagFaces phone disabled={false} onRemove={() => {}} audience={{ us: false, people: [{ id: 'nora', name: 'Nora Lind' }], groups: [{ id: 'press', name: 'Press' }], share: 0, restricted: [{ rule, groups: [trade] }] }} />);
    expect(screen.getTextContent(screen.findByTestId('visitor-flag.chosen.press')!)).toContain('Press');
    expect(screen.getTextContent(screen.findByTestId('visitor-flag.chosen.kept')!)).toContain('Phones in Trade customers');
    expect(screen.getTextContent(screen.findByTestId('visitor-flag.chosen.nora')!)).not.toContain('Nora Lind');
});

it('takes a rule with two conditions out like a group, and offers it again once it is off', async () => {
    const trade = { id: 'trade', name: 'Trade customers' };
    const entry = { rule: { id: 'kept', kind: 'group' as const, versionId: 'a', off: false, groupIds: [trade.id], within: { scopes: [{ visitors: { device: 'phones' as const } }] } }, groups: [trade] };
    const none = { us: false, people: [], groups: [], share: 0 };
    const setAudience = vi.fn<DeploymentVersionActions['setAudience']>(async () => ({ status: 'done' }));
    const show = (input: Parameters<typeof createVisitorVersion>[0]) => {
        const version = createVisitorVersion(input);
        return renderScreen(<DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW}
            actions={{ ...createVisitorVersionActions(), setAudience }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />);
    };
    const on = await show({ audience: { ...none, visitors: [{ device: 'computers' }], restricted: [entry] } });
    await on.pressByTestIdAsync('visitor-flag.chosen.kept');
    expect(setAudience).toHaveBeenLastCalledWith(expect.objectContaining({ audience: { ...none, visitors: [{ device: 'computers' }], restricted: [] } }));
    await on.pressByTestIdAsync('visitor-flag.chosen.device:computers');
    expect(setAudience).toHaveBeenLastCalledWith(expect.objectContaining({ audience: { ...none, visitors: [], restricted: [entry] } }));
    standardCleanup();

    const off = await show({ off: true, audience: none, offFor: { ...none, restricted: [entry] } });
    const menu = off.tree.findAllByType(DropdownMenu).find((candidate) => candidate.props.testID === 'visitor-flag.people')!;
    expect(menu.props.items).toContainEqual(expect.objectContaining({ id: 'restricted:kept', title: 'Phones in Trade customers' }));
    await act(async () => { menu.props.onSelect('restricted:kept'); });
    expect(setAudience).toHaveBeenLastCalledWith(expect.objectContaining({ audience: { ...none, restricted: [entry] } }));
});
