// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChange, createVisitorVersion, createVisitorVersionActions, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentVersionAudienceView } from './deploymentVersionViews';
import type { VersionVisitor } from './FlagWhy';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { t } = await import('@/text');
const { DeploymentFlagView } = await import('./DeploymentFlagView');
const { FlagWhy } = await import('./FlagWhy');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

afterEach(() => { standardCleanup(); router.resetParams(); });

it('says who sees the flag now, and after a lost answer never that nothing has changed', async () => {
    const version = createVisitorVersion({ audience: { us: false, people: [], groups: [], share: 10 } });
    const failure = { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' } as const;
    const screen = await renderScreen(<DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW}
        actions={{ ...createVisitorVersionActions(), setAudience: async () => ({ status: 'answerLost', code: failure.errorCode, failure }) }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />);
    expect(screen.getTextContent(screen.findByTestId('visitor-flag.sentence')!)).toBe(t('visitorVersions.pullShare', { count: 10 }));
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(screen.getTextContent(screen.findByTestId('visitor-versions.effect')!)).toBe(t('visitorVersions.answerLost'));
});

it('lets only us see it first, keeps us and the named at every share, and says who gets it before it counts', async () => {
    const given: DeploymentVersionAudienceView[] = [];
    const page = (audience: DeploymentVersionAudienceView, revision: number) => {
        const version = createVisitorVersion({ audience, revision });
        return <DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW} onOpenPage={() => {}}
            actions={{ ...createVisitorVersionActions(), setAudience: async (input) => { given.push(input.audience); return { status: 'done' }; } }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
    };
    const nobody = { us: false, people: [], groups: [], share: 0 }, trade = { id: 'trade', name: 'Trade customers' };
    const screen = await renderScreen(page(nobody, 1));
    const text = (id: string) => screen.getTextContent(screen.findByTestId(id)!);
    expect(text('visitor-flag.apply')).toBe(t('visitorVersions.giveUs'));
    expect(screen.findByTestId('visitor-flag.openPage')).toBeNull();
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
    expect(given).toEqual([{ ...nobody, us: true }, { ...nobody, us: true, share: 10 }, { us: true, people: [], groups: [trade], share: 0 }]);
});

it('shows us on the side we get, takes us out again, and offers the look as a visitor while only some get it', async () => {
    const given: DeploymentVersionAudienceView[] = [];
    const look = vi.fn();
    const page = (audience: DeploymentVersionAudienceView, revision: number) => {
        const version = createVisitorVersion({ audience, revision });
        return <DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW} onOpenPage={() => {}}
            us={{ people: [{ id: 'account-nora', name: 'Nora', avatarUrl: null }], more: null }} pageChange={{ entries: [], onLook: look }}
            actions={{ ...createVisitorVersionActions(), setAudience: async (input) => { given.push(input.audience); return { status: 'done' }; } }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />;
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
